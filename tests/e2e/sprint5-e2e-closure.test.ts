import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import supertest from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../server/src/app';
import { createChatRouter } from '../../server/src/routes/chat';
import { createAiRouter } from '../../server/src/routes/ai';
import { createSettingsRouter } from '../../server/src/routes/settings';
import { centralErrorHandler } from '../../server/src/middleware/error-handler';
import {
  DEFAULT_GEMINI_MODEL,
  normalizeGeminiError,
  repairGeminiProof,
  resolveGeminiModel,
  suggestGeminiTactics,
  type GeminiClientFactory,
} from '../../server/src/services/ai/gemini-proxy';
import { aiProviderRegistry } from '../../server/src/services/ai/ai-provider';
import { tokenVault } from '../../server/src/services/auth/token-vault';
import { assertProductionSecurityPosture } from '../../server/src/config/security-posture';
import { APP_ROLES } from '../../shared/auth/roles';
import { DEFAULT_SETTINGS, SETTINGS_MASKED_SECRET_PLACEHOLDER } from '../../shared/settings/settings-types';
import {
  authorizedFetch,
  getSessionBearerToken,
  registerUnauthorizedHandler,
  setSessionBearerToken,
} from '../../src/services/auth/api-client';
import { ProofAutomationClient } from '../../src/services/proof/proof-automation-client';
import { BlueprintWorkspaceClient } from '../../src/services/collaboration/blueprint-workspace-client';

