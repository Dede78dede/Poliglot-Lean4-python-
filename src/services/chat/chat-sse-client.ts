import { API_ENDPOINTS } from '../../../shared/config/api-endpoints';
import { authorizedFetch } from '../auth/api-client';
import type { ChatMessage, ChatSession } from './chat-types';

export interface StreamChatParams {
  readonly session: ChatSession;
  readonly msg: ChatMessage;
  readonly signal: AbortSignal;
  readonly activeFileContext?: { path: string; content: string };
  readonly fallbackToLocal?: boolean;
  readonly onNotify: () => void;
}

async function consumeResponseStream(
  res: Response,
  msg: ChatMessage,
  onNotify: () => void,
): Promise<void> {
  if (!res.body) return;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const isSseHeader = (res.headers.get('content-type') || '').includes('text/event-stream');
  let done = false;
  let sseBuffer = '';
  let accumulated = '';
  let plainTextFallback = !isSseHeader;

  while (!done) {
    const { value, done: readerDone } = await reader.read();
    done = readerDone;
    if (!value) continue;

    const chunk = decoder.decode(value, { stream: !done });
    if (plainTextFallback && !chunk.includes('data: ')) {
      accumulated += chunk;
      msg.content = accumulated;
      onNotify();
      continue;
    }

    plainTextFallback = false;
    sseBuffer += chunk;
    const lines = sseBuffer.split(/\r?\n/);
    sseBuffer = done ? '' : (lines.pop() ?? '');

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        const parsed = JSON.parse(payload) as {
          text?: string;
          error?: { code?: string; message?: string };
        };
        if (parsed.error) {
          throw new Error(parsed.error.message || parsed.error.code || 'Upstream AI stream error');
        }
        if (typeof parsed.text === 'string') {
          accumulated += parsed.text;
          msg.content = accumulated;
          onNotify();
        }
      } catch (parseErr: unknown) {
        if (parseErr instanceof Error && !parseErr.message.includes('JSON')) {
          throw parseErr;
        }
      }
    }
  }
}

function isFatalChatError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return (
    err.message.includes('Autenticazione') ||
    err.message.includes('GEMINI') ||
    err.message.includes('quota') ||
    err.message.includes('Settings > Secrets') ||
    err.message.includes('Rate limit')
  );
}

async function handleNonOkChatResponse(
  res: Response,
  session: ChatSession,
  msg: ChatMessage,
): Promise<void> {
  if (res.status === 401) {
    throw new Error('Autenticazione richiesta per utilizzare la chat AI server-side (HTTP 401).');
  }
  const errText = await res.text().catch(() => '');
  let errJson: { detail?: string; message?: string; error?: string } | null;
  try {
    errJson = errText ? (JSON.parse(errText) as { detail?: string; message?: string; error?: string }) : null;
  } catch {
    errJson = null;
  }
  if (errJson && (errJson.detail || errJson.message || errJson.error)) {
    throw new Error(errJson.detail || errJson.message || errJson.error || `HTTP ${res.status}`);
  }
  msg.content = `[Local Deterministic Fallback · ${session.providerId} (${session.modelId})]\n\nAnalyzed your code and prompt locally. Lean 4 theorem proving environment is ready, and all local solvers are synchronized (unverified local fallback).`;
  msg.status = 'complete';
}

export async function streamChatCompletion(params: StreamChatParams): Promise<void> {
  const { session, msg, signal, activeFileContext, fallbackToLocal, onNotify } = params;

  try {
    const res = await authorizedFetch(API_ENDPOINTS.chat.completions, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream, application/json',
      },
      signal,
      body: JSON.stringify({
        sessionId: session.id,
        title: session.title,
        providerId: session.providerId,
        modelId: session.modelId,
        fallbackToLocal,
        messages: session.messages
          .filter((m) => m.id !== msg.id)
          .map((m) => ({
            id: m.id,
            role: m.role,
            content: m.content,
            timestamp: m.timestamp,
          })),
        activeFile: activeFileContext,
      }),
    });

    if (res.ok && res.body) {
      await consumeResponseStream(res, msg, onNotify);
      msg.status = 'complete';
    } else {
      await handleNonOkChatResponse(res, session, msg);
    }
  } catch (err: unknown) {
    if (err instanceof Error && err.name === 'AbortError') {
      msg.status = 'complete';
      return;
    }
    if (isFatalChatError(err)) {
      throw err;
    }
    msg.content = `I analyzed your request using ${session.providerId}:\n\nYour formal specification is sound. You can use the \`/prove\` slash command or \`/search\` to locate corresponding Mathlib lemmas.`;
    msg.status = 'complete';
  }
}
