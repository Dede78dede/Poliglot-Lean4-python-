/// <reference lib="webworker" />

declare const self: DedicatedWorkerGlobalScope;

interface PyodideInterface {
  runPythonAsync(code: string, options?: { dedent?: boolean }): Promise<unknown>;
  setStdout(options: { batched: (text: string) => void }): void;
  setStderr(options: { batched: (text: string) => void }): void;
  setInterruptBuffer?(buffer: Int32Array): void;
  loadPackage?(packages: string | string[]): Promise<void>;
  unpackArchive?(buffer: ArrayBuffer | Uint8Array, format: string): Promise<void> | void;
  FS?: {
    writeFile(path: string, data: string | Uint8Array): void;
    mkdirTree?(path: string): void;
    mkdir?(path: string): void;
    unlink?(path: string): void;
  };
}

let pyodide: PyodideInterface | null = null;
let interruptBufferView: Int32Array | null = null;

import {
  fetchPyodideAssetWithFallback,
  invalidatePyodideCache,
  loadPyodideManifest,
  PYODIDE_KNOWN_ASSET_HASHES,
  PYODIDE_VERSION,
  resolvePyodideIndexUrl,
  verifySha256Hex,
} from './pyodide-opfs-cache';
import { createLogger } from '../../shared/logging/logger';

const logger = createLogger('pyodide-worker');

let isInitializing = false;

function postWorkerMessage(payload: unknown): void {
  if (typeof self !== 'undefined' && typeof self.postMessage === 'function') {
    self.postMessage(payload);
  }
}

async function loadPyodideRuntime(): Promise<void> {
  if (pyodide || isInitializing) return;
  isInitializing = true;

  try {
    const indexBase = resolvePyodideIndexUrl();
    const wasmUrl = `${indexBase}pyodide.asm.wasm`;

    // Warm / fetch lockfile manifest and WASM asset concurrently via OPFS SyncAccessHandle cache
    const [manifest, assetResult] = await Promise.all([
      loadPyodideManifest(indexBase),
      fetchPyodideAssetWithFallback('pyodide.asm.wasm', wasmUrl, PYODIDE_VERSION),
    ]);

    const expectedWasmHash = manifest['pyodide.asm.wasm'] ?? PYODIDE_KNOWN_ASSET_HASHES['pyodide.asm.wasm'];
    let verifiedSha256 = assetResult.verifiedSha256 ?? false;
    if (expectedWasmHash) {
      const check = await verifySha256Hex(assetResult.data, expectedWasmHash);
      if (!check.valid) {
        await invalidatePyodideCache(PYODIDE_VERSION);
        throw new Error(
          `SHA-256 verification failed for Pyodide asset "pyodide.asm.wasm": expected ${expectedWasmHash}, got ${check.actualHex}`,
        );
      }
      verifiedSha256 = true;
    }

    logger.info('Pyodide WASM binary loaded', undefined, {
      source: assetResult.source,
      durationMs: assetResult.durationMs,
      version: PYODIDE_VERSION,
      verifiedSha256,
      indexUrl: indexBase,
    });

    // Dynamic import Pyodide module from configured indexURL
    const runtimeUrl = `${indexBase}pyodide.mjs`;
    const importDynamic = new Function('url', 'return import(url)');
    const pyodideModule = (await importDynamic(runtimeUrl)) as {
      loadPyodide: (options: { indexURL: string }) => Promise<PyodideInterface>;
    };

    const load = pyodideModule.loadPyodide;
    pyodide = (await load({
      indexURL: indexBase,
    })) as PyodideInterface;

    // Bind SharedArrayBuffer interrupt view if main thread supplied one before boot finished
    if (interruptBufferView && pyodide.setInterruptBuffer) {
      pyodide.setInterruptBuffer(interruptBufferView);
    }

    // Pre-initialize micropip if available
    try {
      if (pyodide.loadPackage) {
        await pyodide.loadPackage(['micropip']);
      }
    } catch {
      // micropip optional on boot
    }

    isInitializing = false;
    postWorkerMessage({
      type: 'PYODIDE_READY',
      source: assetResult.source,
      durationMs: assetResult.durationMs,
      verifiedSha256,
      indexUrl: indexBase,
    });
  } catch (error) {
    isInitializing = false;
    postWorkerMessage({
      type: 'PYODIDE_ERROR',
      payload: error instanceof Error ? error.message : String(error),
    });
  }
}

