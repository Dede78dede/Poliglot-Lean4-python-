/**
 * Computes a cryptographic hex-encoded SHA-256 hash using Web Crypto API or node:crypto.
 * Fail-closed: never falls back to non-cryptographic pseudo-hashing.
 */
interface SubtleDigestLike {
  digest(algorithm: string, data: Uint8Array): Promise<ArrayBuffer>;
}

interface NodeCryptoModule {
  createHash(algorithm: string): {
    update(data: Uint8Array): { digest(encoding: 'hex'): string };
  };
}

export async function computeSha256(content: string | Uint8Array): Promise<string> {
  const data = typeof content === 'string' ? new TextEncoder().encode(content) : content;

  const cryptoObj = (globalThis as { crypto?: { subtle?: SubtleDigestLike } }).crypto;
  const subtle = cryptoObj?.subtle;

  if (subtle) {
    const hashBuffer = await subtle.digest('SHA-256', data);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  const getBuiltinModule = (
    globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }
  ).process?.getBuiltinModule;
  const nodeCrypto = getBuiltinModule?.('node:crypto') as NodeCryptoModule | undefined;
  if (nodeCrypto) {
    return nodeCrypto.createHash('sha256').update(data).digest('hex');
  }

  throw new Error('CRYPTO_UNAVAILABLE: Cryptographic SHA-256 digest unavailable in current runtime.');
}
