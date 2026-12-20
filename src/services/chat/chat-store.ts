/**
 * Chat Store (Sprint 11.0.2, Task C1 & C2)
 *
 * Implements conversational AI store with 14-provider support,
 * slash commands, tool execution blocks, diff previewing,
 * autonomous mode with strict guardrails, and IndexedDB persistence.
 */

import { ExternalStoreBase } from '../../../shared/stores/external-store-base';
import { StructuredLogger } from '../../../shared/logging/logger';
import { randomId } from '../../../shared/utils/csprng';
import type {
  ChatMessage,
  ChatSession,
  ChatStoreState,
  ChatAttachment,
} from './chat-types';
import { loadChatSessionsFromStorage, persistChatSessions } from './chat-persistence';
import { executeChatSlashCommand } from './chat-slash-commands';
import { streamChatCompletion } from './chat-sse-client';

export const MAX_AUTONOMOUS_TOOL_CALLS = 50;
export const MAX_AUTONOMOUS_FILE_EDITS = 10;
export const FORBIDDEN_AUTONOMOUS_OPERATIONS = Object.freeze([
  'delete_file',
  'empty_trash',
  'reset_settings',
  'purge_cold_storage',
]);

export class ChatStore extends ExternalStoreBase<ChatStoreState> {
  private sessions: ChatSession[] = [];
  private activeSessionId: string | null = null;
  private isStreaming = false;
  private error: string | null = null;
  private abortController: AbortController | null = null;
  private readonly logger = new StructuredLogger('ChatStore');

  constructor() {
    super({
      id: 'chatStore',
      multiTabSync: true,
      persistToIndexedDb: false, // Custom IDB integration via chat-persistence.ts
    });
    this.loadInitialSessions();
  }

  protected computeSnapshot(): ChatStoreState {
    return {
      sessions: this.sessions,
      activeSessionId: this.activeSessionId,
      isStreaming: this.isStreaming,
      error: this.error,
    };
  }

  private loadInitialSessions(): void {
    const loaded = loadChatSessionsFromStorage(this.logger);
    if (loaded.length > 0 && loaded[0]) {
      this.sessions = loaded;
      this.activeSessionId = loaded[0].id;
    } else {
      this.createNewSession('Math & Code Assistant');
    }
  }

  public getActiveSession(): ChatSession | null {
    if (!this.activeSessionId) return null;
    return this.sessions.find((s) => s.id === this.activeSessionId) ?? null;
  }

  public createNewSession(
    title = 'New Proof Conversation',
    providerId = 'gemini',
    modelId = 'gemini-4-hydrogen',
  ): ChatSession {
    const session: ChatSession = {
      id: randomId('chat', 5),
      title,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      messages: [
        {
          id: 'msg-welcome',
          role: 'assistant',
          content:
            'Welcome to Polyglot Code Studio Assistant. Ask questions, explore mathematical proofs, or use slash commands like `/prove`, `/formalize`, `/search`, or `/blueprint`.',
          timestamp: Date.now(),
          status: 'complete',
        },
      ],
      providerId,
      modelId,
      autonomousMode: false,
      toolCallsCount: 0,
      fileEditsCount: 0,
    };

    this.sessions = [session, ...this.sessions];
    this.activeSessionId = session.id;
    persistChatSessions(this.sessions, this.logger);
    this.notify();
    return session;
  }

  public selectSession(id: string): void {
    if (this.sessions.some((s) => s.id === id)) {
      this.activeSessionId = id;
      this.notify();
    }
  }

  public deleteSession(id: string): void {
    this.sessions = this.sessions.filter((s) => s.id !== id);
    if (this.activeSessionId === id) {
      this.activeSessionId = this.sessions[0]?.id ?? null;
    }
    if (this.sessions.length === 0) {
      this.createNewSession();
    } else {
      persistChatSessions(this.sessions, this.logger);
      this.notify();
    }
  }

  public setAutonomousMode(sessionId: string, enabled: boolean): void {
    const session = this.sessions.find((s) => s.id === sessionId);
    if (session) {
      session.autonomousMode = enabled;
      persistChatSessions(this.sessions, this.logger);
      this.notify();
    }
  }

  public setProviderAndModel(sessionId: string, providerId: string, modelId: string): void {
    const session = this.sessions.find((s) => s.id === sessionId);
    if (session) {
      session.providerId = providerId;
      session.modelId = modelId;
      persistChatSessions(this.sessions, this.logger);
      this.notify();
    }
  }

