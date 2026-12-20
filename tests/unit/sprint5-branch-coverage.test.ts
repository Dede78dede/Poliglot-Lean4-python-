import { describe, it, expect, afterEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import {
  PersistentNotebookKernel,
  evaluateSafeNotebookExpression,
} from '../../shared/notebook/persistent-notebook-kernel';
import {
  SETUP_SECRETS_CATALOG,
  buildCleanEnvTemplate,
  generateLocalSecretHex,
  getSetupSecretByProviderId,
} from '../../shared/config/setup-secrets-catalog';
import { INTERNAL_SERVER_SECRETS_CATALOG } from '../../server/src/config/internal-secrets-catalog';
import { configRouter } from '../../server/src/routes/config';
import { featureFlagRegistry } from '../../shared/flags/feature-flag-registry';

describe('Sprint 5 branch coverage closure', () => {
  it('evaluates safe notebook expressions across all operators, literals, and syntax/security guards', () => {
    const globals = new Map<string, unknown>([
      ['x', 10],
      ['y', 3],
      ['s', 'hi'],
    ]);

    expect(evaluateSafeNotebookExpression('x + y * 2', globals)).toBe(16);
    expect(evaluateSafeNotebookExpression('x - y', globals)).toBe(7);
    expect(evaluateSafeNotebookExpression('x / 2', globals)).toBe(5);
    expect(evaluateSafeNotebookExpression('x // y', globals)).toBe(3);
    expect(evaluateSafeNotebookExpression('x % y', globals)).toBe(1);
    expect(evaluateSafeNotebookExpression('2 ** 3', globals)).toBe(8);
    expect(evaluateSafeNotebookExpression('+5 + (-2)', globals)).toBe(3);
    expect(evaluateSafeNotebookExpression('not false and true or false', globals)).toBe(true);
    expect(evaluateSafeNotebookExpression('True && !False || None == null', globals)).toBe(true);
    expect(evaluateSafeNotebookExpression('x == 10 && y != 4 && x === 10 && y !== 9', globals)).toBe(true);
    expect(evaluateSafeNotebookExpression('y < x && y <= 3 && x > y && x >= 10', globals)).toBe(true);
    expect(evaluateSafeNotebookExpression('"a\\nb\\t\\"" + s', globals)).toBe('a\nb\t"hi');
    expect(evaluateSafeNotebookExpression("'.5' + '!'", globals)).toBe('.5!');
    expect(evaluateSafeNotebookExpression('.5 + 1.25e1', globals)).toBe(13);
    expect(evaluateSafeNotebookExpression('(x + y) * 2', globals)).toBe(26);
    expect(evaluateSafeNotebookExpression('null', globals)).toBeNull();
    expect(evaluateSafeNotebookExpression('None', globals)).toBeNull();

    // Forbidden identifiers and malformed inputs
    expect(() => evaluateSafeNotebookExpression('globalThis', globals)).toThrow(ReferenceError);
    expect(() => evaluateSafeNotebookExpression('constructor', globals)).toThrow(ReferenceError);
    expect(() => evaluateSafeNotebookExpression('unknownVar', globals)).toThrow(ReferenceError);
    expect(() => evaluateSafeNotebookExpression('', globals)).toThrow(SyntaxError);
    expect(() => evaluateSafeNotebookExpression('"unterminated', globals)).toThrow(SyntaxError);
    expect(() => evaluateSafeNotebookExpression('(1 + 2', globals)).toThrow(SyntaxError);
    expect(() => evaluateSafeNotebookExpression('1 2', globals)).toThrow(SyntaxError);
    expect(() => evaluateSafeNotebookExpression('1 @ 2', globals)).toThrow(SyntaxError);
    expect(() => evaluateSafeNotebookExpression(')', globals)).toThrow(SyntaxError);
    expect(() => evaluateSafeNotebookExpression('1 +', globals)).toThrow(SyntaxError);
  });

  it('exercises PersistentNotebookKernel cell execution, imports, assignments, timeout, restart, and state', async () => {
    const kernel = new PersistentNotebookKernel();

    const r1 = await kernel.executeCell(
      'c1',
      [
        '# comment',
        '',
        'import math',
        'from sys import path',
        'a = 2 + 3',
        'b = invalid @ expr',
        'print(a)',
        'print("hello")',
        "print('world')",
        'print(a * 4)',
        'print(bad @ expr)',
      ].join('\n'),
      1000,
      'req-1',
    );
    expect(r1.status).toBe('success');
    expect(r1.requestId).toBe('req-1');
    expect(r1.stdout).toContain('5\n');
    expect(r1.stdout).toContain('hello\n');
    expect(r1.stdout).toContain('world\n');
    expect(r1.stdout).toContain('20\n');
    expect(r1.stdout).toContain('bad @ expr\n');
    expect(kernel.isCellRunning('c1')).toBe(false);

    const timeout = await kernel.executeCell('c2', 'while True:\n  pass', 50, 'req-2');
    expect(timeout.status).toBe('timeout');
    expect(timeout.durationMs).toBe(50);

    const state = kernel.getState('req-state');
    expect(state.requestId).toBe('req-state');
    expect(state.variableNames).toContain('math');
    expect(state.variableNames).toContain('a');
    expect(state.variableNames).toContain('b');

    const restarted = kernel.restartKernel('req-restart');
    expect(restarted.variablesLost).toBe(true);
    expect(kernel.getState().variableNames).toHaveLength(0);
  });

  it('covers setup secrets catalog helpers including merged server descriptors and clean template generation', () => {
    expect(getSetupSecretByProviderId('gemini')?.envVar).toBe('GEMINI_API_KEY');
    expect(getSetupSecretByProviderId('nonexistent')).toBeUndefined();

    const publicOnlyTemplate = buildCleanEnvTemplate();
    expect(publicOnlyTemplate).toContain('GEMINI_API_KEY=');
    expect(publicOnlyTemplate).not.toContain('POLYGLOT_ADMIN_PASSCODE=');

    const fullTemplate = buildCleanEnvTemplate(INTERNAL_SERVER_SECRETS_CATALOG);
    expect(fullTemplate).toContain('GEMINI_API_KEY=');
    expect(fullTemplate).toContain('POLYGLOT_PROVENANCE_SECRET=');
    expect(fullTemplate).toContain('openssl rand -hex 32');

    expect(SETUP_SECRETS_CATALOG.length).toBeGreaterThan(0);
    expect(INTERNAL_SERVER_SECRETS_CATALOG.length).toBeGreaterThan(0);
    expect(generateLocalSecretHex(8)).toMatch(/^[0-9a-f]{32}$/);
    expect(generateLocalSecretHex(128)).toMatch(/^[0-9a-f]{128}$/);
  });

  const savedEnv: Record<string, string | undefined> = {};
  afterEach(() => {
    for (const [key, val] of Object.entries(savedEnv)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
      delete savedEnv[key];
    }
    vi.restoreAllMocks();
  });

  it('covers configRouter validation, feature flag, proposal apply/dismiss, audit-log, and secrets-status branches', async () => {
    savedEnv['GEMINI_API_KEY'] = process.env['GEMINI_API_KEY'];
    savedEnv['POLYGLOT_PROVENANCE_SECRET'] = process.env['POLYGLOT_PROVENANCE_SECRET'];
    delete process.env['GEMINI_API_KEY'];
    process.env['POLYGLOT_PROVENANCE_SECRET'] = 'a'.repeat(32);

    const app = express();
    app.use(express.json());
    app.use('/api/v1/config', configRouter);

    vi.spyOn(featureFlagRegistry, 'isEnabled').mockReturnValue(true);
    const badQuery = await request(app).get('/api/v1/config/proposals?memoryGb=-5');
    expect(badQuery.status).toBe(400);

    const goodProposals = await request(app).get('/api/v1/config/proposals?memoryGb=64&vramGb=24');
    expect(goodProposals.status).toBe(200);
    expect(goodProposals.body.ok).toBe(true);

    const badApply = await request(app)
      .post('/api/v1/config/proposals/nonexistent/apply')
      .send({ userConfirmed: 'nope' });
    expect(badApply.status).toBe(400);

    const unconfirmedApply = await request(app)
      .post('/api/v1/config/proposals/nonexistent/apply')
      .send({ userConfirmed: false });
    expect(unconfirmedApply.status).toBeGreaterThanOrEqual(400);

    const dismissOk = await request(app).post('/api/v1/config/proposals/prop-1/dismiss');
    expect(dismissOk.status).toBe(200);

    const audit = await request(app).get('/api/v1/config/audit-log');
    expect(audit.status).toBe(200);

    const status = await request(app).get('/api/v1/config/secrets-status');
    expect(status.status).toBe(200);
    const entries = status.body.value.entries as Array<{ envVar: string; configured: boolean }>;
    expect(entries.find((e) => e.envVar === 'GEMINI_API_KEY')?.configured).toBe(false);
    expect(entries.find((e) => e.envVar === 'POLYGLOT_PROVENANCE_SECRET')?.configured).toBe(true);

    const blankDismiss = await request(app).post('/api/v1/config/proposals/%20/dismiss');
    expect(blankDismiss.status).toBe(400);

    vi.spyOn(featureFlagRegistry, 'isEnabled').mockReturnValue(false);
    expect((await request(app).get('/api/v1/config/proposals')).status).toBe(403);
    expect((await request(app).post('/api/v1/config/proposals/p1/apply').send({ userConfirmed: true })).status).toBe(403);
    expect((await request(app).post('/api/v1/config/proposals/p1/dismiss')).status).toBe(403);
  });
});
