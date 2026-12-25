/**
 * PostgreSQL Durable Normalized Workspace DAO (RLS-safe)
 *
 * Every function runs inside a caller-supplied `withTenantTransaction` callback
 * so `SELECT set_config('app.tenant_id', $1, true)` remains strictly bound.
 */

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
  type PersistedWorkspaceSnapshot,
} from './persistence-types';
import type { PgQueryExecutor, PgWorkspaceRow } from './postgres-mappers';

export async function hydratePgWorkspace(
  tx: PgQueryExecutor,
  tid: string,
  row: PgWorkspaceRow,
): Promise<PersistedWorkspaceSnapshot> {
  const nodeRes = await tx.query<{ payload_json: string }>(
    `SELECT payload_json FROM blueprint_nodes
     WHERE tenant_id = $1 AND workspace_id = $2
     ORDER BY sort_order ASC`,
    [tid, row.id],
  );
  const claimRes = await tx.query<{
    node_id: string;
    user_id: string;
    user_name: string;
    user_color: string;
    claimed_at: number | string;
    expires_at: number | string;
    agent_type: AgentType;
    notes: string | null;
  }>(
    `SELECT node_id, user_id, user_name, user_color, claimed_at, expires_at, agent_type, notes
     FROM node_claims
     WHERE tenant_id = $1 AND workspace_id = $2`,
    [tid, row.id],
  );
  const claimMap = new Map(claimRes.rows.map((c) => [c.node_id, c]));

  const nodes: BlueprintNode[] = nodeRes.rows.map((nr) => {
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

  const edgeRes = await tx.query<{
    id: string;
    from_node: string;
    to_node: string;
    role: EdgeRole;
    description: string | null;
  }>(
    `SELECT id, from_node, to_node, role, description FROM blueprint_edges
     WHERE tenant_id = $1 AND workspace_id = $2`,
    [tid, row.id],
  );
  const edges: BlueprintEdge[] = edgeRes.rows.map((er) => ({
    id: er.id,
    from: er.from_node,
    to: er.to_node,
    role: er.role,
    ...(er.description !== null ? { description: er.description } : {}),
  }));

  const roadmapRes = await tx.query<{
    id: string;
    title: string;
    description: string;
    target_node_ids_json: string;
    completed: boolean;
    sort_order: number | string;
  }>(
    `SELECT id, title, description, target_node_ids_json, completed, sort_order
     FROM workspace_roadmap
     WHERE tenant_id = $1 AND workspace_id = $2
     ORDER BY sort_order ASC`,
    [tid, row.id],
  );
  const roadmap: RoadmapMilestone[] = roadmapRes.rows.map((rr) => ({
    id: rr.id,
    title: rr.title,
    description: rr.description,
    targetNodeIds: JSON.parse(rr.target_node_ids_json) as string[],
    completed: Boolean(rr.completed),
    order: Number(rr.sort_order),
  }));

  const collabRes = await tx.query<{
    user_id: string;
    user_name: string;
    user_color: string;
    status: CollaboratorPresence['status'];
    active_node_id: string | null;
    last_seen: number | string;
    client_type: CollaboratorPresence['clientType'];
  }>(
    `SELECT user_id, user_name, user_color, status, active_node_id, last_seen, client_type
     FROM workspace_collaborators
     WHERE tenant_id = $1 AND workspace_id = $2`,
    [tid, row.id],
  );
  const collaborators: CollaboratorPresence[] = collabRes.rows.map((cr) => ({
    userId: cr.user_id,
    userName: cr.user_name,
    userColor: cr.user_color,
    status: cr.status,
    ...(cr.active_node_id ? { activeNodeId: cr.active_node_id } : {}),
    lastSeen: Number(cr.last_seen),
    clientType: cr.client_type,
  }));

  const ledgerRes = await tx.query<{
    seq: number | string;
    id: string;
    timestamp: number | string;
    author_json: string;
    type: LedgerEntryType;
    node_id: string | null;
    payload_json: string;
    prev_hash: string;
    integrity_hash: string;
  }>(
    `SELECT seq, id, timestamp, author_json, type, node_id, payload_json, prev_hash, integrity_hash
     FROM workspace_ledger
     WHERE tenant_id = $1 AND workspace_id = $2
     ORDER BY seq ASC`,
    [tid, row.id],
  );
  const ledger: LedgerEntry[] = ledgerRes.rows.map((lr) => ({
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

  const hydrated: ArchonWorkspace = {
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
  const migrated = migrateWorkspaceHashesToV2(hydrated, { tenantId: tid });
  return {
    workspace: migrated.workspace,
    version: Number(row.version),
    lastMigrationReport: migrated.report,
  };
}

export async function writePgWorkspaceParts(
  tx: PgQueryExecutor,
  tid: string,
  workspace: ArchonWorkspace,
  nextVersion: number,
): Promise<void> {
  await tx.query(
    `INSERT INTO workspaces (
       tenant_id, id, name, description, root_path, toolchain, budget_json, version, created_at, updated_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     ON CONFLICT (tenant_id, id) DO UPDATE SET
       name = EXCLUDED.name,
       description = EXCLUDED.description,
       root_path = EXCLUDED.root_path,
       toolchain = EXCLUDED.toolchain,
       budget_json = EXCLUDED.budget_json,
       version = EXCLUDED.version,
       updated_at = EXCLUDED.updated_at`,
    [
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
    ],
  );

  await tx.query('DELETE FROM blueprint_nodes WHERE tenant_id = $1 AND workspace_id = $2', [
    tid,
    workspace.id,
  ]);
  await tx.query('DELETE FROM node_claims WHERE tenant_id = $1 AND workspace_id = $2', [
    tid,
    workspace.id,
  ]);

  for (let idx = 0; idx < workspace.nodes.length; idx++) {
    const node = workspace.nodes[idx];
    if (!node) continue;
    const { claim, ...nodeWithoutClaim } = node;
    await tx.query(
      `INSERT INTO blueprint_nodes (tenant_id, workspace_id, id, payload_json, sort_order)
       VALUES ($1, $2, $3, $4, $5)`,
      [tid, workspace.id, node.id, JSON.stringify(nodeWithoutClaim), idx],
    );
    if (claim) {
      const expiresAt = claim.expiresAt ?? claim.claimedAt + 1_800_000;
      await tx.query(
        `INSERT INTO node_claims (
           tenant_id, workspace_id, node_id, user_id, user_name, user_color,
           claimed_at, expires_at, agent_type, notes
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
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
        ],
      );
    }
  }

  await tx.query('DELETE FROM blueprint_edges WHERE tenant_id = $1 AND workspace_id = $2', [
    tid,
    workspace.id,
  ]);
  for (const edge of workspace.edges) {
    await tx.query(
      `INSERT INTO blueprint_edges (tenant_id, workspace_id, id, from_node, to_node, role, description)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [tid, workspace.id, edge.id, edge.from, edge.to, edge.role, edge.description ?? null],
    );
  }

  await tx.query('DELETE FROM workspace_roadmap WHERE tenant_id = $1 AND workspace_id = $2', [
    tid,
    workspace.id,
  ]);
  for (const [idx, m] of workspace.roadmap.entries()) {
    await tx.query(
      `INSERT INTO workspace_roadmap (
         tenant_id, workspace_id, id, title, description, target_node_ids_json, completed, sort_order
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        tid,
        workspace.id,
        m.id,
        m.title,
        m.description,
        JSON.stringify(m.targetNodeIds),
        Boolean(m.completed),
        m.order ?? idx,
      ],
    );
  }

  await tx.query('DELETE FROM workspace_collaborators WHERE tenant_id = $1 AND workspace_id = $2', [
    tid,
    workspace.id,
  ]);
  for (const c of workspace.collaborators) {
    await tx.query(
      `INSERT INTO workspace_collaborators (
         tenant_id, workspace_id, user_id, user_name, user_color, status, active_node_id, last_seen, client_type
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        tid,
        workspace.id,
        c.userId,
        c.userName,
        c.userColor,
        c.status,
        c.activeNodeId ?? null,
        c.lastSeen,
        c.clientType,
      ],
    );
  }

  for (const entry of workspace.ledger) {
    await tx.query(
      `INSERT INTO workspace_ledger (
         tenant_id, workspace_id, seq, id, timestamp, author_json, type, node_id, payload_json, prev_hash, integrity_hash
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       ON CONFLICT (tenant_id, workspace_id, seq) DO NOTHING`,
      [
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
      ],
    );
  }
}

export async function listPgWorkspacesInTx(
  tx: PgQueryExecutor,
  tid: string,
): Promise<PersistedWorkspaceSnapshot[]> {
  const res = await tx.query<PgWorkspaceRow>(
    'SELECT * FROM workspaces WHERE tenant_id = $1 ORDER BY created_at ASC',
    [tid],
  );
  const out: PersistedWorkspaceSnapshot[] = [];
  for (const row of res.rows) {
    out.push(await hydratePgWorkspace(tx, tid, row));
  }
  return out;
}

export async function getPgWorkspaceInTx(
  tx: PgQueryExecutor,
  tid: string,
  workspaceId: string,
): Promise<PersistedWorkspaceSnapshot | null> {
  const res = await tx.query<PgWorkspaceRow>(
    'SELECT * FROM workspaces WHERE tenant_id = $1 AND id = $2',
    [tid, workspaceId],
  );
  const row = res.rows[0];
  return row ? hydratePgWorkspace(tx, tid, row) : null;
}

export async function createPgWorkspaceInTx(
  tx: PgQueryExecutor,
  tid: string,
  workspace: ArchonWorkspace,
): Promise<PersistedWorkspaceSnapshot> {
  const check = await tx.query<{ version: number | string }>(
    'SELECT version FROM workspaces WHERE tenant_id = $1 AND id = $2',
    [tid, workspace.id],
  );
  if (check.rows[0]) {
    throw new Error('WORKSPACE_ALREADY_EXISTS');
  }
  await writePgWorkspaceParts(tx, tid, workspace, DEFAULT_WORKSPACE_VERSION_FALLBACK);
  const saved = await tx.query<PgWorkspaceRow>(
    'SELECT * FROM workspaces WHERE tenant_id = $1 AND id = $2',
    [tid, workspace.id],
  );
  if (saved.rows[0]) {
    return hydratePgWorkspace(tx, tid, saved.rows[0]);
  }
  return { workspace, version: DEFAULT_WORKSPACE_VERSION_FALLBACK };
}

export async function savePgWorkspaceInTx(
  tx: PgQueryExecutor,
  tid: string,
  workspace: ArchonWorkspace,
  expectedVersion?: number,
): Promise<PersistedWorkspaceSnapshot> {
  const existing = await tx.query<{ version: number | string }>(
    'SELECT version FROM workspaces WHERE tenant_id = $1 AND id = $2 FOR UPDATE',
    [tid, workspace.id],
  );
  const currentVersion = existing.rows[0] ? Number(existing.rows[0].version) : 0;
  if (expectedVersion !== undefined && currentVersion !== expectedVersion) {
    throw new Error('WORKSPACE_VERSION_CONFLICT');
  }
  const nextVersion = currentVersion + 1;
  await writePgWorkspaceParts(tx, tid, workspace, nextVersion);
  const saved = await tx.query<PgWorkspaceRow>(
    'SELECT * FROM workspaces WHERE tenant_id = $1 AND id = $2',
    [tid, workspace.id],
  );
  if (saved.rows[0]) {
    return hydratePgWorkspace(tx, tid, saved.rows[0]);
  }
  return { workspace, version: nextVersion };
}

export async function reconcilePgExpiredClaimsInTx(
  tx: PgQueryExecutor,
  tid: string,
  workspaceId?: string,
  nowMs = Date.now(),
): Promise<string[]> {
  const rowsRes = workspaceId
    ? await tx.query<{ workspace_id: string; node_id: string; payload_json: string }>(
        `SELECT nc.workspace_id, nc.node_id, bn.payload_json
         FROM node_claims nc
         JOIN blueprint_nodes bn
           ON bn.tenant_id = nc.tenant_id AND bn.workspace_id = nc.workspace_id AND bn.id = nc.node_id
         WHERE nc.tenant_id = $1 AND nc.workspace_id = $2 AND nc.expires_at <= $3`,
        [tid, workspaceId, nowMs],
      )
    : await tx.query<{ workspace_id: string; node_id: string; payload_json: string }>(
        `SELECT nc.workspace_id, nc.node_id, bn.payload_json
         FROM node_claims nc
         JOIN blueprint_nodes bn
           ON bn.tenant_id = nc.tenant_id AND bn.workspace_id = nc.workspace_id AND bn.id = nc.node_id
         WHERE nc.tenant_id = $1 AND nc.expires_at <= $2`,
        [tid, nowMs],
      );

  const expired: string[] = [];
  const touched = new Set<string>();
  for (const r of rowsRes.rows) {
    expired.push(`${r.workspace_id}:${r.node_id}`);
    touched.add(r.workspace_id);
    const nodeObj = JSON.parse(r.payload_json) as BlueprintNode;
    const resetNode: BlueprintNode = {
      ...nodeObj,
      status: nodeObj.status === 'kernel_verified' ? 'kernel_verified' : 'unproven',
    };
    await tx.query(
      'UPDATE blueprint_nodes SET payload_json = $1 WHERE tenant_id = $2 AND workspace_id = $3 AND id = $4',
      [JSON.stringify(resetNode), tid, r.workspace_id, r.node_id],
    );
    await tx.query(
      'DELETE FROM node_claims WHERE tenant_id = $1 AND workspace_id = $2 AND node_id = $3',
      [tid, r.workspace_id, r.node_id],
    );
  }

  for (const wsId of touched) {
    await tx.query(
      'UPDATE workspaces SET updated_at = $1, version = version + 1 WHERE tenant_id = $2 AND id = $3',
      [nowMs, tid, wsId],
    );
  }
  return expired;
}

export async function appendPgWorkspaceLedgerEntryInTx(
  tx: PgQueryExecutor,
  tid: string,
  workspaceId: string,
  entry: LedgerEntry,
): Promise<LedgerEntry> {
  const wsRes = await tx.query<{ id: string }>(
    'SELECT id FROM workspaces WHERE tenant_id = $1 AND id = $2 FOR UPDATE',
    [tid, workspaceId],
  );
  if (!wsRes.rows[0]) {
    throw new Error('WORKSPACE_NOT_FOUND');
  }
  await tx.query(
    `INSERT INTO workspace_ledger (
       tenant_id, workspace_id, seq, id, timestamp, author_json, type, node_id, payload_json, prev_hash, integrity_hash
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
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
    ],
  );
  await tx.query(
    'UPDATE workspaces SET updated_at = $1, version = version + 1 WHERE tenant_id = $2 AND id = $3',
    [entry.timestamp, tid, workspaceId],
  );
  return entry;
}
