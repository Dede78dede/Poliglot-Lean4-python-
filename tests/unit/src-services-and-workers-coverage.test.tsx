// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import {
  PYODIDE_VERSION,
  MemoryOpfsAdapter,
  BrowserOpfsAdapter,
  fetchPyodideAssetWithFallback,
  invalidatePyodideCache,
} from '../../src/workers/pyodide-opfs-cache';
import { PersistentNotebookKernel } from '../../src/workers/notebook.worker';
import { BibliographyService, bibliographyService } from '../../src/services/document/bibliography';
import { PipelineOrchestrator } from '../../src/services/interaction/pipeline-orchestrator';
import { IndexedDBSessionDataStore } from '../../src/services/interaction/session-data-store';
import { MultiKernelVerifier, PARANOID_KERNELS } from '../../src/services/verification/multi-kernel-verifier';
import {
  parseRequirementsTxt,
  parsePyprojectToml,
  extractRequiresPython,
  evaluatePythonCompatibility,
  evaluatePythonCompatibilityAsync,
  PythonDependencyResolver,
} from '../../src/services/discovery/PythonDependencyResolver';
import { parseWheelFilename, PyPiWheelQueryService, pyPiWheelQueryService } from '../../src/services/discovery/pypi-wheel-query';
import { PackageTierClassifier } from '../../src/services/discovery/package-tier-classifier';
import { TokenBudgetManager, tokenBudgetManager } from '../../src/services/ai/token-budget-manager';
import {
  NvidiaNimProvider,
  GroqProvider,
  CerebrasProvider,
  GeminiProvider,
  OpenRouterProvider,
  MistralProvider,
} from '../../src/services/ai/providers/free-providers';
import { ProjectRepository } from '../../src/services/project-repository';
import { VirtualFileSystem } from '../../src/services/vfs';
import { contextUpdaters } from '../../src/services/context/context-updaters';
import { contextKeyService } from '../../src/services/navigation/context-key-service';
import { statusBarRegistry } from '../../src/services/status-bar/status-bar-registry';
import { KeybindingResolver } from '../../src/services/navigation/keybinding-resolver';
import {
  DEFAULT_COMMANDS,
  DEFAULT_KEYBINDINGS,
  DEFAULT_MENUS,
  setCommandActionHandlers,
  registerDefaultCommands,
  registerMcpCommands,
  registerFemevCommands,
} from '../../src/services/navigation/default-commands';
import { commandRegistry } from '../../src/services/navigation/command-registry';
import { WhenTokenizer, WhenParser, parseWhenClause } from '../../src/services/when/when-parser';
import { evaluateWhenClause } from '../../src/services/when/when-clause';
import { useKeyboardShortcuts, type ShortcutHandlers } from '../../src/hooks/useKeyboardShortcuts';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => map.get(k) ?? null,
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    removeItem: (k: string) => {
      map.delete(k);
    },
    setItem: (k: string, v: string) => {
      map.set(k, String(v));
    },
  };
}

