/**
 * Chat API Routes (Phase 5: Real Server-Side Gemini SSE + Explicit Local Fallback + Disk Persistence)
 *
 * Implements:
 * - POST /api/v1/chat/completions (SSE streaming via @google/genai or explicit local deterministic fallback)
 * - GET /api/v1/chat/providers (14 providers & capability matrix)
 * - GET /api/v1/chat/sessions (disk-backed list)
 * - GET /api/v1/chat/sessions/:id (get)
 * - DELETE /api/v1/chat/sessions/:id (delete)
 * - POST /api/v1/chat/sessions/:id/export (export JSON)
 * - Rate limit: 30 messages/min per session
 */

import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { AI_PROVIDERS } from '../../../shared/ai/ai-provider-registry';
import { validateRequest, getValidated } from '../middleware/validate-request';
import { sendProblemCode } from '../middleware/error-handler';
import {
  ChatSessionDiskStore,
  DEFAULT_CHAT_STORAGE_PATH,
  type ChatSessionDto,
} from '../services/chat/chat-session-store';
import {
  DEFAULT_GEMINI_MODEL,
  isGeminiConfigured,
  normalizeGeminiError,
  resolveGeminiModel,
  streamGeminiChat,
  type GeminiClientFactory,
} from '../services/ai/gemini-proxy';

import { extractRequestTenantId, type AuthenticatedRequest } from '../middleware/auth';
import type { PersistenceStore } from '../persistence/persistence-types';

export interface CreateChatRouterOptions {
  readonly storagePath?: string;
  readonly persistence?: PersistenceStore;
  readonly geminiClientFactory?: GeminiClientFactory;
  readonly env?: NodeJS.ProcessEnv;
}

const ChatMessageInputSchema = z.object({
  id: z.string().optional(),
  role: z.string().optional(),
  content: z.string(),
  timestamp: z.number().optional(),
  status: z.string().optional(),
});

const ChatCompletionsBodySchema = z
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

const ChatSessionParamSchema = z.object({
  id: z.string().min(1),
});

type ChatCompletionsBody = z.infer<typeof ChatCompletionsBodySchema>;
type ChatSessionParam = z.infer<typeof ChatSessionParamSchema>;

const RATE_LIMIT_MAX_PER_MINUTE = 30;

function checkRateLimit(rateLimitMap: Map<string, number[]>, sessionId: string): boolean {
  const now = Date.now();
  const timestamps = (rateLimitMap.get(sessionId) ?? []).filter((t) => now - t < 60_000);
  if (timestamps.length >= RATE_LIMIT_MAX_PER_MINUTE) {
    return false;
  }
  timestamps.push(now);
  rateLimitMap.set(sessionId, timestamps);
  return true;
}

function buildLocalDeterministicReply(prompt: string, providerLabel: string): string[] {
  const preview = prompt.slice(0, 80).replace(/\s+/g, ' ').trim();
  const hints: string[] = [];
  if (/\btheorem\b|\blemma\b|⊢|:=/.test(prompt)) {
    hints.push('Try `/prove` to synthesize a candidate tactic or `/probe <tactic>` to test without editing.');
  } else {
    hints.push('Use `/prove`, `/formalize`, or `/search` for targeted formal verification workflows.');
  }
  return [
    `[Local Deterministic Fallback · ${providerLabel}] `,
    `Evaluated local prompt context: "${preview}".\n\n`,
    `Notice: External AI synthesis is inactive (non-certifying local response). `,
    hints[0]!,
  ];
}

interface ResolvedChatTarget {
  readonly env: NodeJS.ProcessEnv;
  readonly knownSecrets: string[];
  readonly geminiConfigured: boolean;
  readonly resolvedProvider: string;
  readonly resolvedModel: string;
  readonly inputMessages: NonNullable<ChatCompletionsBody['messages']>;
  readonly lastMessage: NonNullable<ChatCompletionsBody['messages']>[number] | null;
  readonly prompt: string;
}

