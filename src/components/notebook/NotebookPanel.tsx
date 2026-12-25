import React, { useState, useEffect } from 'react';
import {
  type Notebook,
  type NotebookCell,
  exportToIpynb,
  exportToPolyglotNotebook,
} from '../../types/notebook';
import { notebookKernel } from '../../workers/notebook.worker';
import { authorizedFetch } from '../../services/auth/api-client';
import { API_ENDPOINTS } from '../../../shared/config/api-endpoints';
import {
  downloadNotebookJson,
  INITIAL_NOTEBOOK,
  NotebookCellCard,
  NotebookToolbarHeader,
} from './NotebookPanelParts';

export const NotebookPanel: React.FC = () => {
  const [notebook, setNotebook] = useState<Notebook>(INITIAL_NOTEBOOK);
  const [activeCellId, setActiveCellId] = useState<string>(INITIAL_NOTEBOOK.cells[0]?.id ?? '');
  const [kernelStatus, setKernelStatus] = useState<'ready' | 'running' | 'restarted'>('ready');
  const [runningCellId, setRunningCellId] = useState<string | null>(null);
  const [confirmRestart, setConfirmRestart] = useState(false);

  useEffect(() => {
    // Sync initial cell 1 variables into kernel on mount
    const firstCell = INITIAL_NOTEBOOK.cells[0];
    if (firstCell) {
      notebookKernel.executeCell(firstCell.id, firstCell.code).catch(() => {
        // Non-fatal fallback: initial warm-up failure is recovered on explicit cell run
      });
    }
  }, []);

  const syncNotebookSession = async (action: 'run' | 'restart', cellId?: string) => {
    try {
      await authorizedFetch(API_ENDPOINTS.notebook.session, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: notebook.name,
          notebookId: notebook.id,
          action,
          cellId,
          cellCount: notebook.cells.length,
        }),
      });
    } catch {
      // Non-fatal fallback: local notebook worker continues offline/unauthenticated
    }
  };

  const handleRunCell = async (cellId: string) => {
    const cell = notebook.cells.find((c) => c.id === cellId);
    if (!cell) return;

    setKernelStatus('running');
    setRunningCellId(cellId);
    setNotebook((prev) => ({
      ...prev,
      cells: prev.cells.map((c) => (c.id === cellId ? { ...c, status: 'running' } : c)),
    }));

    try {
      const res = await notebookKernel.executeCell(cell.id, cell.code);
      setNotebook((prev) => ({
        ...prev,
        cells: prev.cells.map((c) =>
          c.id === cellId
            ? {
                ...c,
                output: res.stdout + (res.stderr ? `\n[stderr]: ${res.stderr}` : ''),
                status: res.status,
                durationMs: res.durationMs,
                updatedAt: new Date().toISOString(),
              }
            : c,
        ),
      }));
      void syncNotebookSession('run', cell.id);
    } finally {
      setKernelStatus('ready');
      setRunningCellId(null);
    }
  };

  const handleRunAll = async () => {
    for (const cell of notebook.cells) {
      await handleRunCell(cell.id);
    }
  };

  const handleConfirmRestartKernel = () => {
    notebookKernel.restartKernel();
    setConfirmRestart(false);
    setKernelStatus('restarted');
    void syncNotebookSession('restart');
    setTimeout(() => setKernelStatus('ready'), 3000);
  };

  const handleAddCell = () => {
    const nowIso = new Date().toISOString();
    const newCell: NotebookCell = {
      id: `cell-${Date.now()}`,
      code: '# New Python code cell\n',
      output: '',
      status: 'idle',
      durationMs: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    setNotebook((prev) => ({ ...prev, cells: [...prev.cells, newCell] }));
    setActiveCellId(newCell.id);
  };

  const handleDeleteCell = (cellId: string) => {
    if (notebook.cells.length <= 1) return;
    setNotebook((prev) => ({ ...prev, cells: prev.cells.filter((c) => c.id !== cellId) }));
  };

  const updateCellCode = (cellId: string, newCode: string) => {
    setNotebook((prev) => ({
      ...prev,
      cells: prev.cells.map((c) => (c.id === cellId ? { ...c, code: newCode } : c)),
    }));
  };

  const baseName = notebook.name.toLowerCase().replace(/\s+/g, '_');

  return (
    <div className="flex flex-col h-full bg-slate-950 text-slate-100 font-sans">
      <NotebookToolbarHeader
        notebookName={notebook.name}
        cellCount={notebook.cells.length}
        kernelStatus={kernelStatus}
        runningCellId={runningCellId}
        confirmRestart={confirmRestart}
        onRunAll={handleRunAll}
        onRequestRestart={() => setConfirmRestart(true)}
        onCancelRestart={() => setConfirmRestart(false)}
        onConfirmRestart={handleConfirmRestartKernel}
        onAddCell={handleAddCell}
        onExportIpynb={() => downloadNotebookJson(`${baseName}.ipynb`, exportToIpynb(notebook))}
        onExportPolyglot={() =>
          downloadNotebookJson(`${baseName}.polyglot-notebook`, exportToPolyglotNotebook(notebook))
        }
      />

      <div className="flex-1 overflow-y-auto p-6 space-y-4">
        {notebook.cells.map((cell, index) => (
          <NotebookCellCard
            key={cell.id}
            cell={cell}
            index={index}
            isActive={cell.id === activeCellId}
            onFocus={() => setActiveCellId(cell.id)}
            onRun={() => void handleRunCell(cell.id)}
            onDelete={() => handleDeleteCell(cell.id)}
            onCodeChange={(code) => updateCellCode(cell.id, code)}
          />
        ))}
      </div>
    </div>
  );
};
