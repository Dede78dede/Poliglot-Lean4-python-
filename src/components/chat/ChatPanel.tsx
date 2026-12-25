/**
 * ChatPanel Component (Sprint 11.0.2, Task C1 & C2)
 *
 * Implements full 3-panel LLM Chat & Prover with:
 * - 14 AI providers with capability matrix & pricing
 * - Per-provider model selection
 * - Slash commands autocomplete & badges
 * - Collapsible tool execution blocks
 * - Inline Diff preview with DiffViewer reuse
 * - Autonomous Mode with 50-tool / 10-edit guardrails
 * - WCAG AA accessibility: role="log", aria-live="polite", role="textbox"
 */

import React, { useState, useSyncExternalStore, useRef, useEffect, useCallback } from 'react';
import {
  Send,
  Square,
  Bot,
  ShieldAlert,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Trash2,
  Download,
  AlertTriangle,
} from 'lucide-react';
import { chatStore, MAX_AUTONOMOUS_TOOL_CALLS } from '../../services/chat/chat-store';
import { AI_PROVIDERS } from '../../services/ai/ai-provider-registry';
import { CANONICAL_SLASH_COMMANDS, type ChatSession } from '../../services/chat/chat-types';
import { featureFlagRegistry } from '../../../shared/flags/feature-flag-registry';
import { useProjectContext } from '../../context/ProjectContext';
import { useOptionalAuthContext } from '../../context/AuthContext';
import { DiffPreviewModal, MessageItem, PROVIDER_MODELS } from './ChatPanelParts';

interface ChatAttachment {
  name: string;
  content: string;
  type: 'text' | 'image';
  size: number;
}

