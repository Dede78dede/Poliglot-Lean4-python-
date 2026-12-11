/** @vitest-environment jsdom */
import fs from 'node:fs';
import path from 'node:path';
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BrowserOpfsAdapter,
  computeSha256Hex,
  DEFAULT_PYODIDE_INDEX_URL,
  extractLockfileManifest,
  fetchPyodideAssetWithFallback,
  loadPyodideManifest,
  MemoryOpfsAdapter,
  PYODIDE_VERSION,
  resolvePyodideIndexUrl,
  verifySha256Hex,
} from '../../src/workers/pyodide-opfs-cache';
import { supportsSharedArrayBufferInterrupt, usePyodide } from '../../src/hooks/usePyodide';

describe('Sprint 3 Pyodide Worker v2: SyncAccessHandle, Fail-Closed SHA-256, SharedArrayBuffer & Index URL', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env['VITE_PYODIDE_INDEX_URL'];
  });

  it('uses FileSystemSyncAccessHandle in Worker OPFS and cleans up entries on deleteFile', async () => {
    const syncStorage = new Map<string, Uint8Array>();
    const syncEvents: string[] = [];

    const fakeDir = {
      getFileHandle: async (name: string, opts?: { create?: boolean }) => {
        if (!opts?.create && !syncStorage.has(name)) {
          throw new Error('NotFoundError');
        }
        return {
          createSyncAccessHandle: async () => {
            syncEvents.push(`open:${name}`);
            return {
              getSize: () => syncStorage.get(name)?.byteLength ?? 0,
              read: (buf: ArrayBufferView) => {
                const src = syncStorage.get(name) ?? new Uint8Array(0);
                const view = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
                view.set(src.subarray(0, view.byteLength));
                syncEvents.push(`read:${name}`);
                return Math.min(src.byteLength, view.byteLength);
              },
              write: (buf: ArrayBufferView) => {
                const src = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
                syncStorage.set(name, new Uint8Array(src));
                syncEvents.push(`write:${name}`);
                return src.byteLength;
              },
              truncate: () => {
                syncStorage.set(name, new Uint8Array(0));
              },
              flush: () => {
                syncEvents.push(`flush:${name}`);
              },
              close: () => {
                syncEvents.push(`close:${name}`);
              },
            };
          },
        };
      },
      removeEntry: async (name: string) => {
        syncStorage.delete(name);
        syncEvents.push(`remove:${name}`);
      },
    };

    vi.stubGlobal('navigator', {
      storage: {
        getDirectory: async () => ({
          getDirectoryHandle: async () => fakeDir,
        }),
      },
    });

    const adapter = new BrowserOpfsAdapter();
    const sample = new Uint8Array([10, 20, 30, 40]);
    await adapter.writeFile('pyodide.asm.wasm', sample, PYODIDE_VERSION);
    const readBack = await adapter.readFile('pyodide.asm.wasm', PYODIDE_VERSION);

    expect(readBack).toEqual(sample);
    expect(syncEvents).toContain('write:pyodide.asm.wasm');
    expect(syncEvents).toContain('flush:pyodide.asm.wasm');
    expect(syncEvents).toContain('read:pyodide.asm.wasm');

    await adapter.deleteFile('pyodide.asm.wasm', PYODIDE_VERSION);
    expect(await adapter.readFile('pyodide.asm.wasm', PYODIDE_VERSION)).toBeNull();
    expect(syncEvents).toContain('remove:pyodide.asm.wasm');
  });

  it('enforces fail-closed SHA-256 verification when digest is known and falls back when custom asset has no hash', async () => {
    const validBytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const validDigest = await computeSha256Hex(validBytes);
    const verifyValid = await verifySha256Hex(validBytes, validDigest.toUpperCase());
    expect(verifyValid.valid).toBe(true);

    const adapter = new MemoryOpfsAdapter();
    const cacheMap = new Map<string, Response>();
    vi.stubGlobal('caches', {
      open: async () => ({
        match: async (url: string) => cacheMap.get(url) ?? undefined,
        put: async (url: string, resp: Response) => {
          cacheMap.set(url, resp);
        },
        delete: async (url: string) => cacheMap.delete(url),
      }),
      delete: async () => true,
    });

    // 1. Poisoned OPFS entry is evicted automatically and repaired from verified CDN
    await adapter.writeFile('pyodide.asm.wasm', new Uint8Array([99, 99, 99]), PYODIDE_VERSION);
    const goodFetch = vi.fn().mockResolvedValueOnce(new Response(validBytes, { status: 200 }));

    const recovered = await fetchPyodideAssetWithFallback(
      'pyodide.asm.wasm',
      'https://cdn.example/pyodide.asm.wasm',
      PYODIDE_VERSION,
      adapter,
      goodFetch,
      { expectedSha256: validDigest },
    );
    expect(recovered.source).toBe('cdn');
    expect(recovered.verifiedSha256).toBe(true);
    expect(recovered.sha256).toBe(validDigest);

    // 2. Subsequent load hits OPFS and verifies SHA-256 cleanly
    const cachedOpfs = await fetchPyodideAssetWithFallback(
      'pyodide.asm.wasm',
      'https://cdn.example/pyodide.asm.wasm',
      PYODIDE_VERSION,
      adapter,
      goodFetch,
      { expectedSha256: validDigest },
    );
    expect(cachedOpfs.source).toBe('opfs');
    expect(cachedOpfs.verifiedSha256).toBe(true);

    // 3. Poisoned Cache API entry is purged automatically
    await adapter.deleteFile('pyodide.asm.wasm', PYODIDE_VERSION);
    cacheMap.set('https://cdn.example/pyodide.asm.wasm', new Response(new Uint8Array([0, 1, 2]), { status: 200 }));
    const repairFromCdn = vi.fn().mockResolvedValueOnce(new Response(validBytes, { status: 200 }));
    const repairedFromCachePoison = await fetchPyodideAssetWithFallback(
      'pyodide.asm.wasm',
      'https://cdn.example/pyodide.asm.wasm',
      PYODIDE_VERSION,
      adapter,
      repairFromCdn,
      { expectedSha256: validDigest },
    );
    expect(repairedFromCachePoison.source).toBe('cdn');

    // 4. Corrupted CDN response fails closed and does NOT cache poisoned payload
    await adapter.deleteFile('tampered.wasm', PYODIDE_VERSION);
    cacheMap.delete('https://cdn.example/tampered.wasm');
    const badFetch = vi.fn().mockResolvedValueOnce(new Response(new Uint8Array([1, 3, 3, 7]), { status: 200 }));
    await expect(
      fetchPyodideAssetWithFallback(
        'tampered.wasm',
        'https://cdn.example/tampered.wasm',
        PYODIDE_VERSION,
        adapter,
        badFetch,
        { expectedSha256: validDigest },
      ),
    ).rejects.toThrow(/SHA-256 verification failed/);
    expect(await adapter.readFile('tampered.wasm', PYODIDE_VERSION)).toBeNull();

    // 5. Custom VITE_PYODIDE_INDEX_URL asset without declared hash falls back gracefully (verifiedSha256: false)
    const customBytes = new Uint8Array([42, 43, 44]);
    const customFetch = vi.fn().mockResolvedValueOnce(new Response(customBytes, { status: 200 }));
    const hashlessResult = await fetchPyodideAssetWithFallback(
      'custom-unhashed.wasm',
      'https://mirror.internal/pyodide/custom-unhashed.wasm',
      PYODIDE_VERSION,
      adapter,
      customFetch,
    );
    expect(hashlessResult.source).toBe('cdn');
    expect(hashlessResult.verifiedSha256).toBe(false);
    expect(hashlessResult.data).toEqual(customBytes);
  });

  it('parses pyodide-lock.json digests and validates VITE_PYODIDE_INDEX_URL safely', async () => {
    const lockRaw = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'public/pyodide/pyodide-lock.json'), 'utf8'),
    ) as unknown;
    const extracted = extractLockfileManifest(lockRaw);
    expect(extracted['micropip-0.6.0-py3-none-any.whl']).toBe(
      '4a15998dfc3f76906a28723326cae7a68e0a13340058b8d0092fc57ef458cb18',
    );
    expect(extracted['pyodide-lock.json']).toHaveLength(64);

    const lockFetch = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(lockRaw), { status: 200 }));
    const mergedManifest = await loadPyodideManifest('https://mirror.example/pyodide/', lockFetch);
    expect(mergedManifest['numpy-1.26.4-cp312-cp312-pyodide_2024_0_wasm32.whl']).toBeTruthy();

    expect(resolvePyodideIndexUrl()).toBe(DEFAULT_PYODIDE_INDEX_URL);
    expect(resolvePyodideIndexUrl('/pyodide')).toBe('/pyodide/');
    expect(resolvePyodideIndexUrl('http://localhost:8085/pyodide')).toBe('http://localhost:8085/pyodide/');
    process.env['VITE_PYODIDE_INDEX_URL'] = 'https://assets.polyglot.dev/pyodide/v314';
    expect(resolvePyodideIndexUrl()).toBe('https://assets.polyglot.dev/pyodide/v314/');

    expect(() => resolvePyodideIndexUrl('javascript:alert(1)')).toThrow(/Unsafe VITE_PYODIDE_INDEX_URL/);
    expect(() => resolvePyodideIndexUrl('http://untrusted-remote.example/pyodide')).toThrow(/Unsafe VITE_PYODIDE_INDEX_URL/);
  });

  it('configures SharedArrayBuffer interruptBuffer on usePyodide when crossOriginIsolated and triggers cooperative interrupt on cancel', async () => {
    vi.stubGlobal('crossOriginIsolated', true);
    expect(supportsSharedArrayBufferInterrupt()).toBe(true);

    const postedMessages: Array<{ type: string; payload?: Record<string, unknown> }> = [];
    const fakeWorkerInstance = {
      onmessage: null as ((event: MessageEvent) => void) | null,
      onerror: null as ((event: ErrorEvent) => void) | null,
      postMessage: (msg: { type: string; payload?: Record<string, unknown> }) => {
        postedMessages.push(msg);
      },
      terminate: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };

    class MockWorker {
      constructor() {
        return fakeWorkerInstance as unknown as Worker;
      }
    }

    vi.stubGlobal('Worker', MockWorker);

    const { result, unmount } = renderHook(() => usePyodide());
    expect(result.current.canInterruptCooperatively).toBe(true);

    const sabInitMsg = postedMessages.find((m) => m.type === 'SET_INTERRUPT_BUFFER');
    expect(sabInitMsg).toBeDefined();
    const sab = sabInitMsg?.payload?.['buffer'] as SharedArrayBuffer;
    expect(sab).toBeInstanceOf(SharedArrayBuffer);
    const view = new Int32Array(sab);
    expect(Atomics.load(view, 0)).toBe(0);

    act(() => {
      fakeWorkerInstance.onmessage?.({ data: { type: 'PYODIDE_READY' } } as MessageEvent);
    });
    expect(result.current.status).toBe('ready');

    // Trigger cooperative interrupt signal via cancelExecution()
    act(() => {
      result.current.cancelExecution?.();
    });
    expect(Atomics.load(view, 0)).toBe(2);

    // Executing resets interrupt flag back to 0 before dispatch
    let execPromise!: Promise<unknown>;
    act(() => {
      execPromise = result.current.execute('print(1)', 5000);
    });
    expect(Atomics.load(view, 0)).toBe(0);

    act(() => {
      fakeWorkerInstance.onmessage?.({
        data: {
          type: 'EXECUTION_RESULT',
          payload: { status: 'success', stdout: '1', stderr: '', exitCode: 0, durationMs: 5, verified: false },
        },
      } as MessageEvent);
    });
    await expect(execPromise).resolves.toMatchObject({ status: 'success', stdout: '1' });

    unmount();

    // Non-isolated environments gracefully report canInterruptCooperatively=false
    vi.stubGlobal('crossOriginIsolated', false);
    expect(supportsSharedArrayBufferInterrupt()).toBe(false);
  });

  it('wires SET_INTERRUPT_BUFFER and VITE_PYODIDE_INDEX_URL inside pyodide.worker.ts', async () => {
    const posted: Array<Record<string, unknown>> = [];
    const registeredListeners: Array<(e: MessageEvent) => Promise<void>> = [];
    const workerSelf: Record<string, unknown> = {
      postMessage: (msg: Record<string, unknown>) => posted.push(msg),
      addEventListener: (_t: string, fn: (e: MessageEvent) => Promise<void>) => registeredListeners.push(fn),
      onmessage: null,
    };

    vi.stubGlobal('self', workerSelf);
    vi.resetModules();

    await import('../../src/workers/pyodide.worker');

    const sab = new SharedArrayBuffer(4);
    const onmessage = workerSelf['onmessage'] as ((e: MessageEvent) => Promise<void>) | null;
    expect(typeof onmessage).toBe('function');

    await onmessage!({
      data: { type: 'SET_INTERRUPT_BUFFER', payload: { buffer: sab } },
    } as MessageEvent);
    expect(posted.some((m) => m['type'] === 'INTERRUPT_BUFFER_READY')).toBe(true);
  });

  it('covers BrowserOpfsAdapter sync fallback, manifest edge cases, SubtleCrypto missing guard, and non-isolated usePyodide timeouts', async () => {
    // 1. BrowserOpfsAdapter when createSyncAccessHandle throws -> async getFile/createWritable fallback
    const asyncMap = new Map<string, Uint8Array>();
    vi.stubGlobal('navigator', {
      storage: {
        getDirectory: async () => ({
          getDirectoryHandle: async () => ({
            getFileHandle: async (name: string) => ({
              createSyncAccessHandle: async () => {
                throw new Error('Not allowed on main thread');
              },
              getFile: async () => ({
                arrayBuffer: async () => {
                  const d = asyncMap.get(name) ?? new Uint8Array([7, 8]);
                  return d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength);
                },
              }),
              createWritable: async () => ({
                write: async (d: Uint8Array) => {
                  asyncMap.set(name, d);
                },
                close: async () => {},
              }),
            }),
            removeEntry: async () => {
              throw new Error('remove error');
            },
          }),
        }),
      },
    });
    const fallbackAdapter = new BrowserOpfsAdapter();
    await fallbackAdapter.writeFile('fallback.wasm', new Uint8Array([9, 8, 7]), PYODIDE_VERSION);
    expect(await fallbackAdapter.readFile('fallback.wasm', PYODIDE_VERSION)).toEqual(new Uint8Array([9, 8, 7]));
    await fallbackAdapter.deleteFile('fallback.wasm', PYODIDE_VERSION);

    // 2. Malformed lockfile + network error fallback in loadPyodideManifest
    expect(extractLockfileManifest(null)).toEqual({});
    expect(extractLockfileManifest({ packages: { bad: null, ok: { file_name: 'x.whl', sha256: 'ABCD' } } })).toEqual({
      'x.whl': 'abcd',
    });
    const errFetch = vi.fn().mockRejectedValueOnce(new Error('offline'));
    const defaultManifest = await loadPyodideManifest('https://mirror.example/pyodide', errFetch);
    expect(defaultManifest['pyodide-lock.json']).toBeTruthy();

    // 3. computeSha256Hex error when SubtleCrypto missing
    vi.stubGlobal('crypto', {});
    await expect(computeSha256Hex(new Uint8Array([1]))).rejects.toThrow(/SubtleCrypto is unavailable/);

    // 4. Non-isolated usePyodide cancelExecution & timeout/reset/zip/files error paths
    vi.unstubAllGlobals();
    vi.stubGlobal('crossOriginIsolated', false);
    const workers: Array<{
      onmessage: ((e: MessageEvent) => void) | null;
      onerror: ((e: ErrorEvent) => void) | null;
      postMessage: ReturnType<typeof vi.fn>;
      terminate: ReturnType<typeof vi.fn>;
      addEventListener: (t: string, fn: (e: MessageEvent) => void) => void;
      removeEventListener: (t: string, fn: (e: MessageEvent) => void) => void;
      emitMessage: (data: unknown) => void;
    }> = [];
    class MultiMockWorker {
      constructor() {
        const listeners = new Set<(e: MessageEvent) => void>();
        const w = {
          onmessage: null as ((e: MessageEvent) => void) | null,
          onerror: null as ((e: ErrorEvent) => void) | null,
          postMessage: vi.fn(),
          terminate: vi.fn(),
          addEventListener: (_t: string, fn: (e: MessageEvent) => void) => listeners.add(fn),
          removeEventListener: (_t: string, fn: (e: MessageEvent) => void) => listeners.delete(fn),
          emitMessage: (data: unknown) => {
            for (const fn of listeners) fn({ data } as MessageEvent);
          },
        };
        workers.push(w);
        return w as unknown as Worker;
      }
    }
    vi.stubGlobal('Worker', MultiMockWorker);

    const { result, unmount } = renderHook(() => usePyodide());
    expect(result.current.canInterruptCooperatively).toBe(false);

    // Non-isolated cancelExecution terminates pending worker and respawns fresh one
    let cancelledExec!: Promise<unknown>;
    act(() => {
      cancelledExec = result.current.execute('while True: pass', 5000);
    });
    act(() => {
      result.current.cancelExecution?.();
    });
    await expect(cancelledExec).rejects.toThrow(/cancelled via worker termination/);
    expect(workers[0]?.terminate).toHaveBeenCalled();
    expect(workers.length).toBe(2);

    // mountZip & syncFiles error branches + resetWorker
    const zipPromise = result.current.mountZip(new ArrayBuffer(4));
    workers[1]?.emitMessage({ type: 'ZIP_MOUNTED_ERROR', payload: 'bad zip' });
    await expect(zipPromise).rejects.toThrow(/bad zip/);

    const filesPromise = result.current.syncFiles([{ path: 'a.py', content: 'x=1' }]);
    workers[1]?.emitMessage({ type: 'FILES_WRITTEN_ERROR', payload: 'fs full' });
    await expect(filesPromise).rejects.toThrow(/fs full/);

    act(() => {
      result.current.resetWorker();
    });
    expect(workers.length).toBe(3);

    unmount();
  });
});
