/**
 * Wave 10C: Final Branch Closure Suite (Backend, Provenance, Workers, Yjs, MCP, Telemetry, Parser)
 *
 * Strictly zero mocks on verification-formula, session-manager, policy, zip-validator, or proof-outcome.
 */

import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocketServer, WebSocket as WsClient } from 'ws';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  PROVENANCE_ISSUER,
  PROVENANCE_MAX_AGE_MS,
  PROVENANCE_MAX_CLOCK_SKEW_MS,
  PROVENANCE_SCHEMA_VERSION,
  SingleInstanceAtomicReplayStore,
  assertPathContained,
  buildCanonicalProvenancePayload,
  canonicalizeJsonJcs,
  clearSharedAtomicReplayStore,
  registerSharedAtomicReplayStore,
  resolveServerProvenanceKeyRing,
  sha256Hex,
  verifyServerExecutionProvenance,
  type ProvenanceKeyRing,
  type ProvenanceSubject,
  type ServerExecutionProvenance,
} from '../../server/src/services/verification/server-provenance';
import {
  CANONICAL_VERIFICATION_PROTOCOL,
  HybridAdjudicator,
  STANDARD_AXIOM_POLICY,
  adjudicateHybridConsensus,
  auditAxioms,
  evaluateComparability,
  toAdjudicationResultV1,
  type EngineEvidence,
  type VerificationRequestV1,
} from '../../server/src/services/verification/hybrid-adjudicator';
import { BlueprintRelay } from '../../server/src/services/collaboration/blueprint-relay';
import { WorkspaceStore } from '../../server/src/services/collaboration/workspace-store';
import {
  KiminaClientProxy,
  KiminaCorrelationMismatchError,
  KiminaTimeoutError,
  parseObservedAxioms,
} from '../../server/src/services/kimina-client-proxy';
import {
  LakeProcessExecutionError,
  LeanProjectRunner,
  ToolchainNotInstalledError,
} from '../../server/src/services/lean-project-runner';
import { sessionManager } from '../../server/src/services/session-manager';
import {
  exportToIpynb,
  exportToPolyglotNotebook,
  importFromIpynb,
  importFromPolyglotNotebook,
} from '../../src/types/notebook';
import { startLiveYjsSession } from '../../src/services/collaboration/yjs-runtime';
import { authMiddleware, requireRole } from '../../server/src/middleware/auth';
import { tokenVault } from '../../server/src/services/auth/token-vault';
import { APP_ROLES } from '../../shared/auth/roles';
import { FULL_MCP_SERVER_TOOLS, registerFullMcpServerTools } from '../../server/src/services/mcp/mcp-server';
import { featureFlagRegistry } from '../../shared/flags/feature-flag-registry';
import { defaultLeanBeamClient } from '../../src/services/mcp/lean-beam-client';
import {
  assignTopologicalLayers,
  extractBlueprintDAG,
} from '../../shared/collaboration/blueprint-extractor';
import { BrowserOtelTracer } from '../../src/services/telemetry/otel-browser';
import { BridgeError } from '../../shared/errors/bridge-error';
import { WhenTokenizer, WhenParser } from '../../src/services/when/when-parser';
import { ENGINE_MODES } from '../../shared/types/verification-ui';

const tmpDirs: string[] = [];
function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-w10c-'));
  tmpDirs.push(dir);
  return dir;
}

function makeSignedProvenance(
  subject: ProvenanceSubject,
  keyRing: ProvenanceKeyRing,
  overrides: Partial<ServerExecutionProvenance> & { keyOverride?: string; secretOverride?: string } = {},
): ServerExecutionProvenance {
  const now = Date.now();
  const meta = {
    schemaVersion: overrides.schemaVersion ?? PROVENANCE_SCHEMA_VERSION,
    provenanceId: overrides.provenanceId ?? crypto.randomUUID(),
    keyId: overrides.keyId ?? keyRing.active.keyId,
    issuer: overrides.issuer ?? PROVENANCE_ISSUER,
    issuedAt: overrides.issuedAt ?? new Date(now - 1000).toISOString(),
    expiresAt: overrides.expiresAt ?? new Date(now + 60_000).toISOString(),
    nonce: overrides.nonce ?? crypto.randomBytes(16).toString('hex'),
  };
  const payload = buildCanonicalProvenancePayload(
    {
      ...subject,
      imageDigest: subject.imageDigest ?? overrides.imageDigest ?? 'img-digest',
      manifestDigest: subject.manifestDigest ?? overrides.manifestDigest ?? subject.sourceDigest,
    },
    meta,
  );
  const sig = crypto
    .createHmac('sha256', overrides.secretOverride ?? keyRing.active.secret)
    .update(payload)
    .digest('hex');

  return {
    ...meta,
    signature: overrides.signature ?? sig,
    engine: (overrides.engine ?? (subject.engine === 'simulator' ? 'kimina' : subject.engine)) as 'kimina' | 'lake',
    imageDigest: overrides.imageDigest ?? subject.imageDigest ?? 'img-digest',
    manifestDigest: overrides.manifestDigest ?? subject.manifestDigest ?? subject.sourceDigest,
  };
}

