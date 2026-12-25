import crypto from 'node:crypto';
import {
  IMMUTABLE_IMAGE_DIGEST_REGEX,
  MIN_PRODUCTION_SECRET_CHARS,
  PROVENANCE_ISSUER,
  PROVENANCE_MAX_AGE_MS,
  PROVENANCE_MAX_CLOCK_SKEW_MS,
  PROVENANCE_SCHEMA_VERSION,
  SHA256_DIGEST_REGEX,
  assertPathContained,
  buildCanonicalProvenancePayload,
  canonicalizeJsonJcs,
  isImmutableImageDigest,
  isValidSha256Digest,
  normalizeSha256,
  sha256Hex,
  type AtomicReplayStore,
  type ProvenanceAxiomAuditRecord,
  type ProvenanceClaimMeta,
  type ProvenanceDiagnosticRecord,
  type ProvenanceKey,
  type ProvenanceKeyRing,
  type ProvenanceSubject,
  type ServerExecutionProvenance,
  type VerifyProvenanceOptions,
} from './provenance-canonical';

export {
  PROVENANCE_SCHEMA_VERSION,
  PROVENANCE_ISSUER,
  PROVENANCE_MAX_AGE_MS,
  PROVENANCE_MAX_CLOCK_SKEW_MS,
  MIN_PRODUCTION_SECRET_CHARS,
  SHA256_DIGEST_REGEX,
  IMMUTABLE_IMAGE_DIGEST_REGEX,
  isImmutableImageDigest,
  canonicalizeJsonJcs,
  normalizeSha256,
  isValidSha256Digest,
  sha256Hex,
  buildCanonicalProvenancePayload,
  assertPathContained,
  type AtomicReplayStore,
  type ProvenanceDiagnosticRecord,
  type ProvenanceAxiomAuditRecord,
  type ServerExecutionProvenance,
  type ProvenanceSubject,
  type ProvenanceKey,
  type ProvenanceKeyRing,
  type ProvenanceClaimMeta,
  type VerifyProvenanceOptions,
};

let connectedSharedReplayStore: AtomicReplayStore | null = null;

export function registerSharedAtomicReplayStore(store: AtomicReplayStore): void {
  connectedSharedReplayStore = store;
}

export function clearSharedAtomicReplayStore(): void {
  connectedSharedReplayStore = null;
}

export function hasConnectedSharedAtomicReplayStore(): boolean {
  return connectedSharedReplayStore !== null;
}

const EPHEMERAL_DEV_SECRET = crypto.randomBytes(32).toString('hex');

/**
 * Resolves the HMAC provenance keyring from environment variables.
 * Enforces fail-closed checks in production.
 */
export function resolveServerProvenanceKeyRing(
  env: Record<string, string | undefined> = process.env
): ProvenanceKeyRing {
  const isProduction = env['NODE_ENV'] === 'production';
  const configuredSecret = env['POLYGLOT_PROVENANCE_SECRET']?.trim();
  const activeKeyId = env['POLYGLOT_PROVENANCE_KEY_ID']?.trim() || 'primary-v1';

  if (isProduction) {
    assertProductionProvenanceEnv(env, configuredSecret);
  }

  const activeSecret =
    configuredSecret && configuredSecret.length > 0
      ? configuredSecret
      : `dev-ephemeral:${EPHEMERAL_DEV_SECRET}`;

  const active: ProvenanceKey = {
    keyId: configuredSecret ? activeKeyId : 'dev-ephemeral-v1',
    secret: activeSecret,
  };

  const prevSecret = env['POLYGLOT_PROVENANCE_PREVIOUS_SECRET']?.trim();
  const prevKeyId = env['POLYGLOT_PROVENANCE_PREVIOUS_KEY_ID']?.trim();

  if (prevSecret) {
    if (isProduction && prevSecret.length < MIN_PRODUCTION_SECRET_CHARS) {
      throw new Error(
        `CRITICAL SECURITY VIOLATION: POLYGLOT_PROVENANCE_PREVIOUS_SECRET must be at least ${MIN_PRODUCTION_SECRET_CHARS} characters when configured.`
      );
    }
    return {
      active,
      previous: {
        keyId: prevKeyId || 'previous-v1',
        secret: prevSecret,
      },
    };
  }

  return { active };
}