describe('Sprint 5 E2E Closure: Auth Gate, Server Gemini Proxy, Persistence & Production Security', () => {
  let tmpDir: string;
  let adminToken: string;
  let adminTokenId: string;
  const tokensPath = path.resolve('data/tokens.json');
  let prevTokensContent: string | null = null;
  let prevGeminiKey: string | undefined;
  let prevSettingsKey: string | undefined;

  beforeAll(() => {
    prevTokensContent = fs.existsSync(tokensPath) ? fs.readFileSync(tokensPath, 'utf8') : null;
    prevGeminiKey = process.env['GEMINI_API_KEY'];
    prevSettingsKey = process.env['POLYGLOT_SETTINGS_ENCRYPTION_KEY'];
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-sprint5-e2e-'));

    const tok = tokenVault.createToken('Sprint 5 Admin', undefined, {
      userId: 'sprint5-admin',
      role: APP_ROLES.ADMIN,
      expiresInMs: 3600_000,
    });
    adminToken = tok.rawToken;
    adminTokenId = tok.id;
  });

  afterAll(() => {
    setSessionBearerToken(null);
    tokenVault.revokeToken(adminTokenId);
    if (prevGeminiKey === undefined) delete process.env['GEMINI_API_KEY'];
    else process.env['GEMINI_API_KEY'] = prevGeminiKey;
    if (prevSettingsKey === undefined) delete process.env['POLYGLOT_SETTINGS_ENCRYPTION_KEY'];
    else process.env['POLYGLOT_SETTINGS_ENCRYPTION_KEY'] = prevSettingsKey;
    if (prevTokensContent !== null) {
      fs.writeFileSync(tokensPath, prevTokensContent, 'utf8');
    } else if (fs.existsSync(tokensPath)) {
      fs.rmSync(tokensPath, { force: true });
    }
    if (fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  beforeEach(() => {
    setSessionBearerToken(null);
    vi.restoreAllMocks();
  });

  it('1. enforces HTTP 401 gate on protected endpoints and routes authorizedFetch + 401 handler cleanly', async () => {
    const app = createApp({
      settingsStoragePath: path.join(tmpDir, 'auth-settings.json'),
      chatStoragePath: path.join(tmpDir, 'auth-chat.json'),
    });

    const unauthEndpoints: Array<{ method: 'get' | 'post'; path: string; body?: Record<string, unknown> }> = [
      { method: 'post', path: '/api/v1/chat/completions', body: { messages: [{ content: 'hi' }] } },
      { method: 'get', path: '/api/v1/workspaces' },
      { method: 'post', path: '/api/v1/proof/duper', body: { theoremName: 't', fileContent: 'theorem t : True := trivial' } },
      { method: 'post', path: '/api/v1/interact/lean-step', body: { code: 'theorem t : True := trivial' } },
      { method: 'post', path: '/api/v1/auth/github/device/code', body: {} },
    ];

    for (const ep of unauthEndpoints) {
      const res =
        ep.method === 'get'
          ? await supertest(app).get(ep.path)
          : await supertest(app).post(ep.path).send(ep.body ?? {});
      expect(res.status).toBe(401);
    }

    // authorizedFetch injects Bearer token, clears it & notifies subscribers on 401
    const onUnauth = vi.fn();
    const unsub = registerUnauthorizedHandler(onUnauth);
    const seenAuthHeaders: Array<string | null> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const hdrs = new Headers(init?.headers);
        seenAuthHeaders.push(hdrs.get('Authorization'));
        if (seenAuthHeaders.length === 1) {
          return new Response(JSON.stringify({ workspaces: [] }), { status: 200 });
        }
        return new Response(JSON.stringify({ detail: 'expired' }), { status: 401 });
      }),
    );

    setSessionBearerToken(adminToken);
    const wsClient = new BlueprintWorkspaceClient();
    const list = await wsClient.fetchWorkspaces();
    expect(list).toEqual([]);
    expect(seenAuthHeaders[0]).toBe(`Bearer ${adminToken}`);

    const proofClient = new ProofAutomationClient();
    await expect(
      proofClient.autoProve({ theoremName: 't', goal: 'True', fileContent: 'theorem t : True := trivial' }),
    ).rejects.toThrow(/401|expired|failed/i);
    expect(seenAuthHeaders[1]).toBe(`Bearer ${adminToken}`);
    expect(getSessionBearerToken()).toBeNull();
    expect(onUnauth).toHaveBeenCalledTimes(1);

    // 401 when token was already null still notifies unauthorized listener
    const res401 = await authorizedFetch('/api/v1/workspaces');
    expect(res401.status).toBe(401);
    expect(onUnauth).toHaveBeenCalledTimes(2);
    unsub();
  });

  it('2. streams real Gemini SSE responses and persists chat history across router restarts', async () => {
    const chatPath = path.join(tmpDir, 'chat-sessions.json');
    const capturedModels: string[] = [];

    const mockFactory: GeminiClientFactory = () => ({
      models: {
        async generateContent() {
          return { text: 'theorem t : True := by trivial' };
        },
        async generateContentStream(params) {
          capturedModels.push(params.model);
          return (async function* () {
            yield { text: 'Try ' };
            yield { text: '`omega`' };
          })();
        },
      },
    });

    const app = express();
    app.use(express.json());
    app.use(
      '/api/v1/chat',
      createChatRouter({
        storagePath: chatPath,
        geminiClientFactory: mockFactory,
        env: { GEMINI_API_KEY: 'AIzaFakeMockKeyForTests12345' } as NodeJS.ProcessEnv,
      }),
    );
    app.use(centralErrorHandler);

    const providersRes = await supertest(app).get('/api/v1/chat/providers');
    expect(providersRes.status).toBe(200);
    expect(providersRes.body.geminiConfigured).toBe(true);
    expect(providersRes.body.defaultGeminiModel).toBe(DEFAULT_GEMINI_MODEL);

    // Legacy model ID auto-migrates to Gemini 4 default
    const sseRes = await supertest(app)
      .post('/api/v1/chat/completions')
      .send({
        sessionId: 'sess-e2e-1',
        providerId: 'gemini',
        modelId: 'gemini-2.5-flash',
        messages: [{ role: 'user', content: 'Prove n + m = m + n' }],
      });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers['content-type']).toContain('text/event-stream');
    expect(sseRes.text).toContain('"text":"Try "');
    expect(sseRes.text).toContain('"text":"`omega`"');
    expect(sseRes.text).toContain('data: [DONE]');
    expect(capturedModels[0]).toBe(DEFAULT_GEMINI_MODEL);

    // Restart with a fresh router reading the same chatStoragePath
    const appRestarted = express();
    appRestarted.use(express.json());
    appRestarted.use('/api/v1/chat', createChatRouter({ storagePath: chatPath }));
    appRestarted.use(centralErrorHandler);

    const sessionsRes = await supertest(appRestarted).get('/api/v1/chat/sessions');
    expect(sessionsRes.status).toBe(200);
    expect(sessionsRes.body.sessions).toHaveLength(1);
    expect(sessionsRes.body.sessions[0].messages).toHaveLength(2);
    expect(sessionsRes.body.sessions[0].messages[1].content).toBe('Try `omega`');

    const getRes = await supertest(appRestarted).get('/api/v1/chat/sessions/sess-e2e-1');
    expect(getRes.status).toBe(200);
    expect(getRes.body.session.id).toBe('sess-e2e-1');

    const exportRes = await supertest(appRestarted).post('/api/v1/chat/sessions/sess-e2e-1/export');
    expect(exportRes.status).toBe(200);
    expect(exportRes.text).toContain('Try `omega`');

    const delRes = await supertest(appRestarted).delete('/api/v1/chat/sessions/sess-e2e-1');
    expect(delRes.status).toBe(200);

    const afterDel = await supertest(appRestarted).get('/api/v1/chat/sessions');
    expect(afterDel.body.sessions).toHaveLength(0);
  });

  it('3. fails closed on missing GEMINI_API_KEY unless fallbackToLocal=true is requested', async () => {
    const app = express();
    app.use(express.json());
    app.use(
      '/api/v1/chat',
      createChatRouter({
        storagePath: path.join(tmpDir, 'chat-fallback.json'),
        env: {} as NodeJS.ProcessEnv,
      }),
    );
    app.use(centralErrorHandler);

    const strictRes = await supertest(app)
      .post('/api/v1/chat/completions')
      .send({
        sessionId: 'sess-strict',
        providerId: 'gemini',
        messages: [{ role: 'user', content: 'Prove True' }],
      });
    expect(strictRes.status).toBe(503);
    expect(strictRes.body.error).toBe('GEMINI_API_KEY_MISSING');

    const fallbackRes = await supertest(app)
      .post('/api/v1/chat/completions')
      .send({
        sessionId: 'sess-fallback',
        providerId: 'gemini',
        fallbackToLocal: true,
        messages: [{ role: 'user', content: 'Prove True' }],
      });
    expect(fallbackRes.status).toBe(200);
    expect(fallbackRes.text).toContain('[Local Deterministic Fallback');
    expect(fallbackRes.text).toContain('"fallbackUsed":true');
  });

  it('4. suggests/repairs via Gemini proxy, maps errors safely without leaking keys, and handles AI route fallback', async () => {
    expect(resolveGeminiModel('gemini-2.0-flash', {})).toBe('gemini-4-hydrogen');
    expect(resolveGeminiModel('gemini-3.5-flash-lite', {})).toBe('gemini-3.5-flash-lite');

    const leaked = normalizeGeminiError(new Error('429 RESOURCE_EXHAUSTED for AIzaSySecretKey9999999'));
    expect(leaked.code).toBe('RESOURCE_EXHAUSTED');
    expect(leaked.httpStatus).toBe(429);
    expect(leaked.message).not.toContain('AIzaSySecretKey');

    const mockFactory: GeminiClientFactory = () => ({
      models: {
        async generateContent(params) {
          if (params.contents.includes('Lean 4 Goal:')) {
            return {
              text: JSON.stringify([
                { tactic: 'omega', confidence: 'high', explanation: 'Closes linear Nat goal' },
              ]),
            };
          }
          return { text: '```lean4\ntheorem t : True := by trivial\n```' };
        },
        async generateContentStream() {
          throw new Error('not used');
        },
      },
    });

    const tactics = await suggestGeminiTactics(
      { goal: 'n + m = m + n' },
      'gemini-4-hydrogen',
      { GEMINI_API_KEY: 'AIzaValidMockKey12345' } as NodeJS.ProcessEnv,
      mockFactory,
    );
    expect(tactics.success).toBe(true);
    if (tactics.success) {
      expect(tactics.data[0]?.tactic).toBe('omega');
      expect(tactics.data[0]?.provider).toBe('gemini');
    }

    const repaired = await repairGeminiProof(
      'theorem t : True := by sorry',
      'gemini-4-hydrogen',
      { GEMINI_API_KEY: 'AIzaValidMockKey12345' } as NodeJS.ProcessEnv,
      mockFactory,
    );
    expect(repaired.success).toBe(true);
    if (repaired.success) {
      expect(repaired.data).toBe('theorem t : True := by trivial');
    }

    // AI router with fallbackToLocal=true when key is missing vs strict 503
    delete process.env['GEMINI_API_KEY'];
    const aiApp = express();
    aiApp.use(express.json());
    aiApp.use('/api/v1/ai', createAiRouter());
    aiApp.use(centralErrorHandler);

    const strictSuggest = await supertest(aiApp)
      .post('/api/v1/ai/suggest')
      .send({ goal: 'n + 0 = n', provider: 'gemini' });
    expect(strictSuggest.status).toBe(503);

    const fallbackSuggest = await supertest(aiApp)
      .post('/api/v1/ai/suggest')
      .send({ goal: 'n + 0 = n', provider: 'gemini', fallbackToLocal: true });
    expect(fallbackSuggest.status).toBe(200);
    expect(fallbackSuggest.body.fallbackUsed).toBe(true);
    expect(fallbackSuggest.body.provider).toBe('no-ai');

    const leanstralRepair = await supertest(aiApp)
      .post('/api/v1/ai/repair')
      .send({ brokenProof: 'theorem t : True := by sorry', provider: 'leanstral' });
    expect(leanstralRepair.status).toBe(501);
    expect(aiProviderRegistry.get('gemini')?.id).toBe('gemini');
  });

  it('5. creates persistent 0o600 settings keyfile across restarts in dev and fails closed in production', async () => {
    delete process.env['POLYGLOT_SETTINGS_ENCRYPTION_KEY'];
    const settingsDir = path.join(tmpDir, 'settings-store');
    const settingsFile = path.join(settingsDir, 'settings.json');
    const keyFile = path.join(settingsDir, '.settings.key');

    const makeAuthedSettingsApp = () => {
      const app = express();
      app.use(express.json());
      app.use((req, _res, next) => {
        (req as unknown as { auth?: unknown; userRole?: string }).auth = {
          authenticated: true,
          userId: 'admin',
          role: APP_ROLES.ADMIN,
        };
        (req as unknown as { userRole?: string }).userRole = APP_ROLES.ADMIN;
        next();
      });
      app.use('/api/v1/settings', createSettingsRouter(settingsFile));
      app.use(centralErrorHandler);
      return app;
    };

    const app1 = makeAuthedSettingsApp();
    const updatedPayload = {
      ...DEFAULT_SETTINGS,
      appearance: { ...DEFAULT_SETTINGS.appearance, workspaceMode: 'lab' as const },
      providers: {
        ...DEFAULT_SETTINGS.providers,
        openai: {
          ...DEFAULT_SETTINGS.providers.openai!,
          enabled: true,
          defaultModel: 'gpt-4o',
          apiKey: 'sk-test-persistent-key',
        },
      },
    };
    const putRes = await supertest(app1).put('/api/v1/settings').send(updatedPayload);
    expect(putRes.status).toBe(200);
    expect(fs.existsSync(keyFile)).toBe(true);
    const mode = fs.statSync(keyFile).mode & 0o777;
    expect(mode).toBe(0o600);

    // Second router instance without env key decrypts cleanly using .settings.key on disk
    const app2 = makeAuthedSettingsApp();
    const getRes = await supertest(app2).get('/api/v1/settings');
    expect(getRes.status).toBe(200);
    expect(getRes.body.settings.appearance.workspaceMode).toBe('lab');
    expect(getRes.body.settings.providers.openai.apiKey).toBe(SETTINGS_MASKED_SECRET_PLACEHOLDER);

    // Strict fail-closed checks in production
    expect(() => assertProductionSecurityPosture({ NODE_ENV: 'test' })).not.toThrow();

    expect(() =>
      assertProductionSecurityPosture({
        NODE_ENV: 'production',
        POLYGLOT_PROVENANCE_SECRET: 'a'.repeat(40),
        ALLOW_CI_BYPASS: 'true',
      }),
    ).toThrow(/ALLOW_CI_BYPASS/);

    expect(() =>
      assertProductionSecurityPosture({
        NODE_ENV: 'production',
        POLYGLOT_PROVENANCE_SECRET: 'a'.repeat(40),
        KIMINA_MODE: 'simulator',
      }),
    ).toThrow(/KIMINA_MODE=real/);

    expect(() =>
      assertProductionSecurityPosture({
        NODE_ENV: 'production',
        POLYGLOT_PROVENANCE_SECRET: 'a'.repeat(40),
        KIMINA_MODE: 'real',
        KIMINA_AUTH_TOKEN: 'kimina-tok',
        LEAN_RUNNER_MODE: 'simulator',
      }),
    ).toThrow(/LEAN_RUNNER_MODE=real/);

    expect(() =>
      assertProductionSecurityPosture({
        NODE_ENV: 'production',
        POLYGLOT_PROVENANCE_SECRET: 'a'.repeat(40),
        KIMINA_MODE: 'real',
        KIMINA_AUTH_TOKEN: 'kimina-tok',
        LEAN_RUNNER_MODE: 'real',
        LEAN_RUNNER_AUTH_TOKEN: 'runner-tok',
      }),
    ).toThrow(/POLYGLOT_SETTINGS_ENCRYPTION_KEY/);

    expect(() =>
      assertProductionSecurityPosture({
        NODE_ENV: 'production',
        POLYGLOT_PROVENANCE_SECRET: 'a'.repeat(40),
        KIMINA_MODE: 'real',
        KIMINA_AUTH_TOKEN: 'kimina-tok',
        LEAN_RUNNER_MODE: 'real',
        LEAN_RUNNER_AUTH_TOKEN: 'runner-tok',
        POLYGLOT_SETTINGS_ENCRYPTION_KEY: 'b'.repeat(40),
      }),
    ).not.toThrow();
  });

  it('6. exercises full gemini-proxy error mappings, empty responses, stream fallback, and AI repair fallback branches', async () => {
    const { createGeminiClient, isGeminiConfigured, streamGeminiChat } = await import(
      '../../server/src/services/ai/gemini-proxy'
    );

    expect(isGeminiConfigured({})).toBe(false);
    expect(isGeminiConfigured({ GEMINI_API_KEY: 'MY_GEMINI_API_KEY' })).toBe(false);
    expect(isGeminiConfigured({ GEMINI_API_KEY: 'AIzaRealKeyValue' })).toBe(true);
    expect(resolveGeminiModel(undefined, { GEMINI_CHAT_MODEL: 'gemini-4-neon' })).toBe('gemini-4-neon');
    expect(resolveGeminiModel('custom-unlisted', {})).toBe('gemini-4-hydrogen');
    expect(createGeminiClient('AIzaUnitClientOnly')).toBeDefined();

    expect(normalizeGeminiError(new Error('PERMISSION_DENIED 403')).httpStatus).toBe(403);
    expect(normalizeGeminiError(new Error('API_KEY_INVALID')).httpStatus).toBe(400);
    expect(normalizeGeminiError(new Error('NOT_FOUND 404')).httpStatus).toBe(404);
    expect(normalizeGeminiError('upstream socket reset').httpStatus).toBe(502);

    // Invalid goal & empty proof guards
    const badGoal = await suggestGeminiTactics({ goal: '' });
    expect(badGoal.success).toBe(false);
    const badProof = await repairGeminiProof('   ');
    expect(badProof.success).toBe(false);

    // Empty / malformed upstream responses & exceptions
    const emptyFactory: GeminiClientFactory = () => ({
      models: {
        async generateContent(params) {
          if (params.contents.includes('Lean 4 Goal:')) {
            return { text: '[]' };
          }
          return { text: '   ' };
        },
        async generateContentStream() {
          throw new Error('403 PERMISSION_DENIED');
        },
      },
    });
    const emptySuggest = await suggestGeminiTactics(
      { goal: 'n + 0 = n', context: 'open Nat' },
      'gemini-4-hydrogen',
      { GEMINI_API_KEY: 'AIzaTestKey' } as NodeJS.ProcessEnv,
      emptyFactory,
    );
    expect(emptySuggest.success).toBe(false);

    const emptyRepair = await repairGeminiProof(
      'theorem t : True := by sorry',
      'gemini-4-hydrogen',
      { GEMINI_API_KEY: 'AIzaTestKey' } as NodeJS.ProcessEnv,
      emptyFactory,
    );
    expect(emptyRepair.success).toBe(false);

    const throwingFactory: GeminiClientFactory = () => ({
      models: {
        async generateContent() {
          throw new Error('429 RESOURCE_EXHAUSTED');
        },
        async generateContentStream() {
          return (async function* () {
            yield { text: '' };
            yield { text: 'hello' };
          })();
        },
      },
    });
    const errSuggest = await suggestGeminiTactics(
      { goal: 'True' },
      undefined,
      { GEMINI_API_KEY: 'AIzaTestKey' } as NodeJS.ProcessEnv,
      throwingFactory,
    );
    expect(errSuggest.success).toBe(false);
    const errRepair = await repairGeminiProof(
      'theorem t : True := by sorry',
      undefined,
      { GEMINI_API_KEY: 'AIzaTestKey' } as NodeJS.ProcessEnv,
      throwingFactory,
    );
    expect(errRepair.success).toBe(false);

    // streamGeminiChat with activeFile + empty chunk skip
    const streamedChunks: string[] = [];
    for await (const ch of streamGeminiChat(
      {
        messages: [{ role: 'user', content: 'Explain' }],
        activeFile: { path: 'Main.lean', content: 'theorem t : True := trivial' },
        systemPrompt: 'Custom prompt',
      },
      { GEMINI_API_KEY: 'AIzaTestKey' } as NodeJS.ProcessEnv,
      throwingFactory,
    )) {
      streamedChunks.push(ch);
    }
    expect(streamedChunks).toEqual(['hello']);

    // Chat router upstream SSE failure vs fallbackToLocal
    const sseFailApp = express();
    sseFailApp.use(express.json());
    sseFailApp.use(
      '/api/v1/chat',
      createChatRouter({
        storagePath: path.join(tmpDir, 'chat-upstream-err.json'),
        geminiClientFactory: emptyFactory,
        env: { GEMINI_API_KEY: 'AIzaTestKey' } as NodeJS.ProcessEnv,
      }),
    );
    sseFailApp.use(centralErrorHandler);

    const sseStrictErr = await supertest(sseFailApp)
      .post('/api/v1/chat/completions')
      .send({ sessionId: 'err-s1', providerId: 'gemini', messages: [{ role: 'user', content: 'hi' }] });
    expect(sseStrictErr.status).toBe(200);
    expect(sseStrictErr.text).toContain('"code":"PERMISSION_DENIED"');

    const sseFallbackOk = await supertest(sseFailApp)
      .post('/api/v1/chat/completions')
      .send({
        sessionId: 'err-s2',
        providerId: 'gemini',
        fallbackToLocal: true,
        messages: [{ role: 'user', content: 'explain theorem a : True' }],
      });
    expect(sseFallbackOk.status).toBe(200);
    expect(sseFallbackOk.text).toContain('"fallbackUsed":true');

    // AI routes error status mappings & /repair fallbackToLocal
    const geminiProv = aiProviderRegistry.get('gemini')!;
    const aiApp = express();
    aiApp.use(express.json());
    aiApp.use('/api/v1/ai', createAiRouter());
    aiApp.use(centralErrorHandler);

    vi.spyOn(geminiProv, 'suggest').mockResolvedValueOnce({
      success: false,
      error: { code: 'PERMISSION_DENIED', message: 'Denied', details: 'PERMISSION_DENIED' },
    });
    expect(
      (await supertest(aiApp).post('/api/v1/ai/suggest').send({ goal: 'True', provider: 'gemini' })).status,
    ).toBe(403);

    vi.spyOn(geminiProv, 'suggest').mockResolvedValueOnce({
      success: false,
      error: { code: 'RATE_LIMITED', message: 'Quota', details: 'RESOURCE_EXHAUSTED' },
    });
    expect(
      (await supertest(aiApp).post('/api/v1/ai/suggest').send({ goal: 'True', provider: 'gemini' })).status,
    ).toBe(429);

    vi.spyOn(geminiProv, 'suggest').mockResolvedValueOnce({
      success: false,
      error: { code: 'NETWORK_ERROR', message: 'Upstream', details: 'GEMINI_UPSTREAM_ERROR' },
    });
    expect(
      (await supertest(aiApp).post('/api/v1/ai/suggest').send({ goal: 'True', provider: 'gemini' })).status,
    ).toBe(502);

    vi.spyOn(geminiProv, 'repair')!.mockResolvedValueOnce({
      success: false,
      error: { code: 'NETWORK_ERROR', message: 'Missing key', details: 'GEMINI_API_KEY_MISSING' },
    });
    const repairFallback = await supertest(aiApp)
      .post('/api/v1/ai/repair')
      .send({ brokenProof: 'theorem t : True := by sorry', provider: 'gemini', fallbackToLocal: true });
    expect(repairFallback.status).toBe(200);
    expect(repairFallback.body.fallbackUsed).toBe(true);
    expect(repairFallback.body.provider).toBe('no-ai');
  });

  it('7. exercises ChatStore SSE chunk parsing, plain-text fallback, 401/JSON errors, non-JSON fallback, and stopGeneration abort', async () => {
    const { chatStore } = await import('../../src/services/chat/chat-store');

    const encodeSse = (chunks: string[]) =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          const enc = new TextEncoder();
          for (const ch of chunks) controller.enqueue(enc.encode(ch));
          controller.close();
        },
      });

    // A) Split SSE frames + malformed JSON skip + [DONE]
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        return new Response(
          encodeSse([
            'data: {"text":"Hello "}\n',
            'data: {broken json}\n\ndata: {"text":"Gemini',
            ' 4"}\n\ndata: [DONE]\n\n',
          ]),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
        );
      }),
    );

    const s1 = chatStore.createNewSession('SSE Test');
    await chatStore.sendMessage('Prove symmetry', [], {
      path: 'Main.lean',
      content: 'theorem a : True := trivial',
    });
    let last = chatStore.getActiveSession()!.messages.at(-1)!;
    expect(last.content).toBe('Hello Gemini 4');
    expect(last.status).toBe('complete');

    // B) SSE inline error event rethrows
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          encodeSse(['data: {"error":{"code":"GEMINI_UPSTREAM","message":"GEMINI quota exceeded"}}\n\n']),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
        ),
      ),
    );
    await chatStore.sendMessage('Trigger stream error');
    last = chatStore.getActiveSession()!.messages.at(-1)!;
    expect(last.status).toBe('error');
    expect(last.error).toContain('GEMINI quota exceeded');

    // C) Plain text stream fallback (non-SSE content-type without data: prefix)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(encodeSse(['Plain stream ', 'body']), { status: 200, headers: { 'Content-Type': 'text/plain' } })),
    );
    await chatStore.sendMessage('Plain text stream');
    last = chatStore.getActiveSession()!.messages.at(-1)!;
    expect(last.content).toBe('Plain stream body');

    // D) HTTP 401 -> Italian auth error
    vi.stubGlobal('fetch', vi.fn(async () => new Response('Unauthorized', { status: 401 })));
    await chatStore.sendMessage('Unauth chat');
    last = chatStore.getActiveSession()!.messages.at(-1)!;
    expect(last.status).toBe('error');
    expect(last.error).toContain('Autenticazione richiesta');

    // E) HTTP 503 JSON error -> surfaces message/error
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ error: 'GEMINI_API_KEY_MISSING', detail: 'GEMINI key missing' }), {
          status: 503,
        }),
      ),
    );
    await chatStore.sendMessage('Strict 503');
    last = chatStore.getActiveSession()!.messages.at(-1)!;
    expect(last.status).toBe('error');
    expect(last.error).toContain('GEMINI key missing');

    // F) HTTP 500 non-JSON -> explicit Local Deterministic Fallback
    vi.stubGlobal('fetch', vi.fn(async () => new Response('Bad Gateway', { status: 500 })));
    await chatStore.sendMessage('Non-JSON 500');
    last = chatStore.getActiveSession()!.messages.at(-1)!;
    expect(last.status).toBe('complete');
    expect(last.content).toContain('[Local Deterministic Fallback');

    // G) Network reject -> offline local formal guidance
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('ECONNREFUSED'); }));
    await chatStore.sendMessage('Offline network');
    last = chatStore.getActiveSession()!.messages.at(-1)!;
    expect(last.status).toBe('complete');
    expect(last.content).toContain('/prove');

    // H) stopGeneration() aborts in-flight stream cleanly
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_input: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              const abortErr = new Error('The operation was aborted');
              abortErr.name = 'AbortError';
              reject(abortErr);
            });
          }),
      ),
    );
    const inflight = chatStore.sendMessage('Abort me');
    chatStore.stopGeneration();
    await inflight;
    last = chatStore.getActiveSession()!.messages.at(-1)!;
    expect(last.status).toBe('complete');
    expect(s1.id).toBeTruthy();
    chatStore.deleteSession(s1.id);
  });

  it('8. covers Settings encryption edge branches and production runner token requirements', async () => {
    const {
      decryptSettingsPayload,
      encryptSettingsPayload,
      mergePreservingSecrets,
    } = await import('../../server/src/routes/settings');

    // Security posture runner token failures
    expect(() =>
      assertProductionSecurityPosture({
        NODE_ENV: 'production',
        POLYGLOT_PROVENANCE_SECRET: 'a'.repeat(40),
        KIMINA_MODE: 'real',
      }),
    ).toThrow(/KIMINA_AUTH_TOKEN/);

    expect(() =>
      assertProductionSecurityPosture({
        NODE_ENV: 'production',
        POLYGLOT_PROVENANCE_SECRET: 'a'.repeat(40),
        KIMINA_MODE: 'real',
        KIMINA_AUTH_TOKEN: 'tok',
        LEAN_RUNNER_MODE: 'real',
      }),
    ).toThrow(/LEAN_RUNNER_AUTH_TOKEN/);

    // Invalid hex in .settings.key fails closed without overwriting the existing keyfile (PER-05)
    const badKeyDir = path.join(tmpDir, 'bad-keyfile');
    fs.mkdirSync(badKeyDir, { recursive: true });
    const badKeyPath = path.join(badKeyDir, '.settings.key');
    fs.writeFileSync(badKeyPath, 'not-hex', 'utf8');
    const badStoragePath = path.join(badKeyDir, 'settings.json');
    expect(() => encryptSettingsPayload(DEFAULT_SETTINGS, badStoragePath)).toThrow(/SETTINGS_KEYFILE_CORRUPTED/);
    expect(fs.readFileSync(badKeyPath, 'utf8')).toBe('not-hex');

    const cleanKeyDir = path.join(tmpDir, 'clean-keyfile');
    fs.mkdirSync(cleanKeyDir, { recursive: true });
    const storagePath = path.join(cleanKeyDir, 'settings.json');
    const enc = encryptSettingsPayload(DEFAULT_SETTINGS, storagePath);
    expect(decryptSettingsPayload(JSON.parse(enc), storagePath)?.appearance.theme).toBe(
      DEFAULT_SETTINGS.appearance.theme,
    );

    // Legacy unencrypted JSON fails closed (returns null) + invalid payload null return
    expect(decryptSettingsPayload(DEFAULT_SETTINGS, storagePath)).toBeNull();
    expect(decryptSettingsPayload({ bad: true }, storagePath)).toBeNull();

    // mergePreservingSecrets drops placeholder when no existing secret exists and preserves mcp bearer
    const existingWithMcp = {
      ...DEFAULT_SETTINGS,
      mcp: { ...DEFAULT_SETTINGS.mcp, bearerToken: 'real-mcp-secret' },
    };
    const incomingMasked = {
      ...DEFAULT_SETTINGS,
      providers: {
        ...DEFAULT_SETTINGS.providers,
        openai: {
          ...DEFAULT_SETTINGS.providers.openai!,
          apiKey: SETTINGS_MASKED_SECRET_PLACEHOLDER,
        },
      },
      mcp: { ...DEFAULT_SETTINGS.mcp, bearerToken: SETTINGS_MASKED_SECRET_PLACEHOLDER },
    };
    const merged = mergePreservingSecrets(incomingMasked, existingWithMcp);
    expect(merged.providers.openai?.apiKey).toBeUndefined();
    expect(merged.mcp.bearerToken).toBe('real-mcp-secret');

    // Strict production settings encryption failure when env key missing
    const prevNodeEnv = process.env['NODE_ENV'];
    delete process.env['POLYGLOT_SETTINGS_ENCRYPTION_KEY'];
    process.env['NODE_ENV'] = 'production';
    try {
      expect(() => encryptSettingsPayload(DEFAULT_SETTINGS, storagePath)).toThrow(
        /POLYGLOT_SETTINGS_ENCRYPTION_KEY is required in production/,
      );
    } finally {
      if (prevNodeEnv === undefined) delete process.env['NODE_ENV'];
      else process.env['NODE_ENV'] = prevNodeEnv;
    }
  });

  it('9. covers remaining chat/ai route defaults and ChatStore error-payload branches', async () => {
    const { chatStore } = await import('../../src/services/chat/chat-store');

    // A) Chat router with explicit env GEMINI_API_KEY, omitted providerId/sessionId, and empty messages
    const mockFactory: GeminiClientFactory = () => ({
      models: {
        async generateContent() {
          return { text: 'theorem t : True := trivial' };
        },
        async generateContentStream() {
          return (async function* () {
            yield { text: 'ok' };
          })();
        },
      },
    });
    const chatApp = express();
    chatApp.use(express.json());
    chatApp.use(
      '/api/v1/chat',
      createChatRouter({
        storagePath: path.join(tmpDir, 'chat-defaults.json'),
        geminiClientFactory: mockFactory,
        env: { GEMINI_API_KEY: 'AIzaTestDefaultsKey' } as NodeJS.ProcessEnv,
      }),
    );
    chatApp.use(centralErrorHandler);

    const autoGemini = await supertest(chatApp).post('/api/v1/chat/completions').send({ messages: [] });
    expect(autoGemini.status).toBe(200);
    expect(autoGemini.text).toContain('"provider":"gemini"');

    const nonGeminiNoModel = await supertest(chatApp)
      .post('/api/v1/chat/completions')
      .send({ sessionId: 's-other', providerId: 'openai', messages: [{ content: 'hi' }] });
    expect(nonGeminiNoModel.status).toBe(200);

    // B) AI routes with omitted provider, unknown provider, code field, and no-ai direct suggest/repair
    const aiApp = express();
    aiApp.use(express.json());
    aiApp.use('/api/v1/ai', createAiRouter());
    aiApp.use(centralErrorHandler);

    const noAiSuggest = await supertest(aiApp)
      .post('/api/v1/ai/suggest')
      .send({ goal: 'n + 0 = n', provider: 'no-ai' });
    expect(noAiSuggest.status).toBe(200);
    expect(noAiSuggest.body.provider).toBe('no-ai');

    const noAiRepair = await supertest(aiApp)
      .post('/api/v1/ai/repair')
      .send({ code: 'theorem t : True := by sorry', provider: 'no-ai' });
    expect(noAiRepair.status).toBe(200);
    expect(noAiRepair.body.provider).toBe('no-ai');

    const omittedProv = await supertest(aiApp)
      .post('/api/v1/ai/suggest')
      .send({ goal: 'True' });
    expect([200, 503]).toContain(omittedProv.status);

    const unknownRepair = await supertest(aiApp)
      .post('/api/v1/ai/repair')
      .send({ brokenProof: 'theorem t : True := by sorry', provider: 'nonexistent' });
    expect([200, 501, 503]).toContain(unknownRepair.status);

    // C) ChatStore SSE code-only error, message-only JSON error, error-only JSON error, empty object HTTP error
    const encodeSse = (chunks: string[]) =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          const enc = new TextEncoder();
          for (const ch of chunks) controller.enqueue(enc.encode(ch));
          controller.close();
        },
      });

    const s = chatStore.createNewSession('Branch Variants');

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          encodeSse([
            'data: {"ignored":true}\n\n',
            'data: {"error":{"code":"GEMINI_QUOTA_ERR"}}\n\n',
          ]),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
        ),
      ),
    );
    await chatStore.sendMessage('Code only error');
    expect(chatStore.getActiveSession()!.messages.at(-1)!.error).toBe('GEMINI_QUOTA_ERR');

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ message: 'GEMINI message only' }), { status: 503 }),
      ),
    );
    await chatStore.sendMessage('Msg only 503');
    expect(chatStore.getActiveSession()!.messages.at(-1)!.error).toBe('GEMINI message only');

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ error: 'GEMINI_ONLY_ERR' }), { status: 503 }),
      ),
    );
    await chatStore.sendMessage('Err only 503');
    expect(chatStore.getActiveSession()!.messages.at(-1)!.error).toBe('GEMINI_ONLY_ERR');

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({}), { status: 502 })),
    );
    await chatStore.sendMessage('Empty JSON 502');
    expect(chatStore.getActiveSession()!.messages.at(-1)!.content).toContain('[Local Deterministic Fallback');

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 502 })),
    );
    await chatStore.sendMessage('Empty text 502');
    expect(chatStore.getActiveSession()!.messages.at(-1)!.content).toContain('[Local Deterministic Fallback');

    chatStore.deleteSession(s.id);
  });
});
