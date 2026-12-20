import { describe, it, expect, vi, afterEach } from 'vitest';
import { z } from 'zod';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import * as fflate from 'fflate';
import * as Y from 'yjs';

import {
  convertZodToJsonSchema,
  exportJsonSchema,
  exportAllBoundarySchemas,
} from '../../src/services/contracts/json-schema-exporter';
import { GitHubProvider } from '../../src/services/storage/github-provider';
import { ChatStore } from '../../src/services/chat/chat-store';
import { registerFullMcpServerTools, FULL_MCP_SERVER_TOOLS } from '../../server/src/services/mcp/mcp-server';
import { mcpServerRegistry } from '../../shared/mcp/mcp-server-registry';
import { LP2Adapter } from '../../src/services/translation/lp2-adapter';
import { LocalFileSystemProvider } from '../../src/services/storage/local-fs-provider';
import { HocuspocusServer } from '../../server/src/services/collaboration/hocuspocus-server';
import {
  BrowserOpfsAdapter,
  MemoryOpfsAdapter,
  fetchPyodideAssetWithFallback,
  PYODIDE_VERSION,
} from '../../src/workers/pyodide-opfs-cache';
import { BlueprintWorkspaceClient } from '../../src/services/collaboration/blueprint-workspace-client';
import { DefaultLeanBeamClient, toLeanBeamProofOutcome } from '../../src/services/mcp/lean-beam-client';
import { BackendOtelEngine } from '../../src/services/telemetry/otel-backend';
import { WorkspaceArchiveService } from '../../server/src/services/workspace/workspace-archive-service';
import { LeanLspClient } from '../../src/services/mcp/lean-lsp-client';
import { Tier1AstCache } from '../../src/services/memory/tier1-ast-cache';
import { Tier2InteractiveBuffer } from '../../src/services/memory/tier2-interactive-buffer';
import { ScheduledWorkflowsService } from '../../src/services/automation/scheduled-workflows';
import { ConfigManager } from '../../src/services/config/config-manager';
import { contextUpdaters } from '../../src/services/context/context-updaters';
import { BibliographyService } from '../../src/services/document/bibliography';
import { CitationCffService } from '../../src/services/document/citation-cff';
import { StreamableHttpRateLimiter, StreamableHttpServerHandler } from '../../server/src/services/mcp/streamable-http';
import { TokenVault as AuthTokenVault } from '../../server/src/services/auth/token-vault';
import { TokenVault as StorageTokenVault } from '../../src/services/storage/webcrypto-keystore';
import { StructuralDiffEngine } from '../../src/services/diff/structural-diff';
import { SettingsStore } from '../../src/services/settings/settings-store';
import {
  parseLeanToolchain,
  parseLakefile,
  parseLakeManifest,
  evaluateLeanCompatibility,
} from '../../src/services/discovery/LeanDependencyResolver';
import { MathesisProvider } from '../../src/services/formalization/mathesis-provider';
import { UnifiedSearchService } from '../../src/services/search/unified-search-service';
import { SemanticSearchRegistry } from '../../src/services/search/semantic-search-provider';
import { StructuredLogger, redactSensitiveData, runWithTraceContext } from '../../shared/logging/logger';
import { BrowserOtelTracer } from '../../src/services/telemetry/otel-browser';
import { featureFlagRegistry } from '../../shared/flags/feature-flag-registry';

