import React, { useState } from 'react';
import { Terminal, Copy, Check, Trash2, AlertCircle, CheckCircle2, AlertTriangle, Clock } from 'lucide-react';
import type { ExecutionResult, ExecutionState } from '../types/execution';

type OutputTab = 'all' | 'stdout' | 'stderr';

const OUTPUT_TABS: readonly { readonly id: OutputTab; readonly label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'stdout', label: 'stdout' },
  { id: 'stderr', label: 'stderr' },
];

interface StatusBannerSpec {
  readonly role: 'status' | 'alert';
  readonly containerClass: string;
  readonly icon: React.ReactNode;
  readonly message: string;
}

const EXECUTION_LEVEL_BANNERS: Readonly<Record<string, StatusBannerSpec>> = {
  preflight_blocked: {
    role: 'alert',
    containerClass: 'bg-rose-950/60 border-rose-800/80 text-rose-300',
    icon: <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />,
    message: 'PREFLIGHT BLOCKED: Unproven obligation rejected before invoking verification engines.',
  },
  consensus_rejected: {
    role: 'alert',
    containerClass: 'bg-rose-950/60 border-rose-800/80 text-rose-300',
    icon: <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />,
    message: 'CONSENSUS REJECTED: Proof failed dual-engine verification or axiom policy compliance.',
  },
  consensus_unconfirmed: {
    role: 'status',
    containerClass: 'bg-amber-950/60 border-amber-800/80 text-amber-300',
    icon: <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />,
    message: 'CONSENSUS UNCONFIRMED: Dual-engine certification unavailable or inconclusive (not certified).',
  },
};

const SIMULATED_BANNER: StatusBannerSpec = {
  role: 'status',
  containerClass: 'bg-amber-950/60 border-amber-800/80 text-amber-300',
  icon: <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />,
  message: '⚠ SIMULATED: Kimina Lean Server container not connected. Response is simulated for development.',
};

const CERTIFIED_BANNER: StatusBannerSpec = {
  role: 'status',
  containerClass: 'bg-emerald-950/60 border-emerald-800/80 text-emerald-300',
  icon: <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />,
  message: '✓ CONSENSUS CERTIFIED (TIER-5): Dual-engine adjudication confirmed valid proof with compliant axioms.',
};

function StatusBanner({ spec }: { readonly spec: StatusBannerSpec }): React.JSX.Element {
  return (
    <div
      role={spec.role}
      aria-live="polite"
      className={`flex items-center gap-2 px-3 py-1.5 border-b text-xs font-sans font-medium ${spec.containerClass}`}
    >
      {spec.icon}
      <span>{spec.message}</span>
    </div>
  );
}

