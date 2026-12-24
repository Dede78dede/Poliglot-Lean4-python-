import React from 'react';
import {
  ShieldCheck,
  Cloud,
  RotateCw,
  RefreshCw,
  Sparkles,
  Zap,
  Lock,
  Terminal,
} from 'lucide-react';
import type { SupportedLanguage } from '../../types/language';
import type { LeanCodeAction } from '../../services/autocorrect/lean-lsp-actions';
import type { AutoCorrectLevelId, WorkerReportItem } from '../../hooks/useAutoCorrection';

export interface AutoCorrectLevelViewsProps {
  readonly activeTab: AutoCorrectLevelId;
  readonly language: SupportedLanguage;
  readonly isProcessing: boolean;
  readonly allowUnsafe: boolean;
  readonly onAllowUnsafeChange: (value: boolean) => void;
  readonly l1Actions: readonly LeanCodeAction[];
  readonly onApplySingleL1Action: (action: LeanCodeAction) => void;
  readonly l2MaxAttempts: number;
  readonly onL2MaxAttemptsChange: (value: number) => void;
  readonly l3ContractPassed: boolean | null;
  readonly l3WorkerReports: readonly WorkerReportItem[];
  readonly cloudConsentGiven: boolean;
  readonly onCloudConsentChange: (value: boolean) => void;
  readonly cloudPasses: readonly string[];
  readonly casWitnessStatus: string | null;
  readonly onRunL1: () => Promise<void>;
  readonly onRunL2: () => Promise<void>;
  readonly onRunL3: () => Promise<void>;
  readonly onRunL4: () => Promise<void>;
  readonly onRunL5: () => Promise<void>;
}

function LevelCard({
  title,
  badge,
  badgeClass = 'text-neutral-500 font-mono',
  description,
  children,
}: {
  readonly title: string;
  readonly badge: string;
  readonly badgeClass?: string;
  readonly description: string;
  readonly children?: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="space-y-4 text-xs">
      <div className="p-4 rounded-xl bg-neutral-900/60 border border-neutral-800 space-y-3">
        <div className="flex items-center justify-between">
          <span className="font-semibold text-white">{title}</span>
          <span className={badgeClass}>{badge}</span>
        </div>
        <p className="text-neutral-400 text-xs">{description}</p>
        {children}
      </div>
    </div>
  );
}

function LevelActionButton({
  colorClass,
  icon,
  label,
  disabled,
  isProcessing,
  onClick,
}: {
  readonly colorClass: string;
  readonly icon: React.ReactNode;
  readonly label: string;
  readonly disabled: boolean;
  readonly isProcessing: boolean;
  readonly onClick: () => Promise<void>;
}): React.JSX.Element {
  return (
    <button
      type="button"
      onClick={() => void onClick()}
      disabled={disabled}
      className={`w-full flex items-center justify-center gap-2 py-2 px-4 rounded-lg ${colorClass} text-white font-medium transition-colors disabled:opacity-50`}
    >
      {isProcessing ? <RotateCw className="w-4 h-4 animate-spin" /> : icon}
      <span>{label}</span>
    </button>
  );
}

function L1LevelView({
  language,
  isProcessing,
  allowUnsafe,
  onAllowUnsafeChange,
  l1Actions,
  onApplySingleL1Action,
  onRunL1,
}: Pick<
  AutoCorrectLevelViewsProps,
  'language' | 'isProcessing' | 'allowUnsafe' | 'onAllowUnsafeChange' | 'l1Actions' | 'onApplySingleL1Action' | 'onRunL1'
>): React.JSX.Element {
  return (
    <LevelCard
      title="L1 Deterministic Fixes"
      badge="Zero Network • Always On"
      description={
        language === 'python'
          ? 'Applies canonical Ruff fixes (F401 unused imports, I001 sorting, E701 single-line colons, UP006/UP007 modern typing) via native CLI or deterministic rule engine.'
          : 'Ingests compiler suggestions (Try this: rfl, exact?, simp?) and provides one-click editor Quick Fixes.'
      }
    >
      {language === 'python' && (
        <div className="flex items-center gap-2.5 pt-2 border-t border-neutral-800">
          <input
            id="autocorrect-allow-unsafe"
            type="checkbox"
            checked={allowUnsafe}
            onChange={(e) => onAllowUnsafeChange(e.target.checked)}
            className="rounded border-neutral-700 bg-neutral-800 text-blue-500 focus:ring-0"
          />
          <label htmlFor="autocorrect-allow-unsafe" className="cursor-pointer">
            <span className="block font-medium text-slate-200">Allow Unsafe Fixes (B006, etc.)</span>
            <span className="block text-[11px] text-neutral-400">
              Replaces mutable default arguments with None. Requires explicit opt-in.
            </span>
          </label>
        </div>
      )}

      {language === 'lean4' && l1Actions.length > 0 && (
        <div className="space-y-2 pt-2 border-t border-neutral-800">
          <div className="text-[11px] font-semibold text-slate-300">
            Detected {l1Actions.length} Quick Fix suggestion(s):
          </div>
          {l1Actions.map((act) => (
            <div
              key={act.id}
              className="p-2 rounded bg-neutral-950 border border-neutral-800 flex items-center justify-between gap-2"
            >
              <div>
                <div className="font-mono text-blue-300">{act.title}</div>
                <div className="text-[10px] text-neutral-400 tabular-nums">Line {act.line}</div>
              </div>
              <button
                type="button"
                onClick={() => onApplySingleL1Action(act)}
                className="px-2 py-1 rounded bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-medium"
              >
                Apply
              </button>
            </div>
          ))}
        </div>
      )}

      <LevelActionButton
        colorClass="bg-blue-600 hover:bg-blue-500"
        icon={<Zap className="w-4 h-4" />}
        label={language === 'python' ? 'Run Deterministic Ruff Fixer' : 'Fix All in File (1-Click)'}
        disabled={isProcessing}
        isProcessing={isProcessing}
        onClick={onRunL1}
      />
    </LevelCard>
  );
}

