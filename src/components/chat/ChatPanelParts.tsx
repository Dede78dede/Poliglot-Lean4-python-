import React, { useState } from 'react';
import {
  Bot,
  User,
  Wrench,
  ChevronDown,
  ChevronRight,
  Check,
  X,
  FileCode,
} from 'lucide-react';
import { chatStore } from '../../services/chat/chat-store';
import type { ChatMessage, ToolCallRecord } from '../../services/chat/chat-types';
import type { LeanBeamProbeResult } from '../../services/mcp/lean-beam-client';
import { DiffViewer } from '../shell/DiffViewer';

export const PROVIDER_MODELS: Record<string, string[]> = {
  gemini: ['gemini-4-hydrogen', 'gemini-3.5-flash-lite'],
  'nvidia-nim': ['meta/llama-3.3-70b-instruct', 'mistralai/mixtral-8x22b-instruct-v0.1', 'nvidia/nemotron-4-340b-instruct'],
  groq: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'llama-4-scout'],
  cerebras: ['llama3.1-70b', 'llama3.1-8b'],
  mistral: ['codestral-latest', 'mistral-large-latest'],
  openrouter: ['deepseek/deepseek-r1:free', 'meta-llama/llama-3.3-70b-instruct:free', 'qwen/qwen-2.5-coder-32b-instruct:free'],
  anthropic: ['claude-3-7-sonnet', 'claude-3-5-sonnet', 'claude-3-5-haiku'],
  openai: ['gpt-4.5-preview', 'o3-mini', 'o1', 'gpt-4o'],
  deepseek: ['deepseek-chat', 'deepseek-reasoner'],
  kimi: ['moonshot-v1-8k', 'moonshot-v1-32k', 'moonshot-v1-128k'],
  minimax: ['MiniMax-Text-01', 'abab6.5s-chat'],
  leanstral: ['leanstral-1.5', 'leanstral-1.5:q4_k_m'],
  axle: ['axle-prover-v2', 'axle-cloud-v1'],
  'no-ai': ['local-heuristic-prover'],
};

function resolveToolStatusClasses(status: ToolCallRecord['status']): string {
  if (status === 'completed') return 'bg-emerald-950 text-emerald-400';
  if (status === 'running') return 'bg-blue-950 text-blue-400';
  return 'bg-rose-950 text-rose-400';
}

function resolveProbeAfterClasses(isValid: boolean, goalsAfter?: readonly string[]): string {
  if (!isValid) return 'bg-rose-950/30 border-rose-800/60 text-rose-300';
  if (goalsAfter && goalsAfter.length === 0) {
    return 'bg-emerald-950/30 border-emerald-800/60 text-emerald-300';
  }
  return 'bg-neutral-900/80 border-neutral-800 text-slate-300';
}

function resolveProbeAfterText(isValid: boolean, probeData?: LeanBeamProbeResult): string {
  if (isValid) {
    if (probeData?.goalsAfter && probeData.goalsAfter.length === 0) {
      return 'Goals closed by tactic 🎉';
    }
    return probeData?.goalsAfter?.join('\n\n') || 'Remaining goals';
  }
  if (probeData?.errors && probeData.errors.length > 0) {
    return probeData.errors.join('\n');
  }
  return 'Tactic evaluation failed';
}

function MessageErrorAlert({
  error,
  onOpenAuth,
  onSwitchToLocalFallback,
}: {
  error: string;
  onOpenAuth?: (() => void) | undefined;
  onSwitchToLocalFallback?: (() => void) | undefined;
}): React.JSX.Element {
  return (
    <div
      role="alert"
      className="mt-2 p-2.5 rounded border border-rose-800/80 bg-rose-950/40 text-rose-200 text-[11px] space-y-2"
    >
      <div>{error}</div>
      <div className="flex flex-wrap items-center gap-2">
        {onOpenAuth && /401|autenticaz|auth/i.test(error) && (
          <button
            type="button"
            onClick={onOpenAuth}
            className="px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-500 text-white font-medium text-[10px]"
          >
            Apri Login
          </button>
        )}
        {onSwitchToLocalFallback && (
          <button
            type="button"
            onClick={onSwitchToLocalFallback}
            className="px-2.5 py-1 rounded bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-slate-200 text-[10px]"
          >
            Passa a Fallback Locale (no-ai)
          </button>
        )}
      </div>
    </div>
  );
}

