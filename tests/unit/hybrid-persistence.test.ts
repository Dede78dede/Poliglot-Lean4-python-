/**
 * Hybrid Multi-Tenant Persistence Unit & Integration Tests
 *
 * Verifies:
 * 1. Self-Hosted Node 22 `SqlitePersistenceStore` (WAL mode, parameterized SQL, multi-tenant isolation)
 * 2. Cloud Multi-Tenant `PostgresPersistenceStore` ($1..$n parameterization, RLS transaction binding, rollback)
 * 3. `001_multi_tenant_rls.sql` policy completeness
 * 4. `InMemoryPersistenceStore` & `persistence-factory` config/path-escape guards
 * 5. End-to-End Express (`createApp`) multi-tenant isolation across Auth, Chat, and Encrypted Settings
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { APP_ROLES } from '../../shared/auth/roles';
import { createApp } from '../../server/src/app';
import {
  InMemoryPersistenceStore,
  resolveDefaultTenantId,
  resolveTenantId,
} from '../../server/src/persistence/persistence-types';
import { SqlitePersistenceStore } from '../../server/src/persistence/sqlite-persistence';
import {
  PostgresPersistenceStore,
  createPostgresPoolFromUrl,
  loadRlsMigrationSql,
  type PgClientLike,
  type PgPoolLike,
  type PgQueryResult,
} from '../../server/src/persistence/postgres-persistence';
import {
  createPersistenceStore,
  createPersistenceStoreSync,
  resolveConfinedSqlitePath,
  resolvePersistenceConfig,
} from '../../server/src/persistence/persistence-factory';
import { UserStore } from '../../server/src/services/auth/user-store';
import { ChatSessionDiskStore } from '../../server/src/services/chat/chat-session-store';

interface CapturedPgQuery {
  readonly sql: string;
  readonly params: readonly unknown[];
}

function createMockPgPool(options: {
  withConnect?: boolean;
  failOnSql?: RegExp;
} = {}): { pool: PgPoolLike; queries: CapturedPgQuery[]; committed: boolean; rolledBack: boolean } {
  const queries: CapturedPgQuery[] = [];
  let committed = false;
  let rolledBack = false;

  const usersRows: Array<Record<string, unknown>> = [];
  const chatRows: Array<Record<string, unknown>> = [];
  const settingsRows: Array<Record<string, unknown>> = [];

  const execQuery = async <R = Record<string, unknown>>(
    sql: string,
    params: readonly unknown[] = [],
  ): Promise<PgQueryResult<R>> => {
    queries.push({ sql, params });
    if (options.failOnSql && options.failOnSql.test(sql)) {
      throw new Error('SIMULATED_PG_FAILURE');
    }
    if (sql === 'BEGIN') return { rows: [], rowCount: 0 };
    if (sql === 'COMMIT') {
      committed = true;
      return { rows: [], rowCount: 0 };
    }
    if (sql === 'ROLLBACK') {
      rolledBack = true;
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes('COUNT(*) AS cnt FROM tenants')) {
      return { rows: [{ cnt: 2 } as unknown as R], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO users')) {
      usersRows.push({
        tenant_id: params[0],
        id: params[1],
        username: params[2],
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
    if (sql.includes('FROM users') && sql.includes('username_lower = $2')) {
      const hit = usersRows.find((u) => u.tenant_id === params[0] && String(u.username).toLowerCase() === params[1]);
      return { rows: hit ? [hit as unknown as R] : [], rowCount: hit ? 1 : 0 };
    }
    if (sql.includes('FROM users') && sql.includes('id = $2')) {
      const hit = usersRows.find((u) => u.tenant_id === params[0] && u.id === params[1]);
      return { rows: hit ? [hit as unknown as R] : [], rowCount: hit ? 1 : 0 };
    }
    if (sql.includes('FROM users')) {
      const hits = usersRows.filter((u) => u.tenant_id === params[0]);
      return { rows: hits as unknown as R[], rowCount: hits.length };
    }
    if (sql.includes('DELETE FROM users')) {
      const idx = usersRows.findIndex((u) => u.tenant_id === params[0] && u.id === params[1]);
      if (idx >= 0) {
        usersRows.splice(idx, 1);
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes('INSERT INTO chat_sessions')) {
      chatRows.push({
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
    if (sql.includes('FROM chat_sessions') && sql.includes('id = $2')) {
      const hit = chatRows.find((c) => c.tenant_id === params[0] && c.id === params[1]);
      return { rows: hit ? [hit as unknown as R] : [], rowCount: hit ? 1 : 0 };
    }
    if (sql.includes('FROM chat_sessions')) {
      const hits = chatRows.filter((c) => c.tenant_id === params[0]);
      return { rows: hits as unknown as R[], rowCount: hits.length };
    }
    if (sql.includes('DELETE FROM chat_sessions')) {
      const idx = chatRows.findIndex((c) => c.tenant_id === params[0] && c.id === params[1]);
      if (idx >= 0) {
        chatRows.splice(idx, 1);
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes('INSERT INTO user_settings')) {
      settingsRows.push({
        tenant_id: params[0],
        payload_json: params[1],
        updated_at: params[2],
      });
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes('FROM user_settings')) {
      const hit = settingsRows.find((s) => s.tenant_id === params[0]);
      return { rows: hit ? [hit as unknown as R] : [], rowCount: hit ? 1 : 0 };
    }
    return { rows: [], rowCount: 0 };
  };

  const pool: PgPoolLike = {
    query: execQuery,
    ...(options.withConnect !== false
      ? {
          connect: async (): Promise<PgClientLike> => ({
            query: execQuery,
            release: () => undefined,
          }),
        }
      : {}),
    end: async () => undefined,
  };

  return {
    pool,
    queries,
    get committed() {
      return committed;
    },
    get rolledBack() {
      return rolledBack;
    },
  };
}

describe('Hybrid Multi-Tenant Persistence (SQLite WAL + Postgres RLS)', () => {
  const tempDirs: string[] = [];

  function makeTempDb(name = 'polyglot.db'): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-db-'));
    tempDirs.push(dir);
    return path.join(dir, name);
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0, tempDirs.length)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('validates tenant slugs safely and enforces persistence factory confinement', async () => {
    expect(resolveTenantId(undefined, {})).toBe('default');
    expect(resolveDefaultTenantId({ POLYGLOT_DEFAULT_TENANT_ID: 'acme-cloud' })).toBe('acme-cloud');
    expect(() => resolveDefaultTenantId({ POLYGLOT_DEFAULT_TENANT_ID: 'bad/tenant' })).toThrow('INVALID_TENANT_ID');
    expect(() => resolveTenantId('invalid tenant!')).toThrow('INVALID_TENANT_ID');
    expect(resolveTenantId(['org_1', 'ignored'])).toBe('org_1');

    expect(resolveConfinedSqlitePath(':memory:')).toBe(':memory:');
    expect(() => resolveConfinedSqlitePath('/etc/passwd', '/app/applet')).toThrow('SQLITE_STORAGE_PATH_ESCAPE');

    expect(() => resolvePersistenceConfig({ POLYGLOT_DB_DIALECT: 'oracle' })).toThrow(
      'INVALID_PERSISTENCE_DIALECT:oracle',
    );
    expect(resolvePersistenceConfig({ DATABASE_URL: 'postgres://localhost/db' }).dialect).toBe('postgres');
    expect(resolvePersistenceConfig({ POLYGLOT_SQLITE_PATH: 'data/test.db' }).dialect).toBe('sqlite');
    expect(resolvePersistenceConfig({}).dialect).toBe('memory');

    expect(() => createPersistenceStoreSync({ dialect: 'postgres' }, {})).toThrow('POSTGRES_ASYNC_INIT_REQUIRED');
    const memStore = await createPersistenceStore({ dialect: 'memory' }, {});
    expect(memStore.dialect).toBe('memory');
    await memStore.close();

    await expect(createPostgresPoolFromUrl('  ')).rejects.toThrow('DATABASE_URL_REQUIRED');
  });

  it('supports full tenant-scoped operations in InMemoryPersistenceStore', async () => {
    const store = new InMemoryPersistenceStore();
    await store.ensureTenant('t-1', 'Tenant One');
    await store.upsertUser({
      tenantId: 't-1',
      id: 'u1',
      username: 'ada',
      displayName: 'Ada',
      role: APP_ROLES.ADMIN,
      passwordSalt: 'salt',
      passwordHash: 'hash',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    });

    await expect(
      store.upsertUser({
        tenantId: 't-1',
        id: 'u2',
        username: 'ADA',
        displayName: 'Duplicate',
        role: APP_ROLES.VIEWER,
        passwordSalt: 's',
        passwordHash: 'h',
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      }),
    ).rejects.toThrow('USERNAME_ALREADY_EXISTS');

    expect((await store.getUserById('t-1', 'u1'))?.username).toBe('ada');
    expect((await store.getUserByUsername('t-1', 'ADA'))?.id).toBe('u1');
    expect(await store.getUserByUsername('t-2', 'ada')).toBeNull();

    await store.upsertChatSession({
      tenantId: 't-1',
      id: 's1',
      title: 'Session 1',
      providerId: 'no-ai',
      modelId: 'local',
      messagesJson: '[]',
      createdAt: 10,
      updatedAt: 20,
    });
    expect(await store.listChatSessions('t-1')).toHaveLength(1);
    expect(await store.listChatSessions('t-2')).toHaveLength(0);
    expect((await store.getChatSession('t-1', 's1'))?.title).toBe('Session 1');
    expect(await store.deleteChatSession('t-1', 's1')).toBe(true);
    expect(await store.deleteChatSession('t-2', 'missing')).toBe(false);

    await store.saveSettings({ tenantId: 't-1', payloadJson: '{}', updatedAt: '2026-01-01T00:00:00Z' });
    expect((await store.getSettings('t-1'))?.payloadJson).toBe('{}');
    expect(await store.getSettings('t-2')).toBeNull();
    expect(await store.deleteUser('t-1', 'u1')).toBe(true);
    expect(await store.deleteUser('t-1', 'u1')).toBe(false);

    const health = await store.healthcheck();
    expect(health.ok).toBe(true);
    expect(health.dialect).toBe('memory');
    await store.close();
  });

  it('persists WAL SQLite data cleanly across reopen and isolates tenants strictly', async () => {
    const dbPath = makeTempDb('wal-multi-tenant.db');
    const sqlite = new SqlitePersistenceStore(dbPath);
    expect(sqlite.getJournalMode()).toBe('wal');

    await sqlite.ensureTenant('tenant-alpha', 'Alpha Org');
    await sqlite.ensureTenant('tenant-beta', 'Beta Org');

    const userAlpha = {
      tenantId: 'tenant-alpha',
      id: 'u-alpha-1',
      username: 'shared_admin',
      displayName: 'Alpha Admin',
      role: APP_ROLES.ADMIN,
      passwordSalt: 'salt1',
      passwordHash: 'hash1',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    };
    const userBeta = {
      ...userAlpha,
      tenantId: 'tenant-beta',
      id: 'u-beta-1',
      displayName: 'Beta Admin',
      lastLoginAt: '2026-01-02T00:00:00Z',
    };

    await sqlite.upsertUser(userAlpha);
    await sqlite.upsertUser(userBeta);
    await expect(
      sqlite.upsertUser({
        ...userAlpha,
        id: 'u-alpha-dup',
        username: 'SHARED_ADMIN',
      }),
    ).rejects.toThrow('USERNAME_ALREADY_EXISTS');

    await sqlite.upsertChatSession({
      tenantId: 'tenant-alpha',
      id: 'chat-1',
      title: 'Alpha Theorem',
      providerId: 'gemini',
      modelId: 'gemini-2.5-flash',
      messagesJson: JSON.stringify([{ id: 'm1', role: 'user', content: 'hi', timestamp: 1 }]),
      createdAt: 100,
      updatedAt: 200,
    });
    await sqlite.saveSettings({
      tenantId: 'tenant-alpha',
      payloadJson: '{"encrypted":true}',
      updatedAt: '2026-01-01T00:00:00Z',
    });

    const health = await sqlite.healthcheck();
    expect(health.ok).toBe(true);
    expect(health.tenantCount).toBeGreaterThanOrEqual(3);
    await sqlite.close();

    // Reopen fresh handle and assert full persistence + tenant isolation
    const reopened = createPersistenceStoreSync({ dialect: 'sqlite', sqlitePath: dbPath });
    expect((await reopened.getUserByUsername('tenant-alpha', 'shared_admin'))?.displayName).toBe('Alpha Admin');
    expect((await reopened.getUserById('tenant-beta', 'u-beta-1'))?.lastLoginAt).toBe('2026-01-02T00:00:00Z');
    expect(await reopened.getUserById('tenant-alpha', 'u-beta-1')).toBeNull();
    expect(await reopened.listChatSessions('tenant-alpha')).toHaveLength(1);
    expect(await reopened.listChatSessions('tenant-beta')).toHaveLength(0);
    expect((await reopened.getChatSession('tenant-alpha', 'chat-1'))?.title).toBe('Alpha Theorem');
    expect((await reopened.getSettings('tenant-alpha'))?.payloadJson).toBe('{"encrypted":true}');
    expect(await reopened.getSettings('tenant-beta')).toBeNull();
    expect(await reopened.deleteChatSession('tenant-alpha', 'chat-1')).toBe(true);
    expect(await reopened.deleteUser('tenant-beta', 'u-beta-1')).toBe(true);
    await reopened.close();
  });

  it('enforces PostgreSQL RLS migration policies and transaction-scoped app.tenant_id', async () => {
    const rlsSql = loadRlsMigrationSql();
    expect(rlsSql).toContain('ENABLE ROW LEVEL SECURITY');
    expect(rlsSql).toContain('FORCE ROW LEVEL SECURITY');
    expect(rlsSql).toContain("current_setting('app.tenant_id', true)");

    const mock = createMockPgPool({ withConnect: true });
    const pgStore = (await createPersistenceStore({
      dialect: 'postgres',
      pgPool: mock.pool,
      databaseUrl: 'postgres://localhost/polyglot',
    })) as PostgresPersistenceStore;

    await pgStore.upsertUser({
      tenantId: 'cloud-t1',
      id: 'pg-u1',
      username: 'cloud_user',
      displayName: 'Cloud User',
      role: APP_ROLES.VERIFIER,
      passwordSalt: 's',
      passwordHash: 'h',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    });

    expect(mock.committed).toBe(true);
    const setConfigCalls = mock.queries.filter(
      (q) => q.sql === "SELECT set_config('app.tenant_id', $1, true)",
    );
    expect(setConfigCalls.length).toBeGreaterThanOrEqual(1);
    expect(setConfigCalls[0]?.params).toEqual(['cloud-t1']);

    expect((await pgStore.getUserByUsername('cloud-t1', 'CLOUD_USER'))?.id).toBe('pg-u1');
    expect((await pgStore.getUserById('cloud-t1', 'pg-u1'))?.username).toBe('cloud_user');
    expect(await pgStore.listUsers('cloud-t1')).toHaveLength(1);

    await pgStore.upsertChatSession({
      tenantId: 'cloud-t1',
      id: 'pg-s1',
      title: 'Cloud Session',
      providerId: 'gemini',
      modelId: 'gemini-2.5-flash',
      messagesJson: '[]',
      createdAt: 1,
      updatedAt: 2,
    });
    expect(await pgStore.listChatSessions('cloud-t1')).toHaveLength(1);
    expect((await pgStore.getChatSession('cloud-t1', 'pg-s1'))?.id).toBe('pg-s1');
    expect(await pgStore.deleteChatSession('cloud-t1', 'pg-s1')).toBe(true);

    await pgStore.saveSettings({ tenantId: 'cloud-t1', payloadJson: '{"ok":true}', updatedAt: '2026-01-01' });
    expect((await pgStore.getSettings('cloud-t1'))?.payloadJson).toBe('{"ok":true}');
    expect(await pgStore.deleteUser('cloud-t1', 'pg-u1')).toBe(true);
    expect((await pgStore.healthcheck()).tenantCount).toBe(2);
    await pgStore.close();

    // Rollback on failure & query-only fallback pool without .connect()
    const failing = createMockPgPool({ withConnect: true, failOnSql: /FROM users/ });
    const failStore = new PostgresPersistenceStore(failing.pool);
    await expect(failStore.listUsers('cloud-t1')).rejects.toThrow('SIMULATED_PG_FAILURE');
    expect(failing.rolledBack).toBe(true);

    const queryOnly = createMockPgPool({ withConnect: false });
    const qStore = new PostgresPersistenceStore(queryOnly.pool);
    expect(await qStore.listUsers('cloud-t1')).toEqual([]);
  });

  it('isolates Express auth, chat sessions, and encrypted settings across tenants via SQLite persistence', async () => {
    const sqlite = new SqlitePersistenceStore(':memory:');
    const settingsDir = path.dirname(makeTempDb('settings-dummy.json'));
    const app = createApp({
      persistence: sqlite,
      settingsStoragePath: path.join(settingsDir, 'settings.json'),
    });

    // Reject invalid X-Tenant-Id
    const prevBadTenantCiSecret = process.env['POLYGLOT_CI_TEST_SECRET'];
    const prevBadTenantAllow = process.env['ALLOW_CI_BYPASS'];
    process.env['ALLOW_CI_BYPASS'] = 'true';
    process.env['POLYGLOT_CI_TEST_SECRET'] = 'ephemeral-hybrid-ci-secret';
    const badTenantRes = await request(app)
      .get('/api/v1/settings')
      .set('X-Tenant-Id', 'bad/tenant')
      .set('X-Polyglot-Test-Secret', 'ephemeral-hybrid-ci-secret');
    expect(badTenantRes.status).toBe(400);
    if (prevBadTenantCiSecret !== undefined) process.env['POLYGLOT_CI_TEST_SECRET'] = prevBadTenantCiSecret;
    else delete process.env['POLYGLOT_CI_TEST_SECRET'];
    if (prevBadTenantAllow !== undefined) process.env['ALLOW_CI_BYPASS'] = prevBadTenantAllow;
    else delete process.env['ALLOW_CI_BYPASS'];

    // Bootstrap same admin username separately in two tenants
    const bootA = await request(app)
      .post('/api/v1/auth/bootstrap')
      .set('X-Tenant-Id', 'org-alpha')
      .send({ username: 'admin', displayName: 'Org A Admin', password: 'Password123!' });
    expect(bootA.status).toBe(201);

    const bootB = await request(app)
      .post('/api/v1/auth/bootstrap')
      .set('X-Tenant-Id', 'org-beta')
      .send({ username: 'admin', displayName: 'Org B Admin', password: 'Password456!' });
    expect(bootB.status).toBe(201);

    const tokenA = bootA.body.token as string;
    const tokenB = bootB.body.token as string;

    const statusA = await request(app).get('/api/v1/auth/status').set('X-Tenant-Id', 'org-alpha');
    expect(statusA.body.requiresBootstrap).toBe(false);
    expect(statusA.body.userCount).toBe(1);

    const meA = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Tenant-Id', 'org-alpha');
    expect(meA.status).toBe(200);
    expect(meA.body.tenantId).toBe('org-alpha');
    expect(meA.body.user.displayName).toBe('Org A Admin');

    // Create a chat session in org-alpha; verify org-beta does not see it
    const chatRes = await request(app)
      .post('/api/v1/chat/completions')
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Tenant-Id', 'org-alpha')
      .send({
        sessionId: 'sess-alpha-1',
        providerId: 'no-ai',
        messages: [{ role: 'user', content: 'Prove 1 + 1 = 2' }],
      });
    expect(chatRes.status).toBe(200);

    const listA = await request(app)
      .get('/api/v1/chat/sessions')
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Tenant-Id', 'org-alpha');
    expect(listA.body.sessions).toHaveLength(1);

    const listB = await request(app)
      .get('/api/v1/chat/sessions')
      .set('Authorization', `Bearer ${tokenB}`)
      .set('X-Tenant-Id', 'org-beta');
    expect(listB.body.sessions).toHaveLength(0);

    // Save distinct encrypted settings per tenant
    const currentA = await request(app)
      .get('/api/v1/settings')
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Tenant-Id', 'org-alpha');
    expect(currentA.status).toBe(200);

    const updatedA = await request(app)
      .put('/api/v1/settings')
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Tenant-Id', 'org-alpha')
      .send({
        ...currentA.body.settings,
        editor: {
          ...currentA.body.settings.editor,
          fontSize: 19,
        },
      });
    expect(updatedA.status).toBe(200);
    expect(updatedA.body.settings.editor.fontSize).toBe(19);

    const checkB = await request(app)
      .get('/api/v1/settings')
      .set('Authorization', `Bearer ${tokenB}`)
      .set('X-Tenant-Id', 'org-beta');
    expect(checkB.status).toBe(200);
    expect(checkB.body.settings.editor.fontSize).not.toBe(19);

    // Direct UserStore + ChatSessionDiskStore async invariants with SQLite
    const directUsers = new UserStore({ persistence: sqlite, tenantId: 'org-alpha' });
    const ver = await directUsers.createUserAsync({
      username: 'verifier_1',
      password: 'Password123!',
      role: APP_ROLES.VERIFIER,
      tenantId: 'org-alpha',
    });
    expect((await directUsers.authenticateAsync('verifier_1', 'Password123!', 'org-alpha'))?.id).toBe(ver.id);
    expect(await directUsers.authenticateAsync('verifier_1', 'wrong-pass', 'org-alpha')).toBeNull();
    expect((await directUsers.updateUserRoleAsync(ver.id, APP_ROLES.COLLABORATOR, 'org-alpha')).role).toBe(APP_ROLES.COLLABORATOR);
    expect(await directUsers.deleteUserAsync(ver.id, 'org-alpha')).toBe(true);

    const directChats = new ChatSessionDiskStore({ persistence: sqlite, tenantId: 'org-alpha' });
    expect(await directChats.listAsync('org-alpha')).toHaveLength(1);
    expect((await directChats.getAsync('sess-alpha-1', 'org-alpha'))?.id).toBe('sess-alpha-1');
    expect(await directChats.deleteAsync('sess-alpha-1', 'org-alpha')).toBe(true);

    await sqlite.close();
  });

  it('covers remaining branches in Sqlite, Postgres, InMemory, PersistenceFactory, and ChatSessionDiskStore', async () => {
    // PersistenceFactory postgres async without pool & sqlite confinement
    const asyncSqlite = await createPersistenceStore({ dialect: 'sqlite', sqlitePath: ':memory:' });
    expect(asyncSqlite.dialect).toBe('sqlite');
    await asyncSqlite.close();

    // Sqlite unavailable runtime branch + idempotent double close + nested subdir creation + null misses
    const nestedDirDb = path.join(path.dirname(makeTempDb('x.db')), 'nested-sub', 'store.db');
    const sqliteNested = new SqlitePersistenceStore(nestedDirDb);
    expect(await sqliteNested.getUserById('default', 'missing')).toBeNull();
    expect(await sqliteNested.getUserByUsername('default', 'missing')).toBeNull();
    expect(await sqliteNested.getChatSession('default', 'missing')).toBeNull();
    expect(await sqliteNested.deleteUser('default', 'missing')).toBe(false);
    expect(await sqliteNested.deleteChatSession('default', 'missing')).toBe(false);
    await sqliteNested.close();
    await sqliteNested.close();

    const proc = process as unknown as { getBuiltinModule?: (id: string) => unknown };
    const origGetBuiltin = proc.getBuiltinModule;
    try {
      proc.getBuiltinModule = () => undefined;
      expect(() => new SqlitePersistenceStore(':memory:')).toThrow(/node:sqlite module is unavailable/i);
    } finally {
      proc.getBuiltinModule = origGetBuiltin;
    }

    // InMemoryPersistenceStore miss branches & empty name tenant fallback
    const mem = new InMemoryPersistenceStore();
    await mem.ensureTenant('blank-name', '   ');
    expect(await mem.getUserById('no-tenant', 'u0')).toBeNull();
    expect(await mem.getUserByUsername('no-tenant', 'nobody')).toBeNull();
    expect(await mem.getChatSession('no-tenant', 's0')).toBeNull();
    await mem.upsertUser({
      tenantId: 't-same',
      id: 'u-1',
      username: 'first',
      displayName: 'First',
      role: APP_ROLES.VIEWER,
      passwordSalt: 's',
      passwordHash: 'h',
      createdAt: '2026-01-01',
      updatedAt: '2026-01-01',
    });
    // Reuse existing bucket for same tenant
    await mem.upsertUser({
      tenantId: 't-same',
      id: 'u-2',
      username: 'second',
      displayName: 'Second',
      role: APP_ROLES.VIEWER,
      passwordSalt: 's',
      passwordHash: 'h',
      createdAt: '2026-01-01',
      updatedAt: '2026-01-01',
    });
    expect(await mem.getUserByUsername('t-same', 'other')).toBeNull();

    // PostgresPersistenceStore miss branches, no end(), empty count
    const emptyPg = new PostgresPersistenceStore({
      query: async <R = Record<string, unknown>>() => ({ rows: [] as R[], rowCount: 0 }),
    });
    expect(await emptyPg.getUserById('t1', 'u1')).toBeNull();
    expect(await emptyPg.getUserByUsername('t1', 'u1')).toBeNull();
    expect(await emptyPg.getChatSession('t1', 'c1')).toBeNull();
    expect(await emptyPg.getSettings('t1')).toBeNull();
    expect(await emptyPg.deleteUser('t1', 'u1')).toBe(false);
    expect(await emptyPg.deleteChatSession('t1', 'c1')).toBe(false);
    expect((await emptyPg.healthcheck()).tenantCount).toBe(0);
    await emptyPg.close();

    // ChatSessionDiskStore file-backed load (corrupt, non-array, valid) & flush & delete
    const chatDir = path.dirname(makeTempDb('dummy.json'));
    const badJsonPath = path.join(chatDir, 'bad-chat.json');
    fs.writeFileSync(badJsonPath, '{corrupt');
    const badChatStore = new ChatSessionDiskStore(badJsonPath);
    expect(badChatStore.list()).toEqual([]);

    const objJsonPath = path.join(chatDir, 'obj-chat.json');
    fs.writeFileSync(objJsonPath, '{"not":"array"}');
    const objChatStore = new ChatSessionDiskStore(objJsonPath);
    expect(objChatStore.list()).toEqual([]);

    const nestedChatPath = path.join(chatDir, 'nested', 'chats.json');
    const diskChats = new ChatSessionDiskStore(nestedChatPath);
    diskChats.upsert({
      id: 'c-disk-1',
      title: 'Disk Chat',
      providerId: 'no-ai',
      modelId: 'local',
      messages: [{ id: 'm1', role: 'user', content: 'hi', timestamp: 1 }],
      createdAt: 1,
      updatedAt: 2,
    });
    diskChats.upsert({
      id: 'c-disk-2',
      title: 'Disk Chat 2',
      providerId: 'no-ai',
      modelId: 'local',
      messages: [{ id: 'm2', role: 'user', content: 'yo', timestamp: 2 }],
      createdAt: 2,
      updatedAt: 5,
    });
    const reloadedChats = new ChatSessionDiskStore(nestedChatPath);
    expect(reloadedChats.list()).toHaveLength(2);
    expect(reloadedChats.get('c-disk-1')?.title).toBe('Disk Chat');
    expect(reloadedChats.delete('c-disk-1')).toBe(true);
    expect(reloadedChats.delete('missing')).toBe(false);

    // ChatSessionDiskStore with persistence getAsync() miss
    const memChatStore = new ChatSessionDiskStore({ persistence: mem, tenantId: 't-same' });
    expect(await memChatStore.getAsync('nonexistent', 't-same')).toBeUndefined();
  });

  it('covers server Settings encryption/export/import, GeminiProxy errors/tactics, and Auth/MCP middleware branches', async () => {
    const express = (await import('express')).default;
    const {
      createSettingsRouter,
      decryptSettingsPayload,
      encryptSettingsPayload,
      mergePreservingSecrets,
    } = await import('../../server/src/routes/settings');
    const { DEFAULT_SETTINGS, SETTINGS_MASKED_SECRET_PLACEHOLDER } = await import('../../shared/settings/settings-types');
    const {
      normalizeGeminiError,
      suggestGeminiTactics,
      repairGeminiProof,
      streamGeminiChat,
    } = await import('../../server/src/services/ai/gemini-proxy');
    const {
      extractRequestTenantId,
      mcpOriginMiddleware,
      mcpAuthMiddleware,
      authMiddleware,
    } = await import('../../server/src/middleware/auth');

    const tmpDir = path.dirname(makeTempDb('settings-cov.json'));
    const diskSettingsPath = path.join(tmpDir, 'sub-settings', 'settings.json');
    const prevKeyEnv = process.env['POLYGLOT_SETTINGS_ENCRYPTION_KEY'];
    const prevNodeEnv = process.env['NODE_ENV'];

    try {
      delete process.env['POLYGLOT_SETTINGS_ENCRYPTION_KEY'];
      expect(decryptSettingsPayload(null, diskSettingsPath)).toBeNull();
      const baseCopy = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
      const enc = encryptSettingsPayload(baseCopy, diskSettingsPath);
      expect(decryptSettingsPayload(JSON.parse(enc), diskSettingsPath)?.editor.fontSize).toBe(baseCopy.editor.fontSize);

      // Production without POLYGLOT_SETTINGS_ENCRYPTION_KEY throws
      process.env['NODE_ENV'] = 'production';
      expect(() => encryptSettingsPayload(baseCopy, diskSettingsPath)).toThrow(/CRITICAL SECURITY VIOLATION/);
      process.env['NODE_ENV'] = 'test';

      // mergePreservingSecrets when incoming has masked placeholder without prior key
      const mergedNoExisting = mergePreservingSecrets(
        {
          ...baseCopy,
          providers: {
            ...baseCopy.providers,
            custom: { id: 'custom', enabled: true, apiKey: SETTINGS_MASKED_SECRET_PLACEHOLDER, defaultModel: 'm', priorityOrder: 1 },
          },
          mcp: { ...baseCopy.mcp, bearerToken: SETTINGS_MASKED_SECRET_PLACEHOLDER },
        },
        baseCopy,
      );
      expect(mergedNoExisting.providers.custom?.apiKey).toBeUndefined();
      expect(mergedNoExisting.mcp.bearerToken).toBe('');

      // Disk-mode settings router (GET, PUT, POST /export, POST /import)
      const settingsApp = express();
      settingsApp.use(express.json());
      settingsApp.use((req, _res, next) => {
        Object.assign(req, { userRole: APP_ROLES.ADMIN, userBaseRole: APP_ROLES.ADMIN, userId: 'ci-test-bypass', userTokenId: 'ci-test-bypass' });
        next();
      });
      settingsApp.use('/api/v1/settings', createSettingsRouter(diskSettingsPath));

      expect((await request(settingsApp).get('/api/v1/settings')).status).toBe(200);
      expect(
        (await request(settingsApp).put('/api/v1/settings').send({ ...baseCopy, flags: { ...baseCopy.flags, NON_EXISTENT_FLAG: true } })).status,
      ).toBe(200);
      const exported = await request(settingsApp).post('/api/v1/settings/export');
      expect(exported.status).toBe(200);
      const imported = await request(settingsApp).post('/api/v1/settings/import').send(baseCopy);
      expect(imported.status).toBe(200);

      // Auth & MCP middleware edge cases
      expect(extractRequestTenantId({ headers: { 'x-tenant-id': 'bad tenant!' } } as unknown as express.Request)).toBe('default');

      const mcpApp = express();
      mcpApp.use(mcpOriginMiddleware);
      mcpApp.use(mcpAuthMiddleware);
      mcpApp.get('/ping', (_req, res) => res.json({ ok: true }));
      const badOriginRes = await request(mcpApp).get('/ping').set('Origin', ['https://evil.example.com'] as unknown as string);
      expect(badOriginRes.status).toBe(403);

      // Query token warning outside test env
      const queryApp = express();
      queryApp.use(authMiddleware);
      queryApp.get('/q', (_req, res) => res.json({ ok: true }));
      process.env['NODE_ENV'] = 'development';
      const badQueryAuth = await request(queryApp).get('/q?token=invalid-token');
      expect(badQueryAuth.status).toBe(401);
      process.env['NODE_ENV'] = 'test';

      // Auth routes: logout + switch-role + create token edge cases
      const sqliteAuth = new SqlitePersistenceStore(':memory:');
      const authApp = createApp({ persistence: sqliteAuth });
      const bootRes = await request(authApp)
        .post('/api/v1/auth/bootstrap')
        .send({ username: 'rootadmin', password: 'Password123!' });
      expect(bootRes.status).toBe(201);
      const tok = bootRes.body.token as string;
      const tokRes = await request(authApp)
        .post('/api/v1/auth/tokens')
        .set('Authorization', `Bearer ${tok}`)
        .send({ name: 'ci-key', role: 'verifier', expiresInHours: 24 });
      expect(tokRes.status).toBe(201);
      const deniedBypassLogout = await request(authApp)
        .post('/api/v1/auth/logout')
        .set('X-Polyglot-Test-Secret', 'polyglot-ci-test-2026');
      expect(deniedBypassLogout.status).toBe(401);

      const prevCiBypass = process.env['ALLOW_CI_BYPASS'];
      const prevCiSecret = process.env['POLYGLOT_CI_TEST_SECRET'];
      process.env['ALLOW_CI_BYPASS'] = 'true';
      process.env['POLYGLOT_CI_TEST_SECRET'] = 'ephemeral-logout-ci-secret';
      const ciLogout = await request(authApp)
        .post('/api/v1/auth/logout')
        .set('X-Polyglot-Test-Secret', 'ephemeral-logout-ci-secret');
      expect(ciLogout.status).toBe(200);
      if (prevCiBypass !== undefined) process.env['ALLOW_CI_BYPASS'] = prevCiBypass;
      else delete process.env['ALLOW_CI_BYPASS'];
      if (prevCiSecret !== undefined) process.env['POLYGLOT_CI_TEST_SECRET'] = prevCiSecret;
      else delete process.env['POLYGLOT_CI_TEST_SECRET'];
      await sqliteAuth.close();

      // Gemini proxy normalizations, stream, suggestGeminiTactics, repairGeminiProof
      expect(normalizeGeminiError(new Error('PERMISSION_DENIED 403')).httpStatus).toBe(403);
      expect(normalizeGeminiError(new Error('API_KEY_INVALID 400')).httpStatus).toBe(400);
      expect(normalizeGeminiError(new Error('RESOURCE_EXHAUSTED 429')).httpStatus).toBe(429);
      expect(normalizeGeminiError(new Error('NOT_FOUND 404')).httpStatus).toBe(404);
      expect(normalizeGeminiError('GEMINI_API_KEY_MISSING').httpStatus).toBe(503);
      expect(normalizeGeminiError('unexpected error').httpStatus).toBe(502);

      // Trigger all toStorageError switch paths via suggestGeminiTactics
      const mockErrorClient = (msg: string) => () => ({
        models: {
          generateContent: async () => {
            throw new Error(msg);
          },
          generateContentStream: async function* () {
            yield { text: 'ok' };
          },
        },
      });
      for (const errCode of ['PERMISSION_DENIED 403', 'API_KEY_INVALID 400', 'NOT_FOUND 404']) {
        const resErr = await suggestGeminiTactics(
          { goal: '1 + 1 = 2' },
          undefined,
          { GEMINI_API_KEY: 'test-key-123' },
          mockErrorClient(errCode),
        );
        expect(resErr.success).toBe(false);
      }

      // Invalid goal validation branch
      const invalidGoalRes = await suggestGeminiTactics(
        { goal: '' },
        undefined,
        { GEMINI_API_KEY: 'test-key-123' },
      );
      expect(invalidGoalRes.success).toBe(false);

      // Suggest high/low confidence & empty response
      const suggestOk = await suggestGeminiTactics(
        { goal: 'True' },
        undefined,
        { GEMINI_API_KEY: 'test-key-123' },
        () => ({
          models: {
            generateContent: async () => ({
              text: JSON.stringify([
                { tactic: 'trivial', confidence: 'high', explanation: '' },
                { tactic: 'exact trivial', confidence: 'low', explanation: 'Low confidence match' },
              ]),
            }),
            generateContentStream: async function* () {},
          },
        }),
      );
      expect(suggestOk.success).toBe(true);
      if (suggestOk.success) {
        expect(suggestOk.data[0]?.confidence).toBe('high');
        expect(suggestOk.data[1]?.confidence).toBe('low');
      }

      const suggestEmpty = await suggestGeminiTactics(
        { goal: 'True' },
        undefined,
        { GEMINI_API_KEY: 'test-key-123' },
        () => ({
          models: {
            generateContent: async () => ({ text: undefined }),
            generateContentStream: async function* () {},
          },
        }),
      );
      expect(suggestEmpty.success).toBe(false);

      // Repair empty & error branches
      const repairEmpty = await repairGeminiProof(
        'theorem t : True := by sorry',
        undefined,
        { GEMINI_API_KEY: 'test-key-123' },
        () => ({
          models: {
            generateContent: async () => ({ text: '' }),
            generateContentStream: async function* () {},
          },
        }),
      );
      expect(repairEmpty.success).toBe(false);

      // Stream with empty messages & missing role
      const chunks: string[] = [];
      for await (const c of streamGeminiChat(
        { messages: [{ content: 'no-role' }] },
        { GEMINI_API_KEY: 'test-key-123' },
        () => ({
          models: {
            generateContent: async () => ({ text: '' }),
            generateContentStream: async function* () {
              yield { text: 'hello' };
              yield { text: undefined };
            },
          },
        }),
      )) {
        chunks.push(c);
      }
      expect(chunks).toEqual(['hello']);
    } finally {
      if (prevKeyEnv !== undefined) process.env['POLYGLOT_SETTINGS_ENCRYPTION_KEY'] = prevKeyEnv;
      else delete process.env['POLYGLOT_SETTINGS_ENCRYPTION_KEY'];
      if (prevNodeEnv !== undefined) process.env['NODE_ENV'] = prevNodeEnv;
      else delete process.env['NODE_ENV'];
    }
  });
});

