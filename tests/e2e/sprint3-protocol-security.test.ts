import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../server/src/app';
import { tokenVault } from '../../server/src/services/auth/token-vault';
import { APP_ROLES } from '../../shared/auth/roles';
import { featureFlagRegistry } from '../../shared/flags/feature-flag-registry';
import { FULL_MCP_SERVER_TOOLS } from '../../server/src/services/mcp/mcp-server';
import { VIRTUAL_TOOL_DEFINITIONS } from '../../shared/mcp/virtual-tools';
import { translationFidelityGate } from '../../src/services/translation/fidelity-gate';
import { lp2Adapter } from '../../src/services/translation/lp2-adapter';
import { validateAgainstJsonSchema, loadGeneratedContractSchemas } from '../../server/src/routes/contracts';

describe('Sprint 3 Protocol Security: MCP 2026-07-28, RFC 9728, Express 5 & Dynamic Contract Parity', () => {
  let server: http.Server;
  let baseUrl: string;
  let verifierToken: string;
  let collaboratorToken: string;
  let tmpDir: string;

  const prevMcpToken = process.env['POLYGLOT_MCP_SERVER_TOKEN'];
  const prevCors = process.env['CORS_ORIGINS'];
  const prevAuthServers = process.env['POLYGLOT_OAUTH_AUTHORIZATION_SERVERS'];

  const tokensPath = path.resolve('data/tokens.json');
  let prevTokensContent: string | null = null;
  let verifierTokenId: string;
  let collaboratorTokenId: string;

  beforeAll(async () => {
    prevTokensContent = fs.existsSync(tokensPath) ? fs.readFileSync(tokensPath, 'utf8') : null;
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-sprint3-e2e-'));
    process.env['POLYGLOT_MCP_SERVER_TOKEN'] = 'sprint3-dedicated-mcp-secret';
    process.env['CORS_ORIGINS'] = 'https://trusted.polyglot.dev';

    const vTok = tokenVault.createToken('Sprint 3 E2E Verifier', undefined, {
      userId: 'sprint3-verifier',
      role: APP_ROLES.VERIFIER,
      expiresInMs: 3600_000,
    });
    verifierToken = vTok.rawToken;
    verifierTokenId = vTok.id;

    const cTok = tokenVault.createToken('Sprint 3 E2E Collaborator', undefined, {
      userId: 'sprint3-collab',
      role: APP_ROLES.COLLABORATOR,
      expiresInMs: 3600_000,
    });
    collaboratorToken = cTok.rawToken;
    collaboratorTokenId = cTok.id;

    const app = createApp({
      settingsStoragePath: path.join(tmpDir, 'settings.enc.json'),
    });
    server = http.createServer(app);

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    tokenVault.revokeToken(verifierTokenId);
    tokenVault.revokeToken(collaboratorTokenId);
    if (prevTokensContent === null) {
      if (fs.existsSync(tokensPath)) fs.rmSync(tokensPath, { force: true });
    } else {
      fs.writeFileSync(tokensPath, prevTokensContent, 'utf8');
    }
    if (prevMcpToken === undefined) delete process.env['POLYGLOT_MCP_SERVER_TOKEN'];
    else process.env['POLYGLOT_MCP_SERVER_TOKEN'] = prevMcpToken;
    if (prevCors === undefined) delete process.env['CORS_ORIGINS'];
    else process.env['CORS_ORIGINS'] = prevCors;
    if (prevAuthServers === undefined) delete process.env['POLYGLOT_OAUTH_AUTHORIZATION_SERVERS'];
    else process.env['POLYGLOT_OAUTH_AUTHORIZATION_SERVERS'] = prevAuthServers;
    delete process.env['ENABLE_TOOL_SEARCH'];
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    delete process.env['ENABLE_TOOL_SEARCH'];
    delete process.env['POLYGLOT_OAUTH_AUTHORIZATION_SERVERS'];
    featureFlagRegistry.set('ENABLE_CONTRACT_PARITY', true);
    featureFlagRegistry.set('ENABLE_LP2', true);
  });

  it('serves RFC 9728 OAuth Protected Resource metadata publicly and safely sanitizes Host headers', async () => {
    for (const metaPath of [
      '/.well-known/oauth-protected-resource',
      '/.well-known/oauth-protected-resource/mcp',
      '/.well-known/oauth-protected-resource/api/v1/mcp',
    ]) {
      const res = await fetch(`${baseUrl}${metaPath}`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        resource: string;
        authorization_servers: string[];
        bearer_methods_supported: string[];
        scopes_supported: string[];
        resource_name: string;
      };
      expect(body.resource).toMatch(/\/mcp$/);
      expect(body.bearer_methods_supported).toEqual(['header']);
      expect(body.scopes_supported).toContain('mcp:tools:execute');
      expect(body.authorization_servers.length).toBeGreaterThan(0);
      expect(body.resource_name).toBe('Polyglot Code Studio MCP');
    }

    // Override authorization_servers safely via env
    process.env['POLYGLOT_OAUTH_AUTHORIZATION_SERVERS'] = 'https://auth.polyglot.dev,javascript:bad';
    const overrideRes = await fetch(`${baseUrl}/.well-known/oauth-protected-resource/mcp`);
    const overrideBody = (await overrideRes.json()) as { authorization_servers: string[] };
    expect(overrideBody.authorization_servers).toEqual(['https://auth.polyglot.dev']);

    // Host header injection fallback
    const rawHostReq = new Promise<{ status: number; body: { resource: string } }>((resolve, reject) => {
      const url = new URL(`${baseUrl}/.well-known/oauth-protected-resource`);
      const req = http.request(
        {
          hostname: url.hostname,
          port: url.port,
          path: url.pathname,
          method: 'GET',
          headers: { Host: 'evil.com/spoofed?x=1' },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c) => chunks.push(Buffer.from(c)));
          res.on('end', () => {
            resolve({
              status: res.statusCode ?? 0,
              body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as { resource: string },
            });
          });
        }
      );
      req.on('error', reject);
      req.end();
    });
    const hostProbe = await rawHostReq;
    expect([200, 400]).toContain(hostProbe.status);
    if (hostProbe.status === 200) {
      expect(hostProbe.body.resource).not.toContain('evil.com');
    }
  });

  it('enforces MCP 2026-07-28 strict Origin validation (403), allows CLI without Origin via Bearer/X-Mcp-Token, and emits RFC 9728 WWW-Authenticate on 401', async () => {
    // 1. Disallowed Origin rejected with 403 even with valid Bearer credentials
    for (const badOrigin of ['https://evil.attacker', 'null', 'not-a-url']) {
      for (const mcpPath of ['/mcp', '/api/v1/mcp']) {
        const res = await fetch(`${baseUrl}${mcpPath}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: badOrigin,
            Authorization: 'Bearer sprint3-dedicated-mcp-secret',
            'Mcp-Method': 'tools/list',
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1 }),
        });
        expect(res.status).toBe(403);
        const problem = (await res.json()) as { title?: string; reason?: string };
        expect(problem.reason ?? problem.title).toMatch(/Origin|Forbidden/i);
      }
    }

    // 2. Trusted CORS_ORIGINS and localhost Origin succeed with Bearer credentials
    for (const goodOrigin of ['https://trusted.polyglot.dev', 'http://localhost:3000']) {
      const res = await fetch(`${baseUrl}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: goodOrigin,
          Authorization: `Bearer ${verifierToken}`,
          'Mcp-Method': 'tools/list',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2 }),
      });
      expect(res.status).toBe(200);
    }

    // 3. CLI without Origin: allowed with Bearer or X-Mcp-Token, rejected 401 + WWW-Authenticate without credentials
    const cliNoOriginAuth = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Mcp-Token': 'sprint3-dedicated-mcp-secret',
        'Mcp-Method': 'tools/list',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 3 }),
    });
    expect(cliNoOriginAuth.status).toBe(200);

    const cliUnauth = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Mcp-Method': 'tools/list',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 4 }),
    });
    expect(cliUnauth.status).toBe(401);
    const wwwAuth = cliUnauth.headers.get('www-authenticate') ?? '';
    expect(wwwAuth).toContain('Bearer resource_metadata="');
    expect(wwwAuth).toContain('/.well-known/oauth-protected-resource"');

    // 4. Query param ?token= must be rejected on /mcp with 401 + WWW-Authenticate
    const queryTokDenied = await fetch(`${baseUrl}/mcp?token=${encodeURIComponent(verifierToken)}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Mcp-Method': 'tools/list',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 5 }),
    });
    expect(queryTokDenied.status).toBe(401);
    expect(queryTokDenied.headers.get('www-authenticate')).toContain('resource_metadata=');
  });

  it('validates all MCP tool arguments via Zod .strict() across direct tools/call and virtual polyglot_invoke_tool', async () => {
    expect(FULL_MCP_SERVER_TOOLS.length).toBe(11);
    expect(VIRTUAL_TOOL_DEFINITIONS.length).toBe(3);
    for (const tool of [...FULL_MCP_SERVER_TOOLS, ...VIRTUAL_TOOL_DEFINITIONS]) {
      expect(tool.argsSchema).toBeDefined();
      expect(tool.inputSchema['additionalProperties']).toBe(false);
    }

    // 1. Unknown extra key on polyglot_suggest_tactic fails closed with JSON-RPC -32602 (HTTP 400)
    const unknownKeyRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer sprint3-dedicated-mcp-secret',
        'Mcp-Method': 'tools/call',
        'Mcp-Name': 'polyglot_suggest_tactic',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 10,
        params: {
          arguments: { goal: 'n + 0 = n', injectedExtra: true },
        },
      }),
    });
    expect(unknownKeyRes.status).toBe(400);
    const unknownKeyBody = (await unknownKeyRes.json()) as { error: { code: number; message: string } };
    expect(unknownKeyBody.error.code).toBe(-32602);
    expect(unknownKeyBody.error.message).toContain('Invalid tool arguments');

    // 2. Non-object params.arguments (array) rejected cleanly with -32602
    const arrayArgsRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer sprint3-dedicated-mcp-secret',
        'Mcp-Method': 'tools/call',
        'Mcp-Name': 'polyglot_list_commands',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 11,
        params: { arguments: ['not-an-object'] },
      }),
    });
    expect(arrayArgsRes.status).toBe(400);
    expect(((await arrayArgsRes.json()) as { error: { code: number } }).error.code).toBe(-32602);

    // 3. Invalid enum on polyglot_get_bibliography rejected cleanly with -32602
    const invalidEnumRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer sprint3-dedicated-mcp-secret',
        'Mcp-Method': 'tools/call',
        'Mcp-Name': 'polyglot_get_bibliography',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 12,
        params: { arguments: { style: 'chicago-unsupported' } },
      }),
    });
    expect(invalidEnumRes.status).toBe(400);

    // 4. Virtual polyglot_invoke_tool rejects extra child tool arguments centrally when ENABLE_TOOL_SEARCH=true
    process.env['ENABLE_TOOL_SEARCH'] = 'true';
    const invokeBadChild = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer sprint3-dedicated-mcp-secret',
        'Mcp-Method': 'tools/call',
        'Mcp-Name': 'polyglot_invoke_tool',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 13,
        params: {
          arguments: {
            name: 'polyglot_get_blueprint',
            arguments: { unexpectedParam: 'boom' },
          },
        },
      }),
    });
    expect(invokeBadChild.status).toBe(200);
    const invokePayload = (await invokeBadChild.json()) as {
      result: { isError: boolean; content: Array<{ text: string }> };
    };
    expect(invokePayload.result.isError).toBe(true);
    expect(invokePayload.result.content[0]?.text).toContain('unexpectedParam');
  });

  it('validates real Draft 2020-12 JSON Schema contract parity across multiple contracts and exercises Express 5 routes & native async rejection propagation', async () => {
    const authHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${collaboratorToken}`,
    };

    // 1. Parity confirmed for valid LeanExecuteRequest (even omitting timeoutMs with default=10000)
    const leanValid = await fetch(`${baseUrl}/api/v1/contracts/parity-check`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        schemaName: 'LeanExecuteRequest',
        payload: { code: 'theorem one : 1 = 1 := rfl' },
      }),
    });
    expect(leanValid.status).toBe(200);
    const leanValidJson = (await leanValid.json()) as {
      zodValid: boolean;
      jsonSchemaValid: boolean;
      parityConfirmed: boolean;
      discrepancies: string[];
    };
    expect(leanValidJson.zodValid).toBe(true);
    expect(leanValidJson.jsonSchemaValid).toBe(true);
    expect(leanValidJson.parityConfirmed).toBe(true);
    expect(leanValidJson.discrepancies).toEqual([]);

    // 2. Dynamic extra_forbidden detection on LeanExecuteRequest (previously only ProofReuseQuery was checked!)
    const leanExtra = await fetch(`${baseUrl}/api/v1/contracts/parity-check`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        schemaName: 'LeanExecuteRequest',
        payload: { code: 'theorem one : 1 = 1 := rfl', timeoutMs: 5000, rogueField: 'inject' },
      }),
    });
    expect(leanExtra.status).toBe(200);
    const leanExtraJson = (await leanExtra.json()) as {
      zodValid: boolean;
      jsonSchemaValid: boolean;
      parityConfirmed: boolean;
      discrepancies: string[];
    };
    expect(leanExtraJson.jsonSchemaValid).toBe(false);
    expect(leanExtraJson.parityConfirmed).toBe(false);
    expect(leanExtraJson.discrepancies.some((d) => d.includes('extra_forbidden'))).toBe(true);

    // 3. Direct unit checks for complex Draft 2020-12 JSON Schema rules (anyOf, maxItems, bounds, required)
    const schemas = loadGeneratedContractSchemas();
    const specBad = validateAgainstJsonSchema(
      { tactics: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'], timeoutMs: 25 },
      schemas['SpeculativeProbeRequest']!
    );
    expect(specBad.valid).toBe(false);
    expect(specBad.errors.some((e) => e.includes('max_items'))).toBe(true);
    expect(specBad.errors.some((e) => e.includes('minimum'))).toBe(true);

    const adjOk = validateAgainstJsonSchema(
      {
        protocolVersion: 'polyglot.verification.v1',
        requestId: 'r1',
        verdict: 'confirmed_valid',
        verified: true,
        seal: 'SEAL_KERNEL_VERIFIED_TIER5',
        axiomPolicyCompliance: true,
        enginesConsulted: ['kimina'],
        consensusAchieved: true,
        reason: 'ok',
        diagnostics: [],
      },
      schemas['ConsensusAdjudicationResult']!
    );
    expect(adjOk.valid).toBe(true);

    const adjBadSeal = validateAgainstJsonSchema(
      {
        protocolVersion: 'polyglot.verification.v1',
        requestId: 'r1',
        verdict: 'confirmed_valid',
        verified: true,
        seal: 'FORGED_SEAL',
        axiomPolicyCompliance: true,
        enginesConsulted: ['kimina'],
        consensusAchieved: true,
        reason: 'ok',
        diagnostics: [],
      },
      schemas['ConsensusAdjudicationResult']!
    );
    expect(adjBadSeal.valid).toBe(false);
    expect(adjBadSeal.errors.some((e) => e.includes('anyOf_failed'))).toBe(true);

    // 4. Express 5 wildcard files route (*path) works across multi-segment nested paths
    const delNested = await fetch(`${baseUrl}/api/v1/files/src/nested/deep/module.py`, {
      method: 'DELETE',
      headers: authHeaders,
      body: JSON.stringify({ content: 'def f(): return 1' }),
    });
    expect(delNested.status).toBe(200);
    const delJson = (await delNested.json()) as { trashed: boolean; item: { originalPath: string } };
    expect(delJson.trashed).toBe(true);
    expect(delJson.item.originalPath).toBe('src/nested/deep/module.py');

    const restoreNested = await fetch(`${baseUrl}/api/v1/files/src/nested/deep/module.py/restore`, {
      method: 'POST',
      headers: authHeaders,
    });
    expect(restoreNested.status).toBe(200);
    const restoreJson = (await restoreNested.json()) as { restored: boolean; originalPath: string };
    expect(restoreJson.restored).toBe(true);
    expect(restoreJson.originalPath).toBe('src/nested/deep/module.py');

    // 5. Express 5 native async error propagation on /api/v1/translation/* (without anyErr cast)
    const fidelitySpy = vi
      .spyOn(translationFidelityGate, 'check')
      .mockRejectedValueOnce(new Error('express5 async propagation boom'));
    const asyncErrRes = await fetch(`${baseUrl}/api/v1/translation/fidelity-check`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        direction: 'py2lean',
        source: 'def f(x): return x',
        target: 'def f (x : Int) := x',
      }),
    });
    fidelitySpy.mockRestore();
    expect(asyncErrRes.status).toBe(500);
    const asyncErrBody = (await asyncErrRes.json()) as { status: number; detail: string };
    expect(asyncErrBody.status).toBe(500);
    expect(asyncErrBody.detail).toContain('express5 async propagation boom');

    const lp2Spy = vi
      .spyOn(lp2Adapter, 'pyToLean')
      .mockRejectedValueOnce({ httpStatus: 422, code: 'UNSUPPORTED_SYNTAX', message: 'Async while unsupported' });
    const lp2ErrRes = await fetch(`${baseUrl}/api/v1/translation/lp2`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ direction: 'py2lean', source: 'def f(x): return x' }),
    });
    lp2Spy.mockRestore();
    expect(lp2ErrRes.status).toBe(422);
    const lp2ErrBody = (await lp2ErrRes.json()) as { code: string; status: number };
    expect(lp2ErrBody.code).toBe('UNSUPPORTED_SYNTAX');

    // 6. Feature flag disabled returns 403 on /contracts/parity-check
    featureFlagRegistry.set('ENABLE_CONTRACT_PARITY', false);
    const parityDisabled = await fetch(`${baseUrl}/api/v1/contracts/parity-check`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ schemaName: 'ProofReuseQuery', payload: { goal: '1=1', leanToolchain: 'v4' } }),
    });
    expect(parityDisabled.status).toBe(403);
    featureFlagRegistry.set('ENABLE_CONTRACT_PARITY', true);
  });

  it('exercises full Draft 2020-12 JSON Schema keywords, mcp-origin edge cases, and validateMcpToolArgs branches', async () => {
    const {
      isAllowedOrigin,
      resolveCanonicalBaseUrl,
      buildOAuthProtectedResourceMetadata,
    } = await import('../../shared/security/mcp-origin');
    const { validateMcpToolArgs } = await import('../../src/services/mcp/mcp-server-registry');

    // JSON Schema keywords: type array, allOf, oneOf, minLength/maxLength/pattern, exclusiveMinimum/maximum/exclusiveMaximum, minItems, propertyNames, custom additionalProperties schema, default unknown type
    expect(() => loadGeneratedContractSchemas('/nonexistent/contracts.json')).toThrow(/not found/);
    const customSchemaRes = validateAgainstJsonSchema(
      {
        arr: ['x'],
        nestedObj: { a: [1, 2], b: { k: true } },
        num: 5,
        text: 'abc123',
        flag: true,
        nil: null,
        multi: 'ok',
        dyn: { alpha: 10 },
      },
      {
        type: 'object',
        properties: {
          arr: { type: 'array', minItems: 2, items: { type: 'string', minLength: 2 } },
          nestedObj: {
            type: 'object',
            allOf: [{ properties: { a: { type: 'array' } } }],
            oneOf: [{ required: ['a'] }, { required: ['b'] }],
          },
          num: { type: 'number', exclusiveMinimum: 5, maximum: 4, exclusiveMaximum: 5 },
          text: { type: 'string', maxLength: 3, pattern: '^[a-z]+$' },
          flag: { type: 'boolean', const: false },
          nil: { type: 'null' },
          multi: { type: ['integer', 'null'] },
          dyn: {
            type: 'object',
            propertyNames: { type: 'string', pattern: '^z' },
            additionalProperties: { type: 'string' },
          },
        },
        required: ['arr', 'missingReq'],
      }
    );
    expect(customSchemaRes.valid).toBe(false);
    expect(customSchemaRes.errors.some((e) => e.includes('min_items'))).toBe(true);
    expect(customSchemaRes.errors.some((e) => e.includes('oneOf_failed'))).toBe(true);
    expect(customSchemaRes.errors.some((e) => e.includes('exclusive_minimum'))).toBe(true);
    expect(customSchemaRes.errors.some((e) => e.includes('maximum'))).toBe(true);
    expect(customSchemaRes.errors.some((e) => e.includes('exclusive_maximum'))).toBe(true);
    expect(customSchemaRes.errors.some((e) => e.includes('max_length'))).toBe(true);
    expect(customSchemaRes.errors.some((e) => e.includes('pattern_mismatch'))).toBe(true);
    expect(customSchemaRes.errors.some((e) => e.includes('const_mismatch'))).toBe(true);
    expect(customSchemaRes.errors.some((e) => e.includes('missing_required'))).toBe(true);
    expect(customSchemaRes.errors.some((e) => e.includes('type_mismatch'))).toBe(true);

    // Valid deepEqualJson + oneOf exact 1 match + unknown schema type branch
    expect(
      validateAgainstJsonSchema(
        { tag: 'a', arr: [1, 2], obj: { x: 1, y: 2 } },
        {
          type: 'object',
          oneOf: [{ required: ['tag'] }, { required: ['missing'] }],
          properties: {
            tag: { type: 'string', enum: ['a', 'b'] },
            arr: { const: [1, 2] },
            obj: { const: { x: 1, y: 2 } },
          },
        }
      ).valid
    ).toBe(true);
    expect(validateAgainstJsonSchema('x', { type: 'custom_unknown_type' }).valid).toBe(false);

    // mcp-origin edge cases
    expect(isAllowedOrigin('', 'studio.example.com')).toBe(false);
    expect(isAllowedOrigin('null', 'studio.example.com')).toBe(false);
    expect(isAllowedOrigin('ftp://localhost:3000')).toBe(false);
    expect(isAllowedOrigin('http://[::1]:3000')).toBe(true);
    expect(isAllowedOrigin('https://studio.example.com', 'studio.example.com')).toBe(true);
    expect(isAllowedOrigin('https://other.example.com', 'studio.example.com')).toBe(false);

    const prevAppUrl = process.env['APP_URL'];
    process.env['APP_URL'] = 'https://app.polyglot.dev/base';
    expect(resolveCanonicalBaseUrl()).toBe('https://app.polyglot.dev');
    process.env['APP_URL'] = 'not-a-url';
    expect(resolveCanonicalBaseUrl({ host: ['[::1]:4000'], 'x-forwarded-proto': ['https, http'] })).toBe(
      'https://[::1]:4000'
    );
    expect(resolveCanonicalBaseUrl({ host: 'studio.polyglot.dev', 'x-forwarded-proto': 'http' })).toBe(
      'http://studio.polyglot.dev'
    );
    expect(resolveCanonicalBaseUrl({ host: 'studio.polyglot.dev' })).toBe('https://studio.polyglot.dev');
    if (prevAppUrl === undefined) delete process.env['APP_URL'];
    else process.env['APP_URL'] = prevAppUrl;

    const metaNoSlash = buildOAuthProtectedResourceMetadata('https://studio.polyglot.dev/', 'mcp');
    expect(metaNoSlash.resource).toBe('https://studio.polyglot.dev/mcp');

    // validateMcpToolArgs without argsSchema & primitive input
    const schemalessTool = {
      name: 'schemaless_test',
      description: 'test',
      inputSchema: { type: 'object' },
      permission: 'safe' as const,
      handler: async () => ({ success: true, toolName: 'schemaless_test' }),
    };
    expect(validateMcpToolArgs(schemalessTool, { a: 1 })).toEqual({ valid: true, data: { a: 1 } });
    expect(validateMcpToolArgs(schemalessTool, 'primitive').valid).toBe(false);
  });
});
