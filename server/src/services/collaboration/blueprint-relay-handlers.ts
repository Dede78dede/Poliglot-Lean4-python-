import type { WebSocket } from 'ws';
import type { WorkspaceStore } from './workspace-store';
import type { AgentType, CollaboratorPresence } from '../../../../shared/types/blueprint';
import { randomId } from '../../../../shared/utils/csprng';

const MAX_CLIENTS_PER_ROOM = 100;

const VALID_AGENT_TYPES: readonly AgentType[] = [
  'human',
  'claude',
  'leanstral',
  'axle',
  'heuristic',
  'pyfixer',
];

function parseAgentType(raw: unknown): AgentType {
  return typeof raw === 'string' && (VALID_AGENT_TYPES as readonly string[]).includes(raw)
    ? (raw as AgentType)
    : 'human';
}

export interface RelayClientConnection {
  readonly ws: WebSocket;
  workspaceId?: string;
  userId?: string;
  userName?: string;
  userColor?: string;
  lastHeartbeat: number;
}

export interface RelayMessageInput {
  readonly type: string;
  readonly workspaceId?: string | undefined;
  readonly payload: Record<string, unknown>;
  readonly requestId?: string | undefined;
}

export interface RelayHandlerContext {
  readonly store: WorkspaceStore;
  readonly roomClients: Map<string, Set<RelayClientConnection>>;
  readonly broadcastToRoom: (
    workspaceId: string,
    message: Record<string, unknown>,
    excludeConn?: RelayClientConnection,
  ) => void;
}

function handleJoinWorkspace(
  conn: RelayClientConnection,
  workspaceId: string,
  payload: Record<string, unknown>,
  requestId: string | undefined,
  ctx: RelayHandlerContext,
): void {
  let room = ctx.roomClients.get(workspaceId);
  if (!room) {
    room = new Set();
    ctx.roomClients.set(workspaceId, room);
  }
  if (!room.has(conn) && room.size >= MAX_CLIENTS_PER_ROOM) {
    conn.ws.send(JSON.stringify({ type: 'error', error: 'ROOM_CAPACITY_EXCEEDED', requestId }));
    return;
  }

  const userId = String(payload.userId || randomId('user', 5));
  const userName = String(payload.userName || 'Mathematician');
  const userColor = String(payload.userColor || '#3b82f6');
  const sinceSeq = Number(payload.sinceSeq || 0);

  conn.workspaceId = workspaceId;
  conn.userId = userId;
  conn.userName = userName;
  conn.userColor = userColor;
  room.add(conn);

  const presence: CollaboratorPresence = {
    userId,
    userName,
    userColor,
    status: 'active',
    lastSeen: Date.now(),
    clientType: 'browser',
  };
  ctx.store.updatePresence(workspaceId, presence);

  const workspace = ctx.store.getWorkspace(workspaceId);
  const presences = ctx.store.getPresences(workspaceId);
  const deltaLedger = sinceSeq > 0 ? ctx.store.getLedgerSync(workspaceId, sinceSeq) : null;

  conn.ws.send(
    JSON.stringify({
      type: 'workspace_snapshot',
      workspaceId,
      requestId,
      workspace,
      presences,
      deltaLedger,
    }),
  );

  ctx.broadcastToRoom(
    workspaceId,
    { type: 'presence_joined', workspaceId, presence, presences },
    conn,
  );
}

function handleCursorMove(
  conn: RelayClientConnection,
  workspaceId: string,
  payload: Record<string, unknown>,
  ctx: RelayHandlerContext,
): void {
  if (!conn.userId) return;
  const activeNodeId = payload.activeNodeId ? String(payload.activeNodeId) : undefined;
  const presence: CollaboratorPresence = {
    userId: conn.userId,
    userName: conn.userName || 'Mathematician',
    userColor: conn.userColor || '#3b82f6',
    status: 'active',
    activeNodeId,
    lastSeen: Date.now(),
    clientType: 'browser',
  };
  ctx.store.updatePresence(workspaceId, presence);
  ctx.broadcastToRoom(workspaceId, { type: 'presence_cursor', workspaceId, presence }, conn);
}

