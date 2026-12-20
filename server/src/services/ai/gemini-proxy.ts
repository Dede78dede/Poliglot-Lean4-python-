/**
 * Server-Side Gemini API Proxy (@google/genai)
 *
 * Strictly executes on the backend using process.env['GEMINI_API_KEY']
 * with required User-Agent telemetry header and Gemini 4 model defaults.
 * Never exposes API keys or silently fabricates model responses on upstream failure.
 */

import { GoogleGenAI, Type, type GenerateContentResponse } from '@google/genai';
import type { StorageError, StorageResult } from '../../../../shared/types/storage';
import { validateProofSearchQuery } from '../../../../shared/proof/proof-search-validator';
import type { AiSuggestion, AiSuggestionRequest } from './ai-provider';

export const DEFAULT_GEMINI_MODEL = 'gemini-4-hydrogen';
export const SUPPORTED_GEMINI_MODELS = [
  'gemini-4-hydrogen',
  'gemini-3.5-flash-lite',
  'gemini-4-neon',
  'gemini-4-carbon',
] as const;

export interface GeminiClientLike {
  readonly models: {
    generateContent(params: {
      model: string;
      contents: string;
      config?: Record<string, unknown>;
    }): Promise<{ text?: string }>;
    generateContentStream(params: {
      model: string;
      contents: string;
      config?: Record<string, unknown>;
    }): Promise<AsyncIterable<{ text?: string }>>;
  };
}

export type GeminiClientFactory = (apiKey: string) => GeminiClientLike;

export interface GeminiChatMessageInput {
  readonly role?: string;
  readonly content: string;
}

export interface GeminiStreamRequest {
  readonly messages: readonly GeminiChatMessageInput[];
  readonly modelId?: string;
  readonly activeFile?: { readonly path: string; readonly content: string };
  readonly systemPrompt?: string;
}

export interface NormalizedGeminiError {
  readonly code:
    | 'GEMINI_API_KEY_MISSING'
    | 'PERMISSION_DENIED'
    | 'API_KEY_INVALID'
    | 'RESOURCE_EXHAUSTED'
    | 'NOT_FOUND'
    | 'GEMINI_UPSTREAM_ERROR';
  readonly httpStatus: number;
  readonly message: string;
}

const DEFAULT_SYSTEM_INSTRUCTION =
  'You are Polyglot Code Studio Assistant for Lean 4 formal verification and Python 3.14 engineering. ' +
  'Any Lean 4 proof or tactic you suggest is an unverified candidate until certified by the dual-engine HybridAdjudicator (SEAL_KERNEL_VERIFIED_TIER5). ' +
  'Be concise, rigorous, and clear.';

export function isGeminiConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  const key = env['GEMINI_API_KEY']?.trim();
  return Boolean(key && key !== 'MY_GEMINI_API_KEY');
}

export function resolveGeminiModel(
  requestedModel?: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const envDefault = env['GEMINI_CHAT_MODEL']?.trim();
  const fallback = envDefault || DEFAULT_GEMINI_MODEL;
  if (!requestedModel || !requestedModel.trim()) {
    return fallback;
  }
  const normalized = requestedModel.trim();
  if ((SUPPORTED_GEMINI_MODELS as readonly string[]).includes(normalized)) {
    return normalized;
  }
  // Automatically migrate legacy/deprecated model IDs (gemini-1.5-*, gemini-2.0-*, gemini-2.5-*)
  if (/^gemini-(1\.5|2\.0|2\.5|pro)/i.test(normalized)) {
    return fallback;
  }
  return fallback;
}

export function createGeminiClient(apiKey: string): GeminiClientLike {
  const client = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
  return {
    models: {
      generateContent: (params) => client.models.generateContent(params),
      generateContentStream: (params) => client.models.generateContentStream(params),
    },
  };
}

export function redactAiSecrets(text: string, knownSecrets: readonly string[] = []): string {
  let scrubbed = text
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, '[REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, '[REDACTED]')
    .replace(/\bBearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/([?&](?:key|api_key|apiKey)=)[^&\s]+/gi, '$1[REDACTED]');
  for (const secret of knownSecrets) {
    const trimmed = secret?.trim();
    if (trimmed && trimmed.length >= 6) {
      scrubbed = scrubbed.split(trimmed).join('[REDACTED]');
    }
  }
  return scrubbed;
}

