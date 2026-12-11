import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import type { ExecutionResult } from '../types/execution';
import { ExecutionError } from '../types/execution';
import { createLogger } from '../../shared/logging/logger';
import { getErrorMessage } from '../../shared/errors/error-utils';

const logger = createLogger('use-pyodide');

export type PyodideReadyStatus = 'loading' | 'ready' | 'error';

export function supportsSharedArrayBufferInterrupt(): boolean {
  return (
    typeof globalThis !== 'undefined' &&
    Boolean((globalThis as { readonly crossOriginIsolated?: unknown }).crossOriginIsolated) &&
    typeof SharedArrayBuffer === 'function'
  );
}

export interface UsePyodideReturn {
  readonly status: PyodideReadyStatus;
  readonly error: string | null;
  readonly execute: (code: string, timeoutMs: number) => Promise<ExecutionResult>;
  readonly mountZip: (buffer: ArrayBuffer) => Promise<void>;
  readonly syncFiles: (files: readonly { path: string; content: string }[]) => Promise<void>;
  readonly resetWorker: () => void;
  readonly canInterruptCooperatively?: boolean;
  readonly cancelExecution?: () => void;
  readonly verifiedSha256?: boolean;
  readonly cacheSource?: 'opfs' | 'network' | null;
}

interface PendingExecution {
  resolve: (result: ExecutionResult) => void;
  reject: (error: Error) => void;
  timeoutId: ReturnType<typeof setTimeout>;
  softInterruptId?: ReturnType<typeof setTimeout>;
}

interface PyodideSnapshot {
  readonly status: PyodideReadyStatus;
  readonly error: string | null;
  readonly verifiedSha256: boolean;
  readonly cacheSource: 'opfs' | 'network' | null;
}

class PyodideWorkerController {
  private snapshot: PyodideSnapshot = {
    status: 'loading',
    error: null,
    verifiedSha256: false,
    cacheSource: null,
  };
  private readonly listeners = new Set<() => void>();
  private worker: Worker | null = null;
  private pending: PendingExecution | null = null;
  private interruptView: Int32Array | null = null;

  public subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  public getSnapshot = (): PyodideSnapshot => this.snapshot;

  private updateSnapshot(next: PyodideSnapshot): void {
    if (
      this.snapshot.status === next.status &&
      this.snapshot.error === next.error &&
      this.snapshot.verifiedSha256 === next.verifiedSha256 &&
      this.snapshot.cacheSource === next.cacheSource
    ) {
      return;
    }
    this.snapshot = next;
    for (const listener of this.listeners) {
      listener();
    }
  }

  private clearPendingTimers(pending: PendingExecution): void {
    clearTimeout(pending.timeoutId);
    if (pending.softInterruptId) {
      clearTimeout(pending.softInterruptId);
    }
  }

  public initWorker = (): void => {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.interruptView = null;

    this.updateSnapshot({
      status: 'loading',
      error: null,
      verifiedSha256: false,
      cacheSource: null,
    });

    let worker: Worker;
    try {
      worker = new Worker(
        new URL('../workers/pyodide.worker.ts', import.meta.url),
        { type: 'module' },
      );
    } catch (err: unknown) {
      logger.warn('Failed to start Web Worker', undefined, { error: getErrorMessage(err) });
      this.updateSnapshot({
        status: 'error',
        error: 'Web Workers or Module Workers are not permitted in this browser context.',
        verifiedSha256: false,
        cacheSource: null,
      });
      return;
    }

    worker.onmessage = (event: MessageEvent) => {
      const data = event.data;
      if (!data || typeof data !== 'object') return;

      switch (data.type) {
        case 'PYODIDE_READY':
          this.updateSnapshot({
            status: 'ready',
            error: null,
            verifiedSha256: Boolean((data as { readonly verifiedSha256?: unknown }).verifiedSha256),
            cacheSource:
              (data as { readonly source?: unknown }).source === 'opfs' ||
              (data as { readonly source?: unknown }).source === 'network'
                ? ((data as { readonly source: 'opfs' | 'network' }).source)
                : null,
          });
          break;
        case 'PYODIDE_ERROR':
          this.updateSnapshot({
            status: 'error',
            error: String(data.payload),
            verifiedSha256: false,
            cacheSource: null,
          });
          if (this.pending) {
            this.clearPendingTimers(this.pending);
            this.pending.reject(
              new ExecutionError('PYODIDE_LOAD_FAILED', String(data.payload)),
            );
            this.pending = null;
          }
          break;
        case 'EXECUTION_RESULT':
          if (this.pending) {
            this.clearPendingTimers(this.pending);
            this.pending.resolve(data.payload as ExecutionResult);
            this.pending = null;
          }
          break;
        case 'EXECUTION_ERROR':
          if (this.pending) {
            this.clearPendingTimers(this.pending);
            this.pending.reject(
              new ExecutionError('PYODIDE_EXECUTION_FAILED', String(data.payload)),
            );
            this.pending = null;
          }
          break;
      }
    };

    worker.onerror = (evt) => {
      this.updateSnapshot({
        status: 'error',
        error: evt.message || 'Worker thread execution error',
        verifiedSha256: false,
        cacheSource: null,
      });
      if (this.pending) {
        this.clearPendingTimers(this.pending);
        this.pending.reject(
          new ExecutionError('PYODIDE_EXECUTION_FAILED', evt.message || 'Worker encountered fatal error'),
        );
        this.pending = null;
      }
    };

    if (supportsSharedArrayBufferInterrupt()) {
      try {
        const sab = new SharedArrayBuffer(4);
        this.interruptView = new Int32Array(sab);
        worker.postMessage({ type: 'SET_INTERRUPT_BUFFER', payload: { buffer: sab } });
      } catch {
        this.interruptView = null;
      }
    }

    this.worker = worker;
  };