function L2LevelView({
  language,
  isProcessing,
  l2MaxAttempts,
  onL2MaxAttemptsChange,
  onRunL2,
}: Pick<
  AutoCorrectLevelViewsProps,
  'language' | 'isProcessing' | 'l2MaxAttempts' | 'onL2MaxAttemptsChange' | 'onRunL2'
>): React.JSX.Element {
  return (
    <LevelCard
      title="L2 Compiler Feedback Loop"
      badge="Self-Hosted REPL"
      description={
        language === 'python'
          ? 'Runs compiler diagnostic checks, classifies type errors (missing return types, undefined variables), and injects verified annotations.'
          : 'Runs LeanProbe warm REPL loop at declaration granularity to iteratively resolve unknown identifiers and unsolved goals.'
      }
    >
      {language === 'lean4' && (
        <div className="flex items-center justify-between pt-2 border-t border-neutral-800">
          <span className="text-slate-300">Max Iteration Loops:</span>
          <select
            value={l2MaxAttempts}
            onChange={(e) => onL2MaxAttemptsChange(Number(e.target.value))}
            className="bg-neutral-800 border border-neutral-700 rounded px-2 py-1 text-white"
          >
            <option value={1}>1 loop</option>
            <option value={2}>2 loops</option>
            <option value={3}>3 loops (Standard)</option>
            <option value={5}>5 loops (Exhaustive)</option>
          </select>
        </div>
      )}
      <LevelActionButton
        colorClass="bg-indigo-600 hover:bg-indigo-500"
        icon={<RefreshCw className="w-4 h-4" />}
        label="Run Feedback-Loop Auto-Repair"
        disabled={isProcessing}
        isProcessing={isProcessing}
        onClick={onRunL2}
      />
    </LevelCard>
  );
}

function L3LevelView({
  language,
  isProcessing,
  l3ContractPassed,
  l3WorkerReports,
  onRunL3,
}: Pick<
  AutoCorrectLevelViewsProps,
  'language' | 'isProcessing' | 'l3ContractPassed' | 'l3WorkerReports' | 'onRunL3'
>): React.JSX.Element {
  return (
    <LevelCard
      title="L3 Specialized Models & Contract Gates"
      badge="Local MoE & 5-Worker"
      description={
        language === 'python'
          ? 'PyFixer 5-Worker Pipeline (Syntax Surgeon, Security Guard, Type Tamer, Style Formatter, Code Cleaner) enforced by a mandatory Behavioral Contract Gate.'
          : 'Leanstral 1.5 local MoE proof repair with mandatory Lean 4 kernel verification gate (rejects any unproven sorry).'
      }
    >
      {l3WorkerReports.length > 0 && (
        <div className="space-y-1.5 pt-2 border-t border-neutral-800">
          <div className="text-[11px] font-semibold text-slate-300">Worker Pipeline Report:</div>
          {l3WorkerReports.map((w) => (
            <div key={w.workerName} className="p-2 rounded bg-neutral-950 border border-neutral-800 text-[11px]">
              <div className="font-semibold text-cyan-400">{w.workerName}</div>
              <div className="text-neutral-400">{w.description}</div>
            </div>
          ))}
        </div>
      )}

      {l3ContractPassed !== null && (
        <div
          className={`p-2.5 rounded-lg border text-[11px] flex items-center gap-2 ${
            l3ContractPassed
              ? 'bg-emerald-950/40 border-emerald-800 text-emerald-300'
              : 'bg-rose-950/40 border-rose-800 text-rose-300'
          }`}
        >
          <ShieldCheck className="w-4 h-4 shrink-0" />
          <span>
            Behavioral Contract Gate:{' '}
            <strong>{l3ContractPassed ? 'PASSED (0 divergence in untouched functions)' : 'FAILED'}</strong>
          </span>
        </div>
      )}

      <LevelActionButton
        colorClass="bg-purple-600 hover:bg-purple-500"
        icon={<Sparkles className="w-4 h-4" />}
        label="Run Specialized Model Repair"
        disabled={isProcessing}
        isProcessing={isProcessing}
        onClick={onRunL3}
      />
    </LevelCard>
  );
}