export function normalizeGeminiError(
  err: unknown,
  knownSecrets: readonly string[] = [],
): NormalizedGeminiError {
  const rawMessage = err instanceof Error ? err.message : String(err);
  // Strip any accidental key echo
  const message = redactAiSecrets(rawMessage, knownSecrets);

  if (message === 'GEMINI_API_KEY_MISSING') {
    return {
      code: 'GEMINI_API_KEY_MISSING',
      httpStatus: 503,
      message:
        'GEMINI_API_KEY is not configured on the server. Set GEMINI_API_KEY in Settings > Secrets or switch to Local Deterministic (no-ai).',
    };
  }
  if (/PERMISSION_DENIED|403/.test(message)) {
    return {
      code: 'PERMISSION_DENIED',
      httpStatus: 403,
      message: `Gemini API permission denied. Check your API key in Settings > Secrets. (${message})`,
    };
  }
  if (/API_KEY_INVALID|invalid api key|400/i.test(message)) {
    return {
      code: 'API_KEY_INVALID',
      httpStatus: 400,
      message: `Gemini API key invalid. Verify your API key in Settings > Secrets. (${message})`,
    };
  }
  if (/RESOURCE_EXHAUSTED|429|quota/i.test(message)) {
    return {
      code: 'RESOURCE_EXHAUSTED',
      httpStatus: 429,
      message: `Gemini quota exhausted (429). Retry shortly or select a higher-tier key in Settings > Secrets. (${message})`,
    };
  }
  if (/NOT_FOUND|404/i.test(message)) {
    return {
      code: 'NOT_FOUND',
      httpStatus: 404,
      message: `Requested Gemini model was not found (${message}).`,
    };
  }
  return {
    code: 'GEMINI_UPSTREAM_ERROR',
    httpStatus: 502,
    message: `Gemini request failed: ${message}`,
  };
}

function toStorageError(normalized: NormalizedGeminiError): StorageError {
  switch (normalized.code) {
    case 'PERMISSION_DENIED':
      return { code: 'PERMISSION_DENIED', message: normalized.message, details: normalized.code };
    case 'API_KEY_INVALID':
      return { code: 'VALIDATION_FAILED', message: normalized.message, details: normalized.code };
    case 'RESOURCE_EXHAUSTED':
      return { code: 'RATE_LIMITED', message: normalized.message, details: normalized.code };
    case 'NOT_FOUND':
      return { code: 'NOT_FOUND', message: normalized.message, details: normalized.code };
    case 'GEMINI_API_KEY_MISSING':
    case 'GEMINI_UPSTREAM_ERROR':
      return { code: 'NETWORK_ERROR', message: normalized.message, details: normalized.code };
  }
}

function getClientOrThrow(
  env: NodeJS.ProcessEnv = process.env,
  clientFactory: GeminiClientFactory = createGeminiClient,
): GeminiClientLike {
  const apiKey = env['GEMINI_API_KEY']?.trim();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY_MISSING');
  }
  return clientFactory(apiKey);
}

function buildConversationPrompt(request: GeminiStreamRequest): string {
  const lines: string[] = [];
  if (request.activeFile?.path) {
    const truncated = request.activeFile.content.slice(0, 8_000);
    lines.push(`[Active Buffer: ${request.activeFile.path}]`, '```', truncated, '```', '');
  }
  for (const m of request.messages.slice(-16)) {
    const speaker = (m.role || 'user').toUpperCase();
    lines.push(`${speaker}: ${m.content}`);
  }
  return lines.join('\n\n') || 'Hello';
}

export async function* streamGeminiChat(
  request: GeminiStreamRequest,
  env: NodeJS.ProcessEnv = process.env,
  clientFactory: GeminiClientFactory = createGeminiClient,
  signal?: AbortSignal,
): AsyncGenerator<string> {
  if (signal?.aborted) {
    return;
  }
  const client = getClientOrThrow(env, clientFactory);
  const model = resolveGeminiModel(request.modelId, env);
  const contents = buildConversationPrompt(request);

  const stream = await client.models.generateContentStream({
    model,
    contents,
    config: {
      systemInstruction: request.systemPrompt || DEFAULT_SYSTEM_INSTRUCTION,
      ...(signal ? { abortSignal: signal } : {}),
    },
  });

  for await (const chunk of stream) {
    if (signal?.aborted) {
      break;
    }
    const c = chunk as GenerateContentResponse;
    if (c.text) {
      yield c.text;
    }
  }
}

