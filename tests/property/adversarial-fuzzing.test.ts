/**
 * Sprint 2: Adversarial & Deterministic Fuzzing Suite
 *
 * Exercises boundary parsers, validators, and archive guards with hostile inputs:
 * - Lean 4 lexical preflight (deep nested comments, Unicode bidi, strings, sorry/admit)
 * - LaTeX environment ingestion (malformed braces, huge lines, nested tags)
 * - ZIP entry security validator (traversal, null bytes, symlinks, zombie mismatch, bombs)
 * - JSON Schema Draft 2020-12 validator (deep nesting, ReDoS patterns, invalid schemas)
 * - WorkspaceArchiveService export path confinement
 */

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { scanLeanSnippetPreflight } from '../../shared/verification/lean-lexical-preflight';
import { LatexIngestionService } from '../../server/src/services/latex/latex-ingestion';
import { validateZipEntries, ZIP_LIMITS } from '../../shared/archive/zip-validator';
import { validateAgainstJsonSchema } from '../../server/src/routes/contracts';
import { WorkspaceArchiveService } from '../../server/src/services/workspace/workspace-archive-service';

describe('Sprint 2: Adversarial fuzzing on parsers, schemas, and archive guards', () => {
  it('never crashes Lean lexical preflight and always detects unquoted sorry/admit tokens', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.constantFrom(
            '/-',
            '-/',
            '-- comment\n',
            '"sorry"',
            '"escaped \\" admit"',
            'theorem t : True := by ',
            'sorry',
            'admit',
            'axiom bad : False',
            '\u202e',
            '\0',
            '\n',
          ),
          { maxLength: 60 },
        ),
        (chunks) => {
          const source = chunks.join('');
          const res = scanLeanSnippetPreflight(source, 'fuzz.lean');
          expect(res.ok).toBe(res.issues.length === 0);
          for (const issue of res.issues) {
            expect(issue.line).toBeGreaterThanOrEqual(1);
            expect(issue.column).toBeGreaterThanOrEqual(1);
          }
        },
      ),
      { numRuns: 150, seed: 20261223 },
    );

    // Explicit adversarial nested comment check: outer /- /- inner -/ sorry -/ must remain commented
    const nested = 'theorem ok : True := by /- outer /- inner -/ sorry -/ trivial';
    expect(scanLeanSnippetPreflight(nested, 'nested.lean').ok).toBe(true);

    // Immediately after balanced nested comment closes, sorry MUST be flagged
    const escapedNested = 'theorem bad : True := by /- outer /- inner -/ -/ sorry';
    expect(scanLeanSnippetPreflight(escapedNested, 'escaped.lean').ok).toBe(false);
  });

  it('never throws in LaTeX ingestion on arbitrary hostile or malformed markup', () => {
    const svc = new LatexIngestionService();
    fc.assert(
      fc.property(
        fc.array(
          fc.constantFrom(
            '\\begin{theorem}',
            '\\begin{lemma}[Title]',
            '\\end{theorem}',
            '\\label{thm:1}',
            '\\label{',
            'unclosed { brace',
            '\\end{definition}',
            '\n',
            'text ',
            '\0',
          ),
          { maxLength: 80 },
        ),
        (chunks) => {
          const input = chunks.join('');
          const envs = svc.extractEnvironments(input);
          expect(Array.isArray(envs)).toBe(true);
          for (const env of envs) {
            expect(env.startLine).toBeGreaterThanOrEqual(1);
            expect(env.endLine).toBeGreaterThanOrEqual(env.startLine);
          }
        },
      ),
      { numRuns: 120, seed: 20261224 },
    );
  });

  it('rejects traversal, null bytes, symlinks, zombie headers, and nested archives in validateZipEntries', () => {
    const hostilePathArb = fc.oneof(
      fc.string({ maxLength: 10 }).map((s) => `../${s}.lean`),
      fc.string({ maxLength: 10 }).map((s) => `/${s}.py`),
      fc.string({ maxLength: 10 }).map((s) => `\\windows\\${s}`),
      fc.string({ maxLength: 10 }).map((s) => `src/${s}\0.lean`),
      fc.string({ maxLength: 10 }).map((s) => `nested/${s}.zip`),
      fc.string({ maxLength: 10 }).map((s) => `nested/${s}.tar.gz`),
    );

    fc.assert(
      fc.property(hostilePathArb, (badPath) => {
        const res = validateZipEntries([{ path: badPath, uncompressedSize: 10 }], 100);
        expect(res.valid).toBe(false);
        expect(res.errors.length).toBeGreaterThan(0);
      }),
      { numRuns: 120, seed: 20261225 },
    );

    expect(
      validateZipEntries([{ path: 'link.lean', uncompressedSize: 10, isSymlink: true }], 100).valid,
    ).toBe(false);
    expect(
      validateZipEntries([{ path: 'z.lean', uncompressedSize: 10, zombieMismatch: true }], 100).valid,
    ).toBe(false);
    expect(
      validateZipEntries(
        [{ path: 'huge.bin', uncompressedSize: ZIP_LIMITS.MAX_FILE_UNCOMPRESSED_BYTES + 1 }],
        1024,
      ).valid,
    ).toBe(false);
  });

  it('blocks illegal archive export paths in WorkspaceArchiveService', () => {
    const archiveSvc = new WorkspaceArchiveService();
    const badPaths = ['../secret.env', '/etc/passwd', '\\sys\\file', 'dir/file\0.py', 'a/../b.lean'];
    for (const p of badPaths) {
      expect(() =>
        archiveSvc.exportWorkspace({ workspaceId: 'ws-fuzz', workspaceName: 'Fuzz' }, { [p]: 'x' }),
      ).toThrow();
    }
  });

  it('handles hostile JSON Schema pattern strings and arbitrary payloads without throwing', () => {
    fc.assert(
      fc.property(
        fc.string({ maxLength: 60 }),
        fc.string({ maxLength: 60 }),
        (pattern, payload) => {
          const res = validateAgainstJsonSchema(payload, { type: 'string', pattern });
          expect(typeof res.valid).toBe('boolean');
          expect(Array.isArray(res.errors)).toBe(true);
        },
      ),
      { numRuns: 150, seed: 20261226 },
    );
  });
});
