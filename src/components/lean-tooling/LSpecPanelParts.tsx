import React from 'react';
import {
  Play,
  CheckCircle2,
  XCircle,
  FileText,
  Copy,
  Check,
  Download,
  AlertTriangle,
  Sparkles,
  GitBranch,
  Layers,
} from 'lucide-react';
import type { LSpecResult } from '../../services/lean-tooling/lspec-runner';
import type { LSpecCiTemplateResult } from '../../../shared/lean-tooling/lspec-ci-template';

export function downloadLSpecWorkflow(content: string): void {
  const blob = new Blob([content], { type: 'text/yaml' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'lspec.yml';
  a.click();
  URL.revokeObjectURL(url);
}

export function LSpecHeader({
  isRunning,
  isGeneratingCi,
  onRunTests,
  onGenerateCi,
}: {
  readonly isRunning: boolean;
  readonly isGeneratingCi: boolean;
  readonly onRunTests: () => void;
  readonly onGenerateCi: () => void;
}): React.JSX.Element {
  return (
    <div className="flex items-center justify-between px-4 py-3 bg-slate-950/70 border-b border-slate-800">
      <div className="flex items-center gap-2">
        <Layers className="w-4 h-4 text-emerald-400" />
        <h2 className="text-sm font-semibold tracking-wide">
          LSpec v2.0.0 Testing Engine & CI
        </h2>
      </div>

      <div className="flex items-center gap-2">
        <button
          onClick={onRunTests}
          disabled={isRunning}
          className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-emerald-600 hover:bg-emerald-500 text-white rounded transition-colors disabled:opacity-50"
        >
          <Play className="w-3.5 h-3.5" />
          <span>{isRunning ? 'Running Suites...' : 'Run LSpec Tests'}</span>
        </button>

        <button
          onClick={onGenerateCi}
          disabled={isGeneratingCi}
          className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-indigo-600 hover:bg-indigo-500 text-white rounded transition-colors disabled:opacity-50"
        >
          <GitBranch className="w-3.5 h-3.5" />
          <span>{isGeneratingCi ? 'Generating CI...' : 'Generate LSpec CI'}</span>
        </button>
      </div>
    </div>
  );
}

export function LSpecTestSummary({
  testResult,
}: {
  readonly testResult: LSpecResult;
}): React.JSX.Element {
  return (
    <div className="bg-slate-950/60 border border-slate-800 rounded-lg p-4 space-y-3">
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold text-slate-300">
          Test Execution Summary
        </span>
        <div className="flex items-center gap-2 text-xs font-mono">
          <span className="text-emerald-400">{testResult.passedCount} passed</span>
          <span className="text-slate-600">·</span>
          <span className="text-rose-400">{testResult.failedCount} failed</span>
          <span className="text-slate-600">·</span>
          <span className="text-slate-500 tabular-nums">{testResult.durationMs}ms</span>
        </div>
      </div>

      <div className="space-y-1.5 font-mono text-xs">
        {testResult.tests.map((t, idx) => (
          <div
            key={idx}
            className="flex items-center justify-between px-2.5 py-1.5 bg-slate-900/80 border border-slate-800/80 rounded"
          >
            <div className="flex items-center gap-2">
              {t.status === 'passed' ? (
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
              ) : (
                <XCircle className="w-3.5 h-3.5 text-rose-400" />
              )}
              <span className="text-slate-200 font-medium">{t.declarationName}</span>
              <span className="text-slate-500 font-sans text-[11px]">{t.testDescription}</span>
            </div>
            <span className="text-slate-500 tabular-nums text-[11px]">{t.durationMs}ms</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function LSpecCiPreview({
  ciResult,
  copied,
  applied,
  showApply,
  onCopy,
  onDownload,
  onApply,
}: {
  readonly ciResult: LSpecCiTemplateResult;
  readonly copied: boolean;
  readonly applied: boolean;
  readonly showApply: boolean;
  readonly onCopy: () => void;
  readonly onDownload: () => void;
  readonly onApply: () => void;
}): React.JSX.Element {
  return (
    <div className="bg-slate-950/80 border border-slate-800 rounded-lg overflow-hidden space-y-0">
      <div className="flex items-center justify-between px-4 py-2.5 bg-slate-950 border-b border-slate-800">
        <div className="flex items-center gap-2 text-xs text-slate-300">
          <FileText className="w-4 h-4 text-indigo-400" />
          <span className="font-mono font-medium">{ciResult.fileName}</span>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={onCopy}
            className="flex items-center gap-1 px-2.5 py-1 text-xs bg-slate-800 hover:bg-slate-700 text-slate-200 rounded transition-colors"
          >
            {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>

          <button
            onClick={onDownload}
            className="flex items-center gap-1 px-2.5 py-1 text-xs bg-slate-800 hover:bg-slate-700 text-slate-200 rounded transition-colors"
          >
            <Download className="w-3 h-3" />
            <span>Download</span>
          </button>

          {showApply && (
            <button
              onClick={onApply}
              className="flex items-center gap-1 px-2.5 py-1 text-xs bg-emerald-600 hover:bg-emerald-500 text-white rounded transition-colors"
            >
              <Sparkles className="w-3 h-3" />
              <span>{applied ? 'Added' : 'Add to Project'}</span>
            </button>
          )}
        </div>
      </div>

      {(ciResult.warnings?.length ?? 0) > 0 && (
        <div className="px-4 py-2 bg-amber-500/10 border-b border-amber-500/20 text-xs text-amber-300 flex items-center gap-2">
          <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          <span>
            Notice: {(ciResult.warnings ?? []).join(', ')}. Ensure argumentcomputer/LSpec is added to your Lake manifest.
          </span>
        </div>
      )}

      <div className="p-4 bg-slate-950 font-mono text-xs text-slate-300 overflow-x-auto leading-relaxed">
        <pre>{ciResult.content}</pre>
      </div>
    </div>
  );
}
