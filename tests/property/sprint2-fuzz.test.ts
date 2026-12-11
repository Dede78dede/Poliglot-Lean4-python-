import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import os from 'node:os';
import path from 'node:path';
import { validateProofSearchQuery } from '../../shared/proof/proof-search-validator';
import { runDeterministicPythonFixer } from '../../shared/autocorrect/python-deterministic-fixer';
import {
  DEFAULT_SETTINGS,
  SETTINGS_MASKED_SECRET_PLACEHOLDER,
} from '../../shared/settings/settings-types';
import {
  encryptSettingsPayload,
  decryptSettingsPayload,
  mergePreservingSecrets,
  sanitizeSettingsForResponse,
} from '../../server/src/routes/settings';
import { HocuspocusServer } from '../../server/src/services/collaboration/hocuspocus-server';

describe('Sprint 2 Property & Fuzzing Suite (fast-check)', () => {
  it('validateProofSearchQuery rejects control characters, unbalanced delimiters, and >10k payloads cleanly', () => {
    fc.assert(
      fc.property(fc.string({ minLength: 0, maxLength: 300 }), (raw) => {
        const res = validateProofSearchQuery(raw);
        expect(typeof res.valid).toBe('boolean');
        if (!res.valid) {
          expect(res.errorCode).toBeDefined();
        }
        return true;
      }),
      { numRuns: 300 }
    );

    expect(validateProofSearchQuery('').valid).toBe(true);
    expect(validateProofSearchQuery('a'.repeat(10001)).errorCode).toBe('QUERY_TOO_LONG');
    expect(validateProofSearchQuery('Nat.add\x07zero').errorCode).toBe('CONTROL_CHARACTERS_NOT_ALLOWED');
    expect(validateProofSearchQuery('Nat.add (a b').errorCode).toBe('UNBALANCED_DELIMITERS');
  });

  it('runDeterministicPythonFixer is idempotent across arbitrary Python snippets', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.oneof(
            fc.constant('import os'),
            fc.constant('import sys\nimport json\nprint(sys.version, json.dumps({}))'),
            fc.constant('def foo(x):\n    return x'),
            fc.constant('if x: return y'),
            fc.string({ minLength: 0, maxLength: 60 }).filter((s) => !s.includes('\0'))
          ),
          { minLength: 1, maxLength: 6 }
        ),
        (lines) => {
          const code = lines.join('\n');
          const first = runDeterministicPythonFixer(code);
          const second = runDeterministicPythonFixer(first.correctedCode);
          expect(typeof first.correctedCode).toBe('string');
          expect(second.correctedCode).toBe(first.correctedCode);
          return true;
        }
      ),
      { numRuns: 150 }
    );
  });

  it('settings AES-256-GCM encryption, masking, and masked-secret preservation hold under arbitrary secrets', () => {
    process.env.POLYGLOT_SETTINGS_ENCRYPTION_KEY = 'sprint2-property-test-encryption-key';

    fc.assert(
      fc.property(
        fc
          .string({ minLength: 12, maxLength: 48 })
          .filter((s) => /^[A-Za-z0-9_-]+$/.test(s) && s !== SETTINGS_MASKED_SECRET_PLACEHOLDER),
        fc
          .string({ minLength: 12, maxLength: 48 })
          .filter((s) => /^[A-Za-z0-9_-]+$/.test(s) && s !== SETTINGS_MASKED_SECRET_PLACEHOLDER),
        (providerKey, mcpToken) => {
          const original = {
            ...DEFAULT_SETTINGS,
            providers: {
              ...DEFAULT_SETTINGS.providers,
              gemini: {
                ...DEFAULT_SETTINGS.providers.gemini,
                apiKey: providerKey,
              },
            },
            mcp: {
              ...DEFAULT_SETTINGS.mcp,
              bearerToken: mcpToken,
            },
          };

          const masked = sanitizeSettingsForResponse(original);
          expect(masked.providers.gemini?.apiKey).toBe(SETTINGS_MASKED_SECRET_PLACEHOLDER);
          expect(masked.mcp.bearerToken).toBe(SETTINGS_MASKED_SECRET_PLACEHOLDER);
          expect(JSON.stringify(masked)).not.toContain(providerKey);
          expect(JSON.stringify(masked)).not.toContain(mcpToken);

          const merged = mergePreservingSecrets(masked, original);
          expect(merged.providers.gemini?.apiKey).toBe(providerKey);
          expect(merged.mcp.bearerToken).toBe(mcpToken);

          const encryptedJson = encryptSettingsPayload(merged);
          expect(encryptedJson).not.toContain(providerKey);
          expect(encryptedJson).not.toContain(mcpToken);

          const decrypted = decryptSettingsPayload(JSON.parse(encryptedJson));
          expect(decrypted?.providers.gemini?.apiKey).toBe(providerKey);
          expect(decrypted?.mcp.bearerToken).toBe(mcpToken);
          return true;
        }
      ),
      { numRuns: 50 }
    );
  });

  it('HocuspocusServer assertSafeDocId blocks path separators, parent traversals, and null bytes across fuzzed docIds', () => {
    const server = new HocuspocusServer();
    const rootWorkspace = path.join(os.tmpdir(), 'polyglot-docid-fuzz');

    fc.assert(
      fc.property(fc.string({ minLength: 0, maxLength: 60 }), (docId) => {
        const hasUnsafe =
          docId.trim().length === 0 ||
          docId.includes('\0') ||
          docId.includes('..') ||
          docId.includes('/') ||
          docId.includes('\\') ||
          docId === '.' ||
          docId === '';

        try {
          const paths = server.assertSafeDocId(rootWorkspace, docId);
          expect(hasUnsafe).toBe(false);
          expect(paths.snapshotFile.startsWith(paths.collabDir + path.sep)).toBe(true);
          expect(paths.binFile.startsWith(paths.collabDir + path.sep)).toBe(true);
        } catch {
          expect(hasUnsafe).toBe(true);
        }
        return true;
      }),
      { numRuns: 200 }
    );
  });
});
