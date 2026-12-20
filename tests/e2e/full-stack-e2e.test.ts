import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import WebSocket, { type WebSocketServer } from 'ws';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import { createApp } from '../../server/src/app';
import { HocuspocusServer } from '../../server/src/services/collaboration/hocuspocus-server';
import { APP_ROLES } from '../../shared/auth/roles';
import { DEFAULT_SETTINGS } from '../../src/services/settings/settings-types';
import { featureFlagRegistry } from '../../shared/flags/feature-flag-registry';
import { WS_CLOSE_CODES } from '../../shared/types/verification-ui';

const MESSAGE_SYNC = 0;

async function waitForSocketOpen(ws: WebSocket): Promise<void> {
  if (ws.readyState === WebSocket.OPEN) return;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('WebSocket open timeout')), 5000);
    ws.once('open', () => {
      clearTimeout(timer);
      resolve();
    });
    ws.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function wireYjsClient(ws: WebSocket, ydoc: Y.Doc): void {
  ws.on('message', (data: WebSocket.RawData) => {
    const u8 =
      data instanceof Uint8Array
        ? data
        : Array.isArray(data)
          ? new Uint8Array(Buffer.concat(data))
          : new Uint8Array(data);
    const decoder = decoding.createDecoder(u8);
    const msgType = decoding.readVarUint(decoder);
    if (msgType === MESSAGE_SYNC) {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_SYNC);
      syncProtocol.readSyncMessage(decoder, encoder, ydoc, 'remote-sync');
      if (encoding.length(encoder) > 1 && ws.readyState === WebSocket.OPEN) {
        ws.send(encoding.toUint8Array(encoder));
      }
    }
  });

  ydoc.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin === 'remote-sync') return;
    if (ws.readyState !== WebSocket.OPEN) return;
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_SYNC);
    syncProtocol.writeUpdate(encoder, update);
    ws.send(encoding.toUint8Array(encoder));
  });
}

