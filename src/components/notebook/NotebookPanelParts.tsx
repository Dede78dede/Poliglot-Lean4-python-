/**
 * Extracted initial data, export helpers, and sub-components for `NotebookPanel`.
 */

import React from 'react';
import {
  type Notebook,
  type NotebookCell,
} from '../../types/notebook';
import { Play, RotateCcw, Plus, Download, Trash2, CheckCircle2, Clock } from 'lucide-react';

export const INITIAL_NOTEBOOK: Notebook = {
  id: 'nb-initial',
  name: 'Interactive Formal Exploration',
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  cells: [
    {
      id: 'cell-1',
      code: '# Cell 1: Persistent imports and variables\nimport numpy as np\nx = 42\nprint("Initialized x =", x)',
      output: 'Initialized x = 42\n',
      status: 'idle',
      durationMs: 14,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    {
      id: 'cell-2',
      code: '# Cell 2: Accessing variables from previous cells\nprint("Accessed x from cell 1:")\nprint(x * 2)',
      output: 'Accessed x from cell 1:\n84\n',
      status: 'idle',
      durationMs: 18,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
  ],
};

export function downloadNotebookJson(filename: string, jsonStr: string): void {
  const blob = new Blob([jsonStr], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function NotebookToolbarHeader({
  notebookName,
  cellCount,
  kernelStatus,
  runningCellId,
  confirmRestart,
  onRunAll,
  onRequestRestart,
  onCancelRestart,
  onConfirmRestart,
  onAddCell,
  onExportIpynb,
  onExportPolyglot,
}: {
  readonly notebookName: string;
  readonly cellCount: number;
  readonly kernelStatus: 'ready' | 'running' | 'restarted';
  readonly runningCellId: string | null;
  readonly confirmRestart: boolean;
  readonly onRunAll: () => void;
  readonly onRequestRestart: () => void;
  readonly onCancelRestart: () => void;
  readonly onConfirmRestart: () => void;
  readonly onAddCell: () => void;
  readonly onExportIpynb: () => void;
  readonly onExportPolyglot: () => void;
}): React.JSX.Element {
  const statusColor =
    kernelStatus === 'running'
      ? 'text-amber-400'
      : kernelStatus === 'restarted'
      ? 'text-rose-400'
      : 'text-emerald-400';

  const statusText =
    kernelStatus === 'running'
      ? `Running cell ${runningCellId ?? ''}`
      : kernelStatus === 'restarted'
      ? 'Kernel Restarted'
      : 'Ready';

  return (
    <header className="flex items-center justify-between gap-8 px-6 py-3 border-b border-slate-800 bg-slate-900/60 shrink-0">
      <div className="flex items-center gap-3">
        <span className="text-sm font-semibold tracking-tight text-white whitespace-nowrap">
          {notebookName}
        </span>
        <span className="text-xs text-slate-500 font-mono">
          {cellCount} cells · persistent Pyodide worker
        </span>
      </div>

      <div className="flex items-center gap-2">
        <button
          onClick={onRunAll}
          className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-emerald-600 hover:bg-emerald-500 text-white rounded-md transition-colors whitespace-nowrap"
        >
          <Play className="w-3.5 h-3.5" />
          Run All
        </button>
        {confirmRestart ? (
          <div className="flex items-center gap-1.5 px-2 py-1 rounded-md bg-rose-950/60 border border-rose-800/70">
            <span className="text-[11px] text-rose-200 whitespace-nowrap">Clear kernel?</span>
            <button
              type="button"
              onClick={onConfirmRestart}
              className="px-2 py-0.5 text-[11px] font-medium bg-rose-600 hover:bg-rose-500 text-white rounded"
            >
              Confirm
            </button>
            <button
              type="button"
              onClick={onCancelRestart}
              className="px-2 py-0.5 text-[11px] font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 rounded"
            >
              Cancel
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={onRequestRestart}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded-md transition-colors whitespace-nowrap"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Restart Kernel
          </button>
        )}
        <button
          onClick={onAddCell}
          className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded-md transition-colors whitespace-nowrap"
        >
          <Plus className="w-3.5 h-3.5" />
          Add Cell
        </button>
        <button
          onClick={onExportIpynb}
          className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded-md transition-colors whitespace-nowrap"
          title="Export as standard Jupyter .ipynb"
        >
          <Download className="w-3.5 h-3.5" />
          .ipynb
        </button>
        <button
          onClick={onExportPolyglot}
          className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded-md transition-colors whitespace-nowrap"
          title="Export as .polyglot-notebook"
        >
          <Download className="w-3.5 h-3.5" />
          .polyglot
        </button>
      </div>

      <div className="flex items-center gap-2 text-xs font-mono">
        <span className="text-slate-400">Kernel:</span>
        <span className={statusColor}>{statusText}</span>
      </div>
    </header>
  );
}

export function NotebookCellCard({
  cell,
  index,
  isActive,
  onFocus,
  onRun,
  onDelete,
  onCodeChange,
}: {
  readonly cell: NotebookCell;
  readonly index: number;
  readonly isActive: boolean;
  readonly onFocus: () => void;
  readonly onRun: () => void;
  readonly onDelete: () => void;
  readonly onCodeChange: (newCode: string) => void;
}): React.JSX.Element {
  return (
    <div
      onFocusCapture={onFocus}
      className={`rounded-lg border transition-all ${
        isActive
          ? 'border-indigo-500/50 bg-slate-900/90 shadow-sm'
          : 'border-slate-800 bg-slate-900/40 hover:border-slate-700'
      }`}
    >
      <div className="flex items-center justify-between px-4 py-2 border-b border-slate-800/80 bg-slate-950/40 text-xs">
        <div className="flex items-center gap-2 font-mono text-slate-400">
          <button
            type="button"
            onClick={onFocus}
            className="text-indigo-400 font-semibold hover:underline"
          >
            [In {index + 1}]
          </button>
          <span>cell_id: {cell.id}</span>
          {cell.durationMs !== null && (
            <span className="flex items-center gap-1 text-slate-500">
              <Clock className="w-3 h-3" />
              <span className="font-mono tabular-nums">{cell.durationMs}ms</span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={(e) => {
              e.stopPropagation();
              onRun();
            }}
            disabled={cell.status === 'running'}
            className="flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white rounded transition-colors"
          >
            <Play className="w-3 h-3" />
            Run
          </button>
          <button
            onClick={(e) => {
              e.stopPropagation();
              onDelete();
            }}
            className="p-1 text-slate-500 hover:text-rose-400 transition-colors"
            title="Delete cell"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-slate-800">
        <div className="p-3">
          <textarea
            value={cell.code}
            onChange={(e) => onCodeChange(e.target.value)}
            rows={Math.max(4, cell.code.split('\n').length + 1)}
            className="w-full bg-slate-950/80 text-slate-100 font-mono text-xs p-3 rounded border border-slate-800/80 focus:outline-none focus:border-indigo-500 resize-y"
            spellCheck={false}
          />
        </div>

        <div className="p-3 bg-slate-950/40">
          <div className="text-xs text-slate-400 mb-1 flex items-center justify-between font-mono">
            <span>Out [{index + 1}]:</span>
            {cell.status === 'success' && (
              <span className="text-emerald-400 flex items-center gap-1 text-[11px]">
                <CheckCircle2 className="w-3 h-3" />
                Success
              </span>
            )}
          </div>
          <pre className="font-mono text-xs text-slate-200 bg-slate-950/90 p-3 rounded border border-slate-800/60 min-h-[72px] overflow-x-auto whitespace-pre-wrap">
            {cell.output || (
              <span className="text-slate-600 italic">No output yet. Click 'Run' to execute.</span>
            )}
          </pre>
        </div>
      </div>
    </div>
  );
}
