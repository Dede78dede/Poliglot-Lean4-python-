/**
 * Isomorphic Synchronous FIPS 180-4 SHA-256 & Canonicalization v2 (`shared/crypto/sha256.ts`)
 *
 * Pure TypeScript implementation usable synchronously in both Browser (React/Vite)
 * and Node.js runtimes without relying on async `crypto.subtle` or Node-only imports.
 */

export type Sha256Digest = `sha256-${string}`;

export const CANONICALIZATION_VERSION = 'v2' as const;
export type CanonicalizationVersion = typeof CANONICALIZATION_VERSION;

export interface ContentHashProvider {
  readonly algorithm: 'sha256';
  computeContentHash(text: string): Sha256Digest;
  hashBytes(bytes: Uint8Array): string;
}

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const H0 = 0x6a09e667;
const H1 = 0xbb67ae85;
const H2 = 0x3c6ef372;
const H3 = 0xa54ff53a;
const H4 = 0x510e527f;
const H5 = 0x9b05688c;
const H6 = 0x1f83d9ab;
const H7 = 0x5be0cd19;

const K_VIEW = new DataView(K.buffer, K.byteOffset, K.byteLength);
const HOST_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

const textEncoder = new TextEncoder();

function encodeUtf8(input: string | Uint8Array): Uint8Array {
  return typeof input === 'string' ? textEncoder.encode(input) : input;
}

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

/**
 * Synchronous FIPS 180-4 SHA-256 returning 64 lowercase hex characters.
 */
export function sha256HexSync(input: string | Uint8Array): string {
  const bytes = encodeUtf8(input);
  const byteLen = bytes.length;

  // Pad to multiple of 64 bytes (512 bits):
  // message + 0x80 + k zero bytes + 8-byte big-endian bit length
  const totalLen = ((byteLen + 9 + 63) >> 6) << 6;
  const padded = new Uint8Array(totalLen);
  padded.set(bytes, 0);
  padded[byteLen] = 0x80;

  const bitLen = byteLen * 8;
  const hi = Math.floor(bitLen / 0x100000000);
  const lo = bitLen >>> 0;
  const view = new DataView(padded.buffer);
  view.setUint32(totalLen - 8, hi, false);
  view.setUint32(totalLen - 4, lo, false);

  let h0 = H0;
  let h1 = H1;
  let h2 = H2;
  let h3 = H3;
  let h4 = H4;
  let h5 = H5;
  let h6 = H6;
  let h7 = H7;

  const w = new Uint32Array(64);
  const wView = new DataView(w.buffer);

  for (let offset = 0; offset < totalLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const w15 = wView.getUint32((i - 15) * 4, HOST_LITTLE_ENDIAN);
      const w2 = wView.getUint32((i - 2) * 4, HOST_LITTLE_ENDIAN);
      const w16 = wView.getUint32((i - 16) * 4, HOST_LITTLE_ENDIAN);
      const w7 = wView.getUint32((i - 7) * 4, HOST_LITTLE_ENDIAN);
      const s0 = rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3);
      const s1 = rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10);
      w[i] = (w16 + s0 + w7 + s1) | 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const kWord = K_VIEW.getUint32(i * 4, HOST_LITTLE_ENDIAN);
      const wWord = wView.getUint32(i * 4, HOST_LITTLE_ENDIAN);
      const temp1 = (h + S1 + ch + kWord + wWord) | 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) | 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) | 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) | 0;
    }

    h0 = (h0 + a) | 0;
    h1 = (h1 + b) | 0;
    h2 = (h2 + c) | 0;
    h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0;
    h5 = (h5 + f) | 0;
    h6 = (h6 + g) | 0;
    h7 = (h7 + h) | 0;
  }

  return (
    (h0 >>> 0).toString(16).padStart(8, '0') +
    (h1 >>> 0).toString(16).padStart(8, '0') +
    (h2 >>> 0).toString(16).padStart(8, '0') +
    (h3 >>> 0).toString(16).padStart(8, '0') +
    (h4 >>> 0).toString(16).padStart(8, '0') +
    (h5 >>> 0).toString(16).padStart(8, '0') +
    (h6 >>> 0).toString(16).padStart(8, '0') +
    (h7 >>> 0).toString(16).padStart(8, '0')
  );
}

export function computeContentHash(text: string): Sha256Digest {
  return `sha256-${sha256HexSync(text)}`;
}

export const defaultSha256Provider: ContentHashProvider = {
  algorithm: 'sha256',
  computeContentHash,
  hashBytes: sha256HexSync,
};

const REPEATED_8_HEX_RE = /^(?:sha256[-:])?([0-9a-f]{8})\1{7}$/i;
const CANONICAL_SHA256_RE = /^sha256-[0-9a-f]{64}$/;

/**
 * Detects legacy FNV pseudo-SHA digests where 8 hex characters are repeated 8 times.
 */