function handleClaimNode(
  conn: RelayClientConnection,
  workspaceId: string,
  payload: Record<string, unknown>,
  requestId: string | undefined,
  ctx: RelayHandlerContext,
): void {
  const nodeId = String(payload.nodeId);
  const agentType = parseAgentType(payload.agentType);
  const notes = payload.notes ? String(payload.notes) : undefined;

  const result = ctx.store.claimNode(
    workspaceId,
    nodeId,
    {
      id: conn.userId || 'anonymous',
      name: conn.userName || 'Mathematician',
      color: conn.userColor || '#3b82f6',
    },
    agentType,
    notes,
  );

  if (result.success && result.node) {
    ctx.broadcastToRoom(workspaceId, {
      type: 'node_claimed',
      workspaceId,
      node: result.node,
      claim: result.node.claim,
    });
  } else {
    conn.ws.send(
      JSON.stringify({
        type: 'claim_rejected',
        workspaceId,
        requestId,
        code: result.code,
        message: result.message,
      }),
    );
  }
}

async function handleVerifyNode(
  conn: RelayClientConnection,
  workspaceId: string,
  payload: Record<string, unknown>,
  requestId: string | undefined,
  ctx: RelayHandlerContext,
): Promise<void> {
  const nodeId = String(payload.nodeId);
  const proofCode = payload.proofCode ? String(payload.proofCode) : undefined;

  const result = await ctx.store.verifyNode(workspaceId, nodeId, proofCode, {
    id: conn.userId || 'verifier',
    name: conn.userName || 'Lean 4 Kernel',
  });

  if (result.success && result.node) {
    ctx.broadcastToRoom(workspaceId, {
      type: 'node_verified',
      workspaceId,
      node: result.node,
      certificate: result.certificate,
    });
  } else {
    conn.ws.send(
      JSON.stringify({
        type: 'verification_failed',
        workspaceId,
        requestId,
        code: result.code,
        message: result.message,
      }),
    );
  }
}

function handleChatMessage(
  conn: RelayClientConnection,
  workspaceId: string,
  payload: Record<string, unknown>,
  ctx: RelayHandlerContext,
): void {
  const text = String(payload.text || '').trim();
  const nodeId = payload.nodeId ? String(payload.nodeId) : undefined;
  if (!text) return;

  ctx.broadcastToRoom(workspaceId, {
    type: 'chat_message',
    workspaceId,
    message: {
      id: `msg-${Date.now().toString(36)}`,
      timestamp: Date.now(),
      author: {
        id: conn.userId || 'anon',
        name: conn.userName || 'Mathematician',
        color: conn.userColor || '#3b82f6',
      },
      text,
      nodeId,
    },
  });
}

export async function dispatchRelayMessage(
  conn: RelayClientConnection,
  msg: RelayMessageInput,
  ctx: RelayHandlerContext,
): Promise<void> {
  conn.lastHeartbeat = Date.now();
  const { type, workspaceId, payload, requestId } = msg;

  if (!workspaceId) {
    conn.ws.send(JSON.stringify({ type: 'error', error: 'MISSING_WORKSPACE_ID', requestId }));
    return;
  }

  switch (type) {
    case 'join_workspace':
      handleJoinWorkspace(conn, workspaceId, payload, requestId, ctx);
      return;
    case 'cursor_move':
      handleCursorMove(conn, workspaceId, payload, ctx);
      return;
    case 'claim_node':
      handleClaimNode(conn, workspaceId, payload, requestId, ctx);
      return;
    case 'release_node': {
      const nodeId = String(payload.nodeId);
      const result = ctx.store.releaseNode(workspaceId, nodeId, conn.userId || 'anonymous');
      if (result.success && result.node) {
        ctx.broadcastToRoom(workspaceId, { type: 'node_released', workspaceId, node: result.node });
      }
      return;
    }
    case 'verify_node':
      await handleVerifyNode(conn, workspaceId, payload, requestId, ctx);
      return;
    case 'chat_message':
      handleChatMessage(conn, workspaceId, payload, ctx);
      return;
    case 'sync_ledger': {
      const sinceSeq = Number(payload.sinceSeq || 0);
      const delta = ctx.store.getLedgerSync(workspaceId, sinceSeq);
      conn.ws.send(JSON.stringify({ type: 'ledger_sync_result', workspaceId, requestId, delta }));
      return;
    }
    default:
      conn.ws.send(JSON.stringify({ type: 'warning', message: `Unknown action: ${type}` }));
  }
}
