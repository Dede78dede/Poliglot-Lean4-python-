/**
 * Consolidated Session Management Policy (Canonical Shared Layer)
 *
 * Operates two complementary, non-overlapping session subsystems:
 * 1. Server VFS Project Session Manager (long-lived 72h TTL with pinned exemptions)
 * 2. Client Notebook Kernel Session Manager (short-lived 30 min idle TTL)
 */

export interface ServerSessionPolicy {
  readonly perSessionBytes: number;
  readonly aggregateBytes: number;
  readonly ttlHours: number;
  readonly maxSessions: number;
  readonly pinnedExemptFromTtl: boolean;
  readonly cleanupIntervalMs: number;
}

export interface NotebookSessionPolicy {
  readonly maxSessionsPerUser: number;
  readonly maxSessionsTotal: number;
  readonly idleTtlMs: number;
  readonly pinnedSupported: boolean;
}

export const SESSION_POLICY: ServerSessionPolicy = Object.freeze({
  perSessionBytes: 500 * 1024 * 1024,
  aggregateBytes: 10 * 1024 * 1024 * 1024,
  ttlHours: 72,
  maxSessions: 1_000,
  pinnedExemptFromTtl: true,
  cleanupIntervalMs: 60 * 60 * 1000,
});

export const NOTEBOOK_POLICY: NotebookSessionPolicy = Object.freeze({
  maxSessionsPerUser: 5,
  maxSessionsTotal: 20,
  idleTtlMs: 30 * 60 * 1000,
  pinnedSupported: false,
});