  public cancelExecution = (): void => {
    if (this.interruptView) {
      Atomics.store(this.interruptView, 0, 2);
      return;
    }
    if (this.pending && this.worker) {
      this.clearPendingTimers(this.pending);
      this.worker.terminate();
      this.worker = null;
      this.pending.reject(
        new ExecutionError('PYODIDE_TIMEOUT', 'Python execution cancelled via worker termination.'),
      );
      this.pending = null;
      this.initWorker();
    }
  };

  public dispose = (): void => {
    if (this.pending) {
      this.clearPendingTimers(this.pending);
      this.pending = null;
    }
    this.interruptView = null;
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  };

  public execute = (code: string, timeoutMs: number): Promise<ExecutionResult> => {
    return new Promise<ExecutionResult>((resolve, reject) => {
      const worker = this.worker;
      if (!worker) {
        reject(new ExecutionError('PYODIDE_LOAD_FAILED', 'Pyodide worker is not initialized.'));
        return;
      }

      if (this.interruptView) {
        Atomics.store(this.interruptView, 0, 0);
      }

      // Send cooperative SIGINT slightly before hard termination when SharedArrayBuffer is available
      const softInterruptId =
        this.interruptView && timeoutMs > 250
          ? setTimeout(() => {
              if (this.interruptView) {
                Atomics.store(this.interruptView, 0, 2);
              }
            }, Math.max(50, timeoutMs - 200))
          : undefined;

      // Enforce hard timeout by terminating and recreating the worker
      const timeoutId = setTimeout(() => {
        logger.warn(
          `Execution timeout (${timeoutMs}ms) reached. Terminating Web Worker.`,
          undefined,
          {
            timeoutMs,
            cooperativeInterruptAvailable: Boolean(this.interruptView),
          },
        );

        worker.terminate();
        if (this.worker === worker) {
          this.worker = null;
        }

        if (this.pending) {
          this.clearPendingTimers(this.pending);
          this.pending.reject(
            new ExecutionError(
              'PYODIDE_TIMEOUT',
              `Python execution timed out after ${timeoutMs}ms. Worker was terminated to protect browser thread.`,
            ),
          );
          this.pending = null;
        }

        // Spawn a fresh replacement worker
        this.initWorker();
      }, timeoutMs);

      this.pending = {
        resolve,
        reject,
        timeoutId,
        ...(softInterruptId ? { softInterruptId } : {}),
      };

      worker.postMessage({
        type: 'EXECUTE',
        payload: { code, timeoutMs },
      });
    });
  };

  public mountZip = (buffer: ArrayBuffer): Promise<void> => {
    return new Promise<void>((resolve, reject) => {
      const worker = this.worker;
      if (!worker) {
        reject(new Error('Pyodide worker is not initialized.'));
        return;
      }

      const handler = (event: MessageEvent) => {
        if (event.data?.type === 'ZIP_MOUNTED_SUCCESS') {
          worker.removeEventListener('message', handler);
          resolve();
        } else if (event.data?.type === 'ZIP_MOUNTED_ERROR') {
          worker.removeEventListener('message', handler);
          reject(new Error(String(event.data.payload)));
        }
      };

      worker.addEventListener('message', handler);
      worker.postMessage({ type: 'MOUNT_ZIP', payload: { buffer } }, [buffer]);
    });
  };

  public syncFiles = (files: readonly { path: string; content: string }[]): Promise<void> => {
    return new Promise<void>((resolve, reject) => {
      const worker = this.worker;
      if (!worker) {
        reject(new Error('Pyodide worker is not initialized.'));
        return;
      }

      const handler = (event: MessageEvent) => {
        if (event.data?.type === 'FILES_WRITTEN_SUCCESS') {
          worker.removeEventListener('message', handler);
          resolve();
        } else if (event.data?.type === 'FILES_WRITTEN_ERROR') {
          worker.removeEventListener('message', handler);
          reject(new Error(String(event.data.payload)));
        }
      };

      worker.addEventListener('message', handler);
      worker.postMessage({ type: 'WRITE_FILES', payload: { files } });
    });
  };
}

export function usePyodide(): UsePyodideReturn {
  const [controller] = useState(() => new PyodideWorkerController());
  const snapshot = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );

  useEffect(() => {
    controller.initWorker();
    return () => {
      controller.dispose();
    };
  }, [controller]);

  const execute = useCallback(
    (code: string, timeoutMs: number) => controller.execute(code, timeoutMs),
    [controller],
  );
  const mountZip = useCallback(
    (buffer: ArrayBuffer) => controller.mountZip(buffer),
    [controller],
  );
  const syncFiles = useCallback(
    (files: readonly { path: string; content: string }[]) => controller.syncFiles(files),
    [controller],
  );
  const resetWorker = useCallback(() => {
    controller.initWorker();
  }, [controller]);
  const cancelExecution = useCallback(() => {
    controller.cancelExecution();
  }, [controller]);

  return {
    status: snapshot.status,
    error: snapshot.error,
    execute,
    mountZip,
    syncFiles,
    resetWorker,
    canInterruptCooperatively: supportsSharedArrayBufferInterrupt(),
    cancelExecution,
    verifiedSha256: snapshot.verifiedSha256,
    cacheSource: snapshot.cacheSource,
  };
}
