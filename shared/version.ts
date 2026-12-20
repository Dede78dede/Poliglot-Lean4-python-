/**
 * Canonical Release Candidate Version Policy (ADR-020 / Sprint 1 S1.2)
 *
 * Single source of truth for version references across runtime, reports,
 * bundle metrics, SBOM, and CI gates. Never claims GA before G0-G5 pass.
 */

export const CANDIDATE_VERSION = '2.3.0-rc' as const;
export const RELEASE_STAGE = 'release-candidate' as const;
export const NODE_ENGINE_CONSTRAINT = '>=22.0.0' as const;
