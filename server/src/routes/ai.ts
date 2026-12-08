import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  aiProviderRegistry,
  type AiSuggestionRequest,
} from '../services/ai/ai-provider';
import { validateProofSearchQuery } from './interact';
import { PROVIDER_CAPABILITIES_MAP } from '../../../src/services/ai/providers/provider-capabilities';
import { validateRequest, getValidated } from '../middleware/validate-request';
import { sendProblemCode } from '../middleware/error-handler';

const AiSuggestSchema = z.object({
  goal: z.string(),
  context: z.string().optional(),
  maxTokens: z.number().int().positive().max(32_768).optional(),
  provider: z.string().min(1).optional(),
});

const AiRepairSchema = z
  .object({
    brokenProof: z.string().optional(),
    code: z.string().optional(),
    provider: z.string().min(1).optional(),
  })
  .refine((v) => typeof v.brokenProof === 'string' && v.brokenProof.length > 0 || typeof v.code === 'string' && v.code.length > 0, {
    message: 'Must provide "brokenProof" or "code" string.',
  });

const AiSelectProviderSchema = z.object({
  providerId: z.string().min(1),
});

export function createAiRouter(): Router {
  const router = Router();

  // POST /api/v1/ai/suggest
  router.post(
    '/suggest',
    validateRequest({ body: AiSuggestSchema }),
    async (req: Request, res: Response): Promise<void> => {
      const { body } = getValidated<
        Record<string, string>,
        Record<string, unknown>,
        z.infer<typeof AiSuggestSchema>
      >(res);

      // Sanitization check: max 10k, no control chars, balanced brackets
      const validation = validateProofSearchQuery(body.goal);
      if (!validation.valid) {
        sendProblemCode(req, res, 'INVALID_JSON_INPUT', {
          error: validation.errorCode,
          detail: validation.message,
        });
        return;
      }

      const provider = body.provider
        ? aiProviderRegistry.get(body.provider) ?? aiProviderRegistry.getActive()
        : aiProviderRegistry.getActive();

      const request: AiSuggestionRequest = {
        goal: body.goal,
        context: body.context,
        maxTokens: body.maxTokens ?? 512,
      };

      const result = await provider.suggest(request);
      if (!result.success) {
        if (result.error.code === 'VALIDATION_FAILED') {
          sendProblemCode(req, res, 'INVALID_JSON_INPUT', {
            error: result.error.code,
            detail: result.error.message,
          });
        } else {
          sendProblemCode(req, res, 'BAD_GATEWAY', {
            error: result.error.code,
            detail: result.error.message,
          });
        }
        return;
      }

      res.status(200).json({
        success: true,
        provider: provider.id,
        providerName: provider.name,
        suggestions: result.data,
        count: result.data.length,
      });
    }
  );

  // POST /api/v1/ai/repair
  router.post(
    '/repair',
    validateRequest({ body: AiRepairSchema }),
    async (req: Request, res: Response): Promise<void> => {
      const { body } = getValidated<
        Record<string, string>,
        Record<string, unknown>,
        z.infer<typeof AiRepairSchema>
      >(res);

      const targetProof = body.brokenProof ?? body.code ?? '';
      const provider = body.provider
        ? aiProviderRegistry.get(body.provider) ?? aiProviderRegistry.getActive()
        : aiProviderRegistry.getActive();

      if (!provider.repair) {
        sendProblemCode(req, res, 'NOT_IMPLEMENTED', {
          detail: `Provider ${provider.id} does not support automated proof repair.`,
        });
        return;
      }

      const result = await provider.repair(targetProof);
      if (!result.success) {
        sendProblemCode(req, res, 'BAD_GATEWAY', {
          error: result.error.code,
          detail: result.error.message,
        });
        return;
      }

      res.status(200).json({
        success: true,
        provider: provider.id,
        repairedProof: result.data,
      });
    }
  );

  // GET /api/v1/ai/providers
  router.get('/providers', async (_req: Request, res: Response): Promise<void> => {
    const providers = await aiProviderRegistry.list();
    const withCapabilities = providers.map((p) => ({
      ...p,
      capabilities: PROVIDER_CAPABILITIES_MAP[p.id] ?? null,
    }));
    res.status(200).json({
      providers: withCapabilities,
      active: aiProviderRegistry.getActive().id,
      capabilityMatrix: PROVIDER_CAPABILITIES_MAP,
    });
  });

  // POST /api/v1/ai/provider/select
  router.post(
    '/provider/select',
    validateRequest({ body: AiSelectProviderSchema }),
    (req: Request, res: Response): void => {
      const { body } = getValidated<
        Record<string, string>,
        Record<string, unknown>,
        z.infer<typeof AiSelectProviderSchema>
      >(res);

      const success = aiProviderRegistry.setActive(body.providerId);
      if (!success) {
        sendProblemCode(req, res, 'RESOURCE_NOT_FOUND', {
          detail: `Provider "${body.providerId}" not found`,
        });
        return;
      }

      res.status(200).json({
        success: true,
        activeProvider: aiProviderRegistry.getActive().id,
      });
    }
  );

  return router;
}
