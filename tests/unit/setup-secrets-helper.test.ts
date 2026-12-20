import { describe, expect, it, vi, afterEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import {
  SETUP_SECRETS_CATALOG,
  buildCleanEnvTemplate,
  generateLocalSecretHex,
  getSetupSecretByProviderId,
} from '../../shared/config/setup-secrets-catalog';
import { configRouter } from '../../server/src/routes/config';

describe('Setup & Secrets Helper Catalog & Readiness Route', () => {
  const origGemini = process.env['GEMINI_API_KEY'];
  const origProv = process.env['POLYGLOT_PROVENANCE_SECRET'];

  afterEach(() => {
    if (origGemini === undefined) delete process.env['GEMINI_API_KEY'];
    else process.env['GEMINI_API_KEY'] = origGemini;
    if (origProv === undefined) delete process.env['POLYGLOT_PROVENANCE_SECRET'];
    else process.env['POLYGLOT_PROVENANCE_SECRET'] = origProv;
    vi.restoreAllMocks();
  });

  it('contains only HTTPS official links and zero literal secret values', () => {
    for (const item of SETUP_SECRETS_CATALOG) {
      if (item.officialUrl) {
        expect(item.officialUrl.startsWith('https://')).toBe(true);
      }
      expect(item.envVar).toMatch(/^[A-Z0-9_]+$/);
      expect(item.envVar.startsWith('VITE_')).toBe(false);
    }
    expect(getSetupSecretByProviderId('gemini')?.officialUrl).toBe('https://aistudio.google.com/');
  });

  it('builds a clean empty .env template containing zero real or placeholder secret values', () => {
    const tpl = buildCleanEnvTemplate();
    expect(tpl).toContain('GEMINI_API_KEY=');
    expect(tpl).not.toContain('MY_GEMINI_API_KEY');
    expect(tpl).not.toContain('AIza');
    expect(tpl).toContain('https://aistudio.google.com/');
    expect(tpl).toContain('openssl rand -hex 32');
  });

  it('generates cryptographically strong local hex secrets of requested byte length', () => {
    const s1 = generateLocalSecretHex(32);
    const s2 = generateLocalSecretHex(32);
    expect(s1).toMatch(/^[0-9a-f]{64}$/);
    expect(s2).toMatch(/^[0-9a-f]{64}$/);
    expect(s1).not.toBe(s2);
  });

  it('exposes strictly boolean readiness status from /api/v1/config/secrets-status without leaking secret values', async () => {
    const sentinelKey = 'unit-test-only-gemini-sentinel-value-987654';
    process.env['GEMINI_API_KEY'] = sentinelKey;
    process.env['POLYGLOT_PROVENANCE_SECRET'] = 'too-short';

    const app = express();
    app.use('/api/v1/config', configRouter);

    const res = await request(app).get('/api/v1/config/secrets-status');
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);

    const serialized = JSON.stringify(res.body);
    expect(serialized).not.toContain(sentinelKey);
    expect(serialized).not.toContain('too-short');

    const entries = res.body.value.entries as Array<{ envVar: string; configured: boolean }>;
    const geminiEntry = entries.find((e) => e.envVar === 'GEMINI_API_KEY');
    const provEntry = entries.find((e) => e.envVar === 'POLYGLOT_PROVENANCE_SECRET');

    expect(geminiEntry?.configured).toBe(true);
    expect(provEntry?.configured).toBe(false);
  });
});
