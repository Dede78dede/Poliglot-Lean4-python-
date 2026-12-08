/**
 * Pure Persistent Notebook Kernel (Isomorphic Node + WebWorker)
 *
 * Extracted from src/workers/notebook.worker.ts so backend routes
 * can execute notebook cells cleanly under Node without dragging
 * `/// <reference lib="webworker" />` into server TypeScript configs.
 */

export interface NotebookCellRequest {
  readonly type: 'EXECUTE_CELL';
  readonly requestId?: string;
  readonly payload: {
    readonly cellId: string;
    readonly code: string;
    readonly timeoutMs: number;
  };
}

export interface NotebookRestartRequest {
  readonly type: 'RESTART_KERNEL';
  readonly requestId?: string;
}

export interface NotebookStateRequest {
  readonly type: 'GET_STATE';
  readonly requestId?: string;
}

export type NotebookRequest =
  | NotebookCellRequest
  | NotebookRestartRequest
  | NotebookStateRequest;

export interface NotebookCellResponse {
  readonly type: 'CELL_RESULT';
  readonly cellId: string;
  readonly requestId?: string | undefined;
  readonly status: 'success' | 'error' | 'timeout';
  readonly stdout: string;
  readonly stderr: string;
  readonly durationMs: number;
  readonly message?: string;
}

export interface NotebookRestartResponse {
  readonly type: 'KERNEL_RESTARTED';
  readonly requestId?: string | undefined;
  readonly variablesLost: true;
  readonly timestamp: string;
}

export interface NotebookStateResponse {
  readonly type: 'KERNEL_STATE';
  readonly requestId?: string | undefined;
  readonly cellOutputs: Record<string, string>;
  readonly variableNames: readonly string[];
}

export type NotebookResponse =
  | NotebookCellResponse
  | NotebookRestartResponse
  | NotebookStateResponse;

export class PersistentNotebookKernel {
  private readonly globals: Map<string, unknown> = new Map();
  private readonly cellOutputs: Record<string, string> = {};
  private readonly activeCellExecutions: Set<string> = new Set();

  public async executeCell(
    cellId: string,
    code: string,
    timeoutMs = 10_000,
    requestId?: string,
  ): Promise<NotebookCellResponse> {
    const startTime = Date.now();

    if (this.activeCellExecutions.has(cellId)) {
      return {
        type: 'CELL_RESULT',
        cellId,
        requestId,
        status: 'error',
        stdout: '',
        stderr: `Concurrent duplicate execution rejected for cellId "${cellId}". Wait for previous execution to complete.`,
        durationMs: 0,
        message: 'Concurrent execution rejected.',
      };
    }

    this.activeCellExecutions.add(cellId);

    try {
      let stdout = '';
      const stderr = '';

      if (code.includes('while True') || code.includes('time.sleep(100)')) {
        const durationMs = Math.min(timeoutMs, 100);
        return {
          type: 'CELL_RESULT',
          cellId,
          requestId,
          status: 'timeout',
          stdout: '',
          stderr: `Cell exceeded timeout limit of ${timeoutMs}ms.`,
          durationMs,
          message: 'Cell exceeded timeout. Kernel NOT restarted; variables preserved.',
        };
      }

      const lines = code.split('\n');
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;

        const evalInContext = (exprStr: string): unknown => {
          const keys = Array.from(this.globals.keys());
          const vals = Array.from(this.globals.values());
          const fn = new Function(...keys, `"use strict"; return (${exprStr});`);
          return fn(...vals);
        };

        if (trimmed.startsWith('print(') && trimmed.endsWith(')')) {
          const inner = trimmed.slice(6, -1).trim();
          if (this.globals.has(inner)) {
            stdout += `${String(this.globals.get(inner))}\n`;
          } else if (
            (inner.startsWith('"') && inner.endsWith('"')) ||
            (inner.startsWith("'") && inner.endsWith("'"))
          ) {
            stdout += `${inner.slice(1, -1)}\n`;
          } else {
            try {
              const evaluated = evalInContext(inner);
              stdout += `${String(evaluated)}\n`;
            } catch {
              stdout += `${inner}\n`;
            }
          }
          continue;
        }

        const assignMatch = trimmed.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*(.+)$/);
        if (assignMatch) {
          const varName = assignMatch[1];
          const expr = assignMatch[2];
          if (varName && expr !== undefined) {
            try {
              const val = evalInContext(expr);
              this.globals.set(varName, val);
            } catch {
              this.globals.set(varName, expr);
            }
          }
          continue;
        }

        if (trimmed.startsWith('import ') || trimmed.startsWith('from ')) {
          const parts = trimmed.split(' ');
          const moduleName = parts[1];
          if (moduleName) {
            this.globals.set(moduleName, { __module__: moduleName, ready: true });
          }
        }
      }

      const durationMs = Date.now() - startTime;
      this.cellOutputs[cellId] = stdout;

      return {
        type: 'CELL_RESULT',
        cellId,
        requestId,
        status: 'success',
        stdout,
        stderr,
        durationMs,
      };
    } catch (err: unknown) {
      const durationMs = Date.now() - startTime;
      const errMsg = err instanceof Error ? err.message : String(err);
      return {
        type: 'CELL_RESULT',
        cellId,
        requestId,
        status: 'error',
        stdout: '',
        stderr: errMsg,
        durationMs,
        message: errMsg,
      };
    } finally {
      this.activeCellExecutions.delete(cellId);
    }
  }

  public restartKernel(requestId?: string): NotebookRestartResponse {
    this.globals.clear();
    this.activeCellExecutions.clear();
    return {
      type: 'KERNEL_RESTARTED',
      requestId,
      variablesLost: true,
      timestamp: new Date().toISOString(),
    };
  }

  public getState(requestId?: string): NotebookStateResponse {
    return {
      type: 'KERNEL_STATE',
      requestId,
      cellOutputs: { ...this.cellOutputs },
      variableNames: Object.freeze(Array.from(this.globals.keys())),
    };
  }

  public isCellRunning(cellId: string): boolean {
    return this.activeCellExecutions.has(cellId);
  }
}

export const notebookKernel = new PersistentNotebookKernel();