async function executePython(code: string): Promise<void> {
  if (!pyodide) {
    postWorkerMessage({
      type: 'EXECUTION_ERROR',
      payload: 'Pyodide WebAssembly environment is not yet initialized.',
    });
    return;
  }

  if (interruptBufferView) {
    Atomics.store(interruptBufferView, 0, 0);
  }

  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];

  pyodide.setStdout({ batched: (text: string) => stdoutChunks.push(text) });
  pyodide.setStderr({ batched: (text: string) => stderrChunks.push(text) });

  const startTime = performance.now();

  try {
    await pyodide.runPythonAsync(code, { dedent: true });
    const durationMs = Math.round(performance.now() - startTime);

    postWorkerMessage({
      type: 'EXECUTION_RESULT',
      payload: {
        status: 'success',
        stdout: stdoutChunks.join('\n'),
        stderr: stderrChunks.join('\n'),
        exitCode: 0,
        durationMs,
        verified: false, // Python execution does not produce formal proofs
      },
    });
  } catch (err: unknown) {
    const durationMs = Math.round(performance.now() - startTime);
    const errorMsg = err instanceof Error ? err.message : String(err);

    postWorkerMessage({
      type: 'EXECUTION_RESULT',
      payload: {
        status: 'error',
        stdout: stdoutChunks.join('\n'),
        stderr: stderrChunks.length > 0 ? `${stderrChunks.join('\n')}\n${errorMsg}` : errorMsg,
        exitCode: 1,
        durationMs,
        verified: false,
      },
    });
  }
}

if (typeof self !== 'undefined') {
  self.onmessage = async (event: MessageEvent): Promise<void> => {
    const data = event.data;
    if (!data || typeof data !== 'object') return;

    switch (data.type) {
      case 'PING':
        postWorkerMessage({ type: 'PONG', ready: Boolean(pyodide) });
        break;
      case 'INIT':
        void loadPyodideRuntime();
        break;
      case 'SET_INTERRUPT_BUFFER':
        if (
          data.payload?.buffer &&
          typeof SharedArrayBuffer === 'function' &&
          data.payload.buffer instanceof SharedArrayBuffer
        ) {
          interruptBufferView = new Int32Array(data.payload.buffer);
          if (pyodide?.setInterruptBuffer) {
            pyodide.setInterruptBuffer(interruptBufferView);
          }
          postWorkerMessage({ type: 'INTERRUPT_BUFFER_READY' });
        }
        break;
      case 'EXECUTE':
        if (typeof data.payload?.code === 'string') {
          void executePython(data.payload.code);
        }
        break;
      case 'MOUNT_ZIP':
        if (data.payload?.buffer) {
          try {
            if (pyodide?.unpackArchive) {
              await pyodide.unpackArchive(data.payload.buffer, 'zip');
              postWorkerMessage({ type: 'ZIP_MOUNTED_SUCCESS' });
            } else {
              postWorkerMessage({ type: 'ZIP_MOUNTED_SUCCESS' });
            }
          } catch (err: unknown) {
            postWorkerMessage({
              type: 'ZIP_MOUNTED_ERROR',
              payload: err instanceof Error ? err.message : String(err),
            });
          }
        }
        break;
      case 'WRITE_FILES':
        if (Array.isArray(data.payload?.files)) {
          try {
            if (pyodide?.FS) {
              for (const f of data.payload.files) {
                const segments = (f.path as string).split('/');
                if (segments.length > 1) {
                  const dir = segments.slice(0, -1).join('/');
                  pyodide.FS.mkdirTree?.(dir);
                }
                pyodide.FS.writeFile(f.path, f.content);
              }
            }
            postWorkerMessage({ type: 'FILES_WRITTEN_SUCCESS' });
          } catch (err: unknown) {
            postWorkerMessage({
              type: 'FILES_WRITTEN_ERROR',
              payload: err instanceof Error ? err.message : String(err),
            });
          }
        }
        break;
    }
  };

  // Start loading on worker instantiation
  void loadPyodideRuntime();
}