describe('Src Services Wave 8 Branch Closure', () => {
  const tmpDirs: string[] = [];
  const origLocalStorage = globalThis.localStorage;
  const origWindow = (globalThis as { window?: unknown }).window;

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    featureFlagRegistry.reset();
    Object.defineProperty(globalThis, 'localStorage', { value: origLocalStorage, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'window', { value: origWindow, configurable: true, writable: true });
    for (const dir of tmpDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('covers json-schema-exporter, lp2-adapter, bibliography, citation-cff, structural-diff & LeanDependencyResolver branches', async () => {
    // json-schema-exporter
    expect(convertZodToJsonSchema(null)).toEqual({});
    expect(convertZodToJsonSchema({})).toEqual({});
    expect(convertZodToJsonSchema({ _def: { typeName: 'ZodUnknownType' } })).toEqual({ type: 'object' });
    const complexSchema = z.object({
      s: z.string().min(2).max(10),
      n: z.number().int().min(1).max(9).nonnegative(),
      b: z.boolean(),
      lit: z.literal('fixed'),
      en: z.enum(['a', 'b']),
      arr: z.array(z.string()),
      opt: z.string().optional(),
      defVal: z.string().default('hi'),
      union: z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('x'), v: z.number() }),
        z.object({ kind: z.literal('y'), w: z.boolean() }),
      ]),
    });
    const convertedNoDisc = convertZodToJsonSchema(complexSchema, { emitDiscriminators: false });
    expect(convertedNoDisc.type).toBe('object');
    expect(exportJsonSchema(complexSchema, { target: 'openapi-3.1', emitDiscriminators: true })).toBeTruthy();
    const allBoundary = exportAllBoundarySchemas();
    expect(Object.keys(allBoundary).length).toBeGreaterThan(0);

    // lp2-adapter
    const lp2 = new LP2Adapter();
    expect(typeof lp2.isEnabled()).toBe('boolean');
    featureFlagRegistry.set('ENABLE_LP2', true);
    const emptyPy = await lp2.pyToLean('');
    expect(emptyPy.source).toBe('lp2');
    const richPy = await lp2.pyToLean([
      '# comment',
      'def helper(a: int, b: float, c: bool, d: str, e: list[int], f) -> int:',
      '    # nested comment',
      '    if a <= 10 and b >= 1.5 or a != 0:',
      '        return helper(a, b, c, d, e, "ok")',
      '    else:',
      '        return (a + 1)',
      '',
      'for i in range(5):',
      '    x = 1',
      'class Foo:',
      '    pass',
      'import math',
    ].join('\n'));
    expect(richPy.translated.length).toBeGreaterThan(0);
    const richLean = await lp2.leanToPy([
      '-- lean comment',
      'def addOne (x : Int) (y : Float) (b : Bool) (s : String) (xs : List Int) : Int :=',
      '  if x ≤ 10 ∧ x ≥ 0 ∨ x ≠ 1 then x + 1 else x',
      'theorem t1 : 1 = 1 := by sorry',
      'let val := (true && false || !true)',
    ].join('\n'));
    expect(richLean.translated.length).toBeGreaterThan(0);
    expect((await lp2.leanToPy('')).source).toBe('lp2');

    // bibliography & citation-cff
    const bib = new BibliographyService();
    const parsed = bib.parseBibtex(`
      @article{k1,
        author = {Ada Lovelace and Alan Turing and Aristotle},
        title = {Analytical Notes},
        journal = {Science},
        year = {1843},
        doi = {10.1000/1}
      }
      @misc{k2,
        title = {Untitled Paper}
      }
    `);
    expect(parsed.length).toBe(2);
    bib.addItem(parsed[0]!);
    bib.addItem({ id: 'lit1', type: 'article-journal', title: 'Lit Note', author: [{ literal: 'Team X' }] });
    expect(bib.getItem('k1')?.title).toBe('Analytical Notes');
    expect(bib.listItems().length).toBeGreaterThanOrEqual(2);
    for (const style of ['ieee', 'apa', 'nature', 'ams'] as const) {
      expect(bib.formatCitation(parsed[0]!, style)).toContain('Analytical Notes');
      expect(bib.formatCitation({ id: 'min', type: 'misc', title: 'Min' }, style)).toContain('Min');
    }
    expect(bib.exportBibtex()).toContain('Analytical Notes');

    const cffSvc = new CitationCffService();
    const cff = cffSvc.generateCff({
      title: 'Polyglot',
      version: '2.3.0',
      dateReleased: '2026-11-29',
      url: 'https://example.org',
      repositoryCode: 'https://github.com/example/repo',
      abstract: 'He said "hi"',
      keywords: ['lean4', 'python'],
      authors: [
        { familyNames: 'Lovelace', givenNames: 'Ada', email: 'a@b.c', orcid: '0000-0001', affiliation: 'Royal' },
      ],
    });
    const yaml = cffSvc.serializeYaml(cff);
    expect(yaml).toContain('orcid:');
    expect(cffSvc.validateCff(cff).valid).toBe(true);
    expect(cffSvc.validateCff({ ...cff, authors: [], title: '' } as never).valid).toBe(false);

    // structural-diff
    const diffEng = new StructuralDiffEngine();
    const srcA = [
      'def helper (x : Nat) := x + 1',
      'theorem t1 (a : Nat) (b : Nat) : a = a := by rfl',
      'lemma l2 : True := trivial',
      'inductive Color | red | blue',
    ].join('\n');
    const srcB = [
      'def helper (x : Nat) := x + 2',
      'theorem t1 (a : Nat) : a = a := by simp',
      'theorem addedThm : 1 = 1 := rfl',
    ].join('\n');
    const diffRes = diffEng.diff(srcA, srcB);
    expect(diffRes.items.length).toBeGreaterThan(0);

    // LeanDependencyResolver
    expect(parseLeanToolchain('leanprover/lean4:v4.8.0')).toBe('v4.8.0');
    expect(parseLeanToolchain('')).toBeNull();
    expect(parseLakefile('require mathlib from git "https://github.com/leanprover-community/mathlib4"').dependencies.length).toBe(1);
    expect(parseLakefile('require foo\nrequire mathlib').dependencies.length).toBe(2);
    expect(parseLakeManifest(JSON.stringify({ packages: [{ name: 'mathlib', rev: 'abc' }, { name: 'aesop', inputRev: 'def' }] })).dependencies.length).toBe(2);
    expect(evaluateLeanCompatibility([
      { path: 'lean-toolchain', content: 'leanprover/lean4:v4.34.0-rc1' },
      { path: 'sub/lake-manifest.json', content: JSON.stringify({ packages: [{ name: 'mathlib', rev: 'v4' }] }) },
    ]).status).toBe('mismatch');
  });

  it('covers github-provider, local-fs-provider, workspace-archive-service, storage/token-vault & auth/token-vault branches', async () => {
    // GitHubProvider
    const gh = new GitHubProvider();
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw 'network error';
    }));
    expect((await gh.initiateDeviceFlow()).success).toBe(false);
    expect((await gh.pollDeviceToken('cid', 'dc')).success).toBe(false);
    expect((await gh.listRepositories('tok-1')).success).toBe(false);

    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ message: 'Bad creds' }), { status: 401 })));
    expect((await gh.listRepositories('tok-1')).success).toBe(false);

    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ message: 'Rate' }), { status: 429, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '123' } })));
    expect((await gh.request('/user', 'tok-1', {}, 0)).success).toBe(false);

    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('/user/repos')) {
        return new Response(JSON.stringify([{ id: 1, name: 'r1', full_name: 'u/r1', private: false, html_url: 'https://gh/r1', description: null, default_branch: '' }]), { status: 200 });
      }
      if (url.endsWith('/repos/u/r1')) {
        return new Response(JSON.stringify({ id: 1, name: 'r1', full_name: 'u/r1', private: false, html_url: 'https://gh/r1', default_branch: '' }), { status: 200 });
      }
      if (url.includes('/git/trees/')) {
        return new Response(JSON.stringify({
          tree: [
            { path: 'Main.lean', type: 'blob', sha: 's1', size: 10 },
            { path: 'run.py', type: 'blob', sha: 's2', size: 10 },
            { path: 'README.md', type: 'blob', sha: 's3', size: 10 },
          ],
        }), { status: 200 });
      }
      if (url.includes('/git/blobs/s2')) {
        return new Response(JSON.stringify({ message: 'missing blob' }), { status: 404 });
      }
      if (url.includes('/git/blobs/')) {
        return new Response(JSON.stringify({ content: Buffer.from('def x := 1').toString('base64'), encoding: 'base64' }), { status: 200 });
      }
      if (url.includes('/git/ref/')) {
        return new Response(JSON.stringify({ object: { sha: 'ref-sha' } }), { status: 200 });
      }
      if (url.includes('/git/commits/ref-sha')) {
        return new Response(JSON.stringify({ tree: { sha: 'base-tree' } }), { status: 200 });
      }
      if (url.includes('/git/blobs')) {
        return new Response(JSON.stringify({ sha: 'new-blob' }), { status: 201 });
      }
      if (url.includes('/git/trees')) {
        return new Response(JSON.stringify({ sha: 'new-tree' }), { status: 201 });
      }
      if (url.includes('/git/commits')) {
        return new Response(JSON.stringify({ sha: 'new-commit' }), { status: 201 });
      }
      return new Response(JSON.stringify({ ref: 'refs/heads/main' }), { status: 200 });
    }));
    const repos = await gh.listRepositories('tok-1');
    expect(repos.success).toBe(true);
    const loaded = await gh.pullProject('u', 'r1', 'main', 'tok-1');
    expect(loaded.success).toBe(true);
    const saved = await gh.commitAndPush('u', 'r1', 'main', {
      message: '',
      files: [{ id: 'f1', path: 'Main.lean', content: 'def x := 1', language: 'lean4', isDirty: false }],
    }, 'tok-1');
    expect(saved.success).toBe(true);

    // LocalFileSystemProvider
    const lfs = new LocalFileSystemProvider();
    Object.defineProperty(globalThis, 'window', {
      value: {
        showDirectoryPicker: vi.fn(async () => {
          throw new DOMException('aborted', 'AbortError');
        }),
      },
      configurable: true,
      writable: true,
    });
    expect((await lfs.promptSelectDirectory()).success).toBe(false);
    Object.defineProperty(globalThis, 'window', {
      value: {
        showDirectoryPicker: vi.fn(async () => {
          throw 'raw picker err';
        }),
      },
      configurable: true,
      writable: true,
    });
    expect((await lfs.promptSelectDirectory()).success).toBe(false);

    const mockFileHandle = (name: string, content: string) => ({
      kind: 'file' as const,
      name,
      getFile: async () => ({ size: content.length, text: async () => content }),
      createWritable: async () => ({ write: vi.fn(), close: vi.fn() }),
    });
    const deniedDir = {
      name: 'denied',
      queryPermission: async () => 'prompt',
      requestPermission: async () => 'denied',
      values: async function* () {},
    };
    Object.defineProperty(globalThis, 'window', {
      value: { showDirectoryPicker: vi.fn(async () => deniedDir) },
      configurable: true,
      writable: true,
    });
    await lfs.promptSelectDirectory();
    expect((await lfs.readProjectFromDirectory()).success).toBe(false);
    const sampleProject = {
      id: 'p1',
      name: 'local',
      type: 'mixed' as const,
      files: [{ id: 'f1', path: 'a.toml', content: 'x=1', language: 'toml' as const, isDirty: false }],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    expect((await lfs.saveProject(sampleProject)).success).toBe(false);

    const allowedDir = {
      name: 'allowed',
      values: async function* () {
        yield { kind: 'directory', name: 'node_modules', values: async function* () {} };
        yield mockFileHandle('doc.md', '# doc');
        yield mockFileHandle('cfg.json', '{}');
        yield mockFileHandle('lake.toml', 'x=1');
        yield {
          kind: 'directory',
          name: 'sub',
          values: async function* () {
            yield mockFileHandle('inner.py', 'x=1');
          },
        };
      },
      getDirectoryHandle: async () => ({
        getFileHandle: async () => mockFileHandle('inner.py', ''),
      }),
      getFileHandle: async () => mockFileHandle('doc.md', ''),
    };
    Object.defineProperty(globalThis, 'window', {
      value: { showDirectoryPicker: vi.fn(async () => allowedDir) },
      configurable: true,
      writable: true,
    });
    await lfs.promptSelectDirectory();
    const okLoad = await lfs.readProjectFromDirectory();
    expect(okLoad.success).toBe(true);
    expect((await lfs.saveProject({
      ...sampleProject,
      files: [
        { id: 'f1', path: 'sub/inner.py', content: 'x=2', language: 'python', isDirty: false },
        { id: 'f2', path: '.git/hidden', content: 'x', language: 'text', isDirty: false },
      ],
    })).success).toBe(true);

    // WorkspaceArchiveService edge branches
    featureFlagRegistry.set('ENABLE_WORKSPACE_ARCHIVE', true);
    const waSvc = new WorkspaceArchiveService();
    const exported = waSvc.exportWorkspace({ workspaceId: 'ws-w8', includeCollaboration: true }, { 'Main.lean': 'def x := 1', 'sub/helper.py': 'x=1' });
    expect(waSvc.inspectArchive(exported.archiveData).valid).toBe(true);
    // Corrupt base64 string input & invalid zip
    expect(waSvc.inspectArchive('not-valid-zip').valid).toBe(false);
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-restore-'));
    tmpDirs.push(emptyDir);
    const badCheckZip = fflate.zipSync({
      'manifest.json': fflate.strToU8(JSON.stringify({
        schemaVersion: '1.0.0',
        workspaceId: 'ws-w8',
        createdAt: new Date().toISOString(),
        fileCount: 1,
        files: [{ path: 'Main.lean', sizeBytes: 10, sha256: '0'.repeat(64) }],
      })),
      'files/Main.lean': fflate.strToU8('def x := 1'),
    });
    const inspectBadSha = waSvc.inspectArchive(badCheckZip);
    expect(inspectBadSha.valid).toBe(false);
    expect(() => waSvc.restoreWorkspace(badCheckZip, { targetDirectory: emptyDir, overwrite: true })).toThrow();

    // Auth TokenVault + Storage TokenVault
    const vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-'));
    tmpDirs.push(vaultDir);
    const vaultFile = path.join(vaultDir, 'tokens.json');
    fs.writeFileSync(vaultFile, JSON.stringify([{ id: 't1', tokenHash: 'bad', baseRole: 'admin', label: 'bad' }]), 'utf8');
    vi.stubEnv('POLYGLOT_BOOTSTRAP_TOKEN', 'bootstrap_secret_token_w8');
    const authVault = new AuthTokenVault(vaultFile);
    authVault.ensureEnvBootstrapToken();
    expect(() => authVault.createToken('w8-bad-role', 'id-bad-role', { role: 'editor' as any })).toThrow('INVALID_ROLE');
    const expTok = authVault.createToken('w8-exp', 'id-exp', { role: 'verifier', expiresInMs: 5 });
    await new Promise((r) => setTimeout(r, 20));
    expect(authVault.validateToken(expTok.rawToken).valid).toBe(false);
    expect(authVault.validateToken('').valid).toBe(false);
    const validTok = authVault.createToken('w8-ok', 'id-ok', { role: 'admin', userId: 'u1' });
    expect(authVault.validateToken(validTok.rawToken).valid).toBe(true);
    expect(authVault.updateTokenRole(validTok.id, 'viewer')).toBe(true);
    expect(authVault.rotateToken(validTok.id).newRawToken).toBeTruthy();
    expect(authVault.revokeToken('nonexistent')).toBe(false);
    expect(authVault.listTokens('u1').length).toBeGreaterThanOrEqual(1);
    expect(authVault.revokeTokensForUser('u1')).toBeGreaterThanOrEqual(1);

    const storeMap = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', {
      value: {
        getItem: (k: string) => storeMap.get(k) ?? null,
        setItem: (k: string, v: string) => storeMap.set(k, v),
        removeItem: (k: string) => storeMap.delete(k),
      },
      configurable: true,
      writable: true,
    });
    const stVault = new StorageTokenVault();
    const encPayload = await stVault.encrypt('secret-gh-tok', 'passphrase123');
    stVault.saveEncryptedPayload(encPayload);
    expect(stVault.hasStoredVault()).toBe(true);
    expect(await stVault.decrypt(stVault.getStoredPayload()!, 'passphrase123')).toBe('secret-gh-tok');
    await expect(stVault.decrypt(encPayload, 'wrong-pass')).rejects.toThrow();
    expect(stVault.calculateCostUsd('unknown-prov', 1000, 1000)).toBe(0);
    stVault.clear();
    Object.defineProperty(globalThis, 'localStorage', { value: undefined, configurable: true, writable: true });
    expect(stVault.getStoredPayload()).toBeNull();
  });

  it('covers ChatStore, SettingsStore, ConfigManager, ScheduledWorkflows, McpServer, LeanBeam, LeanLsp & StreamableHttp branches', async () => {
    // ChatStore error & slash command fallback branches
    const cs = new ChatStore();
    expect(cs.getActiveSession()).not.toBeNull();
    cs.selectSession('missing-id');
    cs.deleteSession('missing-id');
    const s1 = cs.createNewSession('S1');
    cs.selectSession(s1.id);
    await cs.sendMessage('   ');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ message: 'Server boom' }), { status: 500 })));
    await cs.sendMessage('/probe simp', { path: 'Test.lean', content: 'theorem t : 1=1 := by simp', language: 'lean4' });
    await cs.sendMessage('/prove', { path: 'app.py', content: 'x=1', language: 'python' });
    await cs.sendMessage('/search nat');
    expect(cs.rejectDiff('no-such-msg')).toBeUndefined();
    expect(cs.applyDiff('no-such-msg', () => {})).toBe(false);

    // SettingsStore
    const ss = new SettingsStore();
    ss.updateProviderCredential('openai', 'sk-test-12345');
    ss.updateProviderCredential('openai', '');
    ss.updateSettings('appearance', { theme: 'system' });
    ss.resetSectionToDefaults('appearance');
    ss.undoLastChange();
    ss.resetAllToDefaults();
    expect(ss.exportJson()).toContain('appearance');
    expect(ss.importJson('{bad').success).toBe(false);

    // ConfigManager
    const cm = new ConfigManager();
    const props = cm.generateProposals({
      hardware: { concurrencyCores: 16, memoryGb: 64, vramGb: 24 },
      usage: { cacheMissRate: 0.5, activeFilesCount: 10 } as never,
      benchmark: { miniSearchLatencyMs: 60 } as never,
    });
    expect(props.length).toBeGreaterThan(0);
    expect(cm.applyProposal(props[0]!.id, { userConfirmed: false }).ok).toBe(false);
    for (const p of props) cm.applyProposal(p.id, { userConfirmed: true });
    cm.dismissProposal('custom-dismiss');
    expect(cm.isDismissed('custom-dismiss')).toBe(true);
    expect(cm.getAuditLog().length).toBeGreaterThan(0);

    // ScheduledWorkflows
    const swStore = new Map<string, string>();
    swStore.set('polyglot.workflows.state', JSON.stringify({
      workflows: [{ id: 'nightly-proof-check', enabled: true }],
      recentArchives: [{ timestamp: '2026-01-01', sizeBytes: 100 }],
    }));
    Object.defineProperty(globalThis, 'localStorage', {
      value: {
        getItem: (k: string) => swStore.get(k) ?? null,
        setItem: (k: string, v: string) => swStore.set(k, v),
      },
      configurable: true,
      writable: true,
    });
    const sw = new ScheduledWorkflowsService();
    expect(sw.enableWorkflow('missing')).toBe(false);
    expect(sw.disableWorkflow('missing')).toBe(false);
    expect(sw.enableWorkflow('nightly-proof-check')).toBe(true);
    expect(sw.disableWorkflow('nightly-proof-check')).toBe(true);
    await sw.runNightlyProofCheck();
    sw.runWeeklyArchive(2048);
    sw.runWeeklyDependencyAudit();

    // MCP Server full tools
    registerFullMcpServerTools();
    expect(FULL_MCP_SERVER_TOOLS.length).toBeGreaterThanOrEqual(8);
    for (const tool of FULL_MCP_SERVER_TOOLS) {
      const handler = mcpServerRegistry.getByName(tool.name)?.handler;
      if (handler) {
        await handler({});
      }
    }

    // DefaultLeanBeamClient & LeanLspClient
    featureFlagRegistry.set('ENABLE_LEAN_BEAM', true);
    const beam = new DefaultLeanBeamClient();
    beam.setEndpoint('http://beam.local');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      result: { content: [{ text: JSON.stringify({ valid: false, errors: ['tactic failed'] }) }] },
    }), { status: 200 })));
    const beamRes = await beam.runAt({ path: 'Main.lean', version: 1, line: 1, character: 0, tactic: 'rfl' });
    expect(toLeanBeamProofOutcome(beamRes).verified).toBe(false);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      result: { content: [{ text: JSON.stringify({ malformed: true }) }] },
    }), { status: 200 })));
    await expect(beam.runAt({ path: 'Main.lean', version: 1, line: 1, character: 0, tactic: 'rfl' })).rejects.toThrow();
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('offline');
    }));
    await expect(beam.runWith({ path: 'Main.lean', version: 1, line: 1, character: 0, tactic: 'simp' })).rejects.toThrow();
    await expect(beam.runWithLinear({ path: 'Main.lean', version: 1, line: 1, character: 0, tactic: 'ring' })).rejects.toThrow();
    await expect(beam.todo({ path: 'Main.lean', version: 1, startLine: 1, startCharacter: 0, endLine: 2, endCharacter: 0 })).rejects.toThrow();
    featureFlagRegistry.set('ENABLE_LEAN_BEAM', false);
    await expect(beam.runAt({ path: 'Main.lean', version: 1, line: 1, character: 0, tactic: 'rfl' })).rejects.toThrow();

    const lsp = new LeanLspClient({ endpoint: 'http://lsp.local', transport: 'stdio' } as never);
    await lsp.connect();
    await lsp.callTool({ toolName: 'lean_hover_info', arguments: { file: 'Main.lean', line: 1, character: 0 } });
    await lsp.callTool({ toolName: 'lean_loogle', arguments: { goal: '(((' } });
    await lsp.callTool({ toolName: 'lean_loogle', arguments: { code: '(((' } });
    for (let i = 0; i < 4; i++) await lsp.callTool({ toolName: 'lean_loogle', arguments: { query: `q${i}` } });
    await lsp.disconnect();

    // StreamableHttpServerHandler
    const rl = new StreamableHttpRateLimiter();
    for (let i = 0; i < 100; i++) {
      expect(rl.checkLimit().allowed).toBe(true);
    }
    expect(rl.checkLimit().allowed).toBe(false);
    rl.reset();
    const httpHandler = new StreamableHttpServerHandler('mcp-sec');
    expect((await httpHandler.handleRequest({ method: 'DELETE', path: '/mcp', headers: {}, body: {} })).status).toBe(405);
    expect((await httpHandler.handleRequest({ method: 'GET', path: '/mcp', headers: {}, body: {} })).status).toBe(405);
    expect((await httpHandler.handleRequest({ method: 'POST', path: '/mcp', headers: {}, body: { method: 'tools/list' } })).status).toBe(401);
    expect((await httpHandler.handleRequest({ method: 'POST', path: '/mcp/discover', headers: { authorization: 'Bearer mcp-sec' }, body: {} })).status).toBe(200);
    expect((await httpHandler.handleRequest({ method: 'POST', path: '/mcp', headers: { authorization: 'Bearer mcp-sec', 'mcp-method': 'tools/call' }, body: {} })).status).toBe(400);
    expect((await httpHandler.handleRequest({ method: 'POST', path: '/mcp', headers: { authorization: 'Bearer mcp-sec', 'mcp-method': 'tools/call', 'mcp-name': 'unknown_mcp_tool' }, body: {} })).status).toBe(404);
    expect((await httpHandler.handleRequest({ method: 'POST', path: '/mcp', headers: { authorization: 'Bearer mcp-sec', 'mcp-method': 'tools/call', 'mcp-name': FULL_MCP_SERVER_TOOLS[0]!.name }, body: {} })).status).toBe(200);
    vi.stubEnv('ENABLE_TOOL_SEARCH', 'true');
    expect((await httpHandler.handleRequest({ method: 'POST', path: '/mcp', headers: { authorization: 'Bearer mcp-sec', 'mcp-method': 'tools/list' }, body: {} })).status).toBe(200);
  });

  it('covers HocuspocusServer, BlueprintWorkspaceClient, YjsRuntime, PyodideOpfsCache, PyodideWorker, Memory, Search, Otel, Logger & ContextUpdaters branches', async () => {
    // HocuspocusServer
    featureFlagRegistry.set('ENABLE_YJS_COLLABORATION', true);
    vi.stubEnv('POLYGLOT_COLLAB_TOKENS', 'tokA,tokB');
    const hocus = new HocuspocusServer();
    const tA = await hocus.issueTicket({ tenantId: 'default', userId: 'uA', role: 'collaborator', room: 'Main.lean' });
    expect((await hocus.authenticateTicket(tA.ticket, 'http://localhost:3000', 'Main.lean')).success).toBe(true);
    expect((await hocus.authenticateTicket('bad-ticket', 'http://evil.com', 'Main.lean')).success).toBe(false);
    const collabRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hocus-'));
    tmpDirs.push(collabRoot);
    hocus.applyUpdate(collabRoot, 'room1', { text: 'theorem t : 1 = 1 := rfl' });
    hocus.applyUpdate(collabRoot, 'room1', { text: ' by', insertAt: 18, deleteCount: 0 });
    hocus.persistSnapshot(collabRoot, 'room1');
    hocus.updatePeerCursor(collabRoot, 'room1', 'p1', { name: 'Ada', color: '#fff', line: 1, column: 2 });
    hocus.removePeer(collabRoot, 'room1', 'p1');
    featureFlagRegistry.set('ENABLE_YJS_COLLABORATION', false);
    expect(() => hocus.checkEnabled()).toThrow();

    // BlueprintWorkspaceClient
    const bw = new BlueprintWorkspaceClient();
    bw.setIdentity('Ada', '#123456');
    vi.stubGlobal('window', { location: { protocol: 'https:', host: 'example.com' } });
    class FakeWs {
      static OPEN = 1;
      static CONNECTING = 0;
      readyState = 1;
      onopen: (() => void) | null = null;
      onmessage: ((e: { data: string }) => void) | null = null;
      onclose: (() => void) | null = null;
      onerror: (() => void) | null = null;
      send = vi.fn();
      close = vi.fn();
    }
    vi.stubGlobal('WebSocket', FakeWs as unknown as typeof WebSocket);
    bw.connect('ws-1');
    bw.send({ type: 'heartbeat', workspaceId: 'ws-1', payload: {} });
    bw.updateCursor('ws-1', 'thm1');
    bw.sendChatMessage('ws-1', 'hello', 'thm1');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('err', { status: 500 })));
    await bw.fetchWorkspaces().catch(() => []);
    await bw.claimNode('ws-1', 'n1').catch(() => false);
    bw.disconnect();

    // PyodideOpfsCache & Worker
    const memOpfs = new MemoryOpfsAdapter();
    await memOpfs.writeFile('a.wasm', new Uint8Array([1, 2]), 'old');
    expect(await memOpfs.readFile('a.wasm', 'new')).toBeNull();
    await memOpfs.invalidateVersion('old');
    const browserOpfs = new BrowserOpfsAdapter();
    expect(await browserOpfs.readFile('a.wasm', PYODIDE_VERSION)).toBeNull();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array([9, 8]), { status: 200 })));
    const asset = await fetchPyodideAssetWithFallback('a.wasm', 'https://cdn.test/a.wasm', PYODIDE_VERSION, memOpfs);
    expect(asset.source).toBe('cdn');

    const posted: unknown[] = [];
    vi.stubGlobal('self', { postMessage: (msg: unknown) => posted.push(msg), onmessage: null });
    await import('../../src/workers/pyodide.worker');
    const workerSelf = globalThis.self as unknown as { onmessage?: (ev: MessageEvent) => Promise<void> };
    await workerSelf.onmessage?.({ data: { type: 'PING' } } as MessageEvent);
    await workerSelf.onmessage?.({ data: { type: 'EXECUTE', payload: { code: 'print(1)' } } } as MessageEvent);
    await workerSelf.onmessage?.({ data: { type: 'MOUNT_ZIP', payload: { buffer: new Uint8Array([1]) } } } as MessageEvent);
    await workerSelf.onmessage?.({ data: { type: 'WRITE_FILES', payload: { files: [{ path: 'sub/a.py', content: 'x=1' }] } } } as MessageEvent);
    expect(posted.length).toBeGreaterThan(0);

    // Tier1AstCache & Tier2InteractiveBuffer
    const t1 = new Tier1AstCache(50);
    t1.set('k1', '12345678901234567890');
    t1.set('k2', 42);
    t1.set('k3', new Uint8Array(30));
    expect(t1.get('k3')).toBeInstanceOf(Uint8Array);
    t1.clear();
    const t2 = new Tier2InteractiveBuffer(20);
    t2.setSyncCallback(vi.fn(async () => {}));
    t2.registerBuffer('Main.lean', 'a');
    t2.updateContent('Main.lean', 'ab');
    t2.updateContent('Other.lean', 'cd');
    expect(t2.isDirty('Main.lean')).toBe(true);
    await t2.flushSync();
    expect(t2.getStats().dirtyFilesCount).toBe(0);
    t2.clear();

    // UnifiedSearch, SemanticSearch & MathesisProvider
    featureFlagRegistry.set('ENABLE_UNIFIED_SEARCH', true);
    const us = new UnifiedSearchService();
    await expect(us.search({ query: '(((' })).rejects.toThrow();
    us.setLeanExploreTokens(0);
    await us.search({ query: 'Nat.add_comm' });
    us.resetRateLimits();
    us.clearCache();

    const ssr = new SemanticSearchRegistry();
    await expect(ssr.searchWithFallback('Nat')).rejects.toThrow();
    const d1 = ssr.register({
      id: 'lean-finder',
      name: 'LF',
      isAvailable: async () => true,
      search: async () => {
        throw new Error('lf down');
      },
    });
    const d2 = ssr.register({
      id: 'custom-prov',
      name: 'Custom',
      isAvailable: async () => true,
      search: async () => [{ name: 'Nat.add_comm', module: 'Init', signature: 'n+m=m+n', score: 1, source: 'leansearch' }],
    });
    expect((await ssr.searchWithFallback('Nat')).length).toBe(1);
    d1.dispose();
    d2.dispose();

    const mp = new MathesisProvider({ endpoint: 'http://mathesis.local' });
    await expect(mp.formalize('prove 1 = 1')).rejects.toThrow();
    featureFlagRegistry.set('ENABLE_MATHESIS', true);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('not-json', { status: 200 })));
    await expect(mp.formalize('prove 1 = 1')).rejects.toThrow();
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new DOMException('Aborted', 'AbortError');
    }));
    await expect(mp.formalize('prove 1 = 1', { timeoutMs: 5 })).rejects.toThrow();

    // BackendOtelEngine, BrowserOtelTracer, StructuredLogger, ContextUpdaters
    const otel = new BackendOtelEngine();
    otel.setEnabled(true);
    const parentCtx = otel.parseTraceparent('00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01');
    const ts = otel.parseTracestate('congo=t61rcWkgMzE,rojo=00f067aa0ba902b7');
    expect(ts.congo).toBe('t61rcWkgMzE');
    const childCtx = otel.createChildSpanContext(parentCtx, 'congo=v1');
    otel.recordSpan({ traceId: childCtx.traceId, spanId: childCtx.spanId, name: 's1', startTime: 1, endTime: 2, attributes: { token: 'secret' } });
    otel.recordLog({ timestamp: new Date().toISOString(), level: 'info', message: 'hi', correlationId: 'c1', traceId: childCtx.traceId });
    expect(otel.getTrace(childCtx.traceId)).not.toBeNull();
    await otel.drainExportQueue();
    otel.clear();

    const tracer = new BrowserOtelTracer();
    await tracer.withSpan('w8-span', { token: 'secret' }, async () => 'ok');
    await tracer.withSpan('w8-err', {}, async () => {
      throw 'raw span err';
    }).catch(() => {});
    expect(tracer.getBufferedSpans().length).toBeGreaterThanOrEqual(2);
    tracer.clearBuffer();

    const circ: Record<string, unknown> = { secret: '123' };
    circ.self = circ;
    redactSensitiveData(['Bearer abc.def', circ, null]);
    const logger = new StructuredLogger('w8');
    runWithTraceContext({ traceId: '0123456789abcdef0123456789abcdef', spanId: '0123456789abcdef' }, () => {
      for (let i = 0; i < 105; i++) logger.info('msg', `c-${i}`, { idx: i });
    });

    contextUpdaters.setEditorContext({ focused: true, readonly: false, hasSelection: true, langId: 'lean4', line: 2, column: 3 });
    contextUpdaters.setRuntimeContext({ pyodideReady: false, toolchainText: 'v4.34', kiminaReady: true, pantographReady: false });
    contextUpdaters.setRuntimeContext({ pyodideReady: true, toolchainMismatch: true });
    contextUpdaters.setWorkspaceContext({ exists: true, hasUnsaved: true, pinned: true, workspaceName: 'W8', fileCount: 3 });
    contextUpdaters.setCollaborationContext({ active: true, role: 'editor', count: 1 });
    contextUpdaters.setProofContext({ openGoalCount: 0, hasActiveProof: true, searchRunning: true });
    contextUpdaters.setDrawerContext({ open: true, tab: 'search' });
    contextUpdaters.setAiContext({ configured: true, consentGiven: true });
  });
});
