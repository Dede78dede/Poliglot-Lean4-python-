/**
 * Collaborative Blueprint Workspace Store (Sprint 3 S3.4)
 *
 * Supports:
 * - Durable tenant-scoped async PersistenceStore mode (SQLite WAL / PostgreSQL RLS / In-Memory)
 *   with optimistic concurrency (`expectedVersion`), TTL-based claim expiry recovery on restart
 *   (preserving valid unexpired claims), and zero silent RAM fallback on DB errors.
 * - Standalone in-memory unit test mode when no PersistenceStore is attached.
 */

import type {
  ArchonWorkspace,
  BlueprintNode,
  BlueprintEdge,
  CollaboratorPresence,
  LedgerEntry,
  WorkspaceSummary,
  AgentType,
} from '../../../../shared/types/blueprint';
import {
  DEFAULT_CLAIM_TTL_MS,
  GENESIS_PREV_HASH,
  computeLedgerEntryHash,
  type ClaimResult,
  type VerifyNodeResult,
  type WorkspaceStoreOptions,
  buildDefaultWorkspace,
  buildNewWorkspace,
  buildWorkspaceSummary,
} from './workspace-store.types';
import { WorkspaceLedgerService } from './workspace-ledger-service';
import { WorkspaceLeaseService } from './workspace-lease-service';
import { WorkspaceMilestoneService } from './workspace-milestone-service';
import {
  DEFAULT_TENANT_ID,
  resolveTenantId,
  type PersistedWorkspaceSnapshot,
  type PersistenceStore,
} from '../../persistence/persistence-types';
import {
  migrateWorkspaceHashesToV2,
  type HashMigrationReport,
  type QuarantinedNodeRecord,
} from '../../../../shared/collaboration/hash-migration';

export {
  DEFAULT_CLAIM_TTL_MS,
  GENESIS_PREV_HASH,
  computeLedgerEntryHash,
  type ClaimResult,
  type VerifyNodeResult,
  type WorkspaceStoreOptions,
};

export interface DurableWorkspaceRecord {
  readonly workspace: ArchonWorkspace;
  readonly version: number;
}

export class WorkspaceStore {
  private readonly workspaces = new Map<string, ArchonWorkspace>();
  private readonly activePresences = new Map<string, Map<string, CollaboratorPresence>>();
  private readonly ledgerService: WorkspaceLedgerService;
  private readonly leaseService: WorkspaceLeaseService;
  private readonly milestoneService: WorkspaceMilestoneService;
  private readonly persistence?: PersistenceStore;
  private readonly defaultTenantId: string;
  private readonly seededTenants = new Set<string>();
  private readonly migrationReports = new Map<string, HashMigrationReport>();
  private readonly quarantineRecords = new Map<string, QuarantinedNodeRecord[]>();

  constructor(options?: WorkspaceStoreOptions) {
    const ttl =
      options?.claimTtlMs ??
      (typeof process !== 'undefined' && process.env?.CLAIM_TTL_MS
        ? Number(process.env.CLAIM_TTL_MS)
        : DEFAULT_CLAIM_TTL_MS);

    this.persistence = options?.persistence;
    this.defaultTenantId = resolveTenantId(options?.defaultTenantId ?? DEFAULT_TENANT_ID);
    this.ledgerService = new WorkspaceLedgerService();
    this.leaseService = new WorkspaceLeaseService(ttl, this.ledgerService);
    this.milestoneService = new WorkspaceMilestoneService(this.ledgerService, options?.orchestrator);

    if (!this.persistence) {
      const { workspace, presences } = buildDefaultWorkspace();
      const migrated = this.applyMigrationAndRecord(workspace, this.defaultTenantId);
      this.workspaces.set(migrated.id, migrated);
      const presMap = new Map<string, CollaboratorPresence>();
      presences.forEach((p) => presMap.set(p.userId, p));
      this.activePresences.set(migrated.id, presMap);

      if (options?.autoRecoverCrash !== false) {
        // Reconcile only genuinely expired claims while preserving unexpired leases
        this.reconcileExpiredClaims();
      }
    }
  }

  private recordMigrationReport(workspaceId: string, tenantId: string, report: HashMigrationReport): void {
    const key = `${tenantId}::${workspaceId}`;
    this.migrationReports.set(key, report);
    if (report.quarantinedNodes.length > 0) {
      const existing = this.quarantineRecords.get(key) ?? [];
      const seenNodeHashes = new Set(existing.map((r) => `${r.nodeId}:${r.previousHash}`));
      const fresh = report.quarantinedNodes.filter(
        (r) => !seenNodeHashes.has(`${r.nodeId}:${r.previousHash}`),
      );
      if (fresh.length > 0) {
        this.quarantineRecords.set(key, [...existing, ...fresh]);
      }
    }
  }

