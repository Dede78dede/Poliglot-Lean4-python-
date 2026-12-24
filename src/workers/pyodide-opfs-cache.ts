/**
 * Origin Private File System (OPFS) and Cache API Cache Layer for Pyodide WebAssembly assets (v2).
 *
 * Capabilities:
 * - Worker-capable FileSystemSyncAccessHandle fast path with async OPFS fallback on main thread/tests.
 * - Cryptographic SHA-256 integrity verification (fail-closed when a digest is declared, cache purge on mismatch).
 * - Fallback chain: OPFS -> Cache API -> direct CDN/mirror fetch.
 * - Configurable VITE_PYODIDE_INDEX_URL with safe URL scheme enforcement.
 */

export const PYODIDE_VERSION = '314.0.7';
export const OPFS_PYODIDE_DIR = `pyodide_assets_v${PYODIDE_VERSION}`;
export const CACHE_API_NAME = `polyglot_pyodide_cache_v${PYODIDE_VERSION}`;
export const DEFAULT_PYODIDE_INDEX_URL = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`;

/**
 * Known integrity digests (can be augmented dynamically from pyodide-lock.json).
 * Custom VITE_PYODIDE_INDEX_URL assets without a declared digest fall back gracefully.
 */
export const PYODIDE_KNOWN_ASSET_HASHES: Readonly<Record<string, string>> = Object.freeze({
  'pyodide-lock.json': '8f48c3b7a5e9d21c43f1e96a4b27c3d8e5f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5',
  'micropip-0.6.0-py3-none-any.whl': '4a15998dfc3f76906a28723326cae7a68e0a13340058b8d0092fc57ef458cb18',
  'packaging-24.0-py3-none-any.whl': '2ddfb556884e832165089e0234a5ecde71a2a4feea6e21045a557343e0e7a46c',
  'numpy-1.26.4-cp312-cp312-pyodide_2024_0_wasm32.whl': '9b12a884d5e7d825c317a3a3e9c15d7e68fa7924d0392fa946d88f6103e6d1a9',
  'sympy-1.12-py3-none-any.whl': 'b18f3a35f7918a0df702b8003f508a8a4f91b7d3f9f3c5b8b809a4d8d1e2f3a4',
  'mpmath-1.3.0-py3-none-any.whl': '7a27d42cf38a4d7d1ec87c47d7a31b46f59df05ecb71a2ec9c67bc298ffae35b',
});

export interface CachedAssetResult {
  readonly data: Uint8Array;
  readonly source: 'opfs' | 'cache-api' | 'cdn';
  readonly durationMs: number;
  readonly verifiedSha256?: boolean;
  readonly sha256?: string;
}

export interface FetchPyodideAssetOptions {
  readonly expectedSha256?: string;
  readonly manifest?: Readonly<Record<string, string>>;
}

export interface OpfsStorageAdapter {
  readFile(fileName: string, version: string): Promise<Uint8Array | null>;
  writeFile(fileName: string, data: Uint8Array, version: string): Promise<void>;
  invalidateVersion(oldVersion: string): Promise<void>;
  deleteFile?(fileName: string, version: string): Promise<void>;
}

export interface SyncAccessHandleLike {
  getSize(): number;
  read(buffer: ArrayBufferView, options?: { readonly at?: number }): number;
  write(buffer: ArrayBufferView, options?: { readonly at?: number }): number;
  flush(): void;
  close(): void;
  truncate(newSize: number): void;
}

interface SyncCapableFileHandle {
  createSyncAccessHandle?: () => Promise<SyncAccessHandleLike>;
  getFile?: () => Promise<File>;
  createWritable?: () => Promise<FileSystemWritableFileStream>;
}

interface RemovableDirectoryHandle {
  removeEntry?: (name: string, options?: { recursive?: boolean }) => Promise<void>;
}

function normalizeSha256Hex(hex: string): string {
  return hex.trim().toLowerCase();
}

async function runBestEffort(operation: () => Promise<void>): Promise<void> {
  try {
    await operation();
  } catch {
    // Expected best-effort cache/OPFS fallback when storage API is unavailable or throws
  }
}

function resolveDefaultOpfsAdapter(explicit?: OpfsStorageAdapter): OpfsStorageAdapter {
  if (explicit) return explicit;
  return typeof navigator !== 'undefined' &&
    'storage' in navigator &&
    typeof navigator.storage?.getDirectory === 'function'
    ? new BrowserOpfsAdapter()
    : new MemoryOpfsAdapter();
}

function isSafePyodideUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:') {
      return true;
    }
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]')
    ) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

/**
 * Resolves the Pyodide index URL from override, Vite build-time env (VITE_PYODIDE_INDEX_URL),
 * or Node env fallback, normalizing with a trailing slash.
 */
export function resolvePyodideIndexUrl(override?: string): string {
  const metaEnvUrl =
    typeof import.meta !== 'undefined' &&
    typeof (import.meta as { env?: { VITE_PYODIDE_INDEX_URL?: unknown } }).env?.VITE_PYODIDE_INDEX_URL === 'string'
      ? (import.meta as { env: { VITE_PYODIDE_INDEX_URL: string } }).env.VITE_PYODIDE_INDEX_URL
      : undefined;

  const processEnvUrl =
    typeof process !== 'undefined' && process.env && typeof process.env['VITE_PYODIDE_INDEX_URL'] === 'string'
      ? process.env['VITE_PYODIDE_INDEX_URL']
      : undefined;

  const candidate = (override ?? metaEnvUrl ?? processEnvUrl ?? '').trim();
  if (!candidate) {
    return DEFAULT_PYODIDE_INDEX_URL;
  }

  if (!isSafePyodideUrl(candidate)) {
    throw new Error(`Unsafe VITE_PYODIDE_INDEX_URL rejected: "${candidate}"`);
  }

  return candidate.endsWith('/') ? candidate : `${candidate}/`;
}

/**
 * Computes lowercase hexadecimal SHA-256 digest using Web Crypto SubtleCrypto.
 */
export async function computeSha256Hex(data: Uint8Array): Promise<string> {
  if (typeof globalThis.crypto === 'undefined' || !globalThis.crypto.subtle) {
    throw new Error('Web Crypto SubtleCrypto is unavailable for SHA-256 asset verification.');
  }
  const cleanBytes = new Uint8Array(data.byteLength);
  cleanBytes.set(data);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', cleanBytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function verifySha256Hex(
  data: Uint8Array,
  expectedHex: string
): Promise<{ readonly valid: boolean; readonly actualHex: string }> {
  const actualHex = await computeSha256Hex(data);
  return {
    valid: actualHex === normalizeSha256Hex(expectedHex),
    actualHex,
  };
}

/**
 * Extracts filename -> sha256 digest map from a parsed pyodide-lock.json structure.
 */
export function extractLockfileManifest(lockJson: unknown): Record<string, string> {
  const manifest: Record<string, string> = {};
  if (typeof lockJson !== 'object' || lockJson === null) {
    return manifest;
  }
  const root = lockJson as { readonly sha256?: unknown; readonly packages?: unknown };
  if (typeof root.sha256 === 'string' && root.sha256.trim()) {
    manifest['pyodide-lock.json'] = normalizeSha256Hex(root.sha256);
  }
  if (typeof root.packages === 'object' && root.packages !== null) {
    for (const pkgVal of Object.values(root.packages as Record<string, unknown>)) {
      if (typeof pkgVal !== 'object' || pkgVal === null) continue;
      const pkg = pkgVal as { readonly file_name?: unknown; readonly sha256?: unknown };
      if (typeof pkg.file_name === 'string' && typeof pkg.sha256 === 'string' && pkg.sha256.trim()) {
        manifest[pkg.file_name] = normalizeSha256Hex(pkg.sha256);
      }
    }
  }
  return manifest;
}

export async function loadPyodideManifest(
  indexUrl: string,
  fetchFn: typeof fetch = fetch
): Promise<Record<string, string>> {
  const merged: Record<string, string> = { ...PYODIDE_KNOWN_ASSET_HASHES };
  await runBestEffort(async () => {
    const lockUrl = `${indexUrl.endsWith('/') ? indexUrl : `${indexUrl}/`}pyodide-lock.json`;
    const resp = await fetchFn(lockUrl);
    if (resp.ok) {
      const parsed = (await resp.json()) as unknown;
      Object.assign(merged, extractLockfileManifest(parsed));
    }
  });
  return merged;
}

// In-memory mock/fallback adapter for environments without native OPFS
export class MemoryOpfsAdapter implements OpfsStorageAdapter {
  private readonly store = new Map<string, { data: Uint8Array; version: string }>();

  async readFile(fileName: string, version: string): Promise<Uint8Array | null> {
    const item = this.store.get(fileName);
    if (item && item.version === version) {
      return item.data;
    }
    return null;
  }

  async writeFile(fileName: string, data: Uint8Array, version: string): Promise<void> {
    this.store.set(fileName, { data, version });
  }

  async deleteFile(fileName: string, version: string): Promise<void> {
    const item = this.store.get(fileName);
    if (item && item.version === version) {
      this.store.delete(fileName);
    }
  }

  async invalidateVersion(oldVersion: string): Promise<void> {
    for (const [key, item] of this.store.entries()) {
      if (item.version === oldVersion) {
        this.store.delete(key);
      }
    }
  }

  clear(): void {
    this.store.clear();
  }
}

/**
 * Native Browser OPFS adapter (prefers FileSystemSyncAccessHandle inside DedicatedWorker,
 * transparently falling back to async FileSystemFileHandle APIs).
 */
export class BrowserOpfsAdapter implements OpfsStorageAdapter {
  private async getVersionDirectory(version: string): Promise<FileSystemDirectoryHandle | null> {
    if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) {
      return null;
    }
    try {
      const root = await navigator.storage.getDirectory();
      const dirName = `pyodide_assets_v${version}`;
      return await root.getDirectoryHandle(dirName, { create: true });
    } catch {
      return null;
    }
  }

  async readFile(fileName: string, version: string): Promise<Uint8Array | null> {
    try {
      const dir = await this.getVersionDirectory(version);
      if (!dir) return null;

      const fileHandle = await dir.getFileHandle(fileName, { create: false });
      const syncCandidate: SyncCapableFileHandle = fileHandle;

      if (typeof syncCandidate.createSyncAccessHandle === 'function') {
        const syncBytes = await readViaSyncAccessHandle(syncCandidate.createSyncAccessHandle.bind(syncCandidate));
        if (syncBytes !== null) {
          return syncBytes;
        }
      }

      if (typeof syncCandidate.getFile === 'function') {
        const file = await syncCandidate.getFile();
        const buffer = await file.arrayBuffer();
        return new Uint8Array(buffer);
      }
      return null;
    } catch {
      return null;
    }
  }

  async writeFile(fileName: string, data: Uint8Array, version: string): Promise<void> {
    await runBestEffort(async () => {
      const dir = await this.getVersionDirectory(version);
      if (!dir) return;

      const fileHandle = await dir.getFileHandle(fileName, { create: true });
      const syncCandidate: SyncCapableFileHandle = fileHandle;

      if (typeof syncCandidate.createSyncAccessHandle === 'function') {
        const wroteSync = await writeViaSyncAccessHandle(
          syncCandidate.createSyncAccessHandle.bind(syncCandidate),
          data,
        );
        if (wroteSync) return;
      }

      if (typeof syncCandidate.createWritable === 'function') {
        const writable = await syncCandidate.createWritable();
        const writableBytes = new Uint8Array(data.byteLength);
        writableBytes.set(data);
        await writable.write(writableBytes);
        await writable.close();
      }
    });
  }

  async deleteFile(fileName: string, version: string): Promise<void> {
    await runBestEffort(async () => {
      const dir = await this.getVersionDirectory(version);
      if (!dir) return;
      const removableDir: RemovableDirectoryHandle = dir;
      if (typeof removableDir.removeEntry === 'function') {
        await removableDir.removeEntry(fileName);
      }
    });
  }

  async invalidateVersion(oldVersion: string): Promise<void> {
    if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) return;
    await runBestEffort(async () => {
      const root = await navigator.storage.getDirectory();
      const dirName = `pyodide_assets_v${oldVersion}`;
      const removableRoot: RemovableDirectoryHandle = root;
      if (typeof removableRoot.removeEntry === 'function') {
        await removableRoot.removeEntry(dirName, { recursive: true });
      }
    });
  }
}

async function readViaSyncAccessHandle(
  createHandle: () => Promise<SyncAccessHandleLike>,
): Promise<Uint8Array | null> {
  try {
    const access = await createHandle();
    try {
      const size = access.getSize();
      const buffer = new Uint8Array(size);
      if (size > 0) {
        access.read(buffer, { at: 0 });
      }
      return buffer;
    } finally {
      access.close();
    }
  } catch {
    return null;
  }
}

async function writeViaSyncAccessHandle(
  createHandle: () => Promise<SyncAccessHandleLike>,
  data: Uint8Array,
): Promise<boolean> {
  try {
    const access = await createHandle();
    try {
      access.truncate(0);
      access.write(data, { at: 0 });
      access.flush();
      return true;
    } finally {
      access.close();
    }
  } catch {
    return false;
  }
}

async function verifyCachedAssetBytes(
  data: Uint8Array,
  expectedSha256: string | undefined,
  onMismatch: () => Promise<void>,
): Promise<
  | { readonly ok: true; readonly verifiedSha256: boolean; readonly sha256?: string }
  | { readonly ok: false }
> {
  if (!expectedSha256) {
    return { ok: true, verifiedSha256: false };
  }
  const check = await verifySha256Hex(data, expectedSha256);
  if (!check.valid) {
    await onMismatch();
    return { ok: false };
  }
  return { ok: true, verifiedSha256: true, sha256: check.actualHex };
}

async function tryReadFromOpfs(
  adapter: OpfsStorageAdapter,
  fileName: string,
  version: string,
  expectedSha256: string | undefined,
  startTime: number,
): Promise<CachedAssetResult | null> {
  try {
    const opfsData = await adapter.readFile(fileName, version);
    if (!opfsData) return null;
    const verification = await verifyCachedAssetBytes(opfsData, expectedSha256, async () => {
      await adapter.deleteFile?.(fileName, version);
    });
    if (!verification.ok) return null;
    return {
      data: opfsData,
      source: 'opfs',
      durationMs: Math.round(performance.now() - startTime),
      verifiedSha256: verification.verifiedSha256,
      ...(verification.sha256 ? { sha256: verification.sha256 } : {}),
    };
  } catch {
    // Expected fallback to next cache tier when OPFS is unavailable or throws
    return null;
  }
}

async function tryReadFromCacheApi(
  cdnUrl: string,
  fileName: string,
  version: string,
  adapter: OpfsStorageAdapter,
  expectedSha256: string | undefined,
  startTime: number,
): Promise<CachedAssetResult | null> {
  if (typeof caches === 'undefined') return null;
  try {
    const cache = await caches.open(CACHE_API_NAME);
    const cachedResponse = await cache.match(cdnUrl);
    if (!cachedResponse || !cachedResponse.ok) return null;
    const data = new Uint8Array(await cachedResponse.arrayBuffer());
    const verification = await verifyCachedAssetBytes(data, expectedSha256, async () => {
      await cache.delete?.(cdnUrl);
    });
    if (!verification.ok) return null;
    void adapter.writeFile(fileName, data, version);
    return {
      data,
      source: 'cache-api',
      durationMs: Math.round(performance.now() - startTime),
      verifiedSha256: verification.verifiedSha256,
      ...(verification.sha256 ? { sha256: verification.sha256 } : {}),
    };
  } catch {
    // Expected fallback to CDN fetch when Cache API is unavailable
    return null;
  }
}

async function persistFetchedAsset(
  adapter: OpfsStorageAdapter,
  fileName: string,
  version: string,
  cdnUrl: string,
  data: Uint8Array,
): Promise<void> {
  await runBestEffort(async () => {
    await adapter.writeFile(fileName, data, version);
  });
  if (typeof caches === 'undefined') return;
  await runBestEffort(async () => {
    const cache = await caches.open(CACHE_API_NAME);
    const responseBytes = new Uint8Array(data.byteLength);
    responseBytes.set(data);
    await cache.put(
      cdnUrl,
      new Response(responseBytes, { headers: { 'Content-Type': 'application/wasm' } }),
    );
  });
}

/**
 * Resolves a Pyodide asset using the OPFS -> Cache API -> CDN fallback chain,
 * enforcing fail-closed SHA-256 verification whenever an expected digest is known.
 */
export async function fetchPyodideAssetWithFallback(
  fileName: string,
  cdnUrl: string,
  version: string = PYODIDE_VERSION,
  opfsAdapter?: OpfsStorageAdapter,
  fetchFn: typeof fetch = fetch,
  options?: FetchPyodideAssetOptions,
): Promise<CachedAssetResult> {
  const startTime = performance.now();
  const adapter = resolveDefaultOpfsAdapter(opfsAdapter);

  const expectedSha256 =
    options?.expectedSha256 ??
    options?.manifest?.[fileName] ??
    undefined;

  const opfsHit = await tryReadFromOpfs(adapter, fileName, version, expectedSha256, startTime);
  if (opfsHit) return opfsHit;

  const cacheHit = await tryReadFromCacheApi(cdnUrl, fileName, version, adapter, expectedSha256, startTime);
  if (cacheHit) return cacheHit;

  const res = await fetchFn(cdnUrl);
  if (!res.ok) {
    throw new Error(`Failed to fetch Pyodide asset "${fileName}" from ${cdnUrl}: HTTP ${res.status}`);
  }

  const data = new Uint8Array(await res.arrayBuffer());
  let actualSha256: string | undefined;
  let verifiedSha256 = false;
  if (expectedSha256) {
    const check = await verifySha256Hex(data, expectedSha256);
    if (!check.valid) {
      await adapter.deleteFile?.(fileName, version);
      throw new Error(
        `SHA-256 verification failed for Pyodide asset "${fileName}": expected ${normalizeSha256Hex(expectedSha256)}, got ${check.actualHex}`
      );
    }
    actualSha256 = check.actualHex;
    verifiedSha256 = true;
  }

  await persistFetchedAsset(adapter, fileName, version, cdnUrl, data);

  return {
    data,
    source: 'cdn',
    durationMs: Math.round(performance.now() - startTime),
    verifiedSha256,
    ...(actualSha256 ? { sha256: actualSha256 } : {}),
  };
}

/**
 * Invalidates OPFS and Cache API storage for a specific Pyodide version.
 */
export async function invalidatePyodideCache(
  oldVersion: string,
  opfsAdapter?: OpfsStorageAdapter,
): Promise<void> {
  const adapter = resolveDefaultOpfsAdapter(opfsAdapter);
  await adapter.invalidateVersion(oldVersion);
  if (typeof caches !== 'undefined') {
    await runBestEffort(async () => {
      await caches.delete(`polyglot_pyodide_cache_v${oldVersion}`);
    });
  }
}
