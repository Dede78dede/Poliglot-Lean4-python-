/**
 * Sprint 2 — Legacy Migration & SHA-256 Quarantine Suite (MIG-01..MIG-04)
 * Spec: PCS-CONSOLIDATION-SPEC-5S-2026-12-22-001 §4.7 (all 13 required scenarios)
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { computeContentHash } from '../../shared/crypto/sha256';
import {
  HASH_MIGRATION_VERSION,
  migrateWorkspaceHashesToV2,
} from '../../shared/collaboration/hash-migration';
import type { ArchonWorkspace, BlueprintNode, LedgerEntry } from '../../shared/types/blueprint';
import { WorkspaceStore } from '../../server/src/services/collaboration/workspace-store';
import { WorkspaceLedgerService } from '../../server/src/services/collaboration/workspace-ledger-service';
import { WorkspaceArchiveService } from '../../server/src/services/workspace/workspace-archive-service';
import { SqlitePersistenceStore } from '../../server/src/persistence/sqlite-persistence';
import { PostgresPersistenceStore, type PgPoolLike, type PgQueryResult } from '../../server/src/persistence/postgres-persistence';

const FNV_HASH = 'deadbeef'.repeat(8); // repeated 8-hex pseudo-SHA256

function makeNode(overrides: Partial<BlueprintNode> = {}): BlueprintNode {
  const code = overrides.code ?? 'theorem sample : True := by trivial';
  return {
    id: overrides.id ?? 'thm_sample',
    name: overrides.name ?? 'sample',
    kind: overrides.kind ?? 'theorem',
    language: overrides.language ?? 'lean4',
    filePath: overrides.filePath ?? 'Main.lean',
    lineRange: overrides.lineRange ?? { start: 1, end: 2 },
    signature: overrides.signature ?? 'theorem sample : True',
    status: overrides.status ?? 'unproven',
    code,
    contentHash: overrides.contentHash ?? computeContentHash(code),
    complexityWeight: overrides.complexityWeight ?? 1,
    layer: overrides.layer ?? 1,
    ...overrides,
  };
}

function makeWorkspace(overrides: Partial<ArchonWorkspace> = {}): ArchonWorkspace {
  return {
    id: overrides.id ?? 'ws-mig-1',
    name: overrides.name ?? 'Migration Test Workspace',
    description: overrides.description ?? 'Fixture',
    rootPath: overrides.rootPath ?? '/tmp/ws-mig-1',
    toolchain: overrides.toolchain ?? 'v4.35.0',
    createdAt: overrides.createdAt ?? 1_700_000_000_000,
    updatedAt: overrides.updatedAt ?? 1_700_000_000_000,
    budget: overrides.budget ?? {
      computeSecondsUsed: 0,
      computeSecondsLimit: 100,
      tokensUsed: 0,
      proofsCompleted: 0,
      totalProofObligations: 1,
      hybridComplexityScore: 1,
    },
    nodes: overrides.nodes ?? [],
    edges: overrides.edges ?? [],
    ledger: overrides.ledger ?? [],
    roadmap: overrides.roadmap ?? [],
    collaborators: overrides.collaborators ?? [],
  };
}

describe('Sprint 2 — Legacy Migration & SHA-256 Quarantine (MIG-01..MIG-04)', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('1. migrates an all-legacy FNV workspace, quarantines nodes, and preserves raw records', () => {
    const legacyNode = makeNode({
      id: 'fnv_1',
      status: 'kernel_verified',
      contentHash: FNV_HASH,
      kernelCertificate: {
        verifiedAt: 1_700_000_000_000,
        signatureSeal: 'LEAN4_KERNEL_SEAL_LEGACY_001',
      },
    });
    const ws = makeWorkspace({ nodes: [legacyNode] });
    const res = migrateWorkspaceHashesToV2(ws, { tenantId: 'tenant-a', nowMs: 1_700_000_100_000 });

    expect(res.report.migrationVersion).toBe(HASH_MIGRATION_VERSION);
    expect(res.report.migratedNodesCount).toBe(1);
    expect(res.report.quarantinedNodesCount).toBe(1);
    expect(res.report.removedCertificatesCount).toBe(1);
    expect(res.report.idempotentNoOp).toBe(false);
    expect(res.workspace.nodes[0]?.status).toBe('legacy_unverified');
    expect(res.workspace.nodes[0]?.kernelCertificate).toBeUndefined();
    expect(res.workspace.nodes[0]?.contentHash).toBe(computeContentHash(legacyNode.code));
    expect(res.report.quarantinedNodes[0]?.rawRecord.contentHash).toBe(FNV_HASH);
    expect(res.report.quarantinedNodes[0]?.tenantId).toBe('tenant-a');
    expect(res.report.quarantinedNodes[0]?.workspaceId).toBe(ws.id);
  });

  it('2. leaves an already valid canonical SHA-256 v2 workspace untouched (idempotent no-op)', () => {
    const code = 'theorem v2_ok : True := trivial';
    const hash = computeContentHash(code);
    const validNode = makeNode({
      id: 'v2_1',
      code,
      contentHash: hash,
      status: 'kernel_verified',
      kernelCertificate: {
        seal: 'SEAL_KERNEL_VERIFIED_TIER5',
        tier: 'SEAL_KERNEL_VERIFIED_TIER5',
        verifiedAt: 1_700_000_000_000,
        contentHash: hash,
      },
    });
    const ws = makeWorkspace({ nodes: [validNode] });
    const res = migrateWorkspaceHashesToV2(ws);

    expect(res.report.idempotentNoOp).toBe(true);
    expect(res.report.migratedNodesCount).toBe(0);
    expect(res.report.quarantinedNodesCount).toBe(0);
    expect(res.report.preservedVerifiedCount).toBe(1);
    expect(res.workspace.updatedAt).toBe(ws.updatedAt);
  });

  it('3. quarantines nodes with a valid SHA-256 format that does not match mutated code', () => {
    const originalHash = computeContentHash('theorem original : True := trivial');
    const mutatedNode = makeNode({
      id: 'mut_1',
      code: 'theorem mutated : True := trivial',
      contentHash: originalHash,
      status: 'kernel_verified',
    });
    const res = migrateWorkspaceHashesToV2(makeWorkspace({ nodes: [mutatedNode] }));
    expect(res.report.quarantinedNodes[0]?.reason).toBe('digest_mismatch');
    expect(res.workspace.nodes[0]?.status).toBe('legacy_unverified');
  });

  it('4. strips synthetic historical certificates and preserves assumption status on axioms', () => {
    const thm = makeNode({
      id: 'synth_thm',
      status: 'kernel_verified',
      kernelCertificate: {
        verifiedAt: 1_700_000_000_000,
        signatureSeal: 'LEAN4_KERNEL_SEAL_OLD',
      },
    });
    const ax = makeNode({
      id: 'legacy_ax',
      kind: 'axiom',
      status: 'assumption',
      contentHash: FNV_HASH,
      code: 'axiom ext_ax : True',
    });
    const res = migrateWorkspaceHashesToV2(makeWorkspace({ nodes: [thm, ax] }));
    const outThm = res.workspace.nodes.find((n) => n.id === 'synth_thm');
    const outAx = res.workspace.nodes.find((n) => n.id === 'legacy_ax');
    expect(outThm?.status).toBe('legacy_unverified');
    expect(outThm?.kernelCertificate).toBeUndefined();
    expect(outAx?.status).toBe('assumption');
  });

  it('5. handles mixed legacy and v2 nodes accurately', () => {
    const goodCode = 'theorem good : 1 = 1 := rfl';
    const goodHash = computeContentHash(goodCode);
    const good = makeNode({
      id: 'good',
      code: goodCode,
      contentHash: goodHash,
      status: 'kernel_verified',
      kernelCertificate: {
        seal: 'SEAL_KERNEL_VERIFIED_TIER5',
        tier: 'SEAL_KERNEL_VERIFIED_TIER5',
        verifiedAt: 1_700_000_000_000,
        contentHash: goodHash,
      },
    });
    const bad = makeNode({ id: 'bad', contentHash: FNV_HASH, status: 'kernel_verified' });
    const res = migrateWorkspaceHashesToV2(makeWorkspace({ nodes: [good, bad] }));
    expect(res.report.totalNodes).toBe(2);
    expect(res.report.preservedVerifiedCount).toBe(1);
    expect(res.report.quarantinedNodesCount).toBe(1);
  });

  it('6. migrates legacy blueprint/dag.json during archive restore and writes quarantine.json', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 's2-arch-'));
    tempDirs.push(tmp);
    const archiveSvc = new WorkspaceArchiveService();
    const legacyWs = makeWorkspace({
      id: 'arch-ws',
      nodes: [makeNode({ id: 'n-arch', contentHash: FNV_HASH, status: 'kernel_verified' })],
    });
    const exported = archiveSvc.exportWorkspace(
      { workspaceId: 'arch-ws', workspaceName: 'Archive WS' },
      { 'Main.lean': 'theorem a : True := trivial\n' },
      { blueprint: legacyWs },
    );
    const restored = archiveSvc.restoreWorkspace(
      { dryRun: false, conflictPolicy: 'overwrite', targetWorkspaceId: 'arch-ws-out' },
      exported.archiveData,
      tmp,
    );
    expect(restored.applied).toBe(true);
    expect(restored.migrationReport?.quarantinedNodesCount).toBe(1);
    const dagOut = JSON.parse(
      fs.readFileSync(path.join(tmp, 'arch-ws-out', '.polyglot-blueprint', 'dag.json'), 'utf-8'),
    ) as ArchonWorkspace;
    expect(dagOut.nodes[0]?.status).toBe('legacy_unverified');
    expect(fs.existsSync(path.join(tmp, 'arch-ws-out', '.polyglot-blueprint', 'quarantine.json'))).toBe(true);
  });

  it('7. rejects corrupted archive restores cleanly without leaving partial staging artifacts', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 's2-corrupt-'));
    tempDirs.push(tmp);
    const archiveSvc = new WorkspaceArchiveService();
    expect(() =>
      archiveSvc.restoreWorkspace(
        { dryRun: false, conflictPolicy: 'fail', targetWorkspaceId: 'corrupt-ws' },
        new Uint8Array([1, 2, 3, 4, 5]),
        tmp,
      ),
    ).toThrow(/malformed or corrupted|WORKSPACE_ARCHIVE_INVALID|Invalid ZIP/i);
  });

  it('8. guarantees double-execution idempotency across repeated migrations', () => {
    const legacyWs = makeWorkspace({
      nodes: [makeNode({ id: 'idem', contentHash: FNV_HASH, status: 'kernel_verified' })],
      ledger: [
        {
          seq: 1,
          id: 'l-1',
          timestamp: 1_700_000_000_000,
          author: { id: 'u1', name: 'Alice', role: 'developer' },
          type: 'node_added',
          payload: {},
          prevHash: '0'.repeat(64),
          integrityHash: FNV_HASH,
        },
      ],
    });
    const first = migrateWorkspaceHashesToV2(legacyWs, { nowMs: 1_700_000_200_000 });
    const second = migrateWorkspaceHashesToV2(first.workspace, { nowMs: 1_700_000_300_000 });
    expect(first.report.ledgerBoundaryCreated).toBe(true);
    expect(second.report.idempotentNoOp).toBe(true);
    expect(second.report.ledgerBoundaryCreated).toBe(false);
    expect(second.workspace.ledger.length).toBe(first.workspace.ledger.length);
  });

  it('9. resumes safely when migration ran partially on a subset of nodes', () => {
    const goodCode = 'theorem done : True := trivial';
    const partialWs = makeWorkspace({
      nodes: [
        makeNode({ id: 'done', code: goodCode, contentHash: computeContentHash(goodCode), status: 'legacy_unverified' }),
        makeNode({ id: 'pending', contentHash: FNV_HASH, status: 'kernel_verified' }),
      ],
    });
    const resumed = migrateWorkspaceHashesToV2(partialWs);
    expect(resumed.report.quarantinedNodesCount).toBe(1);
    expect(resumed.report.quarantinedNodes[0]?.nodeId).toBe('pending');
    expect(resumed.workspace.nodes.every((n) => n.status === 'legacy_unverified')).toBe(true);
  });

  it('10. isolates quarantined records by tenant even when workspace and node IDs match', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 's2-tenant-'));
    tempDirs.push(tmp);
    const db = new SqlitePersistenceStore(path.join(tmp, 'mig.sqlite'));
    await db.migrate();
    const store = new WorkspaceStore({ persistence: db, defaultTenantId: 'tenant-a' });
    await db.createWorkspace(
      'tenant-a',
      makeWorkspace({ id: 'shared-ws', nodes: [makeNode({ id: 'same-id', contentHash: FNV_HASH, status: 'kernel_verified' })] }),
    );
    await db.createWorkspace(
      'tenant-b',
      makeWorkspace({ id: 'shared-ws', nodes: [makeNode({ id: 'same-id', code: 'theorem b : True := trivial', status: 'unproven' })] }),
    );
    const wsA = await store.getWorkspaceAsync('shared-ws', 'tenant-a');
    const wsB = await store.getWorkspaceAsync('shared-ws', 'tenant-b');
    expect(wsA?.nodes[0]?.status).toBe('legacy_unverified');
    expect(wsB?.nodes[0]?.status).toBe('unproven');
    expect(store.getQuarantineRecords('shared-ws', 'tenant-a').length).toBe(1);
    expect(store.getQuarantineRecords('shared-ws', 'tenant-b').length).toBe(0);
    await db.close();
  });

  it('11. preserves legacy ledger entries intact and appends verifiable ledger_migration_boundary', () => {
    const legacyEntry: LedgerEntry = {
      seq: 1,
      id: 'legacy-entry-1',
      timestamp: 1_700_000_000_000,
      author: { id: 'u1', name: 'Alice', role: 'mathematician' },
      type: 'node_verified',
      nodeId: 'n1',
      payload: { legacy: true },
      prevHash: '0'.repeat(64),
      integrityHash: FNV_HASH,
    };
    const ws = makeWorkspace({ ledger: [legacyEntry] });
    const migrated = migrateWorkspaceHashesToV2(ws, { nowMs: 1_700_000_500_000 });
    expect(migrated.workspace.ledger.length).toBe(2);
    expect(migrated.workspace.ledger[0]).toEqual(legacyEntry);
    expect(migrated.workspace.ledger[1]?.type).toBe('ledger_migration_boundary');
    expect(migrated.workspace.ledger[1]?.payload['previousChainValid']).toBe(false);

    const ledgerSvc = new WorkspaceLedgerService();
    const verification = ledgerSvc.verifyChain(migrated.workspace);
    expect(verification.valid).toBe(true);
    expect(verification.hasMigrationBoundary).toBe(true);
    expect(verification.legacyPreBoundaryValid).toBe(false);
  });

  it('12. never auto-promotes legacy unproven/candidate records to kernel_verified', () => {
    const candidate = makeNode({ id: 'cand', status: 'candidate', contentHash: FNV_HASH });
    const unproven = makeNode({ id: 'unp', status: 'unproven', contentHash: FNV_HASH });
    const res = migrateWorkspaceHashesToV2(makeWorkspace({ nodes: [candidate, unproven] }));
    expect(res.workspace.nodes.every((n) => n.status !== 'kernel_verified')).toBe(true);
  });

  it('13. executes the same SHA-256 v2 read-time migration on PostgreSQL adapter hydration', async () => {
    const legacyNode = makeNode({ id: 'pg-n1', contentHash: FNV_HASH, status: 'kernel_verified' });
    const fakePool: PgPoolLike = {
      async query<R = Record<string, unknown>>(sql: string): Promise<PgQueryResult<R>> {
        if (sql.includes('FROM workspaces')) {
          return {
            rows: [
              {
                tenant_id: 'tenant-pg',
                id: 'pg-ws',
                name: 'PG WS',
                description: 'desc',
                root_path: '/tmp/pg-ws',
                toolchain: 'v4.35.0',
                budget_json: JSON.stringify(makeWorkspace().budget),
                version: 1,
                created_at: 1_700_000_000_000,
                updated_at: 1_700_000_000_000,
              } as R,
            ],
          };
        }
        if (sql.includes('FROM blueprint_nodes')) {
          return { rows: [{ payload_json: JSON.stringify(legacyNode) } as R] };
        }
        return { rows: [] };
      },
    };
    const pgStore = new PostgresPersistenceStore(fakePool);
    const snap = await pgStore.getWorkspace('tenant-pg', 'pg-ws');
    expect(snap?.workspace.nodes[0]?.status).toBe('legacy_unverified');
    expect(snap?.workspace.nodes[0]?.contentHash).toBe(computeContentHash(legacyNode.code));
  });
});