function resolveChatTarget(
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

function createSseDisconnectController(req: Request, res: Response): {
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

interface StreamExecutionOutcome {
  readonly replyText: string;
  readonly replyStatus: string;
  readonly replyError?: string;
  readonly usedFallback: boolean;
}

async function executeChatCompletionStream(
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

function finalizeSseResponse(res: Response, aborted: boolean): void {
  if (res.writableEnded) return;
  if (!aborted) {
    res.write('data: [DONE]\n\n');
  }
  res.end();
}

export function createChatRouter(options: CreateChatRouterOptions = {}): Router {
  const router = Router();
  const sessionStore = new ChatSessionDiskStore({
    storagePath: options.storagePath ?? DEFAULT_CHAT_STORAGE_PATH,
    persistence: options.persistence,
  });
  const rateLimitMap = new Map<string, number[]>();

  // GET /api/v1/chat/providers
  router.get('/providers', (_req: Request, res: Response) => {
    const env = options.env ?? process.env;
    res.status(200).json({
      providers: AI_PROVIDERS,
      count: AI_PROVIDERS.length,
      geminiConfigured: isGeminiConfigured(env),
      defaultGeminiModel: resolveGeminiModel(undefined, env),
    });
  });

  // POST /api/v1/chat/completions (SSE streaming)
  router.post(
    '/completions',
    validateRequest({ body: ChatCompletionsBodySchema }),
    async (req: Request, res: Response): Promise<void> => {
      const { body } = getValidated<Record<string, string>, Record<string, unknown>, ChatCompletionsBody>(res);
      const authReq = req as AuthenticatedRequest;
      const tenantId = extractRequestTenantId(req);
      const principalId = authReq.principal?.userId?.trim() || authReq.userId?.trim() || 'anonymous';
      const sid = body.sessionId || 'default';

      if (!checkRateLimit(rateLimitMap, `${tenantId}:${principalId}:${sid}`)) {
        sendProblemCode(req, res, 'RATE_LIMIT_EXCEEDED', {
          detail: 'Rate limit exceeded: maximum 30 messages per minute per session.',
        });
        return;
      }

      const target = resolveChatTarget(body, options);

      // Explicit non-local AI requests when Gemini key is absent: surface clear error unless fallbackToLocal=true
      if (target.resolvedProvider === 'gemini' && !target.geminiConfigured && !body.fallbackToLocal) {
        const normalized = normalizeGeminiError(new Error('GEMINI_API_KEY_MISSING'), target.knownSecrets);
        sendProblemCode(req, res, 'SERVICE_UNAVAILABLE', {
          error: normalized.code,
          detail: normalized.message,
        });
        return;
      }

      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');

      const now = Date.now();
      const existingSession = await sessionStore.getAsync(sid, tenantId);
      const baseSession: ChatSessionDto = existingSession ?? {
        id: sid,
        title: body.title || `Chat ${sid.slice(0, 12)}`,
        providerId: target.resolvedProvider,
        modelId: target.resolvedModel,
        messages: [],
        createdAt: now,
        updatedAt: now,
      };

      const persistedUserMsg = {
        id: target.lastMessage?.id || `msg-u-${now.toString(36)}`,
        role: target.lastMessage?.role || 'user',
        content: target.prompt,
        timestamp: target.lastMessage?.timestamp ?? now,
        status: 'complete',
      };

      const disconnect = createSseDisconnectController(req, res);
      try {
        const outcome = await executeChatCompletionStream(
          res,
          body,
          target,
          options,
          disconnect.signal,
        );

        const persistedAssistantMsg = {
          id: `msg-a-${Date.now().toString(36)}`,
          role: 'assistant',
          content: outcome.replyText,
          timestamp: Date.now(),
          status: outcome.replyStatus,
          ...(outcome.replyError ? { error: outcome.replyError } : {}),
          ...(outcome.usedFallback ? { fallbackUsed: true } : {}),
        };

        await sessionStore.upsertAsync(
          {
            ...baseSession,
            providerId: target.resolvedProvider,
            modelId: target.resolvedModel,
            updatedAt: Date.now(),
            messages: [...baseSession.messages, persistedUserMsg, persistedAssistantMsg],
          },
          tenantId,
        );

        finalizeSseResponse(res, disconnect.signal.aborted);
      } finally {
        disconnect.cleanup();
      }
    }
  );

  // GET /api/v1/chat/sessions
  router.get('/sessions', async (req: Request, res: Response) => {
    const tenantId = extractRequestTenantId(req);
    res.status(200).json({
      sessions: await sessionStore.listAsync(tenantId),
    });
  });

  // GET /api/v1/chat/sessions/:id
  router.get(
    '/sessions/:id',
    validateRequest({ params: ChatSessionParamSchema }),
    async (req: Request, res: Response): Promise<void> => {
      const tenantId = extractRequestTenantId(req);
      const { params } = getValidated<ChatSessionParam, Record<string, unknown>, unknown>(res);
      const session = await sessionStore.getAsync(params.id, tenantId);
      if (!session) {
        sendProblemCode(req, res, 'RESOURCE_NOT_FOUND', { detail: 'Session not found' });
        return;
      }
      res.status(200).json({ session });
    }
  );

  // DELETE /api/v1/chat/sessions/:id
  router.delete(
    '/sessions/:id',
    validateRequest({ params: ChatSessionParamSchema }),
    async (req: Request, res: Response): Promise<void> => {
      const tenantId = extractRequestTenantId(req);
      const { params } = getValidated<ChatSessionParam, Record<string, unknown>, unknown>(res);
      const exists = await sessionStore.deleteAsync(params.id, tenantId);
      if (!exists) {
        sendProblemCode(req, res, 'RESOURCE_NOT_FOUND', { detail: 'Session not found' });
        return;
      }
      res.status(200).json({ success: true, deletedId: params.id });
    }
  );

  // POST /api/v1/chat/sessions/:id/export
  router.post(
    '/sessions/:id/export',
    validateRequest({ params: ChatSessionParamSchema }),
    async (req: Request, res: Response): Promise<void> => {
      const tenantId = extractRequestTenantId(req);
      const { params } = getValidated<ChatSessionParam, Record<string, unknown>, unknown>(res);
      const session = await sessionStore.getAsync(params.id, tenantId);
      if (!session) {
        sendProblemCode(req, res, 'RESOURCE_NOT_FOUND', { detail: 'Session not found' });
        return;
      }
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Content-Disposition', `attachment; filename="${session.id}.json"`);
      res.status(200).send(JSON.stringify(session, null, 2));
    }
  );

  return router;
}
