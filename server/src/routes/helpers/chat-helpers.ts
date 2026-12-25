import type { Request, Response } from 'express';
import { z } from 'zod';
import {
  DEFAULT_GEMINI_MODEL,
  isGeminiConfigured,
  normalizeGeminiError,
  resolveGeminiModel,
  streamGeminiChat,
  type GeminiClientFactory,
} from '../../services/ai/gemini-proxy';
import type { PersistenceStore } from '../../persistence/persistence-types';

export interface CreateChatRouterOptions {
  readonly storagePath?: string;
  readonly persistence?: PersistenceStore;
  readonly geminiClientFactory?: GeminiClientFactory;
  readonly env?: NodeJS.ProcessEnv;
}

export const ChatMessageInputSchema = z.object({
  id: z.string().optional(),
  role: z.string().optional(),
  content: z.string(),
  timestamp: z.number().optional(),
  status: z.string().optional(),
});

export const ChatCompletionsBodySchema = z
  .object({
    sessionId: z.string().min(1).optional(),
    title: z.string().min(1).max(200).optional(),
    providerId: z.string().min(1).optional(),
    modelId: z.string().min(1).optional(),
    systemPrompt: z.string().max(12_000).optional(),
    fallbackToLocal: z.boolean().optional(),
    activeFile: z
      .object({
        path: z.string().min(1),
        content: z.string(),
      })
      .optional(),
    messages: z.array(ChatMessageInputSchema).optional(),
  })
  .strict();

export const ChatSessionParamSchema = z.object({
  id: z.string().min(1),
});

export type ChatCompletionsBody = z.infer<typeof ChatCompletionsBodySchema>;
export type ChatSessionParam = z.infer<typeof ChatSessionParamSchema>;

const RATE_LIMIT_MAX_PER_MINUTE = 30;

export function checkChatRateLimit(rateLimitMap: Map<string, number[]>, sessionId: string): boolean {
  const now = Date.now();
  const timestamps = (rateLimitMap.get(sessionId) ?? []).filter((t) => now - t < 60_000);
  if (timestamps.length >= RATE_LIMIT_MAX_PER_MINUTE) {
    return false;
  }
  timestamps.push(now);
  rateLimitMap.set(sessionId, timestamps);
  return true;
}

export function buildLocalDeterministicReply(prompt: string, providerLabel: string): string[] {
  const preview = prompt.slice(0, 80).replace(/\s+/g, ' ').trim();
  const hint = /\btheorem\b|\blemma\b|⊢|:=/.test(prompt)
    ? 'Try `/prove` to synthesize a candidate tactic or `/probe <tactic>` to test without editing.'
    : 'Use `/prove`, `/formalize`, or `/search` for targeted formal verification workflows.';
  return [
    `[Local Deterministic Fallback · ${providerLabel}] `,
    `Evaluated local prompt context: "${preview}".\n\n`,
    `Notice: External AI synthesis is inactive (non-certifying local response). `,
    hint,
  ];
}

export interface ResolvedChatTarget {
  readonly env: NodeJS.ProcessEnv;
  readonly knownSecrets: string[];
  readonly geminiConfigured: boolean;
  readonly resolvedProvider: string;
  readonly resolvedModel: string;
  readonly inputMessages: NonNullable<ChatCompletionsBody['messages']>;
  readonly lastMessage: NonNullable<ChatCompletionsBody['messages']>[number] | null;
  readonly prompt: string;
}

export function resolveChatTarget(
  body: ChatCompletionsBody,
  options: CreateChatRouterOptions,
): ResolvedChatTarget {
  const env = options.env ?? process.env;
  const knownSecrets = [env['GEMINI_API_KEY'] ?? ''];
  const explicitProvider = body.providerId?.trim();
  const geminiConfigured = isGeminiConfigured(env);
  const isVitestOfflineDefault =
    env['VITEST'] === 'true' && !options.env && !options.geminiClientFactory;
  const resolvedProvider =
    explicitProvider || (geminiConfigured && !isVitestOfflineDefault ? 'gemini' : 'no-ai');
  const resolvedModel =
    resolvedProvider === 'gemini'
      ? resolveGeminiModel(body.modelId, env)
      : body.modelId?.trim() || (resolvedProvider === 'no-ai' ? 'local-heuristic-prover' : DEFAULT_GEMINI_MODEL);

  const inputMessages = Array.isArray(body.messages) ? body.messages : [];
  const lastMessage = inputMessages.length > 0 ? (inputMessages[inputMessages.length - 1] ?? null) : null;
  const prompt = lastMessage?.content || 'Hello';

  return {
    env,
    knownSecrets,
    geminiConfigured,
    resolvedProvider,
    resolvedModel,
    inputMessages,
    lastMessage,
    prompt,
  };
}

