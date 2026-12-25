import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import type { ExecutionResult } from '../types/execution';
import {
  PyodideWorkerController,
  supportsSharedArrayBufferInterrupt,
  type PyodideReadyStatus,
} from './pyodideWorkerController';

export { supportsSharedArrayBufferInterrupt, type PyodideReadyStatus };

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
