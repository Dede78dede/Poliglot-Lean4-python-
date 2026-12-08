import React from 'react';
import { FileCode, Check } from 'lucide-react';
import type { AutoCorrectLevelId, LocalTelemetry } from '../../hooks/useAutoCorrection';

export interface AutoCorrectPreviewAndTelemetryProps {
  readonly previewCode: string | null;
  readonly onApplyPreview: () => void;
  readonly telemetry: LocalTelemetry;
}

const TELEMETRY_LEVEL_ORDER: readonly AutoCorrectLevelId[] = ['L1', 'L2', 'L3', 'L4', 'L5'];

export function AutoCorrectPreviewAndTelemetry({
  previewCode,
  onApplyPreview,
  telemetry,
}: AutoCorrectPreviewAndTelemetryProps): React.JSX.Element {
  return (
    <>
      {previewCode && (
        <div className="p-4 rounded-xl bg-neutral-900/80 border border-blue-900/50 space-y-2.5 animate-in fade-in duration-150">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <FileCode className="w-4 h-4 text-blue-400" />
              <span className="font-semibold text-white text-xs">Proposed Fix Preview</span>
            </div>
            <button
              type="button"
              onClick={onApplyPreview}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-xs transition-colors shadow-sm"
            >
              <Check className="w-3.5 h-3.5" />
              <span>Apply Fix to Workspace</span>
            </button>
          </div>
          <pre className="p-3 rounded-lg bg-neutral-950 border border-neutral-800 font-mono text-[11px] text-slate-300 overflow-x-auto max-h-60">
            {previewCode}
          </pre>
        </div>
      )}

      <div className="p-4 rounded-xl bg-neutral-900/40 border border-neutral-800/80 space-y-2">
        <div className="flex items-center justify-between text-xs">
          <span className="font-semibold text-slate-300">Local Telemetry (Zero Phone-Home)</span>
          <span className="text-[10px] text-neutral-500">Stored only in your browser</span>
        </div>
        <div className="grid grid-cols-5 gap-1.5 pt-1">
          {TELEMETRY_LEVEL_ORDER.map((lvl) => (
            <div key={lvl} className="p-2 rounded bg-neutral-950/60 border border-neutral-800 text-center">
              <div className="font-mono font-bold text-xs text-blue-400">{lvl}</div>
              <div className="text-[11px] text-white font-semibold tabular-nums">
                {telemetry.appliedCount[lvl] ?? 0} fixes
              </div>
              <div className="text-[9px] text-neutral-500 font-mono tabular-nums">
                {telemetry.lastDurationMs[lvl] ?? 0}ms
              </div>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
