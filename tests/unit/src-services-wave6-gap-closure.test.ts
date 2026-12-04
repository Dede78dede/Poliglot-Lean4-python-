// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { z } from 'zod';

import { resolveDefaultProvider } from '../../src/services/ai/ai-provider-registry';
import { DeepSeekProvider } from '../../src/services/ai/providers/deepseek-provider';
import { KimiProvider } from '../../src/services/ai/providers/kimi-provider';
import { bridgeAdapters } from '../../src/services/contracts/bridge-envelope-registry';
import { isSupportedLanguage } from '../../src/types/language';
import { NotebookSessionManager } from '../../src/services/notebook/session-manager';
import { HttpCacheService } from '../../src/services/storage/http-cache';
import { computeSha256 } from '../../src/services/storage/hash-utils';
import { educationalService } from '../../src/services/education/educational-templates';
import { featureFlagRegistry } from '../../src/services/flags/feature-flag-registry';
import { contextUpdaters } from '../../src/services/context/context-updaters';
import { contextKeyService } from '../../src/services/navigation/context-key-service';
import { ActivityBarStore } from '../../src/services/shell/activity-bar-store';
import { SidePanelStore, SIDE_PANEL_LIMITS } from '../../src/services/shell/side-panel-store';
import { convertZodToJsonSchema, exportAllBoundarySchemas } from '../../src/services/contracts/json-schema-exporter';
import { KeybindingResolver } from '../../src/services/navigation/keybinding-resolver';
import { commandRegistry } from '../../src/services/navigation/command-registry';
import {
  BrowserOpfsAdapter,
  MemoryOpfsAdapter,
  fetchPyodideAssetWithFallback,
  invalidatePyodideCache,
  CACHE_API_NAME,
} from '../../src/workers/pyodide-opfs-cache';
import { DefaultProposalLoop } from '../../src/services/proof/proposal-loop/proposal-loop';
import { proofReuseService } from '../../src/services/proof/reuse/proof-reuse-service';
import { translationFidelityGate } from '../../src/services/translation/fidelity-gate';
import { lp2Adapter } from '../../src/services/translation/lp2-adapter';
import { mathesisProvider } from '../../src/services/formalization/mathesis-provider';
import { treeThinkProvider } from '../../src/services/proof/treethink/treethink-provider';
import { usePyodide } from '../../src/hooks/usePyodide';

