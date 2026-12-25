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

interface PendingExecution {
  resolve: (result: ExecutionResult) => void;
  reject: (error: Error) => void;
  timeoutId: ReturnType<typeof setTimeout>;
  softInterruptId?: ReturnType<typeof setTimeout>;
}

export interface PyodideSnapshot {
  readonly status: PyodideReadyStatus;
  readonly error: string | null;
  readonly verifiedSha256: boolean;
  readonly cacheSource: 'opfs' | 'network' | null;
}

export class PyodideWorkerController {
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

  private handleWorkerMessage(data: Record<string, unknown>): void {
    switch (data.type) {
      case 'PYODIDE_READY':
        this.updateSnapshot({
          status: 'ready',
          error: null,
          verifiedSha256: Boolean(data.verifiedSha256),
          cacheSource:
            data.source === 'opfs' || data.source === 'network' ? data.source : null,
        });
        break;
      case 'PYODIDE_ERROR':
        this.updateSnapshot({
          status: 'error',
          error: String(data.payload),
          verifiedSha256: false,
          cacheSource: null,
        });
        this.rejectPending(new ExecutionError('PYODIDE_LOAD_FAILED', String(data.payload)));
        break;
      case 'EXECUTION_RESULT':
        if (this.pending) {
          this.clearPendingTimers(this.pending);
          this.pending.resolve(data.payload as ExecutionResult);
          this.pending = null;
        }
        break;
      case 'EXECUTION_ERROR':
        this.rejectPending(new ExecutionError('PYODIDE_EXECUTION_FAILED', String(data.payload)));
        break;
    }
  }

  private rejectPending(err: Error): void {
    if (!this.pending) return;
    this.clearPendingTimers(this.pending);
    this.pending.reject(err);
    this.pending = null;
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
      this.handleWorkerMessage(data as Record<string, unknown>);
    };

    worker.onerror = (evt) => {
      this.updateSnapshot({
        status: 'error',
        error: evt.message || 'Worker thread execution error',
        verifiedSha256: false,
        cacheSource: null,
      });
      this.rejectPending(
        new ExecutionError('PYODIDE_EXECUTION_FAILED', evt.message || 'Worker encountered fatal error'),
      );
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

      const softInterruptId =
        this.interruptView && timeoutMs > 250
          ? setTimeout(() => {
              if (this.interruptView) {
                Atomics.store(this.interruptView, 0, 2);
              }
            }, Math.max(50, timeoutMs - 200))
          : undefined;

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

        this.rejectPending(
          new ExecutionError(
            'PYODIDE_TIMEOUT',
            `Python execution timed out after ${timeoutMs}ms. Worker was terminated to protect browser thread.`,
          ),
        );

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
    return this.sendWithAck(
      { type: 'MOUNT_ZIP', payload: { buffer } },
      'ZIP_MOUNTED_SUCCESS',
      'ZIP_MOUNTED_ERROR',
      [buffer],
    );
  };

  public syncFiles = (files: readonly { path: string; content: string }[]): Promise<void> => {
    return this.sendWithAck(
      { type: 'WRITE_FILES', payload: { files } },
      'FILES_WRITTEN_SUCCESS',
      'FILES_WRITTEN_ERROR',
    );
  };

  private sendWithAck(
    message: Record<string, unknown>,
    successType: string,
    errorType: string,
    transfer?: Transferable[],
  ): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const worker = this.worker;
      if (!worker) {
        reject(new Error('Pyodide worker is not initialized.'));
        return;
      }

      const handler = (event: MessageEvent) => {
        if (event.data?.type === successType) {
          worker.removeEventListener('message', handler);
          resolve();
        } else if (event.data?.type === errorType) {
          worker.removeEventListener('message', handler);
          reject(new Error(String(event.data.payload)));
        }
      };

      worker.addEventListener('message', handler);
      if (transfer) {
        worker.postMessage(message, transfer);
      } else {
        worker.postMessage(message);
      }
    });
  }
}