function createFakeIndexedDB() {
  const dbs = new Map<string, Map<string, unknown>>();
  const makeRequest = <T,>(executor: () => T) => {
    const req: any = { result: undefined, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
    queueMicrotask(() => {
      try {
        req.result = executor();
        req.onsuccess?.();
      } catch (err) {
        req.error = err;
        req.onerror?.();
      }
    });
    return req;
  };
  const keyStr = (k: unknown) => (Array.isArray(k) ? k.join('::') : String(k));

  return {
    open(dbName: string) {
      if (!dbs.has(dbName)) dbs.set(dbName, new Map());
      const storeMap = dbs.get(dbName)!;
      const req: any = { result: undefined, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
      queueMicrotask(() => {
        const db: any = {
          objectStoreNames: { contains: () => false },
          createObjectStore: () => ({ createIndex: () => {} }),
          transaction: (_name: string, _mode: string) => {
            const tx: any = { oncomplete: null, onerror: null };
            const objStore: any = {
              put: (val: any) => {
                const k = val.sessionId && val.key ? [val.sessionId, val.key] : val.projectId && val.path ? [val.projectId, val.path] : val.id;
                const r = makeRequest(() => {
                  storeMap.set(keyStr(k), val);
                  return undefined;
                });
                queueMicrotask(() => tx.oncomplete?.());
                return r;
              },
              get: (k: any) => makeRequest(() => storeMap.get(keyStr(k))),
              delete: (k: any) => {
                const r = makeRequest(() => {
                  storeMap.delete(keyStr(k));
                  return undefined;
                });
                queueMicrotask(() => tx.oncomplete?.());
                return r;
              },
              getAll: () => makeRequest(() => Array.from(storeMap.values())),
              getAllKeys: () =>
                makeRequest(() =>
                  Array.from(storeMap.keys()).map((k) => (k.includes('::') ? k.split('::') : k))
                ),
              index: () => ({
                getAll: (projId: string) =>
                  makeRequest(() => Array.from(storeMap.values()).filter((v: any) => v.projectId === projId)),
              }),
            };
            tx.objectStore = () => objStore;
            return tx;
          },
        };
        req.result = db;
        req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  };
}

describe('Src Services & Workers Coverage Suite (Wave 2B)', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', createMemoryStorage());
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('Workers (pyodide-opfs-cache, notebook.worker, search.worker, pyodide.worker)', () => {
    it('covers MemoryOpfsAdapter, BrowserOpfsAdapter, Cache API fallback chain, and cache invalidation', async () => {
      const mem = new MemoryOpfsAdapter();
      expect(await mem.readFile('a.wasm', PYODIDE_VERSION)).toBeNull();
      await mem.writeFile('a.wasm', new Uint8Array([1, 2, 3]), PYODIDE_VERSION);
      expect(await mem.readFile('a.wasm', PYODIDE_VERSION)).toEqual(new Uint8Array([1, 2, 3]));
      await mem.invalidateVersion(PYODIDE_VERSION);
      expect(await mem.readFile('a.wasm', PYODIDE_VERSION)).toBeNull();
      await mem.writeFile('b.wasm', new Uint8Array([9]), PYODIDE_VERSION);
      mem.clear();
      expect(await mem.readFile('b.wasm', PYODIDE_VERSION)).toBeNull();

      // BrowserOpfsAdapter with mocked navigator.storage + caches
      const fileBytes = new Map<string, Uint8Array>();
      const fakeDir = {
        getFileHandle: async (name: string) => ({
          getFile: async () => {
            const bytes = fileBytes.get(name);
            if (!bytes) throw new Error('missing');
            return { arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
          },
          createWritable: async () => ({
            write: async (d: Uint8Array) => {
              fileBytes.set(name, d);
            },
            close: async () => {},
          }),
        }),
      };
      const removedDirs: string[] = [];
      vi.stubGlobal('navigator', {
        storage: {
          getDirectory: async () => ({
            getDirectoryHandle: async () => fakeDir,
            removeEntry: async (name: string) => {
              removedDirs.push(name);
            },
          }),
        },
      });
      const cacheEntries = new Map<string, Response>();
      const deletedCaches: string[] = [];
      vi.stubGlobal('caches', {
        open: async () => ({
          match: async (url: string) => cacheEntries.get(url) ?? undefined,
          put: async (url: string, resp: Response) => {
            cacheEntries.set(url, resp);
          },
        }),
        delete: async (name: string) => {
          deletedCaches.push(name);
          return true;
        },
      });

      const browserAdapter = new BrowserOpfsAdapter();
      const cdnBytes = new Uint8Array([4, 5, 6, 7]);
      const cdnFetch = vi.fn().mockResolvedValueOnce(new Response(cdnBytes, { status: 200 }));
      const fromCdn = await fetchPyodideAssetWithFallback('test.wasm', 'https://cdn.example/test.wasm', PYODIDE_VERSION, browserAdapter, cdnFetch);
      expect(fromCdn.source).toBe('cdn');

      const fromOpfs = await fetchPyodideAssetWithFallback('test.wasm', 'https://cdn.example/test.wasm', PYODIDE_VERSION, browserAdapter, cdnFetch);
      expect(fromOpfs.source).toBe('opfs');

      // Cache API hit when OPFS empty
      fileBytes.clear();
      const fromCacheApi = await fetchPyodideAssetWithFallback('test.wasm', 'https://cdn.example/test.wasm', PYODIDE_VERSION, browserAdapter, cdnFetch);
      expect(fromCacheApi.source).toBe('cache-api');

      // CDN HTTP failure
      cacheEntries.clear();
      fileBytes.clear();
      const failFetch = vi.fn().mockResolvedValueOnce(new Response('err', { status: 502 }));
      await expect(
        fetchPyodideAssetWithFallback('bad.wasm', 'https://cdn.example/bad.wasm', PYODIDE_VERSION, new MemoryOpfsAdapter(), failFetch)
      ).rejects.toThrow(/HTTP 502/);

      await invalidatePyodideCache(PYODIDE_VERSION, browserAdapter);
      expect(removedDirs[0]).toContain(PYODIDE_VERSION);
      expect(deletedCaches[0]).toContain(PYODIDE_VERSION);
    });

    it('covers PersistentNotebookKernel and search.worker / notebook.worker / pyodide.worker message handlers', async () => {
      const kernel = new PersistentNotebookKernel();
      const r1 = await kernel.executeCell('c1', '# comment\nx = 10\ny = x * 2\nimport math\nz = unknownIdent\nprint(x)\nprint("hi")\nprint(2 + 3)\nprint(unbalanced(( )', 5000, 'req-1');
      expect(r1.status).toBe('success');
      expect(r1.stdout).toContain('10');
      expect(r1.stdout).toContain('hi');
      expect(r1.stdout).toContain('5');
      expect(kernel.isCellRunning('c1')).toBe(false);

      const timeoutRes = await kernel.executeCell('c2', 'while True:\n  pass', 150, 'req-2');
      expect(timeoutRes.status).toBe('timeout');
      const state = kernel.getState('req-3');
      expect(state.variableNames).toContain('x');
      const restart = kernel.restartKernel('req-4');
      expect(restart.variablesLost).toBe(true);

      // Concurrent duplicate guard test
      (kernel as any).activeCellExecutions.add('dup');
      const dupRes = await kernel.executeCell('dup', 'print(1)', 1000);
      expect(dupRes.status).toBe('error');
      (kernel as any).activeCellExecutions.delete('dup');

      // Test worker message listener paths by dispatching message listeners via custom EventTarget self
      const posted: unknown[] = [];
      const listeners = new Map<string, ((e: MessageEvent) => Promise<void> | void)[]>();
      const workerSelf: any = {
        postMessage: (msg: unknown) => posted.push(msg),
        addEventListener: (type: string, fn: (e: MessageEvent) => void) => {
          const arr = listeners.get(type) ?? [];
          arr.push(fn);
          listeners.set(type, arr);
        },
        onmessage: null as ((e: MessageEvent) => Promise<void>) | null,
      };
      vi.stubGlobal('self', workerSelf);
      vi.resetModules();

      await import('../../src/workers/search.worker');
      await import('../../src/workers/notebook.worker');
      await import('../../src/workers/pyodide.worker');

      const msgListeners = listeners.get('message') ?? [];
      for (const fn of msgListeners) {
        await fn({ data: { type: 'INDEX_BATCH', documents: [{ id: 'd1', title: 'Nat', content: 'theorem t : True := trivial', kind: 'lean4', filePath: 'Main.lean' }] } } as MessageEvent);
        await fn({ data: { type: 'SEARCH', query: 'trivial' } } as MessageEvent);
        await fn({ data: { type: 'CLEAR' } } as MessageEvent);
        await fn({ data: { type: 'EXECUTE_CELL', requestId: 'r-nb', payload: { cellId: 'w1', code: 'print(42)', timeoutMs: 1000 } } } as MessageEvent);
        await fn({ data: { type: 'GET_STATE', requestId: 'r-st' } } as MessageEvent);
        await fn({ data: { type: 'RESTART_KERNEL', requestId: 'r-rs' } } as MessageEvent);
      }

      if (workerSelf.onmessage) {
        await workerSelf.onmessage({ data: null } as MessageEvent);
        await workerSelf.onmessage({ data: { type: 'PING' } } as MessageEvent);
        await workerSelf.onmessage({ data: { type: 'INIT' } } as MessageEvent);
        await workerSelf.onmessage({ data: { type: 'EXECUTE', payload: { code: 'print(1)' } } } as MessageEvent);
        await workerSelf.onmessage({ data: { type: 'MOUNT_ZIP', payload: { buffer: new Uint8Array([1]) } } } as MessageEvent);
        await workerSelf.onmessage({ data: { type: 'WRITE_FILES', payload: { files: [{ path: 'dir/a.py', content: 'x=1' }] } } } as MessageEvent);
      }

      expect(posted.some((m: any) => m.type === 'INDEXED')).toBe(true);
      expect(posted.some((m: any) => m.type === 'SEARCH_RESULTS')).toBe(true);
      expect(posted.some((m: any) => m.type === 'PONG')).toBe(true);
      expect(posted.some((m: any) => m.type === 'ZIP_MOUNTED_SUCCESS')).toBe(true);
      expect(posted.some((m: any) => m.type === 'FILES_WRITTEN_SUCCESS')).toBe(true);
    });
  });

  describe('Bibliography, PipelineOrchestrator, IndexedDBSessionDataStore, MultiKernelVerifier', () => {
    it('covers BibliographyService parsing, all 4 styles, and BibTeX export', () => {
      const custom = new BibliographyService([
        {
          id: 'k1',
          type: 'book',
          title: 'Types and Proofs',
          author: [{ family: 'Pierce' }],
          issued: { 'date-parts': [[2002]] },
          'container-title': 'MIT Press',
        },
      ]);
      expect(custom.getItem('k1')?.title).toBe('Types and Proofs');
      expect(bibliographyService.listItems().length).toBeGreaterThanOrEqual(2);

      const bib = `
        @article{smith2024, title={Lean Discovery}, author={Smith, Alice and Bob Jones}, year={2024}, journal={J. Formal}, doi={10.1000/1}, url={https://example.org}}
        @book{bk2020, title={Book T}, author={Ada}, year={2020}}
        @inproceedings{conf21, title={Conf T}, author={Lee}, year={2021}, booktitle={CPP}}
        @incollection{ch22, title={Chap T}, year={2022}}
        @phdthesis{th23, title={Thesis T}, year={2023}}
        @software{sw25, title={Soft T}, year={2025}}
      `;
      const parsed = custom.parseBibtex(bib);
      expect(parsed.length).toBe(6);

      const item = custom.getItem('smith2024')!;
      expect(custom.formatCitation(item, 'ieee')).toContain('DOI: 10.1000/1');
      expect(custom.formatCitation(item, 'apa')).toContain('https://doi.org/10.1000/1');
      expect(custom.formatCitation(item, 'nature')).toContain('J. Formal');
      expect(custom.formatCitation(item, 'ams')).toContain('(2024)');
      expect(custom.exportBibtex()).toContain('@book{bk2020');
    });

    it('covers IndexedDBSessionDataStore (IndexedDB + fallback) and PipelineOrchestrator policies', async () => {
      vi.stubGlobal('indexedDB', createFakeIndexedDB());
      const store = new IndexedDBSessionDataStore('sess-cov-1');
      await store.set('seed', { a: 1 });
      expect(await store.get('seed')).toEqual({ a: 1 });
      // Read bypassing memory cache to hit IDB path
      (store as any).memoryFallback.clear();
      expect(await store.get('seed')).toEqual({ a: 1 });
      expect(await store.get('nonexistent')).toBeUndefined();
      expect(await store.list()).toContain('seed');
      await store.clear();

      // Fallback without indexedDB
      vi.stubGlobal('indexedDB', undefined);
      const fallbackStore = new IndexedDBSessionDataStore('sess-cov-2');
      await fallbackStore.set('k', 'v');
      expect(await fallbackStore.get('k')).toBe('v');
      expect(await fallbackStore.list()).toEqual(['k']);
      await fallbackStore.clear();

      const mockPyodide = {
        status: 'ready' as const,
        isReady: true,
        error: null,
        execute: vi
          .fn()
          .mockResolvedValueOnce({ status: 'success', stdout: '42\n', stderr: '', exitCode: 0, durationMs: 5 })
          .mockRejectedValueOnce(new Error('py crash'))
          .mockResolvedValueOnce({ status: 'error', stdout: '', stderr: 'bad', exitCode: 1, durationMs: 2 }),
      };

      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              step: 2,
              language: 'lean4',
              status: 'success',
              stdout: 'ok',
              stderr: '',
              durationMs: 10,
              verified: true,
              simulated: false,
              executedIn: 'server',
            }),
            { status: 200 }
          )
        )
        .mockResolvedValueOnce(new Response('server fail', { status: 500 }));

      const orchestrator = new PipelineOrchestrator(mockPyodide as any, 'sess-orch-1');
      const updates: number[] = [];
      const res1 = await orchestrator.run(
        {
          executionPolicy: 'fail-fast',
          initialData: { 'in.json': { val: 7 } },
          pipeline: [
            { step: 1, language: 'python', code: 'print(42)', inputFiles: ['in.json'], outputFiles: ['out.json'] },
            { step: 2, language: 'lean4', code: 'theorem t : True := trivial', inputFiles: ['out.json'] },
          ],
        },
        (s) => updates.push(s.step)
      );
      expect(res1.pipelineVerified).toBe(true);
      expect(updates).toEqual([1, 2]);
      expect(orchestrator.getSessionStore().sessionId).toBe('sess-orch-1');

      // fail-fast abort after error + require-verified abort
      const res2 = await orchestrator.run({
        executionPolicy: 'fail-fast',
        pipeline: [
          { step: 1, language: 'python', code: 'raise Exception()' },
          { step: 2, language: 'lean4', code: 'theorem x : True := trivial' },
        ],
      });
      expect(res2.steps.length).toBe(1);
      expect(res2.pipelineVerified).toBe(false);

      const res3 = await orchestrator.run({
        executionPolicy: 'require-verified',
        pipeline: [
          { step: 1, language: 'lean4', code: 'theorem fail : False := sorry' },
          { step: 2, language: 'python', code: 'print(1)' },
        ],
      });
      expect(res3.steps.length).toBe(1);
      expect(res3.steps[0]?.status).toBe('error');
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    it('covers MultiKernelVerifier CVE checks, command builder, fail-closed checks, and simulated disagreement', async () => {
      const verifier = new MultiKernelVerifier();
      expect(PARANOID_KERNELS.length).toBe(6);
      expect(verifier.getCveStatus('v4.35.0', true)).toBe('not_affected');
      expect(verifier.getCveStatus('v4.33.1', false)).toBe('not_affected');
      expect(verifier.getCveStatus('v4.32.2', false)).toBe('fixed-by-version');
      expect(verifier.getCveStatus('v4.10.0', true)).toBe('mitigated-by-paranoid-check');
      expect(verifier.getCveStatus('v4.10.0', false)).toBe('not-applicable');

      expect(() => verifier.buildLakeCheckCommand({ useSandbox: false })).toThrow(/SANDBOX_POLICY_VIOLATION/);
      expect(verifier.buildLakeCheckCommand({ paranoid: true })).toBe('lake check --paranoid');
      expect(verifier.buildLakeCheckCommand({ kernel: 'nanoda' })).toBe('lake check nanoda');
      expect(verifier.buildLakeCheckCommand({})).toBe('lake check');

      expect(() => verifier.generateExtendedCertificate()).toThrow(/CERTIFICATION_AUTHORITY_DENIED/);
      expect(await verifier.computeDeclarationDigest('t', 'rfl', 'v4.35.0')).toMatch(/^[a-f0-9]{64}$/);

      await expect(verifier.verifyMultiKernel({ useSandbox: false })).rejects.toThrow(/SANDBOX_POLICY_VIOLATION/);
      expect((await verifier.verifyParanoid({ code: 'rfl', inadvisablyNoSandbox: true })).error?.code).toBe('SANDBOX_VIOLATION');
      expect((await verifier.verifyParanoid({ code: 'theorem x : True := by sorry' })).error?.code).toBe('SORRY_REJECTED');
      expect((await verifier.verifyParanoid({ code: 'theorem x : True := trivial', toolchainVersion: 'v4.10.0' })).error?.code).toBe('UNSUPPORTED_TOOLCHAIN');

      const disagree = await verifier.verifyMultiKernel({
        leanCode: 'theorem a : True := trivial',
        toolchain: 'v4.35.0',
        simulateDisagreement: true,
      });
      expect(disagree.multiKernelStatus).toBe('disagreement');
      expect(disagree.kernelDisagreements).toContain('nanoda');

      const unavailable = await verifier.verifyMultiKernel({
        code: 'theorem a : True := trivial',
        toolchainVersion: 'v4.32.2',
      });
      expect(unavailable.multiKernelStatus).toBe('unavailable');
      expect(unavailable.kernelStatuses.length).toBe(6);
    });
  });

  describe('Discovery (PythonDependencyResolver, PyPiWheelQueryService, PackageTierClassifier)', () => {
    it('parses requirements/pyproject, extracts Python constraints, classifies wheels, and evaluates compatibility', async () => {
      const reqs = parseRequirementsTxt('# comment\n-e .\nnumpy>=1.26 # inline\nsympy==1.12\ntorch>=2.0\n');
      expect(reqs.map((r) => r.name)).toEqual(['numpy', 'sympy', 'torch']);

      const toml = `
[project]
requires-python = ">=3.11"
dependencies = [
  "scipy>=1.10",
  "httpx",
]
[tool.poetry.dependencies]
python = "^3.12"
pandas = "^2.1"
`;
      const parsedToml = parsePyprojectToml(toml);
      expect(parsedToml.length).toBeGreaterThanOrEqual(3);
      expect(extractRequiresPython(toml)).toBe('>=3.11');
      expect(extractRequiresPython('[tool.poetry.dependencies]\npython = "^3.12"')).toBe('^3.12');
      expect(extractRequiresPython('python_requires = >=3.10')).toBe('>=3.10');
      expect(extractRequiresPython('- python>=3.11')).toBe('>=3.11');
      expect(extractRequiresPython('no version here')).toBeUndefined();

      const resolver = new PythonDependencyResolver();
      expect(resolver.parseRequirements('sympy').length).toBe(1);
      expect(resolver.parsePyproject(toml).length).toBeGreaterThanOrEqual(3);

      const compat = evaluatePythonCompatibility([{ path: 'sub/requirements.txt', content: 'sympy==1.12' }]);
      expect(compat.status).toBe('compatible');
      const mismatch = resolver.evaluate([{ path: 'pyproject.toml', content: 'dependencies = [\n"torch"\n]' }]);
      expect(mismatch.ecosystem).toBe('python');

      // Wheel parsing & PyPiWheelQueryService
      expect(parseWheelFilename('foo.tar.gz')).toBeNull();
      expect(parseWheelFilename('bad-whl.whl')).toBeNull();
      expect(parseWheelFilename('numpy-2.0.0-1-cp314-cp314-pyemscripten_2026_0_wasm32.whl')?.isPep783Wasm2026).toBe(true);
      expect(parseWheelFilename('sympy-1.13-py3-none-any.whl')?.isPurePython).toBe(true);

      const qSvc = new PyPiWheelQueryService();
      const wasm26 = qSvc.evaluateReleaseFiles('pkg', '1.0', [
        { filename: 'pkg-1.0-cp314-cp314-pyemscripten_2026_0_wasm32.whl', url: 'https://u/1', size: 100, packagetype: 'bdist_wheel' },
      ]);
      expect(wasm26.hasWasm2026Wheel).toBe(true);
      const wasm25 = qSvc.evaluateReleaseFiles('pkg', '1.0', [
        { filename: 'pkg-1.0-cp313-cp313-pyemscripten_2025_0_wasm32.whl', url: 'https://u/2', size: 100, packagetype: 'bdist_wheel' },
      ]);
      expect(wasm25.hasWasm2025WheelOnly).toBe(true);
      const pure = qSvc.evaluateReleaseFiles('pkg', '1.0', [
        { filename: 'pkg-1.0-py3-none-any.whl', url: 'https://u/3', size: 100, packagetype: 'bdist_wheel' },
      ]);
      expect(pure.hasPurePythonWheel).toBe(true);
      const sdist = qSvc.evaluateReleaseFiles('pkg', '1.0', [
        { filename: 'pkg-1.0.tar.gz', url: 'https://u/4', size: 100, packagetype: 'sdist' },
      ]);
      expect(sdist.hasSourceDist).toBe(true);
      expect(qSvc.evaluateReleaseFiles('pkg', '1.0', []).platformTag).toBe('incompatible');

      // Query cache & network paths
      qSvc.setCachedResult('cached-pkg', pure);
      expect(await qSvc.queryPyPiPackage('cached-pkg')).toEqual(pure);
      qSvc.clearCache();

      vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response('not found', { status: 404 }))
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              info: { name: 'sympy', version: '1.13' },
              urls: [{ filename: 'sympy-1.13-py3-none-any.whl', url: 'https://u/sympy', size: 50, packagetype: 'bdist_wheel' }],
            }),
            { status: 200 }
          )
        )
        .mockRejectedValueOnce(new Error('network down'));

      expect(await qSvc.queryPyPiPackage('missing-pkg', 200)).toBeNull();
      expect((await qSvc.queryPyPiPackage('sympy', 200))?.hasPurePythonWheel).toBe(true);
      expect(await qSvc.queryPyPiPackage('err-pkg', 200)).toBeNull();

      // PackageTierClassifier + evaluatePythonCompatibilityAsync
      const classifier = new PackageTierClassifier();
      expect(classifier.classifySynchronous('unindexed-xyz-pkg').tier).toBe('pure-python');
      for (const tier of ['wheel-available', 'pyodide-recipe', 'recipe-patched-pure-python', 'pure-python', 'build-required', 'incompatible'] as const) {
        expect(classifier.getTierBadgeInfo(tier, 'pure-python').label).toContain('[');
      }

      pyPiWheelQueryService.clearCache();
      pyPiWheelQueryService.setCachedResult('w26pkg', wasm26);
      pyPiWheelQueryService.setCachedResult('w25pkg', wasm25);
      pyPiWheelQueryService.setCachedResult('sdistpkg', sdist);
      pyPiWheelQueryService.setCachedResult('purepkg', pure);
      pyPiWheelQueryService.setCachedResult('incomp', qSvc.evaluateReleaseFiles('incomp', '1.0', []));
      vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));

      expect((await classifier.classifyAsync('w26pkg')).tier).toBe('wheel-available');
      expect((await classifier.classifyAsync('w25pkg')).tier).toBe('incompatible');
      expect((await classifier.classifyAsync('sdistpkg')).tier).toBe('build-required');
      expect((await classifier.classifyAsync('purepkg')).tier).toBe('pure-python');
      expect((await classifier.classifyAsync('incomp')).tier).toBe('incompatible');
      expect((await evaluatePythonCompatibilityAsync([{ path: 'requirements.txt', content: 'purepkg\nw25pkg' }])).status).toBe('mismatch');
      expect((await resolver.evaluateAsync([{ path: 'pyproject.toml', content: 'dependencies = [\n"purepkg"\n]' }])).status).toBe('compatible');
      pyPiWheelQueryService.clearCache();
    });
  });

  describe('AI Budgets & Free Providers, ProjectRepository, VFS, Context, Navigation & WhenParser', () => {
    it('covers TokenBudgetManager thresholds/resets/CSV and all 6 BaseFreeLlmProviders', async () => {
      const tbm = new TokenBudgetManager();
      const warnings: number[] = [];
      const unsub = tbm.onWarning((w) => warnings.push(w.threshold));
      tbm.setMockTime(Date.UTC(2026, 4, 10, 12, 0, 0));

      tbm.recordUsage('openrouter', 165_000, 0); // >80% of 200k
      tbm.recordUsage('openrouter', 28_000, 0);  // >95%
      tbm.recordUsage('openrouter', 10_000, 0);  // >=100%
      expect(warnings).toEqual([80, 95, 100]);
      expect(tbm.isExhausted('openrouter')).toBe(true);
      expect(tbm.exportCsv()).toContain('EXHAUSTED');

      // Advance 1 day -> daily resets
      tbm.setMockTime(Date.UTC(2026, 4, 11, 12, 0, 0));
      expect(tbm.getBudget('openrouter')?.usedToday).toBe(0);
      // Advance 1 month -> monthly resets
      tbm.setMockTime(Date.UTC(2026, 5, 1, 12, 0, 0));
      expect(tbm.getBudget('openrouter')?.usedThisMonth).toBe(0);
      unsub();

      // Free providers
      const req = { code: 'theorem a : True := by sorry', errorMessage: 'unsolved goals', language: 'lean4' as const };
      const nim = new NvidiaNimProvider();
      expect(await nim.isAvailable()).toBe(true);
      expect((await nim.suggest(req)).success).toBe(true);
      nim.recordFailure();
      expect(nim.getConsecutiveFailures()).toBe(1);
      nim.resetFailures();
      // Exhaust RPM on one NIM model
      for (let i = 0; i < 40; i++) await nim.suggest(req, 'meta/llama-3.3-70b-instruct');
      expect((await nim.suggest(req, 'meta/llama-3.3-70b-instruct')).error?.code).toBe('RATE_LIMITED');

      for (const p of [new GroqProvider(), new CerebrasProvider(), new GeminiProvider(), new OpenRouterProvider(), new MistralProvider()]) {
        expect(await p.isAvailable()).toBe(true);
        expect((await p.suggest(req)).success).toBe(true);
      }

      // Exhaust tokenBudgetManager for openrouter and check singleton exhaustion path
      tokenBudgetManager.recordUsage('openrouter', 250_000, 0);
      const exhaustedOpenRouter = new OpenRouterProvider();
      expect((await exhaustedOpenRouter.suggest(req)).error?.code).toBe('RATE_LIMITED');
      tokenBudgetManager.setMockTime(Date.now() + 86_400_000 * 40);
      expect(tokenBudgetManager.getBudget('openrouter')?.usedToday).toBe(0);
      tokenBudgetManager.setMockTime(null);
    });

    it('covers ProjectRepository and VirtualFileSystem with IDB + ZIP export + download + file tree', async () => {
      vi.stubGlobal('indexedDB', createFakeIndexedDB());
      const repo = new ProjectRepository();
      const projId = '11111111-1111-4111-8111-111111111111';
      const proj = {
        id: projId,
        name: 'Repo1',
        type: 'lean4' as const,
        files: [
          { path: 'src/Main.lean', content: 'theorem t : True := trivial', language: 'lean4' as const },
          { path: '.lake/build.olean', content: 'skip', language: 'lean4' as const },
          { path: 'README.md', content: '# Hi', language: 'markdown' as const },
        ],
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
        isPinned: false,
      };
      await repo.saveProject(proj);
      expect((await repo.listProjects()).length).toBe(1);
      (repo as any).memoryRepo.clear();
      expect((await repo.getProject(projId))?.name).toBe('Repo1');
      expect(await repo.getProject('missing')).toBeNull();
      const zipBlob = repo.exportProjectAsZip(proj);
      expect(zipBlob.type).toBe('application/zip');

      const origCreateObjUrl = URL.createObjectURL;
      const origRevokeObjUrl = URL.revokeObjectURL;
      URL.createObjectURL = vi.fn().mockReturnValue('blob:mock');
      URL.revokeObjectURL = vi.fn();
      const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
      repo.triggerDownload(zipBlob, 'repo.zip');
      expect(clickSpy).toHaveBeenCalled();
      URL.createObjectURL = origCreateObjUrl;
      URL.revokeObjectURL = origRevokeObjUrl;
      await repo.deleteProject(projId);

      const vfsSvc = new VirtualFileSystem();
      await vfsSvc.writeFile('p1', { path: 'dir/b.py', content: 'print(1)', language: 'python' });
      await vfsSvc.writeFile('p1', { path: 'a.lean', content: 'theorem x : True := trivial', language: 'lean4' });
      (vfsSvc as any).memoryCache.clear();
      expect((await vfsSvc.readFile('p1', 'a.lean'))?.language).toBe('lean4');
      expect(await vfsSvc.readFile('p1', 'none.lean')).toBeNull();
      const listed = await vfsSvc.listFiles('p1');
      expect(listed.length).toBe(2);
      const tree = vfsSvc.buildFileTree(listed);
      expect(tree[0]?.isDirectory).toBe(true);
      await vfsSvc.deleteFile('p1', 'a.lean');
      await vfsSvc.clearProject('p1');
    });

    it('covers contextUpdaters, KeybindingResolver, default-commands, WhenTokenizer/Parser, and useKeyboardShortcuts', async () => {
      for (const id of ['cursor-position', 'pyodide-ready', 'kimina-ready', 'session-pinned', 'git-branch', 'collaborators', 'proof-progress']) {
        statusBarRegistry.add({ id, text: id, alignment: 'left', priority: 10 });
      }
      contextUpdaters.setEditorContext({ focused: true, readonly: false, hasSelection: true, langId: 'lean4', line: 12, column: 4 });
      contextUpdaters.setRuntimeContext({ pyodideReady: true, kiminaReady: true, pantographReady: false, toolchainMismatch: true, toolchainText: 'Lean v4.35' });
      contextUpdaters.setRuntimeContext({ pyodideReady: false, toolchainMismatch: false });
      contextUpdaters.setRuntimeContext({ toolchainText: 'Lean Custom' });
      contextUpdaters.setWorkspaceContext({ exists: true, hasUnsaved: true, pinned: true, workspaceName: 'Lab', fileCount: 3 });
      contextUpdaters.setCollaborationContext({ active: true, role: 'maintainer', count: 1 });
      contextUpdaters.setCollaborationContext({ count: 2 });
      contextUpdaters.setProofContext({ openGoalCount: 1, hasActiveProof: true, searchRunning: false });
      contextUpdaters.setProofContext({ openGoalCount: 0 });
      contextUpdaters.setDrawerContext({ open: true, tab: 'output' });
      contextUpdaters.setAiContext({ configured: true, consentGiven: true });
      expect(contextKeyService.getKey('leanFile')).toBe(true);
      expect(statusBarRegistry.getItem('proof-progress')?.text).toContain('0 Open Goals');
      statusBarRegistry.reset();

      // WhenTokenizer & WhenParser & evaluateWhenClause
      const clauses = [
        '',
        "editorLangId == 'lean4' && (presenceCount >= 1 || !editorReadonly)",
        "presenceCount > 0 && presenceCount < 10 && presenceCount <= 2 && editorLangId != 'python'",
        "editorLangId =~ /^lean/i && editorLangId in allowedLangs && editorLangId not in blockedLangs",
        'true && not false',
      ];
      for (const c of clauses.slice(0, 4)) {
        const ast = parseWhenClause(c);
        expect(ast).toBeDefined();
      }
      expect(evaluateWhenClause("editorLangId == 'lean4' && !editorReadonly", contextKeyService)).toBe(true);
      expect(evaluateWhenClause("presenceCount > 0 && drawerTab =~ /^out/", contextKeyService)).toBe(true);
      expect(new WhenTokenizer('a in b not in c not d <= 5 >= 1 != "x\\"y" /abc/i').tokenize().length).toBeGreaterThan(5);
      expect(() => parseWhenClause('(a == 1')).toThrow();
      expect(() => parseWhenClause('a b')).toThrow();
      expect(() => parseWhenClause('')).not.toThrow();
      expect(() => new WhenParser([{ type: 'EOF', value: '' }]).parse()).toThrow();

      // KeybindingResolver + default-commands
      const called: string[] = [];
      setCommandActionHandlers({
        onRun: () => called.push('run'),
        onCheck: () => called.push('check'),
        onSave: () => called.push('save'),
        onNewProject: () => called.push('new'),
        onOpenProject: () => called.push('open'),
        onExportZip: () => called.push('export'),
        onImportZip: () => called.push('import'),
        onToggleExplorer: () => called.push('explorer'),
        onToggleDrawer: () => called.push('drawer'),
        onToggleInfoview: () => called.push('info'),
        onOpenMemory: () => called.push('mem'),
        onOpenAutoFix: () => called.push('fix'),
        onOpenProofAutomation: () => called.push('proof'),
        onOpenBlueprint: () => called.push('bp'),
        onOpenDiscovery: () => called.push('disc'),
        onOpenProviders: () => called.push('prov'),
        onOpenMcpTools: () => called.push('mcp'),
        onOpenCommandPalette: () => called.push('pal'),
        onOpenShortcuts: () => called.push('keys'),
        onOpenDoc: () => called.push('doc'),
        onFormat: () => called.push('fmt'),
        onUndo: () => called.push('undo'),
        onRedo: () => called.push('redo'),
        onFind: () => called.push('find'),
        onReplace: () => called.push('rep'),
        onGotoLine: () => called.push('goto'),
        onOpenFemev: () => called.push('femev'),
      });
      const d1 = registerDefaultCommands();
      const d2 = registerMcpCommands();
      const d3 = registerFemevCommands();
      for (const cmd of DEFAULT_COMMANDS) {
        await commandRegistry.executeCommand(cmd.id);
      }
      await commandRegistry.executeCommand('tools.mcpTools');
      await commandRegistry.executeCommand('tools.femevWorkflow');
      expect(DEFAULT_KEYBINDINGS.length).toBeGreaterThan(20);
      expect(DEFAULT_MENUS.length).toBe(8);
      expect(called.length).toBeGreaterThanOrEqual(30);

      const kb = new KeybindingResolver();
      const kbDisp = kb.registerKeybinding({ commandId: 'runtime.run', key: '$mod+Enter', when: 'editorFocus' });
      const kbMany = kb.registerKeybindings([{ commandId: 'tools.commandPalette', key: '$mod+k' }]);
      kb.attach(window);
      expect(kb.getKeybindingForCommand('runtime.run')).toBe('$mod+Enter');
      expect(kb.getKeybindingForCommand('missing')).toBeUndefined();
      expect(kb.getAllBindings().length).toBe(2);
      expect(kb.formatKeybindingDisplay('$mod+Shift+k Control+Alt+s')).toContain('CTRL');
      kbDisp.dispose();
      kbMany.dispose();
      kb.reset();
      d3.dispose();
      d2.dispose();
      d1.dispose();

      // useKeyboardShortcuts hook in jsdom
      const shortcutEvents: string[] = [];
      const handlers: ShortcutHandlers = {
        onOpenSettings: () => shortcutEvents.push('settings'),
        onNewProject: () => shortcutEvents.push('newProject'),
        onRunCode: () => shortcutEvents.push('run'),
        onOpenGallery: () => shortcutEvents.push('gallery'),
        onToggleExplorer: () => shortcutEvents.push('explorer'),
        onCloseTab: () => shortcutEvents.push('closeTab'),
        onTogglePipeline: () => shortcutEvents.push('pipeline'),
        onSplitEditor: () => shortcutEvents.push('split'),
        onReopenTab: () => shortcutEvents.push('reopen'),
        onToggleZenMode: () => shortcutEvents.push('zen'),
        onEscape: () => shortcutEvents.push('escape'),
      };
      function Harness() {
        useKeyboardShortcuts(handlers);
        return <div />;
      }
      render(<Harness />);

      const fire = (init: KeyboardEventInit) =>
        act(() => {
          window.dispatchEvent(new KeyboardEvent('keydown', init));
        });
      fire({ key: ',', ctrlKey: true });
      fire({ key: 'N', ctrlKey: true, shiftKey: true });
      fire({ key: 'Enter', ctrlKey: true });
      fire({ key: 'k', ctrlKey: true });
      fire({ key: 'b', ctrlKey: true });
      fire({ key: 'w', ctrlKey: true });
      fire({ key: 'P', ctrlKey: true, shiftKey: true });
      fire({ key: '\\', ctrlKey: true });
      fire({ key: 'T', ctrlKey: true, shiftKey: true });
      fire({ key: 'x', ctrlKey: true, altKey: true });
      fire({ key: 'Escape' });

      expect(shortcutEvents).toEqual([
        'settings',
        'newProject',
        'run',
        'gallery',
        'explorer',
        'closeTab',
        'pipeline',
        'split',
        'reopen',
        'zen',
        'escape',
      ]);
    });
  });
});
