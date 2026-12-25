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
import { AI_PROVIDERS } from '../../../shared/ai/ai-provider-registry';
import { validateRequest, getValidated } from '../middleware/validate-request';
import { sendProblemCode } from '../middleware/error-handler';
import {
  ChatSessionDiskStore,
  DEFAULT_CHAT_STORAGE_PATH,
  type ChatSessionDto,
} from '../services/chat/chat-session-store';
import {
  isGeminiConfigured,
  normalizeGeminiError,
  resolveGeminiModel,
} from '../services/ai/gemini-proxy';
import { extractRequestTenantId, type AuthenticatedRequest } from '../middleware/auth';
import {
  ChatCompletionsBodySchema,
  ChatSessionParamSchema,
  checkChatRateLimit,
  createSseDisconnectController,
  executeChatCompletionStream,
  finalizeSseResponse,
  resolveChatTarget,
  type ChatCompletionsBody,
  type ChatSessionParam,
  type CreateChatRouterOptions,
} from './helpers/chat-helpers';

export type { CreateChatRouterOptions };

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

      if (!checkChatRateLimit(rateLimitMap, `${tenantId}:${principalId}:${sid}`)) {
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
