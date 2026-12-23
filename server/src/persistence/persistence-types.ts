/**
 * Async Multi-Tenant Persistence Contracts & In-Memory Reference Store (Sprint 3 S3.1)
 *
 * Unifies Self-Hosted SQLite (`node:sqlite`), Self-Hosted/Cloud PostgreSQL
 * with Row-Level Security (`app.tenant_id`), and In-Memory test persistence
 * under a single asynchronous, fail-closed, tenant-scoped repository contract.
 */

import type { AppRole } from '../../../shared/auth/roles';
import type {
  AgentType,
  ArchonWorkspace,
  BlueprintEdge,
  BlueprintNode,
  CollaboratorPresence,
  LedgerEntry,
  NodeClaim,
  RoadmapMilestone,
} from '../../../shared/types/blueprint';
import { deepCloneValue } from '../../../shared/utils/json';
import {
  migrateWorkspaceHashesToV2,
  type HashMigrationReport,
} from '../../../shared/collaboration/hash-migration';

export type PersistenceDialect = 'memory' | 'sqlite' | 'postgres';

export const DEFAULT_TENANT_ID = 'default';
export const DEFAULT_WORKSPACE_VERSION_FALLBACK = 1;
export const TENANT_ID_REGEX = /^[a-zA-Z0-9._-]{1,64}$/;

export interface TenantContext {
  readonly tenantId: string;
  readonly isolationMode: 'memory' | 'sqlite_where' | 'postgres_rls';
}

export interface AuthenticatedPrincipal {
  readonly tokenId: string;
  readonly userId: string;
  readonly role: AppRole;
  readonly baseRole: AppRole;
  readonly tenantId: string;
  readonly authType: 'session' | 'api-key' | 'stream-ticket' | 'mcp-secret' | 'ci-test-bypass';
}

export function resolveDefaultTenantId(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env['POLYGLOT_DEFAULT_TENANT_ID']?.trim();
  if (!configured) {
    return DEFAULT_TENANT_ID;
  }
  if (!TENANT_ID_REGEX.test(configured)) {
    throw new Error('INVALID_TENANT_ID');
  }
  return configured;
}

export function resolveTenantId(
  rawTenantId?: string | string[] | null,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const raw = Array.isArray(rawTenantId) ? rawTenantId[0] : rawTenantId;
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return resolveDefaultTenantId(env);
  }
  const trimmed = raw.trim();
  if (!TENANT_ID_REGEX.test(trimmed)) {
    throw new Error('INVALID_TENANT_ID');
  }
  return trimmed;
}

export interface PersistedUserRecord {
  readonly tenantId: string;
  readonly id: string;
  readonly username: string;
  readonly displayName: string;
  readonly role: AppRole;
  readonly passwordSalt: string;
  readonly passwordHash: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lastLoginAt?: string;
}

export interface PersistedTokenRecord {
  readonly tenantId: string;
  readonly id: string;
  readonly name: string;
  readonly tokenHash: string;
  readonly userId?: string;
  readonly role: AppRole;
  readonly baseRole: AppRole;
  readonly authType: 'session' | 'api-key';
  readonly createdAt: string;
  readonly expiresAt?: string;
  readonly revokedAt?: string;
  readonly lastUsedAt?: string;
}

export type StreamTicketChannel = 'sse' | 'collab' | 'chat';

export interface PersistedStreamTicketRecord {
  readonly tenantId: string;
  readonly id: string;
  readonly ticketHash: string;
  readonly channel: StreamTicketChannel;
  readonly resourceId?: string;
  readonly userId: string;
  readonly role: AppRole;
  readonly baseRole: AppRole;
  readonly expiresAt: string;
  readonly createdAt: string;
  readonly usedAt?: string;
}