export function isRepeated8HexPseudoSha256(digest: string): boolean {
  if (typeof digest !== 'string') return false;
  return REPEATED_8_HEX_RE.test(digest.trim());
}

/**
 * Validates that a digest has canonical `sha256-<64 lowercase hex>` shape
 * and is NOT a legacy FNV 8-hex repeated pattern.
 */
export function isValidCanonicalSha256Digest(digest: string | undefined): digest is Sha256Digest {
  if (typeof digest !== 'string') return false;
  return CANONICAL_SHA256_RE.test(digest) && !isRepeated8HexPseudoSha256(digest);
}

/**
 * Locale-independent code-unit comparison (deterministic across OS/locales).
 */
export function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Validates and canonicalizes a relative POSIX project file path.
 * Rejects empty paths, null bytes, absolute paths, Windows drive letters,
 * backslashes/traversal (`..`), dot segments (`.`), and double slashes.
 */
export function canonicalizePosixPath(rawPath: string): string {
  if (typeof rawPath !== 'string' || rawPath.length === 0) {
    throw new Error('CANONICAL_PATH_ERROR: Empty file path is prohibited.');
  }
  if (rawPath.includes('\0')) {
    throw new Error('CANONICAL_PATH_ERROR: Null byte detected in file path.');
  }
  const normalizedSlashes = rawPath.replace(/\\/g, '/');
  if (normalizedSlashes.startsWith('/') || /^[a-zA-Z]:/.test(normalizedSlashes)) {
    throw new Error(`CANONICAL_PATH_ERROR: Absolute path prohibited ("${rawPath}").`);
  }

  const segments = normalizedSlashes.split('/');
  for (const seg of segments) {
    if (seg === '' || seg === '.' || seg === '..') {
      throw new Error(`CANONICAL_PATH_ERROR: Invalid or traversal segment in path ("${rawPath}").`);
    }
  }

  return segments.join('/');
}

export interface CanonicalProjectFileInput {
  readonly path: string;
  readonly content: string;
}

/**
 * Produces canonical v2 project payload:
 * - Validates and normalizes all paths as strict relative POSIX paths
 * - Rejects duplicate canonical paths
 * - Sorts deterministically using locale-independent code-unit comparison
 * - Embeds explicit `canonicalizationVersion: 'v2'`
 */
export function canonicalizeProjectPayload(files: readonly CanonicalProjectFileInput[]): string {
  const seenPaths = new Set<string>();
  const normalized: Array<{ path: string; content: string }> = [];

  for (const file of files) {
    const canonicalPath = canonicalizePosixPath(file.path);
    if (seenPaths.has(canonicalPath)) {
      throw new Error(`CANONICAL_PATH_ERROR: Duplicate file path detected ("${canonicalPath}").`);
    }
    seenPaths.add(canonicalPath);
    normalized.push({ path: canonicalPath, content: file.content });
  }

  normalized.sort((a, b) => compareCodeUnits(a.path, b.path));

  return JSON.stringify({
    canonicalizationVersion: CANONICALIZATION_VERSION,
    files: normalized,
  });
}

/**
 * Deterministic JSON value canonicalization (key-sorted by UTF-16 code units).
 */
export function canonicalizeJsonStable(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return 'null';
    return Object.is(value, -0) ? '0' : JSON.stringify(value);
  }
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : canonicalizeJsonStable(item))).join(',')}]`;
  }
  if (typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    const keys = Object.keys(rec).sort(compareCodeUnits);
    const pairs: string[] = [];
    for (const k of keys) {
      const v = rec[k];
      if (v === undefined || typeof v === 'function' || typeof v === 'symbol') continue;
      pairs.push(`${JSON.stringify(k)}:${canonicalizeJsonStable(v)}`);
    }
    return `{${pairs.join(',')}}`;
  }
  return 'null';
}

/**
 * Domain-separated canonical ledger v2 serialization for SHA-256 hash chaining.
 */
export function canonicalizeLedgerPayloadV2(params: {
  readonly seq: number;
  readonly prevHash: string;
  readonly timestamp: number;
  readonly authorId: string;
  readonly type: string;
  readonly nodeId?: string;
  readonly payload: Record<string, unknown>;
}): string {
  return canonicalizeJsonStable({
    domain: 'polyglot.ledger.v2',
    seq: params.seq,
    prevHash: params.prevHash,
    timestamp: params.timestamp,
    authorId: params.authorId,
    type: params.type,
    nodeId: params.nodeId ?? null,
    payload: params.payload,
  });
}

export function computeLedgerHashV2(params: {
  readonly seq: number;
  readonly prevHash: string;
  readonly timestamp: number;
  readonly authorId: string;
  readonly type: string;
  readonly nodeId?: string;
  readonly payload: Record<string, unknown>;
}): Sha256Digest {
  return computeContentHash(canonicalizeLedgerPayloadV2(params));
}
