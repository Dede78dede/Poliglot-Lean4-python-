import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { ConsensusRequestSchema } from '../../shared/contracts/api-contracts';
import { sha256Hex } from '../../server/src/services/verification/server-provenance';
import { createLeanRouter } from '../../server/src/routes/lean';
import { KiminaClientProxy } from '../../server/src/services/kimina-client-proxy';
import { buildLeanSubprocessEnv } from '../../server/src/runners/lean-runner-daemon';
import { centralErrorHandler } from '../../server/src/middleware/error-handler';

const BASE_REQUEST = {
  protocolVersion: 'polyglot.verification.v1' as const,
  requestId: 'req-xor-001',
  scope: 'snippet' as const,
  sourceDigest: sha256Hex('theorem t : True := trivial'),
  environment: { leanToolchain: 'v4.35.0-rc4' },
  axiomPolicyId: 'polyglot.axioms.standard.v1',
  requireConsensus: true,
};

describe('P0: ConsensusRequest code XOR files contract & route enforcement', () => {
  it('accepts snippet-only (code) and project-only (files) payloads', () => {
    const snippetRes = ConsensusRequestSchema.safeParse({
      ...BASE_REQUEST,
      code: 'theorem t : True := trivial',
    });
    expect(snippetRes.success).toBe(true);

    const projectRes = ConsensusRequestSchema.safeParse({
      ...BASE_REQUEST,
      scope: 'project',
      files: [{ path: 'Main.lean', content: 'theorem t : True := trivial' }],
    });
    expect(projectRes.success).toBe(true);
  });

  it('rejects payloads supplying both code and files at schema level (including empty values)', () => {
    const bothPopulated = ConsensusRequestSchema.safeParse({
      ...BASE_REQUEST,
      code: 'theorem t : True := trivial',
      files: [{ path: 'Evil.lean', content: 'theorem t : True := by sorry' }],
    });
    expect(bothPopulated.success).toBe(false);

    const bothEmpty = ConsensusRequestSchema.safeParse({
      ...BASE_REQUEST,
      code: '',
      files: [],
    });
    expect(bothEmpty.success).toBe(false);
  });

  it('rejects simultaneous code and files with RFC 9457 HTTP 400 without invoking engines', async () => {
    const proxy = new KiminaClientProxy({ mode: 'simulator' });
    const verifySpy = vi.spyOn(proxy, 'verify');

    const app = express();
    app.use(express.json());
    app.use('/api/v1/lean', createLeanRouter(proxy));
    app.use(centralErrorHandler);

    const res = await request(app)
      .post('/api/v1/lean/consensus')
      .send({
        ...BASE_REQUEST,
        code: 'theorem t : True := trivial',
        files: [{ path: 'Evil.lean', content: 'theorem t : True := by sorry' }],
      });

    expect(res.status).toBe(400);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.body.type).toBe('https://polyglot.dev/errors/ambiguous-consensus-payload');
    expect(verifySpy).not.toHaveBeenCalled();
  });

  it('rejects missing payload, empty/whitespace values, and scope mismatches at schema level', () => {
    // Neither code nor files
    expect(ConsensusRequestSchema.safeParse(BASE_REQUEST).success).toBe(false);
    expect(ConsensusRequestSchema.safeParse({ ...BASE_REQUEST, scope: 'project' }).success).toBe(false);

    // Empty / whitespace-only code or empty files array
    expect(ConsensusRequestSchema.safeParse({ ...BASE_REQUEST, code: '' }).success).toBe(false);
    expect(ConsensusRequestSchema.safeParse({ ...BASE_REQUEST, code: '   \n\t  ' }).success).toBe(false);
    expect(ConsensusRequestSchema.safeParse({ ...BASE_REQUEST, scope: 'project', files: [] }).success).toBe(false);

    // Scope mismatches
    expect(
      ConsensusRequestSchema.safeParse({
        ...BASE_REQUEST,
        scope: 'snippet',
        files: [{ path: 'Main.lean', content: 'theorem t : True := trivial' }],
      }).success,
    ).toBe(false);
    expect(
      ConsensusRequestSchema.safeParse({
        ...BASE_REQUEST,
        scope: 'project',
        code: 'theorem t : True := trivial',
      }).success,
    ).toBe(false);
  });

  it('rejects missing, empty, and scope-mismatched payloads with RFC 9457 HTTP 400 without invoking engines', async () => {
    const proxy = new KiminaClientProxy({ mode: 'simulator' });
    const verifySpy = vi.spyOn(proxy, 'verify');

    const app = express();
    app.use(express.json());
    app.use('/api/v1/lean', createLeanRouter(proxy));
    app.use(centralErrorHandler);

    const invalidCases: Array<{ payload: Record<string, unknown>; expectedType: string }> = [
      {
        payload: { ...BASE_REQUEST },
        expectedType: 'https://polyglot.dev/errors/invalid-consensus-payload',
      },
      {
        payload: { ...BASE_REQUEST, code: '   ' },
        expectedType: 'https://polyglot.dev/errors/invalid-consensus-payload',
      },
      {
        payload: { ...BASE_REQUEST, scope: 'project', files: [] },
        expectedType: 'https://polyglot.dev/errors/invalid-consensus-payload',
      },
      {
        payload: {
          ...BASE_REQUEST,
          scope: 'snippet',
          files: [{ path: 'Main.lean', content: 'theorem t : True := trivial' }],
        },
        expectedType: 'https://polyglot.dev/errors/consensus-scope-mismatch',
      },
      {
        payload: {
          ...BASE_REQUEST,
          scope: 'project',
          code: 'theorem t : True := trivial',
        },
        expectedType: 'https://polyglot.dev/errors/consensus-scope-mismatch',
      },
    ];

    for (const { payload, expectedType } of invalidCases) {
      const res = await request(app).post('/api/v1/lean/consensus').send(payload);
      expect(res.status).toBe(400);
      expect(res.headers['content-type']).toContain('application/problem+json');
      expect(res.body.type).toBe(expectedType);
    }
    expect(verifySpy).not.toHaveBeenCalled();
  });
});