  private applyMigrationAndRecord(ws: ArchonWorkspace, tenantId: string): ArchonWorkspace {
    const { workspace, report } = migrateWorkspaceHashesToV2(ws, { tenantId });
    this.recordMigrationReport(ws.id, tenantId, report);
    return workspace;
  }

  public getLastMigrationReport(
    workspaceId: string,
    tenantId = this.defaultTenantId,
  ): HashMigrationReport | undefined {
    return this.migrationReports.get(`${resolveTenantId(tenantId)}::${workspaceId}`);
  }

  public getQuarantineRecords(
    workspaceId?: string,
    tenantId = this.defaultTenantId,
  ): readonly QuarantinedNodeRecord[] {
    const tid = resolveTenantId(tenantId);
    if (workspaceId) {
      return [...(this.quarantineRecords.get(`${tid}::${workspaceId}`) ?? [])];
    }
    const prefix = `${tid}::`;
    const out: QuarantinedNodeRecord[] = [];
    for (const [k, recs] of this.quarantineRecords.entries()) {
      if (k.startsWith(prefix)) {
        out.push(...recs);
      }
    }
    return out;
  }

  public hasAsyncPersistence(): boolean {
    return Boolean(this.persistence);
  }

  private assertStandaloneMode(): void {
    if (this.persistence) {
      throw new Error(
        'ASYNC_PERSISTENCE_REQUIRED: Sync WorkspaceStore methods cannot be used when PersistenceStore is active.',
      );
    }
  }

  private async ensureDefaultTenantSeededAsync(tenantId: string): Promise<void> {
    if (!this.persistence) return;
    const tid = resolveTenantId(tenantId);
    if (tid !== this.defaultTenantId || this.seededTenants.has(tid)) {
      return;
    }
    const existing = await this.persistence.listWorkspaces(tid);
    if (existing.length === 0) {
      const { workspace } = buildDefaultWorkspace();
      const migrated = this.applyMigrationAndRecord(workspace, tid);
      await this.persistence.createWorkspace(tid, migrated);
    }
    this.seededTenants.add(tid);
  }

  public async init(tenantId = this.defaultTenantId): Promise<void> {
    if (!this.persistence) return;
    const tid = resolveTenantId(tenantId);
    await this.ensureDefaultTenantSeededAsync(tid);
    await this.persistence.reconcileExpiredClaims(tid, undefined, Date.now());
  }

  public getClaimTtlMs(): number {
    return this.leaseService.getClaimTtlMs();
  }

  public setClaimTtlMs(ms: number): void {
    this.leaseService.setClaimTtlMs(ms);
  }

  // ── Synchronous standalone methods (when PersistenceStore is absent) ───────

  public listWorkspaces(): WorkspaceSummary[] {
    this.assertStandaloneMode();
    return Array.from(this.workspaces.values()).map((ws) => {
      const migrated = this.applyMigrationAndRecord(ws, this.defaultTenantId);
      if (migrated !== ws) {
        this.workspaces.set(ws.id, migrated);
      }
      return buildWorkspaceSummary(migrated, this.activePresences.get(ws.id)?.size || migrated.collaborators.length);
    });
  }

  public getWorkspace(id: string): ArchonWorkspace | undefined {
    this.assertStandaloneMode();
    const ws = this.workspaces.get(id);
    if (!ws) return undefined;
    const migrated = this.applyMigrationAndRecord(ws, this.defaultTenantId);
    if (migrated !== ws) {
      this.workspaces.set(id, migrated);
    }
    const presMap = this.activePresences.get(id);
    return { ...migrated, collaborators: presMap ? Array.from(presMap.values()) : migrated.collaborators };
  }

  public getNode(workspaceId: string, nodeId: string): BlueprintNode | undefined {
    this.assertStandaloneMode();
    return this.workspaces.get(workspaceId)?.nodes.find((n) => n.id === nodeId);
  }

  public createWorkspace(params: {
    id: string;
    name: string;
    description: string;
    toolchain?: string;
    nodes?: BlueprintNode[];
    edges?: BlueprintEdge[];
  }): ArchonWorkspace {
    this.assertStandaloneMode();
    const ws = buildNewWorkspace(params);
    this.workspaces.set(ws.id, ws);
    this.activePresences.set(ws.id, new Map());
    return ws;
  }