function downloadSessionJson(sessionId: string): void {
  const data = chatStore.exportSessionJson(sessionId);
  const blob = new Blob([data], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${sessionId}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

function ChatSessionsSidebar({
  sessions,
  activeSessionId,
}: {
  sessions: readonly ChatSession[];
  activeSessionId?: string | undefined;
}): React.JSX.Element {
  return (
    <aside
      aria-label="Chat Sessions"
      className="w-60 bg-[#06090e] border-r border-neutral-800 flex flex-col shrink-0 text-xs"
    >
      <div className="flex items-center justify-between p-2 border-b border-neutral-800 font-semibold text-slate-300">
        <span>Conversations</span>
        <button
          type="button"
          onClick={() => chatStore.createNewSession()}
          title="New Conversation"
          className="p-1 rounded hover:bg-neutral-800 text-blue-400 hover:text-blue-300"
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
      </div>
      <div className="flex-1 overflow-y-auto p-1 space-y-0.5">
        {sessions.map((s) => (
          <div
            key={s.id}
            className={`group flex items-center justify-between px-2.5 py-1.5 rounded transition-colors ${
              s.id === activeSessionId
                ? 'bg-blue-600/20 text-blue-300 border border-blue-500/30 font-medium'
                : 'text-slate-400 hover:bg-neutral-800 hover:text-slate-200'
            }`}
          >
            <button
              type="button"
              onClick={() => chatStore.selectSession(s.id)}
              className="flex-1 text-left truncate pr-2 cursor-pointer"
            >
              {s.title}
            </button>
            <button
              type="button"
              onClick={() => {
                chatStore.deleteSession(s.id);
              }}
              title="Delete Session"
              className="opacity-0 group-hover:opacity-100 p-0.5 text-slate-500 hover:text-rose-400"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          </div>
        ))}
      </div>
    </aside>
  );
}

function ChatHeaderToolbar({
  activeSession,
  availableModels,
  showSessionsList,
  isAgenticAllowed,
  onToggleSessions,
  onProviderChange,
  onModelChange,
}: {
  activeSession: ChatSession | null | undefined;
  availableModels: readonly string[];
  showSessionsList: boolean;
  isAgenticAllowed: boolean;
  onToggleSessions: () => void;
  onProviderChange: (e: React.ChangeEvent<HTMLSelectElement>) => void;
  onModelChange: (e: React.ChangeEvent<HTMLSelectElement>) => void;
}): React.JSX.Element {
  return (
    <header className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-[#06090e] border-b border-neutral-800 text-xs shrink-0">
      <div className="flex items-center gap-2 min-w-0">
        <button
          type="button"
          onClick={onToggleSessions}
          title={showSessionsList ? 'Hide Sessions' : 'Show Sessions'}
          className="p-1 rounded text-slate-400 hover:text-white hover:bg-neutral-800 transition-colors"
        >
          {showSessionsList ? <PanelLeftClose className="w-4 h-4" /> : <PanelLeftOpen className="w-4 h-4" />}
        </button>
        <div className="flex items-center gap-1.5 truncate">
          <Bot className="w-4 h-4 text-blue-400 shrink-0" />
          <span className="font-semibold text-slate-200 truncate">
            {activeSession?.title ?? 'Chat'}
          </span>
        </div>
      </div>

      <div className="flex items-center gap-2">
        <select
          aria-label="Select AI Provider"
          value={activeSession?.providerId || 'gemini'}
          onChange={onProviderChange}
          className="px-2 py-1 bg-neutral-900 border border-neutral-700 rounded text-[11px] text-slate-200 focus:outline-none focus:border-blue-500 font-mono"
        >
          {AI_PROVIDERS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} {p.capabilities.pricingUsdPerMillionInput === 0 ? '(Free)' : ''}
            </option>
          ))}
        </select>

        <select
          aria-label="Select Model"
          value={activeSession?.modelId || availableModels[0]}
          onChange={onModelChange}
          className="px-2 py-1 bg-neutral-900 border border-neutral-700 rounded text-[11px] text-slate-300 focus:outline-none focus:border-blue-500 font-mono max-w-[140px] truncate"
        >
          {availableModels.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>

        {isAgenticAllowed && activeSession && (
          <label
            title="Autonomous Mode: Agent can execute safe tool calls up to 50 calls / 10 file edits"
            className={`flex items-center gap-1.5 px-2 py-0.5 rounded text-[10px] font-mono border cursor-pointer transition-colors ${
              activeSession.autonomousMode
                ? 'bg-amber-950/60 border-amber-600 text-amber-300'
                : 'bg-neutral-900 border-neutral-800 text-slate-400'
            }`}
          >
            <input
              type="checkbox"
              checked={activeSession.autonomousMode}
              onChange={(e) => chatStore.setAutonomousMode(activeSession.id, e.target.checked)}
              className="sr-only"
            />
            <ShieldAlert className="w-3 h-3 text-amber-400" />
            <span>Auto ({activeSession.toolCallsCount}/{MAX_AUTONOMOUS_TOOL_CALLS})</span>
          </label>
        )}

        {activeSession && (
          <button
            type="button"
            onClick={() => downloadSessionJson(activeSession.id)}
            title="Export Conversation JSON"
            className="p-1 rounded text-slate-400 hover:text-slate-200 hover:bg-neutral-800"
          >
            <Download className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    </header>
  );
}

function ChatSlashCommandsBar({
  onSelectCommand,
}: {
  onSelectCommand: (command: string) => void;
}): React.JSX.Element {
  return (
    <div className="px-3 py-2 bg-neutral-900 border-t border-neutral-800 flex flex-wrap gap-1.5 text-xs">
      {CANONICAL_SLASH_COMMANDS.map((sc) => (
        <button
          key={sc.command}
          type="button"
          onClick={() => onSelectCommand(sc.command)}
          className="px-2 py-1 rounded bg-neutral-800 hover:bg-blue-600/30 text-blue-300 border border-neutral-700 hover:border-blue-500 font-mono text-[11px] transition-colors"
        >
          {sc.command}
        </button>
      ))}
    </div>
  );
}

function ChatComposerFooter({
  input,
  inputRef,
  activeFilePath,
  slashHelpOpen,
  isStreaming,
  onInputChange,
  onKeyDown,
  onToggleSlashHelp,
  onSend,
}: {
  input: string;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
  activeFilePath?: string | null | undefined;
  slashHelpOpen: boolean;
  isStreaming: boolean;
  onInputChange: (value: string) => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  onToggleSlashHelp: () => void;
  onSend: () => void;
}): React.JSX.Element {
  return (
    <footer className="p-3 bg-[#06090e] border-t border-neutral-800 shrink-0 w-full min-w-0 max-w-full overflow-hidden">
      {activeFilePath && (
        <div className="flex items-center justify-between text-[10px] text-slate-500 mb-1 px-1 font-mono">
          <span className="truncate">Context: {activeFilePath}</span>
          <button
            type="button"
            onClick={onToggleSlashHelp}
            className="text-blue-400 hover:underline"
          >
            {slashHelpOpen ? 'Hide Commands' : 'Slash Commands (/) '}
          </button>
        </div>
      )}

      <div className="relative flex items-end gap-2 bg-neutral-900/90 border border-neutral-700 rounded-lg p-2 focus-within:border-blue-500 focus-within:ring-1 focus-within:ring-blue-500 transition-all">
        <textarea
          ref={inputRef}
          aria-multiline="true"
          aria-label="Chat prompt or slash command"
          rows={2}
          value={input}
          onChange={(e) => onInputChange(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder="Ask a question, enter code, or type / for commands (/prove, /formalize, /search)..."
          className="flex-1 bg-transparent border-0 resize-none text-xs text-slate-200 placeholder-slate-500 focus:outline-none min-h-[44px]"
        />

        <div className="flex items-center gap-1.5 shrink-0">
          {isStreaming ? (
            <button
              type="button"
              onClick={() => chatStore.stopGeneration()}
              title="Stop generating"
              className="px-2.5 py-1.5 rounded bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium flex items-center gap-1 transition-colors"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
              <span>Stop</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onSend}
              disabled={!input.trim()}
              title="Send message (Enter)"
              className="p-2 rounded bg-blue-600 hover:bg-blue-500 disabled:bg-neutral-800 disabled:text-slate-600 text-white transition-colors"
            >
              <Send className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>
    </footer>
  );
}

export function ChatPanel(): React.JSX.Element {
  const chatState = useSyncExternalStore(chatStore.subscribe, chatStore.getSnapshot);
  const activeSession = chatStore.getActiveSession();
  const projectContext = useProjectContext();
  const auth = useOptionalAuthContext();

  const [input, setInput] = useState('');
  const [showSessionsList, setShowSessionsList] = useState(false);
  const [activeDiffMessageId, setActiveDiffMessageId] = useState<string | null>(null);
  const [slashHelpOpen, setSlashHelpOpen] = useState(false);
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const isAgenticAllowed = featureFlagRegistry.isEnabled('ENABLE_AGENTIC_AUTOMATION');
  const isNoAi = activeSession?.providerId === 'no-ai';

  useEffect(() => {
    if (typeof messagesEndRef.current?.scrollIntoView === 'function') {
      messagesEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [activeSession?.messages, chatState.isStreaming]);

  const handleSend = useCallback(() => {
    if (!input.trim() || chatState.isStreaming) return;

    const activeFile = projectContext?.activeFilePath ? projectContext.getActiveFile() : undefined;
    const activeContext = activeFile ? { path: activeFile.path, content: activeFile.content } : undefined;

    chatStore.sendMessage(input, attachments, activeContext);
    setInput('');
    setAttachments([]);
    setSlashHelpOpen(false);
  }, [input, chatState.isStreaming, attachments, projectContext]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const handleProviderChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    if (!activeSession) return;
    const newProviderId = e.target.value;
    const models = PROVIDER_MODELS[newProviderId] || ['default'];
    chatStore.setProviderAndModel(activeSession.id, newProviderId, models[0] ?? 'default');
  };

  const handleModelChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    if (!activeSession) return;
    chatStore.setProviderAndModel(activeSession.id, activeSession.providerId, e.target.value);
  };

  const applyMessageDiff = (messageId: string) => {
    if (!projectContext) return;
    chatStore.applyDiff(messageId, (path, content) => {
      projectContext.updateFileContent(path, content);
    });
  };

  const availableModels = PROVIDER_MODELS[activeSession?.providerId || 'gemini'] || ['default'];

  return (
    <div className="flex h-full w-full bg-[#090d15] text-slate-200 overflow-hidden select-none">
      {showSessionsList && (
        <ChatSessionsSidebar
          sessions={chatState.sessions}
          activeSessionId={activeSession?.id}
        />
      )}

      <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden">
        <ChatHeaderToolbar
          activeSession={activeSession}
          availableModels={availableModels}
          showSessionsList={showSessionsList}
          isAgenticAllowed={isAgenticAllowed}
          onToggleSessions={() => setShowSessionsList((v) => !v)}
          onProviderChange={handleProviderChange}
          onModelChange={handleModelChange}
        />

        {isNoAi && (
          <div className="flex items-center gap-2 px-3 py-1.5 bg-amber-950/40 border-b border-amber-900/60 text-[11px] text-amber-300">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <span>Deterministic Local Heuristics active (No external LLM). Responses are purely rule-based.</span>
          </div>
        )}

        <div
          role="log"
          aria-live="polite"
          aria-label="Conversation Messages"
          className="flex-1 overflow-y-auto p-4 space-y-4"
        >
          {activeSession?.messages.map((m) => (
            <MessageItem
              key={m.id}
              message={m}
              onInspectDiff={() => setActiveDiffMessageId(m.id)}
              onApplyDiff={() => applyMessageDiff(m.id)}
              onRejectDiff={() => chatStore.rejectDiff(m.id)}
              onOpenAuth={auth ? () => auth.openAuthModal() : undefined}
              onSwitchToLocalFallback={
                activeSession
                  ? () => {
                      chatStore.setProviderAndModel(activeSession.id, 'no-ai', 'local-heuristic-prover');
                    }
                  : undefined
              }
            />
          ))}
          <div ref={messagesEndRef} />
        </div>

        {activeDiffMessageId && (
          <DiffPreviewModal
            messageId={activeDiffMessageId}
            onClose={() => setActiveDiffMessageId(null)}
            onApply={() => {
              applyMessageDiff(activeDiffMessageId);
              setActiveDiffMessageId(null);
            }}
          />
        )}

        {slashHelpOpen && (
          <ChatSlashCommandsBar
            onSelectCommand={(command) => {
              setInput(`${command} `);
              setSlashHelpOpen(false);
              inputRef.current?.focus();
            }}
          />
        )}

        <ChatComposerFooter
          input={input}
          inputRef={inputRef}
          activeFilePath={projectContext?.activeFilePath}
          slashHelpOpen={slashHelpOpen}
          isStreaming={chatState.isStreaming}
          onInputChange={(value) => {
            setInput(value);
            if (value.startsWith('/')) setSlashHelpOpen(true);
          }}
          onKeyDown={handleKeyDown}
          onToggleSlashHelp={() => setSlashHelpOpen((v) => !v)}
          onSend={handleSend}
        />
      </div>
    </div>
  );
}
