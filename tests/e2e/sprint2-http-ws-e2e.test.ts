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
import { decryptSettingsPayload } from '../../server/src/routes/settings';
import { APP_ROLES } from '../../shared/auth/roles';
import {
  DEFAULT_SETTINGS,
  SETTINGS_MASKED_SECRET_PLACEHOLDER,
} from '../../shared/settings/settings-types';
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

describe('Sprint 2 Security, Encrypted Settings & Real WS CRDT E2E Suite', () => {
  let server: http.Server;
  let wss: WebSocketServer;
  let collabServer: HocuspocusServer;
  let baseUrl: string;
  let wsUrlBase: string;
  let tmpDir: string;
  let collabDir: string;
  let customSettingsFile: string;
  let adminToken: string;
  let collaboratorToken: string;
  let verifierToken: string;

  const usersPath = path.resolve('data/users.json');
  const tokensPath = path.resolve('data/tokens.json');
  const dataSettingsPath = path.resolve('data/settings.json');
  let prevUsersContent: string | null = null;
  let prevTokensContent: string | null = null;
  let prevDataSettingsContent: string | null = null;
  const prevPasscode = process.env.POLYGLOT_ADMIN_PASSCODE;
  const prevRateLimitMax = process.env.RATE_LIMIT_MAX;
  const prevMcpToken = process.env.POLYGLOT_MCP_SERVER_TOKEN;
  const prevEncKey = process.env.POLYGLOT_SETTINGS_ENCRYPTION_KEY;

  beforeAll(async () => {
    prevUsersContent = fs.existsSync(usersPath) ? fs.readFileSync(usersPath, 'utf-8') : null;
    prevTokensContent = fs.existsSync(tokensPath) ? fs.readFileSync(tokensPath, 'utf-8') : null;
    prevDataSettingsContent = fs.existsSync(dataSettingsPath) ? fs.readFileSync(dataSettingsPath, 'utf-8') : null;

    process.env.POLYGLOT_ADMIN_PASSCODE = 'sprint2-passcode-998877';
    process.env.RATE_LIMIT_MAX = '2000';
    process.env.POLYGLOT_MCP_SERVER_TOKEN = 'sprint2-dedicated-mcp-secret-token';
    process.env.POLYGLOT_SETTINGS_ENCRYPTION_KEY = 'sprint2-aes256-master-passphrase';

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-sprint2-e2e-'));
    collabDir = path.join(tmpDir, 'collab-workspace');
    customSettingsFile = path.join(tmpDir, 'settings.json');
    fs.mkdirSync(collabDir, { recursive: true });

    const app = createApp({ settingsStoragePath: customSettingsFile });
    server = http.createServer(app);

    collabServer = new HocuspocusServer({
      allowedOrigins: ['http://localhost:3000'],
    });
    wss = collabServer.attachUpgradeHandler(server, { workspacePath: collabDir });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });

    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
    wsUrlBase = `ws://127.0.0.1:${addr.port}`;

    const statusRes = await fetch(`${baseUrl}/api/v1/auth/status`);
    const statusJson = (await statusRes.json()) as { requiresBootstrap: boolean };

    if (statusJson.requiresBootstrap) {
      const bootRes = await fetch(`${baseUrl}/api/v1/auth/bootstrap`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'sprint2admin',
          displayName: 'Sprint 2 Admin',
          password: 'Sprint2Password123!',
        }),
      });
      expect(bootRes.status).toBe(201);
      adminToken = ((await bootRes.json()) as { token: string }).token;
    } else {
      const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: 'sprint2-passcode-998877' }),
      });
      expect(loginRes.status).toBe(200);
      adminToken = ((await loginRes.json()) as { token: string }).token;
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
      return ((await res.json()) as { rawToken: string }).rawToken;
    };

    verifierToken = await mintToken('sprint2-verifier', APP_ROLES.VERIFIER);
    collaboratorToken = await mintToken('sprint2-collaborator', APP_ROLES.COLLABORATOR);
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => {
      wss.close(() => {
        server.close(() => resolve());
      });
    });

    if (prevPasscode === undefined) delete process.env.POLYGLOT_ADMIN_PASSCODE;
    else process.env.POLYGLOT_ADMIN_PASSCODE = prevPasscode;

    if (prevRateLimitMax === undefined) delete process.env.RATE_LIMIT_MAX;
    else process.env.RATE_LIMIT_MAX = prevRateLimitMax;

    if (prevMcpToken === undefined) delete process.env.POLYGLOT_MCP_SERVER_TOKEN;
    else process.env.POLYGLOT_MCP_SERVER_TOKEN = prevMcpToken;

    if (prevEncKey === undefined) delete process.env.POLYGLOT_SETTINGS_ENCRYPTION_KEY;
    else process.env.POLYGLOT_SETTINGS_ENCRYPTION_KEY = prevEncKey;

    try {
      if (prevUsersContent !== null) fs.writeFileSync(usersPath, prevUsersContent, 'utf-8');
      else if (fs.existsSync(usersPath)) fs.unlinkSync(usersPath);

      if (prevTokensContent !== null) fs.writeFileSync(tokensPath, prevTokensContent, 'utf-8');
      else if (fs.existsSync(tokensPath)) fs.unlinkSync(tokensPath);

      if (prevDataSettingsContent !== null) fs.writeFileSync(dataSettingsPath, prevDataSettingsContent, 'utf-8');
      else if (fs.existsSync(dataSettingsPath)) fs.unlinkSync(dataSettingsPath);
    } catch {
      // Ignore cleanup errors
    }

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    featureFlagRegistry.set('ENABLE_YJS_COLLABORATION', true);
  });

  it('enforces MCP authentication across /mcp and /api/v1/mcp and blocks spoofed internal headers', async () => {
    // 1. Unauthenticated & spoofed header attempts are rejected with 401
    for (const target of ['/mcp/discover', '/api/v1/mcp/discover', '/mcp']) {
      const res = await fetch(`${baseUrl}${target}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Mcp-Method': 'tools/list',
          'x-polyglot-mcp-verified': '1',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      expect(res.status).toBe(401);
    }

    for (const method of ['GET', 'DELETE'] as const) {
      const unauthMethod = await fetch(`${baseUrl}/mcp`, { method });
      expect(unauthMethod.status).toBe(401);
    }

    // 2. Wrong dedicated token is rejected with 401
    const wrongTok = await fetch(`${baseUrl}/mcp/discover`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Mcp-Token': 'wrong-secret',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2 }),
    });
    expect(wrongTok.status).toBe(401);

    // 3. Dedicated POLYGLOT_MCP_SERVER_TOKEN via X-Mcp-Token & Bearer works cleanly
    const byXHeader = await fetch(`${baseUrl}/mcp/discover`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Mcp-Token': 'sprint2-dedicated-mcp-secret-token',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 3 }),
    });
    expect(byXHeader.status).toBe(200);
    expect(byXHeader.headers.get('mcp-protocol-version')).toBe('2026-07-28');

    const byDedicatedBearer = await fetch(`${baseUrl}/api/v1/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer sprint2-dedicated-mcp-secret-token',
        'Mcp-Method': 'tools/list',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/list' }),
    });
    expect(byDedicatedBearer.status).toBe(200);
    const toolsPayload = (await byDedicatedBearer.json()) as { result: { tools: unknown[] } };
    expect(Array.isArray(toolsPayload.result.tools)).toBe(true);
    expect(toolsPayload.result.tools.length).toBeGreaterThan(0);

    // 4. Authenticated GET / DELETE return 405 Allow: POST per MCP 2026-07-28 spec
    for (const method of ['GET', 'DELETE'] as const) {
      const authMethod = await fetch(`${baseUrl}/mcp`, {
        method,
        headers: { 'X-Mcp-Token': 'sprint2-dedicated-mcp-secret-token' },
      });
      expect(authMethod.status).toBe(405);
      expect(authMethod.headers.get('allow')).toBe('POST');
    }

    // 5. Valid TokenVault Bearer token works on /api/v1/mcp/discover
    const bySessionBearer = await fetch(`${baseUrl}/api/v1/mcp/discover`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${verifierToken}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 5 }),
    });
    expect(bySessionBearer.status).toBe(200);
  });

  it('encrypts secrets at rest with AES-256-GCM and preserves real secrets when masked placeholders are re-submitted', async () => {
    const apiKeySecret = 'sk-sprint2-real-deepseek-secret-xyz';
    const mcpBearerSecret = 'mcp-sprint2-real-bearer-token-abc';

    const saveRes = await fetch(`${baseUrl}/api/v1/settings`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        ...DEFAULT_SETTINGS,
        providers: {
          ...DEFAULT_SETTINGS.providers,
          deepseek: {
            ...DEFAULT_SETTINGS.providers.deepseek,
            apiKey: apiKeySecret,
          },
        },
        mcp: {
          ...DEFAULT_SETTINGS.mcp,
          bearerToken: mcpBearerSecret,
        },
      }),
    });
    expect(saveRes.status).toBe(200);
    const saveJson = (await saveRes.json()) as {
      settings: { providers: { deepseek: { apiKey: string } }; mcp: { bearerToken: string } };
    };
    expect(saveJson.settings.providers.deepseek.apiKey).toBe(SETTINGS_MASKED_SECRET_PLACEHOLDER);
    expect(saveJson.settings.mcp.bearerToken).toBe(SETTINGS_MASKED_SECRET_PLACEHOLDER);

    // Inspect disk file: must be AES-256-GCM envelope with zero plaintext secrets
    const diskRaw = fs.readFileSync(customSettingsFile, 'utf-8');
    expect(diskRaw).not.toContain(apiKeySecret);
    expect(diskRaw).not.toContain(mcpBearerSecret);
    const envelope = JSON.parse(diskRaw) as {
      version: number;
      algorithm: string;
      kdf: string;
      kdfSalt: string;
      nonce: string;
      authTag: string;
      ciphertext: string;
      tenantId: string;
    };
    expect(envelope.version).toBe(2);
    expect(envelope.algorithm).toBe('AES-256-GCM');
    expect(envelope.kdf).toBe('scrypt');
    expect(envelope.tenantId).toBe('default');

    const decryptedBeforeMaskedSave = decryptSettingsPayload(envelope);
    expect(decryptedBeforeMaskedSave?.providers.deepseek?.apiKey).toBe(apiKeySecret);
    expect(decryptedBeforeMaskedSave?.mcp.bearerToken).toBe(mcpBearerSecret);

    // Re-submit masked placeholders while toggling editor fontSize -> real secrets must survive
    const maskedUpdateRes = await fetch(`${baseUrl}/api/v1/settings`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        ...saveJson.settings,
        editor: {
          ...DEFAULT_SETTINGS.editor,
          fontSize: 18,
        },
      }),
    });
    expect(maskedUpdateRes.status).toBe(200);

    const diskAfterMasked = JSON.parse(fs.readFileSync(customSettingsFile, 'utf-8')) as unknown;
    const decryptedAfterMasked = decryptSettingsPayload(diskAfterMasked);
    expect(decryptedAfterMasked?.editor.fontSize).toBe(18);
    expect(decryptedAfterMasked?.providers.deepseek?.apiKey).toBe(apiKeySecret);
    expect(decryptedAfterMasked?.mcp.bearerToken).toBe(mcpBearerSecret);

    // Clear mcp.bearerToken explicitly with empty string -> persists empty string
    const clearRes = await fetch(`${baseUrl}/api/v1/settings`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        ...saveJson.settings,
        mcp: {
          ...DEFAULT_SETTINGS.mcp,
          bearerToken: '',
        },
      }),
    });
    expect(clearRes.status).toBe(200);
    const clearJson = (await clearRes.json()) as { settings: { mcp: { bearerToken: string } } };
    expect(clearJson.settings.mcp.bearerToken).toBe('');
    const decryptedAfterClear = decryptSettingsPayload(
      JSON.parse(fs.readFileSync(customSettingsFile, 'utf-8')) as unknown
    );
    expect(decryptedAfterClear?.mcp.bearerToken).toBe('');
    expect(decryptedAfterClear?.providers.deepseek?.apiKey).toBe(apiKeySecret);
  });

  it('enforces single-instance workspace blueprint verification RBAC without duplicate router drift', async () => {
    const createRes = await fetch(`${baseUrl}/api/v1/workspaces`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${collaboratorToken}`,
      },
      body: JSON.stringify({ id: 'sprint2-bp-ws', name: 'sprint2-bp-ws' }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { workspace?: { id: string }; id?: string };
    const wsId = created.workspace?.id ?? created.id ?? 'missing';

    const collabVerify = await fetch(`${baseUrl}/api/v1/workspaces/${wsId}/blueprint/verify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${collaboratorToken}`,
      },
      body: JSON.stringify({ nodeId: 'node-1', proofCode: 'theorem t : True := trivial' }),
    });
    expect(collabVerify.status).toBe(403);

    const verifVerify = await fetch(`${baseUrl}/api/v1/workspaces/${wsId}/blueprint/verify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${verifierToken}`,
      },
      body: JSON.stringify({ nodeId: 'node-1', proofCode: 'theorem t : True := trivial' }),
    });
    expect([200, 400, 404]).toContain(verifVerify.status);
  });

  it('enforces WS Origin/feature-flag/traversal guards, ?token= ban, snapshot reload recovery, and rate limits', async () => {
    const mintWsTicket = async (room: string): Promise<string> => {
      const issued = await collabServer.issueTicket({
        userId: 'sprint2-e2e-user',
        resourceId: room,
      });
      return issued.ticket;
    };

    // 0. Query-parameter ?token= strictly rejected with 401 (NEG-015)
    await expect(
      new Promise<number>((resolve, reject) => {
        const tokenQueryWs = new WebSocket(`${wsUrlBase}/collab?token=sprint2-ws-token&room=Sec.lean`, {
          origin: 'http://localhost:3000',
        });
        tokenQueryWs.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
        tokenQueryWs.once('open', () => {
          tokenQueryWs.close();
          reject(new Error('Expected 401 when ?token= query parameter is supplied'));
        });
        tokenQueryWs.once('error', () => {
          // ignored
        });
      })
    ).resolves.toBe(401);

    // 1. Disallowed Origin rejected with 403
    const originTicket = await mintWsTicket('Sec.lean');
    await expect(
      new Promise<number>((resolve, reject) => {
        const badOriginWs = new WebSocket(`${wsUrlBase}/collab?ticket=${encodeURIComponent(originTicket)}&room=Sec.lean`, {
          origin: 'https://untrusted.example.com',
        });
        badOriginWs.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
        badOriginWs.once('open', () => {
          badOriginWs.close();
          reject(new Error('Expected 403 for untrusted origin'));
        });
        badOriginWs.once('error', () => {
          // ignored after unexpected-response
        });
      })
    ).resolves.toBe(403);

    // 2. Path-traversal room name rejected with 400
    const traversalTicket = await mintWsTicket('../escape.lean');
    await expect(
      new Promise<number>((resolve, reject) => {
        const traversalWs = new WebSocket(
          `${wsUrlBase}/collab?ticket=${encodeURIComponent(traversalTicket)}&room=${encodeURIComponent('../escape.lean')}`,
          { origin: 'http://localhost:3000' }
        );
        traversalWs.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
        traversalWs.once('open', () => {
          traversalWs.close();
          reject(new Error('Expected 400 for path traversal room'));
        });
        traversalWs.once('error', () => {
          // ignored
        });
      })
    ).resolves.toBe(400);

    // 3. Disabled feature flag rejected with 503
    featureFlagRegistry.set('ENABLE_YJS_COLLABORATION', false);
    await expect(
      new Promise<number>((resolve, reject) => {
        const disabledWs = new WebSocket(`${wsUrlBase}/collab?ticket=disabled-check&room=Off.lean`, {
          origin: 'http://localhost:3000',
        });
        disabledWs.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
        disabledWs.once('open', () => {
          disabledWs.close();
          reject(new Error('Expected 503 when feature flag disabled'));
        });
        disabledWs.once('error', () => {
          // ignored
        });
      })
    ).resolves.toBe(503);

    featureFlagRegistry.set('ENABLE_YJS_COLLABORATION', true);

    // 4. Real WS Yjs sync -> teardown snapshot -> fresh HocuspocusServer recovery
    const persistTicket = await mintWsTicket('PersistRoom.lean');
    const docClient = new Y.Doc();
    const wsClient = new WebSocket(
      `${wsUrlBase}/collab?ticket=${encodeURIComponent(persistTicket)}&room=PersistRoom.lean`,
      { origin: 'http://localhost:3000' }
    );
    wireYjsClient(wsClient, docClient);
    await waitForSocketOpen(wsClient);

    docClient.transact(() => {
      docClient.getText('monaco').insert(0, 'theorem persisted_crdt : True := trivial');
    }, 'local-edit');

    await new Promise((r) => setTimeout(r, 100));
    await new Promise<void>((resolve) => {
      wsClient.once('close', () => resolve());
      wsClient.close();
    });

    await new Promise((r) => setTimeout(r, 50));
    const snapshotText = path.join(collabDir, '.collab', 'PersistRoom.lean.yjs');
    const snapshotBin = path.join(collabDir, '.collab', 'PersistRoom.lean.yjsbin');
    expect(fs.existsSync(snapshotText)).toBe(true);
    expect(fs.existsSync(snapshotBin)).toBe(true);
    expect(fs.readFileSync(snapshotText, 'utf8')).toBe('theorem persisted_crdt : True := trivial');

    const freshServer = new HocuspocusServer({
      allowedOrigins: ['http://localhost:3000'],
    });
    const recovered = freshServer.getOrCreateDocument(collabDir, 'PersistRoom.lean');
    expect(recovered.content).toBe('theorem persisted_crdt : True := trivial');

    // 5. Connection closed with POLICY_VIOLATION (1008) when exceeding frame rate limit
    const rateTicket = await mintWsTicket('RateTest.lean');
    const rateWs = new WebSocket(
      `${wsUrlBase}/collab?ticket=${encodeURIComponent(rateTicket)}&room=RateTest.lean`,
      { origin: 'http://localhost:3000' }
    );
    await waitForSocketOpen(rateWs);
    const closePromise = new Promise<number>((resolve) => {
      rateWs.once('close', (code) => resolve(code));
    });
    const dummyEncoder = encoding.createEncoder();
    encoding.writeVarUint(dummyEncoder, MESSAGE_SYNC);
    syncProtocol.writeSyncStep1(dummyEncoder, new Y.Doc());
    const frame = encoding.toUint8Array(dummyEncoder);
    for (let i = 0; i < 130; i++) {
      if (rateWs.readyState === WebSocket.OPEN) {
        rateWs.send(frame);
      }
    }
    const closeCode = await closePromise;
    expect(closeCode).toBe(WS_CLOSE_CODES.POLICY_VIOLATION);
  });
});