export interface PersistedChatSessionRecord {
  readonly tenantId: string;
  readonly id: string;
  readonly title: string;
  readonly providerId: string;
  readonly modelId: string;
  readonly messagesJson: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface PersistedSettingsRecord {
  readonly tenantId: string;
  readonly payloadJson: string;
  readonly updatedAt: string;
}

export interface PersistedSettingsQuarantineRecord {
  readonly tenantId: string;
  readonly id: string;
  readonly reason: string;
  readonly rawPayload: string;
  readonly versionDetected: number;
  readonly detectedAt: string;
  readonly recoveredAt?: string;
}

export interface PersistedWorkspaceSnapshot {
  readonly workspace: ArchonWorkspace;
  readonly version: number;
  readonly lastMigrationReport?: HashMigrationReport;
}

export interface PersistedCollabSnapshot {
  readonly tenantId: string;
  readonly workspaceKey: string;
  readonly docId: string;
  readonly content: string;
  readonly ydocStateBase64?: string;
  readonly version: number;
  readonly updatedAt: number;
}

export interface PersistenceHealth {
  readonly dialect: PersistenceDialect;
  readonly ok: boolean;
  readonly latencyMs: number;
  readonly tenantCount: number;
  readonly migrationsApplied?: number;
  readonly error?: string;
}

export interface PersistenceStore {
  readonly dialect: PersistenceDialect;

  migrate(): Promise<void>;
  ensureTenant(tenantId: string, name?: string): Promise<void>;

  // Users
  listUsers(tenantId: string): Promise<PersistedUserRecord[]>;
  getUserById(tenantId: string, userId: string): Promise<PersistedUserRecord | null>;
  getUserByUsername(tenantId: string, username: string): Promise<PersistedUserRecord | null>;
  upsertUser(record: PersistedUserRecord): Promise<void>;
  deleteUser(tenantId: string, userId: string): Promise<boolean>;

  // Tokens
  listTokens(tenantId: string, userId?: string): Promise<PersistedTokenRecord[]>;
  getTokenById(tenantId: string, tokenId: string): Promise<PersistedTokenRecord | null>;
  getTokenByHash(tenantId: string, tokenHash: string): Promise<PersistedTokenRecord | null>;
  upsertToken(record: PersistedTokenRecord): Promise<void>;
  updateTokenRole(tenantId: string, tokenId: string, nextRole: AppRole): Promise<boolean>;
  revokeToken(tenantId: string, tokenId: string, revokedAtIso: string): Promise<boolean>;
  revokeTokensForUser(tenantId: string, userId: string, revokedAtIso: string): Promise<number>;
  rotateToken(
    tenantId: string,
    oldTokenId: string,
    replacement: PersistedTokenRecord,
    revokedAtIso: string,
  ): Promise<boolean>;

  // Single-use stream/WS tickets
  createStreamTicket(record: PersistedStreamTicketRecord): Promise<void>;
  consumeStreamTicket(
    tenantId: string,
    ticketHash: string,
    channel: StreamTicketChannel,
    resourceId?: string,
    nowIso?: string,
  ): Promise<PersistedStreamTicketRecord | null>;

  // Chat sessions
  listChatSessions(tenantId: string): Promise<PersistedChatSessionRecord[]>;
  getChatSession(tenantId: string, id: string): Promise<PersistedChatSessionRecord | null>;
  upsertChatSession(record: PersistedChatSessionRecord): Promise<void>;
  deleteChatSession(tenantId: string, id: string): Promise<boolean>;

  // Encrypted settings + fail-closed quarantine
  getSettings(tenantId: string): Promise<PersistedSettingsRecord | null>;
  saveSettings(record: PersistedSettingsRecord): Promise<void>;
  quarantineSettings(record: PersistedSettingsQuarantineRecord): Promise<void>;
  getQuarantinedSettings(tenantId: string): Promise<PersistedSettingsQuarantineRecord | null>;
  markQuarantineRecovered(tenantId: string, quarantineId: string, recoveredAtIso: string): Promise<boolean>;

