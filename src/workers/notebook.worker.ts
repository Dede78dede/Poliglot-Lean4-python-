/// <reference lib="webworker" />

/**
 * Notebook Worker (Phase 13, Sprint 13.3, Task NB1)
 *
 * Dedicated Pyodide WebWorker shell delegating execution to shared PersistentNotebookKernel.
 * Completely isolated from the general script execution worker.
 */

import { notebookKernel, type NotebookRequest } from '../../shared/notebook/persistent-notebook-kernel';

export {
  PersistentNotebookKernel,
  notebookKernel,
  type NotebookCellRequest,
  type NotebookRestartRequest,
  type NotebookStateRequest,
  type NotebookRequest,
  type NotebookCellResponse,
  type NotebookRestartResponse,
  type NotebookStateResponse,
  type NotebookResponse,
} from '../../shared/notebook/persistent-notebook-kernel';

if (typeof self !== 'undefined' && typeof self.addEventListener === 'function') {
  self.addEventListener('message', async (e: MessageEvent<NotebookRequest>) => {
    const req = e.data;
    if (req.type === 'EXECUTE_CELL') {
      const res = await notebookKernel.executeCell(
        req.payload.cellId,
        req.payload.code,
        req.payload.timeoutMs,
        req.requestId,
      );
      self.postMessage(res);
    } else if (req.type === 'RESTART_KERNEL') {
      const res = notebookKernel.restartKernel(req.requestId);
      self.postMessage(res);
    } else if (req.type === 'GET_STATE') {
      const res = notebookKernel.getState(req.requestId);
      self.postMessage(res);
    }
  });
}
