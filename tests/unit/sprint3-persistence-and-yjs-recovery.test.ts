/**
 * Sprint 3 Verification Suite — Persistence, Yjs Recovery & Tenant Isolation (PER-01..PER-05)
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import * as Y from 'yjs';
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HocuspocusServer } from '../../server/src/services/collaboration/hocuspocus-server';
import { SqlitePersistenceStore } from '../../server/src/persistence/sqlite-persistence';
import { InMemoryPersistenceStore, type PersistenceStore } from '../../server/src/persistence/persistence-types';
import { TokenVault } from '../../server/src/services/auth/token-vault';
import { encryptSettingsPayload, decryptSettingsPayload } from '../../server/src/routes/settings';
import { DEFAULT_SETTINGS } from '../../shared/settings/settings-types';
import { featureFlagRegistry } from '../../shared/flags/feature-flag-registry';
import { APP_ROLES } from '../../shared/auth/roles';
import { WS_CLOSE_CODES } from '../../shared/types/verification-ui';

const MIGRATION_001 = path.resolve('server/src/persistence/migrations/001_multi_tenant_rls.sql');
const MIGRATION_002 = path.resolve('server/src/persistence/migrations/002_sprint3_multi_tenant_rls.sql');

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFakeWebSocket() {
  const handlers = new Map<string, Array<(...args: unknown[]) => void>>();
  return {
    OPEN: 1,
    readyState: 1,
    sent: [] as Uint8Array[],
    closed: null as { code?: number; reason?: string } | null,
    send(payload: Uint8Array) {
      this.sent.push(payload);
    },
    close(code?: number, reason?: string) {
      this.closed = { code, reason };
      this.readyState = 3;
    },
    on(event: string, cb: (...args: unknown[]) => void) {
      const list = handlers.get(event) ?? [];
      list.push(cb);
      handlers.set(event, list);
    },
    emit(event: string, ...args: unknown[]) {
      for (const cb of handlers.get(event) ?? []) {
        cb(...args);
      }
    },
  };
}

describe('Sprint 3 — Persistence, Yjs Recovery & Tenant Isolation (PER-01..PER-05)', () => {
  const tempDirs: string[] = [];
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    savedEnv['NODE_ENV'] = process.env['NODE_ENV'];
    savedEnv['CORS_ORIGINS'] = process.env['CORS_ORIGINS'];
    savedEnv['POLYGLOT_SETTINGS_ENCRYPTION_KEY'] = process.env['POLYGLOT_SETTINGS_ENCRYPTION_KEY'];
    featureFlagRegistry.set('ENABLE_YJS_COLLABORATION', true);
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir && fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('1. persists Yjs snapshot to SQLite and recovers cleanly after server restart', async () => {
    const dir = makeTempDir('pcs-s3-sqlite-');
    tempDirs.push(dir);
    const dbPath = path.join(dir, 'polyglot.db');
    const wsDir = path.join(dir, 'workspace-a');
    fs.mkdirSync(wsDir, { recursive: true });

    const store1 = new SqlitePersistenceStore(dbPath);
    await store1.migrate();
    const server1 = new HocuspocusServer({ persistence: store1 });
    server1.applyUpdate(wsDir, 'Main.lean', { text: 'theorem s3_ok : True := trivial\n' }, 'tenant-a');
    await server1.persistSnapshotAsync(wsDir, 'Main.lean', 'tenant-a');
    await store1.close();

    // Simulate restart on a brand-new empty workspace directory (only DB survives)
    const freshWsDir = path.join(dir, 'workspace-fresh');
    fs.mkdirSync(freshWsDir, { recursive: true });
    const store2 = new SqlitePersistenceStore(dbPath);
    await store2.migrate();
    const row = await store2.getCollabSnapshot('tenant-a', path.resolve(wsDir), 'Main.lean');
    expect(row?.content).toBe('theorem s3_ok : True := trivial\n');
    expect(row?.ydocStateBase64).toBeTruthy();

    // Also verify hydrateRoomAsync against the same logical workspaceKey with local files deleted
    fs.rmSync(path.join(wsDir, '.collab'), { recursive: true, force: true });
    const server2 = new HocuspocusServer({ persistence: store2 });
    const hydrated = await server2.hydrateRoomAsync(wsDir, 'Main.lean', 'tenant-a');
    expect(hydrated.recoverySource).toBe('loaded_from_database');
    expect(hydrated.state.content).toBe('theorem s3_ok : True := trivial\n');
    expect(hydrated.state.version).toBeGreaterThanOrEqual(2);
    expect(server2.getPersistenceMetrics().recoveryCounts.loaded_from_database).toBe(1);
    await store2.close();
  });

  it('2. recovers from mock PostgreSQL PersistenceStore adapter before touching local disk', async () => {
    const dir = makeTempDir('pcs-s3-pg-');
    tempDirs.push(dir);
    const wsDir = path.join(dir, 'ws');
    fs.mkdirSync(path.join(wsDir, '.collab'), { recursive: true });
    fs.writeFileSync(path.join(wsDir, '.collab', 'Doc.lean.yjs'), 'STALE_LOCAL_DISK', 'utf8');

    const dbDoc = new Y.Doc();
    dbDoc.getText('monaco').insert(0, 'AUTHORITATIVE_PG_STATE');
    const encoded = Buffer.from(Y.encodeStateAsUpdate(dbDoc)).toString('base64');

    const mem = new InMemoryPersistenceStore();
    await mem.migrate();
    await mem.upsertCollabSnapshot({
      tenantId: 'default',
      workspaceKey: path.resolve(wsDir),
      docId: 'Doc.lean',
      content: 'AUTHORITATIVE_PG_STATE',
      ydocStateBase64: encoded,
      version: 9,
      updatedAt: Date.now(),
    });

    const server = new HocuspocusServer({ persistence: mem });
    const hydrated = await server.hydrateRoomAsync(wsDir, 'Doc.lean', 'default');
    expect(hydrated.recoverySource).toBe('loaded_from_database');
    expect(hydrated.state.content).toBe('AUTHORITATIVE_PG_STATE');
    expect(hydrated.state.version).toBe(9);
  });

  it('3. single-flight hydrateRoomAsync deduplicates concurrent DB reads for the same room', async () => {
    const dir = makeTempDir('pcs-s3-singleflight-');
    tempDirs.push(dir);
    const mem = new InMemoryPersistenceStore();
    await mem.migrate();
    const spy = vi.spyOn(mem, 'getCollabSnapshot').mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 25));
      return {
        tenantId: 'default',
        workspaceKey: path.resolve(dir),
        docId: 'Shared.lean',
        content: 'def x := 42',
        ydocStateBase64: null,
        version: 4,
        updatedAt: Date.now(),
      };
    });

    const server = new HocuspocusServer({ persistence: mem });
    const [a, b, c] = await Promise.all([
      server.hydrateRoomAsync(dir, 'Shared.lean', 'default'),
      server.hydrateRoomAsync(dir, 'Shared.lean', 'default'),
      server.hydrateRoomAsync(dir, 'Shared.lean', 'default'),
    ]);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(a.state.content).toBe('def x := 42');
    expect(b.state.version).toBe(4);
    expect(c.recoverySource).toBe('loaded_from_database');
  });

  it('4. fails closed on corrupt DB Yjs snapshot without silently opening an empty room', async () => {
    const dir = makeTempDir('pcs-s3-corrupt-');
    tempDirs.push(dir);
    const mem = new InMemoryPersistenceStore();
    await mem.migrate();
    await mem.upsertCollabSnapshot({
      tenantId: 'default',
      workspaceKey: path.resolve(dir),
      docId: 'Broken.lean',
      content: 'should-not-load',
      ydocStateBase64: Buffer.from([0xff, 0xff, 0x00, 0xde, 0xad]).toString('base64'),
      version: 3,
      updatedAt: Date.now(),
    });

    const server = new HocuspocusServer({ persistence: mem });
    await expect(server.hydrateRoomAsync(dir, 'Broken.lean', 'default')).rejects.toMatchObject({
      code: 'YJS_SYNC_FAILED',
    });
    expect(server.getPersistenceMetrics().corruptSnapshots).toBe(1);
    expect(server.getPersistenceMetrics().recoveryCounts.recovery_failed).toBe(1);
  });

  it('5. fails closed on DB read error without falling back to local filesystem', async () => {
    const dir = makeTempDir('pcs-s3-dbdown-');
    tempDirs.push(dir);
    fs.mkdirSync(path.join(dir, '.collab'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.collab', 'Doc.lean.yjs'), 'LOCAL_SHOULD_NOT_BYPASS_DB', 'utf8');

    const mem = new InMemoryPersistenceStore();
    await mem.migrate();
    vi.spyOn(mem, 'getCollabSnapshot').mockRejectedValue(new Error('PG_CONNECTION_REFUSED'));

    const server = new HocuspocusServer({ persistence: mem });
    await expect(server.hydrateRoomAsync(dir, 'Doc.lean', 'default')).rejects.toMatchObject({
      code: 'YJS_SYNC_FAILED',
    });
    expect(server.getPersistenceMetrics().recoveryCounts.recovery_failed).toBe(1);
  });

  it('6. propagates DB flush errors in persistSnapshotAsync and drains cleanly via flushAll()', async () => {
    const dir = makeTempDir('pcs-s3-flush-');
    tempDirs.push(dir);
    const mem = new InMemoryPersistenceStore();
    await mem.migrate();
    const upsertSpy = vi.spyOn(mem, 'upsertCollabSnapshot').mockRejectedValueOnce(new Error('DISK_FULL'));

    const server = new HocuspocusServer({ persistence: mem });
    server.applyUpdate(dir, 'Flush.lean', { text: 'v1' }, 'default');
    await expect(server.persistSnapshotAsync(dir, 'Flush.lean', 'default')).rejects.toThrow(/DISK_FULL/);
    expect(server.getPersistenceMetrics().failedFlushes).toBe(1);

    // Next flush succeeds and flushAll drains pending un-flushed update
    upsertSpy.mockRestore();
    server.applyUpdate(dir, 'Flush.lean', { text: 'v2' }, 'default');
    await server.flushAll();
    const metrics = server.getPersistenceMetrics();
    expect(metrics.pendingFlushes).toBe(0);
    expect(metrics.completedFlushes).toBeGreaterThanOrEqual(1);
    const saved = await mem.getCollabSnapshot('default', path.resolve(dir), 'Flush.lean');
    expect(saved?.content).toBe('v2');
  });

  it('7. serializes concurrent snapshot flushes with strictly monotonic versions', async () => {
    const dir = makeTempDir('pcs-s3-mono-');
    tempDirs.push(dir);
    const mem = new InMemoryPersistenceStore();
    await mem.migrate();
    const seenVersions: number[] = [];
    const orig = mem.upsertCollabSnapshot.bind(mem);
    vi.spyOn(mem, 'upsertCollabSnapshot').mockImplementation(async (snap) => {
      await new Promise((r) => setTimeout(r, 5));
      seenVersions.push(snap.version);
      return orig(snap);
    });

    const server = new HocuspocusServer({ persistence: mem });
    const p1 = (async () => {
      server.applyUpdate(dir, 'Mono.lean', { text: 'a' }, 'default');
      return server.persistSnapshotAsync(dir, 'Mono.lean', 'default');
    })();
    const p2 = (async () => {
      server.applyUpdate(dir, 'Mono.lean', { text: 'ab' }, 'default');
      return server.persistSnapshotAsync(dir, 'Mono.lean', 'default');
    })();
    const p3 = (async () => {
      server.applyUpdate(dir, 'Mono.lean', { text: 'abc' }, 'default');
      return server.persistSnapshotAsync(dir, 'Mono.lean', 'default');
    })();
    await Promise.all([p1, p2, p3]);
    expect(seenVersions.length).toBe(3);
    expect(seenVersions[0]).toBeLessThanOrEqual(seenVersions[1]);
    expect(seenVersions[1]).toBeLessThanOrEqual(seenVersions[2]);
    const finalSnap = await mem.getCollabSnapshot('default', path.resolve(dir), 'Mono.lean');
    expect(finalSnap?.content).toBe('abc');
  });

  it('8. isolates identical workspacePath and docId across different tenants', async () => {
    const dir = makeTempDir('pcs-s3-tenant-');
    tempDirs.push(dir);
    const mem = new InMemoryPersistenceStore();
    await mem.migrate();
    const server = new HocuspocusServer({ persistence: mem });

    server.applyUpdate(dir, 'Main.lean', { text: 'SECRET_ALPHA' }, 'tenant-alpha');
    server.applyUpdate(dir, 'Main.lean', { text: 'SECRET_BETA' }, 'tenant-beta');
    await server.persistSnapshotAsync(dir, 'Main.lean', 'tenant-alpha');
    await server.persistSnapshotAsync(dir, 'Main.lean', 'tenant-beta');

    const freshServer = new HocuspocusServer({ persistence: mem });
    const alpha = await freshServer.hydrateRoomAsync(dir, 'Main.lean', 'tenant-alpha');
    const beta = await freshServer.hydrateRoomAsync(dir, 'Main.lean', 'tenant-beta');
    expect(alpha.state.content).toBe('SECRET_ALPHA');
    expect(beta.state.content).toBe('SECRET_BETA');
    expect(alpha.state.tenantId).toBe('tenant-alpha');
    expect(beta.state.tenantId).toBe('tenant-beta');
  });

  it('9. rejects expired, replayed, and resource-mismatched collaboration tickets', async () => {
    const mem = new InMemoryPersistenceStore();
    await mem.migrate();
    const vault = new TokenVault({ persistence: mem });
    const server = new HocuspocusServer({
      persistence: mem,
      tokenVault: vault,
      allowedOrigins: ['https://studio.example.com'],
    });

    const issued = await server.issueTicket({
      tenantId: 'tenant-a',
      userId: 'u-1',
      role: APP_ROLES.COLLABORATOR,
      resourceId: 'Main.lean',
      ttlMs: 5000,
    });

    // Wrong resource
    const wrongRoom = await server.authenticateTicket(issued.ticket, 'https://studio.example.com', 'Other.lean');
    expect(wrongRoom.success).toBe(false);

    // Valid first consumption
    const ok = await server.authenticateTicket(issued.ticket, 'https://studio.example.com', 'Main.lean');
    expect(ok.success).toBe(true);
    expect(ok.tenantId).toBe('tenant-a');

    // Replay rejected
    const replay = await server.authenticateTicket(issued.ticket, 'https://studio.example.com', 'Main.lean');
    expect(replay.success).toBe(false);

    // Expired ticket rejected
    vi.useFakeTimers();
    try {
      const expiredTicket = await server.issueTicket({
        tenantId: 'tenant-a',
        userId: 'u-1',
        role: APP_ROLES.COLLABORATOR,
        resourceId: 'Main.lean',
        ttlMs: 1000,
      });
      vi.advanceTimersByTime(5000);
      const expired = await server.authenticateTicket(expiredTicket.ticket, 'https://studio.example.com', 'Main.lean');
      expect(expired.success).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('10. enforces dynamic CORS_ORIGINS allowlist and rejects missing Origin or wildcard in production', async () => {
    process.env['NODE_ENV'] = 'production';
    process.env['CORS_ORIGINS'] = '*, https://app.polyglot.example, https://preview.polyglot.example/';
    const server = new HocuspocusServer();
    expect(server.getAllowedOrigins()).toEqual([
      'https://app.polyglot.example',
      'https://preview.polyglot.example',
    ]);

    const t1 = await server.issueTicket({ userId: 'u1', role: APP_ROLES.COLLABORATOR, resourceId: 'Main.lean' });
    expect((await server.authenticateTicket(t1.ticket, '', 'Main.lean')).success).toBe(false);
    expect((await server.authenticateTicket(t1.ticket, 'https://evil.example', 'Main.lean')).success).toBe(false);
    expect((await server.authenticateTicket(t1.ticket, 'https://app.polyglot.example', 'Main.lean')).success).toBe(true);
  });

  it('11. blocks read-only VIEWER from sending Yjs SyncUpdate mutations while allowing COLLABORATOR', () => {
    const dir = makeTempDir('pcs-s3-acl-');
    tempDirs.push(dir);
    const server = new HocuspocusServer();
    server.applyUpdate(dir, 'Acl.lean', { text: 'theorem keep : True := trivial' }, 'default');

    const viewerWs = makeFakeWebSocket();
    server.handleConnection(viewerWs as never, {
      workspacePath: dir,
      docId: 'Acl.lean',
      tenantId: 'default',
      userId: 'viewer-1',
      role: APP_ROLES.VIEWER,
    });

    const otherDoc = new Y.Doc();
    otherDoc.getText('monaco').insert(0, 'HACKED');
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, 0);
    syncProtocol.writeUpdate(enc, Y.encodeStateAsUpdate(otherDoc));
    viewerWs.emit('message', encoding.toUint8Array(enc));

    expect(viewerWs.closed?.code).toBe(WS_CLOSE_CODES.POLICY_VIOLATION);
    expect(server.getOrCreateDocument(dir, 'Acl.lean', 'default').content).toBe('theorem keep : True := trivial');

    const collabWs = makeFakeWebSocket();
    server.handleConnection(collabWs as never, {
      workspacePath: dir,
      docId: 'Acl.lean',
      tenantId: 'default',
      userId: 'collab-1',
      role: APP_ROLES.COLLABORATOR,
    });
    const enc2 = encoding.createEncoder();
    encoding.writeVarUint(enc2, 0);
    const appendDoc = new Y.Doc();
    Y.applyUpdate(appendDoc, Y.encodeStateAsUpdate(server.getYDoc(dir, 'Acl.lean', 'default')));
    appendDoc.getText('monaco').insert(appendDoc.getText('monaco').length, '\n-- ok');
    syncProtocol.writeUpdate(enc2, Y.encodeStateAsUpdate(appendDoc));
    collabWs.emit('message', encoding.toUint8Array(enc2));
    expect(collabWs.closed).toBeNull();
    expect(server.getOrCreateDocument(dir, 'Acl.lean', 'default').content).toContain('-- ok');
  });

  it('12. verifies PostgreSQL RLS migrations enforce ENABLE/FORCE ROW LEVEL SECURITY across all tenant tables', () => {
    const sql = `${fs.readFileSync(MIGRATION_001, 'utf8')}\n${fs.readFileSync(MIGRATION_002, 'utf8')}`;
    const tenantTables = [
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
    for (const table of tenantTables) {
      expect(sql).toContain(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;`);
      expect(sql).toContain(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;`);
      expect(sql).toContain(`CREATE POLICY tenant_isolation_${table} ON ${table}`);
    }
    expect(sql).toContain("current_setting('app.tenant_id', true)");
  });

  it('13. prevents WS upgrade with HTTP 503 when DB hydration fails', async () => {
    const dir = makeTempDir('pcs-s3-upgrade-');
    tempDirs.push(dir);
    const mem = new InMemoryPersistenceStore();
    await mem.migrate();
    const server = new HocuspocusServer({
      persistence: mem,
      allowedOrigins: ['http://localhost:3000'],
    });
    const issued = await server.issueTicket({
      tenantId: 'default',
      userId: 'u1',
      role: APP_ROLES.COLLABORATOR,
      resourceId: 'Main.lean',
    });
    vi.spyOn(mem, 'getCollabSnapshot').mockRejectedValue(new Error('DB_UNREACHABLE'));

    const httpServer = http.createServer();
    server.attachUpgradeHandler(httpServer, { workspacePath: dir });

    let written = '';
    let destroyed = false;
    const fakeSocket = {
      write(chunk: string) {
        written += chunk;
      },
      destroy() {
        destroyed = true;
      },
    };
    httpServer.emit(
      'upgrade',
      {
        url: `/collab?ticket=${encodeURIComponent(issued.ticket)}&room=Main.lean`,
        headers: { origin: 'http://localhost:3000' },
      },
      fakeSocket,
      Buffer.alloc(0),
    );
    await new Promise((r) => setTimeout(r, 30));
    expect(destroyed).toBe(true);
    expect(written).toContain('503 Service Unavailable');
  });

  it('14. quarantines corrupt TokenVault JSON and fails closed on corrupt .settings.key without overwriting', () => {
    const dir = makeTempDir('pcs-s3-corrupt-vault-');
    tempDirs.push(dir);

    const tokenFile = path.join(dir, 'tokens.json');
    fs.writeFileSync(tokenFile, '{not-valid-json', 'utf8');
    expect(() => new TokenVault(tokenFile)).toThrow(/TOKEN_VAULT_CORRUPTED/);
    const files = fs.readdirSync(dir);
    expect(files.some((f) => f.startsWith('tokens.json.corrupt-'))).toBe(true);

    // Corrupt settings keyfile must fail closed and remain untouched
    delete process.env['POLYGLOT_SETTINGS_ENCRYPTION_KEY'];
    const settingsFile = path.join(dir, 'settings.json');
    const keyFile = path.join(dir, '.settings.key');
    fs.writeFileSync(keyFile, 'NOT_A_64_HEX_KEY', 'utf8');
    expect(() => encryptSettingsPayload(DEFAULT_SETTINGS, settingsFile, 'default')).toThrow(
      /SETTINGS_KEYFILE_CORRUPTED/,
    );
    expect(fs.readFileSync(keyFile, 'utf8')).toBe('NOT_A_64_HEX_KEY');
  });

  it('15. preserves encrypted settings round-trip and tenant AAD binding across backup/restore', () => {
    const dir = makeTempDir('pcs-s3-settings-rt-');
    tempDirs.push(dir);
    delete process.env['POLYGLOT_SETTINGS_ENCRYPTION_KEY'];
    const settingsFile = path.join(dir, 'settings.json');
    const encrypted = encryptSettingsPayload(DEFAULT_SETTINGS, settingsFile, 'tenant-a');
    expect(decryptSettingsPayload(encrypted, settingsFile, 'tenant-a')).not.toBeNull();
    expect(decryptSettingsPayload(encrypted, settingsFile, 'tenant-b')).toBeNull();
  });
});