  /**
   * Main interaction dispatcher: handles user messages, slash commands,
   * tool execution, and diff generation.
   */
  public async sendMessage(
    text: string,
    attachments: readonly ChatAttachment[] = [],
    activeFileContext?: { path: string; content: string },
    options: { readonly fallbackToLocal?: boolean } = {},
  ): Promise<void> {
    const session = this.getActiveSession();
    if (!session || !text.trim()) return;

    const correlationId = StructuredLogger.generateCorrelationId();
    const userMsg: ChatMessage = {
      id: randomId('msg', 4),
      role: 'user',
      content: text.trim(),
      timestamp: Date.now(),
      attachments,
      status: 'complete',
    };

    session.messages.push(userMsg);
    session.updatedAt = Date.now();
    this.isStreaming = true;
    this.error = null;
    this.notify();

    this.logger.info('Chat message dispatched', correlationId, {
      sessionId: session.id,
      provider: session.providerId,
      length: text.length,
    });

    const assistantMsg: ChatMessage = {
      id: randomId('msg-asst', 4),
      role: 'assistant',
      content: '',
      timestamp: Date.now(),
      status: 'streaming',
      toolCalls: [],
    };
    session.messages.push(assistantMsg);
    this.notify();

    try {
      const trimmed = text.trim();
      if (trimmed.startsWith('/')) {
        await executeChatSlashCommand(trimmed, {
          session,
          msg: assistantMsg,
          activeFileContext,
          onNotify: () => this.notify(),
        });
      } else {
        await this.handleGeneralConversation(
          trimmed,
          session,
          assistantMsg,
          activeFileContext,
          options,
        );
      }
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      assistantMsg.status = 'error';
      assistantMsg.error = errMsg;
      this.error = errMsg;
      this.logger.error('Chat execution failed', correlationId, { error: errMsg });
    } finally {
      this.isStreaming = false;
      persistChatSessions(this.sessions, this.logger);
      this.notify();
    }
  }

  private async handleGeneralConversation(
    text: string,
    session: ChatSession,
    msg: ChatMessage,
    activeFileContext?: { path: string; content: string },
    options: { readonly fallbackToLocal?: boolean } = {},
  ): Promise<void> {
    if (session.autonomousMode) {
      if (session.toolCallsCount >= MAX_AUTONOMOUS_TOOL_CALLS) {
        throw new Error(
          `Autonomous mode reached maximum allowed tool calls (${MAX_AUTONOMOUS_TOOL_CALLS}). Further automated tool calling suspended.`,
        );
      }
      if (session.fileEditsCount >= MAX_AUTONOMOUS_FILE_EDITS) {
        throw new Error(
          `Autonomous mode reached maximum allowed file edits (${MAX_AUTONOMOUS_FILE_EDITS}).`,
        );
      }
    }

    if (session.providerId === 'no-ai') {
      msg.content = `[Deterministic Local Heuristic]\nAnalyzed query: "${text}".\nNo network calls made. For mathematical proof assistance, try \`/prove\` or switch provider to Gemini / Claude / DeepSeek in the top selector.`;
      msg.status = 'complete';
      return;
    }

    this.abortController = new AbortController();
    try {
      await streamChatCompletion({
        session,
        msg,
        signal: this.abortController.signal,
        activeFileContext,
        fallbackToLocal: options.fallbackToLocal,
        onNotify: () => this.notify(),
      });
    } finally {
      this.abortController = null;
    }
  }

  public stopGeneration(): void {
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
    this.isStreaming = false;
    const session = this.getActiveSession();
    if (session) {
      const lastMsg = session.messages[session.messages.length - 1];
      if (lastMsg && lastMsg.status === 'streaming') {
        lastMsg.status = 'complete';
      }
    }
    this.notify();
  }

  public applyDiff(messageId: string, onApplyFile: (path: string, content: string) => void): boolean {
    const session = this.getActiveSession();
    if (!session) return false;

    if (session.autonomousMode && session.fileEditsCount >= MAX_AUTONOMOUS_FILE_EDITS) {
      this.logger.warn('Max autonomous file edits reached');
      return false;
    }

    const msg = session.messages.find((m) => m.id === messageId);
    if (!msg || !msg.proposedDiff || msg.proposedDiff.applied) return false;

    onApplyFile(msg.proposedDiff.path, msg.proposedDiff.proposedContent);
    msg.proposedDiff.applied = true;
    session.fileEditsCount++;
    persistChatSessions(this.sessions, this.logger);
    this.notify();
    return true;
  }

  public rejectDiff(messageId: string): void {
    const session = this.getActiveSession();
    if (!session) return;
    const msg = session.messages.find((m) => m.id === messageId);
    if (msg && msg.proposedDiff) {
      msg.proposedDiff = undefined;
      persistChatSessions(this.sessions, this.logger);
      this.notify();
    }
  }

  public exportSessionJson(sessionId: string): string {
    const session = this.sessions.find((s) => s.id === sessionId);
    if (!session) throw new Error(`Session ${sessionId} not found`);
    return JSON.stringify(session, null, 2);
  }
}

export const chatStore = new ChatStore();
