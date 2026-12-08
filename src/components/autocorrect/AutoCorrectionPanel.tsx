import React from 'react';
import { X, Wrench, CheckCircle2, AlertTriangle, Lock } from 'lucide-react';
import type { SupportedLanguage } from '../../types/language';
import {
  AUTO_CORRECT_LEVELS,
  useAutoCorrection,
  type AutoCorrectLevelId,
  type AutoCorrectLevelInfo,
} from '../../hooks/useAutoCorrection';
import { AutoCorrectLevelViews } from './AutoCorrectLevelViews';
import { AutoCorrectPreviewAndTelemetry } from './AutoCorrectPreviewAndTelemetry';

export type { AutoCorrectLevelId, AutoCorrectLevelInfo };

export interface AutoCorrectionPanelProps {
  readonly isOpen: boolean;
  readonly onClose: () => void;
  readonly currentCode: string;
  readonly language: SupportedLanguage;
  readonly onApplyFix: (newCode: string) => void;
  readonly compilerOutput?: string;
}

export function AutoCorrectionPanel({
  isOpen,
  onClose,
  currentCode,
  language,
  onApplyFix,
  compilerOutput = '',
}: AutoCorrectionPanelProps): React.JSX.Element | null {
  const ac = useAutoCorrection({
    isOpen,
    onClose,
    currentCode,
    language,
    onApplyFix,
    compilerOutput,
  });

  if (!isOpen) return null;

  return (
    <aside
      className="fixed inset-y-0 right-0 z-50 w-full max-w-xl bg-[#090d15] border-l border-neutral-800 shadow-2xl flex flex-col text-slate-200 animate-in slide-in-from-right duration-200"
      aria-label="5-Level Auto-Correction System"
    >
      {/* Header */}
      <div className="flex items-center justify-between px-5 py-4 border-b border-neutral-800 bg-[#0d121d]">
        <div className="flex items-center gap-2.5">
          <div className="p-2 rounded-lg bg-blue-950/80 border border-blue-700/50 text-blue-400">
            <Wrench className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-bold text-white tracking-tight">Auto-Correction System</h2>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-blue-900/40 text-blue-300 border border-blue-700/40">
                5-Level Hierarchy
              </span>
            </div>
            <p className="text-xs text-neutral-400">
              L1 Deterministic to L5 Certified CAS with kernel gates
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onClose}
          className="p-1.5 rounded-lg text-neutral-400 hover:text-white hover:bg-neutral-800 transition-colors"
          title="Close drawer (Esc)"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Navigation Level Tabs */}
      <nav className="flex items-center border-b border-neutral-800 bg-[#070b12] px-2 py-1.5 overflow-x-auto gap-1">
        {AUTO_CORRECT_LEVELS.map((lvl) => {
          const isActive = ac.activeTab === lvl.id;
          return (
            <button
              key={lvl.id}
              type="button"
              onClick={() => ac.selectTab(lvl.id)}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-all whitespace-nowrap ${
                isActive
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'text-neutral-400 hover:text-white hover:bg-neutral-800/60'
              }`}
            >
              <span className="font-mono font-bold text-[11px] opacity-90">{lvl.id}</span>
              <span>{lvl.name}</span>
            </button>
          );
        })}
      </nav>

      {/* Level Info Banner */}
      <div className="px-5 py-2.5 bg-neutral-900/60 border-b border-neutral-800/80 flex items-center justify-between text-xs">
        <div className="flex items-center gap-2">
          <span className="text-neutral-400">Engine:</span>
          <span className="font-semibold text-slate-200">{ac.activeLevelInfo.engine}</span>
        </div>
        <div className="flex items-center gap-1.5 px-2 py-0.5 rounded bg-neutral-800 border border-neutral-700 text-[11px]">
          <Lock className="w-3 h-3 text-cyan-400" />
          <span className="text-cyan-300 font-medium">{ac.activeLevelInfo.privacy}</span>
        </div>
      </div>

      {/* Main Tab Content */}
      <div className="flex-1 overflow-y-auto p-5 space-y-4">
        {ac.feedbackNotice && (
          <div
            className={`p-3 rounded-lg border text-xs flex items-start gap-2.5 ${
              ac.feedbackNotice.type === 'success'
                ? 'bg-emerald-950/40 border-emerald-800/70 text-emerald-200'
                : ac.feedbackNotice.type === 'warning'
                ? 'bg-amber-950/40 border-amber-800/70 text-amber-200'
                : 'bg-rose-950/40 border-rose-800/70 text-rose-200'
            }`}
          >
            {ac.feedbackNotice.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            )}
            <div className="flex-1">{ac.feedbackNotice.message}</div>
          </div>
        )}

        <AutoCorrectLevelViews
          activeTab={ac.activeTab}
          language={language}
          isProcessing={ac.isProcessing}
          allowUnsafe={ac.allowUnsafe}
          onAllowUnsafeChange={ac.setAllowUnsafe}
          l1Actions={ac.l1Actions}
          onApplySingleL1Action={ac.handleApplySingleL1Action}
          l2MaxAttempts={ac.l2MaxAttempts}
          onL2MaxAttemptsChange={ac.setL2MaxAttempts}
          l3ContractPassed={ac.l3ContractPassed}
          l3WorkerReports={ac.l3WorkerReports}
          cloudConsentGiven={ac.cloudConsentGiven}
          onCloudConsentChange={ac.setCloudConsentGiven}
          cloudPasses={ac.cloudPasses}
          casWitnessStatus={ac.casWitnessStatus}
          onRunL1={ac.handleRunL1}
          onRunL2={ac.handleRunL2}
          onRunL3={ac.handleRunL3}
          onRunL4={ac.handleRunL4}
          onRunL5={ac.handleRunL5}
        />

        <AutoCorrectPreviewAndTelemetry
          previewCode={ac.previewCode}
          onApplyPreview={ac.handleApplyPreview}
          telemetry={ac.telemetry}
        />
      </div>
    </aside>
  );
}