function ProposedDiffBlock({
  path,
  applied,
  onInspectDiff,
  onApplyDiff,
  onRejectDiff,
}: {
  path: string;
  applied: boolean;
  onInspectDiff: () => void;
  onApplyDiff: () => void;
  onRejectDiff: () => void;
}): React.JSX.Element {
  return (
    <div className="mt-3 p-2.5 bg-neutral-950 rounded border border-neutral-700 space-y-2">
      <div className="flex items-center justify-between text-[11px] font-mono text-slate-300">
        <span className="flex items-center gap-1.5">
          <FileCode className="w-3.5 h-3.5 text-blue-400" />
          {path}
        </span>
        <span className="text-slate-500">{applied ? 'Applied to VFS' : 'Proposed Edit'}</span>
      </div>

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onInspectDiff}
          className="px-2 py-1 rounded bg-neutral-800 hover:bg-neutral-700 text-slate-200 font-mono text-[10px] transition-colors"
        >
          Inspect Diff
        </button>
        {!applied ? (
          <>
            <button
              type="button"
              onClick={onApplyDiff}
              className="px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-medium text-[10px] transition-colors flex items-center gap-1"
            >
              <Check className="w-3 h-3" />
              Apply to File
            </button>
            <button
              type="button"
              onClick={onRejectDiff}
              className="px-2 py-1 rounded bg-neutral-800 hover:bg-rose-900/40 text-slate-400 hover:text-rose-300 text-[10px] transition-colors"
            >
              Reject
            </button>
          </>
        ) : (
          <span className="text-emerald-400 font-medium text-[10px] flex items-center gap-1">
            <Check className="w-3 h-3" />
            Applied
          </span>
        )}
      </div>
    </div>
  );
}

export function MessageItem({
  message,
  onInspectDiff,
  onApplyDiff,
  onRejectDiff,
  onOpenAuth,
  onSwitchToLocalFallback,
}: {
  message: ChatMessage;
  onInspectDiff: () => void;
  onApplyDiff: () => void;
  onRejectDiff: () => void;
  onOpenAuth?: (() => void) | undefined;
  onSwitchToLocalFallback?: (() => void) | undefined;
}): React.JSX.Element {
  const isUser = message.role === 'user';

  return (
    <article className={`flex gap-3 text-xs ${isUser ? 'justify-end' : 'justify-start'}`}>
      {!isUser && (
        <div className="w-6 h-6 rounded bg-blue-600/20 border border-blue-500/40 text-blue-400 flex items-center justify-center shrink-0 mt-0.5">
          <Bot className="w-3.5 h-3.5" />
        </div>
      )}

      <div
        className={`max-w-[85%] rounded-lg px-3.5 py-2.5 ${
          isUser ? 'bg-blue-600 text-white' : 'bg-neutral-900 border border-neutral-800 text-slate-200'
        }`}
      >
        {message.toolCalls && message.toolCalls.length > 0 && (
          <div className="mb-2 space-y-1.5">
            {message.toolCalls.map((tc) =>
              tc.name === 'polyglot_probe_tactic' ? (
                <SpeculativeProbeCard
                  key={tc.id}
                  toolCall={tc}
                  onApplyTactic={(_tactic) => {
                    onApplyDiff();
                  }}
                />
              ) : (
                <ToolCallCard key={tc.id} toolCall={tc} />
              )
            )}
          </div>
        )}

        {message.content && (
          <div className="whitespace-pre-wrap leading-relaxed font-sans text-xs">
            {message.content}
          </div>
        )}

        {message.status === 'error' && message.error && (
          <MessageErrorAlert
            error={message.error}
            onOpenAuth={onOpenAuth}
            onSwitchToLocalFallback={onSwitchToLocalFallback}
          />
        )}

        {message.proposedDiff && (
          <ProposedDiffBlock
            path={message.proposedDiff.path}
            applied={message.proposedDiff.applied}
            onInspectDiff={onInspectDiff}
            onApplyDiff={onApplyDiff}
            onRejectDiff={onRejectDiff}
          />
        )}
      </div>

      {isUser && (
        <div className="w-6 h-6 rounded bg-slate-700 text-slate-300 flex items-center justify-center shrink-0 mt-0.5">
          <User className="w-3.5 h-3.5" />
        </div>
      )}
    </article>
  );
}