function assertProductionProvenanceEnv(
  env: Record<string, string | undefined>,
  configuredSecret: string | undefined
): void {
  if (!configuredSecret || configuredSecret.length < MIN_PRODUCTION_SECRET_CHARS) {
    throw new Error(
      `CRITICAL SECURITY VIOLATION: POLYGLOT_PROVENANCE_SECRET must be set to at least ${MIN_PRODUCTION_SECRET_CHARS} characters in production.`
    );
  }
  if (env['POLYGLOT_MULTI_INSTANCE'] !== 'true') {
    return;
  }
  if (!env['POLYGLOT_ATOMIC_NONCE_STORE_URL']?.trim()) {
    throw new Error(
      'CRITICAL DEPLOYMENT VIOLATION: POLYGLOT_MULTI_INSTANCE=true requires POLYGLOT_ATOMIC_NONCE_STORE_URL for atomic cross-instance anti-replay. Deploy as single instance or configure shared atomic nonce store.'
    );
  }
  if (!hasConnectedSharedAtomicReplayStore()) {
    throw new Error(
      'CRITICAL DEPLOYMENT VIOLATION: POLYGLOT_MULTI_INSTANCE=true requires a live connected shared AtomicReplayStore adapter (setting POLYGLOT_ATOMIC_NONCE_STORE_URL alone is insufficient). Deploy as single instance or wire an atomic replay store.'
    );
  }
}

function selectVerificationKey(keyId: string, keyRing: ProvenanceKeyRing): ProvenanceKey | null {
  if (keyRing.active.keyId === keyId) return keyRing.active;
  if (keyRing.previous && keyRing.previous.keyId === keyId) return keyRing.previous;
  return null;
}

function validateProvenanceEnvelope(
  subject: ProvenanceSubject,
  provenance: ServerExecutionProvenance | undefined
): string | null {
  if (!provenance) return 'Missing server execution provenance.';
  if (provenance.schemaVersion !== PROVENANCE_SCHEMA_VERSION) {
    return `Unsupported provenance schemaVersion: ${String(provenance.schemaVersion)}.`;
  }
  if (provenance.issuer !== PROVENANCE_ISSUER) return 'Invalid provenance issuer.';
  if (subject.engine !== 'kimina' && subject.engine !== 'lake') {
    return `Non-kernel engine "${subject.engine}" cannot hold server provenance.`;
  }
  if (provenance.engine !== subject.engine) {
    return `Provenance engine mismatch: expected ${subject.engine}, got ${provenance.engine}.`;
  }
  if (!provenance.provenanceId || !provenance.nonce || provenance.nonce.length < 16) {
    return 'Invalid or insufficient provenanceId/nonce.';
  }
  return null;
}

function validateProvenanceTimestamps(
  provenance: ServerExecutionProvenance,
  nowMs: number
): string | null {
  const issuedMs = Date.parse(provenance.issuedAt);
  const expiresMs = Date.parse(provenance.expiresAt);
  if (Number.isNaN(issuedMs) || Number.isNaN(expiresMs)) {
    return 'Invalid provenance issuedAt/expiresAt timestamp.';
  }
  if (expiresMs <= issuedMs || expiresMs - issuedMs > PROVENANCE_MAX_AGE_MS + 1000) {
    return 'Invalid provenance validity window.';
  }
  if (nowMs > expiresMs || nowMs - issuedMs > PROVENANCE_MAX_AGE_MS) {
    return 'Stale server execution provenance (replay window exceeded).';
  }
  if (issuedMs - nowMs > PROVENANCE_MAX_CLOCK_SKEW_MS) {
    return 'Future-dated server execution provenance rejected.';
  }
  return null;
}

function verifyProvenanceHmac(
  subject: ProvenanceSubject,
  provenance: ServerExecutionProvenance,
  verificationKey: ProvenanceKey
): string | null {
  const canonicalPayload = buildCanonicalProvenancePayload(
    {
      ...subject,
      imageDigest: subject.imageDigest ?? provenance.imageDigest,
      manifestDigest: subject.manifestDigest ?? provenance.manifestDigest,
    },
    {
      schemaVersion: provenance.schemaVersion,
      provenanceId: provenance.provenanceId,
      keyId: provenance.keyId,
      issuer: provenance.issuer,
      issuedAt: provenance.issuedAt,
      expiresAt: provenance.expiresAt,
      nonce: provenance.nonce,
    }
  );

  const expectedSig = crypto
    .createHmac('sha256', verificationKey.secret)
    .update(canonicalPayload)
    .digest('hex');

  if (!/^[a-f0-9]+$/i.test(provenance.signature) || provenance.signature.length !== expectedSig.length) {
    return 'Provenance signature format or length mismatch.';
  }

  const sigMatch = crypto.timingSafeEqual(
    Buffer.from(provenance.signature.toLowerCase(), 'utf8'),
    Buffer.from(expectedSig.toLowerCase(), 'utf8')
  );
  return sigMatch ? null : 'Invalid server execution provenance HMAC signature.';
}

