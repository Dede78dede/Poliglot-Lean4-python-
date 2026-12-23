/**
 * Sprint 3 Database Persistence Contract Suite
 *
 * Parameterized contract tests verifying:
 * - InMemoryPersistenceStore
 * - SqlitePersistenceStore (:memory: and file-backed WAL persistence across close/reopen)
 * - PostgresPersistenceStore (RLS SQL/001+002 migrations, transaction-scoped set_config,
 *   rollback on failure, parameterized $1..$n queries, and optional live PG execution when
 *   TEST_DATABASE_URL / DATABASE_URL is configured).
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { APP_ROLES } from '../../shared/auth/roles';
import {
  DEFAULT_SETTINGS,
  SETTINGS_MASKED_SECRET_PLACEHOLDER,
} from '../../shared/settings/settings-types';
import type { ArchonWorkspace } from '../../shared/types/blueprint';
import { computeContentHash } from '../../shared/crypto/sha256';
import {
  InMemoryPersistenceStore,
  resolveDefaultTenantId,
  resolveTenantId,
  type PersistenceStore,
} from '../../server/src/persistence/persistence-types';
import { SqlitePersistenceStore } from '../../server/src/persistence/sqlite-persistence';
import {
  PostgresPersistenceStore,
  createPostgresPoolFromUrl,
  listMigrationFiles,
  loadRlsMigrationSql,
  type PgClientLike,
  type PgPoolLike,
  type PgQueryResult,
} from '../../server/src/persistence/postgres-persistence';
import { ConsensusExecutionOrchestrator } from '../../server/src/services/verification/consensus-orchestrator';
import { KiminaClientProxy } from '../../server/src/services/kimina-client-proxy';
import { LeanProjectRunner } from '../../server/src/services/lean-project-runner';
import { buildIsolatedAxiomAuditEnvelope } from '../../server/src/runners/lean-runner-daemon';
import {
  WorkspaceStore,
  computeLedgerEntryHash,
  GENESIS_PREV_HASH,
} from '../../server/src/services/collaboration/workspace-store';
import {
  TokenVault,
  extractTicketTenantHint,
  extractTokenTenantHint,
} from '../../server/src/services/auth/token-vault';
import { UserStore } from '../../server/src/services/auth/user-store';
import { createAuthMiddleware } from '../../server/src/middleware/auth';
import {
  createSettingsRouter,
  decryptSettingsPayload,
  encryptSettingsPayload,
  mergePreservingSecrets,
} from '../../server/src/routes/settings';

function createSampleWorkspace(id: string, now = 1_700_000_000_000): ArchonWorkspace {
  return {
    id,
    name: `Workspace ${id}`,
    description: 'Contract test workspace',
    rootPath: `/tmp/${id}`,
    toolchain: 'v4.35.0',
    nodes: [
      {
        id: 'thm-main',
        label: 'thm_main',
        kind: 'theorem',
        status: 'claimed',
        filePath: 'Main.lean',
        code: 'theorem thm_main : True := trivial',
        contentHash: computeContentHash('theorem thm_main : True := trivial'),
        dependencies: [],
        claim: {
          userId: 'user-alice',
          userName: 'Alice',
          userColor: '#3b82f6',
          claimedAt: now,
          expiresAt: now + 60_000,
          agentType: 'human',
        },
      },
      {
        id: 'thm-expired',
        label: 'thm_expired',
        kind: 'lemma',
        status: 'claimed',
        filePath: 'Main.lean',
        code: 'lemma thm_expired : True := trivial',
        contentHash: computeContentHash('lemma thm_expired : True := trivial'),
        dependencies: ['thm-main'],
        claim: {
          userId: 'user-bob',
          userName: 'Bob',
          userColor: '#ef4444',
          claimedAt: now - 120_000,
          expiresAt: now - 10_000,
          agentType: 'human',
        },
      },
    ],
    edges: [
      {
        id: 'e-1',
        from: 'thm-main',
        to: 'thm-expired',
        role: 'theorem_dependency',
      },
    ],
    roadmap: [
      {
        id: 'ms-1',
        title: 'Milestone 1',
        description: 'Prove core lemmas',
        targetNodeIds: ['thm-main'],
        completed: false,
      },
    ],
    collaborators: [
      {
        userId: 'user-alice',
        userName: 'Alice',
        userColor: '#3b82f6',
        status: 'active',
        activeNodeId: 'thm-main',
        lastSeen: now,
        clientType: 'web',
      },
    ],
    ledger: [
      {
        seq: 1,
        id: 'led-1',
        timestamp: now,
        author: { id: 'user-alice', name: 'Alice', role: 'mathematician', color: '#3b82f6' },
        type: 'task_created',
        payload: { workspaceId: id },
        prevHash: GENESIS_PREV_HASH,
        integrityHash: computeLedgerEntryHash({
          seq: 1,
          id: 'led-1',
          timestamp: now,
          author: { id: 'user-alice', name: 'Alice', role: 'mathematician', color: '#3b82f6' },
          type: 'task_created',
          payload: { workspaceId: id },
          prevHash: GENESIS_PREV_HASH,
        }),
      },
    ],
    budget: {
      totalBudget: 100,
      spentUsd: 1.5,
      hardLimitUsd: 200,
      autoApproveBelowUsd: 5,
    },
    createdAt: now,
    updatedAt: now,
  };
}

interface ContractBackend {
  name: string;
  create(): Promise<{ store: PersistenceStore; reopen?: () => Promise<PersistenceStore>; cleanup: () => Promise<void> }>;
}

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const backends: ContractBackend[] = [
  {
    name: 'InMemoryPersistenceStore',
    async create() {
      const store = new InMemoryPersistenceStore();
      await store.migrate();
      return {
        store,
        cleanup: async () => {
          await store.close();
        },
      };
    },
  },
  {
    name: 'SqlitePersistenceStore (:memory:)',
    async create() {
      const store = new SqlitePersistenceStore(':memory:');
      await store.migrate();
      return {
        store,
        cleanup: async () => {
          await store.close();
        },
      };
    },
  },
  {
    name: 'SqlitePersistenceStore (disk WAL + restart)',
    async create() {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-s3-contract-'));
      tempDirs.push(dir);
      const dbPath = path.join(dir, 'contract.db');
      const store = new SqlitePersistenceStore(dbPath);
      await store.migrate();
      return {
        store,
        reopen: async () => new SqlitePersistenceStore(dbPath),
        cleanup: async () => {
          await store.close();
        },
      };
    },
  },
];

describe('Sprint 3 PersistenceStore Contract Matrix', () => {
  for (const backend of backends) {
    describe(backend.name, () => {
      it('enforces idempotent migrations, multi-tenant users/tokens/rotation, and stream ticket one-time consumption', async () => {
        const ctx = await backend.create();
        const { store } = ctx;
        try {
          // Idempotent migrate()
          await store.migrate();
          await store.ensureTenant('tenant-one', 'Tenant One');
          await store.ensureTenant('tenant-two', 'Tenant Two');

          // Users & duplicate username enforcement per tenant
          await store.upsertUser({
            tenantId: 'tenant-one',
            id: 'u-1',
            username: 'AdaLovelace',
            displayName: 'Ada',
            role: APP_ROLES.ADMIN,
            passwordSalt: 's1',
            passwordHash: 'h1',
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-01-01T00:00:00Z',
          });
          await store.upsertUser({
            tenantId: 'tenant-two',
            id: 'u-1',
            username: 'AdaLovelace',
            displayName: 'Ada T2',
            role: APP_ROLES.VERIFIER,
            passwordSalt: 's2',
            passwordHash: 'h2',
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-01-01T00:00:00Z',
          });
          await expect(
            store.upsertUser({
              tenantId: 'tenant-one',
              id: 'u-dup',
              username: 'adalovelace',
              displayName: 'Dup',
              role: APP_ROLES.VIEWER,
              passwordSalt: 's3',
              passwordHash: 'h3',
              createdAt: '2026-01-01T00:00:00Z',
              updatedAt: '2026-01-01T00:00:00Z',
            }),
          ).rejects.toThrow('USERNAME_ALREADY_EXISTS');

          expect((await store.getUserByUsername('tenant-one', 'ADALOVELACE'))?.displayName).toBe('Ada');
          expect((await store.getUserById('tenant-two', 'u-1'))?.displayName).toBe('Ada T2');
          expect(await store.listUsers('tenant-one')).toHaveLength(1);

          // Tokens, lookup by hash, atomic rotation, and per-user revocation
          await store.upsertToken({
            tenantId: 'tenant-one',
            id: 'tok-1',
            name: 'Primary Session',
            tokenHash: 'hash-tok-1',
            userId: 'u-1',
            role: APP_ROLES.ADMIN,
            baseRole: APP_ROLES.ADMIN,
            authType: 'session',
            createdAt: '2026-01-01T00:00:00Z',
          });
          expect(await store.getTokenByHash('tenant-two', 'hash-tok-1')).toBeNull();
          expect((await store.getTokenByHash('tenant-one', 'hash-tok-1'))?.id).toBe('tok-1');

          const rotated = await store.rotateToken(
            'tenant-one',
            'tok-1',
            {
              tenantId: 'tenant-one',
              id: 'tok-2',
              name: 'Primary Session',
              tokenHash: 'hash-tok-2',
              userId: 'u-1',
              role: APP_ROLES.ADMIN,
              baseRole: APP_ROLES.ADMIN,
              authType: 'session',
              createdAt: '2026-01-01T00:01:00Z',
            },
            '2026-01-01T00:01:00Z',
          );
          expect(rotated).toBe(true);
          expect((await store.getTokenById('tenant-one', 'tok-1'))?.revokedAt).toBe('2026-01-01T00:01:00Z');
          expect((await store.getTokenByHash('tenant-one', 'hash-tok-2'))?.revokedAt).toBeUndefined();
          expect(await store.updateTokenRole('tenant-one', 'tok-2', APP_ROLES.VERIFIER)).toBe(true);
          expect((await store.getTokenById('tenant-one', 'tok-2'))?.role).toBe(APP_ROLES.VERIFIER);

          const revokedCount = await store.revokeTokensForUser('tenant-one', 'u-1', '2026-01-01T00:02:00Z');
          expect(revokedCount).toBe(1);
          expect((await store.getTokenById('tenant-one', 'tok-2'))?.revokedAt).toBe('2026-01-01T00:02:00Z');

          // Single-use stream tickets: consume once, replay fails, wrong room fails, expired fails, wrong tenant fails
          await store.createStreamTicket({
            tenantId: 'tenant-one',
            id: 'stk-valid',
            ticketHash: 'thash-valid',
            channel: 'collab',
            resourceId: 'Main.lean',
            userId: 'u-1',
            role: APP_ROLES.COLLABORATOR,
            baseRole: APP_ROLES.COLLABORATOR,
            createdAt: '2026-01-01T00:00:00Z',
            expiresAt: '2099-01-01T00:00:00Z',
          });
          // Wrong tenant or wrong room fails before consuming
          expect(await store.consumeStreamTicket('tenant-two', 'thash-valid', 'collab', 'Main.lean', '2026-06-01T00:00:00Z')).toBeNull();
          expect(await store.consumeStreamTicket('tenant-one', 'thash-valid', 'collab', 'Other.lean', '2026-06-01T00:00:00Z')).toBeNull();
          // Correct consume succeeds once
          const consumed = await store.consumeStreamTicket(
            'tenant-one',
            'thash-valid',
            'collab',
            'Main.lean',
            '2026-06-01T00:00:00Z',
          );
          expect(consumed?.userId).toBe('u-1');
          // Replay fails closed
          expect(
            await store.consumeStreamTicket('tenant-one', 'thash-valid', 'collab', 'Main.lean', '2026-06-01T00:00:01Z'),
          ).toBeNull();

          // Expired ticket fails closed
          await store.createStreamTicket({
            tenantId: 'tenant-one',
            id: 'stk-exp',
            ticketHash: 'thash-exp',
            channel: 'sse',
            userId: 'u-1',
            role: APP_ROLES.VIEWER,
            baseRole: APP_ROLES.VIEWER,
            createdAt: '2026-01-01T00:00:00Z',
            expiresAt: '2026-01-01T00:00:10Z',
          });
          expect(
            await store.consumeStreamTicket('tenant-one', 'thash-exp', 'sse', undefined, '2026-01-01T00:01:00Z'),
          ).toBeNull();

          // Chat, Settings V2 & Quarantine
          await store.upsertChatSession({
            tenantId: 'tenant-one',
            id: 'chat-1',
            title: 'Theorem Session',
            providerId: 'gemini',
            modelId: 'gemini-2.5-flash',
            messagesJson: '[{"id":"m1","role":"user","content":"prove True","timestamp":1}]',
            createdAt: 100,
            updatedAt: 200,
          });
          expect(await store.listChatSessions('tenant-one')).toHaveLength(1);
          expect(await store.listChatSessions('tenant-two')).toHaveLength(0);

          await store.quarantineSettings({
            tenantId: 'tenant-one',
            id: 'q-1',
            reason: 'LEGACY_SETTINGS_V1',
            rawPayload: '{"version":1,"ciphertext":"legacy"}',
            versionDetected: 1,
            detectedAt: '2026-01-01T00:00:00Z',
          });
          const qActive = await store.getQuarantinedSettings('tenant-one');
          expect(qActive?.id).toBe('q-1');
          expect(await store.getQuarantinedSettings('tenant-two')).toBeNull();
          expect(await store.markQuarantineRecovered('tenant-one', 'q-1', '2026-01-01T00:05:00Z')).toBe(true);
          expect(await store.getQuarantinedSettings('tenant-one')).toBeNull();

          await store.saveSettings({
            tenantId: 'tenant-one',
            payloadJson: '{"version":2,"tenantId":"tenant-one"}',
            updatedAt: '2026-01-01T00:05:00Z',
          });
          expect((await store.getSettings('tenant-one'))?.payloadJson).toContain('"version":2');
          expect(await store.getSettings('tenant-two')).toBeNull();

          // Collab snapshot + healthcheck
          await store.upsertCollabSnapshot({
            tenantId: 'tenant-one',
            workspaceKey: '/tmp/ws',
            docId: 'Main.lean',
            content: 'theorem ok : True := trivial',
            version: 3,
            updatedAt: 500,
          });
          expect((await store.getCollabSnapshot('tenant-one', '/tmp/ws', 'Main.lean'))?.content).toContain('trivial');
          expect(await store.getCollabSnapshot('tenant-two', '/tmp/ws', 'Main.lean')).toBeNull();

          const health = await store.healthcheck();
          expect(health.ok).toBe(true);
          expect(health.tenantCount).toBeGreaterThanOrEqual(2);
        } finally {
          await ctx.cleanup();
        }
      });

      it('persists normalized workspaces, enforces optimistic concurrency, preserves unexpired claims, and clears expired claims', async () => {
        const ctx = await backend.create();
        const { store } = ctx;
        const baseNow = Date.now();
        const ws = createSampleWorkspace('ws-contract-1', baseNow);

        let reopened: PersistenceStore | undefined;
        try {
          await store.ensureTenant('tenant-ws', 'Workspace Tenant');
          const created = await store.createWorkspace('tenant-ws', ws);
          expect(created.version).toBe(1);
          expect(created.workspace.nodes).toHaveLength(2);
          expect(created.workspace.edges).toHaveLength(1);
          expect(created.workspace.ledger).toHaveLength(1);

          // Optimistic concurrency: saving with expectedVersion=1 -> version 2; stale expectedVersion=1 -> WORKSPACE_VERSION_CONFLICT
          const saved = await store.saveWorkspace(
            'tenant-ws',
            { ...created.workspace, description: 'Updated v2' },
            1,
          );
          expect(saved.version).toBe(2);
          await expect(
            store.saveWorkspace('tenant-ws', { ...saved.workspace, description: 'Stale write' }, 1),
          ).rejects.toThrow('WORKSPACE_VERSION_CONFLICT');

          // Append hash-chained ledger entry
          const entry2Hash = computeLedgerEntryHash({
            seq: 2,
            id: 'led-2',
            timestamp: baseNow + 1000,
            author: { id: 'user-alice', name: 'Alice', role: 'mathematician', color: '#3b82f6' },
            type: 'node_claimed',
            nodeId: 'thm-main',
            payload: { note: 'working' },
            prevHash: ws.ledger[0]!.integrityHash,
          });
          await store.appendWorkspaceLedgerEntry('tenant-ws', 'ws-contract-1', {
            seq: 2,
            id: 'led-2',
            timestamp: baseNow + 1000,
            author: { id: 'user-alice', name: 'Alice', role: 'mathematician', color: '#3b82f6' },
            type: 'node_claimed',
            nodeId: 'thm-main',
            payload: { note: 'working' },
            prevHash: ws.ledger[0]!.integrityHash,
            integrityHash: entry2Hash,
          });

          // Reopen disk SQLite if applicable
          const targetStore = ctx.reopen ? (reopened = await ctx.reopen()) : store;

          // Tenant isolation: another tenant sees nothing
          expect(await targetStore.getWorkspace('default', 'ws-contract-1')).toBeNull();

          // Reconcile expired claims at baseNow: thm-expired released, thm-main unexpired preserved!
          const expired = await targetStore.reconcileExpiredClaims('tenant-ws', 'ws-contract-1', baseNow);
          expect(expired).toHaveLength(1);
          expect(expired[0]).toContain('thm-expired');

          const after = await targetStore.getWorkspace('tenant-ws', 'ws-contract-1');
          expect(after).not.toBeNull();
          const mainNode = after!.workspace.nodes.find((n) => n.id === 'thm-main');
          const expNode = after!.workspace.nodes.find((n) => n.id === 'thm-expired');
          expect(mainNode?.status).toBe('claimed');
          expect(mainNode?.claim?.userId).toBe('user-alice');
          expect(expNode?.status).toBe('unproven');
          expect(expNode?.claim).toBeUndefined();
          expect(after!.workspace.ledger).toHaveLength(2);
          expect(after!.workspace.ledger[1]?.prevHash).toBe(ws.ledger[0]!.integrityHash);
        } finally {
          if (reopened) await reopened.close();
          await ctx.cleanup();
        }
      });
    });
  }

  it('rolls back SQLite workspace transactions cleanly when an injected failure occurs mid-save', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-s3-rollback-'));
    tempDirs.push(dir);
    const dbPath = path.join(dir, 'rollback.db');
    const sqlite = new SqlitePersistenceStore(dbPath);
    await sqlite.migrate();
    try {
      const ws = createSampleWorkspace('ws-rollback');
      await sqlite.createWorkspace('default', ws);

      // Corrupt edge with undefined id or force foreign/constraint failure via duplicate edge IDs in transaction
      await expect(
        sqlite.saveWorkspace(
          'default',
          {
            ...ws,
            description: 'Partial corrupted save',
            edges: [
              { id: 'dup-edge', from: 'thm-main', to: 'thm-expired', role: 'theorem_dependency' },
              { id: 'dup-edge', from: 'thm-main', to: 'thm-expired', role: 'theorem_dependency' },
            ],
          },
          1,
        ),
      ).rejects.toThrow();

      // Prior version and description must remain intact because saveWorkspace wrapped in BEGIN/ROLLBACK
      const preserved = await sqlite.getWorkspace('default', 'ws-rollback');
      expect(preserved?.version).toBe(1);
      expect(preserved?.workspace.description).toBe('Contract test workspace');
    } finally {
      await sqlite.close();
    }
  });

  it('verifies PostgreSQL migrations, RLS policies on all Sprint 3 tables, set_config tenant binding, and transaction rollback', async () => {
    const migrationFiles = listMigrationFiles();
    expect(migrationFiles.some((f) => f.endsWith('001_multi_tenant_rls.sql'))).toBe(true);
    expect(migrationFiles.some((f) => f.endsWith('002_sprint3_multi_tenant_rls.sql'))).toBe(true);

    const rlsSql = loadRlsMigrationSql();
    const expectedRlsTables = [
      'users',
      'chat_sessions',
      'user_settings',
      'tokens',
      'stream_tickets',
      'settings_quarantine',
      'workspaces',
      'blueprint_nodes',
      'blueprint_edges',
      'workspace_roadmap',
      'workspace_collaborators',
      'node_claims',
      'workspace_ledger',
      'collab_snapshots',
    ];
    for (const table of expectedRlsTables) {
      expect(rlsSql).toContain(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`);
      expect(rlsSql).toContain(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`);
    }

    const recorded: Array<{ sql: string; params: readonly unknown[] }> = [];
    let rolledBack = false;

    const mockPool: PgPoolLike = {
      query: async <R = Record<string, unknown>>(sql: string, params: readonly unknown[] = []): Promise<PgQueryResult<R>> => {
        recorded.push({ sql, params });
        if (sql.includes('FAIL_TRIGGER')) {
          throw new Error('PG_SIMULATED_ERROR');
        }
        return { rows: [], rowCount: 0 };
      },
      connect: async (): Promise<PgClientLike> => ({
        query: async <R = Record<string, unknown>>(sql: string, params: readonly unknown[] = []): Promise<PgQueryResult<R>> => {
          recorded.push({ sql, params });
          if (sql === 'ROLLBACK') {
            rolledBack = true;
          }
          if (sql.includes('SELECT version FROM workspaces')) {
            return { rows: [{ version: 1 } as unknown as R], rowCount: 1 };
          }
          if (sql.includes('DELETE FROM')) {
            throw new Error('PG_MID_TX_FAILURE');
          }
          return { rows: [], rowCount: 0 };
        },
        release: () => undefined,
      }),
    };

    const pgStore = new PostgresPersistenceStore(mockPool);
    await pgStore.migrate();
    expect(recorded.some((q) => q.sql.includes('CREATE TABLE IF NOT EXISTS stream_tickets'))).toBe(true);

    // Trigger mid-transaction error on saveWorkspace and assert ROLLBACK + set_config('app.tenant_id', ...)
    const ws = createSampleWorkspace('ws-pg-tx');
    await expect(pgStore.saveWorkspace('tenant-pg', ws, 1)).rejects.toThrow('PG_MID_TX_FAILURE');
    expect(rolledBack).toBe(true);
    expect(
      recorded.some(
        (q) => q.sql === "SELECT set_config('app.tenant_id', $1, true)" && q.params[0] === 'tenant-pg',
      ),
    ).toBe(true);

    // Optional live PostgreSQL hook when TEST_DATABASE_URL or DATABASE_URL is explicitly provided
    const liveUrl = process.env['TEST_DATABASE_URL']?.trim() || process.env['DATABASE_URL']?.trim();
    if (liveUrl) {
      const livePool = await createPostgresPoolFromUrl(liveUrl);
      const liveStore = new PostgresPersistenceStore(livePool);
      try {
        await liveStore.migrate();
        const health = await liveStore.healthcheck();
        expect(health.ok).toBe(true);
        const testTenant = `s3_live_${Date.now()}`;
        await liveStore.ensureTenant(testTenant, 'Live Test');
        await liveStore.createWorkspace(testTenant, createSampleWorkspace('ws-live-1'));
        expect((await liveStore.getWorkspace(testTenant, 'ws-live-1'))?.version).toBe(1);
      } finally {
        await liveStore.close();
      }
    }
  });

  it('exercises full PostgresPersistenceStore CRUD, workspace hydration, claim reconciliation, errors, and non-pooled executor fallback', async () => {
    interface RowObj {
      [key: string]: unknown;
    }

    const db = {
      tenants: new Map<string, RowObj>(),
      users: new Map<string, RowObj>(),
      tokens: new Map<string, RowObj>(),
      stream_tickets: new Map<string, RowObj>(),
      chat_sessions: new Map<string, RowObj>(),
      user_settings: new Map<string, RowObj>(),
      settings_quarantine: new Map<string, RowObj>(),
      workspaces: new Map<string, RowObj>(),
      blueprint_nodes: new Map<string, RowObj>(),
      node_claims: new Map<string, RowObj>(),
      blueprint_edges: new Map<string, RowObj>(),
      workspace_roadmap: new Map<string, RowObj>(),
      workspace_collaborators: new Map<string, RowObj>(),
      workspace_ledger: new Map<string, RowObj>(),
      collab_snapshots: new Map<string, RowObj>(),
    };

    let forceDuplicateUserError = false;
    let poolEnded = false;

    const runSql = <R = Record<string, unknown>>(
      rawSql: string,
      params: readonly unknown[] = [],
    ): PgQueryResult<R> => {
      const sql = rawSql.replace(/\s+/g, ' ').trim();

      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
        return { rows: [], rowCount: 0 };
      }
      if (sql.startsWith("SELECT set_config('app.tenant_id'")) {
        return { rows: [{ set_config: params[0] } as unknown as R], rowCount: 1 };
      }
      if (sql.includes('CREATE TABLE') || sql.includes('ALTER TABLE') || sql.includes('CREATE POLICY')) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.startsWith('INSERT INTO tenants')) {
        const tid = String(params[0]);
        if (!db.tenants.has(tid)) db.tenants.set(tid, { id: tid, name: params[1] });
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('SELECT COUNT(*) AS cnt FROM tenants')) {
        return { rows: [{ cnt: db.tenants.size } as unknown as R], rowCount: 1 };
      }

      // Users
      if (sql.startsWith('SELECT tenant_id, id, username') && sql.includes('FROM users')) {
        const tid = String(params[0]);
        let rows = Array.from(db.users.values()).filter((r) => r['tenant_id'] === tid);
        if (sql.includes('AND id = $2')) rows = rows.filter((r) => r['id'] === params[1]);
        if (sql.includes('AND username_lower = $2')) rows = rows.filter((r) => r['username_lower'] === params[1]);
        return { rows: rows as unknown as R[], rowCount: rows.length };
      }
      if (sql.startsWith('INSERT INTO users')) {
        if (forceDuplicateUserError) {
          throw new Error('duplicate key value violates unique constraint "users_tenant_username_lower_uidx"');
        }
        const key = `${params[0]}::${params[1]}`;
        db.users.set(key, {
          tenant_id: params[0],
          id: params[1],
          username: params[2],
          username_lower: params[3],
          display_name: params[4],
          role: params[5],
          password_salt: params[6],
          password_hash: params[7],
          created_at: params[8],
          updated_at: params[9],
          last_login_at: params[10],
        });
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('DELETE FROM users')) {
        const deleted = db.users.delete(`${params[0]}::${params[1]}`);
        return { rows: [], rowCount: deleted ? 1 : 0 };
      }

      // Tokens
      if (sql.startsWith('SELECT * FROM tokens')) {
        const tid = String(params[0]);
        let rows = Array.from(db.tokens.values()).filter((r) => r['tenant_id'] === tid);
        if (sql.includes('AND user_id = $2')) rows = rows.filter((r) => r['user_id'] === params[1]);
        if (sql.includes('AND id = $2')) rows = rows.filter((r) => r['id'] === params[1]);
        if (sql.includes('AND token_hash = $2')) rows = rows.filter((r) => r['token_hash'] === params[1]);
        return { rows: rows as unknown as R[], rowCount: rows.length };
      }
      if (sql.startsWith('INSERT INTO tokens')) {
        const key = `${params[0]}::${params[1]}`;
        db.tokens.set(key, {
          tenant_id: params[0],
          id: params[1],
          name: params[2],
          token_hash: params[3],
          user_id: params[4],
          role: params[5],
          base_role: params[6],
          auth_type: params[7],
          created_at: params[8],
          expires_at: params[9],
          revoked_at: params[10],
          last_used_at: params[11],
        });
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('UPDATE tokens SET role = $1')) {
        const rec = db.tokens.get(`${params[1]}::${params[2]}`);
        if (!rec || rec['revoked_at']) return { rows: [], rowCount: 0 };
        rec['role'] = params[0];
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('UPDATE tokens SET revoked_at = COALESCE')) {
        const rec = db.tokens.get(`${params[1]}::${params[2]}`);
        if (!rec) return { rows: [], rowCount: 0 };
        rec['revoked_at'] = rec['revoked_at'] ?? params[0];
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('UPDATE tokens SET revoked_at = $1 WHERE tenant_id = $2 AND user_id = $3')) {
        let count = 0;
        for (const rec of db.tokens.values()) {
          if (rec['tenant_id'] === params[1] && rec['user_id'] === params[2] && !rec['revoked_at']) {
            rec['revoked_at'] = params[0];
            count++;
          }
        }
        return { rows: [], rowCount: count };
      }

      // Stream tickets
      if (sql.startsWith('INSERT INTO stream_tickets')) {
        const key = `${params[0]}::${params[1]}`;
        db.stream_tickets.set(key, {
          tenant_id: params[0],
          id: params[1],
          ticket_hash: params[2],
          channel: params[3],
          resource_id: params[4],
          user_id: params[5],
          role: params[6],
          base_role: params[7],
          expires_at: params[8],
          created_at: params[9],
          used_at: params[10],
        });
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('SELECT * FROM stream_tickets')) {
        const rows = Array.from(db.stream_tickets.values()).filter(
          (r) => r['tenant_id'] === params[0] && r['ticket_hash'] === params[1] && r['channel'] === params[2],
        );
        return { rows: rows as unknown as R[], rowCount: rows.length };
      }
      if (sql.startsWith('UPDATE stream_tickets SET used_at = $1')) {
        const rec = db.stream_tickets.get(`${params[1]}::${params[2]}`);
        if (!rec || rec['used_at']) return { rows: [], rowCount: 0 };
        rec['used_at'] = params[0];
        return { rows: [], rowCount: 1 };
      }

      // Chat
      if (sql.startsWith('SELECT tenant_id, id, title') && sql.includes('FROM chat_sessions')) {
        let rows = Array.from(db.chat_sessions.values()).filter((r) => r['tenant_id'] === params[0]);
        if (sql.includes('AND id = $2')) rows = rows.filter((r) => r['id'] === params[1]);
        return { rows: rows as unknown as R[], rowCount: rows.length };
      }
      if (sql.startsWith('INSERT INTO chat_sessions')) {
        db.chat_sessions.set(`${params[0]}::${params[1]}`, {
          tenant_id: params[0],
          id: params[1],
          title: params[2],
          provider_id: params[3],
          model_id: params[4],
          messages_json: params[5],
          created_at: params[6],
          updated_at: params[7],
        });
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('DELETE FROM chat_sessions')) {
        const deleted = db.chat_sessions.delete(`${params[0]}::${params[1]}`);
        return { rows: [], rowCount: deleted ? 1 : 0 };
      }

      // Settings & quarantine
      if (sql.startsWith('SELECT tenant_id, payload_json, updated_at FROM user_settings')) {
        const rec = db.user_settings.get(String(params[0]));
        return { rows: (rec ? [rec] : []) as unknown as R[], rowCount: rec ? 1 : 0 };
      }
      if (sql.startsWith('INSERT INTO user_settings')) {
        db.user_settings.set(String(params[0]), {
          tenant_id: params[0],
          payload_json: params[1],
          updated_at: params[2],
        });
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('INSERT INTO settings_quarantine')) {
        const key = `${params[0]}::${params[1]}`;
        if (!db.settings_quarantine.has(key)) {
          db.settings_quarantine.set(key, {
            tenant_id: params[0],
            id: params[1],
            reason: params[2],
            raw_payload: params[3],
            version_detected: params[4],
            detected_at: params[5],
            recovered_at: params[6],
          });
        }
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('FROM settings_quarantine')) {
        const rows = Array.from(db.settings_quarantine.values()).filter(
          (r) => r['tenant_id'] === params[0] && r['recovered_at'] === null,
        );
        return { rows: rows.slice(0, 1) as unknown as R[], rowCount: rows.length > 0 ? 1 : 0 };
      }
      if (sql.startsWith('UPDATE settings_quarantine SET recovered_at = $1')) {
        const rec = db.settings_quarantine.get(`${params[1]}::${params[2]}`);
        if (!rec) return { rows: [], rowCount: 0 };
        rec['recovered_at'] = params[0];
        return { rows: [], rowCount: 1 };
      }

      // Workspaces + hydration
      if (sql.startsWith('SELECT version FROM workspaces')) {
        const ws = db.workspaces.get(`${params[0]}::${params[1]}`);
        return { rows: (ws ? [{ version: ws['version'] }] : []) as unknown as R[], rowCount: ws ? 1 : 0 };
      }
      if (sql.startsWith('SELECT id FROM workspaces')) {
        const ws = db.workspaces.get(`${params[0]}::${params[1]}`);
        return { rows: (ws ? [{ id: ws['id'] }] : []) as unknown as R[], rowCount: ws ? 1 : 0 };
      }
      if (sql.startsWith('SELECT * FROM workspaces')) {
        let rows = Array.from(db.workspaces.values()).filter((r) => r['tenant_id'] === params[0]);
        if (sql.includes('AND id = $2')) rows = rows.filter((r) => r['id'] === params[1]);
        return { rows: rows as unknown as R[], rowCount: rows.length };
      }
      if (sql.startsWith('INSERT INTO workspaces')) {
        db.workspaces.set(`${params[0]}::${params[1]}`, {
          tenant_id: params[0],
          id: params[1],
          name: params[2],
          description: params[3],
          root_path: params[4],
          toolchain: params[5],
          budget_json: params[6],
          version: params[7],
          created_at: params[8],
          updated_at: params[9],
        });
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('DELETE FROM blueprint_nodes')) {
        for (const [k, v] of db.blueprint_nodes.entries()) {
          if (v['tenant_id'] === params[0] && v['workspace_id'] === params[1]) db.blueprint_nodes.delete(k);
        }
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('DELETE FROM node_claims')) {
        for (const [k, v] of db.node_claims.entries()) {
          const matchNode = params[2] !== undefined ? v['node_id'] === params[2] : true;
          if (v['tenant_id'] === params[0] && v['workspace_id'] === params[1] && matchNode) {
            db.node_claims.delete(k);
          }
        }
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('INSERT INTO blueprint_nodes')) {
        db.blueprint_nodes.set(`${params[0]}::${params[1]}::${params[2]}`, {
          tenant_id: params[0],
          workspace_id: params[1],
          id: params[2],
          payload_json: params[3],
          sort_order: params[4],
        });
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('INSERT INTO node_claims')) {
        db.node_claims.set(`${params[0]}::${params[1]}::${params[2]}`, {
          tenant_id: params[0],
          workspace_id: params[1],
          node_id: params[2],
          user_id: params[3],
          user_name: params[4],
          user_color: params[5],
          claimed_at: params[6],
          expires_at: params[7],
          agent_type: params[8],
          notes: params[9],
        });
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('DELETE FROM blueprint_edges')) {
        for (const [k, v] of db.blueprint_edges.entries()) {
          if (v['tenant_id'] === params[0] && v['workspace_id'] === params[1]) db.blueprint_edges.delete(k);
        }
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('INSERT INTO blueprint_edges')) {
        db.blueprint_edges.set(`${params[0]}::${params[1]}::${params[2]}`, {
          tenant_id: params[0],
          workspace_id: params[1],
          id: params[2],
          from_node: params[3],
          to_node: params[4],
          role: params[5],
          description: params[6],
        });
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('DELETE FROM workspace_roadmap')) {
        for (const [k, v] of db.workspace_roadmap.entries()) {
          if (v['tenant_id'] === params[0] && v['workspace_id'] === params[1]) db.workspace_roadmap.delete(k);
        }
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('INSERT INTO workspace_roadmap')) {
        db.workspace_roadmap.set(`${params[0]}::${params[1]}::${params[2]}`, {
          tenant_id: params[0],
          workspace_id: params[1],
          id: params[2],
          title: params[3],
          description: params[4],
          target_node_ids_json: params[5],
          completed: params[6],
          sort_order: params[7],
        });
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('DELETE FROM workspace_collaborators')) {
        for (const [k, v] of db.workspace_collaborators.entries()) {
          if (v['tenant_id'] === params[0] && v['workspace_id'] === params[1]) {
            db.workspace_collaborators.delete(k);
          }
        }
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('INSERT INTO workspace_collaborators')) {
        db.workspace_collaborators.set(`${params[0]}::${params[1]}::${params[2]}`, {
          tenant_id: params[0],
          workspace_id: params[1],
          user_id: params[2],
          user_name: params[3],
          user_color: params[4],
          status: params[5],
          active_node_id: params[6],
          last_seen: params[7],
          client_type: params[8],
        });
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('INSERT INTO workspace_ledger')) {
        const key = `${params[0]}::${params[1]}::${params[2]}`;
        if (!db.workspace_ledger.has(key) || !sql.includes('DO NOTHING')) {
          db.workspace_ledger.set(key, {
            tenant_id: params[0],
            workspace_id: params[1],
            seq: params[2],
            id: params[3],
            timestamp: params[4],
            author_json: params[5],
            type: params[6],
            node_id: params[7],
            payload_json: params[8],
            prev_hash: params[9],
            integrity_hash: params[10],
          });
        }
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('SELECT payload_json FROM blueprint_nodes')) {
        const rows = Array.from(db.blueprint_nodes.values())
          .filter((r) => r['tenant_id'] === params[0] && r['workspace_id'] === params[1])
          .sort((a, b) => Number(a['sort_order']) - Number(b['sort_order']));
        return { rows: rows as unknown as R[], rowCount: rows.length };
      }
      if (sql.startsWith('SELECT node_id, user_id') && sql.includes('FROM node_claims')) {
        const rows = Array.from(db.node_claims.values()).filter(
          (r) => r['tenant_id'] === params[0] && r['workspace_id'] === params[1],
        );
        return { rows: rows as unknown as R[], rowCount: rows.length };
      }
      if (sql.startsWith('SELECT id, from_node')) {
        const rows = Array.from(db.blueprint_edges.values()).filter(
          (r) => r['tenant_id'] === params[0] && r['workspace_id'] === params[1],
        );
        return { rows: rows as unknown as R[], rowCount: rows.length };
      }
      if (sql.startsWith('SELECT id, title, description')) {
        const rows = Array.from(db.workspace_roadmap.values()).filter(
          (r) => r['tenant_id'] === params[0] && r['workspace_id'] === params[1],
        );
        return { rows: rows as unknown as R[], rowCount: rows.length };
      }
      if (sql.startsWith('SELECT user_id, user_name')) {
        const rows = Array.from(db.workspace_collaborators.values()).filter(
          (r) => r['tenant_id'] === params[0] && r['workspace_id'] === params[1],
        );
        return { rows: rows as unknown as R[], rowCount: rows.length };
      }
      if (sql.startsWith('SELECT seq, id, timestamp')) {
        const rows = Array.from(db.workspace_ledger.values())
          .filter((r) => r['tenant_id'] === params[0] && r['workspace_id'] === params[1])
          .sort((a, b) => Number(a['seq']) - Number(b['seq']));
        return { rows: rows as unknown as R[], rowCount: rows.length };
      }
      if (sql.startsWith('SELECT nc.workspace_id, nc.node_id, bn.payload_json')) {
        const tid = String(params[0]);
        const hasWs = params.length === 3;
        const wsId = hasWs ? String(params[1]) : undefined;
        const nowMs = Number(hasWs ? params[2] : params[1]);
        const rows: RowObj[] = [];
        for (const claim of db.node_claims.values()) {
          if (claim['tenant_id'] !== tid) continue;
          if (wsId && claim['workspace_id'] !== wsId) continue;
          if (Number(claim['expires_at']) > nowMs) continue;
          const node = db.blueprint_nodes.get(`${tid}::${claim['workspace_id']}::${claim['node_id']}`);
          if (node) {
            rows.push({
              workspace_id: claim['workspace_id'],
              node_id: claim['node_id'],
              payload_json: node['payload_json'],
            });
          }
        }
        return { rows: rows as unknown as R[], rowCount: rows.length };
      }
      if (sql.startsWith('UPDATE blueprint_nodes SET payload_json = $1')) {
        const node = db.blueprint_nodes.get(`${params[1]}::${params[2]}::${params[3]}`);
        if (node) node['payload_json'] = params[0];
        return { rows: [], rowCount: node ? 1 : 0 };
      }
      if (sql.startsWith('UPDATE workspaces SET updated_at = $1, version = version + 1')) {
        const ws = db.workspaces.get(`${params[1]}::${params[2]}`);
        if (ws) {
          ws['updated_at'] = params[0];
          ws['version'] = Number(ws['version']) + 1;
        }
        return { rows: [], rowCount: ws ? 1 : 0 };
      }

      // Collab snapshots
      if (sql.startsWith('SELECT tenant_id, workspace_key')) {
        const rec = db.collab_snapshots.get(`${params[0]}::${params[1]}::${params[2]}`);
        return { rows: (rec ? [rec] : []) as unknown as R[], rowCount: rec ? 1 : 0 };
      }
      if (sql.startsWith('INSERT INTO collab_snapshots')) {
        db.collab_snapshots.set(`${params[0]}::${params[1]}::${params[2]}`, {
          tenant_id: params[0],
          workspace_key: params[1],
          doc_id: params[2],
          content: params[3],
          ydoc_state_base64: params[4],
          version: params[5],
          updated_at: params[6],
        });
        return { rows: [], rowCount: 1 };
      }

      return { rows: [], rowCount: 0 };
    };

    const statefulPool: PgPoolLike = {
      query: async <R = Record<string, unknown>>(sql: string, params: readonly unknown[] = []) =>
        runSql<R>(sql, params),
      connect: async () => ({
        query: async <R = Record<string, unknown>>(sql: string, params: readonly unknown[] = []) =>
          runSql<R>(sql, params),
        release: () => undefined,
      }),
      end: async () => {
        poolEnded = true;
      },
    };

    const pg = new PostgresPersistenceStore(statefulPool);
    await pg.applyMigrations();

    // Users full lifecycle + duplicate constraint
    await pg.upsertUser({
      tenantId: 't-pg',
      id: 'u1',
      username: 'Noether',
      displayName: 'Emmy Noether',
      role: APP_ROLES.ADMIN,
      passwordSalt: 'salt',
      passwordHash: 'hash',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      lastLoginAt: '2026-01-02T00:00:00Z',
    });
    expect((await pg.listUsers('t-pg'))).toHaveLength(1);
    expect((await pg.getUserById('t-pg', 'u1'))?.lastLoginAt).toBe('2026-01-02T00:00:00Z');
    expect((await pg.getUserByUsername('t-pg', 'noether'))?.id).toBe('u1');
    expect(await pg.getUserById('t-pg', 'missing')).toBeNull();
    expect(await pg.getUserByUsername('t-pg', 'missing')).toBeNull();
    forceDuplicateUserError = true;
    await expect(
      pg.upsertUser({
        tenantId: 't-pg',
        id: 'u2',
        username: 'Noether',
        displayName: 'Dup',
        role: APP_ROLES.VIEWER,
        passwordSalt: 's',
        passwordHash: 'h',
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      }),
    ).rejects.toThrow('USERNAME_ALREADY_EXISTS');
    forceDuplicateUserError = false;
    expect(await pg.deleteUser('t-pg', 'u1')).toBe(true);
    expect(await pg.deleteUser('t-pg', 'u1')).toBe(false);

    // Tokens full lifecycle including rotate missing token = false
    await pg.upsertToken({
      tenantId: 't-pg',
      id: 'tk1',
      name: 'API',
      tokenHash: 'h1',
      userId: 'u1',
      role: APP_ROLES.COLLABORATOR,
      baseRole: APP_ROLES.COLLABORATOR,
      authType: 'api-key',
      createdAt: '2026-01-01T00:00:00Z',
      expiresAt: '2099-01-01T00:00:00Z',
      lastUsedAt: '2026-01-02T00:00:00Z',
    });
    expect(await pg.listTokens('t-pg')).toHaveLength(1);
    expect(await pg.listTokens('t-pg', 'u1')).toHaveLength(1);
    expect((await pg.getTokenById('t-pg', 'tk1'))?.expiresAt).toBe('2099-01-01T00:00:00Z');
    expect(await pg.getTokenById('t-pg', 'missing')).toBeNull();
    expect((await pg.getTokenByHash('t-pg', 'h1'))?.id).toBe('tk1');
    expect(await pg.updateTokenRole('t-pg', 'tk1', APP_ROLES.VERIFIER)).toBe(true);
    expect(await pg.rotateToken('t-pg', 'missing', {
      tenantId: 't-pg',
      id: 'tk-x',
      name: 'X',
      tokenHash: 'hx',
      role: APP_ROLES.VIEWER,
      baseRole: APP_ROLES.VIEWER,
      authType: 'session',
      createdAt: '2026-01-01T00:00:00Z',
    }, '2026-01-02T00:00:00Z')).toBe(false);
    expect(await pg.rotateToken('t-pg', 'tk1', {
      tenantId: 't-pg',
      id: 'tk2',
      name: 'API',
      tokenHash: 'h2',
      userId: 'u1',
      role: APP_ROLES.VERIFIER,
      baseRole: APP_ROLES.COLLABORATOR,
      authType: 'api-key',
      createdAt: '2026-01-02T00:00:00Z',
    }, '2026-01-02T00:00:00Z')).toBe(true);
    expect(await pg.revokeToken('t-pg', 'tk2', '2026-01-03T00:00:00Z')).toBe(true);
    expect(await pg.revokeTokensForUser('t-pg', 'u1', '2026-01-03T00:00:00Z')).toBe(0);

    // Stream tickets full lifecycle
    await pg.createStreamTicket({
      tenantId: 't-pg',
      id: 'st1',
      ticketHash: 'sh1',
      channel: 'collab',
      resourceId: 'RoomA.lean',
      userId: 'u1',
      role: APP_ROLES.COLLABORATOR,
      baseRole: APP_ROLES.COLLABORATOR,
      createdAt: '2026-01-01T00:00:00Z',
      expiresAt: '2099-01-01T00:00:00Z',
    });
    expect(await pg.consumeStreamTicket('t-pg', 'missing', 'collab', 'RoomA.lean', '2026-06-01T00:00:00Z')).toBeNull();
    expect(await pg.consumeStreamTicket('t-pg', 'sh1', 'collab', 'RoomB.lean', '2026-06-01T00:00:00Z')).toBeNull();
    expect(await pg.consumeStreamTicket('t-pg', 'sh1', 'collab', 'RoomA.lean', '2100-01-01T00:00:00Z')).toBeNull();
    const okTicket = await pg.consumeStreamTicket('t-pg', 'sh1', 'collab', 'RoomA.lean', '2026-06-01T00:00:00Z');
    expect(okTicket?.usedAt).toBe('2026-06-01T00:00:00Z');
    expect(await pg.consumeStreamTicket('t-pg', 'sh1', 'collab', 'RoomA.lean', '2026-06-01T00:00:01Z')).toBeNull();

    // Chat, settings, quarantine
    await pg.upsertChatSession({
      tenantId: 't-pg',
      id: 'c1',
      title: 'T',
      providerId: 'gemini',
      modelId: 'gemini-2.5-flash',
      messagesJson: '[]',
      createdAt: 1,
      updatedAt: 2,
    });
    expect(await pg.listChatSessions('t-pg')).toHaveLength(1);
    expect((await pg.getChatSession('t-pg', 'c1'))?.title).toBe('T');
    expect(await pg.getChatSession('t-pg', 'missing')).toBeNull();
    expect(await pg.deleteChatSession('t-pg', 'c1')).toBe(true);

    expect(await pg.getSettings('t-pg')).toBeNull();
    await pg.saveSettings({ tenantId: 't-pg', payloadJson: '{"v":2}', updatedAt: '2026-01-01T00:00:00Z' });
    expect((await pg.getSettings('t-pg'))?.payloadJson).toBe('{"v":2}');
    await pg.quarantineSettings({
      tenantId: 't-pg',
      id: 'q1',
      reason: 'LEGACY',
      rawPayload: '{}',
      versionDetected: 1,
      detectedAt: '2026-01-01T00:00:00Z',
    });
    expect((await pg.getQuarantinedSettings('t-pg'))?.id).toBe('q1');
    expect(await pg.markQuarantineRecovered('t-pg', 'q1', '2026-01-02T00:00:00Z')).toBe(true);
    expect(await pg.getQuarantinedSettings('t-pg')).toBeNull();

    // Workspaces create, conflict, list, get, reconcile, ledger append, missing workspace
    const baseNow = 1_700_000_000_000;
    const ws = createSampleWorkspace('ws-pg-full', baseNow);
    await pg.createWorkspace('t-pg', ws);
    await expect(pg.createWorkspace('t-pg', ws)).rejects.toThrow('WORKSPACE_ALREADY_EXISTS');
    expect(await pg.listWorkspaces('t-pg')).toHaveLength(1);
    await pg.saveWorkspace('t-pg', { ...ws, description: 'v2' }, 1);
    await expect(pg.saveWorkspace('t-pg', ws, 1)).rejects.toThrow('WORKSPACE_VERSION_CONFLICT');
    const reconciledOne = await pg.reconcileExpiredClaims('t-pg', 'ws-pg-full', baseNow);
    expect(reconciledOne).toEqual(['ws-pg-full:thm-expired']);
    await pg.saveWorkspace('t-pg', ws, 3);
    const reconciledAll = await pg.reconcileExpiredClaims('t-pg', undefined, baseNow);
    expect(reconciledAll).toEqual(['ws-pg-full:thm-expired']);
    await expect(
      pg.appendWorkspaceLedgerEntry('t-pg', 'missing-ws', ws.ledger[0]!),
    ).rejects.toThrow('WORKSPACE_NOT_FOUND');
    await pg.appendWorkspaceLedgerEntry('t-pg', 'ws-pg-full', {
      ...ws.ledger[0]!,
      seq: 2,
      id: 'led-2',
    });
    const hydrated = await pg.getWorkspace('t-pg', 'ws-pg-full');
    expect(hydrated?.workspace.ledger).toHaveLength(2);
    expect(await pg.getWorkspace('t-pg', 'does-not-exist')).toBeNull();

    // Collab snapshots & non-pooled direct-query fallback
    await pg.upsertCollabSnapshot({
      tenantId: 't-pg',
      workspaceKey: '/tmp/pg',
      docId: 'A.lean',
      content: 'def a := 1',
      ydocStateBase64: 'AQID',
      version: 4,
      updatedAt: 99,
    });
    expect((await pg.getCollabSnapshot('t-pg', '/tmp/pg', 'A.lean'))?.ydocStateBase64).toBe('AQID');
    expect(await pg.getCollabSnapshot('t-pg', '/tmp/pg', 'missing')).toBeNull();

    const health = await pg.healthcheck();
    expect(health.dialect).toBe('postgres');
    expect(health.ok).toBe(true);

    // Direct executor without connect()
    const directStore = new PostgresPersistenceStore({
      query: async <R = Record<string, unknown>>(sql: string, params: readonly unknown[] = []) =>
        runSql<R>(sql, params),
    });
    expect(await directStore.listUsers('t-pg')).toHaveLength(0);
    await directStore.close();

    await pg.close();
    expect(poolEnded).toBe(true);
    await expect(createPostgresPoolFromUrl('   ')).rejects.toThrow('DATABASE_URL_REQUIRED');
  });

  it('covers WorkspaceStore standalone fallback, async optimistic concurrency guards, TokenVault & UserStore validation/bootstrap errors, and settings disk quarantine', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-s3-guards-'));
    tempDirs.push(dir);

    // 1. WorkspaceStore standalone vs async guards
    const memStore = new InMemoryPersistenceStore();
    await memStore.migrate();
    const durableWsStore = new WorkspaceStore({ persistence: memStore, defaultTenantId: 't-ws' });
    expect(durableWsStore.hasAsyncPersistence()).toBe(true);
    expect(() => durableWsStore.listWorkspaces()).toThrow('ASYNC_PERSISTENCE_REQUIRED');
    await durableWsStore.init('t-ws');
    const createdAsync = await durableWsStore.createWorkspaceAsync(
      {
        id: 'ws-guard',
        name: 'Guard WS',
        description: 'Async conflict checks',
        nodes: [
          {
            id: 'n1',
            label: 'n1',
            kind: 'theorem',
            status: 'unproven',
            filePath: 'Main.lean',
            dependencies: [],
          },
        ],
      },
      't-ws',
    );
    expect(createdAsync.version).toBe(1);
    expect((await durableWsStore.getWorkspaceAsync('ws-guard', 't-ws'))?.id).toBe('ws-guard');
    expect(await durableWsStore.getWorkspaceAsync('missing', 't-ws')).toBeUndefined();
    expect((await durableWsStore.claimNodeAsync('missing', 'n1', { id: 'u1', name: 'U1' }, 'human', undefined, 't-ws')).code).toBe('WORKSPACE_NOT_FOUND');
    await expect(durableWsStore.claimNodeAsync('ws-guard', 'n1', { id: 'u1', name: 'U1' }, 'human', undefined, 't-ws', 99)).rejects.toThrow('WORKSPACE_VERSION_CONFLICT');
    const claimOk = await durableWsStore.claimNodeAsync('ws-guard', 'n1', { id: 'u1', name: 'U1' }, 'human', 'lock', 't-ws', 1);
    expect(claimOk.success).toBe(true);
    expect((await durableWsStore.claimNodeAsync('ws-guard', 'n1', { id: 'u2', name: 'U2' }, 'human', undefined, 't-ws')).code).toBe('CONFLICT_ALREADY_CLAIMED');
    expect((await durableWsStore.releaseNodeAsync('missing', 'n1', 'u1', 't-ws')).code).toBe('WORKSPACE_NOT_FOUND');
    await expect(durableWsStore.releaseNodeAsync('ws-guard', 'n1', 'u1', 't-ws', 99)).rejects.toThrow('WORKSPACE_VERSION_CONFLICT');
    expect((await durableWsStore.releaseNodeAsync('ws-guard', 'n1', 'u2', 't-ws')).code).toBe('CONFLICT_ALREADY_CLAIMED');
    expect((await durableWsStore.verifyNodeAsync('missing', 'n1', 'trivial', { id: 'u1', name: 'U1' }, 't-ws')).code).toBe('WORKSPACE_NOT_FOUND');
    await expect(durableWsStore.verifyNodeAsync('ws-guard', 'n1', 'trivial', { id: 'u1', name: 'U1' }, 't-ws', 99)).rejects.toThrow('WORKSPACE_VERSION_CONFLICT');
    expect((await durableWsStore.updateNodeContentAsync('missing', 'n1', 'theorem n1 : True := by sorry', { id: 'u1', name: 'U1' }, 't-ws')).invalidated).toBe(false);
    await expect(durableWsStore.updateNodeContentAsync('ws-guard', 'n1', 'theorem n1 : True := by sorry', { id: 'u1', name: 'U1' }, 't-ws', 99)).rejects.toThrow('WORKSPACE_VERSION_CONFLICT');
    expect(await durableWsStore.appendLedgerEntryAsync('missing', { id: 'l1', timestamp: 1, author: { id: 'u1', name: 'U1', role: 'human', color: '#000' }, type: 'note', payload: {} }, 't-ws')).toBeUndefined();
    await expect(durableWsStore.appendLedgerEntryAsync('ws-guard', { id: 'l1', timestamp: 1, author: { id: 'u1', name: 'U1', role: 'human', color: '#000' }, type: 'note', payload: {} }, 't-ws', 99)).rejects.toThrow('WORKSPACE_VERSION_CONFLICT');
    await durableWsStore.appendLedgerEntryAsync('ws-guard', { id: 'l1', timestamp: 1, author: { id: 'u1', name: 'U1', role: 'human', color: '#000' }, type: 'note', payload: {} }, 't-ws');
    expect(await durableWsStore.reconcileExpiredClaimsAsync('t-ws', 'ws-guard', Date.now())).toEqual([]);

    const standaloneWsStore = new WorkspaceStore({ autoRecoverCrash: false });
    standaloneWsStore.setClaimTtlMs(120_000);
    expect(standaloneWsStore.getClaimTtlMs()).toBe(120_000);
    standaloneWsStore.updatePresence('liquid-tensor-main', {
      userId: 'p1',
      userName: 'Peer1',
      userColor: '#111',
      status: 'active',
      lastSeen: Date.now(),
      clientType: 'web',
    });
    expect(standaloneWsStore.getPresences('liquid-tensor-main')).toHaveLength(1);
    standaloneWsStore.removePresence('liquid-tensor-main', 'p1');
    expect(await standaloneWsStore.listWorkspacesAsync()).toHaveLength(1);
    expect(await standaloneWsStore.createWorkspaceAsync({ id: 'ws-st', name: 'ST', description: 'Standalone' })).toBeDefined();
    expect((await standaloneWsStore.claimNodeAsync('ws-st', 'missing', { id: 'u1', name: 'U1' })).success).toBe(false);
    expect(await standaloneWsStore.reconcileExpiredClaimsAsync('default', 'ws-st', Date.now())).toEqual([]);

    // 2. TokenVault standalone & async guards + bootstrap + hint edge cases
    expect(extractTokenTenantHint('')).toBeUndefined();
    expect(extractTokenTenantHint('invalid-prefix')).toBeUndefined();
    expect(extractTokenTenantHint('pgt.nodot')).toBeUndefined();
    expect(extractTokenTenantHint('pgt.invalid!.secret')).toBeUndefined();
    expect(extractTicketTenantHint('pgtk.valid')).toBeUndefined();

    const prevBootstrap = process.env['POLYGLOT_BOOTSTRAP_TOKEN'];
    process.env['POLYGLOT_BOOTSTRAP_TOKEN'] = 'pgt.dGVzdA.bootstrap-secret-123';
    try {
      const vaultFile = path.join(dir, 'tokens.json');
      fs.writeFileSync(vaultFile, '{bad-json', 'utf-8');
      expect(() => new TokenVault(vaultFile)).toThrow(/TOKEN_VAULT_CORRUPTED/);
      expect(fs.readdirSync(dir).some((f) => f.startsWith('tokens.json.corrupt-'))).toBe(true);
      const syncVault = new TokenVault(vaultFile);
      expect(syncVault.hasAsyncPersistence()).toBe(false);
      expect(syncVault.getPersistence()).toBeUndefined();
      expect((await syncVault.validateTokenAsync('pgt.dGVzdA.bootstrap-secret-123')).valid).toBe(true);
      expect(() => syncVault.createToken('bad-role', 't-bad', { role: 'superuser' as never })).toThrow('INVALID_ROLE');
      expect(() => syncVault.createToken('bad-base', 't-bad2', { baseRole: 'superuser' as never })).toThrow('INVALID_ROLE');
      const tk = await syncVault.createTokenAsync('ops', 'tk-sync-1', { role: APP_ROLES.VIEWER, tenantId: 't-sync' });
      expect(await syncVault.updateTokenRoleAsync('tk-sync-1', 'invalid' as never)).toBe(false);
      expect(await syncVault.updateTokenRoleAsync('tk-sync-1', APP_ROLES.COLLABORATOR)).toBe(true);
      const rotatedSync = await syncVault.rotateTokenAsync('tk-sync-1');
      expect(rotatedSync.newRawToken).toContain('pgt.');
      expect(await syncVault.listTokensAsync('missing-user')).toEqual([]);
      expect(await syncVault.revokeTokenAsync(rotatedSync.id)).toBe(true);
      expect(await syncVault.revokeTokensForUserAsync('none')).toBe(0);
      expect(() => syncVault.rotateToken('missing-id')).toThrow('not found');
      await expect(syncVault.issueStreamTicketAsync({ userId: 'u', role: 'bad' as never, channel: 'sse' })).rejects.toThrow('INVALID_ROLE');
      await expect(syncVault.issueStreamTicketAsync({ userId: 'u', role: APP_ROLES.VIEWER, baseRole: 'bad' as never, channel: 'sse' })).rejects.toThrow('INVALID_ROLE');
      const stStandalone = await syncVault.issueStreamTicketAsync({ userId: 'u1', role: APP_ROLES.VIEWER, channel: 'collab', resourceId: 'A.lean' });
      expect(await syncVault.consumeStreamTicketAsync('', 'collab')).toBeNull();
      expect(await syncVault.consumeStreamTicketAsync(stStandalone.ticket, 'collab', 'B.lean')).toBeNull();
      expect((await syncVault.consumeStreamTicketAsync(stStandalone.ticket, 'collab', 'A.lean'))?.userId).toBe('u1');
      expect(await syncVault.consumeStreamTicketAsync(stStandalone.ticket, 'collab', 'A.lean')).toBeNull();

      const asyncVault = new TokenVault({ persistence: memStore, defaultTenantId: 't-async-v' });
      expect(asyncVault.hasAsyncPersistence()).toBe(true);
      expect(asyncVault.getPersistence()).toBe(memStore);
      expect(() => asyncVault.listTokens()).toThrow('ASYNC_PERSISTENCE_REQUIRED');
      expect((await asyncVault.validateTokenAsync('pgt.dGVzdA.bootstrap-secret-123', 't-async-v')).valid).toBe(true);
      await asyncVault.createTokenAsync('async-tk', 'atk-1', { role: APP_ROLES.VERIFIER, userId: 'ua', tenantId: 't-async-v' });
      expect(await asyncVault.updateTokenRoleAsync('atk-1', 'bad' as never, 't-async-v')).toBe(false);
      await expect(asyncVault.rotateTokenAsync('missing', 't-async-v')).rejects.toThrow('not found');
    } finally {
      if (prevBootstrap === undefined) delete process.env['POLYGLOT_BOOTSTRAP_TOKEN'];
      else process.env['POLYGLOT_BOOTSTRAP_TOKEN'] = prevBootstrap;
    }

    // 3. UserStore standalone + async + error branches
    const usersFile = path.join(dir, 'users.json');
    fs.writeFileSync(usersFile, 'corrupt-json', 'utf-8');
    const syncUsers = new UserStore(usersFile);
    expect(syncUsers.hasAsyncPersistence()).toBe(false);
    expect(await syncUsers.isBootstrapRequiredAsync()).toBe(true);
    expect(await syncUsers.countUsersAsync()).toBe(0);
    const admin1 = await syncUsers.bootstrapAdminAsync({ username: 'euler_1', password: 'StrongPassword123!' });
    await expect(syncUsers.bootstrapAdminAsync({ username: 'euler_2', password: 'StrongPassword123!' })).rejects.toThrow('BOOTSTRAP_ALREADY_COMPLETED');
    expect(() => syncUsers.createUser({ username: 'a', password: 'StrongPassword123!', role: APP_ROLES.VIEWER })).toThrow('INVALID_USERNAME');
    expect(() => syncUsers.createUser({ username: 'valid_user', password: '123', role: APP_ROLES.VIEWER })).toThrow('PASSWORD_TOO_SHORT');
    expect(() => syncUsers.createUser({ username: 'valid_user', password: 'StrongPassword123!', role: 'bad' as never })).toThrow('INVALID_ROLE');
    expect(() => syncUsers.updateUserRole(admin1.id, 'bad' as never)).toThrow('INVALID_ROLE');
    expect(() => syncUsers.updateUserRole('missing', APP_ROLES.VIEWER)).toThrow('USER_NOT_FOUND');
    expect(() => syncUsers.updateUserRole(admin1.id, APP_ROLES.VIEWER)).toThrow('CANNOT_DEMOTE_LAST_ADMIN');
    expect(() => syncUsers.deleteUser(admin1.id)).toThrow('CANNOT_DELETE_LAST_ADMIN');
    expect(syncUsers.deleteUser('missing')).toBe(false);
    expect(await syncUsers.authenticateAsync('nobody', 'wrong')).toBeNull();
    expect(await syncUsers.authenticateAsync('euler_1', 'wrong')).toBeNull();
    expect((await syncUsers.authenticateAsync('euler_1', 'StrongPassword123!'))?.username).toBe('euler_1');
    expect((await syncUsers.getUserByIdAsync(admin1.id))?.id).toBe(admin1.id);
    expect((await syncUsers.getUserByUsernameAsync('euler_1'))?.id).toBe(admin1.id);
    expect(await syncUsers.listUsersAsync()).toHaveLength(1);

    const asyncUsers = new UserStore({ persistence: memStore, tenantId: 't-u' });
    expect(asyncUsers.hasAsyncPersistence()).toBe(true);
    expect(() => asyncUsers.listUsers('t-u')).toThrow('ASYNC_PERSISTENCE_REQUIRED');
    const au1 = await asyncUsers.bootstrapAdminAsync({ username: 'gauss_1', password: 'StrongPassword123!', tenantId: 't-u' });
    await expect(asyncUsers.updateUserRoleAsync(au1.id, APP_ROLES.VIEWER, 't-u')).rejects.toThrow('CANNOT_DEMOTE_LAST_ADMIN');
    await expect(asyncUsers.deleteUserAsync(au1.id, 't-u')).rejects.toThrow('CANNOT_DELETE_LAST_ADMIN');

    // 4. Settings V2 disk quarantine, tampered payload, mergePreservingSecrets, and recovery
    const diskSettingsPath = path.join(dir, 'settings.json');
    const mergedNewKeyDropped = mergePreservingSecrets(
      {
        ...DEFAULT_SETTINGS,
        providers: {
          ...DEFAULT_SETTINGS.providers,
          gemini: { ...DEFAULT_SETTINGS.providers['gemini']!, apiKey: SETTINGS_MASKED_SECRET_PLACEHOLDER },
        },
        mcp: { ...DEFAULT_SETTINGS.mcp, bearerToken: SETTINGS_MASKED_SECRET_PLACEHOLDER },
      },
      DEFAULT_SETTINGS,
    );
    expect(mergedNewKeyDropped.providers['gemini']?.apiKey).toBeUndefined();
    expect(mergedNewKeyDropped.mcp.bearerToken).toBe('');

    const encV2 = encryptSettingsPayload(DEFAULT_SETTINGS, diskSettingsPath, 'tenant-set');
    expect(decryptSettingsPayload(encV2, diskSettingsPath, 'other-tenant')).toBeNull();
    const tampered = JSON.parse(encV2) as Record<string, unknown>;
    tampered['nonce'] = Buffer.from('bad').toString('base64');
    expect(decryptSettingsPayload(tampered, diskSettingsPath, 'tenant-set')).toBeNull();
    expect(decryptSettingsPayload('{not-json', diskSettingsPath, 'tenant-set')).toBeNull();

    // Corrupt disk settings triggers quarantine on GET/PUT/export/import -> 409, then /recover restores it
    fs.writeFileSync(
      diskSettingsPath,
      JSON.stringify({ encrypted: true, alg: 'aes-256-gcm', iv: 'aa', tag: 'bb', ciphertext: 'cc' }),
      'utf-8',
    );
    const sVault = new TokenVault({ persistence: memStore, defaultTenantId: 'default' });
    const sAdmin = await sVault.createTokenAsync('settings-admin', 'sa-1', {
      role: APP_ROLES.ADMIN,
      userId: 'u-sa',
      tenantId: 'default',
    });
    const app = express();
    app.use(express.json());
    app.use('/api/v1/settings', createAuthMiddleware(sVault), createSettingsRouter(diskSettingsPath));

    expect((await request(app).get('/api/v1/settings').set('Authorization', `Bearer ${sAdmin.rawToken}`)).status).toBe(409);
    expect((await request(app).post('/api/v1/settings/export').set('Authorization', `Bearer ${sAdmin.rawToken}`)).status).toBe(409);
    expect((await request(app).put('/api/v1/settings').set('Authorization', `Bearer ${sAdmin.rawToken}`).send(DEFAULT_SETTINGS)).status).toBe(409);
    expect((await request(app).post('/api/v1/settings/import').set('Authorization', `Bearer ${sAdmin.rawToken}`).send(DEFAULT_SETTINGS)).status).toBe(409);

    const recOk = await request(app)
      .post('/api/v1/settings/recover')
      .set('Authorization', `Bearer ${sAdmin.rawToken}`)
      .send({ action: 'reset_to_defaults' });
    expect(recOk.status).toBe(200);
    expect(recOk.body.recovered).toBe(true);

    // No active quarantine now -> 404
    const recMissing = await request(app)
      .post('/api/v1/settings/recover')
      .set('Authorization', `Bearer ${sAdmin.rawToken}`)
      .send({ action: 'reset_to_defaults' });
    expect(recMissing.status).toBe(404);
  });

  it('exercises remaining Sprint 3 edge branches across InMemory, Postgres, WorkspaceStore, TokenVault, UserStore, and settings', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-s3-edge-'));
    tempDirs.push(dir);

    // 1. resolveDefaultTenantId / resolveTenantId edge branches
    expect(resolveDefaultTenantId({} as NodeJS.ProcessEnv)).toBe('default');
    expect(resolveDefaultTenantId({ POLYGLOT_DEFAULT_TENANT_ID: 'acme_1' } as NodeJS.ProcessEnv)).toBe('acme_1');
    expect(() => resolveDefaultTenantId({ POLYGLOT_DEFAULT_TENANT_ID: 'bad tenant!' } as NodeJS.ProcessEnv)).toThrow('INVALID_TENANT_ID');
    expect(resolveTenantId(['t-arr-1', 't-arr-2'])).toBe('t-arr-1');
    expect(() => resolveTenantId('bad tenant id!')).toThrow('INVALID_TENANT_ID');

    // 2. InMemoryPersistenceStore edge branches
    const mem = new InMemoryPersistenceStore();
    await mem.migrate();
    await mem.ensureTenant('t-m');
    await mem.upsertToken({
      tenantId: 't-m',
      id: 'm-tk1',
      name: 'M1',
      tokenHash: 'mh1',
      userId: 'mu1',
      role: APP_ROLES.VIEWER,
      baseRole: APP_ROLES.VIEWER,
      authType: 'api-key',
      createdAt: '2026-01-01T00:00:00Z',
    });
    expect(await mem.listTokens('t-m', 'mu1')).toHaveLength(1);
    expect(await mem.updateTokenRole('t-m', 'missing', APP_ROLES.ADMIN)).toBe(false);
    expect(await mem.revokeToken('t-m', 'missing', '2026-01-01T00:00:00Z')).toBe(false);
    expect(await mem.rotateToken('t-m', 'missing', {
      tenantId: 't-m',
      id: 'x',
      name: 'x',
      tokenHash: 'hx',
      role: APP_ROLES.VIEWER,
      baseRole: APP_ROLES.VIEWER,
      authType: 'api-key',
      createdAt: '2026-01-01T00:00:00Z',
    }, '2026-01-01T00:00:00Z')).toBe(false);
    expect(await mem.revokeTokensForUser('t-m', 'mu1', '2026-01-02T00:00:00Z')).toBe(1);
    expect(await mem.updateTokenRole('t-m', 'm-tk1', APP_ROLES.ADMIN)).toBe(false);
    expect(await mem.getChatSession('t-m', 'missing')).toBeNull();
    await mem.upsertChatSession({
      tenantId: 't-m',
      id: 'mc1',
      title: 'C',
      providerId: 'gemini',
      modelId: 'gemini-2.5-flash',
      messagesJson: '[]',
      createdAt: 1,
      updatedAt: 2,
    });
    expect((await mem.getChatSession('t-m', 'mc1'))?.id).toBe('mc1');
    expect(await mem.deleteChatSession('t-m', 'mc1')).toBe(true);
    expect(await mem.deleteChatSession('t-m', 'mc1')).toBe(false);

    const kNow = Date.now();
    const memWs = createSampleWorkspace('ws-mem-edge', kNow);
    const kvWs: ArchonWorkspace = {
      ...memWs,
      nodes: [
        {
          id: 'thm-kv',
          label: 'thm_kv',
          kind: 'theorem',
          status: 'claimed',
          filePath: 'Main.lean',
          code: 'theorem thm_kv : True := trivial',
          contentHash: computeContentHash('theorem thm_kv : True := trivial'),
          dependencies: [],
          claim: {
            userId: 'u1',
            userName: 'U1',
            userColor: '#000',
            claimedAt: kNow - 20_000,
            expiresAt: kNow - 1_000,
            agentType: 'human',
          },
        },
      ],
    };
    await mem.saveWorkspace('t-m', kvWs);
    expect(await mem.reconcileExpiredClaims('t-m', undefined, kNow)).toEqual(['ws-mem-edge:thm-kv']);
    expect((await mem.getWorkspace('t-m', 'ws-mem-edge'))?.workspace.nodes[0]?.status).toBe('unproven');
    await expect(mem.appendWorkspaceLedgerEntry('t-m', 'missing-ws', kvWs.ledger[0]!)).rejects.toThrow('WORKSPACE_NOT_FOUND');

    // 3. PostgresPersistenceStore optional fields, kernel_verified preserve, rethrow & empty readback fallback
    const emptyPg = new PostgresPersistenceStore({
      query: async <R = Record<string, unknown>>(
        sql: string,
        params: readonly unknown[] = [],
      ): Promise<PgQueryResult<R>> => {
        if (sql.includes('FAIL_OTHER') || params.includes('FAIL_OTHER')) throw new Error('PG_OTHER_ERROR');
        if (sql.includes('SELECT nc.workspace_id')) {
          return {
            rows: [
              {
                workspace_id: 'ws-kv',
                node_id: 'n-kv',
                payload_json: JSON.stringify({
                  id: 'n-kv',
                  label: 'n_kv',
                  kind: 'theorem',
                  status: 'kernel_verified',
                  filePath: 'Main.lean',
                  dependencies: [],
                }),
              } as unknown as R,
            ],
            rowCount: 1,
          };
        }
        return { rows: [], rowCount: 0 };
      },
    });
    expect(await emptyPg.reconcileExpiredClaims('t-pg', undefined, kNow)).toEqual(['ws-kv:n-kv']);
    const fallbackCreated = await emptyPg.createWorkspace('t-pg', {
      ...kvWs,
      edges: [{ id: 'e-desc', from: 'thm-kv', to: 'thm-kv', role: 'theorem_dependency', description: 'self' }],
      collaborators: [{ userId: 'u2', userName: 'U2', userColor: '#111', status: 'idle', lastSeen: kNow, clientType: 'cli' }],
      ledger: [{ ...kvWs.ledger[0]!, nodeId: undefined }],
    });
    expect(fallbackCreated.version).toBe(1);
    const fallbackSaved = await emptyPg.saveWorkspace('t-pg', kvWs);
    expect(fallbackSaved.version).toBe(1);
    await expect(
      emptyPg.upsertUser({
        tenantId: 't-pg',
        id: 'FAIL_OTHER',
        username: 'FAIL_OTHER',
        displayName: 'Fail',
        role: APP_ROLES.VIEWER,
        passwordSalt: 's',
        passwordHash: 'h',
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      }),
    ).rejects.toThrow('PG_OTHER_ERROR');

    // 4. TokenVault & UserStore extra branch paths
    const prevBoot = process.env['POLYGLOT_BOOTSTRAP_TOKEN'];
    process.env['POLYGLOT_BOOTSTRAP_TOKEN'] = 'pgt.ZGVmYXVsdA.same-boot-token';
    try {
      const vaultMem = new TokenVault({ persistence: mem, defaultTenantId: 't-m' });
      // Calling validateTokenAsync twice hits existing matching bootstrap token fast-path
      expect((await vaultMem.validateTokenAsync('pgt.ZGVmYXVsdA.same-boot-token', 't-m')).valid).toBe(true);
      expect((await vaultMem.validateTokenAsync('pgt.ZGVmYXVsdA.same-boot-token', 't-m')).valid).toBe(true);
      expect((await vaultMem.validateTokenAsync('', 't-m')).valid).toBe(false);
      expect((await vaultMem.validateTokenAsync('pgt.ZGVmYXVsdA.wrong', 't-m')).valid).toBe(false);
      const expAsync = await vaultMem.createTokenAsync('exp-async', 'eat-1', {
        role: APP_ROLES.VIEWER,
        userId: 'u-rev',
        expiresInMs: 120_000,
        tenantId: 't-m',
      });
      const rotExp = await vaultMem.rotateTokenAsync(expAsync.id, 't-m');
      expect(rotExp.expiresAt).toBeDefined();
      expect(await vaultMem.revokeTokenAsync('nonexistent-id', 't-m')).toBe(false);
      expect(await vaultMem.revokeTokensForUserAsync('u-rev', 't-m')).toBe(1);

      // Corrupt role in DB throws on rotateTokenAsync
      await mem.upsertToken({
        tenantId: 't-m',
        id: 'corrupt-role-tk',
        name: 'Corrupt',
        tokenHash: 'hc',
        role: 'not_a_role' as never,
        baseRole: APP_ROLES.VIEWER,
        authType: 'api-key',
        createdAt: '2026-01-01T00:00:00Z',
      });
      await expect(vaultMem.rotateTokenAsync('corrupt-role-tk', 't-m')).rejects.toThrow('invalid role metadata');

      // Standalone TokenVault branches (expiresInMs, revokeTokensForUser count>0, updateTokenRole on revoked)
      const standaloneVault2 = new TokenVault(path.join(dir, 'sv2.json'));
      const tExp2 = standaloneVault2.createToken('exp2', 'exp2', {
        role: APP_ROLES.COLLABORATOR,
        userId: 'u-bulk',
        expiresInMs: 120_000,
      });
      const rot2 = standaloneVault2.rotateToken(tExp2.id);
      expect(rot2.expiresAt).toBeDefined();
      expect(standaloneVault2.updateTokenRole(tExp2.id, APP_ROLES.ADMIN)).toBe(false);
      expect(standaloneVault2.revokeTokensForUser('u-bulk')).toBe(1);
      expect(standaloneVault2.revokeToken('missing')).toBe(false);
    } finally {
      if (prevBoot === undefined) delete process.env['POLYGLOT_BOOTSTRAP_TOKEN'];
      else process.env['POLYGLOT_BOOTSTRAP_TOKEN'] = prevBoot;
    }

    // 5. UserStore extra branches (2 admins -> demote & delete succeed; async CRUD; missing user)
    const usStandalone = new UserStore(path.join(dir, 'us2.json'));
    const a1 = usStandalone.bootstrapAdmin({ username: 'admin_a', password: 'StrongPassword123!' });
    const a2 = usStandalone.createUser({ username: 'admin_b', password: 'StrongPassword123!', role: APP_ROLES.ADMIN });
    expect(usStandalone.authenticate('missing_u', '')).toBeNull();
    expect(usStandalone.updateUserRole(a2.id, APP_ROLES.VIEWER).role).toBe(APP_ROLES.VIEWER);
    expect(usStandalone.deleteUser(a2.id)).toBe(true);
    expect(usStandalone.getUserById(a1.id)?.id).toBe(a1.id);

    const usAsync = new UserStore({ persistence: mem, tenantId: 't-m' });
    const aa1 = await usAsync.bootstrapAdminAsync({ username: 'async_a1', password: 'StrongPassword123!', tenantId: 't-m' });
    await expect(usAsync.bootstrapAdminAsync({ username: 'async_a2', password: 'StrongPassword123!', tenantId: 't-m' })).rejects.toThrow('BOOTSTRAP_ALREADY_COMPLETED');
    const aa2 = await usAsync.createUserAsync({ username: 'async_a2', password: 'StrongPassword123!', role: APP_ROLES.ADMIN, tenantId: 't-m' });
    await expect(usAsync.createUserAsync({ username: 'ASYNC_A2', password: 'StrongPassword123!', role: APP_ROLES.VIEWER, tenantId: 't-m' })).rejects.toThrow('USERNAME_ALREADY_EXISTS');
    expect(await usAsync.countUsersAsync('t-m')).toBe(2);
    expect((await usAsync.getUserByIdAsync(aa1.id, 't-m'))?.id).toBe(aa1.id);
    expect(await usAsync.getUserByIdAsync('missing', 't-m')).toBeNull();
    expect((await usAsync.getUserByUsernameAsync('async_a1', 't-m'))?.id).toBe(aa1.id);
    expect(await usAsync.getUserByUsernameAsync('missing', 't-m')).toBeNull();
    expect(await usAsync.authenticateAsync('missing', '', 't-m')).toBeNull();
    expect(await usAsync.authenticateAsync('async_a1', 'wrong-pass', 't-m')).toBeNull();
    expect((await usAsync.authenticateAsync('async_a1', 'StrongPassword123!', 't-m'))?.id).toBe(aa1.id);
    await expect(usAsync.updateUserRoleAsync(aa1.id, 'bad' as never, 't-m')).rejects.toThrow('INVALID_ROLE');
    await expect(usAsync.updateUserRoleAsync('missing', APP_ROLES.VIEWER, 't-m')).rejects.toThrow('USER_NOT_FOUND');
    expect((await usAsync.updateUserRoleAsync(aa2.id, APP_ROLES.COLLABORATOR, 't-m')).role).toBe(APP_ROLES.COLLABORATOR);
    expect(await usAsync.deleteUserAsync('missing', 't-m')).toBe(false);
    expect(await usAsync.deleteUserAsync(aa2.id, 't-m')).toBe(true);

    // 6. WorkspaceStore standalone & async tail branches
    const wsStandalone = new WorkspaceStore();
    await wsStandalone.init();
    expect(wsStandalone.getWorkspace('missing')).toBeUndefined();
    expect(wsStandalone.getPresences('missing')).toEqual([]);
    expect((await wsStandalone.verifyNode('liquid-tensor-main', 'missing-node', 'trivial')).success).toBe(false);
    expect(wsStandalone.updateNodeContent('missing', 'n', 'code').invalidated).toBe(false);
    expect(await wsStandalone.getWorkspaceWithVersionAsync('missing')).toBeNull();
    expect((await wsStandalone.releaseNodeAsync('liquid-tensor-main', 'missing-node', 'u1')).success).toBe(false);
    expect((await wsStandalone.verifyNodeAsync('liquid-tensor-main', 'missing-node', 'trivial')).success).toBe(false);
    expect((await wsStandalone.updateNodeContentAsync('missing', 'n', 'code')).invalidated).toBe(false);
    expect(await wsStandalone.appendLedgerEntryAsync('missing', { id: 'l', timestamp: 1, author: { id: 'u', name: 'U', role: 'human', color: '#000' }, type: 'note', payload: {} })).toBeUndefined();

    const wsDurableNoOrch = new WorkspaceStore({ persistence: mem, defaultTenantId: 't-m' });
    await wsDurableNoOrch.createWorkspaceAsync({
      id: 'ws-dur-edge',
      name: 'Durable Edge',
      description: 'Edge',
      toolchain: 'leanprover/lean4:v4.35.0-rc4',
      nodes: [{ id: 'nd1', label: 'nd1', kind: 'theorem', status: 'unproven', filePath: 'Main.lean', dependencies: [] }],
    }, 't-m');
    expect((await wsDurableNoOrch.verifyNode('ws-dur-edge', 'nd1', 'theorem nd1 : True := by sorry', { id: 'u1', name: 'U1' })).success).toBe(false);

    const realProxy = new KiminaClientProxy({ mode: 'real', baseUrl: 'http://localhost:8000', timeoutMs: 1000 });
    const realRunner = new LeanProjectRunner({ mode: 'real', runnerUrl: 'http://localhost:9099', authToken: 'tok', timeoutMs: 1000 });
    const consensusOrch = new ConsensusExecutionOrchestrator(realProxy, realRunner);
    const wsDurable = new WorkspaceStore({
      persistence: mem,
      defaultTenantId: 't-m',
      orchestrator: consensusOrch,
    });
    const mockKiminaDigest = 'ghcr.io/polyglot/kimina@sha256:4a7f2c9e1b8d3056f4e2a9c7d8b1035f6e8a4c2d9b7f1e3a5c8d0b2f4e6a9c13';
    const mockLakeDigest = 'ghcr.io/polyglot/lean-runner@sha256:9c3e5a7b2d4f6081a3c5e7b9d1f3057a9c2e4b6d8f0a1c3e5b7d9f2a4c6e8b04';
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const urlStr = String(input);
      if (urlStr.includes('/api/check')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { id?: string };
        return new Response(
          JSON.stringify({ id: body.id ?? '1', exitCode: 0, axioms: ['propext'], messages: [], imageDigest: mockKiminaDigest }),
          { status: 200 },
        );
      }
      const reqBody = JSON.parse(String(init?.body ?? '{}')) as {
        requestId?: string;
        sourceDigest?: string;
        manifestDigest?: string;
        expectedTargets?: string[];
      };
      const axiomAuditEnvelope = buildIsolatedAxiomAuditEnvelope(
        (reqBody.expectedTargets ?? ['nd1']).map((t) => ({ target: t, status: 'audited' as const, axioms: ['propext'] })),
        {
          expectedTargets: reqBody.expectedTargets ?? ['nd1'],
          ...(reqBody.requestId ? { requestId: reqBody.requestId } : {}),
          ...(reqBody.sourceDigest ? { sourceDigest: reqBody.sourceDigest } : {}),
          ...(reqBody.manifestDigest ? { manifestDigest: reqBody.manifestDigest } : {}),
          toolchain: 'leanprover/lean4:v4.35.0-rc4',
          runnerImageDigest: mockLakeDigest,
        },
      );
      return new Response(
        JSON.stringify({
          stdout: 'ok',
          stderr: '',
          exitCode: 0,
          toolchain: 'leanprover/lean4:v4.35.0-rc4',
          imageDigest: mockLakeDigest,
          axiomAuditEnvelope,
        }),
        { status: 200 },
      );
    });
    try {
      expect((await wsDurable.verifyNodeAsync('ws-dur-edge', 'nd1', 'theorem nd1 : True := trivial', { id: 'u1', name: 'U1' }, 't-m')).success).toBe(true);
    } finally {
      fetchSpy.mockRestore();
    }
    const inv = await wsDurable.updateNodeContentAsync('ws-dur-edge', 'nd1', 'theorem nd1 : True := by admit', { id: 'u1', name: 'U1' }, 't-m');
    expect(inv.invalidated).toBe(true);

    // 7. Settings V2 persistence & direct /recover on unquarantined corrupt DB/disk + restore_payload + 400 validation
    const setMem = new InMemoryPersistenceStore();
    await setMem.migrate();
    const setVault = new TokenVault({ persistence: setMem, defaultTenantId: 'default' });
    const setAdmin = await setVault.createTokenAsync('set-admin', 'sa-pg', {
      role: APP_ROLES.ADMIN,
      userId: 'u-admin',
      tenantId: 'default',
    });
    const setViewer = await setVault.createTokenAsync('set-viewer', 'sv-pg', {
      role: APP_ROLES.VIEWER,
      userId: 'u-view',
      tenantId: 'default',
    });
    const setApp = express();
    setApp.use(express.json());
    setApp.use('/api/v1/settings', createAuthMiddleware(setVault), createSettingsRouter({ storagePath: path.join(dir, 'db-set.json'), persistence: setMem }));

    // Put corrupt row in persistence and call /recover directly (without prior GET) + restore_payload!
    await setMem.saveSettings({ tenantId: 'default', payloadJson: '{"corrupt_v1":true}', updatedAt: '2026-01-01T00:00:00Z' });
    expect((await request(setApp).post('/api/v1/settings/recover').set('Authorization', `Bearer ${setAdmin.rawToken}`).send({ action: 'restore_payload' })).status).toBe(400);
    const recRestore = await request(setApp)
      .post('/api/v1/settings/recover')
      .set('Authorization', `Bearer ${setAdmin.rawToken}`)
      .send({ action: 'restore_payload', payload: DEFAULT_SETTINGS });
    expect(recRestore.status).toBe(200);
    expect(recRestore.body.action).toBe('restore_payload');

    // Viewer GET checks editable: false + PUT + import
    const getViewer = await request(setApp).get('/api/v1/settings').set('Authorization', `Bearer ${setViewer.rawToken}`);
    expect(getViewer.status).toBe(200);
    expect(getViewer.body.editable).toBe(false);
    expect((await request(setApp).put('/api/v1/settings').set('Authorization', `Bearer ${setAdmin.rawToken}`).send(DEFAULT_SETTINGS)).status).toBe(200);
    expect((await request(setApp).post('/api/v1/settings/import').set('Authorization', `Bearer ${setAdmin.rawToken}`).send(DEFAULT_SETTINGS)).status).toBe(200);

    // Direct disk /recover without prior GET
    const directDiskPath = path.join(dir, 'direct-corrupt.json');
    fs.writeFileSync(directDiskPath, '{not-v2', 'utf-8');
    const diskApp = express();
    diskApp.use(express.json());
    diskApp.use('/api/v1/settings', createAuthMiddleware(setVault), createSettingsRouter(directDiskPath));
    const recDiskDirect = await request(diskApp)
      .post('/api/v1/settings/recover')
      .set('Authorization', `Bearer ${setAdmin.rawToken}`)
      .send({ action: 'reset_to_defaults' });
    expect(recDiskDirect.status).toBe(200);
  });

  it('exercises SqlitePersistenceStore and TokenVault negative, optional-field, and reconciliation branches', async () => {
    const sqlite = new SqlitePersistenceStore(':memory:');
    await sqlite.migrate();
    await sqlite.ensureTenant('t-sq-edge', '  ');

    // Missing lookups return null / false
    expect(await sqlite.getUserById('t-sq-edge', 'missing-u')).toBeNull();
    expect(await sqlite.getUserByUsername('t-sq-edge', 'missing-u')).toBeNull();
    expect(await sqlite.deleteUser('t-sq-edge', 'missing-u')).toBe(false);
    expect(await sqlite.getTokenById('t-sq-edge', 'missing-tk')).toBeNull();
    expect(await sqlite.getTokenByHash('t-sq-edge', 'missing-hash')).toBeNull();
    expect(await sqlite.updateTokenRole('t-sq-edge', 'missing-tk', APP_ROLES.ADMIN)).toBe(false);
    expect(await sqlite.revokeToken('t-sq-edge', 'missing-tk', '2026-01-01T00:00:00Z')).toBe(false);
    expect(await sqlite.getChatSession('t-sq-edge', 'missing-chat')).toBeNull();
    expect(await sqlite.deleteChatSession('t-sq-edge', 'missing-chat')).toBe(false);
    expect(await sqlite.getSettings('t-sq-edge')).toBeNull();
    expect(await sqlite.getQuarantinedSettings('t-sq-edge')).toBeNull();
    expect(await sqlite.markQuarantineRecovered('t-sq-edge', 'missing-q', '2026-01-01T00:00:00Z')).toBe(false);
    expect(await sqlite.getWorkspace('t-sq-edge', 'missing-ws')).toBeNull();
    expect(await sqlite.getCollabSnapshot('t-sq-edge', '/k', 'missing.lean')).toBeNull();

    // Token record without optional userId / expiresAt / revokedAt / lastUsedAt
    await sqlite.upsertToken({
      tenantId: 't-sq-edge',
      id: 'tk-min',
      name: 'Minimal',
      tokenHash: 'h-min',
      role: APP_ROLES.VIEWER,
      baseRole: APP_ROLES.VIEWER,
      authType: 'api-key',
      createdAt: '2026-01-01T00:00:00Z',
    });
    const minByHash = await sqlite.getTokenByHash('t-sq-edge', 'h-min');
    expect(minByHash?.userId).toBeUndefined();
    expect(minByHash?.expiresAt).toBeUndefined();

    // Token with userId + listTokens(tid, userId) + rotate missing vs rotate valid
    await sqlite.upsertToken({
      tenantId: 't-sq-edge',
      id: 'tk-u',
      name: 'UserTk',
      tokenHash: 'h-u',
      userId: 'u-filter',
      role: APP_ROLES.COLLABORATOR,
      baseRole: APP_ROLES.COLLABORATOR,
      authType: 'session',
      createdAt: '2026-01-01T00:00:00Z',
      expiresAt: '2099-01-01T00:00:00Z',
      lastUsedAt: '2026-01-02T00:00:00Z',
    });
    expect(await sqlite.listTokens('t-sq-edge', 'u-filter')).toHaveLength(1);
    expect(
      await sqlite.rotateToken(
        't-sq-edge',
        'missing-tk',
        {
          tenantId: 't-sq-edge',
          id: 'tk-never',
          name: 'N',
          tokenHash: 'h-never',
          role: APP_ROLES.VIEWER,
          baseRole: APP_ROLES.VIEWER,
          authType: 'api-key',
          createdAt: '2026-01-01T00:00:00Z',
        },
        '2026-01-02T00:00:00Z',
      ),
    ).toBe(false);
    expect(
      await sqlite.rotateToken(
        't-sq-edge',
        'tk-u',
        {
          tenantId: 't-sq-edge',
          id: 'tk-u2',
          name: 'UserTk2',
          tokenHash: 'h-u2',
          userId: 'u-filter',
          role: APP_ROLES.VERIFIER,
          baseRole: APP_ROLES.COLLABORATOR,
          authType: 'session',
          createdAt: '2026-01-02T00:00:00Z',
          expiresAt: '2099-01-01T00:00:00Z',
        },
        '2026-01-02T00:00:00Z',
      ),
    ).toBe(true);
    expect(await sqlite.updateTokenRole('t-sq-edge', 'tk-u', APP_ROLES.ADMIN)).toBe(false);

    // Stream ticket without optional resourceId + expired/replay branches
    await sqlite.createStreamTicket({
      tenantId: 't-sq-edge',
      id: 'st-min',
      ticketHash: 'sth-min',
      channel: 'sse',
      userId: 'u-filter',
      role: APP_ROLES.VIEWER,
      baseRole: APP_ROLES.VIEWER,
      createdAt: '2026-01-01T00:00:00Z',
      expiresAt: '2099-01-01T00:00:00Z',
    });
    expect(await sqlite.consumeStreamTicket('t-sq-edge', 'missing', 'sse')).toBeNull();
    expect(await sqlite.consumeStreamTicket('t-sq-edge', 'sth-min', 'sse', undefined, '2100-01-01T00:00:00Z')).toBeNull();
    const consumed = await sqlite.consumeStreamTicket('t-sq-edge', 'sth-min', 'sse', undefined, '2026-06-01T00:00:00Z');
    expect(consumed?.resourceId).toBeUndefined();
    expect(consumed?.usedAt).toBe('2026-06-01T00:00:00Z');
    expect(await sqlite.consumeStreamTicket('t-sq-edge', 'sth-min', 'sse', undefined, '2026-06-01T00:00:01Z')).toBeNull();

    // Duplicate workspace throws WORKSPACE_ALREADY_EXISTS; version conflict on saveWorkspace
    const sqNow = 1_700_000_000_000;
    const sqWs = createSampleWorkspace('ws-sq-edge', sqNow);
    const wsWithEdgeAndNoNodeId: ArchonWorkspace = {
      ...sqWs,
      nodes: [
        ...sqWs.nodes,
        {
          id: 'thm-kv-claimed',
          label: 'thm_kv_claimed',
          kind: 'theorem',
          status: 'kernel_verified',
          filePath: 'Main.lean',
          code: 'theorem thm_kv_claimed : True := trivial',
          contentHash: computeContentHash('theorem thm_kv_claimed : True := trivial'),
          dependencies: [],
          claim: {
            userId: 'u1',
            userName: 'U1',
            userColor: '#000',
            claimedAt: sqNow - 10_000,
            expiresAt: sqNow - 1_000,
            agentType: 'human',
          },
        },
      ],
      edges: [{ id: 'e-desc', from: 'thm-claimed', to: 'thm-expired', role: 'theorem_dependency', description: 'desc' }],
      collaborators: [
        { userId: 'uc1', userName: 'UC1', userColor: '#123', status: 'active', lastSeen: sqNow, clientType: 'web' },
      ],
      ledger: [{ ...sqWs.ledger[0]!, nodeId: undefined }],
    };
    await sqlite.createWorkspace('t-sq-edge', wsWithEdgeAndNoNodeId);
    await expect(sqlite.createWorkspace('t-sq-edge', wsWithEdgeAndNoNodeId)).rejects.toThrow('WORKSPACE_ALREADY_EXISTS');
    await expect(sqlite.saveWorkspace('t-sq-edge', wsWithEdgeAndNoNodeId, 99)).rejects.toThrow('WORKSPACE_VERSION_CONFLICT');

    // Reconcile expired claims without workspaceId preserves kernel_verified & resets non-verified
    const reconciled = await sqlite.reconcileExpiredClaims('t-sq-edge', undefined, sqNow);
    expect(reconciled).toContain('ws-sq-edge:thm-expired');
    expect(reconciled).toContain('ws-sq-edge:thm-kv-claimed');
    const afterRec = await sqlite.getWorkspace('t-sq-edge', 'ws-sq-edge');
    const kvNode = afterRec?.workspace.nodes.find((n) => n.id === 'thm-kv-claimed');
    expect(kvNode?.status).toBe('kernel_verified');

    // Ledger append on missing workspace fails, and without nodeId succeeds
    await expect(
      sqlite.appendWorkspaceLedgerEntry('t-sq-edge', 'missing-ws', sqWs.ledger[0]!),
    ).rejects.toThrow('WORKSPACE_NOT_FOUND');
    await sqlite.appendWorkspaceLedgerEntry('t-sq-edge', 'ws-sq-edge', {
      ...sqWs.ledger[0]!,
      seq: 2,
      id: 'led-no-node',
      nodeId: undefined,
    });

    // Collab snapshot with and without ydocStateBase64
    await sqlite.upsertCollabSnapshot({
      tenantId: 't-sq-edge',
      workspaceKey: '/k',
      docId: 'B.lean',
      content: 'def b := 2',
      ydocStateBase64: 'AQIDBA==',
      version: 2,
      updatedAt: sqNow,
    });
    expect((await sqlite.getCollabSnapshot('t-sq-edge', '/k', 'B.lean'))?.ydocStateBase64).toBe('AQIDBA==');

    // TokenVault edge branches: createTokenAsync without role (defaults to viewer), expiresInMs: 0, updateTokenRole true, validateToken invalid, rotate without expiresAt
    const tvMem = new InMemoryPersistenceStore();
    await tvMem.migrate();
    const tv = new TokenVault({ persistence: tvMem, defaultTenantId: 't-tv' });
    const tvDef = await tv.createTokenAsync('def-role', undefined, { tenantId: 't-tv', expiresInMs: 0 });
    expect((await tv.validateTokenAsync(tvDef.rawToken, 't-tv')).role).toBe(APP_ROLES.VIEWER);
    expect(tvDef.expiresAt).toBeUndefined();
    expect(await tv.updateTokenRoleAsync(tvDef.id, APP_ROLES.COLLABORATOR, 't-tv')).toBe(true);
    const tvRot = await tv.rotateTokenAsync(tvDef.id, 't-tv');
    expect(tvRot.expiresAt).toBeUndefined();

    const dirTv = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-tv-edge-'));
    tempDirs.push(dirTv);
    const syncTv = new TokenVault(path.join(dirTv, 'tv.json'));
    expect(syncTv.validateToken('bad-token').valid).toBe(false);
    const tNoExp = syncTv.createToken('no-exp', 'no-exp-id', { expiresInMs: 0 });
    expect(syncTv.validateToken(tNoExp.rawToken).role).toBe(APP_ROLES.VIEWER);
    expect(syncTv.rotateToken('no-exp-id').expiresAt).toBeUndefined();
    vi.useFakeTimers();
    try {
      const expiredTicket = await syncTv.issueStreamTicketAsync({
        userId: 'u1',
        role: APP_ROLES.VIEWER,
        channel: 'sse',
        ttlMs: 1,
      });
      vi.advanceTimersByTime(1_500);
      expect(await syncTv.consumeStreamTicketAsync(expiredTicket.ticket, 'sse')).toBeNull();
    } finally {
      vi.useRealTimers();
    }

    await sqlite.close();
  });

  it('exercises remaining PostgresPersistenceStore null-field/false paths and TokenVault fallback/hint branches', async () => {
    const emptyPg2 = new PostgresPersistenceStore({
      query: async <R = Record<string, unknown>>(sql: string): Promise<PgQueryResult<R>> => {
        if (sql.startsWith('SELECT * FROM tokens WHERE tenant_id = $1 AND id = $2')) {
          return {
            rows: [
              {
                tenant_id: 't-pg2',
                id: 'min-tk',
                name: 'Min',
                token_hash: 'h-min',
                user_id: null,
                role: 'viewer',
                base_role: 'viewer',
                auth_type: 'api-key',
                created_at: '2026-01-01T00:00:00Z',
                expires_at: null,
                revoked_at: null,
                last_used_at: null,
              } as unknown as R,
            ],
            rowCount: 1,
          };
        }
        if (sql.startsWith('SELECT * FROM stream_tickets')) {
          return {
            rows: [
              {
                tenant_id: 't-pg2',
                id: 'st-ok',
                ticket_hash: 'h-st',
                channel: 'sse',
                resource_id: null,
                user_id: 'u1',
                role: 'viewer',
                base_role: 'viewer',
                expires_at: '2099-01-01T00:00:00Z',
                created_at: '2026-01-01T00:00:00Z',
                used_at: null,
              } as unknown as R,
            ],
            rowCount: 1,
          };
        }
        if (sql.startsWith('SELECT tenant_id, id, reason') || sql.includes('FROM settings_quarantine')) {
          return {
            rows: [
              {
                tenant_id: 't-pg2',
                id: 'q-rec',
                reason: 'OLD',
                raw_payload: '{}',
                version_detected: 1,
                detected_at: '2026-01-01T00:00:00Z',
                recovered_at: '2026-01-02T00:00:00Z',
              } as unknown as R,
            ],
            rowCount: 1,
          };
        }
        if (sql.startsWith('SELECT tenant_id, workspace_key')) {
          return {
            rows: [
              {
                tenant_id: 't-pg2',
                workspace_key: '/k',
                doc_id: 'D.lean',
                content: 'x',
                ydoc_state_base64: null,
                version: 1,
                updated_at: 10,
              } as unknown as R,
            ],
            rowCount: 1,
          };
        }
        return { rows: [], rowCount: 0 };
      },
    });

    // Postgres false returns & optional nulls
    expect(await emptyPg2.updateTokenRole('t-pg2', 'missing', APP_ROLES.ADMIN)).toBe(false);
    expect(await emptyPg2.revokeToken('t-pg2', 'missing', '2026-01-01T00:00:00Z')).toBe(false);
    expect(await emptyPg2.deleteChatSession('t-pg2', 'missing')).toBe(false);
    expect(await emptyPg2.markQuarantineRecovered('t-pg2', 'missing', '2026-01-01T00:00:00Z')).toBe(false);
    await emptyPg2.upsertToken({
      tenantId: 't-pg2',
      id: 'tk-min',
      name: 'Min',
      tokenHash: 'h',
      role: APP_ROLES.VIEWER,
      baseRole: APP_ROLES.VIEWER,
      authType: 'api-key',
      createdAt: '2026-01-01T00:00:00Z',
    });
    const gotMin = await emptyPg2.getTokenById('t-pg2', 'min-tk');
    expect(gotMin?.userId).toBeUndefined();
    expect(gotMin?.expiresAt).toBeUndefined();

    // Ticket without resourceId + zero rowCount update returns null
    await emptyPg2.createStreamTicket({
      tenantId: 't-pg2',
      id: 'st-min',
      ticketHash: 'h-st',
      channel: 'sse',
      userId: 'u1',
      role: APP_ROLES.VIEWER,
      baseRole: APP_ROLES.VIEWER,
      createdAt: '2026-01-01T00:00:00Z',
      expiresAt: '2099-01-01T00:00:00Z',
    });
    expect(await emptyPg2.consumeStreamTicket('t-pg2', 'h-st', 'sse', undefined, '2026-01-02T00:00:00Z')).toBeNull();
    expect((await emptyPg2.getQuarantinedSettings('t-pg2'))?.recoveredAt).toBe('2026-01-02T00:00:00Z');
    expect((await emptyPg2.getCollabSnapshot('t-pg2', '/k', 'D.lean'))?.ydocStateBase64).toBeUndefined();

    // TokenVault options without persistence + validateTokenAsync hint branches + standalone rotate baseRole fallback
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-tv2-'));
    tempDirs.push(dir2);
    const vFile = path.join(dir2, 'tokens2.json');
    const badBaseList = [
      {
        id: 'legacy-bad-base',
        name: 'Legacy',
        tokenHash: 'abcd'.repeat(16),
        tenantId: 'default',
        createdAt: '2026-01-01T00:00:00Z',
        role: APP_ROLES.VIEWER,
        baseRole: 'corrupt_base',
        authType: 'api-key',
      },
    ];
    fs.writeFileSync(vFile, JSON.stringify(badBaseList), 'utf-8');
    const optStandalone = new TokenVault({ storagePath: vFile });
    const rotatedBadBase = optStandalone.rotateToken('legacy-bad-base');
    expect(rotatedBadBase.expiresAt).toBeUndefined();
    expect(optStandalone.listTokens()).toHaveLength(2);
    expect(await optStandalone.consumeStreamTicketAsync('malformed-no-prefix', 'sse')).toBeNull();
    expect(await optStandalone.consumeStreamTicketAsync('pgtk.valid.notfound', 'sse', 'R1', 't-explicit')).toBeNull();

    const mem2 = new InMemoryPersistenceStore();
    await mem2.migrate();
    const asyncTv2 = new TokenVault({ persistence: mem2, defaultTenantId: 't-async2' });
    expect((await asyncTv2.validateTokenAsync('legacy-unprefixed-token')).valid).toBe(false);
    expect((await asyncTv2.validateTokenAsync('legacy-unprefixed-token', 't-explicit')).valid).toBe(false);
    expect(await asyncTv2.revokeTokensForUserAsync('none-u', 't-async2')).toBe(0);
    expect(await asyncTv2.listTokensAsync()).toEqual([]);
  });
});