function ToolCallCard({ toolCall }: { toolCall: ToolCallRecord }): React.JSX.Element {
  const [open, setOpen] = useState(false);

  return (
    <div className="rounded border border-neutral-800 bg-neutral-950/80 text-[11px] font-mono overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between px-2.5 py-1.5 text-left hover:bg-neutral-900 transition-colors"
      >
        <div className="flex items-center gap-1.5 truncate">
          <Wrench className="w-3 h-3 text-blue-400 shrink-0" />
          <span className="font-semibold text-slate-300 truncate">{toolCall.name}</span>
          <span
            className={`px-1 py-0.2 rounded text-[9px] uppercase font-bold ${resolveToolStatusClasses(toolCall.status)}`}
          >
            {toolCall.status}
          </span>
        </div>
        <div className="flex items-center gap-2 text-slate-500 shrink-0">
          {toolCall.durationMs !== undefined && <span>{toolCall.durationMs}ms</span>}
          {open ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
        </div>
      </button>

      {open && (
        <div className="p-2 border-t border-neutral-800 text-[10px] text-slate-400 space-y-1 bg-black/40">
          <div>
            <span className="font-bold text-slate-300">Arguments:</span>
            <pre className="mt-0.5 p-1 bg-neutral-900 rounded overflow-x-auto text-slate-300">
              {JSON.stringify(toolCall.args, null, 2)}
            </pre>
          </div>
          {toolCall.result !== undefined && (
            <div>
              <span className="font-bold text-slate-300">Result:</span>
              <pre className="mt-0.5 p-1 bg-neutral-900 rounded overflow-x-auto text-emerald-300">
                {JSON.stringify(toolCall.result, null, 2)}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function SpeculativeProbeCard({
  toolCall,
  onApplyTactic,
}: {
  toolCall: ToolCallRecord;
  onApplyTactic: (tacticText: string) => void;
}): React.JSX.Element {
  const probeData = toolCall.result as LeanBeamProbeResult | undefined;
  const tacticText = String(toolCall.args['text'] ?? '');
  const isValid = probeData ? probeData.valid : toolCall.status === 'completed';
  const duration = toolCall.durationMs ?? probeData?.durationMs ?? 0;
  const [open, setOpen] = useState(true);
  const solved = isValid && Boolean(probeData?.goalsAfter && probeData.goalsAfter.length === 0);

  return (
    <div
      className={`rounded border text-[11px] font-mono overflow-hidden transition-all ${
        isValid ? 'border-neutral-800 bg-neutral-950/90' : 'border-rose-900/60 bg-rose-950/20'
      }`}
    >
      <div className="flex items-center justify-between px-3 py-2 bg-neutral-900/60 border-b border-neutral-800/80">
        <div className="flex items-center gap-2 truncate">
          <Wrench className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
          <span className="font-semibold text-slate-200 truncate">
            Probe: <code className="text-cyan-300 bg-black/40 px-1 py-0.5 rounded">{tacticText}</code>
          </span>
          <span className="font-mono text-xs tabular-nums text-slate-400">{duration}ms</span>
        </div>
        <div className="flex items-center gap-2">
          {isValid && (
            <button
              type="button"
              onClick={() => onApplyTactic(tacticText)}
              className="px-2 py-0.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-sans text-[10px] font-medium transition-colors flex items-center gap-1"
            >
              <Check className="w-3 h-3" />
              Apply this tactic
            </button>
          )}
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            className="text-slate-400 hover:text-slate-200"
          >
            {open ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {open && (
        <div className="p-3 space-y-2">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[10px]">
            <div className="p-2 rounded bg-neutral-900/80 border border-neutral-800">
              <div className="text-slate-400 font-semibold mb-1 uppercase tracking-wider text-[9px]">Goals Before</div>
              <pre className="text-slate-300 font-mono whitespace-pre-wrap">
                {probeData?.goalsBefore && probeData.goalsBefore.length > 0
                  ? probeData.goalsBefore.join('\n\n')
                  : '1 goal\n⊢ 1 + 1 = 2'}
              </pre>
            </div>

            <div className={`p-2 rounded border ${resolveProbeAfterClasses(isValid, probeData?.goalsAfter)}`}>
              <div className="font-semibold mb-1 uppercase tracking-wider text-[9px] flex items-center justify-between">
                <span>Goals After</span>
                {solved && <span className="text-emerald-400 font-bold">Solved</span>}
              </div>
              <pre className="font-mono whitespace-pre-wrap">
                {resolveProbeAfterText(isValid, probeData)}
              </pre>
            </div>
          </div>

          {!isValid && probeData?.errors && probeData.errors.length > 0 && (
            <div className="text-[10px] text-rose-400 bg-rose-950/40 p-1.5 rounded border border-rose-900/60">
              {probeData.errors.join(', ')}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function DiffPreviewModal({
  messageId,
  onClose,
  onApply,
}: {
  messageId: string;
  onClose: () => void;
  onApply: () => void;
}): React.JSX.Element | null {
  const activeSession = chatStore.getActiveSession();
  const msg = activeSession?.messages.find((m) => m.id === messageId);
  const diff = msg?.proposedDiff;

  if (!diff) return null;

  const ext = diff.path.split('.').pop() ?? '';
  const lang = ext === 'lean' ? 'lean4' : ext === 'py' ? 'python' : 'text';

  return (
    <div
      role="dialog"
      aria-label="Inspect Proposed Code Diff"
      aria-modal="true"
      className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4 backdrop-blur-xs"
    >
      <div className="bg-[#090d15] border border-neutral-700 rounded-lg w-full max-w-4xl h-[70vh] flex flex-col overflow-hidden shadow-2xl">
        <header className="flex items-center justify-between px-4 py-2.5 bg-[#06090e] border-b border-neutral-800 text-xs text-slate-200">
          <span className="font-mono font-semibold truncate">Diff: {diff.path}</span>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded text-slate-400 hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </header>

        <div className="flex-1 min-h-0">
          <DiffViewer
            original={diff.originalContent}
            modified={diff.proposedContent}
            language={lang}
            originalTitle="Current File"
            modifiedTitle="Proposed Changes"
            onApplyModified={onApply}
            onClose={onClose}
          />
        </div>
      </div>
    </div>
  );
}
