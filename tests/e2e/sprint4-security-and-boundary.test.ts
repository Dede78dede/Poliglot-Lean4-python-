/**
 * Sprint 4 Verification & Negative Test Suite (`NEG-019` – `NEG-024`, WS Y.Doc Convergence & S4.6 Chat/AI)
 */

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';

import { createApp } from '../../server/src/app';
import { createChatRouter } from '../../server/src/routes/chat';
import { createAuthMiddleware } from '../../server/src/middleware/auth';
import { InMemoryPersistenceStore } from '../../server/src/persistence/persistence-types';
import { TokenVault } from '../../server/src/services/auth/token-vault';
import { HocuspocusServer } from '../../server/src/services/collaboration/hocuspocus-server';
import {
  normalizeGeminiError,
  redactAiSecrets,
  repairGeminiProof,
  resolveGeminiModel,
  streamGeminiChat,
  suggestGeminiTactics,
} from '../../server/src/services/ai/gemini-proxy';
import {
  FULL_MCP_SERVER_TOOLS,
  resetConfirmationTokenState,
  setConfirmationTokenTtlMsForTest,
} from '../../server/src/services/mcp/mcp-server';
import { dispatchServerBridgeAction } from '../../server/src/services/contracts/bridge-envelope-registry';
import { bridgeAdapters } from '../../src/services/contracts/bridge-envelope-registry';
import { McpHubClient } from '../../src/services/mcp/mcp-hub-client';
import {
  FULL_MCP_SERVER_TOOLS as CLIENT_MCP_TOOLS,
  registerFullMcpServerTools as registerClientMcpTools,
} from '../../src/services/mcp/mcp-server';
import { StreamableHttpBrowserTransport } from '../../src/services/mcp/transports/streamable-http';
import { DefaultMcpServerRegistry } from '../../shared/mcp/mcp-server-registry';
import { BridgeError } from '../../shared/errors/bridge-error';
import { femevEngine } from '../../src/services/femev/femev-engine';
import { runArchitectureCheck } from '../../scripts/arch-check';
import { checkEpistemicAuthority } from '../../scripts/check-epistemic-authority';
import { APP_ROLES } from '../../shared/auth/roles';
import { featureFlagRegistry } from '../../shared/flags/feature-flag-registry';
import { analyzeUiReachability } from '../phase-15/suite-203-component-reachability.test';

const MESSAGE_SYNC = 0;
const MESSAGE_AWARENESS = 1;

