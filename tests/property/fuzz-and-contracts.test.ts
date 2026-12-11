import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import * as fflate from 'fflate';
import { parseWhenClause } from '../../src/services/when/when-parser';
import { evaluateWhenClause } from '../../src/services/when/when-clause';
import { parseLeanProjectSyntax } from '../../server/src/services/lean-parser-fallback';
import {
  extractBlueprintDAG,
  assignTopologicalLayers,
} from '../../shared/collaboration/blueprint-extractor';
import { redactSensitiveData } from '../../shared/logging/logger';
import { lp2Adapter } from '../../src/services/translation/lp2-adapter';
import { featureFlagRegistry } from '../../shared/flags/feature-flag-registry';
import { validateZipEntries } from '../../shared/archive/zip-validator';
import { WorkspaceArchiveService } from '../../server/src/services/workspace/workspace-archive-service';
import {
  LeanExecuteRequestSchema,
  ProofReuseQuerySchema,
  SpeculativeProbeRequestSchema,
  TelemetrySpanPayloadSchema,
} from '../../src/types/contracts';
import { PolyglotSettingsSchema } from '../../src/services/settings/settings-schema';
import { DEFAULT_SETTINGS } from '../../src/services/settings/settings-types';

describe('Fuzzing, Epistemic Contract & Boundary Property Suite (fast-check)', () => {
  it('when-parser & evaluateWhenClause handle arbitrary fuzzed strings without unhandled crashes', () => {
    fc.assert(
      fc.property(fc.string({ minLength: 0, maxLength: 80 }), (expr) => {
        try {
          const ast = parseWhenClause(expr);
          const result = evaluateWhenClause(expr, {
            editorHasSelection: true,
            lang: 'lean4',
            mode: 'edit',
          });
          return ast !== undefined && typeof result === 'boolean';
        } catch (err) {
          return err instanceof Error && typeof err.message === 'string';
        }
      }),
      { numRuns: 300 }
    );
  });

  it('lean-parser-fallback never crashes on arbitrary syntax and strictly preserves verified=false, fallback=true', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            path: fc.constantFrom('Main.lean', 'Helper.lean', 'lakefile.lean', 'notes.txt', 'test.py'),
            content: fc.string({ minLength: 0, maxLength: 160 }),
          }),
          { minLength: 0, maxLength: 5 }
        ),
        (files) => {
          const res = parseLeanProjectSyntax(files);
          return (
            res.verified === false &&
            res.fallback === true &&
            (res.status === 'success' || res.status === 'error') &&
            Array.isArray(res.errors)
          );
        }
      ),
      { numRuns: 250 }
    );
  });

  it('blueprint-extractor computes valid DAGs on arbitrary Lean/Python files and detects cyclic graphs', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            path: fc.constantFrom('A.lean', 'B.lean', 'witness.py'),
            content: fc.oneof(
              fc.string({ minLength: 0, maxLength: 120 }),
              fc.constant('theorem t1 : True := trivial\ndef d1 : Nat := 1\nlemma l1 : True := by sorry'),
              fc.constant('def test_witness():\n    # targets: t1\n    assert True')
            ),
          }),
          { minLength: 0, maxLength: 4 }
        ),
        (files) => {
          const dag = extractBlueprintDAG(files);
          return (
            Array.isArray(dag.nodes) &&
            Array.isArray(dag.edges) &&
            dag.layersCount >= 1 &&
            typeof dag.acyclic === 'boolean' &&
            Number.isFinite(dag.hybridComplexityScore)
          );
        }
      ),
      { numRuns: 200 }
    );

    const cyclicNodes = [
      {
        id: 'n1',
        name: 'n1',
        kind: 'theorem' as const,
        language: 'lean4' as const,
        filePath: 'A.lean',
        lineRange: { start: 1, end: 2 },
        signature: 'theorem n1',
        status: 'unproven' as const,
        code: 'theorem n1 : True := by sorry',
        contentHash: 'h1',
        complexityWeight: 1,
        layer: 0,
      },
      {
        id: 'n2',
        name: 'n2',
        kind: 'theorem' as const,
        language: 'lean4' as const,
        filePath: 'A.lean',
        lineRange: { start: 3, end: 4 },
        signature: 'theorem n2',
        status: 'unproven' as const,
        code: 'theorem n2 : True := by sorry',
        contentHash: 'h2',
        complexityWeight: 1,
        layer: 0,
      },
    ];
    const cyclicRes = assignTopologicalLayers(cyclicNodes, [
      { id: 'e1', from: 'n1', to: 'n2', role: 'theorem_dependency', description: '1->2' },
      { id: 'e2', from: 'n2', to: 'n1', role: 'theorem_dependency', description: '2->1' },
    ]);
    expect(cyclicRes.acyclic).toBe(false);
  });

  it('redactSensitiveData neutralizes arbitrary nested tokens, bearer headers, query params, and circular graphs', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 8, maxLength: 40 }).filter((s) => /^[a-zA-Z0-9._-]+$/.test(s)),
        fc.constantFrom('token', 'apiKey', 'api_key', 'secret', 'password', 'authorization', 'rawToken'),
        (secretVal, secretKey) => {
          const nested: Record<string, unknown> = {
            safeField: 'hello-world',
            [secretKey]: secretVal,
            authHeader: `Bearer ${secretVal}`,
            callbackUrl: `https://example.test/cb?api_key=${secretVal}&other=1`,
            deep: [{ nestedSecret: secretVal, bearerToken: secretVal }],
          };
          nested.self = nested;

          const serialized = JSON.stringify(redactSensitiveData(nested));
          return (
            !serialized.includes(secretVal) &&
            serialized.includes('[REDACTED]') &&
            serialized.includes('[Circular]')
          );
        }
      ),
      { numRuns: 200 }
    );
  });

  it('LP2Adapter respects epistemic containment across arbitrary fuzzed inputs', async () => {
    const prev = featureFlagRegistry.isEnabled('ENABLE_LP2');
    featureFlagRegistry.set('ENABLE_LP2', true);
    try {
      await fc.assert(
        fc.asyncProperty(fc.string({ minLength: 0, maxLength: 140 }), async (snippet) => {
          const res = await lp2Adapter.pyToLean(snippet);
          const record = res as unknown as Record<string, unknown>;
          return (
            res.source === 'lp2' &&
            res.requiresFidelityCheck === true &&
            record.verified === undefined &&
            record.seal === undefined &&
            typeof res.translated === 'string' &&
            Array.isArray(res.diagnostics)
          );
        }),
        { numRuns: 100 }
      );
    } finally {
      featureFlagRegistry.set('ENABLE_LP2', prev);
    }
  });

  it('WorkspaceArchiveService rejects tampered archive bytes and arbitrary path-traversal ZIP entries', () => {
    const svc = new WorkspaceArchiveService();
    fc.assert(
      fc.property(
        fc
          .string({ minLength: 1, maxLength: 40 })
          .filter(
            (s) =>
              !s.includes('\0') &&
              !s.includes('/') &&
              !s.includes('\\') &&
              !s.includes('..') &&
              !s.endsWith('.')
          ),
        (filename) => {
          const exported = svc.exportWorkspace(
            { workspaceId: 'prop-ws', workspaceName: 'Prop WS' },
            { [`${filename}.lean`]: 'theorem prop_ok : True := trivial' },
            {},
            'corr-prop'
          );

          const cleanInspect = svc.inspectArchive(exported.archiveData, 'corr-prop');
          if (!cleanInspect.valid) return false;

          const unzipped = fflate.unzipSync(exported.archiveData);
          const vfsKey = `vfs/${filename}.lean`;
          unzipped[vfsKey] = fflate.strToU8('theorem tampered : False := sorry');
          const tamperedZip = fflate.zipSync(unzipped);
          const tamperedInspect = svc.inspectArchive(tamperedZip, 'corr-prop');
          return (
            tamperedInspect.valid === false &&
            tamperedInspect.errors.some((e) => e.includes('Checksum mismatch'))
          );
        }
      ),
      { numRuns: 30 }
    );

    expect(() =>
      svc.exportWorkspace(
        { workspaceId: 'prop-ws', workspaceName: 'Prop WS' },
        { '..lean': 'theorem bad : True := trivial' },
        {},
        'corr-prop'
      )
    ).toThrow();

    fc.assert(
      fc.property(fc.integer({ min: 200, max: 10000 }), (badSize) => {
        const invalidNull = validateZipEntries([{ path: 'bad\0file.lean', uncompressedSize: 10 }], 10);
        const oversized = validateZipEntries([{ path: 'huge.bin', uncompressedSize: badSize * 1024 * 1024 }], 100);
        return invalidNull.valid === false && oversized.valid === false;
      }),
      { numRuns: 60 }
    );
  });

  it('Zod API request schemas reject invalid bounds, prototype pollution keys, and oversized payloads', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -1000, max: 999 }),
        fc.string({ minLength: 1, maxLength: 30 }),
        (badTimeout, badUrl) => {
          const badLean = LeanExecuteRequestSchema.safeParse({
            code: 'def x := 1',
            timeoutMs: badTimeout,
          });
          const badReuse = ProofReuseQuerySchema.safeParse({
            goal: badUrl,
            leanToolchain: 'v4.35.0',
            minSimilarity: 1.5,
          });
          const badTelemetry = TelemetrySpanPayloadSchema.safeParse({
            traceId: 'short',
            spanId: 'short',
            name: '',
            startTime: 10,
            endTime: 5,
            durationMs: -1,
            attributes: {},
            status: { code: 'OK' },
            events: [],
          });
          const badSpeculative = SpeculativeProbeRequestSchema.safeParse({
            tactics: Array.from({ length: 12 }, (_, i) => `tactic_${i}`),
          });
          return (
            !badLean.success &&
            !badReuse.success &&
            !badTelemetry.success &&
            !badSpeculative.success
          );
        }
      ),
      { numRuns: 100 }
    );

    const pollutedSettings = JSON.parse(
      `{"editor":{"tabSize":2,"fontSize":14,"fontFamily":"monospace","lineNumbers":true,"wordWrap":false,"minimap":false},"__proto__":{"polluted":true}}`
    ) as unknown;
    expect(PolyglotSettingsSchema.safeParse(pollutedSettings).success).toBe(false);
    expect(PolyglotSettingsSchema.safeParse(DEFAULT_SETTINGS).success).toBe(true);
  });
});