describe('Full-Stack Ephemeral HTTP & WebSocket E2E Suite', () => {
  let server: http.Server;
  let wss: WebSocketServer;
  let collabServer: HocuspocusServer;
  let baseUrl: string;
  let wsUrlBase: string;
  let tmpDir: string;
  let collabDir: string;
  let adminToken: string;
  let collaboratorToken: string;
  let viewerToken: string;
  let verifierToken: string;
  const createdArchives: string[] = [];

  const usersPath = path.resolve('data/users.json');
  const tokensPath = path.resolve('data/tokens.json');
  const settingsPath = path.resolve('data/settings.json');
  let prevUsersContent: string | null = null;
  let prevTokensContent: string | null = null;
  let prevSettingsContent: string | null = null;
  const prevPasscode = process.env.POLYGLOT_ADMIN_PASSCODE;
  const prevRateLimitMax = process.env.RATE_LIMIT_MAX;

  beforeAll(async () => {
    prevUsersContent = fs.existsSync(usersPath) ? fs.readFileSync(usersPath, 'utf-8') : null;
    prevTokensContent = fs.existsSync(tokensPath) ? fs.readFileSync(tokensPath, 'utf-8') : null;
    prevSettingsContent = fs.existsSync(settingsPath) ? fs.readFileSync(settingsPath, 'utf-8') : null;

    process.env.POLYGLOT_ADMIN_PASSCODE = 'e2e-passcode-987654321';
    process.env.RATE_LIMIT_MAX = '2000';

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-fullstack-e2e-'));
    collabDir = path.join(tmpDir, 'collab-workspace');
    fs.mkdirSync(collabDir, { recursive: true });

    const app = createApp({ settingsStoragePath: path.join(tmpDir, 'settings.json') });
    server = http.createServer(app);

    collabServer = new HocuspocusServer({
      validTokens: ['e2e-collab-token'],
      allowedOrigins: ['http://localhost:3000'],
    });
    wss = collabServer.attachUpgradeHandler(server, { workspacePath: collabDir });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });

    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
    wsUrlBase = `ws://127.0.0.1:${addr.port}`;

    // Real TCP bootstrap or passcode login
    const statusRes = await fetch(`${baseUrl}/api/v1/auth/status`);
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as { requiresBootstrap: boolean };

    if (statusJson.requiresBootstrap) {
      const bootRes = await fetch(`${baseUrl}/api/v1/auth/bootstrap`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'e2eadmin',
          displayName: 'E2E Admin',
          password: 'AdminE2EPassword123!',
        }),
      });
      expect(bootRes.status).toBe(201);
      const bootJson = (await bootRes.json()) as { token: string };
      adminToken = bootJson.token;
    } else {
      const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: 'e2e-passcode-987654321' }),
      });
      expect(loginRes.status).toBe(200);
      const loginJson = (await loginRes.json()) as { token: string };
      adminToken = loginJson.token;
    }

    const mintToken = async (name: string, role: string): Promise<string> => {
      const res = await fetch(`${baseUrl}/api/v1/auth/tokens`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ name, role, expiresInHours: 1 }),
      });
      expect(res.status).toBe(201);
      const json = (await res.json()) as { rawToken: string };
      return json.rawToken;
    };

    verifierToken = await mintToken('e2e-verifier', APP_ROLES.VERIFIER);
    collaboratorToken = await mintToken('e2e-collaborator', APP_ROLES.COLLABORATOR);
    viewerToken = await mintToken('e2e-viewer', APP_ROLES.VIEWER);
  });

  afterAll(async () => {
    for (const filePath of createdArchives) {
      try {
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      } catch {
        // Ignore cleanup failures
      }
    }

    await new Promise<void>((resolve) => {
      wss.close(() => {
        server.close(() => resolve());
      });
    });

    if (prevPasscode === undefined) delete process.env.POLYGLOT_ADMIN_PASSCODE;
    else process.env.POLYGLOT_ADMIN_PASSCODE = prevPasscode;

    if (prevRateLimitMax === undefined) delete process.env.RATE_LIMIT_MAX;
    else process.env.RATE_LIMIT_MAX = prevRateLimitMax;

    try {
      if (prevUsersContent !== null) fs.writeFileSync(usersPath, prevUsersContent, 'utf-8');
      else if (fs.existsSync(usersPath)) fs.unlinkSync(usersPath);

      if (prevTokensContent !== null) fs.writeFileSync(tokensPath, prevTokensContent, 'utf-8');
      else if (fs.existsSync(tokensPath)) fs.unlinkSync(tokensPath);

      if (prevSettingsContent !== null) fs.writeFileSync(settingsPath, prevSettingsContent, 'utf-8');
      else if (fs.existsSync(settingsPath)) fs.unlinkSync(settingsPath);
    } catch {
      // Ignore cleanup failures
    }

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    featureFlagRegistry.set('ENABLE_LEAN_BEAM', false);
    featureFlagRegistry.set('ENABLE_WORKSPACE_ARCHIVE', true);
    featureFlagRegistry.set('ENABLE_YJS_COLLABORATION', true);
  });

  it('serves live health probes and enforces 401 RFC 9457 ProblemDetails on unauthenticated /api/v1 requests', async () => {
    const hz = await fetch(`${baseUrl}/healthz`);
    expect(hz.status).toBe(200);
    expect(((await hz.json()) as { status: string }).status).toBe('ok');

    const rz = await fetch(`${baseUrl}/readyz`);
    expect([200, 503]).toContain(rz.status);

    const unauth = await fetch(`${baseUrl}/api/v1/settings`);
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get('content-type')).toMatch(/application\/(problem\+)?json/);
    const problem = (await unauth.json()) as { status: number; type: string; detail: string };
    expect(problem.status).toBe(401);
    expect(problem.type).toContain('https://');
  });

  it('enforces RBAC on /api/v1/settings read/write/export/import with secret masking over live TCP', async () => {
    const viewerRead = await fetch(`${baseUrl}/api/v1/settings`, {
      headers: { Authorization: `Bearer ${viewerToken}` },
    });
    expect(viewerRead.status).toBe(200);
    const readJson = (await viewerRead.json()) as { editable: boolean };
    expect(readJson.editable).toBe(false);

    const payloadWithSecret = {
      ...DEFAULT_SETTINGS,
      providers: {
        ...DEFAULT_SETTINGS.providers,
        deepseek: {
          ...DEFAULT_SETTINGS.providers.deepseek,
          apiKey: 'sk-e2e-top-secret-key',
        },
      },
      mcp: {
        ...DEFAULT_SETTINGS.mcp,
        bearerToken: 'mcp-e2e-secret-token',
      },
    };

    const viewerPut = await fetch(`${baseUrl}/api/v1/settings`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${viewerToken}`,
      },
      body: JSON.stringify(payloadWithSecret),
    });
    expect(viewerPut.status).toBe(403);

    const collabImport = await fetch(`${baseUrl}/api/v1/settings/import`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${collaboratorToken}`,
      },
      body: JSON.stringify(payloadWithSecret),
    });
    expect(collabImport.status).toBe(403);

    const adminPut = await fetch(`${baseUrl}/api/v1/settings`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify(payloadWithSecret),
    });
    expect(adminPut.status).toBe(200);
    const putJson = (await adminPut.json()) as {
      settings: { providers: { deepseek: { apiKey: string } }; mcp: { bearerToken: string } };
    };
    expect(putJson.settings.providers.deepseek.apiKey).toBe('••••••••');
    expect(putJson.settings.mcp.bearerToken).toBe('••••••••');

    const exported = await fetch(`${baseUrl}/api/v1/settings/export`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${viewerToken}` },
    });
    expect(exported.status).toBe(200);
    const exportedText = await exported.text();
    expect(exportedText).not.toContain('sk-e2e-top-secret-key');
    expect(exportedText).not.toContain('mcp-e2e-secret-token');

    const adminImport = await fetch(`${baseUrl}/api/v1/settings/import`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: exportedText,
    });
    expect(adminImport.status).toBe(200);
  });

  it('serves /api/v1/proof/metrics via router and keeps speculative probes fail-closed', async () => {
    const metricsRes = await fetch(`${baseUrl}/api/v1/proof/metrics`, {
      headers: { Authorization: `Bearer ${viewerToken}` },
    });
    expect(metricsRes.status).toBe(200);
    const metricsJson = (await metricsRes.json()) as Record<string, unknown>;
    expect(metricsJson).toHaveProperty('proofReuseRate');
    expect(metricsJson).toHaveProperty('proposalLoopSuccessRate');

    const disabledRes = await fetch(`${baseUrl}/api/v1/proof/speculative`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${collaboratorToken}`,
      },
      body: JSON.stringify({
        path: 'Main.lean',
        tactics: ['rfl', 'simp'],
      }),
    });
    expect(disabledRes.status).toBe(503);
    const disabledBody = (await disabledRes.json()) as { title?: string; verified?: boolean };
    expect(disabledBody.verified).not.toBe(true);

    featureFlagRegistry.set('ENABLE_LEAN_BEAM', true);
    const enabledRes = await fetch(`${baseUrl}/api/v1/proof/speculative`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${collaboratorToken}`,
      },
      body: JSON.stringify({
        path: 'Main.lean',
        tactics: ['rfl'],
      }),
    });
    expect([200, 503]).toContain(enabledRes.status);
    const enabledBody = (await enabledRes.json()) as { verified?: boolean };
    expect(enabledBody.verified).not.toBe(true);
  });

  it('executes workspace archive export -> inspect -> conflict-policy restore roundtrip over TCP', async () => {
    const exportRes = await fetch(`${baseUrl}/api/v1/workspace/export`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${verifierToken}`,
      },
      body: JSON.stringify({
        workspaceId: 'ws-e2e-roundtrip',
        files: {
          'Main.lean': 'theorem e2e_ok : True := trivial',
          'witness.py': 'def verify_e2e():\n    assert True',
        },
      }),
    });
    expect(exportRes.status).toBe(200);
    const exported = (await exportRes.json()) as {
      archivePath: string;
      sha256: string;
      fileCount: number;
    };
    createdArchives.push(exported.archivePath);
    expect(exported.fileCount).toBeGreaterThanOrEqual(2);
    expect(exported.sha256).toHaveLength(64);

    const inspectRes = await fetch(`${baseUrl}/api/v1/workspace/inspect`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${verifierToken}`,
      },
      body: JSON.stringify({ archivePath: exported.archivePath }),
    });
    expect(inspectRes.status).toBe(200);
    const inspected = (await inspectRes.json()) as { valid: boolean };
    expect(inspected.valid).toBe(true);

    const restoreRes = await fetch(`${baseUrl}/api/v1/workspace/restore`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${verifierToken}`,
      },
      body: JSON.stringify({
        archivePath: exported.archivePath,
        dryRun: true,
        conflictPolicy: 'rename',
        targetWorkspaceId: 'ws-e2e-restored',
      }),
    });
    expect(restoreRes.status).toBe(200);
    const restored = (await restoreRes.json()) as {
      applied: boolean;
      dryRun: boolean;
      workspaceId: string;
      restoredFilesCount: number;
      conflicts: readonly unknown[];
    };
    expect(restored.applied).toBe(false);
    expect(restored.dryRun).toBe(true);
    expect(restored.workspaceId).toBe('ws-e2e-restored');
    expect(restored.restoredFilesCount).toBeGreaterThanOrEqual(0);
    expect(Array.isArray(restored.conflicts)).toBe(true);
  });

  it('rejects unauthorized WS upgrades and converges live Yjs CRDT edits between two WebSocket clients', async () => {
    // 1. Query-string ?token= upgrade is rejected fail-closed with 401
    await expect(
      new Promise<void>((resolve, reject) => {
        const badWs = new WebSocket(`${wsUrlBase}/collab?token=e2e-collab-token&room=E2E.lean`, {
          origin: 'http://localhost:3000',
        });
        badWs.once('unexpected-response', (_req, res) => {
          expect(res.statusCode).toBe(401);
          resolve();
        });
        badWs.once('open', () => {
          badWs.close();
          reject(new Error('Expected 401 unexpected-response for deprecated ?token= query auth'));
        });
        badWs.once('error', () => {
          // unexpected-response fires before error on reject
        });
      })
    ).resolves.toBeUndefined();

    // 2. Malformed binary payload gets closed with WS_CLOSE_CODES.UNSUPPORTED_DATA (1003)
    const malformedTicket = await collabServer.issueTicket({
      tenantId: 'default',
      userId: 'e2e-malformed',
      role: APP_ROLES.COLLABORATOR,
      room: 'Malformed.lean',
    });
    const malformedWs = new WebSocket(
      `${wsUrlBase}/collab?ticket=${encodeURIComponent(malformedTicket.ticket)}&room=Malformed.lean`,
      { origin: 'http://localhost:3000' }
    );
    await waitForSocketOpen(malformedWs);
    const closePromise = new Promise<number>((resolve) => {
      malformedWs.once('close', (code) => resolve(code));
    });
    malformedWs.send(Uint8Array.from([99, 1, 2, 3]));
    const closeCode = await closePromise;
    expect(closeCode).toBe(WS_CLOSE_CODES.UNSUPPORTED_DATA);

    // 3. Two live Yjs WebSocket peers converge over real TCP socket via single-use stream tickets
    const docA = new Y.Doc();
    const docB = new Y.Doc();
    const ticketA = await collabServer.issueTicket({
      tenantId: 'default',
      userId: 'e2e-peer-a',
      role: APP_ROLES.COLLABORATOR,
      room: 'TheoremE2E.lean',
    });
    const ticketB = await collabServer.issueTicket({
      tenantId: 'default',
      userId: 'e2e-peer-b',
      role: APP_ROLES.COLLABORATOR,
      room: 'TheoremE2E.lean',
    });
    const wsA = new WebSocket(`${wsUrlBase}/collab?ticket=${encodeURIComponent(ticketA.ticket)}&room=TheoremE2E.lean`, {
      origin: 'http://localhost:3000',
    });
    const wsB = new WebSocket(`${wsUrlBase}/collab?ticket=${encodeURIComponent(ticketB.ticket)}&room=TheoremE2E.lean`, {
      origin: 'http://localhost:3000',
    });

    wireYjsClient(wsA, docA);
    wireYjsClient(wsB, docB);

    await Promise.all([waitForSocketOpen(wsA), waitForSocketOpen(wsB)]);

    const textA = docA.getText('monaco');
    const textB = docB.getText('monaco');
    docA.transact(() => {
      textA.insert(0, 'theorem live_e2e : True := trivial');
    }, 'local-edit');

    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error(`CRDT sync timeout; textB="${textB.toString()}"`)),
        4000
      );
      const check = () => {
        if (textB.toString() === 'theorem live_e2e : True := trivial') {
          clearTimeout(timeout);
          resolve();
        }
      };
      textB.observe(check);
      check();
    });

    expect(textB.toString()).toBe('theorem live_e2e : True := trivial');

    await Promise.all([
      new Promise<void>((resolve) => {
        wsA.once('close', () => resolve());
        wsA.close();
      }),
      new Promise<void>((resolve) => {
        wsB.once('close', () => resolve());
        wsB.close();
      }),
    ]);
  });
});