export function verifyServerExecutionProvenance(
  subject: ProvenanceSubject,
  provenance: ServerExecutionProvenance | undefined,
  options?: VerifyProvenanceOptions | number
): { valid: boolean; reason?: string } {
  const isProduction = process.env['NODE_ENV'] === 'production';
  const normalizedOpts: VerifyProvenanceOptions =
    typeof options === 'number' ? { nowMs: options } : (options ?? {});
  const nowMs = isProduction ? Date.now() : (normalizedOpts.nowMs ?? Date.now());

  let keyRing: ProvenanceKeyRing;
  try {
    keyRing = isProduction
      ? resolveServerProvenanceKeyRing(process.env)
      : (normalizedOpts.keyRing ?? resolveServerProvenanceKeyRing(process.env));
  } catch (err: unknown) {
    return { valid: false, reason: err instanceof Error ? err.message : 'Provenance key configuration invalid.' };
  }

  const envelopeError = validateProvenanceEnvelope(subject, provenance);
  if (envelopeError || !provenance) {
    return { valid: false, reason: envelopeError ?? 'Missing server execution provenance.' };
  }

  const timestampError = validateProvenanceTimestamps(provenance, nowMs);
  if (timestampError) return { valid: false, reason: timestampError };

  const verificationKey = selectVerificationKey(provenance.keyId, keyRing);
  if (!verificationKey) {
    return { valid: false, reason: `Unknown or retired provenance keyId "${provenance.keyId}".` };
  }

  const hmacError = verifyProvenanceHmac(subject, provenance, verificationKey);
  if (hmacError) return { valid: false, reason: hmacError };

  return { valid: true };
}

/**
 * Bounded single-instance anti-replay store tracking both provenanceId and (engine, nonce) pairs
 * with deterministic TTL pruning.
 */
export class SingleInstanceAtomicReplayStore {
  private readonly consumedIds = new Map<string, number>();
  private readonly consumedNonces = new Map<string, number>();
  private readonly maxEntries: number;

  constructor(maxEntries = 10_000) {
    this.maxEntries = maxEntries;
  }

  private pruneExpired(nowMs: number): void {
    for (const [id, exp] of this.consumedIds.entries()) {
      if (exp <= nowMs) this.consumedIds.delete(id);
    }
    for (const [nonceKey, exp] of this.consumedNonces.entries()) {
      if (exp <= nowMs) this.consumedNonces.delete(nonceKey);
    }
    while (this.consumedIds.size > this.maxEntries) {
      const oldestKey = this.consumedIds.keys().next().value;
      if (oldestKey === undefined) break;
      this.consumedIds.delete(oldestKey);
    }
    while (this.consumedNonces.size > this.maxEntries) {
      const oldestNonce = this.consumedNonces.keys().next().value;
      if (oldestNonce === undefined) break;
      this.consumedNonces.delete(oldestNonce);
    }
  }

  tryConsumePair(
    kiminaProv: ServerExecutionProvenance,
    lakeProv: ServerExecutionProvenance,
    nowMs = Date.now()
  ): { ok: true } | { ok: false; reason: string } {
    this.pruneExpired(nowMs);
    if (kiminaProv.provenanceId === lakeProv.provenanceId) {
      return { ok: false, reason: 'Provenance ID collision between Kimina and Lake.' };
    }
    const kNonceKey = `${kiminaProv.engine}:${kiminaProv.nonce}`;
    const lNonceKey = `${lakeProv.engine}:${lakeProv.nonce}`;
    if (kNonceKey === lNonceKey) return { ok: false, reason: 'Provenance nonce collision.' };

    if (
      this.consumedIds.has(kiminaProv.provenanceId) ||
      this.consumedIds.has(lakeProv.provenanceId) ||
      this.consumedNonces.has(kNonceKey) ||
      this.consumedNonces.has(lNonceKey)
    ) {
      return { ok: false, reason: 'Provenance replay detected.' };
    }

    const kExp = Math.max(Date.parse(kiminaProv.expiresAt) || 0, nowMs + PROVENANCE_MAX_AGE_MS);
    const lExp = Math.max(Date.parse(lakeProv.expiresAt) || 0, nowMs + PROVENANCE_MAX_AGE_MS);
    this.consumedIds.set(kiminaProv.provenanceId, kExp);
    this.consumedIds.set(lakeProv.provenanceId, lExp);
    this.consumedNonces.set(kNonceKey, kExp);
    this.consumedNonces.set(lNonceKey, lExp);
    return { ok: true };
  }
}

const defaultSingleInstanceReplayStore = new SingleInstanceAtomicReplayStore();

/**
 * Active anti-replay store used by HybridAdjudicator.
 */
export const serverReplayStore: AtomicReplayStore = {
  tryConsumePair(
    kiminaProv: ServerExecutionProvenance,
    lakeProv: ServerExecutionProvenance,
    nowMs = Date.now()
  ): { ok: true } | { ok: false; reason: string } {
    if (connectedSharedReplayStore) {
      return connectedSharedReplayStore.tryConsumePair(kiminaProv, lakeProv, nowMs);
    }
    return defaultSingleInstanceReplayStore.tryConsumePair(kiminaProv, lakeProv, nowMs);
  },
};