export function createSseDisconnectController(req: Request, res: Response): {
  readonly signal: AbortSignal;
  readonly cleanup: () => void;
} {
  const streamAbort = new AbortController();
  const handleDisconnect = () => {
    if (!res.writableEnded && !res.writableFinished) {
      streamAbort.abort();
    }
  };
  const handleReqClose = () => {
    if (req.destroyed || (!res.writableEnded && !res.writableFinished)) {
      streamAbort.abort();
    }
  };
  req.on('aborted', handleDisconnect);
  req.on('close', handleReqClose);
  res.on('close', handleDisconnect);

  return {
    signal: streamAbort.signal,
    cleanup: () => {
      req.off('aborted', handleDisconnect);
      req.off('close', handleReqClose);
      res.off('close', handleDisconnect);
    },
  };
}

function streamLocalFallbackChunks(
  res: Response,
  prompt: string,
  providerLabel: string,
  signal: AbortSignal,
  fallbackMeta?: { readonly fallbackUsed: true; readonly fallbackReason: string },
): string {
  let text = '';
  const chunks = buildLocalDeterministicReply(prompt, providerLabel);
  for (const chunk of chunks) {
    if (signal.aborted || res.writableEnded) break;
    text += chunk;
    res.write(
      `data: ${JSON.stringify({
        text: chunk,
        provider: 'no-ai',
        ...(fallbackMeta ?? {}),
      })}\n\n`,
    );
  }
  return text;
}

export interface StreamExecutionOutcome {
  readonly replyText: string;
  readonly replyStatus: string;
  readonly replyError?: string;
  readonly usedFallback: boolean;
}

export async function executeChatCompletionStream(
  res: Response,
  body: ChatCompletionsBody,
  target: ResolvedChatTarget,
  options: CreateChatRouterOptions,
  signal: AbortSignal,
): Promise<StreamExecutionOutcome> {
  if (target.resolvedProvider !== 'gemini' || !target.geminiConfigured) {
    const usedFallback = target.resolvedProvider !== 'no-ai';
    const label = target.resolvedProvider === 'no-ai' ? 'no-ai' : `${target.resolvedProvider} fallback`;
    const replyText = streamLocalFallbackChunks(
      res,
      target.prompt,
      label,
      signal,
      usedFallback ? { fallbackUsed: true, fallbackReason: 'GEMINI_API_KEY_MISSING' } : undefined,
    );
    return {
      replyText,
      replyStatus: signal.aborted ? 'aborted' : 'complete',
      usedFallback,
    };
  }

  let replyText = '';
  try {
    const geminiMessages =
      target.inputMessages.length > 0
        ? target.inputMessages
        : [{ role: 'user', content: target.prompt }];
    for await (const chunk of streamGeminiChat(
      {
        messages: geminiMessages,
        modelId: target.resolvedModel,
        activeFile: body.activeFile,
        systemPrompt: body.systemPrompt,
      },
      target.env,
      options.geminiClientFactory,
      signal,
    )) {
      if (signal.aborted || res.writableEnded) break;
      replyText += chunk;
      res.write(
        `data: ${JSON.stringify({ text: chunk, provider: 'gemini', model: target.resolvedModel })}\n\n`,
      );
    }
    return {
      replyText,
      replyStatus: signal.aborted ? 'aborted' : 'complete',
      usedFallback: false,
    };
  } catch (err: unknown) {
    if (signal.aborted) {
      return { replyText, replyStatus: 'aborted', usedFallback: false };
    }
    const normalized = normalizeGeminiError(err, target.knownSecrets);
    if (body.fallbackToLocal === true) {
      const fallbackText = streamLocalFallbackChunks(
        res,
        target.prompt,
        `${target.resolvedProvider} -> fallback`,
        signal,
        { fallbackUsed: true, fallbackReason: normalized.code },
      );
      return {
        replyText: replyText + fallbackText,
        replyStatus: signal.aborted ? 'aborted' : 'complete',
        usedFallback: true,
      };
    }
    if (!res.writableEnded) {
      res.write(
        `data: ${JSON.stringify({
          error: { code: normalized.code, message: normalized.message, status: normalized.httpStatus },
        })}\n\n`,
      );
    }
    return {
      replyText,
      replyStatus: 'error',
      replyError: normalized.message,
      usedFallback: false,
    };
  }
}

export function finalizeSseResponse(res: Response, aborted: boolean): void {
  if (res.writableEnded) return;
  if (!aborted) {
    res.write('data: [DONE]\n\n');
  }
  res.end();
}