describe('P0: Lean runner daemon subprocess environment allowlist', () => {
  it('passes only allowlisted variables and strips all auth/secret environment vars', () => {
    const dirtyEnv: NodeJS.ProcessEnv = {
      PATH: '/usr/local/bin:/usr/bin',
      HOME: '/home/leanrunner',
      TMPDIR: '/tmp',
      ELAN_HOME: '/home/leanrunner/.elan',
      LANG: 'C.UTF-8',
      EMPTY_ALLOWED: '',
      LEAN_RUNNER_AUTH_TOKEN: 'super-secret-runner-token',
      KIMINA_AUTH_TOKEN: 'super-secret-kimina-token',
      POLYGLOT_PROVENANCE_SECRET: 'super-secret-provenance-key',
      POLYGLOT_SETTINGS_ENCRYPTION_KEY: 'super-secret-settings-key',
      DATABASE_URL: 'postgres://user:pass@db/polyglot',
      RANDOM_SECRET_TOKEN: 'do-not-leak',
    };

    const sanitized = buildLeanSubprocessEnv('/cache/mathlib', dirtyEnv);
    expect(sanitized).toEqual({
      PATH: '/usr/local/bin:/usr/bin',
      HOME: '/home/leanrunner',
      TMPDIR: '/tmp',
      ELAN_HOME: '/home/leanrunner/.elan',
      LANG: 'C.UTF-8',
      MATHLIB_CACHE_DIR: '/cache/mathlib',
    });

    expect(sanitized['LEAN_RUNNER_AUTH_TOKEN']).toBeUndefined();
    expect(sanitized['KIMINA_AUTH_TOKEN']).toBeUndefined();
    expect(sanitized['POLYGLOT_PROVENANCE_SECRET']).toBeUndefined();
    expect(sanitized['POLYGLOT_SETTINGS_ENCRYPTION_KEY']).toBeUndefined();
    expect(sanitized['DATABASE_URL']).toBeUndefined();
    expect(sanitized['RANDOM_SECRET_TOKEN']).toBeUndefined();
  });

  it('preserves MATHLIB_CACHE_DIR from sourceEnv when no override is passed', () => {
    const sanitized = buildLeanSubprocessEnv(undefined, {
      PATH: '/usr/bin',
      MATHLIB_CACHE_DIR: '/from/source',
      LEAN_RUNNER_AUTH_TOKEN: 'hidden',
    });

    expect(sanitized).toEqual({
      PATH: '/usr/bin',
      MATHLIB_CACHE_DIR: '/from/source',
    });
  });

  it('never spreads process.env in lean-runner-daemon.ts or lean-runner-audit.ts', () => {
    for (const relPath of [
      'server/src/runners/lean-runner-daemon.ts',
      'server/src/runners/lean-runner-audit.ts',
    ]) {
      const source = fs.readFileSync(path.resolve(relPath), 'utf-8');
      expect(source).not.toMatch(/\.\.\.process\.env/);
    }
  });
});
