/**
 * Isomorphic Cryptographically Strong Random Utilities (CSPRNG)
 *
 * Uses WebCrypto `crypto.getRandomValues` / `crypto.randomUUID` everywhere
 * available (modern browsers, Web Workers, Node.js 22+) and eliminates
 * `Math.random()` usage for identifiers, trace IDs, nonces, and keys.
 */

function fillRandomBytes(byteLength: number): Uint8Array {
  const safeLength = Math.max(1, Math.floor(byteLength));
  const bytes = new Uint8Array(safeLength);
  if (
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.getRandomValues === 'function'
  ) {
    globalThis.crypto.getRandomValues(bytes);
    return bytes;
  }
  throw new Error('CSPRNG_UNAVAILABLE: globalThis.crypto.getRandomValues is required.');
}

/**
 * Generates a lowercase hex string of `byteLength` cryptographically random bytes.
 */
export function randomHex(byteLength = 16): string {
  const bytes = fillRandomBytes(byteLength);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Generates a compact URL-safe random token string of `byteLength` random bytes.
 */
export function randomTokenSegment(byteLength = 8): string {
  return randomHex(byteLength);
}

/**
 * Generates a prefixed timestamped unique identifier backed by CSPRNG entropy.
 */
export function randomId(prefix: string, byteLength = 6): string {
  const cleanPrefix = prefix.trim() || 'id';
  return `${cleanPrefix}-${Date.now().toString(36)}-${randomHex(byteLength)}`;
}

/**
 * Generates a uniform random integer in `[0, maxExclusive)` using CSPRNG bytes.
 */
export function randomInt(maxExclusive: number): number {
  const limit = Math.max(1, Math.floor(maxExclusive));
  if (limit === 1) return 0;
  const maxUint32 = 0x100000000;
  const threshold = maxUint32 - (maxUint32 % limit);
  const buf = new Uint32Array(1);
  while (true) {
    globalThis.crypto.getRandomValues(buf);
    const val = buf[0] ?? 0;
    if (val < threshold) {
      return val % limit;
    }
  }
}

/**
 * Selects a random element from a non-empty array using CSPRNG entropy.
 */
export function randomPick<T>(items: readonly T[]): T | undefined {
  if (items.length === 0) return undefined;
  return items[randomInt(items.length)];
}
