/**
 * SQLite Durable Normalized Workspace DAO
 *
 * Extracted from `sqlite-persistence.ts` to keep persistence adapters cohesive
 * while preserving exact transactional boundaries and tenant scoping (`WHERE tenant_id = ?`).
 */

import type { DatabaseSync as SqliteDatabaseSync, SQLInputValue } from 'node:sqlite';
import type {
  AgentType,
  ArchonWorkspace,
  BlueprintEdge,
  BlueprintNode,
  CollaboratorPresence,
  EdgeRole,
  LedgerEntry,
  LedgerEntryType,
  RoadmapMilestone,
} from '../../../shared/types/blueprint';
import { migrateWorkspaceHashesToV2 } from '../../../shared/collaboration/hash-migration';
import {
  DEFAULT_WORKSPACE_VERSION_FALLBACK,
  normalizeNodeRowToBlueprintNode,
  resolveTenantId,
  type PersistedWorkspaceSnapshot,
} from './persistence-types';
import type { SqliteWorkspaceRow } from './sqlite-schema';

export interface SqliteDbContext {
  readonly db: SqliteDatabaseSync;
  queryRow<T>(sql: string, ...params: readonly SQLInputValue[]): T | undefined;
  queryRows<T>(sql: string, ...params: readonly SQLInputValue[]): T[];
  withTransaction<T>(fn: () => T): T;
  ensureTenantInternal(tenantId: string, name?: string): string;
}

export function hydrateSqliteWorkspaceRow(
  ctx: SqliteDbContext,
  tid: string,
  row: SqliteWorkspaceRow,
): PersistedWorkspaceSnapshot {
  const nodeRows = ctx.queryRows<{ payload_json: string }>(
    `SELECT payload_json FROM blueprint_nodes
     WHERE tenant_id = ? AND workspace_id = ?
     ORDER BY sort_order ASC`,
    tid,
    row.id,
  );

  const claimRows = ctx.queryRows<{
    node_id: string;
    user_id: string;
    user_name: string;
    user_color: string;
    claimed_at: number;
    expires_at: number;
    agent_type: AgentType;
    notes: string | null;
  }>(
    `SELECT node_id, user_id, user_name, user_color, claimed_at, expires_at, agent_type, notes
     FROM node_claims
     WHERE tenant_id = ? AND workspace_id = ?`,
    tid,
    row.id,
  );
  const claimMap = new Map(claimRows.map((c) => [c.node_id, c]));

  const nodes: BlueprintNode[] = nodeRows.map((nr) => {
    const parsed = JSON.parse(nr.payload_json) as BlueprintNode;
    const claimRow = claimMap.get(parsed.id);
    if (!claimRow) {
      const { claim: _dropped, ...withoutClaim } = parsed;
      void _dropped;
      return withoutClaim;
    }
    return normalizeNodeRowToBlueprintNode(parsed, {
      userId: claimRow.user_id,
      userName: claimRow.user_name,
      userColor: claimRow.user_color,
      claimedAt: Number(claimRow.claimed_at),
      expiresAt: Number(claimRow.expires_at),
      agentType: claimRow.agent_type,
      ...(claimRow.notes !== null ? { notes: claimRow.notes } : {}),
    });
  });

  const edgeRows = ctx.queryRows<{
    id: string;
    from_node: string;
    to_node: string;
    role: EdgeRole;
    description: string | null;
  }>(
    `SELECT id, from_node, to_node, role, description FROM blueprint_edges
     WHERE tenant_id = ? AND workspace_id = ?`,
    tid,
    row.id,
  );
  const edges: BlueprintEdge[] = edgeRows.map((er) => ({
    id: er.id,
    from: er.from_node,
    to: er.to_node,
    role: er.role,
    ...(er.description !== null ? { description: er.description } : {}),
  }));

  const roadmapRows = ctx.queryRows<{
    id: string;
    title: string;
    description: string;
    target_node_ids_json: string;
    completed: number;
    sort_order: number;
  }>(
    `SELECT id, title, description, target_node_ids_json, completed, sort_order
     FROM workspace_roadmap
     WHERE tenant_id = ? AND workspace_id = ?
     ORDER BY sort_order ASC`,
    tid,
    row.id,
  );
  const roadmap: RoadmapMilestone[] = roadmapRows.map((rr) => ({
    id: rr.id,
    title: rr.title,
    description: rr.description,
    targetNodeIds: JSON.parse(rr.target_node_ids_json) as string[],
    completed: Boolean(rr.completed),
    order: Number(rr.sort_order),
  }));

  const collabRows = ctx.queryRows<{
    user_id: string;
    user_name: string;
    user_color: string;
    status: CollaboratorPresence['status'];
    active_node_id: string | null;
    last_seen: number;
    client_type: CollaboratorPresence['clientType'];
  }>(
    `SELECT user_id, user_name, user_color, status, active_node_id, last_seen, client_type
     FROM workspace_collaborators
     WHERE tenant_id = ? AND workspace_id = ?`,
    tid,
    row.id,
  );
  const collaborators: CollaboratorPresence[] = collabRows.map((cr) => ({
    userId: cr.user_id,
    userName: cr.user_name,
    userColor: cr.user_color,
    status: cr.status,
    ...(cr.active_node_id ? { activeNodeId: cr.active_node_id } : {}),
    lastSeen: Number(cr.last_seen),
    clientType: cr.client_type,
  }));

  const ledgerRows = ctx.queryRows<{
    seq: number;
    id: string;
    timestamp: number;
    author_json: string;
    type: LedgerEntryType;
    node_id: string | null;
    payload_json: string;
    prev_hash: string;
    integrity_hash: string;
  }>(
    `SELECT seq, id, timestamp, author_json, type, node_id, payload_json, prev_hash, integrity_hash
     FROM workspace_ledger
     WHERE tenant_id = ? AND workspace_id = ?
     ORDER BY seq ASC`,
    tid,
    row.id,
  );
  const ledger: LedgerEntry[] = ledgerRows.map((lr) => ({
    seq: Number(lr.seq),
    id: lr.id,
    timestamp: Number(lr.timestamp),
    author: JSON.parse(lr.author_json) as LedgerEntry['author'],
    type: lr.type,
    ...(lr.node_id ? { nodeId: lr.node_id } : {}),
    payload: JSON.parse(lr.payload_json) as Record<string, unknown>,
    prevHash: lr.prev_hash,
    integrityHash: lr.integrity_hash,
  }));

  const workspace: ArchonWorkspace = {
    id: row.id,
    name: row.name,
    description: row.description,
    rootPath: row.root_path,
    toolchain: row.toolchain,
    budget: JSON.parse(row.budget_json) as ArchonWorkspace['budget'],
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    nodes,
    edges,
    roadmap,
    collaborators,
    ledger,
  };

  const migrated = migrateWorkspaceHashesToV2(workspace, { tenantId: tid });
  return {
    workspace: migrated.workspace,
    version: Number(row.version),
    lastMigrationReport: migrated.report,
  };
}