  public claimNode(
    workspaceId: string,
    nodeId: string,
    user: { id: string; name: string; color?: string },
    agentType: AgentType = 'human',
    notes?: string,
  ): ClaimResult {
    this.assertStandaloneMode();
    const { updatedWs, result } = this.leaseService.claimNode(
      this.workspaces.get(workspaceId),
      nodeId,
      user,
      agentType,
      notes,
    );
    if (updatedWs) this.workspaces.set(workspaceId, updatedWs);
    return result;
  }

  public releaseNode(workspaceId: string, nodeId: string, userId: string): ClaimResult {
    this.assertStandaloneMode();
    const { updatedWs, result } = this.leaseService.releaseNode(
      this.workspaces.get(workspaceId),
      nodeId,
      userId,
    );
    if (updatedWs) this.workspaces.set(workspaceId, updatedWs);
    return result;
  }

  public async verifyNode(
    workspaceId: string,
    nodeId: string,
    proofCode?: string,
    user?: { id: string; name: string },
  ): Promise<VerifyNodeResult> {
    if (this.persistence) {
      return this.verifyNodeAsync(workspaceId, nodeId, proofCode, user, this.defaultTenantId);
    }
    const { updatedWs, result } = await this.milestoneService.verifyNode(
      this.workspaces.get(workspaceId),
      nodeId,
      proofCode,
      user,
    );
    if (updatedWs) this.workspaces.set(workspaceId, updatedWs);
    return result;
  }

  public updateNodeContent(
    workspaceId: string,
    nodeId: string,
    newCode: string,
    user?: { id: string; name: string },
  ): { node?: BlueprintNode; invalidated: boolean } {
    this.assertStandaloneMode();
    const { updatedWs, node, invalidated } = this.milestoneService.invalidateNodeCertificateOnMutation(
      this.workspaces.get(workspaceId),
      nodeId,
      newCode,
      user,
    );
    if (updatedWs) this.workspaces.set(workspaceId, updatedWs);
    return { node, invalidated };
  }

  public updatePresence(workspaceId: string, presence: CollaboratorPresence): void {
    let map = this.activePresences.get(workspaceId);
    if (!map) {
      map = new Map();
      this.activePresences.set(workspaceId, map);
    }
    map.set(presence.userId, presence);
  }

  public removePresence(workspaceId: string, userId: string): void {
    this.activePresences.get(workspaceId)?.delete(userId);
  }

  public getPresences(workspaceId: string): CollaboratorPresence[] {
    const map = this.activePresences.get(workspaceId);
    return map ? Array.from(map.values()) : [];
  }

  public getLedgerSync(workspaceId: string, sinceSeq: number): LedgerEntry[] {
    this.assertStandaloneMode();
    return this.ledgerService.getLedgerSync(this.workspaces.get(workspaceId), sinceSeq);
  }

  public appendLedgerEntry(
    workspaceId: string,
    entry: Omit<LedgerEntry, 'seq' | 'prevHash' | 'integrityHash'>,
  ): LedgerEntry | undefined {
    this.assertStandaloneMode();
    const ws = this.workspaces.get(workspaceId);
    if (!ws) return undefined;
    const { updatedWs, entry: fullEntry } = this.ledgerService.appendEntry(ws, entry);
    this.workspaces.set(workspaceId, updatedWs);
    return fullEntry;
  }

  public verifyLedgerChain(workspaceId: string): { valid: boolean; brokenSeq?: number; error?: string } {
    this.assertStandaloneMode();
    return this.ledgerService.verifyChain(this.workspaces.get(workspaceId));
  }

  public reconcileExpiredClaims(workspaceId?: string, currentTime?: number): string[] {
    this.assertStandaloneMode();
    return this.leaseService.reconcileExpiredClaims(this.workspaces, workspaceId, currentTime);
  }

  public reconcilePostCrashState(): { releasedClaimsCount: number; releasedNodeIds: string[] } {
    this.assertStandaloneMode();
    return this.leaseService.reconcilePostCrashState(this.workspaces);
  }

  // ── Asynchronous Durable PersistenceStore Methods (Sprint 3 S3.4) ──────────

  public async listWorkspacesAsync(tenantId = this.defaultTenantId): Promise<WorkspaceSummary[]> {
    if (!this.persistence) {
      return this.listWorkspaces();
    }
    const tid = resolveTenantId(tenantId);
    await this.ensureDefaultTenantSeededAsync(tid);
    await this.persistence.reconcileExpiredClaims(tid, undefined, Date.now());
    const snaps = await this.persistence.listWorkspaces(tid);
    return snaps.map((s) => {
      if (s.lastMigrationReport) {
        this.recordMigrationReport(s.workspace.id, tid, s.lastMigrationReport);
      }
      const migrated = s.lastMigrationReport
        ? s.workspace
        : this.applyMigrationAndRecord(s.workspace, tid);
      return buildWorkspaceSummary(migrated, migrated.collaborators.length);
    });
  }

