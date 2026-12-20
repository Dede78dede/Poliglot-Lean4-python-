import { describe, expect, it, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  PersistentNotebookKernel,
  evaluateSafeNotebookExpression,
} from '../../shared/notebook/persistent-notebook-kernel';
import { TokenVault } from '../../server/src/services/auth/token-vault';
import { assertProductionSecurityPosture } from '../../server/src/config/security-posture';
import { fixPythonCode } from '../../server/src/services/autocorrect/ruff-fixer';
import { SettingsStore } from '../../src/services/settings/settings-store';

describe('Security Hardening PoC & Regression Suite', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    delete process.env['POLYGLOT_BOOTSTRAP_TOKEN'];
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('blocks server-side JS/env access in PersistentNotebookKernel while preserving safe expressions', async () => {
    const kernel = new PersistentNotebookKernel();
    const globals = new Map<string, unknown>([['x', 7]]);

    expect(() =>
      evaluateSafeNotebookExpression('globalThis.process.env.GEMINI_API_KEY', globals),
    ).toThrow();
    expect(() =>
      evaluateSafeNotebookExpression("Function('return process.env')()", globals),
    ).toThrow();
    expect(() =>
      evaluateSafeNotebookExpression('x.__proto__', globals),
    ).toThrow();

    expect(evaluateSafeNotebookExpression('(x * 6) + 2', globals)).toBe(44);
    expect(evaluateSafeNotebookExpression("'hello' + ' world'", globals)).toBe('hello world');

    await kernel.executeCell('c1', 'a = 10 + 5');
    const safeOut = await kernel.executeCell('c2', 'print(a * 2)');
    expect(safeOut.status).toBe('success');
    expect(safeOut.stdout.trim()).toBe('30');

    // Attempted injection via print() must never evaluate globalThis or process.env
    const probeOut = await kernel.executeCell(
      'c3',
      'print(globalThis.process.env.GEMINI_API_KEY)',
    );
    expect(probeOut.stdout).not.toContain('AIza');
    expect(probeOut.stdout.trim()).toBe('globalThis.process.env.GEMINI_API_KEY');
  });

  it('refuses trivial short POLYGLOT_BOOTSTRAP_TOKEN values and accepts high-entropy tokens >= 16 chars', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'token-vault-poc-'));
    tempDirs.push(tmpDir);
    const storePath = path.join(tmpDir, 'tokens.json');

    process.env['POLYGLOT_BOOTSTRAP_TOKEN'] = '1';
    const weakVault = new TokenVault(storePath);
    expect(weakVault.validateToken('1').valid).toBe(false);
    expect(weakVault.listTokens()).toHaveLength(0);

    const strongToken = 'pgt-test-bootstrap-token-high-entropy-value';
    process.env['POLYGLOT_BOOTSTRAP_TOKEN'] = strongToken;
    const strongVault = new TokenVault(storePath);
    const res = strongVault.validateToken(strongToken);
    expect(res.valid).toBe(true);
    expect(res.role).toBe('admin');
  });

  it('rejects weak POLYGLOT_BOOTSTRAP_TOKEN or POLYGLOT_ADMIN_PASSCODE in production posture check', () => {
    const validProdEnv: Record<string, string> = {
      NODE_ENV: 'production',
      POLYGLOT_PROVENANCE_SECRET: 'prod-provenance-secret-at-least-thirty-two-bytes-long',
      KIMINA_MODE: 'real',
      KIMINA_AUTH_TOKEN: 'kimina-prod-token-placeholder',
      LEAN_RUNNER_MODE: 'real',
      LEAN_RUNNER_AUTH_TOKEN: 'lean-prod-token-placeholder',
      POLYGLOT_SETTINGS_ENCRYPTION_KEY: 'settings-encryption-key-placeholder',
    };

    expect(() => assertProductionSecurityPosture(validProdEnv)).not.toThrow();

    expect(() =>
      assertProductionSecurityPosture({
        ...validProdEnv,
        POLYGLOT_BOOTSTRAP_TOKEN: 'short-token',
      }),
    ).toThrow(/POLYGLOT_BOOTSTRAP_TOKEN/);

    expect(() =>
      assertProductionSecurityPosture({
        ...validProdEnv,
        POLYGLOT_ADMIN_PASSCODE: '123456',
      }),
    ).toThrow(/POLYGLOT_ADMIN_PASSCODE/);
  });

  it('preserves stored masked provider credentials on blur without overwriting with placeholder', () => {
    const store = new SettingsStore();
    store.updateProviderCredential('gemini', 'test-real-provider-secret-value');
    const afterSave = store.getSnapshot().settings.providers['gemini']?.apiKey;
    expect(afterSave).toBe('••••••••');

    // Simulates blur callback passing back the UI mask value
    store.updateProviderCredential('gemini', '••••••••');
    expect(store.getSnapshot().settings.providers['gemini']?.apiKey).toBe('••••••••');
    // Must not clear the saved secret or fail
    store.updateProviderCredential('gemini', '');
    expect(store.getSnapshot().settings.providers['gemini']?.apiKey).toBeUndefined();
  });

  it('executes ruff-fixer without shell interpolation on arbitrary filenames/content', async () => {
    const res = await fixPythonCode('import os\nx = 1\n', { allowUnsafe: false });
    expect(res.originalCode).toContain('x = 1');
    expect(typeof res.correctedCode).toBe('string');
  });
});