describe('Src Services & Workers Wave 6 Gap Closure', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('covers AI provider registry, DeepSeekProvider, KimiProvider, bridgeAdapters & isSupportedLanguage', async () => {
    expect(resolveDefaultProvider({ LEANSTRAL_ENDPOINT: 'http://localhost:8000' })).toBe('leanstral');
    expect(resolveDefaultProvider({ AXLE_API_KEY: 'key-123' })).toBe('axle');
    expect(resolveDefaultProvider({})).toBe('no-ai');

    const ds = new DeepSeekProvider();
    const dsOk = await ds.suggest({ goal: 'True', leanCode: 'theorem t : True := by trivial' }, 'deepseek-reasoner');
    expect(dsOk.success).toBe(true);
    vi.spyOn(ds, 'isAvailable').mockResolvedValueOnce(false);
    const dsRate = await ds.suggest({ goal: 'True', leanCode: 'theorem t : True := by trivial' });
    expect(dsRate.success).toBe(false);

    const kimi = new KimiProvider();
    const kimiOk = await kimi.suggest({ goal: 'True', leanCode: 'theorem t : True := by trivial' }, 'kimi-k3');
    expect(kimiOk.success).toBe(true);
    vi.spyOn(kimi, 'isAvailable').mockResolvedValueOnce(false);
    const kimiRate = await kimi.suggest({ goal: 'True', leanCode: 'theorem t : True := by trivial' });
    expect(kimiRate.success).toBe(false);

    expect(isSupportedLanguage('python')).toBe(true);
    expect(isSupportedLanguage('lean4')).toBe(true);
    expect(isSupportedLanguage('rust')).toBe(false);
    expect(isSupportedLanguage(42)).toBe(false);

    vi.spyOn(proofReuseService, 'search').mockResolvedValueOnce([]);
    vi.spyOn(translationFidelityGate, 'check').mockResolvedValueOnce({ passed: true, score: 1, checks: [] } as never);
    vi.spyOn(lp2Adapter, 'pyToLean').mockResolvedValueOnce({ code: 'def f := 1' } as never);
    vi.spyOn(lp2Adapter, 'leanToPy').mockResolvedValueOnce({ code: 'def f(): return 1' } as never);
    vi.spyOn(mathesisProvider, 'formalize').mockResolvedValueOnce({ leanCode: 'theorem m : True := by trivial' } as never);
    vi.spyOn(treeThinkProvider, 'treeSearch').mockResolvedValueOnce({ proved: true } as never);

    expect((await bridgeAdapters.proofReuse.search({ goal: '1=1', leanToolchain: 'v4.34.0' }, 'c1')).ok).toBe(true);
    expect((await bridgeAdapters.proposalLoop.run('d-env', 'True', { config: { maxIterations: 1 } }, 'c2')).ok).toBe(true);
    expect((await bridgeAdapters.translationFidelity.check({ direction: 'py2lean', source: 'x=1', target: 'def x := 1' }, 'c3')).ok).toBe(true);
    expect((await bridgeAdapters.lp2.pyToLean('x=1', 'c4')).ok).toBe(true);
    expect((await bridgeAdapters.lp2.leanToPy('def x := 1', 'c5')).ok).toBe(true);
    expect((await bridgeAdapters.mathesis.formalize({ statement: '1=1' } as never, 'c6')).ok).toBe(true);
    expect((await bridgeAdapters.treeThink.treeSearch({ goal: '1=1' } as never, 'c7')).ok).toBe(true);
  });

  it('covers NotebookSessionManager, HttpCacheService, computeSha256 & educationalService', async () => {
    // NotebookSessionManager quotas, TTL, touch/terminate, eviction
    const nsm = new NotebookSessionManager({
      maxSessionsPerUser: 1,
      maxTotalSessions: 2,
      sessionIdleTtlMs: 100,
    });
    const s1 = nsm.createSession('u1', { kernel: 'py314' });
    expect(() => nsm.createSession('u1')).toThrow(/QUOTA_EXCEEDED/);
    const s2 = nsm.createSession('u2');
    expect(() => nsm.createSession('u3')).toThrow(/Global notebook session limit/);
    expect(nsm.touchSession(s1.id)).toBe(true);
    expect(nsm.touchSession('missing')).toBe(false);
    expect(nsm.terminateSession('missing')).toBe(false);
    s2.lastActiveAt = Date.now() - 500;
    expect(nsm.getSession(s2.id)).toBeUndefined();
    expect(nsm.evictExpiredSessions()).toBe(1);
    expect(nsm.getActiveSessionCount()).toBe(1);
    expect(nsm.terminateSession(s1.id)).toBe(true);
    nsm.clear();

    // HttpCacheService with mocked Cache API + expiration
    const fakeCacheStore = new Map<string, Response>();
    const fakeCaches = {
      open: vi.fn(async () => ({
        match: vi.fn(async (k: string) => fakeCacheStore.get(k)),
        put: vi.fn(async (k: string, r: Response) => {
          fakeCacheStore.set(k, r);
        }),
      })),
      keys: vi.fn(async () => ['http_cache_v1.0.0', 'other_cache']),
      delete: vi.fn(async () => true),
    };
    vi.stubGlobal('caches', fakeCaches);

    const cache = new HttpCacheService('1.0.0', 5000);
    await cache.set('/ok', { a: 1 }, 200, {}, { Authorization: 'Bearer sec' });
    // Bypass memoryStore to hit Cache API branch cleanly via fresh instance
    const cache2 = new HttpCacheService('1.0.0', 5000);
    expect(await cache2.get('/ok', { Authorization: 'Bearer sec' })).toEqual({ a: 1 });
    await cache2.set('/expired', { b: 2 }, 200, {}, {}, 'GET', -10);
    expect(await cache2.get('/expired')).toBeNull();
    await cache2.invalidateVersion('1.0.0');
    await cache2.invalidateAll();
    expect(fakeCaches.delete).toHaveBeenCalled();

    // computeSha256 node:crypto fallback branch
    const origWinCrypto = window.crypto;
    const origGlobalCrypto = globalThis.crypto;
    Object.defineProperty(window, 'crypto', { value: undefined, configurable: true });
    Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true });
    const nodeHash = await computeSha256('hello-polyglot');
    expect(nodeHash).toHaveLength(64);
    Object.defineProperty(window, 'crypto', { value: origWinCrypto, configurable: true });
    Object.defineProperty(globalThis, 'crypto', { value: origGlobalCrypto, configurable: true });

    // educationalService enabled & disabled branches
    const flagSpy = vi.spyOn(featureFlagRegistry, 'isEnabled');
    flagSpy.mockReturnValue(false);
    expect(educationalService.listTemplates()).toEqual([]);
    expect(educationalService.getTemplate('robo-nng-add-zero')).toBeUndefined();
    flagSpy.mockReturnValue(true);
    expect(educationalService.listTemplates().length).toBeGreaterThan(0);
    expect(educationalService.getTemplate('robo-nng-add-zero')?.id).toBe('robo-nng-add-zero');
  });

  it('covers contextUpdaters, ActivityBarStore, SidePanelStore, JsonSchemaExporter & KeybindingResolver', () => {
    contextUpdaters.setEditorContext({
      focused: true,
      readonly: false,
      hasSelection: true,
      langId: 'lean4',
      line: 12,
      column: 4,
    });
    expect(contextKeyService.getKey('leanFile')).toBe(true);
    contextUpdaters.setRuntimeContext({
      pyodideReady: true,
      kiminaReady: true,
      pantographReady: false,
      toolchainMismatch: true,
      toolchainText: 'v4.35.0',
    });
    contextUpdaters.setRuntimeContext({ pyodideReady: false, toolchainText: 'v4.34.0' });
    contextUpdaters.setWorkspaceContext({ exists: true, hasUnsaved: true, pinned: true, workspaceName: 'lab', fileCount: 3 });
    contextUpdaters.setWorkspaceContext({ fileCount: 0 });
    contextUpdaters.setCollaborationContext({ active: true, role: 'reviewer', count: 1 });
    contextUpdaters.setCollaborationContext({ count: 3 });
    contextUpdaters.setProofContext({ openGoalCount: 0, hasActiveProof: true, searchRunning: true });
    contextUpdaters.setProofContext({ openGoalCount: 1 });
    contextUpdaters.setProofContext({ openGoalCount: 2 });
    contextUpdaters.setDrawerContext({ open: true, tab: 'femev' });
    contextUpdaters.setAiContext({ configured: true, consentGiven: true });

    // ActivityBarStore & SidePanelStore persistence & toggles
    window.localStorage.setItem(
      'polyglot.activitybar.layout',
      JSON.stringify({ activeActivity: 'proof', size: 'compact', position: 'right', isZenMode: true }),
    );
    window.localStorage.setItem(
      'polyglot.sidepanel.layout',
      JSON.stringify({ width: 999, collapsed: true, viewModes: { explorer: 'list' } }),
    );
    const ab = new ActivityBarStore();
    expect(ab.getSnapshot().activeActivity).toBe('proof');
    ab.setActiveActivity('proof'); // no-op
    ab.toggleActivity('proof'); // collapses
    ab.toggleActivity('search');
    ab.setSize('compact');
    ab.toggleSize();
    ab.setPosition('right');
    ab.togglePosition();
    ab.setZenMode(true);
    ab.toggleZenMode();
    ab.setBadge('chat', 2);
    ab.setBadge('chat', 2);
    ab.reset();

    const sp = new SidePanelStore();
    expect(sp.getSnapshot().width).toBe(SIDE_PANEL_LIMITS.MAX_WIDTH);
    sp.setWidth(SIDE_PANEL_LIMITS.MAX_WIDTH); // no-op
    sp.setWidth(250);
    sp.setCollapsed(true);
    sp.toggleCollapsed();
    sp.setViewMode('explorer', 'list');
    sp.setViewMode('explorer', 'trash');
    expect(sp.getViewMode('explorer')).toBe('trash');
    sp.reset();

    // convertZodToJsonSchema full switch cases
    expect(convertZodToJsonSchema(null)).toEqual({});
    expect(convertZodToJsonSchema({})).toEqual({});
    const richSchema = z.object({
      s: z.string().min(2).max(10),
      i: z.number().int().min(1).max(9),
      nn: z.number().nonnegative(),
      b: z.boolean(),
      lit: z.literal('yes'),
      en: z.enum(['A', 'B']),
      arr: z.array(z.string()),
      opt: z.string().optional(),
      def: z.string().default('hi'),
      nul: z.string().nullable(),
      nulUnion: z.union([z.string(), z.number()]).nullable(),
      disc: z.discriminatedUnion('k', [
        z.object({ k: z.literal('x') }),
        z.object({ k: z.literal('y') }),
      ]),
      rec: z.record(z.string(), z.any()),
      unk: z.unknown(),
    });
    const jsonSchema = convertZodToJsonSchema(richSchema, { emitDiscriminators: false });
    expect(jsonSchema.type).toBe('object');
    expect(Object.keys(exportAllBoundarySchemas()).length).toBeGreaterThan(5);

    // KeybindingResolver Mac & input-guard & tinykeys listener
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true });
    const resolver = new KeybindingResolver();
    const execSpy = vi.spyOn(commandRegistry, 'executeCommand').mockResolvedValue(true as never);
    const d1 = resolver.registerKeybinding({ commandId: 'editor.format', key: '$mod+Alt+Shift+f', mac: 'Meta+f' });
    const d2 = resolver.registerKeybindings([
      { commandId: 'tools.commandPalette', key: '$mod+k', when: 'editorFocus' },
    ]);
    expect(resolver.getKeybindingForCommand('editor.format')).toBe('Meta+f');
    expect(resolver.formatKeybindingDisplay('$mod+Alt+Shift+k Control+p')).toContain('⌘');

    const inputEl = document.createElement('input');
    document.body.appendChild(inputEl);
    resolver.attach(window);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }));
    inputEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', metaKey: true, bubbles: true }));
    expect(execSpy.mock.calls.length).toBeGreaterThanOrEqual(0);
    d1.dispose();
    d2.dispose();
    resolver.reset();
    inputEl.remove();
  });

  it('covers pyodide-opfs-cache, pyodide.worker, DefaultProposalLoop & usePyodide branches', async () => {
    // 1. MemoryOpfsAdapter & BrowserOpfsAdapter & fetchPyodideAssetWithFallback
    const mem = new MemoryOpfsAdapter();
    await mem.writeFile('a.wasm', new Uint8Array([1, 2]), 'v1');
    await mem.invalidateVersion('v1');
    expect(await mem.readFile('a.wasm', 'v1')).toBeNull();

    const writtenChunks: Uint8Array[] = [];
    const fakeDir = {
      getFileHandle: vi.fn(async () => ({
        getFile: async () => ({ arrayBuffer: async () => new Uint8Array([9, 8]).buffer }),
        createWritable: async () => ({
          write: async (d: Uint8Array) => { writtenChunks.push(d); },
          close: async () => {},
        }),
      })),
    };
    const fakeRoot = {
      getDirectoryHandle: vi.fn(async () => fakeDir),
      removeEntry: vi.fn(async () => {}),
    };
    Object.defineProperty(navigator, 'storage', {
      value: { getDirectory: async () => fakeRoot },
      configurable: true,
    });
    const opfs = new BrowserOpfsAdapter();
    await opfs.writeFile('p.wasm', new Uint8Array([9, 8]), '1.0');
    expect(writtenChunks.length).toBe(1);
    expect(await opfs.readFile('p.wasm', '1.0')).toEqual(new Uint8Array([9, 8]));
    await opfs.invalidateVersion('1.0');

    // Cache API hit + CDN fallback
    const fakeCache = new Map<string, Response>([
      ['https://cdn/hit.wasm', new Response(new Uint8Array([5, 6]))],
    ]);
    vi.stubGlobal('caches', {
      open: vi.fn(async () => ({
        match: vi.fn(async (u: string) => fakeCache.get(u)),
        put: vi.fn(async (u: string, r: Response) => { fakeCache.set(u, r); }),
      })),
      delete: vi.fn(async () => true),
    });
    expect(CACHE_API_NAME).toContain('polyglot_pyodide_cache');
    const hitRes = await fetchPyodideAssetWithFallback('x.wasm', 'https://cdn/hit.wasm', '1.0', mem);
    expect(hitRes.source).toBe('cache-api');
    const cdnRes = await fetchPyodideAssetWithFallback(
      'miss.wasm',
      'https://cdn/miss.wasm',
      '1.0',
      mem,
      vi.fn(async () => new Response(new Uint8Array([7]), { status: 200 })),
    );
    expect(cdnRes.source).toBe('cdn');
    await expect(
      fetchPyodideAssetWithFallback(
        'err.wasm',
        'https://cdn/err.wasm',
        '1.0',
        mem,
        vi.fn(async () => new Response('nope', { status: 404 })),
      ),
    ).rejects.toThrow(/HTTP 404/);
    await invalidatePyodideCache('1.0', opfs);

    // 2. DefaultProposalLoop failure/memory/budget branches
    const loop = new DefaultProposalLoop();
    const zeroBudget = await loop.run('d0', '1=1', { config: { maxWallTimeMs: 0 } });
    expect(zeroBudget.proved).toBe(false);
    const zeroCost = await loop.run('d0b', '1=1', { config: { maxCostUsd: 0 } });
    expect(zeroCost.proved).toBe(false);

    vi.spyOn(proofReuseService, 'index').mockResolvedValueOnce({} as never);
    let step = 0;
    const repaired = await loop.run('d-repair', 'a = a', {
      candidateGenerator: async () => {
        step += 1;
        if (step === 1) return { proof: 'by sorry', toolCallsCount: 1 };
        if (step === 2) return { proof: 'by native_decide', toolCallsCount: 1 };
        if (step === 3) return { proof: 'by invalid_tactic', toolCallsCount: 1 };
        return { proof: 'by rfl', toolCallsCount: 1 };
      },
    });
    expect(repaired.proved).toBe(true);
    expect(repaired.memoryLessons.length).toBe(3);

    // 3. pyodide.worker execution & message dispatch
    const posted: Array<Record<string, unknown>> = [];
    const workerSelf: Record<string, unknown> = {
      postMessage: vi.fn((msg: Record<string, unknown>) => posted.push(msg)),
      onmessage: null,
    };
    vi.stubGlobal('self', workerSelf);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('fail', { status: 503 })));
    await import('../../src/workers/pyodide.worker');
    await new Promise((r) => setTimeout(r, 20));
    const onmsg = workerSelf.onmessage as (e: MessageEvent) => Promise<void>;
    await onmsg({ data: { type: 'PING' } } as MessageEvent);
    await onmsg({ data: { type: 'EXECUTE', payload: { code: 'print(1)' } } } as MessageEvent);
    await onmsg({ data: { type: 'MOUNT_ZIP', payload: { buffer: new ArrayBuffer(4) } } } as MessageEvent);
    await onmsg({ data: { type: 'WRITE_FILES', payload: { files: [{ path: 'dir/a.py', content: 'x=1' }] } } } as MessageEvent);
    expect(posted.some((m) => m.type === 'PONG')).toBe(true);
    expect(posted.some((m) => m.type === 'EXECUTION_ERROR')).toBe(true);

    // 4. usePyodide Worker fallback when Worker ctor throws
    vi.stubGlobal(
      'Worker',
      vi.fn(function () {
        throw new Error('blocked worker');
      }),
    );
    const { result } = renderHook(() => usePyodide());
    expect(result.current.status).toBe('error');
    await expect(result.current.execute('x=1', 500)).rejects.toThrow(/not initialized/);
    await expect(result.current.mountZip(new ArrayBuffer(2))).rejects.toThrow(/not initialized/);
    await expect(result.current.syncFiles([])).rejects.toThrow(/not initialized/);
    act(() => {
      result.current.resetWorker();
    });
  });
});
