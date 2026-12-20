/**
 * Admin Diagnostics & High-Value Backend Actions Panel
 *
 * Surfaces backend capabilities previously not wired in the Settings UI:
 * - Readiness & server probe status (`/readyz`)
 * - Zod <-> Pydantic / OpenAPI contract parity verification (`/api/v1/contracts/parity-check`)
 * - Real-time Debug Mode drawer trigger (Admin role only)
 */

import React, { useState } from 'react';
import { Activity, CheckCircle2, FileCode2, RefreshCw, Terminal } from 'lucide-react';
import { API_ENDPOINTS } from '../../../shared/config/api-endpoints';
import { authorizedFetch } from '../../services/auth/api-client';
import { DebugModeDrawer } from './DebugModeDrawer';

export interface AdminDiagnosticsPanelProps {
  readonly isAdmin: boolean;
  readonly activeProjectId?: string;
}

interface DiagnosticResult {
  readonly title: string;
  readonly ok: boolean;
  readonly summary: string;
}

/** Displays live backend diagnostics and triggers the admin-only Debug Mode drawer. */
export function AdminDiagnosticsPanel({
  isAdmin,
  activeProjectId,
}: AdminDiagnosticsPanelProps): React.JSX.Element {
  const [isDebugOpen, setIsDebugOpen] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<DiagnosticResult | null>(null);

  const runReadinessCheck = async (): Promise<void> => {
    setBusyAction('ready');
    try {
      const res = await fetch(API_ENDPOINTS.health.ready, { headers: { Accept: 'application/json' } });
      const data = (await res.json()) as { status?: string; error?: string };
      setLastResult({
        title: 'Stato server',
        ok: res.ok,
        summary: res.ok
          ? `Server pronto (${data.status ?? 'ready'})`
          : `Server non pronto (HTTP ${res.status}${data.error ? `: ${data.error}` : ''})`,
      });
    } catch {
      setLastResult({
        title: 'Stato server',
        ok: false,
        summary: 'Impossibile raggiungere il controllo di prontezza del server.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const runParityCheck = async (): Promise<void> => {
    setBusyAction('parity');
    try {
      const res = await authorizedFetch(API_ENDPOINTS.contracts.parityCheck);
      const data = (await res.json()) as {
        ok?: boolean;
        value?: { status?: string; count?: number };
        error?: { message?: string };
      };
      const ok = res.ok && data.ok !== false;
      setLastResult({
        title: 'Parità contratti',
        ok,
        summary: ok
          ? `Contratti verificati (${data.value?.status ?? 'synced'})`
          : `Verifica fallita (HTTP ${res.status}${data.error?.message ? `: ${data.error.message}` : ''})`,
      });
    } catch {
      setLastResult({
        title: 'Parità contratti',
        ok: false,
        summary: 'Errore di rete durante la verifica dei contratti.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const exportCiTemplate = async (): Promise<void> => {
    if (!activeProjectId) return;
    setBusyAction('ci');
    try {
      const res = await authorizedFetch(API_ENDPOINTS.projects.lspecCiTemplate(activeProjectId));
      if (!res.ok) {
        setLastResult({
          title: 'Template CI Lean',
          ok: false,
          summary: `Export CI non riuscito (HTTP ${res.status}).`,
        });
        return;
      }
      const content = await res.text();
      const blob = new Blob([content], { type: 'text/yaml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `lspec-ci-${activeProjectId}.yml`;
      link.click();
      URL.revokeObjectURL(url);
      setLastResult({
        title: 'Template CI Lean',
        ok: true,
        summary: 'Workflow YAML esportato correttamente.',
      });
    } catch {
      setLastResult({
        title: 'Template CI Lean',
        ok: false,
        summary: 'Errore durante il download del template CI.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="space-y-3 border-t border-slate-800 pt-4">
      <div>
        <div className="text-xs font-semibold text-slate-200">Diagnostica backend</div>
        <div className="text-[11px] text-slate-500">
          Controlli live sul server e accesso ai log strutturati redatti.
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void runReadinessCheck()}
          disabled={busyAction !== null}
          className="flex items-center gap-1.5 whitespace-nowrap border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50 transition-colors"
        >
          {busyAction === 'ready' ? (
            <RefreshCw className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Activity className="h-3.5 w-3.5" />
          )}
          <span>Verifica server</span>
        </button>

        <button
          type="button"
          onClick={() => void runParityCheck()}
          disabled={busyAction !== null}
          className="flex items-center gap-1.5 whitespace-nowrap border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50 transition-colors"
        >
          {busyAction === 'parity' ? (
            <RefreshCw className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <CheckCircle2 className="h-3.5 w-3.5" />
          )}
          <span>Parità contratti</span>
        </button>

        {activeProjectId && (
          <button
            type="button"
            onClick={() => void exportCiTemplate()}
            disabled={busyAction !== null}
            className="flex items-center gap-1.5 whitespace-nowrap border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50 transition-colors"
          >
            <FileCode2 className="h-3.5 w-3.5" />
            <span>Export CI Lean</span>
          </button>
        )}

        {isAdmin && (
          <button
            type="button"
            onClick={() => setIsDebugOpen(true)}
            className="flex items-center gap-1.5 whitespace-nowrap border border-sky-700 bg-sky-950/60 px-3 py-1.5 text-xs font-medium text-sky-200 hover:bg-sky-900/70 transition-colors"
          >
            <Terminal className="h-3.5 w-3.5" />
            <span>Apri Debug Mode</span>
          </button>
        )}
      </div>

      {lastResult && (
        <div
          className={`border px-3 py-2 text-xs ${
            lastResult.ok
              ? 'border-emerald-900 bg-emerald-950/40 text-emerald-200'
              : 'border-rose-900 bg-rose-950/40 text-rose-200'
          }`}
          role="status"
        >
          <span className="font-semibold">{lastResult.title}</span>
          <span aria-hidden="true"> · </span>
          <span>{lastResult.summary}</span>
        </div>
      )}

      {isAdmin && (
        <DebugModeDrawer isOpen={isDebugOpen} onClose={() => setIsDebugOpen(false)} />
      )}
    </div>
  );
}