function StreamFilterTabs({
  activeTab,
  onSelect,
}: {
  readonly activeTab: OutputTab;
  readonly onSelect: (tab: OutputTab) => void;
}): React.JSX.Element {
  return (
    <div className="flex items-center gap-1 bg-neutral-900 p-0.5 rounded border border-neutral-800">
      {OUTPUT_TABS.map(({ id, label }) => (
        <button
          key={id}
          type="button"
          onClick={() => onSelect(id)}
          className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors ${
            activeTab === id ? 'bg-neutral-800 text-slate-100' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

function OutputConsoleStream({
  isRunning,
  activeTab,
  stdout,
  stderr,
}: {
  readonly isRunning: boolean;
  readonly activeTab: OutputTab;
  readonly stdout: string;
  readonly stderr: string;
}): React.JSX.Element {
  if (isRunning) {
    return (
      <div className="flex items-center gap-2 text-blue-400 py-4 font-sans">
        <div className="w-2.5 h-2.5 rounded-full bg-blue-500 animate-ping" />
        <span>Executing code in sandboxed environment...</span>
      </div>
    );
  }
  if (!stdout && !stderr) {
    return (
      <div className="text-slate-500 py-6 text-center font-sans">
        Console output will appear here after clicking Run (
        <kbd className="px-1 py-0.5 bg-neutral-900 rounded border border-neutral-800 text-[10px]">Ctrl+Enter</kbd>
        ).
      </div>
    );
  }
  return (
    <>
      {(activeTab === 'all' || activeTab === 'stdout') && stdout && (
        <div data-testid="stdout-view" className="text-slate-200 whitespace-pre-wrap">
          {stdout}
        </div>
      )}
      {(activeTab === 'all' || activeTab === 'stderr') && stderr && (
        <div
          data-testid="stderr-view"
          className="text-rose-400 whitespace-pre-wrap p-2 rounded bg-rose-950/20 border border-rose-900/40"
        >
          <div className="flex items-center gap-1.5 text-rose-300 font-semibold mb-1 text-[11px] font-sans">
            <AlertCircle className="w-3.5 h-3.5 text-rose-400" />
            <span>Standard Error / Traceback</span>
          </div>
          {stderr}
        </div>
      )}
    </>
  );
}

export interface OutputPaneProps {
  readonly executionState: ExecutionState;
  readonly onClear: () => void;
}

export function OutputPane({
  executionState,
  onClear,
}: OutputPaneProps): React.JSX.Element {
  const [copied, setCopied] = useState(false);
  const [activeTab, setActiveTab] = useState<OutputTab>('all');

  const isRunning = executionState.kind === 'running';
  const result: ExecutionResult | null = executionState.kind === 'completed' ? executionState.result : null;
  const executionError = executionState.kind === 'failed' ? executionState.error : null;

  const stdout = result?.stdout ?? '';
  const stderr = result?.stderr ?? executionError?.message ?? '';
  const exitCode = result?.exitCode ?? (executionError ? 1 : null);
  const durationMs = result?.durationMs;
  const isSimulated = result?.simulated ?? false;
  const executionLevel = result?.executionLevel;
  const isConsensusCertified =
    executionLevel === 'consensus_certified' &&
    result?.verified === true &&
    result?.certification === 'SEAL_KERNEL_VERIFIED_TIER5';
  const levelBanner = executionLevel ? EXECUTION_LEVEL_BANNERS[executionLevel] : undefined;

  const handleCopy = () => {
    const textToCopy = [
      stdout ? `--- STDOUT ---\n${stdout}` : '',
      stderr ? `--- STDERR ---\n${stderr}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    if (textToCopy) {
      navigator.clipboard.writeText(textToCopy);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  return (
    <div
      data-pane="output"
      className="flex flex-col h-full bg-[#0d131f] text-slate-200 select-text overflow-hidden"
      aria-label="Output Console Panel"
      role="region"
    >
      <div className="flex items-center justify-between px-3 py-2 bg-[#090d15] border-b border-neutral-800 text-xs">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1.5 font-semibold text-slate-300">
            <Terminal className="w-3.5 h-3.5 text-slate-400" />
            <span>Output Console</span>
          </div>
          <StreamFilterTabs activeTab={activeTab} onSelect={setActiveTab} />
        </div>

        <div className="flex items-center gap-3 text-[11px] text-slate-400">
          {durationMs !== undefined && (
            <span className="flex items-center gap-1 tabular-nums font-mono">
              <Clock className="w-3 h-3 text-slate-500" />
              <span>{durationMs}ms</span>
            </span>
          )}
          {exitCode !== null && (
            <span className={`tabular-nums font-mono font-medium ${exitCode === 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
              exit {exitCode}
            </span>
          )}
          <div className="flex items-center gap-1 pl-2 border-l border-neutral-800">
            <button
              type="button"
              onClick={handleCopy}
              disabled={!stdout && !stderr}
              title="Copy console output"
              className="p-1 rounded text-slate-400 hover:text-slate-200 hover:bg-neutral-800 transition-colors disabled:opacity-40"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
            </button>
            <button
              type="button"
              onClick={onClear}
              title="Clear console"
              className="p-1 rounded text-slate-400 hover:text-slate-200 hover:bg-neutral-800 transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {isSimulated && <StatusBanner spec={SIMULATED_BANNER} />}
      {isConsensusCertified && <StatusBanner spec={CERTIFIED_BANNER} />}
      {levelBanner && <StatusBanner spec={levelBanner} />}

      <div className="flex-1 overflow-y-auto p-3 font-mono text-xs leading-relaxed space-y-2 select-text" aria-live="polite">
        <OutputConsoleStream isRunning={isRunning} activeTab={activeTab} stdout={stdout} stderr={stderr} />
      </div>
    </div>
  );
}
