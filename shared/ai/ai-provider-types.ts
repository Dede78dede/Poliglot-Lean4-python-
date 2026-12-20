/**
 * Shared AI Provider Contracts (Isomorphic Client + Server)
 *
 * Extracted from `server/src/services/ai/ai-provider.ts` so browser providers
 * and routers depend only on `shared/` and never import from `server/`.
 */

import type { StorageResult } from '../types/storage';

/** Request payload sent to an AI proof suggestion or tactic strategy. */
export interface AiSuggestionRequest {
  /** Sanitized goal statement (max 10k chars, no control chars, balanced brackets). */
  readonly goal: string;
  /** Optional surrounding Lean or Python source context. */
  readonly context?: string;
  /** Optional maximum token budget (default 512). */
  readonly maxTokens?: number;
}

/** Single tactic suggestion returned by an AI or heuristic provider. */
export interface AiSuggestion {
  /** Suggested Lean 4 tactic snippet. */
  readonly tactic: string;
  /** Provider-estimated confidence band. */
  readonly confidence: 'low' | 'medium' | 'high';
  /** Canonical identifier of the provider that emitted this suggestion. */
  readonly provider: string;
  /** Optional human-readable rationale for the suggested tactic. */
  readonly explanation?: string;
}

/** Common strategy interface implemented by all local, cloud, and proxy AI providers. */
export interface AiProvider {
  /** Unique provider identifier. */
  readonly id: string;
  /** Human-readable provider display name. */
  readonly name: string;
  /** Checks whether the provider is currently configured and reachable. */
  isAvailable(): Promise<boolean>;
  /** Suggests candidate tactics for the supplied proof goal. */
  suggest(request: AiSuggestionRequest): Promise<StorageResult<AiSuggestion[]>>;
  /** Optional proof repair helper returning a patched proof candidate. */
  repair?(brokenProof: string): Promise<StorageResult<string>>;
}