  // Durable Workspaces, Claims, Ledger, Presences
  listWorkspaces(tenantId: string): Promise<PersistedWorkspaceSnapshot[]>;
  getWorkspace(tenantId: string, workspaceId: string): Promise<PersistedWorkspaceSnapshot | null>;
  createWorkspace(tenantId: string, workspace: ArchonWorkspace): Promise<PersistedWorkspaceSnapshot>;
  saveWorkspace(
    tenantId: string,
    workspace: ArchonWorkspace,
    expectedVersion?: number,
  ): Promise<PersistedWorkspaceSnapshot>;
  reconcileExpiredClaims(tenantId: string, workspaceId?: string, nowMs?: number): Promise<string[]>;
  appendWorkspaceLedgerEntry(tenantId: string, workspaceId: string, entry: LedgerEntry): Promise<LedgerEntry>;

  // Collab snapshots
  getCollabSnapshot(tenantId: string, workspaceKey: string, docId: string): Promise<PersistedCollabSnapshot | null>;
  upsertCollabSnapshot(snapshot: PersistedCollabSnapshot): Promise<void>;

  healthcheck(): Promise<PersistenceHealth>;
  close(): Promise<void>;
}

function deepClone<T>(val: T): T {
  return deepCloneValue(val);
}

export class InMemoryPersistenceStore implements PersistenceStore {
  public readonly dialect: PersistenceDialect = 'memory';

  private readonly tenants = new Map<string, { id: string; name: string; createdAt: string }>();
  private readonly users = new Map<string, Map<string, PersistedUserRecord>>();
  private readonly tokens = new Map<string, Map<string, PersistedTokenRecord>>();
  private readonly tickets = new Map<string, Map<string, PersistedStreamTicketRecord>>();
  private readonly chatSessions = new Map<string, Map<string, PersistedChatSessionRecord>>();
  private readonly settings = new Map<string, PersistedSettingsRecord>();
  private readonly quarantine = new Map<string, PersistedSettingsQuarantineRecord[]>();
  private readonly workspaces = new Map<string, Map<string, PersistedWorkspaceSnapshot>>();
  private readonly collabSnapshots = new Map<string, Map<string, PersistedCollabSnapshot>>();

  constructor() {
    this.tenants.set(DEFAULT_TENANT_ID, {
      id: DEFAULT_TENANT_ID,
      name: 'Default Workspace',
      createdAt: new Date().toISOString(),
    });
  }

  public async migrate(): Promise<void> {
    // In-memory store schema requires no external DDL
  }

  public async ensureTenant(tenantId: string, name?: string): Promise<void> {
    const tid = resolveTenantId(tenantId);
    if (!this.tenants.has(tid)) {
      this.tenants.set(tid, {
        id: tid,
        name: name?.trim() || tid,
        createdAt: new Date().toISOString(),
      });
    }
  }

  public async listUsers(tenantId: string): Promise<PersistedUserRecord[]> {
    const tid = resolveTenantId(tenantId);
    const bucket = this.users.get(tid);
    return bucket ? Array.from(bucket.values()).map((r) => ({ ...r })) : [];
  }

  public async getUserById(tenantId: string, userId: string): Promise<PersistedUserRecord | null> {
    const tid = resolveTenantId(tenantId);
    const hit = this.users.get(tid)?.get(userId);
    return hit ? { ...hit } : null;
  }

  public async getUserByUsername(tenantId: string, username: string): Promise<PersistedUserRecord | null> {
    const normalized = username.trim().toLowerCase();
    for (const user of await this.listUsers(tenantId)) {
      if (user.username.toLowerCase() === normalized) {
        return user;
      }
    }
    return null;
  }

