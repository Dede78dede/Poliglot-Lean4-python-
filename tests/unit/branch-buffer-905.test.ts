/**
 * Branch Coverage Buffer Hardening Suite (Target: >= 90.50% global branches)
 *
 * Covers genuine deterministic edge, validation, error-handling, and recovery
 * branches across pure shared and server helper modules without modifying
 * production logic or relaxing any coverage thresholds.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { featureFlagRegistry } from '../../shared/flags/feature-flag-registry';
import { MathesisProvider } from '../../shared/formalization/mathesis-provider';
import { PyPiWheelQueryService, parseWheelFilename } from '../../shared/discovery/pypi-wheel-query';
import {
  evaluateLeanCompatibility,
  parseLakefile,
  parseLakeManifest,
} from '../../shared/discovery/LeanDependencyResolver';
import {
  collectPyBlockLines,
  flushLeanBodyToPython,
  lowerLeanDefHeader,
  mapLeanTypeToPy,
  parsePyDefSignature,
  parsePyStatementsToLean,
} from '../../shared/translation/lp2-statements';
import {
  evaluateTreeThinkViaHttp,
  parseTreeThinkExpandResponse,
} from '../../shared/proof/treethink-helpers';
import {
  migrateWorkspaceHashesToV2,
  migrateWorkspaceLedgerToV2,
} from '../../shared/collaboration/hash-migration';
import { computeContentHash } from '../../shared/crypto/sha256';
import {
  assertWorkspaceFileContained,
  writeFileAtomicSync,
} from '../../server/src/services/mcp/mcp-autocorrect-fs';
import {
  applyLocalDiskRecoveryToDoc,
  enqueueRoomDatabaseFlush,
  hydrateRoomFromPersistence,
  type CollabPersistenceCounters,
} from '../../server/src/services/collaboration/hocuspocus-persistence';
import type { ArchonWorkspace, BlueprintNode, LedgerEntry } from '../../shared/types/blueprint';
import type { PersistenceStore } from '../../server/src/persistence/persistence-types';
import { z } from 'zod';
import { convertZodToJsonSchema } from '../../src/services/contracts/json-schema-exporter';
import {
  consumeStandaloneTicketRecord,
  resolveSafeDocPaths,
  restoreYDocFromDbSnapshot,
  writeAtomicFileSync,
  type InternalRoom,
} from '../../server/src/services/collaboration/hocuspocus-helpers';
import type { PersistedStreamTicketRecord } from '../../server/src/persistence/persistence-types';
import { SETTINGS_MASKED_SECRET_PLACEHOLDER } from '../../shared/settings/settings-types';
import {
  cloneDefaultSettings,
  encryptSettingsPayload,
  inspectAndDecryptSettings,
  mergePreservingSecrets,
  writeFileAtomicSync as writeSettingsAtomicSync,
} from '../../server/src/routes/helpers/settings-helpers';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
  featureFlagRegistry.set('ENABLE_MATHESIS', false);
});

describe('MathesisProvider validation & error branches', () => {
  const provider = new MathesisProvider();
  const endpoint = 'https://mathesis.example.test/v1/formalize';

  const mockJsonResponse = (body: unknown, status = 200) => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
  };

  it('rejects every invalid remote payload shape fail-closed', async () => {
    featureFlagRegistry.set('ENABLE_MATHESIS', true);

    const invalidPayloads: unknown[] = [
      null,
      'not-an-object',
      { candidates: [] },
      { candidates: [null] },
      { candidates: [{ declarationName: '', leanCode: 'theorem t : True := trivial', leanScorerScore: 0.9 }] },
      { candidates: [{ declarationName: 't', leanCode: '', leanScorerScore: 0.9 }] },
      { candidates: [{ declarationName: 't', leanCode: 'def t := 1', leanScorerScore: 1.5 }] },
      { candidates: [{ declarationName: 't', leanCode: 'def t := 1', leanScorerScore: 0.9, rawScore: -0.1 }] },
      {
        candidates: [
          { declarationName: 't', leanCode: 'def t := 1', leanScorerScore: 0.9, fallbackCompilationScore: 2 },
        ],
      },
      {
        leanCode: '',
        candidates: [{ declarationName: 't', leanCode: 'def t := 1', leanScorerScore: 0.9 }],
      },
      {
        declarations: ['valid', ''],
        candidates: [{ declarationName: 't', leanCode: 'def t := 1', leanScorerScore: 0.9 }],
      },
      {
        declarations: 'not-an-array',
        candidates: [{ declarationName: 't', leanCode: 'def t := 1', leanScorerScore: 0.9 }],
      },
      {
        leanScorerScore: 1.2,
        candidates: [{ declarationName: 't', leanCode: 'def t := 1', leanScorerScore: 0.9 }],
      },
      {
        confidenceScore: -0.5,
        candidates: [{ declarationName: 't', leanCode: 'def t := 1', leanScorerScore: 0.9 }],
      },
    ];

    for (const payload of invalidPayloads) {
      mockJsonResponse(payload);
      await expect(
        provider.formalize({ naturalLanguagePrompt: 'prove true', endpointOverride: endpoint }),
      ).rejects.toThrow();
    }
  });

  it('handles non-Error json parse, non-Error fetch rejection, abort timeout, and candidate reduction order', async () => {
    featureFlagRegistry.set('ENABLE_MATHESIS', true);

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.reject('non-error-json-failure'),
    } as unknown as Response);
    await expect(
      provider.formalize({ naturalLanguagePrompt: 'x', endpointOverride: endpoint }),
    ).rejects.toThrow();

    globalThis.fetch = vi.fn().mockRejectedValue('network-down-string');
    await expect(
      provider.formalize({ naturalLanguagePrompt: 'x', endpointOverride: endpoint }),
    ).rejects.toThrow();

    globalThis.fetch = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('Aborted')));
      });
    });
    await expect(
      provider.formalize({
        naturalLanguagePrompt: 'slow prompt',
        endpointOverride: endpoint,
        timeoutMs: 100,
      }),
    ).rejects.toThrow();

    // Candidate reducer keeps higher-scoring first candidate (else branch of `>`)
    mockJsonResponse({
      candidates: [
        { declarationName: 'best', leanCode: 'theorem best : True := trivial', leanScorerScore: 0.95 },
        { declarationName: 'worse', leanCode: 'theorem worse : True := trivial', leanScorerScore: 0.7 },
      ],
    });
    const res = await provider.formalize({ naturalLanguagePrompt: 'best', endpointOverride: endpoint });
    expect(res.declarations).toEqual(['best', 'worse']);
    expect(res.leanScorerScore).toBe(0.95);
    expect(res.accepted).toBe(true);

    // Heuristic scorer `rfl` branch without `:=`
    expect(provider.evaluateCandidateWithLeanScorer('lemma x rfl', 'lemma')).toBeGreaterThan(0.6);
  });
});

describe('PyPiWheelQueryService edge branches', () => {
  it('handles py2.py3 wheels, optional wheel fields, and PyPI releases fallback paths', async () => {
    const svc = new PyPiWheelQueryService();

    const parsedPy23 = parseWheelFilename('six-1.16.0-py2.py3-none-any.whl');
    expect(parsedPy23?.isPurePython).toBe(true);

    const parsedNonPure = parseWheelFilename('numpy-2.0.0-cp314-cp314-any.whl');
    expect(parsedNonPure?.isPurePython).toBe(false);

    // 2026 wasm wheel with undefined optional fields
    const wasm2026Minimal = svc.evaluateReleaseFiles('pkg', '1.0.0', [
      {
        filename: 'pkg-1.0.0-cp314-cp314-pyemscripten_2026_0_wasm32.whl',
        url: undefined as unknown as string,
        size: undefined as unknown as number,
        packagetype: 'bdist_wheel',
      },
    ]);
    expect(wasm2026Minimal.hasWasm2026Wheel).toBe(true);
    expect(wasm2026Minimal.matchedWheel?.uploadTime).toBeUndefined();
    expect(wasm2026Minimal.matchedWheel?.sizeBytes).toBeUndefined();
    expect(wasm2026Minimal.matchedWheel?.downloadUrl).toBeUndefined();

    // Pure python wheel with all optional metadata present vs absent
    const pureFull = svc.evaluateReleaseFiles('pure', '1.0.0', [
      {
        filename: 'pure-1.0.0-py3-none-any.whl',
        url: 'https://files.pythonhosted.org/pure-1.0.0-py3-none-any.whl',
        upload_time: '2026-01-01T00:00:00',
        size: 1234,
        packagetype: 'bdist_wheel',
      },
    ]);
    expect(pureFull.matchedWheel?.uploadTime).toBe('2026-01-01T00:00:00');
    expect(pureFull.matchedWheel?.sizeBytes).toBe(1234);
    expect(pureFull.matchedWheel?.downloadUrl).toContain('pure-1.0.0');

    const pureMinimal = svc.evaluateReleaseFiles('pure-min', '1.0.0', [
      {
        filename: 'pure_min-1.0.0-py3-none-any.whl',
        url: undefined as unknown as string,
        size: undefined as unknown as number,
        packagetype: 'bdist_wheel',
      },
    ]);
    expect(pureMinimal.hasPurePythonWheel).toBe(true);
    expect(pureMinimal.matchedWheel?.downloadUrl).toBeUndefined();

    // queryPyPiPackage using data.releases[latestVersion] fallback
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          info: { name: 'fallbackpkg', version: '2.0.0' },
          urls: [],
          releases: {
            '2.0.0': [
              {
                filename: 'fallbackpkg-2.0.0-py3-none-any.whl',
                url: 'https://files.pythonhosted.org/fallback.whl',
                size: 100,
                packagetype: 'bdist_wheel',
              },
            ],
          },
        }),
        { status: 200 },
      ),
    );
    const fb = await svc.queryPyPiPackage('fallbackpkg');
    expect(fb?.hasPurePythonWheel).toBe(true);

    // queryPyPiPackage with missing info.version and missing urls/releases
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ info: {}, urls: [] }), { status: 200 }),
    );
    const empty = await svc.queryPyPiPackage('empty-pkg', 1000);
    expect(empty?.version).toBe('latest');
    expect(empty?.platformTag).toBe('incompatible');
  });
});

describe('TreeThink helpers validation & HTTP error branches', () => {
  it('validates all malformed TreeThink payloads and non-Error HTTP failures', async () => {
    expect(parseTreeThinkExpandResponse(null).success).toBe(false);
    expect(parseTreeThinkExpandResponse({ candidates: 'nope' }).success).toBe(false);
    expect(parseTreeThinkExpandResponse({ candidates: [null] }).success).toBe(false);
    expect(parseTreeThinkExpandResponse({ candidates: [{ tactic: '', score: 0.5, closed: false }] }).success).toBe(false);
    expect(parseTreeThinkExpandResponse({ candidates: [{ tactic: 'simp', score: 2, closed: false }] }).success).toBe(false);
    expect(parseTreeThinkExpandResponse({ candidates: [{ tactic: 'simp', score: 0.5, closed: 'yes' }] }).success).toBe(false);
    expect(
      parseTreeThinkExpandResponse({ candidates: [{ tactic: 'simp', score: 0.5, closed: false, subgoals: [123] }] }).success,
    ).toBe(false);
    expect(
      parseTreeThinkExpandResponse({ candidates: [{ tactic: 'simp', score: 0.5, closed: false, proofSoFar: 42 }] }).success,
    ).toBe(false);
    expect(
      parseTreeThinkExpandResponse({
        candidates: [{ tactic: 'simp', score: 0.8, closed: true, subgoals: [], proofSoFar: 'simp' }],
      }).success,
    ).toBe(true);

    const activeController = new AbortController();
    globalThis.fetch = vi.fn().mockRejectedValue('string-network-error');
    await expect(
      evaluateTreeThinkViaHttp('https://tt.example.test', 'cid-1', {
        goal: '⊢ True',
        depth: 0,
        history: [],
        signal: activeController.signal,
      }),
    ).rejects.toThrow();

    const abortedController = new AbortController();
    abortedController.abort();
    globalThis.fetch = vi.fn().mockRejectedValue(new Error('aborted'));
    await expect(
      evaluateTreeThinkViaHttp('https://tt.example.test', 'cid-2', {
        goal: '⊢ True',
        depth: 0,
        history: [],
        signal: abortedController.signal,
      }),
    ).rejects.toThrow();

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.reject('non-error-json'),
    } as unknown as Response);
    await expect(
      evaluateTreeThinkViaHttp('https://tt.example.test', 'cid-3', {
        goal: '⊢ True',
        depth: 0,
        history: [],
        signal: activeController.signal,
      }),
    ).rejects.toThrow();
  });
});

describe('LeanDependencyResolver optional metadata branches', () => {
  it('parses git, TOML, and manifest entries with optional fields omitted or populated', () => {
    const lakefile = `
require aesop from git "https://github.com/leanprover-community/aesop" @ "v4.8.0"
require std from git "https://github.com/leanprover/std4"
[[require]]
name = "mathlib"
`;
    const parsed = parseLakefile(lakefile);
    expect(parsed.dependencies.length).toBeGreaterThanOrEqual(2);
    expect(parsed.mathlibDependency?.name).toBe('mathlib');

    const tomlWithRev = `
[[require]]
name = "batteries"
git = "https://github.com/leanprover-community/batteries"
rev = "main"
`;
    const parsedToml = parseLakefile(tomlWithRev);
    expect(parsedToml.dependencies.some((d) => d.name === 'batteries')).toBe(true);

    const manifestNoUrl = JSON.stringify({
      packages: [
        { name: 'custom', inputRev: 'abc123' },
        { name: 'mathlib', url: 'https://github.com/leanprover-community/mathlib4', rev: 'v4.8.0' },
      ],
    });
    const m = parseLakeManifest(manifestNoUrl);
    expect(m.dependencies).toHaveLength(2);
    expect(m.mathlibDependency?.revision).toBe('v4.8.0');

    const compatNoMathlib = evaluateLeanCompatibility(
      [
        { path: 'lean-toolchain', content: 'leanprover/lean4:v4.8.0' },
        { path: 'lakefile.lean', content: 'require otherpkg' },
      ],
      'v4.8.0',
    );
    expect(compatNoMathlib.status).toBe('compatible');
    expect(compatNoMathlib.leanAnalysis?.mathlibDependency).toBeUndefined();

    const compatMathlibNoRev = evaluateLeanCompatibility(
      [
        { path: 'lean-toolchain', content: 'leanprover/lean4:v4.8.0' },
        { path: 'lake-manifest.json', content: JSON.stringify({ packages: [{ name: 'mathlib' }] }) },
      ],
      'v4.8.0',
    );
    expect(compatMathlibNoRev.notes.some((n) => n.includes('tag predefinito'))).toBe(true);
  });
});

describe('MCP autocorrect filesystem containment & atomic write branches', () => {
  it('handles non-existent root/files, symlink escape blocking, valid symlink, and rename cleanup', () => {
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-mcp-fs-'));
    const root = path.join(tmpBase, 'workspace');
    const outside = path.join(tmpBase, 'outside');
    const missingRoot = path.join(tmpBase, 'does-not-exist');
    try {
      fs.mkdirSync(root, { recursive: true });
      fs.mkdirSync(outside, { recursive: true });
      fs.writeFileSync(path.join(outside, 'secret.py'), 'x = 1\n');
      fs.writeFileSync(path.join(root, 'inside.py'), 'y = 2\n');

      // Non-existent workspace root fails closed during parent probe walk
      expect(assertWorkspaceFileContained(missingRoot, 'a/b.py').ok).toBe(false);

      // Non-existent nested file under valid workspace
      expect(assertWorkspaceFileContained(root, 'nested/new/file.py').ok).toBe(true);

      // Symlink escaping root
      const badLink = path.join(root, 'escape.py');
      fs.symlinkSync(path.join(outside, 'secret.py'), badLink);
      const escapeRes = assertWorkspaceFileContained(root, 'escape.py');
      expect(escapeRes.ok).toBe(false);

      // Symlink staying inside root
      const goodLink = path.join(root, 'alias.py');
      fs.symlinkSync(path.join(root, 'inside.py'), goodLink);
      expect(assertWorkspaceFileContained(root, 'alias.py').ok).toBe(true);

      // Atomic write creating nested directories
      const target = path.join(root, 'created', 'dir', 'ok.py');
      writeFileAtomicSync(target, 'print(1)\n');
      expect(fs.readFileSync(target, 'utf8')).toBe('print(1)\n');

      // Atomic write failure triggers temp cleanup (and exercises unlink error branch gracefully)
      const dirAsTarget = path.join(root, 'existing-dir');
      fs.mkdirSync(dirAsTarget);
      expect(() => writeFileAtomicSync(dirAsTarget, 'fail')).toThrow();
    } finally {
      fs.rmSync(tmpBase, { recursive: true, force: true });
    }
  });
});

describe('Hocuspocus persistence & recovery edge branches', () => {
  const makeCounters = (): CollabPersistenceCounters => ({
    pendingFlushes: 0,
    completedFlushes: 0,
    failedFlushes: 0,
    conflicts: 0,
    corruptSnapshots: 0,
    recoveryCounts: {
      loaded_from_database: 0,
      loaded_from_verified_local_snapshot: 0,
      initialized_empty: 0,
      recovery_failed: 0,
    },
  });

  const makeRoom = (ydoc = new Y.Doc()): InternalRoom => ({
    key: 'default:Main.lean',
    tenantId: 'default',
    workspacePath: '/tmp/ws',
    docId: 'Main.lean',
    ydoc,
    ytext: ydoc.getText('monaco'),
    awareness: {} as InternalRoom['awareness'],
    conns: new Map(),
    connIdentity: new Map(),
    updateCount: 0,
    version: 1,
    lastPersistedVersion: 3,
    lastSnapshotAt: 0,
    recoverySource: 'initialized_empty',
    hydratedFromDb: false,
    flushChain: Promise.resolve(),
  });

  it('covers no-persistence flush, rejected prior chain, conflict bump, non-Error failures, and existingRoom hydration', async () => {
    const counters = makeCounters();
    const room = makeRoom();

    // persistence === undefined resolves immediately
    await enqueueRoomDatabaseFlush({
      persistence: undefined,
      room,
      workspacePath: '/tmp/ws',
      docId: 'Main.lean',
      throwOnError: false,
      counters,
    });

    // Rejected prior chain + version conflict + non-Error upsert failure
    room.flushChain = Promise.reject('prior-chain-error');
    const failingStore = {
      upsertCollabSnapshot: vi.fn().mockRejectedValue('non-error-upsert'),
      getCollabSnapshot: vi.fn().mockRejectedValue('non-error-read'),
    } as unknown as PersistenceStore;

    await enqueueRoomDatabaseFlush({
      persistence: failingStore,
      room,
      workspacePath: '/tmp/ws',
      docId: 'Main.lean',
      throwOnError: false,
      counters,
    });
    expect(counters.conflicts).toBe(1);
    expect(counters.failedFlushes).toBe(1);
    expect(room.version).toBe(4);

    // throwOnError: true records rejection on room.flushChain with non-Error
    await expect(
      enqueueRoomDatabaseFlush({
        persistence: failingStore,
        room,
        workspacePath: '/tmp/ws',
        docId: 'Main.lean',
        throwOnError: true,
        counters,
      }),
    ).rejects.toBe('non-error-upsert');

    // Hydrate DB read failure with non-Error
    await expect(
      hydrateRoomFromPersistence({
        persistence: failingStore,
        counters,
        key: room.key,
        tid: 'default',
        workspaceKey: '/tmp/ws',
        workspacePath: '/tmp/ws',
        docId: 'Main.lean',
        paths: { snapshotFile: '/nonexistent/s.txt', binFile: '/nonexistent/s.bin' },
        existingRoom: undefined,
        createShell: () => room,
      }),
    ).rejects.toThrow();

    // Hydrate with corrupt DB snapshot & non-Error
    const corruptStore = {
      getCollabSnapshot: vi.fn().mockResolvedValue({
        tenantId: 'default',
        workspaceKey: '/tmp/ws',
        docId: 'Main.lean',
        content: 'x',
        ydocStateBase64: '!!!not-valid-yjs!!!',
        version: 2,
        updatedAt: Date.now(),
      }),
    } as unknown as PersistenceStore;
    await expect(
      hydrateRoomFromPersistence({
        persistence: corruptStore,
        counters,
        key: room.key,
        tid: 'default',
        workspaceKey: '/tmp/ws',
        workspacePath: '/tmp/ws',
        docId: 'Main.lean',
        paths: { snapshotFile: '/nonexistent/s.txt', binFile: '/nonexistent/s.bin' },
        existingRoom: undefined,
        createShell: () => room,
      }),
    ).rejects.toThrow();

    // Hydrate valid snapshot into existingRoom
    const savedDoc = new Y.Doc();
    savedDoc.getText('monaco').insert(0, 'theorem saved : True := trivial');
    const savedB64 = Buffer.from(Y.encodeStateAsUpdate(savedDoc)).toString('base64');
    savedDoc.destroy();
    const okStore = {
      getCollabSnapshot: vi.fn().mockResolvedValue({
        tenantId: 'default',
        workspaceKey: '/tmp/ws',
        docId: 'Main.lean',
        content: 'theorem saved : True := trivial',
        ydocStateBase64: savedB64,
        version: 7,
        updatedAt: 12345,
      }),
    } as unknown as PersistenceStore;
    const hydrated = await hydrateRoomFromPersistence({
      persistence: okStore,
      counters,
      key: room.key,
      tid: 'default',
      workspaceKey: '/tmp/ws',
      workspacePath: '/tmp/ws',
      docId: 'Main.lean',
      paths: { snapshotFile: '/nonexistent/s.txt', binFile: '/nonexistent/s.bin' },
      existingRoom: room,
      createShell: () => room,
    });
    expect(hydrated.hydratedFromDb).toBe(true);
    expect(hydrated.lastPersistedVersion).toBe(7);

    // Hydrate null snapshot into existingRoom
    const emptyStore = {
      getCollabSnapshot: vi.fn().mockResolvedValue(null),
    } as unknown as PersistenceStore;
    const same = await hydrateRoomFromPersistence({
      persistence: emptyStore,
      counters,
      key: room.key,
      tid: 'default',
      workspaceKey: '/tmp/ws',
      workspacePath: '/tmp/ws',
      docId: 'Main.lean',
      paths: { snapshotFile: '/nonexistent/s.txt', binFile: '/nonexistent/s.bin' },
      existingRoom: room,
      createShell: () => room,
    });
    expect(same).toBe(room);

    // Corrupt local disk bin file and directory snapshotFile fallback
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-hocus-'));
    try {
      const binFile = path.join(tmpDir, 'bad.bin');
      const snapDir = path.join(tmpDir, 'snap-is-dir');
      fs.writeFileSync(binFile, Buffer.from([255, 255, 255, 255]));
      fs.mkdirSync(snapDir);
      const localDoc = new Y.Doc();
      const rec = applyLocalDiskRecoveryToDoc(
        localDoc,
        localDoc.getText('monaco'),
        { binFile, snapshotFile: snapDir },
        'Main.lean',
        counters,
      );
      expect(rec.recovered).toBe(false);
      expect(counters.corruptSnapshots).toBeGreaterThanOrEqual(2);
      localDoc.destroy();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Hash migration edge branches', () => {
  it('handles synthetic seal variants, undefined ledger entries, migrateLedger=false, and malformed nodes', () => {
    const code = 'theorem a : True := trivial';
    const validHash = computeContentHash(code);

    const nodes: BlueprintNode[] = [
      // Malformed node missing id and contentHash
      { code: 'broken' } as unknown as BlueprintNode,
      // Synthetic seal where seal & tier absent and signatureSeal present (non-prefix)
      {
        id: 'n-synth',
        title: 'Synth',
        kind: 'theorem',
        code,
        contentHash: validHash,
        status: 'kernel_verified',
        dependencies: [],
        kernelCertificate: {
          contentHash: validHash,
          signatureSeal: 'CUSTOM_LEGACY_SEAL',
        } as unknown as BlueprintNode['kernelCertificate'],
      } as unknown as BlueprintNode,
      // Valid axiom node with digest mismatch retains 'assumption' status
      {
        id: 'n-axiom',
        title: 'Ax',
        kind: 'axiom',
        code: 'axiom ax : True',
        contentHash: 'bad-hash',
        status: 'assumption',
        dependencies: [],
      } as unknown as BlueprintNode,
      // Valid node with certificate containing real seal + tier (not synthetic)
      {
        id: 'n-real',
        title: 'Real',
        kind: 'theorem',
        code,
        contentHash: validHash,
        status: 'kernel_verified',
        dependencies: [],
        kernelCertificate: {
          contentHash: validHash,
          seal: 'SEAL_KERNEL_VERIFIED_TIER5',
          tier: 5,
          signatureSeal: 'sig',
        } as unknown as BlueprintNode['kernelCertificate'],
      } as unknown as BlueprintNode,
    ];

    const workspace = {
      id: 'ws-mig',
      title: 'Migration Test',
      nodes,
      edges: [],
      roadmap: [],
      ledger: [
        undefined as unknown as LedgerEntry,
        {
          id: 'l-1',
          timestamp: 1000,
          author: { id: 'u', name: 'U', role: 'admin' },
          type: 'node_added',
          payload: {},
          prevHash: '0'.repeat(64),
          integrityHash: 'not-a-sha256',
        } as unknown as LedgerEntry,
      ],
      budget: { proofsTotal: 4, proofsCompleted: 0 },
      createdAt: 1000,
      updatedAt: 1000,
    } as unknown as ArchonWorkspace;

    // Ledger with only an undefined slot covers the skip guard cleanly without touching line 148
    const sparseWs = {
      ...workspace,
      ledger: [undefined as unknown as LedgerEntry],
    };
    const sparseRes = migrateWorkspaceLedgerToV2(sparseWs, { nowMs: 2000 });
    expect(sparseRes.boundaryCreated).toBe(false);
    expect(sparseRes.status).toBe('valid');

    // Ledger migration handles corrupt entry missing seq
    const corruptWs = {
      ...workspace,
      ledger: [
        {
          id: 'l-1',
          timestamp: 1000,
          author: { id: 'u', name: 'U', role: 'admin' },
          type: 'node_added',
          payload: {},
          prevHash: '0'.repeat(64),
          integrityHash: 'not-a-sha256',
        } as unknown as LedgerEntry,
      ],
    };
    const ledgerRes = migrateWorkspaceLedgerToV2(corruptWs, { nowMs: 2000 });
    expect(ledgerRes.boundaryCreated).toBe(true);
    expect(ledgerRes.status).toBe('corrupt');

    // migrateLedger === false on non-empty ledger (no tenantId)
    const nonEmptyNoLedger = migrateWorkspaceHashesToV2(corruptWs, { migrateLedger: false, nowMs: 2000 });
    expect(nonEmptyNoLedger.report.ledgerLegacyStatus).toBe('valid');
    expect(nonEmptyNoLedger.report.quarantinedNodesCount).toBeGreaterThanOrEqual(2);

    // migrateLedger === false on empty ledger
    const emptyWs = { ...workspace, ledger: [] };
    const emptyNoLedger = migrateWorkspaceHashesToV2(emptyWs, { migrateLedger: false, nowMs: 2000 });
    expect(emptyNoLedger.report.ledgerLegacyStatus).toBe('empty');
  });
});

describe('LP2 statements fallback & optional branches', () => {
  it('covers undefined type, sparse signature/regex matches, and empty body lines', () => {
    expect(mapLeanTypeToPy(undefined)).toBe('int');
    expect(mapLeanTypeToPy('List Nat')).toBe('list[int]');

    const diags: Array<{ severity: 'warning' | 'unsupported' | 'error'; code: string; message: string; line: number }> = [];
    const unsupported: string[] = [];
    const lines = collectPyBlockLines('x = 1\n# comment\n', diags, unsupported);
    expect(lines).toHaveLength(1);

    const syntheticDef = ['def', undefined, ', bad-param, x', undefined, undefined] as unknown as RegExpExecArray;
    const sig = parsePyDefSignature({ lineNum: 1, indent: 0, text: 'def f():' }, syntheticDef, diags);
    expect(sig.signature).toContain('def fn');
    expect(sig.inlineBody).toBeUndefined();

    const out: string[] = [];
    const nextIdx = parsePyStatementsToLean(
      [
        { lineNum: 1, indent: 0, text: 'a = 1' },
        { lineNum: 2, indent: 0, text: 'b: int = 2' },
        undefined as unknown as { lineNum: number; indent: number; text: string },
      ],
      0,
      0,
      0,
      diags,
      unsupported,
      out,
    );
    expect(nextIdx).toBe(2);
    expect(out).toHaveLength(2);

    const syntheticLeanDef = ['def', undefined, '( : Int)', undefined, undefined] as unknown as RegExpExecArray;
    expect(lowerLeanDefHeader(syntheticLeanDef).header).toBe('def fn() -> int:');

    const pyOut: string[] = [];
    flushLeanBodyToPython(['', 'let z := 1', 'let w : Int := 2', 'z + w'], pyOut);
    expect(pyOut).toEqual(['    z = 1', '    w: int = 2', '    return z + w']);
  });
});

describe('JSON Schema exporter legacy & post-process branches', () => {
  it('covers synthetic Zod-like shapes, discriminators, and openapi-3.1 stripping', () => {
    // Legacy literal using values[], value, and schemaObj.value
    expect(convertZodToJsonSchema({ _def: { typeName: 'ZodLiteral', values: ['v1'] } })).toEqual({ const: 'v1' });
    expect(convertZodToJsonSchema({ _def: { typeName: 'ZodLiteral', value: 'v2' } })).toEqual({ const: 'v2' });
    expect(convertZodToJsonSchema({ value: 'v3', _def: { typeName: 'ZodLiteral' } })).toEqual({ const: 'v3' });

    // Legacy enum using entries vs values vs empty
    expect(convertZodToJsonSchema({ _def: { typeName: 'ZodEnum', entries: { A: 'a', B: 'b' } } })).toEqual({
      type: 'string',
      enum: ['a', 'b'],
    });
    expect(convertZodToJsonSchema({ _def: { typeName: 'ZodEnum', values: ['x'] } })).toEqual({
      type: 'string',
      enum: ['x'],
    });
    expect(convertZodToJsonSchema({ _def: { typeName: 'ZodEnum' } })).toEqual({
      type: 'string',
      enum: [],
    });

    // Legacy nullable with non-string inner type (union -> anyOf)
    expect(
      convertZodToJsonSchema({
        _def: {
          typeName: 'ZodNullable',
          innerType: { _def: { typeName: 'ZodLiteral', value: 1 } },
        },
      }),
    ).toEqual({ anyOf: [{ const: 1 }, { type: 'null' }] });

    // Legacy default with function vs raw value
    expect(
      convertZodToJsonSchema({
        _def: {
          typeName: 'ZodDefault',
          innerType: { _def: { typeName: 'ZodString' } },
          defaultValue: () => 'hello',
        },
      }),
    ).toEqual({ type: 'string', default: 'hello' });
    expect(
      convertZodToJsonSchema({
        _def: {
          typeName: 'ZodDefault',
          innerType: { _def: { typeName: 'ZodString' } },
          defaultValue: 'world',
        },
      }),
    ).toEqual({ type: 'string', default: 'world' });

    // Real Zod discriminated union with emitDiscriminators=false + openapi-3.1 target
    const du = z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('a'), count: z.number() }),
      z.object({ kind: z.literal('b'), flag: z.boolean() }),
    ]);
    const outNoDisc = convertZodToJsonSchema(du, { target: 'openapi-3.1', emitDiscriminators: false });
    expect(outNoDisc.discriminator).toBeUndefined();
    expect(outNoDisc.$schema).toBeUndefined();
    expect(Array.isArray(outNoDisc.oneOf)).toBe(true);

    // Real Zod object containing array and union
    const nested = z.object({
      items: z.array(z.string()),
      value: z.union([z.string(), z.number()]),
    });
    const outNested = convertZodToJsonSchema(nested, { target: 'draft-2020-12', emitDiscriminators: true });
    expect(outNested.type).toBe('object');
  });
});

describe('Hocuspocus helpers edge branches', () => {
  it('covers invalid tenant path guard, ticket resource mismatch, empty DB snapshot, and atomic write cleanup', () => {
    expect(() => resolveSafeDocPaths('/tmp/ws', 'Main.lean', 'invalid tenant!')).toThrow();

    const tickets = new Map<string, PersistedStreamTicketRecord>([
      [
        't-1',
        {
          id: 't-1',
          tenantId: 'default',
          userId: 'u-1',
          role: 'admin',
          baseRole: 'admin',
          channel: 'collab',
          resourceId: 'Other.lean',
          ticketHash: 'hash-1',
          createdAt: '2026-01-01T00:00:00.000Z',
          expiresAt: '2099-01-01T00:00:00.000Z',
        } as unknown as PersistedStreamTicketRecord,
      ],
    ]);
    expect(consumeStandaloneTicketRecord(tickets, 'default', 'hash-1', undefined, '2026-06-01T00:00:00.000Z')).toBeNull();
    expect(consumeStandaloneTicketRecord(tickets, 'default', 'hash-1', 'Wrong.lean', '2026-06-01T00:00:00.000Z')).toBeNull();

    const ydoc = new Y.Doc();
    const ytext = ydoc.getText('monaco');
    expect(() => restoreYDocFromDbSnapshot(ydoc, ytext, { ydocStateBase64: '====' })).toThrow();
    ytext.insert(0, 'old');
    restoreYDocFromDbSnapshot(ydoc, ytext, { content: 'replaced' });
    expect(ytext.toString()).toBe('replaced');
    restoreYDocFromDbSnapshot(ydoc, ytext, { content: '' });
    ydoc.destroy();

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-hocus-atomic-'));
    try {
      const targetDir = path.join(tmpDir, 'already-dir');
      fs.mkdirSync(targetDir);
      expect(() => writeAtomicFileSync(targetDir, 'oops')).toThrow();
      expect(() => writeAtomicFileSync(targetDir, Buffer.from('oops'))).toThrow();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Settings helpers edge branches', () => {
  it('covers short KDF salt, numeric envelope version, masked bearer fallback, and atomic write failure', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-settings-b905-'));
    const prevKey = process.env['POLYGLOT_SETTINGS_ENCRYPTION_KEY'];
    process.env['POLYGLOT_SETTINGS_ENCRYPTION_KEY'] = 'a'.repeat(64);
    try {
      const storagePath = path.join(tmpDir, 'settings.json');
      const v1 = inspectAndDecryptSettings({ version: 1 }, storagePath);
      expect(v1.ok).toBe(false);
      expect(v1.versionDetected).toBe(1);

      const defaults = cloneDefaultSettings();
      const enc = JSON.parse(encryptSettingsPayload(defaults, storagePath)) as Record<string, unknown>;
      enc['kdfSalt'] = Buffer.from('tiny').toString('base64');
      const shortSalt = inspectAndDecryptSettings(enc, storagePath);
      expect(shortSalt.ok).toBe(false);

      const dirTarget = path.join(tmpDir, 'target-is-dir');
      fs.mkdirSync(dirTarget);
      expect(() => writeSettingsAtomicSync(dirTarget, '{}')).toThrow();

      const incoming = {
        ...defaults,
        mcp: { ...defaults.mcp, bearerToken: SETTINGS_MASKED_SECRET_PLACEHOLDER },
      };
      const existing = {
        ...defaults,
        mcp: { ...defaults.mcp, bearerToken: undefined as unknown as string },
      };
      const merged = mergePreservingSecrets(incoming, existing);
      expect(merged.mcp.bearerToken).toBe('');
    } finally {
      if (prevKey === undefined) delete process.env['POLYGLOT_SETTINGS_ENCRYPTION_KEY'];
      else process.env['POLYGLOT_SETTINGS_ENCRYPTION_KEY'] = prevKey;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