  public async getWorkspaceWithVersionAsync(
    id: string,
    tenantId = this.defaultTenantId,
  ): Promise<PersistedWorkspaceSnapshot | null> {
    if (!this.persistence) {
      const ws = this.getWorkspace(id);
      return ws ? { workspace: ws, version: 1 } : null;
    }
    const tid = resolveTenantId(tenantId);
    await this.ensureDefaultTenantSeededAsync(tid);
    await this.persistence.reconcileExpiredClaims(tid, id, Date.now());
    const snap = await this.persistence.getWorkspace(tid, id);
    if (!snap) return null;
    if (snap.lastMigrationReport) {
      this.recordMigrationReport(snap.workspace.id, tid, snap.lastMigrationReport);
      return snap;
    }
    const migrated = this.applyMigrationAndRecord(snap.workspace, tid);
    return { workspace: migrated, version: snap.version };
  }

  public async getWorkspaceAsync(
    id: string,
    tenantId = this.defaultTenantId,
  ): Promise<(ArchonWorkspace & { version?: number }) | undefined> {
    const snap = await this.getWorkspaceWithVersionAsync(id, tenantId);
    if (!snap) return undefined;
    return { ...snap.workspace, version: snap.version };
  }

  public async createWorkspaceAsync(
    params: {
      id: string;
      name: string;
      description: string;
      toolchain?: string;
      nodes?: BlueprintNode[];
      edges?: BlueprintEdge[];
    },
    tenantId = this.defaultTenantId,
  ): Promise<DurableWorkspaceRecord> {
    if (!this.persistence) {
      return { workspace: this.createWorkspace(params), version: 1 };
    }
    const tid = resolveTenantId(tenantId);
    await this.ensureDefaultTenantSeededAsync(tid);
    const ws = buildNewWorkspace(params);
    return this.persistence.createWorkspace(tid, ws);
  }

  public async claimNodeAsync(
    workspaceId: string,
    nodeId: string,
    user: { id: string; name: string; color?: string },
    agentType: AgentType = 'human',
    notes?: string,
    tenantId = this.defaultTenantId,
    expectedVersion?: number,
  ): Promise<ClaimResult> {
    if (!this.persistence) {
      return this.claimNode(workspaceId, nodeId, user, agentType, notes);
    }
    const tid = resolveTenantId(tenantId);
    await this.ensureDefaultTenantSeededAsync(tid);
    await this.persistence.reconcileExpiredClaims(tid, workspaceId, Date.now());
    const snap = await this.persistence.getWorkspace(tid, workspaceId);
    if (!snap) {
      return { success: false, code: 'WORKSPACE_NOT_FOUND', message: 'Workspace does not exist' };
    }
    if (expectedVersion !== undefined && snap.version !== expectedVersion) {
      throw new Error('WORKSPACE_VERSION_CONFLICT');
    }

    const { updatedWs, result } = this.leaseService.claimNode(
      snap.workspace,
      nodeId,
      user,
      agentType,
      notes,
    );
    if (!updatedWs) {
      return result;
    }

    const saved = await this.persistence.saveWorkspace(tid, updatedWs, expectedVersion ?? snap.version);
    const updatedNode = saved.workspace.nodes.find((n) => n.id === nodeId) ?? result.node;
    return { ...result, node: updatedNode, version: saved.version };
  }

  public async releaseNodeAsync(
    workspaceId: string,
    nodeId: string,
    userId: string,
    tenantId = this.defaultTenantId,
    expectedVersion?: number,
  ): Promise<ClaimResult> {
    if (!this.persistence) {
      return this.releaseNode(workspaceId, nodeId, userId);
    }
    const tid = resolveTenantId(tenantId);
    await this.ensureDefaultTenantSeededAsync(tid);
    const snap = await this.persistence.getWorkspace(tid, workspaceId);
    if (!snap) {
      return { success: false, code: 'WORKSPACE_NOT_FOUND', message: 'Workspace does not exist' };
    }
    if (expectedVersion !== undefined && snap.version !== expectedVersion) {
      throw new Error('WORKSPACE_VERSION_CONFLICT');
    }

    const { updatedWs, result } = this.leaseService.releaseNode(snap.workspace, nodeId, userId);
    if (!updatedWs) {
      return result;
    }

    const saved = await this.persistence.saveWorkspace(tid, updatedWs, expectedVersion ?? snap.version);
    const updatedNode = saved.workspace.nodes.find((n) => n.id === nodeId) ?? result.node;
    return { ...result, node: updatedNode, version: saved.version };
  }