  public async upsertUser(record: PersistedUserRecord): Promise<void> {
    const tid = resolveTenantId(record.tenantId);
    await this.ensureTenant(tid);
    let bucket = this.users.get(tid);
    if (!bucket) {
      bucket = new Map();
      this.users.set(tid, bucket);
    }
    const lower = record.username.trim().toLowerCase();
    for (const existing of bucket.values()) {
      if (existing.id !== record.id && existing.username.toLowerCase() === lower) {
        throw new Error('USERNAME_ALREADY_EXISTS');
      }
    }
    bucket.set(record.id, { ...record, tenantId: tid });
  }

  public async deleteUser(tenantId: string, userId: string): Promise<boolean> {
    const tid = resolveTenantId(tenantId);
    return this.users.get(tid)?.delete(userId) ?? false;
  }

  public async listTokens(tenantId: string, userId?: string): Promise<PersistedTokenRecord[]> {
    const tid = resolveTenantId(tenantId);
    const bucket = this.tokens.get(tid);
    if (!bucket) return [];
    const list = Array.from(bucket.values());
    return (userId ? list.filter((t) => t.userId === userId) : list).map((t) => ({ ...t }));
  }

  public async getTokenById(tenantId: string, tokenId: string): Promise<PersistedTokenRecord | null> {
    const tid = resolveTenantId(tenantId);
    const hit = this.tokens.get(tid)?.get(tokenId);
    return hit ? { ...hit } : null;
  }

  public async getTokenByHash(tenantId: string, tokenHash: string): Promise<PersistedTokenRecord | null> {
    const tid = resolveTenantId(tenantId);
    const bucket = this.tokens.get(tid);
    if (!bucket) return null;
    for (const tok of bucket.values()) {
      if (tok.tokenHash === tokenHash) {
        return { ...tok };
      }
    }
    return null;
  }

  public async upsertToken(record: PersistedTokenRecord): Promise<void> {
    const tid = resolveTenantId(record.tenantId);
    await this.ensureTenant(tid);
    let bucket = this.tokens.get(tid);
    if (!bucket) {
      bucket = new Map();
      this.tokens.set(tid, bucket);
    }
    bucket.set(record.id, { ...record, tenantId: tid });
  }

  public async updateTokenRole(tenantId: string, tokenId: string, nextRole: AppRole): Promise<boolean> {
    const tid = resolveTenantId(tenantId);
    const bucket = this.tokens.get(tid);
    const existing = bucket?.get(tokenId);
    if (!bucket || !existing || existing.revokedAt) return false;
    bucket.set(tokenId, { ...existing, role: nextRole });
    return true;
  }

  public async revokeToken(tenantId: string, tokenId: string, revokedAtIso: string): Promise<boolean> {
    const tid = resolveTenantId(tenantId);
    const bucket = this.tokens.get(tid);
    const existing = bucket?.get(tokenId);
    if (!bucket || !existing) return false;
    bucket.set(tokenId, { ...existing, revokedAt: revokedAtIso });
    return true;
  }

  public async revokeTokensForUser(tenantId: string, userId: string, revokedAtIso: string): Promise<number> {
    const tid = resolveTenantId(tenantId);
    const bucket = this.tokens.get(tid);
    if (!bucket) return 0;
    let count = 0;
    for (const [id, rec] of bucket.entries()) {
      if (rec.userId === userId && !rec.revokedAt) {
        bucket.set(id, { ...rec, revokedAt: revokedAtIso });
        count++;
      }
    }
    return count;
  }

  public async rotateToken(
    tenantId: string,
    oldTokenId: string,
    replacement: PersistedTokenRecord,
    revokedAtIso: string,
  ): Promise<boolean> {
    const tid = resolveTenantId(tenantId);
    const bucket = this.tokens.get(tid);
    const existing = bucket?.get(oldTokenId);
    if (!bucket || !existing) return false;
    bucket.set(oldTokenId, { ...existing, revokedAt: revokedAtIso });
    bucket.set(replacement.id, { ...replacement, tenantId: tid });
    return true;
  }