export function writeSqliteWorkspaceParts(
  ctx: SqliteDbContext,
  tid: string,
  workspace: ArchonWorkspace,
  nextVersion: number,
): void {
  const { db } = ctx;
  db.prepare(
    `INSERT INTO workspaces (
       tenant_id, id, name, description, root_path, toolchain, budget_json, version, created_at, updated_at
     )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (tenant_id, id) DO UPDATE SET
       name = excluded.name,
       description = excluded.description,
       root_path = excluded.root_path,
       toolchain = excluded.toolchain,
       budget_json = excluded.budget_json,
       version = excluded.version,
       updated_at = excluded.updated_at`,
  ).run(
    tid,
    workspace.id,
    workspace.name,
    workspace.description,
    workspace.rootPath,
    workspace.toolchain,
    JSON.stringify(workspace.budget),
    nextVersion,
    workspace.createdAt,
    workspace.updatedAt,
  );

  db.prepare('DELETE FROM blueprint_nodes WHERE tenant_id = ? AND workspace_id = ?').run(tid, workspace.id);
  db.prepare('DELETE FROM node_claims WHERE tenant_id = ? AND workspace_id = ?').run(tid, workspace.id);

  const insertNodeStmt = db.prepare(
    `INSERT INTO blueprint_nodes (tenant_id, workspace_id, id, payload_json, sort_order)
     VALUES (?, ?, ?, ?, ?)`,
  );
  const insertClaimStmt = db.prepare(
    `INSERT INTO node_claims (
       tenant_id, workspace_id, node_id, user_id, user_name, user_color,
       claimed_at, expires_at, agent_type, notes
     )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  workspace.nodes.forEach((node, idx) => {
    const { claim, ...nodeWithoutClaim } = node;
    insertNodeStmt.run(tid, workspace.id, node.id, JSON.stringify(nodeWithoutClaim), idx);
    if (claim) {
      const expiresAt = claim.expiresAt ?? claim.claimedAt + 1_800_000;
      insertClaimStmt.run(
        tid,
        workspace.id,
        node.id,
        claim.userId,
        claim.userName,
        claim.userColor,
        claim.claimedAt,
        expiresAt,
        claim.agentType,
        claim.notes ?? null,
      );
    }
  });

  db.prepare('DELETE FROM blueprint_edges WHERE tenant_id = ? AND workspace_id = ?').run(tid, workspace.id);
  const insertEdgeStmt = db.prepare(
    `INSERT INTO blueprint_edges (tenant_id, workspace_id, id, from_node, to_node, role, description)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const edge of workspace.edges) {
    insertEdgeStmt.run(tid, workspace.id, edge.id, edge.from, edge.to, edge.role, edge.description ?? null);
  }

  db.prepare('DELETE FROM workspace_roadmap WHERE tenant_id = ? AND workspace_id = ?').run(tid, workspace.id);
  const insertRoadmapStmt = db.prepare(
    `INSERT INTO workspace_roadmap (
       tenant_id, workspace_id, id, title, description, target_node_ids_json, completed, sort_order
     )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const [idx, m] of workspace.roadmap.entries()) {
    insertRoadmapStmt.run(
      tid,
      workspace.id,
      m.id,
      m.title,
      m.description,
      JSON.stringify(m.targetNodeIds),
      m.completed ? 1 : 0,
      m.order ?? idx,
    );
  }

  db.prepare('DELETE FROM workspace_collaborators WHERE tenant_id = ? AND workspace_id = ?').run(
    tid,
    workspace.id,
  );
  const insertCollabStmt = db.prepare(
    `INSERT INTO workspace_collaborators (
       tenant_id, workspace_id, user_id, user_name, user_color, status, active_node_id, last_seen, client_type
     )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const c of workspace.collaborators) {
    insertCollabStmt.run(
      tid,
      workspace.id,
      c.userId,
      c.userName,
      c.userColor,
      c.status,
      c.activeNodeId ?? null,
      c.lastSeen,
      c.clientType,
    );
  }

  const insertLedgerStmt = db.prepare(
    `INSERT INTO workspace_ledger (
       tenant_id, workspace_id, seq, id, timestamp, author_json, type, node_id, payload_json, prev_hash, integrity_hash
     )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (tenant_id, workspace_id, seq) DO NOTHING`,
  );
  for (const entry of workspace.ledger) {
    insertLedgerStmt.run(
      tid,
      workspace.id,
      entry.seq,
      entry.id,
      entry.timestamp,
      JSON.stringify(entry.author),
      entry.type,
      entry.nodeId ?? null,
      JSON.stringify(entry.payload),
      entry.prevHash,
      entry.integrityHash,
    );
  }
}