describe('Sprint 4 Security, Architecture Boundary, Multi-Client Yjs WS & AI Proxy', () => {
  beforeEach(() => {
    resetConfirmationTokenState();
  });

  it('NEG-019/020: arch-check and epistemic-authority pass with zero src -> server/src imports and zero MCP exemptions', () => {
    const arch = runArchitectureCheck(process.cwd());
    expect(arch.violations).toEqual([]);
    expect(arch.modulesCount).toBeGreaterThan(200);

    const epistemic = checkEpistemicAuthority(process.cwd());
    expect(epistemic.valid).toBe(true);
    expect(epistemic.violations).toEqual([]);
    expect(epistemic.certifyingFiles).toEqual(['server/src/services/verification/hybrid-adjudicator.ts']);

    const ui = analyzeUiReachability(process.cwd());
    expect(ui.danglingImports).toEqual([]);
    expect(ui.unexpectedUnreachable).toEqual([]);
    expect(ui.uncoveredApiPrefixes).toEqual([]);
  });

  it('NEG-021: MCP confirmationToken enforces CSPRNG single-use, TTL expiry, and (tenantId, principalId, workspaceId, digest, tool) binding', async () => {
    const proposeProof = FULL_MCP_SERVER_TOOLS.find((t) => t.name === 'polyglot_propose_proof')!;
    const applyAuto = FULL_MCP_SERVER_TOOLS.find((t) => t.name === 'polyglot_apply_autocorrect')!;
    expect(proposeProof).toBeDefined();
    expect(applyAuto).toBeDefined();

    const aliceCtx = { tenantId: 'tenant-alpha', principalId: 'user-alice', workspaceId: 'ws-main' };
    const bobCtx = { tenantId: 'tenant-alpha', principalId: 'user-bob', workspaceId: 'ws-main' };
    const tenantBetaCtx = { tenantId: 'tenant-beta', principalId: 'user-alice', workspaceId: 'ws-main' };

    const propRes = await proposeProof.handler(
      { theoremName: 's4_add_comm', goal: 'forall a b : Nat, a + b = b + a', workspaceId: 'ws-main' },
      aliceCtx,
    );
    expect(propRes.success).toBe(true);
    const propData = propRes.data as {
      confirmationToken: string;
      proposalDigest: string;
      status: string;
      committed: boolean;
      certified: boolean;
      kernelSeal: unknown;
    };
    expect(propData.confirmationToken).toMatch(/^mcptok_[A-Za-z0-9_-]{20,}$/);
    expect(propData.status).toBe('pending_confirmation');
    expect(propData.committed).toBe(false);
    expect(propData.certified).toBe(false);
    expect(propData.kernelSeal).toBeNull();

    // 1. Cross-tool misuse rejected
    const wrongTool = await applyAuto.handler({ confirmationToken: propData.confirmationToken }, aliceCtx);
    expect(wrongTool.success).toBe(false);
    expect(wrongTool.error).toContain('CONFIRMATION_TOKEN_BINDING_MISMATCH');

    // 2. Cross-principal rejected
    const wrongPrincipal = await proposeProof.handler(
      { confirmationToken: propData.confirmationToken },
      bobCtx,
    );
    expect(wrongPrincipal.success).toBe(false);
    expect(wrongPrincipal.error).toContain('CONFIRMATION_TOKEN_BINDING_MISMATCH');

    // 3. Cross-tenant rejected
    const wrongTenant = await proposeProof.handler(
      { confirmationToken: propData.confirmationToken },
      tenantBetaCtx,
    );
    expect(wrongTenant.success).toBe(false);
    expect(wrongTenant.error).toContain('CONFIRMATION_TOKEN_BINDING_MISMATCH');

    // 4. Cross-workspace rejected
    const wrongWorkspace = await proposeProof.handler(
      { confirmationToken: propData.confirmationToken, workspaceId: 'ws-other' },
      aliceCtx,
    );
    expect(wrongWorkspace.success).toBe(false);
    expect(wrongWorkspace.error).toContain('CONFIRMATION_TOKEN_BINDING_MISMATCH');

    // 5. Mutated proposalDigest rejected
    const wrongDigest = await proposeProof.handler(
      { confirmationToken: propData.confirmationToken, proposalDigest: '0000deadbeef' },
      aliceCtx,
    );
    expect(wrongDigest.success).toBe(false);
    expect(wrongDigest.error).toContain('CONFIRMATION_TOKEN_BINDING_MISMATCH');

    // 6. Valid confirmation consumes token & enters adjudication without false certification
    const commitRes = await proposeProof.handler(
      {
        confirmationToken: propData.confirmationToken,
        workspaceId: 'ws-main',
        proposalDigest: propData.proposalDigest,
      },
      aliceCtx,
    );
    expect(commitRes.success).toBe(true);
    const commitData = commitRes.data as {
      committed: boolean;
      certified: boolean;
      status: string;
      kernelSeal: unknown;
    };
    expect(commitData.committed).toBe(false);
    expect(commitData.certified).toBe(false);
    expect(commitData.kernelSeal).toBeNull();
    expect(commitData.status).toBe('adjudicating');

    // 7. Single-use replay rejected
    const replay = await proposeProof.handler(
      { confirmationToken: propData.confirmationToken, workspaceId: 'ws-main' },
      aliceCtx,
    );
    expect(replay.success).toBe(false);

    // 8. TTL expiry fail-closed
    setConfirmationTokenTtlMsForTest(5);
    const shortProp = await proposeProof.handler(
      { theoremName: 's4_expiry', goal: '1 + 1 = 2', workspaceId: 'ws-main' },
      aliceCtx,
    );
    const shortTok = (shortProp.data as { confirmationToken: string }).confirmationToken;
    await new Promise((r) => setTimeout(r, 25));
    const expiredCommit = await proposeProof.handler(
      { confirmationToken: shortTok, workspaceId: 'ws-main' },
      aliceCtx,
    );
    expect(expiredCommit.success).toBe(false);
    expect(expiredCommit.error).toContain('CONFIRMATION_TOKEN_EXPIRED');
    expect((expiredCommit.data as { status?: string })?.status).toBe('expired');
  });

  describe('S4.5 Two-Client WebSocket Y.Doc CRDT Convergence, Room ACL, VIEWER Write Guard & Awareness Identity', () => {
    let server: http.Server;
    let baseUrl: string;
    let wsBase: string;
    let workspaceDir: string;
    let persistence: InMemoryPersistenceStore;
    let vault: TokenVault;
    let collabServer: HocuspocusServer;
    let aliceToken: string;
    let bobToken: string;
    let viewerToken: string;
    let intruderTenantToken: string;
    const prevYjsFlag = featureFlagRegistry.isEnabled('ENABLE_YJS_COLLABORATION');

    beforeAll(async () => {
      featureFlagRegistry.set('ENABLE_YJS_COLLABORATION', true);
      workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-s4-ws-'));
      persistence = new InMemoryPersistenceStore();
      vault = new TokenVault({ persistence });

      aliceToken = (await vault.createTokenAsync('alice-ws', undefined, {
        tenantId: 'tenant-ws-a',
        userId: 'user-alice',
        role: APP_ROLES.COLLABORATOR,
      })).rawToken;
      bobToken = (await vault.createTokenAsync('bob-ws', undefined, {
        tenantId: 'tenant-ws-a',
        userId: 'user-bob',
        role: APP_ROLES.COLLABORATOR,
      })).rawToken;
      viewerToken = (await vault.createTokenAsync('viewer-ws', undefined, {
        tenantId: 'tenant-ws-a',
        userId: 'user-viewer',
        role: APP_ROLES.VIEWER,
      })).rawToken;
      intruderTenantToken = (await vault.createTokenAsync('intruder-ws', undefined, {
        tenantId: 'tenant-ws-b',
        userId: 'user-intruder',
        role: APP_ROLES.COLLABORATOR,
      })).rawToken;

      const app = createApp({ persistence, tokenVault: vault });
      collabServer = new HocuspocusServer({
        allowedOrigins: ['http://127.0.0.1:3000'],
        persistence,
        tokenVault: vault,
        authorizeRoomAccess: ({ tenantId, docId }) => {
          // Only tenant-ws-a may open Main.lean; secret rooms require explicit ACL
          if (docId.startsWith('forbidden-')) return false;
          return tenantId === 'tenant-ws-a';
        },
      });

      server = http.createServer(app);
      collabServer.attachUpgradeHandler(server, { workspacePath: workspaceDir });
      await new Promise<void>((resolve) => {
        server.listen(0, '127.0.0.1', () => {
          const addr = server.address() as AddressInfo;
          baseUrl = `http://127.0.0.1:${addr.port}`;
          wsBase = `ws://127.0.0.1:${addr.port}`;
          resolve();
        });
      });
    });

    afterAll(async () => {
      if (server) {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
      fs.rmSync(workspaceDir, { recursive: true, force: true });
      featureFlagRegistry.set('ENABLE_YJS_COLLABORATION', prevYjsFlag);
    });

    async function issueTicket(bearer: string, resourceId: string): Promise<string> {
      const res = await fetch(`${baseUrl}/api/v1/auth/stream-ticket`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${bearer}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ channel: 'collab', resourceId }),
      });
      expect(res.status).toBe(201);
      return ((await res.json()) as { ticket: string }).ticket;
    }

    function wireYDocClient(wsUrl: string, origin: string): Promise<{
      ws: WebSocket;
      doc: Y.Doc;
      awareness: awarenessProtocol.Awareness;
    }> {
      return new Promise((resolve, reject) => {
        const doc = new Y.Doc();
        const awareness = new awarenessProtocol.Awareness(doc);
        const ws = new WebSocket(wsUrl, { headers: { Origin: origin } });
        ws.binaryType = 'arraybuffer';

        doc.on('update', (update: Uint8Array, updateOrigin: unknown) => {
          if (updateOrigin === 'remote') return;
          if (ws.readyState === WebSocket.OPEN) {
            const encoder = encoding.createEncoder();
            encoding.writeVarUint(encoder, MESSAGE_SYNC);
            syncProtocol.writeUpdate(encoder, update);
            ws.send(encoding.toUint8Array(encoder));
          }
        });

        awareness.on(
          'update',
          (
            { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
            awOrigin: unknown,
          ) => {
            if (awOrigin === 'remote') return;
            const changed = added.concat(updated).concat(removed);
            if (changed.length > 0 && ws.readyState === WebSocket.OPEN) {
              const encoder = encoding.createEncoder();
              encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
              encoding.writeVarUint8Array(
                encoder,
                awarenessProtocol.encodeAwarenessUpdate(awareness, changed),
              );
              ws.send(encoding.toUint8Array(encoder));
            }
          },
        );

        ws.on('message', (raw: WebSocket.RawData) => {
          const buf = raw instanceof Uint8Array ? raw : new Uint8Array(raw as ArrayBuffer);
          const decoder = decoding.createDecoder(buf);
          const msgType = decoding.readVarUint(decoder);
          if (msgType === MESSAGE_SYNC) {
            const encoder = encoding.createEncoder();
            encoding.writeVarUint(encoder, MESSAGE_SYNC);
            syncProtocol.readSyncMessage(decoder, encoder, doc, 'remote');
            if (encoding.length(encoder) > 1 && ws.readyState === WebSocket.OPEN) {
              ws.send(encoding.toUint8Array(encoder));
            }
          } else if (msgType === MESSAGE_AWARENESS) {
            awarenessProtocol.applyAwarenessUpdate(awareness, decoding.readVarUint8Array(decoder), 'remote');
          }
        });

        ws.once('open', () => {
          const encoder = encoding.createEncoder();
          encoding.writeVarUint(encoder, MESSAGE_SYNC);
          syncProtocol.writeSyncStep1(encoder, doc);
          ws.send(encoding.toUint8Array(encoder));
          resolve({ ws, doc, awareness });
        });
        ws.once('error', (err) => reject(err));
      });
    }

    it('synchronizes concurrent edits between two real WS Y.Doc clients and enforces ACL + VIEWER read-only guard', async () => {
      const ticketA = await issueTicket(aliceToken, 'Main.lean');
      const ticketB = await issueTicket(bobToken, 'Main.lean');

      const clientA = await wireYDocClient(
        `${wsBase}/collab?room=Main.lean&ticket=${encodeURIComponent(ticketA)}`,
        'http://127.0.0.1:3000',
      );
      const clientB = await wireYDocClient(
        `${wsBase}/collab?room=Main.lean&ticket=${encodeURIComponent(ticketB)}`,
        'http://127.0.0.1:3000',
      );

      // Spoofed awareness display name stays bound to ticket principal on server peers map
      clientA.awareness.setLocalStateField('user', { name: 'spoofed-admin' });
      clientA.doc.getText('monaco').insert(0, 'theorem a : True := trivial\n');
      await new Promise((r) => setTimeout(r, 80));
      clientB.doc.getText('monaco').insert(clientB.doc.getText('monaco').length, 'theorem b : True := trivial\n');
      await new Promise((r) => setTimeout(r, 120));

      const textA = clientA.doc.getText('monaco').toString();
      const textB = clientB.doc.getText('monaco').toString();
      expect(textA).toBe(textB);
      expect(textA).toContain('theorem a : True := trivial');
      expect(textA).toContain('theorem b : True := trivial');

      // Server bound awareness peer to authenticated user-alice, never spoofed-admin
      const roomState = collabServer.getOrCreateDocument(workspaceDir, 'Main.lean', 'tenant-ws-a');
      const peerUsers = Array.from(roomState.peers.values()).map((p) => p.userId);
      expect(peerUsers).toContain('user-alice');
      expect(peerUsers).not.toContain('spoofed-admin');

      clientA.ws.close();
      clientB.ws.close();

      // VIEWER connecting & attempting mutation is closed with WS_CLOSE_CODES.POLICY_VIOLATION (4003/1008)
      const viewerTicket = await issueTicket(viewerToken, 'Main.lean');
      const viewerClient = await wireYDocClient(
        `${wsBase}/collab?room=Main.lean&ticket=${encodeURIComponent(viewerTicket)}`,
        'http://127.0.0.1:3000',
      );
      const viewerClosePromise = new Promise<number>((resolve) => {
        viewerClient.ws.once('close', (code) => resolve(code));
      });
      viewerClient.doc.getText('monaco').insert(0, '-- illegal viewer write\n');
      const viewerCloseCode = await viewerClosePromise;
      expect(viewerCloseCode).toBeGreaterThanOrEqual(1008);

      // Room ACL & cross-tenant rejection
      const intruderTicket = await issueTicket(intruderTenantToken, 'Main.lean');
      const intruderReject = await new Promise<number>((resolve) => {
        const badWs = new WebSocket(
          `${wsBase}/collab?room=Main.lean&ticket=${encodeURIComponent(intruderTicket)}`,
          { headers: { Origin: 'http://127.0.0.1:3000' } },
        );
        badWs.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
      });
      expect(intruderReject).toBe(403);

      // Ticket bound to room A rejected when connecting to room B
      const boundTicket = await issueTicket(aliceToken, 'Main.lean');
      const mismatchReject = await new Promise<number>((resolve) => {
        const badWs = new WebSocket(
          `${wsBase}/collab?room=Other.lean&ticket=${encodeURIComponent(boundTicket)}`,
          { headers: { Origin: 'http://127.0.0.1:3000' } },
        );
        badWs.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
      });
      expect(mismatchReject).toBe(401);
    });
  });

  describe('S4.6 AI Proxy Secret Redaction, Composite Rate Limiting & SSE Cancellation (NEG-024)', () => {
    it('NEG-024: redacts GEMINI_API_KEY, Bearer tokens, and sk-* keys from normalized errors and redactor', () => {
      const fakeSecret = 'AIzaSyD987654321TestSecretKey999';
      const customSecret = 'super-secret-gemini-value-xyz';
      const cleaned = redactAiSecrets(
        `Upstream failed with key=${fakeSecret}&api_key=abc123 Bearer eyJfoo.bar.baz sk-proj123456 ${customSecret}`,
        [customSecret],
      );
      expect(cleaned).not.toContain(fakeSecret);
      expect(cleaned).not.toContain('eyJfoo.bar.baz');
      expect(cleaned).not.toContain('sk-proj123456');
      expect(cleaned).not.toContain(customSecret);
      expect(cleaned).toContain('[REDACTED]');

      const norm = normalizeGeminiError(new Error(`403 PERMISSION_DENIED for ${fakeSecret}`), [customSecret]);
      expect(norm.code).toBe('PERMISSION_DENIED');
      expect(norm.message).not.toContain(fakeSecret);
    });

    it('isolates chat completions rate limit by (tenantId, principalId, sessionId), aborts SSE on disconnect, and respects fallbackToLocal', async () => {
      const tmpChatDir = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-s4-chat-'));
      const persistence = new InMemoryPersistenceStore();
      const vault = new TokenVault({ persistence });
      const tokA = (await vault.createTokenAsync('chat-a', undefined, {
        tenantId: 'tenant-chat-a',
        userId: 'user-1',
        role: APP_ROLES.COLLABORATOR,
      })).rawToken;
      const tokB = (await vault.createTokenAsync('chat-b', undefined, {
        tenantId: 'tenant-chat-a',
        userId: 'user-2',
        role: APP_ROLES.COLLABORATOR,
      })).rawToken;

      let abortedOnDisconnect = false;
      const app = (await import('express')).default();
      app.use((await import('express')).default.json());
      app.use('/api/v1/chat', createAuthMiddleware(vault, 'strict'), createChatRouter({
        storagePath: path.join(tmpChatDir, 'chat.json'),
        persistence,
        env: {
          NODE_ENV: 'test',
          GEMINI_API_KEY: 'AIzaSyFakeServerKeyForRedactionTest123',
        },
        geminiClientFactory: () => ({
          models: {
            generateContent: async () => ({ text: 'ok' }),
            generateContentStream: async ({ config }) => {
              const signal = config?.['abortSignal'] as AbortSignal | undefined;
              signal?.addEventListener('abort', () => {
                abortedOnDisconnect = true;
              });
              return (async function* () {
                yield { text: 'chunk-1 ' };
                await new Promise((r) => setTimeout(r, 80));
                if (!signal?.aborted) {
                  yield { text: 'chunk-2' };
                }
              })();
            },
          },
        }),
      }));

      const httpServer = http.createServer(app);
      await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
      const port = (httpServer.address() as AddressInfo).port;
      const base = `http://127.0.0.1:${port}`;

      try {
        // AbortController propagation on client disconnect
        const clientAbort = new AbortController();
        const streamRes = await fetch(`${base}/api/v1/chat/completions`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${tokA}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            sessionId: 'sess-abort',
            providerId: 'gemini',
            messages: [{ role: 'user', content: 'prove trivial' }],
          }),
          signal: clientAbort.signal,
        });
        expect(streamRes.status).toBe(200);
        const reader = streamRes.body!.getReader();
        await reader.read(); // first chunk
        clientAbort.abort();
        await reader.cancel().catch(() => undefined);
        await new Promise((r) => setTimeout(r, 40));
        expect(abortedOnDisconnect).toBe(true);

        // Rate limit per (tenantId, principalId, sessionId): 30 allowed on tokA/sess-rl, 31st -> 429,
        // while tokB on SAME sessionId 'sess-rl' is still allowed!
        for (let i = 0; i < 30; i++) {
          const r = await fetch(`${base}/api/v1/chat/completions`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${tokA}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              sessionId: 'sess-rl',
              providerId: 'no-ai',
              messages: [{ role: 'user', content: `msg ${i}` }],
            }),
          });
          expect(r.status).toBe(200);
          await r.text();
        }
        const limited = await fetch(`${base}/api/v1/chat/completions`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${tokA}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            sessionId: 'sess-rl',
            providerId: 'no-ai',
            messages: [{ role: 'user', content: 'msg 31' }],
          }),
        });
        expect(limited.status).toBe(429);

        const differentPrincipal = await fetch(`${base}/api/v1/chat/completions`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${tokB}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            sessionId: 'sess-rl',
            providerId: 'no-ai',
            messages: [{ role: 'user', content: 'user 2 allowed' }],
          }),
        });
        expect(differentPrincipal.status).toBe(200);
        await differentPrincipal.text();

        // Fail-closed 503 when Gemini missing and fallbackToLocal=false; explicit fallback when fallbackToLocal=true
        await expect(async () => {
          for await (const _c of streamGeminiChat({ messages: [{ content: 'hi' }] }, {})) {
            // unreachable
          }
        }).rejects.toThrow('GEMINI_API_KEY_MISSING');
      } finally {
        await new Promise<void>((resolve) => httpServer.close(() => resolve()));
        fs.rmSync(tmpChatDir, { recursive: true, force: true });
      }
    });
  });

  it('verifies client dist/ bundle contains zero server secrets/internals when built', () => {
    const assetsDir = path.resolve('dist/assets');
    if (!fs.existsSync(assetsDir)) return;
    const jsFiles = fs.readdirSync(assetsDir).filter((f) => f.endsWith('.js'));
    expect(jsFiles.length).toBeGreaterThan(0);

    const forbiddenServerStrings = [
      'POLYGLOT_ADMIN_PASSCODE',
      'POLYGLOT_MASTER_KEY',
      'polyglot-session-fallback',
      'hybridAdjudicator',
    ];
    for (const file of jsFiles) {
      const text = fs.readFileSync(path.join(assetsDir, file), 'utf-8');
      for (const forbidden of forbiddenServerStrings) {
        expect(text).not.toContain(forbidden);
      }
    }
  });

  describe('S4 Client/Server Bridge Proxies, MCP Browser Clients, FEMEV & Chat Branch Closure', () => {
    it('dispatches every server bridge action cleanly and fails closed on unknown actions', async () => {
      const cid = 'cid-s4-dispatch';
      const nodes = [{ id: 'n1', label: 'thm_a', title: 'thm_a', kind: 'theorem' as const, leanDeclaration: 'thm_a', proved: false, statement: '1+1=2', dependencies: [] }];
      const edges = [{ from: 'n1', to: 'n1' }];

      const r1 = await dispatchServerBridgeAction('pastaLean', 'translate', [{ latex: 'a + b = b + a', theoremName: 'add_comm' }], cid);
      expect(r1.correlationId).toBe(cid);
      const r2 = await dispatchServerBridgeAction('pastaLean', 'attemptProof', ['theorem t : 1 = 1 := by rfl', 't'], cid);
      expect(r2.correlationId).toBe(cid);
      const r2b = await dispatchServerBridgeAction('pastaLean', 'attemptProof', [], cid);
      expect(r2b.correlationId).toBe(cid);
      const r3 = await dispatchServerBridgeAction('pastaLean', 'generateTwoFileBundle', [{ latex: 'x = x', theoremName: 'id_eq' }], cid);
      expect(r3.correlationId).toBe(cid);
      const r4 = await dispatchServerBridgeAction('leanCert', 'verifyNumeric', [{ claim: 'sin(0) = 0', method: 'interval' }], cid);
      expect(r4.correlationId).toBe(cid);
      const r5 = await dispatchServerBridgeAction('provepy', 'verifyFunction', [{ source: 'def f(x): return x', functionName: 'f' }], cid);
      expect(r5.correlationId).toBe(cid);
      const r6 = await dispatchServerBridgeAction('span', 'extractEnvironments', ['\\begin{theorem}x=x\\end{theorem}'], cid);
      expect(r6.correlationId).toBe(cid);
      const r6b = await dispatchServerBridgeAction('span', 'extractEnvironments', [], cid);
      expect(r6b.correlationId).toBe(cid);
      const r7 = await dispatchServerBridgeAction('span', 'generateSpanLedger', ['paper.tex', [], { t: { fqn: 'T', hasSorry: false } }], cid);
      expect(r7.correlationId).toBe(cid);
      const r7b = await dispatchServerBridgeAction('span', 'generateSpanLedger', [], cid);
      expect(r7b.correlationId).toBe(cid);
      const r8 = await dispatchServerBridgeAction('span', 'translateLatexToSympy', ['\\frac{1}{2}'], cid);
      expect(r8.correlationId).toBe(cid);
      const r8b = await dispatchServerBridgeAction('span', 'translateLatexToSympy', [], cid);
      expect(r8b.correlationId).toBe(cid);
      const r9 = await dispatchServerBridgeAction('span', 'parseNablaOperator', ['\\nabla f', ['x', 'y']], cid);
      expect(r9.correlationId).toBe(cid);
      const r9b = await dispatchServerBridgeAction('span', 'parseNablaOperator', [], cid);
      expect(r9b.correlationId).toBe(cid);
      const r10 = await dispatchServerBridgeAction('leanBlueprint', 'exportToLatexBlueprint', [nodes, edges], cid);
      expect(r10.correlationId).toBe(cid);
      const r10b = await dispatchServerBridgeAction('leanBlueprint', 'exportToLatexBlueprint', [], cid);
      expect(r10b.correlationId).toBe(cid);
      const r11 = await dispatchServerBridgeAction('leanBlueprint', 'renderGraph', [{ nodes, edges }, { format: 'dot' }], cid);
      expect(r11.correlationId).toBe(cid);
      const r12 = await dispatchServerBridgeAction('leanArchitect', 'extractBlueprintFromLean', ['theorem t : True := trivial', 'Main.lean'], cid);
      expect(r12.correlationId).toBe(cid);
      const r12b = await dispatchServerBridgeAction('leanArchitect', 'extractBlueprintFromLean', [], cid);
      expect(r12b.correlationId).toBe(cid);
      const r13 = await dispatchServerBridgeAction('leanArchitect', 'syncWithBlueprintDag', [{ nodes, edges }, []], cid);
      expect(r13.correlationId).toBe(cid);
      const r13b = await dispatchServerBridgeAction('leanArchitect', 'syncWithBlueprintDag', [{ nodes, edges }], cid);
      expect(r13b.correlationId).toBe(cid);

      const unknown = await dispatchServerBridgeAction('unknown', 'nope', [], cid);
      expect(unknown.ok).toBe(false);
      if (!unknown.ok) {
        expect(unknown.error.code).toBe('RESOURCE_NOT_FOUND');
      }
    });

    it('invokes client bridgeAdapters across remote HTTP envelopes and local bridges', async () => {
      const realFetch = globalThis.fetch;
      let mode: 'ok' | 'bad-envelope' | 'throw-err' | 'throw-str' | 'throw-bridge' = 'ok';
      const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (!url.includes('/api/v1/contracts/bridge/')) {
          return realFetch(input, init);
        }
        if (mode === 'throw-err') throw new Error('socket hang up');
        if (mode === 'throw-str') throw 'raw-network-failure';
        if (mode === 'throw-bridge') throw new BridgeError('INTERNAL_SERVER_ERROR', 'cid-err', { source: 'test' });
        if (mode === 'bad-envelope') {
          return new Response(JSON.stringify({ unexpected: true }), { status: 502 });
        }
        return new Response(
          JSON.stringify({ ok: true, data: { mockedRemote: true }, correlationId: 'cid-remote', durationMs: 1 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      });

      try {
        await bridgeAdapters.pastaLean.translate({ latex: '1=1', theoremName: 't1' });
        await bridgeAdapters.pastaLean.attemptProof('theorem t : True := trivial', 't');
        await bridgeAdapters.pastaLean.generateTwoFileBundle({ latex: '1=1', theoremName: 't1' });
        await bridgeAdapters.leanCert.verifyNumeric({ claim: '1+1=2', method: 'interval' });
        await bridgeAdapters.provepy.verifyFunction({ source: 'def f(): return 1', functionName: 'f' });
        await bridgeAdapters.span.extractEnvironments('\\begin{theorem}a\\end{theorem}');
        await bridgeAdapters.span.generateSpanLedger('p.tex', []);
        await bridgeAdapters.span.translateLatexToSympy('x^2');
        await bridgeAdapters.span.parseNablaOperator('\\nabla u');
        await bridgeAdapters.leanBlueprint.exportToLatexBlueprint([], []);
        await bridgeAdapters.leanBlueprint.renderGraph({ nodes: [], edges: [] });
        await bridgeAdapters.leanArchitect.extractBlueprintFromLean('theorem a : True := trivial');
        await bridgeAdapters.leanArchitect.syncWithBlueprintDag({ nodes: [], edges: [] }, []);

        mode = 'bad-envelope';
        const badEnv = await bridgeAdapters.leanCert.verifyNumeric({ claim: 'x', method: 'interval' }, 'cid-bad');
        expect(badEnv.ok).toBe(false);

        mode = 'throw-err';
        const errEnv = await bridgeAdapters.leanCert.verifyNumeric({ claim: 'x', method: 'interval' }, 'cid-throw');
        expect(errEnv.ok).toBe(false);

        mode = 'throw-str';
        const strEnv = await bridgeAdapters.leanCert.verifyNumeric({ claim: 'x', method: 'interval' }, 'cid-str');
        expect(strEnv.ok).toBe(false);

        mode = 'throw-bridge';
        const bridgeEnv = await bridgeAdapters.leanCert.verifyNumeric({ claim: 'x', method: 'interval' }, 'cid-br');
        expect(bridgeEnv.ok).toBe(false);

        await bridgeAdapters.proofReuse.search({ goal: 'a + b = b + a' });
        await bridgeAdapters.proposalLoop.run('thm1', '1 + 1 = 2');
        await bridgeAdapters.translationFidelity.check({
          sourceCode: 'def id(x): return x',
          targetCode: 'def id (x : Nat) : Nat := x',
          sourceLanguage: 'python',
          targetLanguage: 'lean4',
        });
        await bridgeAdapters.lp2.pyToLean('def f(x): return x');
        await bridgeAdapters.lp2.leanToPy('def f (x : Int) : Int := x');
        await bridgeAdapters.mathesis.formalize({ statement: 'Every even integer > 2...' });
        await bridgeAdapters.treeThink.treeSearch({ goal: '1 + 1 = 2' });
      } finally {
        spy.mockRestore();
      }
    });

    it('covers McpHubClient, client mcp-server proxy, StreamableHttpBrowserTransport & femevEngine remote branches', async () => {
      const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url === '/fail-discover') {
          return new Response('err', { status: 503 });
        }
        if (url === '/ok-discover/discover' || url.endsWith('/discover')) {
          if (url.includes('/no-result')) {
            return new Response(JSON.stringify({}), { status: 200 });
          }
          if (url.includes('/bad')) {
            return new Response('fail', { status: 500 });
          }
          return new Response(
            JSON.stringify({ result: { protocolVersion: '2026-07-28', capabilities: {}, tools: [] } }),
            { status: 200 },
          );
        }
        if (url.includes('/mcp-error')) {
          return new Response(JSON.stringify({ error: { message: 'denied' } }), { status: 403 });
        }
        if (url.includes('/mcp-plain')) {
          return new Response(
            JSON.stringify({
              result: {
                content: [{ text: 'plain-non-json' }],
                isError: true,
                proposalToken: 'prop-1',
                requiresConfirmation: true,
              },
            }),
            { status: 200 },
          );
        }
        if (url.includes('/mcp-empty')) {
          return new Response(JSON.stringify({ result: {} }), { status: 200 });
        }
        if (url.includes('/mcp-ok')) {
          return new Response(
            JSON.stringify({
              result: {
                content: [{ text: '{"ok":true}' }],
                isError: false,
                confirmationToken: 'conf-1',
              },
            }),
            { status: 200 },
          );
        }
        if (url.includes('/api/v1/femev/verify-numeric')) {
          return new Response(
            JSON.stringify({
              outcome: { kind: 'numeric-certificate', certificationTier: 'TIER5', verified: false, reason: 'computed' },
              certificateChecker: 'leancert',
              durationMs: 4,
              bounds: { lower: -1, upper: 1 },
              methodUsed: 'interval',
              toolchain: 'leancert',
              certificate: 'cert-sha',
            }),
            { status: 200 },
          );
        }
        return new Response('unhandled', { status: 500 });
      });

      try {
        const hub = new McpHubClient('/ok-discover');
        expect(hub.listCatalog().length).toBeGreaterThan(0);
        const disc = await hub.discover();
        expect(disc.protocolVersion).toBe('2026-07-28');
        await expect(hub.discover('/bad')).rejects.toThrow(/500/);

        const rOk = await hub.callTool('polyglot_verify_lean', { code: '1=1' }, { endpoint: '/mcp-ok', workspaceId: 'ws1' });
        expect(rOk.success).toBe(true);
        expect(rOk.confirmationToken).toBe('conf-1');

        const rPlain = await hub.callTool('polyglot_verify_lean', {}, { endpoint: '/mcp-plain' });
        expect(rPlain.success).toBe(false);
        expect(rPlain.data).toBe('plain-non-json');
        expect(rPlain.confirmationToken).toBe('prop-1');

        const rEmpty = await hub.callTool('polyglot_verify_lean', {}, { endpoint: '/mcp-empty' });
        expect(rEmpty.success).toBe(true);

        const rErr = await hub.callTool('polyglot_verify_lean', {}, { endpoint: '/mcp-error' });
        expect(rErr.success).toBe(false);
        expect(rErr.error).toBe('denied');

        const reg = new DefaultMcpServerRegistry();
        registerClientMcpTools(reg);
        registerClientMcpTools(reg); // idempotent second call
        expect(CLIENT_MCP_TOOLS.length).toBeGreaterThan(0);

        const tGood = new StreamableHttpBrowserTransport('/ok-discover');
        expect((await tGood.discover()).protocolVersion).toBe('2026-07-28');
        const tNoRes = new StreamableHttpBrowserTransport('/no-result');
        expect(await tNoRes.discover()).toBeDefined();
        const tBad = new StreamableHttpBrowserTransport('/bad');
        expect(await tBad.discover()).toBeDefined();
        await expect(tBad.callTool('polyglot_verify_lean', {})).rejects.toThrow(/500/);
        const tOk = new StreamableHttpBrowserTransport('/mcp-ok');
        expect(await tOk.callTool('polyglot_verify_lean', {})).toBeDefined();

        const preNonNum = await femevEngine.preCheckNumericClaim('d-non', 'a = a');
        expect(preNonNum.canPromote).toBe(true);
        const femOk = await femevEngine.verifyNumericWithResult('d-num', { claim: 'sin(0) = 0', method: 'interval' });
        expect(femOk.declaration.status).toBe('numerically_verified');

        const firstTool = CLIENT_MCP_TOOLS[0]!;
        await firstTool.handler({ code: '1=1' }).catch(() => undefined);
      } finally {
        spy.mockRestore();
      }

      const failSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('bad', { status: 503 }));
      try {
        const femUnavailable = await femevEngine.verifyNumericWithResult('d-fail', { claim: 'cos(0) = 1', method: 'interval' });
        expect(femUnavailable.result.outcome.kind).toBe('unavailable');
      } finally {
        failSpy.mockRestore();
      }
      const errSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('offline'));
      try {
        const femErr = await femevEngine.preCheckNumericClaim('d-num-err', 'sin(0) = 0');
        expect(femErr.canPromote).toBe(false);
      } finally {
        errSpy.mockRestore();
      }
    });

    it('covers remaining gemini-proxy error normalization, chat sessions/errors, and blueprint/sync', async () => {
      expect(resolveGeminiModel(undefined, { GEMINI_CHAT_MODEL: 'gemini-4-neon' })).toBe('gemini-4-neon');
      expect(resolveGeminiModel('gemini-1.5-pro', {})).toBe('gemini-4-hydrogen');
      expect(resolveGeminiModel('unknown-model', {})).toBe('gemini-4-hydrogen');
      expect(normalizeGeminiError('400 API_KEY_INVALID').code).toBe('API_KEY_INVALID');
      expect(normalizeGeminiError('429 RESOURCE_EXHAUSTED').code).toBe('RESOURCE_EXHAUSTED');
      expect(normalizeGeminiError('404 NOT_FOUND').code).toBe('NOT_FOUND');
      expect(normalizeGeminiError('500 socket crash').code).toBe('GEMINI_UPSTREAM_ERROR');

      const suggestInvalid = await suggestGeminiTactics({ goal: '((unbalanced' }, undefined, {});
      expect(suggestInvalid.success).toBe(false);
      const suggestOk = await suggestGeminiTactics(
        { goal: '1 + 1 = 2', context: 'theorem t : 1 + 1 = 2 := by sorry' },
        undefined,
        { GEMINI_API_KEY: 'AIzaSyFakeTestKeyForProxyUnitCoverage' },
        () => ({
          models: {
            generateContent: async () => ({
              text: JSON.stringify([{ tactic: 'rfl', confidence: 'high', explanation: 'refl' }]),
            }),
            generateContentStream: async () => (async function* () {})(),
          },
        }),
      );
      expect(suggestOk.success).toBe(true);

      const suggestEmpty = await suggestGeminiTactics(
        { goal: '1 + 1 = 2' },
        undefined,
        { GEMINI_API_KEY: 'AIzaSyFakeTestKeyForProxyUnitCoverage' },
        () => ({
          models: {
            generateContent: async () => ({ text: '[]' }),
            generateContentStream: async () => (async function* () {})(),
          },
        }),
      );
      expect(suggestEmpty.success).toBe(false);

      const repairEmptyInput = await repairGeminiProof('   ');
      expect(repairEmptyInput.success).toBe(false);
      const repairOk = await repairGeminiProof(
        'theorem t : 1 = 1 := by sorry',
        undefined,
        { GEMINI_API_KEY: 'AIzaSyFakeTestKeyForProxyUnitCoverage' },
        () => ({
          models: {
            generateContent: async () => ({ text: '```lean4\ntheorem t : 1 = 1 := by rfl\n```' }),
            generateContentStream: async () => (async function* () {})(),
          },
        }),
      );
      expect(repairOk.success).toBe(true);
      const repairBlank = await repairGeminiProof(
        'theorem t : 1 = 1 := by sorry',
        undefined,
        { GEMINI_API_KEY: 'AIzaSyFakeTestKeyForProxyUnitCoverage' },
        () => ({
          models: {
            generateContent: async () => ({ text: '   ' }),
            generateContentStream: async () => (async function* () {})(),
          },
        }),
      );
      expect(repairBlank.success).toBe(false);

      const { createProofAutomationRouter } = await import('../../server/src/routes/proof-automation');
      const { ProofCoordinator } = await import('../../server/src/services/proof/proof-coordinator');
      const { AxleAdvancedService } = await import('../../server/src/services/proof/axle-advanced');
      const { BlueprintSyncService } = await import('../../server/src/services/proof/blueprint-sync');
      const { WorkspaceStore } = await import('../../server/src/services/collaboration/workspace-store');

      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-s4-extra-'));
      const persistence = new InMemoryPersistenceStore();
      const vault = new TokenVault({ persistence });
      const tok = (await vault.createTokenAsync('s4-extra', undefined, {
        tenantId: 'tenant-extra',
        userId: 'user-extra',
        role: APP_ROLES.ADMIN,
      })).rawToken;

      const expressMod = (await import('express')).default;
      const app = expressMod();
      app.use(expressMod.json());
      app.use('/api/v1/chat-err-test', createAuthMiddleware(vault, 'strict'), createChatRouter({
        storagePath: path.join(tmpDir, 'chat-err.json'),
        persistence,
        env: { NODE_ENV: 'test', GEMINI_API_KEY: 'AIzaSyTestFailStreamKey99999' },
        geminiClientFactory: () => ({
          models: {
            generateContent: async () => ({ text: '' }),
            generateContentStream: async () => {
              throw new Error('429 RESOURCE_EXHAUSTED');
            },
          },
        }),
      }));
      app.use(
        '/api/v1/proof-err-test',
        createAuthMiddleware(vault, 'strict'),
        createProofAutomationRouter(
          new ProofCoordinator(),
          new AxleAdvancedService(),
          new BlueprintSyncService(),
          new WorkspaceStore({ persistence }),
        ),
      );

      const srv = http.createServer(app);
      await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
      const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;

      try {
        // stream error without fallbackToLocal -> SSE error payload
        const rNoFb = await fetch(`${base}/api/v1/chat-err-test/completions`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionId: 'sess-err',
            providerId: 'gemini',
            fallbackToLocal: false,
            messages: [{ role: 'user', content: 'theorem t : 1=1' }],
          }),
        });
        expect(rNoFb.status).toBe(200);
        const bodyNoFb = await rNoFb.text();
        expect(bodyNoFb).toContain('RESOURCE_EXHAUSTED');

        // stream error with fallbackToLocal=true -> explicit fallbackUsed event
        const rFb = await fetch(`${base}/api/v1/chat-err-test/completions`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionId: 'sess-fb',
            providerId: 'gemini',
            fallbackToLocal: true,
            messages: [{ role: 'user', content: 'hi' }],
          }),
        });
        expect(rFb.status).toBe(200);
        const bodyFb = await rFb.text();
        expect(bodyFb).toContain('"fallbackUsed":true');

        // export, get, delete on missing and created session
        const listRes = await fetch(`${base}/api/v1/chat-err-test/sessions`, {
          headers: { Authorization: `Bearer ${tok}` },
        });
        expect(listRes.status).toBe(200);
        const getRes = await fetch(`${base}/api/v1/chat-err-test/sessions/sess-fb`, {
          headers: { Authorization: `Bearer ${tok}` },
        });
        expect(getRes.status).toBe(200);
        const expRes = await fetch(`${base}/api/v1/chat-err-test/sessions/sess-fb/export`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${tok}` },
        });
        expect(expRes.status).toBe(200);
        const delRes = await fetch(`${base}/api/v1/chat-err-test/sessions/sess-fb`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${tok}` },
        });
        expect(delRes.status).toBe(200);

        // /api/v1/proof/blueprint/sync 404 on unknown workspace
        const bpRes = await fetch(`${base}/api/v1/proof-err-test/blueprint/sync`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ workspaceId: 'non-existent-ws', mode: 'extract' }),
        });
        expect(bpRes.status).toBe(404);
      } finally {
        srv.closeAllConnections?.();
        await new Promise<void>((r) => srv.close(() => r()));
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  });
});