  public async createStreamTicket(record: PersistedStreamTicketRecord): Promise<void> {
    const tid = resolveTenantId(record.tenantId);
    await this.ensureTenant(tid);
    let bucket = this.tickets.get(tid);
    if (!bucket) {
      bucket = new Map();
      this.tickets.set(tid, bucket);
    }
    bucket.set(record.id, { ...record, tenantId: tid });
  }

  public async consumeStreamTicket(
    tenantId: string,
    ticketHash: string,
    channel: StreamTicketChannel,
    resourceId?: string,
    nowIso = new Date().toISOString(),
  ): Promise<PersistedStreamTicketRecord | null> {
    const tid = resolveTenantId(tenantId);
    const bucket = this.tickets.get(tid);
    if (!bucket) return null;
    const nowMs = Date.parse(nowIso);
    for (const [id, rec] of bucket.entries()) {
      if (rec.ticketHash !== ticketHash || rec.channel !== channel) continue;
      if (rec.usedAt) return null;
      if (Date.parse(rec.expiresAt) <= nowMs) return null;
      if (rec.resourceId && resourceId && rec.resourceId !== resourceId) return null;
      const consumed: PersistedStreamTicketRecord = { ...rec, usedAt: nowIso };
      bucket.set(id, consumed);
      return { ...consumed };
    }
    return null;
  }