export function listSqliteWorkspaces(
  ctx: SqliteDbContext,
  tenantId: string,
): PersistedWorkspaceSnapshot[] {
  const tid = resolveTenantId(tenantId);
  const rows = ctx.queryRows<SqliteWorkspaceRow>(
    'SELECT * FROM workspaces WHERE tenant_id = ? ORDER BY created_at ASC',
    tid,
  );
  return rows.map((row) => hydrateSqliteWorkspaceRow(ctx, tid, row));
}

export function getSqliteWorkspace(
  ctx: SqliteDbContext,
  tenantId: string,
  workspaceId: string,
): PersistedWorkspaceSnapshot | null {
  const tid = resolveTenantId(tenantId);
  const row = ctx.queryRow<SqliteWorkspaceRow>(
    'SELECT * FROM workspaces WHERE tenant_id = ? AND id = ?',
    tid,
    workspaceId,
  );
  return row ? hydrateSqliteWorkspaceRow(ctx, tid, row) : null;
}

export function createSqliteWorkspace(
  ctx: SqliteDbContext,
  tenantId: string,
  workspace: ArchonWorkspace,
): PersistedWorkspaceSnapshot {
  const tid = ctx.ensureTenantInternal(tenantId);
  return ctx.withTransaction(() => {
    const existing = ctx.queryRow<{ version: number }>(
      'SELECT version FROM workspaces WHERE tenant_id = ? AND id = ?',
      tid,
      workspace.id,
    );
    if (existing) {
      throw new Error('WORKSPACE_ALREADY_EXISTS');
    }
    writeSqliteWorkspaceParts(ctx, tid, workspace, DEFAULT_WORKSPACE_VERSION_FALLBACK);
    const row = ctx.queryRow<SqliteWorkspaceRow>(
      'SELECT * FROM workspaces WHERE tenant_id = ? AND id = ?',
      tid,
      workspace.id,
    );
    if (!row) {
      throw new Error('WORKSPACE_CREATION_FAILED');
    }
    return hydrateSqliteWorkspaceRow(ctx, tid, row);
  });
}