export async function suggestGeminiTactics(
  request: AiSuggestionRequest,
  modelId?: string,
  env: NodeJS.ProcessEnv = process.env,
  clientFactory: GeminiClientFactory = createGeminiClient,
): Promise<StorageResult<AiSuggestion[]>> {
  const validation = validateProofSearchQuery(request.goal);
  if (!validation.valid) {
    return {
      success: false,
      error: {
        code: 'VALIDATION_FAILED',
        message: validation.message ?? 'Invalid goal syntax.',
        details: validation.errorCode,
      },
    };
  }

  try {
    const client = getClientOrThrow(env, clientFactory);
    const model = resolveGeminiModel(modelId, env);
    const prompt = [
      `Lean 4 Goal: ${request.goal}`,
      request.context ? `Context:\n${request.context.slice(0, 6_000)}` : '',
      'Suggest 1 to 3 candidate Lean 4 tactics.',
    ]
      .filter(Boolean)
      .join('\n\n');

    const response = await client.models.generateContent({
      model,
      contents: prompt,
      config: {
        systemInstruction: DEFAULT_SYSTEM_INSTRUCTION,
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              tactic: { type: Type.STRING, description: 'Candidate Lean 4 tactic' },
              confidence: { type: Type.STRING, description: 'low | medium | high' },
              explanation: { type: Type.STRING, description: 'Short tactical rationale' },
            },
          },
        },
      },
    });

    const rawText = (response.text ?? '[]').trim();
    const parsed = JSON.parse(rawText) as Array<{
      tactic?: string;
      confidence?: string;
      explanation?: string;
    }>;

    const suggestions: AiSuggestion[] = (Array.isArray(parsed) ? parsed : [])
      .filter((item): item is { tactic: string; confidence?: string; explanation?: string } =>
        typeof item.tactic === 'string' && item.tactic.trim().length > 0)
      .slice(0, 5)
      .map((item) => ({
        tactic: item.tactic.trim(),
        confidence:
          item.confidence === 'high' || item.confidence === 'low' ? item.confidence : 'medium',
        provider: 'gemini',
        explanation: item.explanation?.trim() || 'Candidate synthesized by Gemini (unverified)',
      }));

    if (suggestions.length === 0) {
      return {
        success: false,
        error: {
          code: 'NETWORK_ERROR',
          message: 'Gemini returned no tactic suggestions for the provided goal.',
          details: 'GEMINI_UPSTREAM_ERROR',
        },
      };
    }

    return { success: true, data: suggestions };
  } catch (err: unknown) {
    const normalized = normalizeGeminiError(err);
    return {
      success: false,
      error: toStorageError(normalized),
    };
  }
}

export async function repairGeminiProof(
  brokenProof: string,
  modelId?: string,
  env: NodeJS.ProcessEnv = process.env,
  clientFactory: GeminiClientFactory = createGeminiClient,
): Promise<StorageResult<string>> {
  if (!brokenProof.trim()) {
    return {
      success: false,
      error: {
        code: 'VALIDATION_FAILED',
        message: 'Broken proof input cannot be empty.',
      },
    };
  }

  try {
    const client = getClientOrThrow(env, clientFactory);
    const model = resolveGeminiModel(modelId, env);
    const response = await client.models.generateContent({
      model,
      contents: `Repair the following Lean 4 proof (return only the candidate Lean 4 code without markdown fences):\n\n${brokenProof.slice(0, 10_000)}`,
      config: {
        systemInstruction: DEFAULT_SYSTEM_INSTRUCTION,
      },
    });

    const repaired = (response.text ?? '')
      .replace(/^```(?:lean4?|lean)?\s*/i, '')
      .replace(/```$/i, '')
      .trim();

    if (!repaired) {
      return {
        success: false,
        error: {
          code: 'NETWORK_ERROR',
          message: 'Gemini returned an empty repair candidate.',
          details: 'GEMINI_UPSTREAM_ERROR',
        },
      };
    }

    return { success: true, data: repaired };
  } catch (err: unknown) {
    const normalized = normalizeGeminiError(err);
    return {
      success: false,
      error: toStorageError(normalized),
    };
  }
}
