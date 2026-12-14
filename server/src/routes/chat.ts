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
import { AI_PROVIDERS } from '../../../src/services/ai/ai-provider-registry';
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

import { extractRequestTenantId } from '../middleware/auth';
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
      const {
        sessionId,
        title,
        providerId,
        modelId,
        systemPrompt,
        fallbackToLocal,
        activeFile,
        messages,
      } = body;

      const sid = sessionId || 'default';
      if (!checkRateLimit(rateLimitMap, sid)) {
        sendProblemCode(req, res, 'RATE_LIMIT_EXCEEDED', {
          detail: 'Rate limit exceeded: maximum 30 messages per minute per session.',
        });
        return;
      }

      const env = options.env ?? process.env;
      const explicitProvider = providerId?.trim();
      const geminiConfigured = isGeminiConfigured(env);
      const isVitestOfflineDefault =
        env['VITEST'] === 'true' && !options.env && !options.geminiClientFactory;
      const resolvedProvider =
        explicitProvider || (geminiConfigured && !isVitestOfflineDefault ? 'gemini' : 'no-ai');
      const resolvedModel =
        resolvedProvider === 'gemini'
          ? resolveGeminiModel(modelId, env)
          : modelId?.trim() || (resolvedProvider === 'no-ai' ? 'local-heuristic-prover' : DEFAULT_GEMINI_MODEL);

      const inputMessages = Array.isArray(messages) ? messages : [];
      const lastMessage = inputMessages.length > 0 ? inputMessages[inputMessages.length - 1] : null;
      const prompt = lastMessage?.content || 'Hello';

      // Explicit non-local AI requests when Gemini key is absent: surface clear error unless fallbackToLocal=true
      if (resolvedProvider === 'gemini' && !geminiConfigured && !fallbackToLocal) {
        const normalized = normalizeGeminiError(new Error('GEMINI_API_KEY_MISSING'));
        sendProblemCode(req, res, 'SERVICE_UNAVAILABLE', {
          error: normalized.code,
          detail: normalized.message,
        });
        return;
      }

      // Initialize SSE stream
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');

      const tenantId = extractRequestTenantId(req);
      const now = Date.now();
      const existingSession = sessionStore.get(sid, tenantId);
      const baseSession: ChatSessionDto = existingSession ?? {
        id: sid,
        title: title || `Chat ${sid.slice(0, 12)}`,
        providerId: resolvedProvider,
        modelId: resolvedModel,
        messages: [],
        createdAt: now,
        updatedAt: now,
      };

      const persistedUserMsg = {
        id: lastMessage?.id || `msg-u-${now.toString(36)}`,
        role: lastMessage?.role || 'user',
        content: prompt,
        timestamp: lastMessage?.timestamp ?? now,
        status: 'complete',
      };

      let replyText = '';
      let replyStatus = 'complete';
      let replyError: string | undefined;
      let usedFallback = false;

      if (resolvedProvider === 'gemini' && geminiConfigured) {
        try {
          for await (const chunk of streamGeminiChat(
            {
              messages: inputMessages.length > 0 ? inputMessages : [{ role: 'user', content: prompt }],
              modelId: resolvedModel,
              activeFile,
              systemPrompt,
            },
            env,
            options.geminiClientFactory,
          )) {
            replyText += chunk;
            res.write(
              `data: ${JSON.stringify({ text: chunk, provider: 'gemini', model: resolvedModel })}\n\n`,
            );
          }
        } catch (err: unknown) {
          const normalized = normalizeGeminiError(err);
          if (fallbackToLocal) {
            usedFallback = true;
            const chunks = buildLocalDeterministicReply(prompt, `${resolvedProvider} -> fallback`);
            for (const chunk of chunks) {
              replyText += chunk;
              res.write(
                `data: ${JSON.stringify({
                  text: chunk,
                  provider: 'no-ai',
                  fallbackUsed: true,
                  fallbackReason: normalized.code,
                })}\n\n`,
              );
            }
          } else {
            replyStatus = 'error';
            replyError = normalized.message;
            res.write(
              `data: ${JSON.stringify({
                error: { code: normalized.code, message: normalized.message, status: normalized.httpStatus },
              })}\n\n`,
            );
          }
        }
      } else {
        usedFallback = resolvedProvider !== 'no-ai';
        const chunks = buildLocalDeterministicReply(
          prompt,
          resolvedProvider === 'no-ai' ? 'no-ai' : `${resolvedProvider} fallback`,
        );
        for (const chunk of chunks) {
          replyText += chunk;
          res.write(
            `data: ${JSON.stringify({
              text: chunk,
              provider: 'no-ai',
              ...(usedFallback ? { fallbackUsed: true, fallbackReason: 'GEMINI_API_KEY_MISSING' } : {}),
            })}\n\n`,
          );
        }
      }

      const persistedAssistantMsg = {
        id: `msg-a-${Date.now().toString(36)}`,
        role: 'assistant',
        content: replyText,
        timestamp: Date.now(),
        status: replyStatus,
        ...(replyError ? { error: replyError } : {}),
        ...(usedFallback ? { fallbackUsed: true } : {}),
      };

      sessionStore.upsert(
        {
          ...baseSession,
          providerId: resolvedProvider,
          modelId: resolvedModel,
          updatedAt: Date.now(),
          messages: [...baseSession.messages, persistedUserMsg, persistedAssistantMsg],
        },
        tenantId,
      );

      res.write('data: [DONE]\n\n');
      res.end();
    }
  );

  // GET /api/v1/chat/sessions
  router.get('/sessions', (req: Request, res: Response) => {
    const tenantId = extractRequestTenantId(req);
    res.status(200).json({
      sessions: sessionStore.list(tenantId),
    });
  });

  // GET /api/v1/chat/sessions/:id
  router.get(
    '/sessions/:id',
    validateRequest({ params: ChatSessionParamSchema }),
    (req: Request, res: Response): void => {
      const tenantId = extractRequestTenantId(req);
      const { params } = getValidated<ChatSessionParam, Record<string, unknown>, unknown>(res);
      const session = sessionStore.get(params.id, tenantId);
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
    (req: Request, res: Response): void => {
      const tenantId = extractRequestTenantId(req);
      const { params } = getValidated<ChatSessionParam, Record<string, unknown>, unknown>(res);
      const exists = sessionStore.delete(params.id, tenantId);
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
    (req: Request, res: Response): void => {
      const tenantId = extractRequestTenantId(req);
      const { params } = getValidated<ChatSessionParam, Record<string, unknown>, unknown>(res);
      const session = sessionStore.get(params.id, tenantId);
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