export function saveSqliteWorkspace(
  ctx: SqliteDbContext,
  tenantId: string,
  workspace: ArchonWorkspace,
  expectedVersion?: number,
): PersistedWorkspaceSnapshot {
  const tid = ctx.ensureTenantInternal(tenantId);
  return ctx.withTransaction(() => {
    const existing = ctx.queryRow<{ version: number }>(
      'SELECT version FROM workspaces WHERE tenant_id = ? AND id = ?',
      tid,
      workspace.id,
    );
    const currentVersion = existing ? Number(existing.version) : 0;
    if (expectedVersion !== undefined && currentVersion !== expectedVersion) {
      throw new Error('WORKSPACE_VERSION_CONFLICT');
    }
    const nextVersion = currentVersion + 1;
    writeSqliteWorkspaceParts(ctx, tid, workspace, nextVersion);
    const row = ctx.queryRow<SqliteWorkspaceRow>(
      'SELECT * FROM workspaces WHERE tenant_id = ? AND id = ?',
      tid,
      workspace.id,
    );
    if (!row) {
      throw new Error('WORKSPACE_SAVE_FAILED');
    }
    return hydrateSqliteWorkspaceRow(ctx, tid, row);
  });
}

export function reconcileSqliteExpiredClaims(
  ctx: SqliteDbContext,
  tenantId: string,
  workspaceId?: string,
  nowMs = Date.now(),
): string[] {
  const tid = resolveTenantId(tenantId);
  return ctx.withTransaction(() => {
    type ExpiredClaimRow = {
      workspace_id: string;
      node_id: string;
      payload_json: string;
    };
    const rows = workspaceId
      ? ctx.queryRows<ExpiredClaimRow>(
          `SELECT nc.workspace_id, nc.node_id, bn.payload_json
           FROM node_claims nc
           JOIN blueprint_nodes bn
             ON bn.tenant_id = nc.tenant_id AND bn.workspace_id = nc.workspace_id AND bn.id = nc.node_id
           WHERE nc.tenant_id = ? AND nc.workspace_id = ? AND nc.expires_at <= ?`,
          tid,
          workspaceId,
          nowMs,
        )
      : ctx.queryRows<ExpiredClaimRow>(
          `SELECT nc.workspace_id, nc.node_id, bn.payload_json
           FROM node_claims nc
           JOIN blueprint_nodes bn
             ON bn.tenant_id = nc.tenant_id AND bn.workspace_id = nc.workspace_id AND bn.id = nc.node_id
           WHERE nc.tenant_id = ? AND nc.expires_at <= ?`,
          tid,
          nowMs,
        );

    const expired: string[] = [];
    const touchedWs = new Set<string>();
    for (const r of rows) {
      expired.push(`${r.workspace_id}:${r.node_id}`);
      touchedWs.add(r.workspace_id);
      const nodeObj = JSON.parse(r.payload_json) as BlueprintNode;
      const resetNode: BlueprintNode = {
        ...nodeObj,
        status: nodeObj.status === 'kernel_verified' ? 'kernel_verified' : 'unproven',
      };
      ctx.db
        .prepare('UPDATE blueprint_nodes SET payload_json = ? WHERE tenant_id = ? AND workspace_id = ? AND id = ?')
        .run(JSON.stringify(resetNode), tid, r.workspace_id, r.node_id);
      ctx.db
        .prepare('DELETE FROM node_claims WHERE tenant_id = ? AND workspace_id = ? AND node_id = ?')
        .run(tid, r.workspace_id, r.node_id);
    }

    for (const wsId of touchedWs) {
      ctx.db
        .prepare('UPDATE workspaces SET updated_at = ?, version = version + 1 WHERE tenant_id = ? AND id = ?')
        .run(nowMs, tid, wsId);
    }
    return expired;
  });
}

export function appendSqliteWorkspaceLedgerEntry(
  ctx: SqliteDbContext,
  tenantId: string,
  workspaceId: string,
  entry: LedgerEntry,
): LedgerEntry {
  const tid = resolveTenantId(tenantId);
  return ctx.withTransaction(() => {
    const ws = ctx.db
      .prepare('SELECT id FROM workspaces WHERE tenant_id = ? AND id = ?')
      .get(tid, workspaceId) as { id: string } | undefined;
    if (!ws) {
      throw new Error('WORKSPACE_NOT_FOUND');
    }
    ctx.db
      .prepare(
        `INSERT INTO workspace_ledger (
           tenant_id, workspace_id, seq, id, timestamp, author_json, type, node_id, payload_json, prev_hash, integrity_hash
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        tid,
        workspaceId,
        entry.seq,
        entry.id,
        entry.timestamp,
        JSON.stringify(entry.author),
        entry.type,
        entry.nodeId ?? null,
        JSON.stringify(entry.payload),
        entry.prevHash,
        entry.integrityHash,
      );
    ctx.db
      .prepare('UPDATE workspaces SET updated_at = ?, version = version + 1 WHERE tenant_id = ? AND id = ?')
      .run(entry.timestamp, tid, workspaceId);
    return entry;
  });
}