  public async verifyNodeAsync(
    workspaceId: string,
    nodeId: string,
    proofCode?: string,
    user?: { id: string; name: string },
    tenantId = this.defaultTenantId,
    expectedVersion?: number,
  ): Promise<VerifyNodeResult> {
    if (!this.persistence) {
      return this.verifyNode(workspaceId, nodeId, proofCode, user);
    }
    const tid = resolveTenantId(tenantId);
    await this.ensureDefaultTenantSeededAsync(tid);
    const snap = await this.persistence.getWorkspace(tid, workspaceId);
    if (!snap) {
      return { success: false, code: 'WORKSPACE_NOT_FOUND', message: 'Workspace does not exist' };
    }
    if (expectedVersion !== undefined && snap.version !== expectedVersion) {
      throw new Error('WORKSPACE_VERSION_CONFLICT');
    }

    const { updatedWs, result } = await this.milestoneService.verifyNode(
      snap.workspace,
      nodeId,
      proofCode,
      user,
    );
    if (!updatedWs) {
      return result;
    }

    const saved = await this.persistence.saveWorkspace(tid, updatedWs, expectedVersion ?? snap.version);
    const updatedNode = saved.workspace.nodes.find((n) => n.id === nodeId) ?? result.node;
    return { ...result, node: updatedNode, version: saved.version };
  }

  public async updateNodeContentAsync(
    workspaceId: string,
    nodeId: string,
    newCode: string,
    user?: { id: string; name: string },
    tenantId = this.defaultTenantId,
    expectedVersion?: number,
  ): Promise<{ node?: BlueprintNode; invalidated: boolean; version?: number }> {
    if (!this.persistence) {
      return this.updateNodeContent(workspaceId, nodeId, newCode, user);
    }
    const tid = resolveTenantId(tenantId);
    await this.ensureDefaultTenantSeededAsync(tid);
    const snap = await this.persistence.getWorkspace(tid, workspaceId);
    if (!snap) {
      return { invalidated: false };
    }
    if (expectedVersion !== undefined && snap.version !== expectedVersion) {
      throw new Error('WORKSPACE_VERSION_CONFLICT');
    }

    const { updatedWs, node, invalidated } = this.milestoneService.invalidateNodeCertificateOnMutation(
      snap.workspace,
      nodeId,
      newCode,
      user,
    );
    if (!updatedWs || !node) {
      return { invalidated: false };
    }

    const saved = await this.persistence.saveWorkspace(tid, updatedWs, expectedVersion ?? snap.version);
    return {
      node: saved.workspace.nodes.find((n) => n.id === nodeId) ?? node,
      invalidated,
      version: saved.version,
    };
  }

  public async appendLedgerEntryAsync(
    workspaceId: string,
    entry: Omit<LedgerEntry, 'seq' | 'prevHash' | 'integrityHash'>,
    tenantId = this.defaultTenantId,
    expectedVersion?: number,
  ): Promise<{ entry: LedgerEntry; version: number } | undefined> {
    if (!this.persistence) {
      const added = this.appendLedgerEntry(workspaceId, entry);
      return added ? { entry: added, version: 1 } : undefined;
    }
    const tid = resolveTenantId(tenantId);
    await this.ensureDefaultTenantSeededAsync(tid);
    const snap = await this.persistence.getWorkspace(tid, workspaceId);
    if (!snap) return undefined;
    if (expectedVersion !== undefined && snap.version !== expectedVersion) {
      throw new Error('WORKSPACE_VERSION_CONFLICT');
    }

    const { updatedWs, entry: fullEntry } = this.ledgerService.appendEntry(snap.workspace, entry);
    const saved = await this.persistence.saveWorkspace(tid, updatedWs, expectedVersion ?? snap.version);
    return { entry: fullEntry, version: saved.version };
  }

  public async reconcileExpiredClaimsAsync(
    tenantId = this.defaultTenantId,
    workspaceId?: string,
    currentTime = Date.now(),
  ): Promise<string[]> {
    if (!this.persistence) {
      return this.reconcileExpiredClaims(workspaceId, currentTime);
    }
    const tid = resolveTenantId(tenantId);
    return this.persistence.reconcileExpiredClaims(tid, workspaceId, currentTime);
  }
}