  public async listChatSessions(tenantId: string): Promise<PersistedChatSessionRecord[]> {
    const tid = resolveTenantId(tenantId);
    const bucket = this.chatSessions.get(tid);
    if (!bucket) return [];
    return Array.from(bucket.values())
      .map((c) => ({ ...c }))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  public async getChatSession(tenantId: string, id: string): Promise<PersistedChatSessionRecord | null> {
    const tid = resolveTenantId(tenantId);
    const hit = this.chatSessions.get(tid)?.get(id);
    return hit ? { ...hit } : null;
  }

  public async upsertChatSession(record: PersistedChatSessionRecord): Promise<void> {
    const tid = resolveTenantId(record.tenantId);
    await this.ensureTenant(tid);
    let bucket = this.chatSessions.get(tid);
    if (!bucket) {
      bucket = new Map();
      this.chatSessions.set(tid, bucket);
    }
    bucket.set(record.id, { ...record, tenantId: tid });
  }

  public async deleteChatSession(tenantId: string, id: string): Promise<boolean> {
    const tid = resolveTenantId(tenantId);
    return this.chatSessions.get(tid)?.delete(id) ?? false;
  }

  public async getSettings(tenantId: string): Promise<PersistedSettingsRecord | null> {
    const tid = resolveTenantId(tenantId);
    const hit = this.settings.get(tid);
    return hit ? { ...hit } : null;
  }

  public async saveSettings(record: PersistedSettingsRecord): Promise<void> {
    const tid = resolveTenantId(record.tenantId);
    await this.ensureTenant(tid);
    this.settings.set(tid, { ...record, tenantId: tid });
  }

  public async quarantineSettings(record: PersistedSettingsQuarantineRecord): Promise<void> {
    const tid = resolveTenantId(record.tenantId);
    await this.ensureTenant(tid);
    const list = this.quarantine.get(tid) ?? [];
    list.push({ ...record, tenantId: tid });
    this.quarantine.set(tid, list);
  }

  public async getQuarantinedSettings(tenantId: string): Promise<PersistedSettingsQuarantineRecord | null> {
    const tid = resolveTenantId(tenantId);
    const list = this.quarantine.get(tid) ?? [];
    for (let i = list.length - 1; i >= 0; i--) {
      const entry = list[i];
      if (entry && !entry.recoveredAt) {
        return { ...entry };
      }
    }
    return null;
  }

  public async markQuarantineRecovered(
    tenantId: string,
    quarantineId: string,
    recoveredAtIso: string,
  ): Promise<boolean> {
    const tid = resolveTenantId(tenantId);
    const list = this.quarantine.get(tid);
    if (!list) return false;
    const idx = list.findIndex((q) => q.id === quarantineId);
    const existing = list[idx];
    if (idx === -1 || !existing) return false;
    list[idx] = { ...existing, recoveredAt: recoveredAtIso };
    return true;
  }

  public async listWorkspaces(tenantId: string): Promise<PersistedWorkspaceSnapshot[]> {
    const tid = resolveTenantId(tenantId);
    const bucket = this.workspaces.get(tid);
    if (!bucket) return [];
    return Array.from(bucket.values()).map((snap) => {
      const migrated = migrateWorkspaceHashesToV2(deepClone(snap.workspace), { tenantId: tid });
      return {
        workspace: migrated.workspace,
        version: snap.version,
        lastMigrationReport: migrated.report,
      };
    });
  }

  public async getWorkspace(
    tenantId: string,
    workspaceId: string,
  ): Promise<PersistedWorkspaceSnapshot | null> {
    const tid = resolveTenantId(tenantId);
    const hit = this.workspaces.get(tid)?.get(workspaceId);
    if (!hit) return null;
    const migrated = migrateWorkspaceHashesToV2(deepClone(hit.workspace), { tenantId: tid });
    return {
      workspace: migrated.workspace,
      version: hit.version,
      lastMigrationReport: migrated.report,
    };
  }

  public async createWorkspace(
    tenantId: string,
    workspace: ArchonWorkspace,
  ): Promise<PersistedWorkspaceSnapshot> {
    const tid = resolveTenantId(tenantId);
    await this.ensureTenant(tid);
    let bucket = this.workspaces.get(tid);
    if (!bucket) {
      bucket = new Map();
      this.workspaces.set(tid, bucket);
    }
    const snap: PersistedWorkspaceSnapshot = {
      workspace: deepClone(workspace),
      version: 1,
    };
    bucket.set(workspace.id, snap);
    return { workspace: deepClone(snap.workspace), version: snap.version };
  }

  public async saveWorkspace(
    tenantId: string,
    workspace: ArchonWorkspace,
    expectedVersion?: number,
  ): Promise<PersistedWorkspaceSnapshot> {
    const tid = resolveTenantId(tenantId);
    await this.ensureTenant(tid);
    let bucket = this.workspaces.get(tid);
    if (!bucket) {
      bucket = new Map();
      this.workspaces.set(tid, bucket);
    }
    const existing = bucket.get(workspace.id);
    const currentVersion = existing?.version ?? 0;
    if (expectedVersion !== undefined && existing && currentVersion !== expectedVersion) {
      throw new Error('WORKSPACE_VERSION_CONFLICT');
    }
    if (expectedVersion !== undefined && !existing && expectedVersion !== 0) {
      throw new Error('WORKSPACE_VERSION_CONFLICT');
    }
    const nextSnap: PersistedWorkspaceSnapshot = {
      workspace: deepClone(workspace),
      version: currentVersion + 1,
    };
    bucket.set(workspace.id, nextSnap);
    return { workspace: deepClone(nextSnap.workspace), version: nextSnap.version };
  }

  public async reconcileExpiredClaims(
    tenantId: string,
    workspaceId?: string,
    nowMs = Date.now(),
  ): Promise<string[]> {
    const tid = resolveTenantId(tenantId);
    const bucket = this.workspaces.get(tid);
    if (!bucket) return [];
    const expiredIds: string[] = [];
    const targets = workspaceId
      ? ([bucket.get(workspaceId)].filter(Boolean) as PersistedWorkspaceSnapshot[])
      : Array.from(bucket.values());
    for (const snap of targets) {
      let modified = false;
      const nextNodes = snap.workspace.nodes.map((node) => {
        if (node.status === 'claimed' && node.claim) {
          const expiresAt = node.claim.expiresAt ?? node.claim.claimedAt + 1_800_000;
          if (nowMs >= expiresAt) {
            expiredIds.push(`${snap.workspace.id}:${node.id}`);
            modified = true;
            const { claim: _dropped, ...withoutClaim } = node;
            void _dropped;
            return { ...withoutClaim, status: 'unproven' as const };
          }
        }
        return node;
      });
      if (modified) {
        bucket.set(snap.workspace.id, {
          workspace: { ...snap.workspace, nodes: nextNodes, updatedAt: nowMs },
          version: snap.version + 1,
        });
      }
    }
    return expiredIds;
  }

  public async appendWorkspaceLedgerEntry(
    tenantId: string,
    workspaceId: string,
    entry: LedgerEntry,
  ): Promise<LedgerEntry> {
    const tid = resolveTenantId(tenantId);
    const bucket = this.workspaces.get(tid);
    const existing = bucket?.get(workspaceId);
    if (!bucket || !existing) {
      throw new Error('WORKSPACE_NOT_FOUND');
    }
    const nextWs: ArchonWorkspace = {
      ...existing.workspace,
      ledger: [...existing.workspace.ledger, deepClone(entry)],
      updatedAt: Math.max(existing.workspace.updatedAt, entry.timestamp),
    };
    bucket.set(workspaceId, { workspace: nextWs, version: existing.version + 1 });
    return deepClone(entry);
  }

  public async getCollabSnapshot(
    tenantId: string,
    workspaceKey: string,
    docId: string,
  ): Promise<PersistedCollabSnapshot | null> {
    const tid = resolveTenantId(tenantId);
    const hit = this.collabSnapshots.get(tid)?.get(`${workspaceKey}::${docId}`);
    return hit ? { ...hit } : null;
  }

  public async upsertCollabSnapshot(snapshot: PersistedCollabSnapshot): Promise<void> {
    const tid = resolveTenantId(snapshot.tenantId);
    await this.ensureTenant(tid);
    let bucket = this.collabSnapshots.get(tid);
    if (!bucket) {
      bucket = new Map();
      this.collabSnapshots.set(tid, bucket);
    }
    bucket.set(`${snapshot.workspaceKey}::${snapshot.docId}`, { ...snapshot, tenantId: tid });
  }

  public async healthcheck(): Promise<PersistenceHealth> {
    return {
      dialect: 'memory',
      ok: true,
      latencyMs: 0,
      tenantCount: this.tenants.size,
      migrationsApplied: 2,
    };
  }

  public async close(): Promise<void> {
    // No external handles to release
  }
}

export function normalizeNodeRowToBlueprintNode(
  node: BlueprintNode,
  claimRow?: {
    userId: string;
    userName: string;
    userColor: string;
    claimedAt: number;
    expiresAt: number;
    agentType: AgentType;
    notes?: string;
  },
): BlueprintNode {
  if (!claimRow) {
    return node;
  }
  const claim: NodeClaim = {
    userId: claimRow.userId,
    userName: claimRow.userName,
    userColor: claimRow.userColor,
    claimedAt: claimRow.claimedAt,
    expiresAt: claimRow.expiresAt,
    agentType: claimRow.agentType,
    ...(claimRow.notes !== undefined ? { notes: claimRow.notes } : {}),
  };
  return {
    ...node,
    status: node.status === 'kernel_verified' ? 'kernel_verified' : 'claimed',
    claim,
  };
}

export function serializeWorkspaceParts(workspace: ArchonWorkspace): {
  nodes: readonly BlueprintNode[];
  edges: readonly BlueprintEdge[];
  roadmap: readonly RoadmapMilestone[];
  collaborators: readonly CollaboratorPresence[];
  ledger: readonly LedgerEntry[];
} {
  return {
    nodes: workspace.nodes,
    edges: workspace.edges,
    roadmap: workspace.roadmap,
    collaborators: workspace.collaborators,
    ledger: workspace.ledger,
  };
}