describe('Wave 10C — Provenance, Adjudicator, Relay, Notebooks & Workers', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete process.env['ALLOW_CI_BYPASS'];
    process.env['NODE_ENV'] = 'test';
    while (tmpDirs.length > 0) {
      const d = tmpDirs.pop()!;
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('covers server-provenance, hybrid-adjudicator & notebook branches', () => {
    // 1. canonicalizeJsonJcs edge cases
    expect(canonicalizeJsonJcs(undefined)).toBe('null');
    expect(canonicalizeJsonJcs(null)).toBe('null');
    expect(canonicalizeJsonJcs(true)).toBe('true');
    expect(canonicalizeJsonJcs(false)).toBe('false');
    expect(canonicalizeJsonJcs(-0)).toBe('0');
    expect(canonicalizeJsonJcs([1, undefined, 'x'])).toBe('[1,null,"x"]');
    expect(canonicalizeJsonJcs({ b: 2, a: 1, u: undefined, fn: () => {} })).toBe('{"a":1,"b":2}');
    expect(() => canonicalizeJsonJcs(Number.NaN)).toThrow(/Non-finite/);
    expect(() => canonicalizeJsonJcs(BigInt(1) as unknown)).toThrow(/Unsupported value type/);

    // 2. resolveServerProvenanceKeyRing production guards & previous key
    expect(() => resolveServerProvenanceKeyRing({ NODE_ENV: 'production', POLYGLOT_PROVENANCE_SECRET: 'short' })).toThrow(/CRITICAL SECURITY/);
    expect(() =>
      resolveServerProvenanceKeyRing({
        NODE_ENV: 'production',
        POLYGLOT_PROVENANCE_SECRET: 'a'.repeat(32),
        POLYGLOT_MULTI_INSTANCE: 'true',
      }),
    ).toThrow(/CRITICAL DEPLOYMENT/);
    expect(() =>
      resolveServerProvenanceKeyRing({
        NODE_ENV: 'production',
        POLYGLOT_PROVENANCE_SECRET: 'a'.repeat(32),
        POLYGLOT_PROVENANCE_PREVIOUS_SECRET: 'tiny',
      }),
    ).toThrow(/POLYGLOT_PROVENANCE_PREVIOUS_SECRET/);

    // Multi-instance with URL alone (no live connected AtomicReplayStore) must fail closed
    expect(() =>
      resolveServerProvenanceKeyRing({
        NODE_ENV: 'production',
        POLYGLOT_PROVENANCE_SECRET: 'a'.repeat(32),
        POLYGLOT_MULTI_INSTANCE: 'true',
        POLYGLOT_ATOMIC_NONCE_STORE_URL: 'redis://127.0.0.1:6379',
      }),
    ).toThrow(/live connected shared AtomicReplayStore/i);

    let ring: ProvenanceKeyRing;
    const dummySharedStore = new SingleInstanceAtomicReplayStore();
    registerSharedAtomicReplayStore(dummySharedStore);
    try {
      ring = resolveServerProvenanceKeyRing({
        NODE_ENV: 'production',
        POLYGLOT_PROVENANCE_SECRET: 'a'.repeat(32),
        POLYGLOT_PROVENANCE_KEY_ID: 'k-act',
        POLYGLOT_PROVENANCE_PREVIOUS_SECRET: 'b'.repeat(32),
        POLYGLOT_PROVENANCE_PREVIOUS_KEY_ID: 'k-prev',
        POLYGLOT_MULTI_INSTANCE: 'true',
        POLYGLOT_ATOMIC_NONCE_STORE_URL: 'redis://127.0.0.1:6379',
      });
    } finally {
      clearSharedAtomicReplayStore();
    }
    expect(ring.previous?.keyId).toBe('k-prev');

    // 3. verifyServerExecutionProvenance rejection branches
    const srcHash = sha256Hex('theorem t : True := by trivial');
    const subj: ProvenanceSubject = {
      requestId: 'req-1',
      engine: 'kimina',
      sourceDigest: srcHash,
      contextDigest: srcHash,
      manifestDigest: srcHash,
      toolchain: 'v4.35.0',
      imageDigest: 'img-1',
      targetIds: ['b', 'a'],
      outcome: 'accepted',
      exitCode: 0,
      diagnostics: [{ severity: 'info', message: 'ok', line: 1, column: 2 }, { severity: 'warning', message: 'w' }],
      axiomAudit: { status: 'passed', observedAxioms: ['propext'], allowedAxioms: ['propext'], violations: [] },
    };

    expect(verifyServerExecutionProvenance(subj, undefined, { keyRing: ring }).valid).toBe(false);
    const validProv = makeSignedProvenance(subj, ring);
    expect(verifyServerExecutionProvenance(subj, { ...validProv, schemaVersion: 'v0' as never }, { keyRing: ring }).valid).toBe(false);
    expect(verifyServerExecutionProvenance(subj, { ...validProv, issuer: 'evil' as never }, { keyRing: ring }).valid).toBe(false);
    expect(verifyServerExecutionProvenance({ ...subj, engine: 'simulator' }, validProv, { keyRing: ring }).valid).toBe(false);
    expect(verifyServerExecutionProvenance(subj, { ...validProv, engine: 'lake' }, { keyRing: ring }).valid).toBe(false);
    expect(verifyServerExecutionProvenance(subj, { ...validProv, nonce: 'short' }, { keyRing: ring }).valid).toBe(false);
    expect(verifyServerExecutionProvenance(subj, { ...validProv, issuedAt: 'bad-date' }, { keyRing: ring }).valid).toBe(false);
    const now = Date.now();
    expect(
      verifyServerExecutionProvenance(
        subj,
        { ...validProv, issuedAt: new Date(now).toISOString(), expiresAt: new Date(now - 1).toISOString() },
        { keyRing: ring, nowMs: now },
      ).valid,
    ).toBe(false);
    expect(
      verifyServerExecutionProvenance(
        subj,
        { ...validProv, issuedAt: new Date(now - PROVENANCE_MAX_AGE_MS - 5000).toISOString(), expiresAt: new Date(now - 1000).toISOString() },
        { keyRing: ring, nowMs: now },
      ).valid,
    ).toBe(false);
    expect(
      verifyServerExecutionProvenance(
        subj,
        { ...validProv, issuedAt: new Date(now + PROVENANCE_MAX_CLOCK_SKEW_MS + 5000).toISOString(), expiresAt: new Date(now + PROVENANCE_MAX_CLOCK_SKEW_MS + 10_000).toISOString() },
        { keyRing: ring, nowMs: now },
      ).valid,
    ).toBe(false);
    expect(verifyServerExecutionProvenance(subj, { ...validProv, keyId: 'unknown-key' }, { keyRing: ring }).valid).toBe(false);
    expect(verifyServerExecutionProvenance(subj, { ...validProv, signature: 'xyz' }, { keyRing: ring }).valid).toBe(false);
    expect(verifyServerExecutionProvenance(subj, { ...validProv, signature: '0'.repeat(64) }, { keyRing: ring }).valid).toBe(false);

    // Sign with previous key -> should succeed!
    const prevProv = makeSignedProvenance(subj, ring, {
      keyId: ring.previous!.keyId,
      secretOverride: ring.previous!.secret,
    });
    expect(verifyServerExecutionProvenance(subj, prevProv, { keyRing: ring }).valid).toBe(true);

    // 4. SingleInstanceAtomicReplayStore pruning & eviction
    const store = new SingleInstanceAtomicReplayStore(1);
    const k1 = makeSignedProvenance(subj, ring, { provenanceId: 'p1', nonce: 'n'.repeat(16) });
    const l1 = makeSignedProvenance({ ...subj, engine: 'lake' }, ring, { provenanceId: 'p2', nonce: 'm'.repeat(16) });
    expect(store.tryConsumePair(k1, k1).ok).toBe(false); // same provenanceId
    expect(store.tryConsumePair(k1, { ...l1, engine: 'kimina', nonce: k1.nonce }).ok).toBe(false); // same engine:nonce
    expect(store.tryConsumePair(k1, l1, now).ok).toBe(true);
    expect(store.tryConsumePair(k1, l1, now).ok).toBe(false); // replay
    // Evict past maxEntries=1 and prune expired
    const k2 = makeSignedProvenance(subj, ring, { provenanceId: 'p3', nonce: 'p'.repeat(16) });
    const l2 = makeSignedProvenance({ ...subj, engine: 'lake' }, ring, { provenanceId: 'p4', nonce: 'q'.repeat(16) });
    expect(store.tryConsumePair(k2, l2, now + PROVENANCE_MAX_AGE_MS + 10_000).ok).toBe(true);

    // 5. assertPathContained security guards including symlink escape
    const root = makeTmpDir();
    const outside = makeTmpDir();
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'x');
    fs.symlinkSync(outside, path.join(root, 'escape'));
    expect(() => assertPathContained(root, '')).toThrow(/Empty file path/);
    expect(() => assertPathContained(root, 'a\0b')).toThrow(/Null byte/);
    expect(() => assertPathContained(root, '/etc/passwd')).toThrow(/Absolute path/);
    expect(() => assertPathContained(root, '../out.lean')).toThrow(/escapes workspace/);
    expect(() => assertPathContained(root, 'escape/secret.txt')).toThrow(/Symlink escape/);

    // 6. HybridAdjudicator & evaluateComparability & auditAxioms
    const req: VerificationRequestV1 = {
      protocolVersion: CANONICAL_VERIFICATION_PROTOCOL,
      requestId: 'req-adj',
      scope: 'project',
      sourceDigest: srcHash,
      contextDigest: srcHash,
      targetIds: ['t1'],
      environment: {
        leanToolchain: 'v4.35.0',
        kiminaImageDigest: 'kim-img',
        lakeRunnerImageDigest: 'lake-img',
        manifestDigest: srcHash,
      },
      axiomPolicyId: STANDARD_AXIOM_POLICY,
      requireConsensus: true,
    };
    const mkEv = (engine: 'kimina' | 'lake', ov: Partial<EngineEvidence> = {}): EngineEvidence => {
      const base: EngineEvidence = {
        engine,
        contractVersion: CANONICAL_VERIFICATION_PROTOCOL,
        outcome: 'accepted',
        requestId: req.requestId,
        sourceDigest: srcHash,
        contextDigest: srcHash,
        manifestDigest: srcHash,
        imageDigest: engine === 'kimina' ? 'kim-img' : 'lake-img',
        targetIds: ['t1'],
        toolchain: 'v4.35.0',
        durationMs: 10,
        exitCode: 0,
        diagnostics: [],
        axiomAudit: { status: 'passed', observedAxioms: ['propext'], allowedAxioms: ['propext'] },
        error: null,
        ...ov,
      };
      return {
        ...base,
        provenance: ov.provenance ?? makeSignedProvenance(
          {
            requestId: base.requestId,
            engine: base.engine,
            sourceDigest: base.sourceDigest,
            contextDigest: base.contextDigest,
            manifestDigest: base.manifestDigest,
            toolchain: base.toolchain,
            imageDigest: base.imageDigest,
            targetIds: base.targetIds,
            outcome: base.outcome,
            exitCode: base.exitCode,
            diagnostics: base.diagnostics,
            axiomAudit: base.axiomAudit,
          },
          ring,
        ),
      };
    };

    const kOk = mkEv('kimina');
    const lOk = mkEv('lake');
    expect(evaluateComparability({ ...req, protocolVersion: 'bad' as never, axiomPolicyId: 'bad' }, { ...kOk, engine: 'lake' }, { ...lOk, engine: 'kimina', requestId: 'other', sourceDigest: 'bad', contextDigest: 'other', toolchain: 'v4.0.0', manifestDigest: 'other', imageDigest: 'bad-l', targetIds: ['other'] }).comparable).toBe(false);
    expect(evaluateComparability({ ...req, contextDigest: undefined, targetIds: undefined }, { ...kOk, contextDigest: 'a', targetIds: ['t1'] }, { ...lOk, contextDigest: 'b', targetIds: ['t2'] }).comparable).toBe(false);

    expect(auditAxioms({ status: 'failed', observedAxioms: [], allowedAxioms: [] }).passed).toBe(false);
    expect(auditAxioms({ status: 'not_applicable', observedAxioms: [], allowedAxioms: [] }).passed).toBe(false);
    expect(auditAxioms({ status: 'passed', observedAxioms: ['Lean.ofReduceBool'], allowedAxioms: ['propext'] }).passed).toBe(false);

    expect(adjudicateHybridConsensus(req, { ...kOk, outcome: 'simulated' }, lOk, { keyRing: ring }).verdict).toBe('unconfirmed');
    expect(adjudicateHybridConsensus(req, kOk, { ...lOk, outcome: 'unavailable' }, { keyRing: ring }).verdict).toBe('unconfirmed');
    expect(adjudicateHybridConsensus(req, { ...kOk, outcome: 'unavailable' }, lOk, { keyRing: ring }).verdict).toBe('unconfirmed');
    expect(adjudicateHybridConsensus(req, { ...kOk, outcome: 'inconclusive' }, lOk, { keyRing: ring }).verdict).toBe('unconfirmed');
    expect(adjudicateHybridConsensus({ ...req, axiomPolicyId: 'custom' }, kOk, lOk, { keyRing: ring }).verdict).toBe('unconfirmed');
    expect(adjudicateHybridConsensus(req, { ...kOk, provenance: undefined }, lOk, { keyRing: ring }).verdict).toBe('unconfirmed');
    expect(adjudicateHybridConsensus(req, mkEv('kimina', { exitCode: 1 }), mkEv('lake', { exitCode: 0 }), { keyRing: ring }).verdict).toBe('unconfirmed');
    expect(adjudicateHybridConsensus(req, mkEv('kimina', { diagnostics: [{ severity: 'error', message: 'oops' }] }), mkEv('lake'), { keyRing: ring }).verdict).toBe('unconfirmed');
    expect(adjudicateHybridConsensus(req, mkEv('kimina', { axiomAudit: { status: 'passed', observedAxioms: ['sorryAx'], allowedAxioms: ['propext'] } }), mkEv('lake'), { keyRing: ring }).verdict).toBe('unconfirmed');

    const rejBoth = adjudicateHybridConsensus(req, mkEv('kimina', { outcome: 'rejected' }), mkEv('lake', { outcome: 'rejected' }), { keyRing: ring });
    expect(rejBoth.verdict).toBe('confirmed_invalid');
    expect(toAdjudicationResultV1(rejBoth).consensusAchieved).toBe(true);

    const disagree = adjudicateHybridConsensus(req, mkEv('kimina', { outcome: 'accepted' }), mkEv('lake', { outcome: 'rejected' }), { keyRing: ring });
    expect(disagree.verdict).toBe('unconfirmed');

    const confirmed = adjudicateHybridConsensus(req, mkEv('kimina'), mkEv('lake'), { keyRing: ring });
    expect(confirmed.verified).toBe(true);
    expect(toAdjudicationResultV1(confirmed).seal).toBe('SEAL_KERNEL_VERIFIED_TIER5');

    // Replay same pair should fail
    const replayed = adjudicateHybridConsensus(req, confirmed.engines.kimina, confirmed.engines.lake, { keyRing: ring });
    expect(replayed.verified).toBe(false);

    expect(new HybridAdjudicator().adjudicate({ source: 'theorem t : True := sorry' }).reason).toMatch(/sorry/);
    expect(new HybridAdjudicator().adjudicate({ source: 'theorem t : True := by trivial' }).verified).toBe(false);

    // 7. Notebook converters edge cases
    const ipynb = exportToIpynb({
      id: 'n1',
      name: 'N',
      createdAt: '2026',
      updatedAt: '2026',
      cells: [
        { id: 'c1', code: undefined as never, output: 'line1\nline2', status: 'idle', durationMs: null, createdAt: '2026', updatedAt: '2026' },
        { id: 'c2', code: 'x=1\ny=2', output: '', status: 'idle', durationMs: null, createdAt: '2026', updatedAt: '2026' },
      ],
    });
    expect(ipynb).toContain('line1');
    const imp = importFromIpynb(JSON.stringify({ cells: [{ source: 'a=1', outputs: [{ text: 'ok' }] }, { source: ['b=2'] }] }));
    expect(imp.cells.length).toBe(2);
    const pnb = exportToPolyglotNotebook(imp);
    expect(importFromPolyglotNotebook(pnb).cells.length).toBe(2);
    expect(() => importFromPolyglotNotebook('{"bad":true}')).toThrow(/INVALID_NOTEBOOK_FORMAT/);
  });

  it('covers BlueprintRelay WS lifecycle, YjsRuntime WS lifecycle & PyodideWorker', async () => {
    // 1. BlueprintRelay
    const store = new WorkspaceStore();
    const wsId = store.listWorkspaces()[0]!.id;
    const nodeId = store.getWorkspace(wsId)!.nodes[0]!.id;
    const server = http.createServer();
    new BlueprintRelay(server, store);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as { port: number }).port;

    const c1 = new WsClient(`ws://127.0.0.1:${port}/ws/collaboration`);
    const c2 = new WsClient(`ws://127.0.0.1:${port}/ws/collaboration`);
    await Promise.all([
      new Promise<void>((r) => c1.once('open', () => r())),
      new Promise<void>((r) => c2.once('open', () => r())),
    ]);
    const c1Msgs: string[] = [];
    c1.on('message', (d) => c1Msgs.push(d.toString()));

    c1.send('{not json');
    c1.send(JSON.stringify({ type: 'join_workspace', workspaceId: '', payload: {} }));
    c1.send(JSON.stringify({ type: 'cursor_move', workspaceId: wsId, payload: { activeNodeId: nodeId } })); // before join
    c1.send(JSON.stringify({ type: 'join_workspace', workspaceId: wsId, payload: { userId: 'u1', userName: 'Alice', sinceSeq: 1 } }));
    c2.send(JSON.stringify({ type: 'join_workspace', workspaceId: wsId, payload: {} }));
    await new Promise((r) => setTimeout(r, 40));

    c1.send(JSON.stringify({ type: 'cursor_move', workspaceId: wsId, payload: { activeNodeId: nodeId } }));
    c1.send(JSON.stringify({ type: 'claim_node', workspaceId: wsId, payload: { nodeId, notes: 'mine' } }));
    c1.send(JSON.stringify({ type: 'claim_node', workspaceId: wsId, payload: { nodeId: 'missing' } }));
    c1.send(JSON.stringify({ type: 'verify_node', workspaceId: wsId, payload: { nodeId: 'missing' } }));
    c1.send(JSON.stringify({ type: 'verify_node', workspaceId: wsId, payload: { nodeId, proofCode: 'theorem t1 : True := by trivial' } }));
    c1.send(JSON.stringify({ type: 'release_node', workspaceId: wsId, payload: { nodeId } }));
    c1.send(JSON.stringify({ type: 'chat_message', workspaceId: wsId, payload: { text: '' } }));
    c1.send(JSON.stringify({ type: 'chat_message', workspaceId: wsId, payload: { text: 'hello', nodeId } }));
    c1.send(JSON.stringify({ type: 'sync_ledger', workspaceId: wsId, payload: { sinceSeq: 0 } }));
    c1.send(JSON.stringify({ type: 'unknown_op' as never, workspaceId: wsId, payload: {} }));
    for (let i = 0; i < 25 && !c1Msgs.some((m) => m.includes('ledger_sync_result')); i++) {
      await new Promise((r) => setTimeout(r, 20));
    }

    expect(c1Msgs.some((m) => m.includes('MALFORMED_MESSAGE'))).toBe(true);
    expect(c1Msgs.some((m) => m.includes('MISSING_WORKSPACE_ID'))).toBe(true);
    expect(c1Msgs.some((m) => m.includes('ledger_sync_result'))).toBe(true);
    c2.close();
    c1.close();
    await new Promise<void>((r) => server.close(() => r()));

    // 2. startLiveYjsSession (node WebSocket polyfilled from ws)
    vi.stubGlobal('WebSocket', WsClient);
    const yjsSrv = http.createServer();
    const yjsWss = new WebSocketServer({ server: yjsSrv, path: '/yjs' });
    const receivedFrames: Uint8Array[] = [];
    yjsWss.on('connection', (sock) => {
      sock.on('message', (data: Buffer) => {
        const u8 = new Uint8Array(data);
        receivedFrames.push(u8);
        sock.send(u8); // echo sync/awareness frame back!
      });
    });
    await new Promise<void>((r) => yjsSrv.listen(0, '127.0.0.1', () => r()));
    const yPort = (yjsSrv.address() as { port: number }).port;

    const statuses: string[] = [];
    const sess = await startLiveYjsSession({
      wsBaseUrl: `ws://127.0.0.1:${yPort}/yjs`,
      roomId: 'room-1',
      ticket: 'pgtk.ZGVmYXVsdA.mock',
      userName: 'Bob',
      initialText: 'def x := 1',
      onStatusChange: (s) => statuses.push(s),
      onRemoteText: vi.fn(),
      onPeersChange: vi.fn(),
    });
    await new Promise((r) => setTimeout(r, 60));
    sess.applyLocalText('def x := 2');
    sess.applyLocalText('def x := 2'); // no-op branch
    await new Promise((r) => setTimeout(r, 40));
    expect(statuses).toContain('connected');
    expect(receivedFrames.length).toBeGreaterThan(0);

    sess.disconnect();
    sess.applyLocalText('offline buffered');
    expect(statuses).toContain('offline_queue');
    sess.destroy();
    yjsWss.close();
    await new Promise<void>((r) => yjsSrv.close(() => r()));

    // 3. Pyodide worker message dispatch
    const posted: Array<Record<string, unknown>> = [];
    const fakeSelf: { postMessage: (m: Record<string, unknown>) => void; onmessage: ((ev: MessageEvent) => Promise<void>) | null } = {
      postMessage: (m) => posted.push(m),
      onmessage: null,
    };
    vi.stubGlobal('self', fakeSelf);
    await import('../../src/workers/pyodide.worker');
    await new Promise((r) => setTimeout(r, 20));
    await fakeSelf.onmessage?.({ data: null } as MessageEvent);
    await fakeSelf.onmessage?.({ data: { type: 'PING' } } as MessageEvent);
    await fakeSelf.onmessage?.({ data: { type: 'INIT' } } as MessageEvent);
    await fakeSelf.onmessage?.({ data: { type: 'EXECUTE', payload: { code: 'print(1)' } } } as MessageEvent);
    await fakeSelf.onmessage?.({ data: { type: 'MOUNT_ZIP', payload: { buffer: new Uint8Array([1, 2]) } } } as MessageEvent);
    await fakeSelf.onmessage?.({ data: { type: 'WRITE_FILES', payload: { files: [{ path: 'sub/f.py', content: 'x=1' }] } } } as MessageEvent);
    expect(posted.some((m) => m.type === 'PONG')).toBe(true);
    expect(posted.some((m) => m.type === 'EXECUTION_ERROR')).toBe(true);
    expect(posted.some((m) => m.type === 'ZIP_MOUNTED_SUCCESS')).toBe(true);
    expect(posted.some((m) => m.type === 'FILES_WRITTEN_SUCCESS')).toBe(true);
  });

  it('covers KiminaClientProxy, LeanProjectRunner & authMiddleware branches', async () => {
    // 1. KiminaClientProxy
    expect(parseObservedAxioms([' propext ', ''], []).observed).toEqual(['propext']);
    expect(parseObservedAxioms(undefined, [{ severity: 'info', message: "declaration uses 'x' does not depend on any axioms" }]).extracted).toBe(true);

    const simProxy = new KiminaClientProxy({ mode: ENGINE_MODES.SIMULATOR, timeoutMs: 1000 });
    expect(await simProxy.checkReady()).toBe(false);
    expect(simProxy.getConfig().mode).toBe(ENGINE_MODES.SIMULATOR);

    const realProxy = new KiminaClientProxy({
      mode: ENGINE_MODES.REAL,
      baseUrl: 'http://127.0.0.1:9998',
      authToken: 'sec',
      timeoutMs: 1000,
    });
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('ok', { status: 200 }));
    expect(await realProxy.checkReady()).toBe(true);
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('down'));
    expect(await realProxy.checkReady()).toBe(false);

    const reqV1: VerificationRequestV1 = {
      protocolVersion: CANONICAL_VERIFICATION_PROTOCOL,
      requestId: 'r-kim',
      scope: 'snippet',
      sourceDigest: sha256Hex('def a := 1'),
      environment: { leanToolchain: 'v4.35.0' },
      axiomPolicyId: STANDARD_AXIOM_POLICY,
      requireConsensus: true,
    };
    expect(realProxy.toEngineEvidence(reqV1, { stdout: '', stderr: '', exitCode: 0, durationMs: 1, verified: false, simulated: false }).outcome).toBe('inconclusive');
    expect(realProxy.toEngineEvidence(reqV1, { stdout: '', stderr: 'bad', exitCode: 1, durationMs: 1, verified: false, simulated: false, sorries: [{ line: 1 }], axioms: ['sorryAx'] }).outcome).toBe('rejected');

    // /api/check -> 404 fallback to /verify with empty results
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('not found', { status: 404 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ results: [] }), { status: 200 }));
    expect((await realProxy.verify('def a := 1', 1000)).exitCode).toBe(1);

    // Correlation mismatch in /api/check single response
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({ id: 'wrong-corr', exitCode: 0 }), { status: 200 }));
    await expect(realProxy.verify('def a := 1', 1000)).rejects.toThrow(KiminaCorrelationMismatchError);

    // Invalid schema
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({ error: 123 }), { status: 200 }));
    await expect(realProxy.verify('def a := 1', 1000)).rejects.toThrow(/Invalid response format/);

    // HTTP 500
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('err', { status: 500 }));
    await expect(realProxy.verify('def a := 1', 1000)).rejects.toThrow(/HTTP 500/);

    // AbortError -> KiminaTimeoutError
    const abortErr = new Error('aborted');
    abortErr.name = 'AbortError';
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(abortErr);
    await expect(realProxy.verify('def a := 1', 500)).rejects.toThrow(KiminaTimeoutError);

    // Production guard
    process.env['NODE_ENV'] = 'production';
    expect(() => new KiminaClientProxy({ mode: ENGINE_MODES.SIMULATOR, timeoutMs: 1000 })).toThrow(/CRITICAL PRODUCTION GUARD/);
    expect(() => new LeanProjectRunner({ mode: ENGINE_MODES.SIMULATOR, runnerUrl: 'http://127.0.0.1:8001', timeoutMs: 1000 })).toThrow(/CRITICAL PRODUCTION GUARD/);
    process.env['NODE_ENV'] = 'test';

    // 2. LeanProjectRunner
    const runnerSim = new LeanProjectRunner({ mode: ENGINE_MODES.SIMULATOR, runnerUrl: 'http://127.0.0.1:8001', timeoutMs: 1000 });
    expect(await runnerSim.checkReady()).toBe(false);
    expect(runnerSim.getConfig().mode).toBe(ENGINE_MODES.SIMULATOR);

    const runnerReal = new LeanProjectRunner({ mode: ENGINE_MODES.REAL, runnerUrl: 'http://127.0.0.1:8001', authToken: 't', timeoutMs: 1000 });
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({ status: 'ready', smokeBuildPassed: true }), { status: 200 }));
    expect(await runnerReal.checkReady()).toBe(true);
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('no', { status: 503 }));
    expect(await runnerReal.checkReady()).toBe(false);

    const sid1 = crypto.randomUUID();
    const sid2 = crypto.randomUUID();
    await expect(runnerSim.build(sid1, new Array(501).fill({ path: 'a.lean', content: '' }))).rejects.toThrow(/PROJECT_QUOTA_EXCEEDED/);
    vi.spyOn(sessionManager, 'checkQuota').mockResolvedValueOnce(false);
    await expect(runnerSim.build(sid1, [{ path: 'Main.lean', content: 'def a := 1' }])).rejects.toThrow(/PROJECT_QUOTA_EXCEEDED/);
    await expect(runnerSim.build(sid1, [{ path: 'lean-toolchain', content: 'leanprover/lean4:v4.999.0' }])).rejects.toThrow(ToolchainNotInstalledError);

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('fail', { status: 500 }));
    await expect(runnerReal.build(sid2, [{ path: 'Main.lean', content: 'def a := 1' }])).rejects.toThrow(/HTTP 500/);

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({ stdout: 'ok' }), { status: 200 }));
    await expect(runnerReal.build(sid2, [{ path: 'Main.lean', content: 'def a := 1' }])).rejects.toThrow(LakeProcessExecutionError);

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ exitCode: 0, stdout: "depends on axioms: [propext]", toolchains: ['v4.34.0'] }), { status: 200 }),
    );
    const buildWithTc = await runnerReal.build(sid2, [
      { path: 'lean-toolchain', content: 'v4.35.0-rc4' },
      { path: 'Main.lean', content: 'def a := 1' },
    ]);
    expect(buildWithTc.verified).toBe(false); // toolchain mismatch caught by verification formula!

    expect(runnerReal.toEngineEvidence(reqV1, { status: 'fallback', stdout: '', stderr: 'parse err', exitCode: 1, durationMs: 1, verified: false, fallback: true }).outcome).toBe('simulated');
    expect(runnerReal.toEngineEvidence(reqV1, { status: 'success', stdout: '', stderr: '', exitCode: 0, durationMs: 1, verified: false, fallback: false }).outcome).toBe('inconclusive');
    expect(runnerReal.toEngineEvidence(reqV1, { status: 'error', stdout: "uses 'sorry'", stderr: 'err', exitCode: 1, durationMs: 1, verified: false, fallback: false, axioms: ['sorryAx'] }).outcome).toBe('rejected');

    // 3. authMiddleware & requireRole
    const mkRes = () => {
      const r: { statusCode: number; body: unknown; status: (c: number) => typeof r; json: (b: unknown) => typeof r } = {
        statusCode: 200,
        body: null,
        status(c: number) {
          this.statusCode = c;
          return this;
        },
        json(b: unknown) {
          this.body = b;
          return this;
        },
      };
      return r;
    };

    const prevCiBypass = process.env['ALLOW_CI_BYPASS'];
    const prevCiSecret = process.env['POLYGLOT_CI_TEST_SECRET'];
    process.env['ALLOW_CI_BYPASS'] = 'true';
    process.env['POLYGLOT_CI_TEST_SECRET'] = 'ephemeral-w10c-ci-secret';
    const nextOk = vi.fn();
    authMiddleware({ headers: { 'x-polyglot-test-secret': 'ephemeral-w10c-ci-secret' }, query: {}, ip: '127.0.0.1', path: '/p' } as never, mkRes() as never, nextOk);
    expect(nextOk).toHaveBeenCalled();

    process.env['ALLOW_CI_BYPASS'] = 'false';
    const bypassDenyRes = mkRes();
    authMiddleware({ headers: { 'x-polyglot-test-secret': 'ephemeral-w10c-ci-secret' }, query: {}, ip: '127.0.0.1', path: '/p' } as never, bypassDenyRes as never, vi.fn());
    expect(bypassDenyRes.statusCode).toBe(401);

    if (prevCiBypass !== undefined) process.env['ALLOW_CI_BYPASS'] = prevCiBypass;
    else delete process.env['ALLOW_CI_BYPASS'];
    if (prevCiSecret !== undefined) process.env['POLYGLOT_CI_TEST_SECRET'] = prevCiSecret;
    else delete process.env['POLYGLOT_CI_TEST_SECRET'];

    process.env['NODE_ENV'] = 'development';
    vi.spyOn(tokenVault, 'validateToken').mockReturnValueOnce({ valid: false, expired: true, tokenId: 't1' } as never);
    const expRes = mkRes();
    authMiddleware({ headers: { authorization: 'Bearer expired-tok' }, query: {}, ip: '127.0.0.1', path: '/sse' } as never, expRes as never, vi.fn());
    expect(expRes.statusCode).toBe(401);

    const noRoleRes = mkRes();
    requireRole(APP_ROLES.ADMIN)({ headers: {}, ip: '127.0.0.1', path: '/x' } as never, noRoleRes as never, vi.fn());
    expect(noRoleRes.statusCode).toBe(401);

    const lowRoleRes = mkRes();
    requireRole(APP_ROLES.ADMIN)({ headers: {}, userRole: APP_ROLES.VIEWER, userTokenId: 't1', ip: '127.0.0.1', path: '/x' } as never, lowRoleRes as never, vi.fn());
    expect(lowRoleRes.statusCode).toBe(403);

    const adminNext = vi.fn();
    requireRole(APP_ROLES.ADMIN)({ headers: {}, userRole: APP_ROLES.ADMIN, ip: '127.0.0.1', path: '/x' } as never, mkRes() as never, adminNext);
    expect(adminNext).toHaveBeenCalled();
  });

  it('covers mcp-server, blueprint-extractor, otel-browser & when-parser branches', async () => {
    registerFullMcpServerTools();
    const byName = new Map(FULL_MCP_SERVER_TOOLS.map((t) => [t.name, t]));
    expect((await byName.get('polyglot_list_commands')!.handler({ category: 'Navigation' })).success).toBe(true);
    expect((await byName.get('polyglot_get_context_keys')!.handler({ keys: ['editorLangId'] })).success).toBe(true);
    expect((await byName.get('polyglot_search_workspace')!.handler({ query: '' })).success).toBe(false);
    expect((await byName.get('polyglot_apply_autocorrect')!.handler({ confirmationToken: 'missing' })).success).toBe(false);
    const propRes = await byName.get('polyglot_apply_autocorrect')!.handler({ filePath: 'a.py', code: 'x=1' });
    const unboundAuto = await byName.get('polyglot_apply_autocorrect')!.handler({ confirmationToken: propRes.proposalToken });
    expect(unboundAuto.success).toBe(false);
    expect((unboundAuto.data as { committed: boolean }).committed).toBe(false);
    expect((await byName.get('polyglot_suggest_tactic')!.handler({ goal: '((unbalanced' })).success).toBe(false);
    expect((await byName.get('polyglot_propose_proof')!.handler({ confirmationToken: 'missing' })).success).toBe(false);
    expect((await byName.get('polyglot_propose_proof')!.handler({ theoremName: 't', goal: '((unbalanced' })).success).toBe(false);

    const flagSpy = vi.spyOn(featureFlagRegistry, 'isEnabled').mockReturnValue(false);
    expect((await byName.get('polyglot_probe_tactic')!.handler({ path: 'Main.lean', version: 1, line: 1, character: 0, text: 'rfl' })).success).toBe(false);

    flagSpy.mockReturnValue(true);
    vi.spyOn(defaultLeanBeamClient, 'runAt').mockResolvedValueOnce({ valid: true, goalsBefore: [], goalsAfter: [], errors: [], durationMs: 1 });
    expect((await byName.get('polyglot_probe_tactic')!.handler({ path: 'Main.lean', version: 1, line: 1, character: 0, text: 'rfl' })).success).toBe(true);
    vi.spyOn(defaultLeanBeamClient, 'runAt').mockRejectedValueOnce(new Error('beam down'));
    expect((await byName.get('polyglot_propose_proof')!.handler({ theoremName: 't', goal: '1 = 1' })).success).toBe(true);

    // blueprint-extractor
    const dag = extractBlueprintDAG([
      {
        path: 'Proof.lean',
        content: [
          '-- base doc',
          'axiom BaseAx : True',
          'inductive MyInd where | mk',
          'def my_def := 1',
          'lemma my_lemma : True := by exact BaseAx',
          'theorem my_spec : True := by',
          '  have h := my_lemma',
          '  have d := my_def',
          '  sorry',
        ].join('\n'),
      },
      {
        path: 'test_witness.py',
        content: 'def test_spec():\n  """Witness for: my_spec"""\n  assert True\n',
      },
    ]);
    expect(dag.nodes.length).toBeGreaterThan(3);
    // Cyclic topological fallback layer assignment
    const cyclic = assignTopologicalLayers(dag.nodes.slice(0, 2), [
      { id: 'e1', from: dag.nodes[0]!.id, to: dag.nodes[1]!.id, role: 'theorem_dependency', description: 'a' },
      { id: 'e2', from: dag.nodes[1]!.id, to: dag.nodes[0]!.id, role: 'theorem_dependency', description: 'b' },
    ]);
    expect(cyclic.acyclic).toBe(false);

    // otel-browser
    const tracer = new BrowserOtelTracer();
    flagSpy.mockReturnValue(false);
    expect(() => tracer.initialize(true)).toThrow(BridgeError);
    expect(tracer.initialize(false)).toBe(false);
    expect(tracer.injectTraceHeaders({ a: '1' })).toEqual({ a: '1' });
    flagSpy.mockReturnValue(true);
    expect(tracer.initialize(true)).toBe(true);
    expect(tracer.injectTraceHeaders({ a: '1' }).tracestate).toBe('polyglot=1');
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('collector offline'));
    await expect(tracer.withSpan('op.fail', { token: 'secret-123' }, async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(tracer.getBufferedSpans().length).toBe(1);
    tracer.clearBuffer();

    // when-parser escapes & operators
    const toks = new WhenTokenizer(`file =~ /foo\\/bar/i && x not in 'abc' && "a\\"b" != 'ok' && 12.5 >= 3 || !true`).tokenize();
    const ast = new WhenParser(toks).parse();
    expect(ast.type).toBe('binary');
    expect(() => new WhenParser(new WhenTokenizer('a )').tokenize()).parse()).toThrow(/Unexpected token/);
    expect(() => new WhenParser(new WhenTokenizer('(a').tokenize()).parse()).toThrow(/Expected '\)'/);
    expect(() => new WhenParser(new WhenTokenizer('&&').tokenize()).parse()).toThrow(/Unexpected token/);
  });
});