function L4LevelView({
  isProcessing,
  cloudConsentGiven,
  onCloudConsentChange,
  cloudPasses,
  onRunL4,
}: Pick<
  AutoCorrectLevelViewsProps,
  'isProcessing' | 'cloudConsentGiven' | 'onCloudConsentChange' | 'cloudPasses' | 'onRunL4'
>): React.JSX.Element {
  return (
    <LevelCard
      title="L4 Cloud Metaprogramming (AXLE)"
      badge="Requires User Consent"
      badgeClass="text-amber-400 font-mono text-[11px]"
      description="Connects to AXLE ICML 2026 reworked `repair_proofs` API to execute proof restructuring passes: insert_sorries, relax_defeq_transparency, and remove_unknown_options."
    >
      <div className="p-3 rounded-lg bg-amber-950/20 border border-amber-800/40 space-y-2">
        <div className="flex items-center gap-2 text-amber-300 font-semibold">
          <Lock className="w-4 h-4" />
          <span>Privacy & Transmission Consent Guard</span>
        </div>
        <p className="text-[11px] text-amber-200/80">
          In accordance with Polyglot Code Studio offline-first guidelines, code will only be transmitted
          externally if you explicitly provide consent.
        </p>
        <label className="flex items-center gap-2.5 pt-1 cursor-pointer">
          <input
            type="checkbox"
            checked={cloudConsentGiven}
            onChange={(e) => onCloudConsentChange(e.target.checked)}
            className="rounded border-amber-700 bg-neutral-900 text-amber-500 focus:ring-0"
          />
          <span className="text-slate-200 font-medium">I consent to sending this proof buffer to AXLE Cloud</span>
        </label>
      </div>

      {cloudPasses.length > 0 && (
        <div className="p-2 rounded bg-neutral-950 border border-neutral-800 text-[11px] space-y-1">
          <span className="text-neutral-400">Passes applied:</span>
          <div className="font-mono text-cyan-300">{cloudPasses.join(', ')}</div>
        </div>
      )}

      <LevelActionButton
        colorClass="bg-amber-600 hover:bg-amber-500"
        icon={<Cloud className="w-4 h-4" />}
        label="Execute AXLE Cloud Repair"
        disabled={isProcessing || !cloudConsentGiven}
        isProcessing={isProcessing}
        onClick={onRunL4}
      />
    </LevelCard>
  );
}

function L5LevelView({
  isProcessing,
  casWitnessStatus,
  onRunL5,
}: Pick<AutoCorrectLevelViewsProps, 'isProcessing' | 'casWitnessStatus' | 'onRunL5'>): React.JSX.Element {
  return (
    <LevelCard
      title="L5 Certified CAS (Veriphy)"
      badge="Skeptical Oracle + Kernel"
      badgeClass="text-cyan-400 font-mono text-[11px]"
      description="SageMath operates as an untrusted oracle generating certificates, polynomial factors, or linear combination witnesses. The Lean 4 kernel strictly validates every step. Proofs containing `sorry` or non-standard axioms are rejected immediately."
    >
      {casWitnessStatus && (
        <div className="p-2.5 rounded bg-emerald-950/40 border border-emerald-800 text-emerald-300 flex items-center gap-2 text-[11px]">
          <ShieldCheck className="w-4 h-4 shrink-0" />
          <span>{casWitnessStatus}</span>
        </div>
      )}

      <LevelActionButton
        colorClass="bg-cyan-600 hover:bg-cyan-500"
        icon={<Terminal className="w-4 h-4" />}
        label="Certify Algebraic Goal via Veriphy"
        disabled={isProcessing}
        isProcessing={isProcessing}
        onClick={onRunL5}
      />
    </LevelCard>
  );
}

export function AutoCorrectLevelViews(props: AutoCorrectLevelViewsProps): React.JSX.Element {
  switch (props.activeTab) {
    case 'L1':
      return <L1LevelView {...props} />;
    case 'L2':
      return <L2LevelView {...props} />;
    case 'L3':
      return <L3LevelView {...props} />;
    case 'L4':
      return <L4LevelView {...props} />;
    case 'L5':
      return <L5LevelView {...props} />;
  }
}
