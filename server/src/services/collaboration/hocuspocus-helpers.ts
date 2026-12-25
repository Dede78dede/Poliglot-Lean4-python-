/**
 * Shared types, security guards, snapshot persistence, and Yjs protocol helpers
 * for `HocuspocusServer`.
 */

import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type http from 'node:http';
import type { Duplex } from 'node:stream';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import { WebSocketServer, type WebSocket, type RawData } from 'ws';
import { BridgeError } from '../../../../shared/errors/bridge-error';
import { createLogger } from '../../../../shared/logging/logger';
import { WS_CLOSE_CODES } from '../../../../shared/types/verification-ui';
import { APP_ROLES, type AppRole } from '../../../../shared/auth/roles';
import {
  DEFAULT_TENANT_ID,
  TENANT_ID_REGEX,
  type PersistedStreamTicketRecord,
  type PersistenceStore,
} from '../../persistence/persistence-types';
import type { TokenVault } from '../auth/token-vault';

const logger = createLogger('hocuspocus-server');

export const MESSAGE_SYNC = 0;
export const MESSAGE_AWARENESS = 1;
export const MAX_FRAME_BYTES = 64 * 1024;
export const DEFAULT_RATE_LIMIT_PER_SEC = 120;
export const TICKET_PREFIX = 'pgtk.';
export const DEFAULT_DEV_ORIGINS: readonly string[] = [
  'http://localhost:3000',
  'http://127.0.0.1:3000',
];

export interface HocuspocusAuthConfig {
  readonly allowedOrigins?: readonly string[];
  readonly persistence?: PersistenceStore;
  readonly tokenVault?: TokenVault;
  readonly defaultTenantId?: string;
  readonly authorizeRoomAccess?: (ctx: {
    readonly tenantId: string;
    readonly userId: string;
    readonly role: AppRole;
    readonly docId: string;
  }) => boolean | Promise<boolean>;
}

export interface CollabPeerInfo {
  userId: string;
  role?: AppRole;
  cursor?: { line: number; ch: number };
}

export type RoomRecoverySource =
  | 'loaded_from_database'
  | 'loaded_from_verified_local_snapshot'
  | 'initialized_empty'
  | 'recovery_failed';

export interface CollabPersistenceMetrics {
  readonly pendingFlushes: number;
  readonly completedFlushes: number;
  readonly failedFlushes: number;
  readonly conflicts: number;
  readonly corruptSnapshots: number;
  readonly recoveryCounts: Readonly<Record<RoomRecoverySource, number>>;
}

export interface CollabDocumentState {
  readonly tenantId: string;
  readonly docId: string;
  readonly workspacePath: string;
  readonly content: string;
  readonly version: number;
  readonly updateCount: number;
  readonly peers: Map<string, CollabPeerInfo>;
  readonly lastSnapshotAt?: number;
  readonly recoverySource?: RoomRecoverySource;
}

export interface ConnectionIdentity {
  readonly tenantId: string;
  readonly userId: string;
  readonly role: AppRole;
}

export interface InternalRoom {
  readonly key: string;
  readonly tenantId: string;
  readonly workspacePath: string;
  readonly docId: string;
  readonly ydoc: Y.Doc;
  readonly ytext: Y.Text;
  readonly awareness: awarenessProtocol.Awareness;
  readonly peers: Map<string, CollabPeerInfo>;
  readonly conns: Map<WebSocket, Set<number>>;
  readonly connIdentity: Map<WebSocket, ConnectionIdentity>;
  version: number;
  lastPersistedVersion: number;
  updateCount: number;
  lastSnapshotAt?: number;
  recoverySource: RoomRecoverySource;
  hydratedFromDb: boolean;
  flushChain: Promise<void>;
}

export function normalizeOrigin(origin: string): string {
  return origin.trim().replace(/\/+$/, '');
}

export function resolveAllowedOrigins(explicitOrigins?: readonly string[]): readonly string[] {
  const isProd = process.env['NODE_ENV'] === 'production';
  const rawList =
    explicitOrigins !== undefined
      ? [...explicitOrigins]
      : (process.env['CORS_ORIGINS'] ?? '')
          .split(',')
          .map((item) => item.trim())
          .filter((item) => item.length > 0);

  if (rawList.length === 0) {
    return isProd ? [] : [...DEFAULT_DEV_ORIGINS];
  }

  const normalized = rawList.map(normalizeOrigin).filter((item) => item.length > 0);
  if (isProd) {
    const filtered = normalized.filter((item) => item !== '*');
    if (filtered.length !== normalized.length) {
      logger.warn('Rejected wildcard "*" entry in collaboration Origin allowlist in production mode');
    }
    return filtered;
  }
  return normalized;
}

export function writeAtomicFileSync(
  targetPath: string,
  data: string | Buffer,
  mode = 0o600,
): void {
  const resolved = path.resolve(targetPath);
  const dir = path.dirname(resolved);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${resolved}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`;
  try {
    if (typeof data === 'string') {
      fs.writeFileSync(tmpPath, data, { encoding: 'utf8', mode });
    } else {
      fs.writeFileSync(tmpPath, data, { mode });
    }
    fs.renameSync(tmpPath, resolved);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      logger.warn(`Failed to clean up temporary snapshot file ${tmpPath}`);
    }
    throw err;
  }
}

export function rawDataToUint8Array(data: RawData): Uint8Array {
  if (data instanceof Uint8Array) return data;
  if (Array.isArray(data)) {
    return new Uint8Array(Buffer.concat(data));
  }
  return new Uint8Array(data);
}

export function sha256Hex(raw: string): string {
  return createHash('sha256').update(raw.trim(), 'utf8').digest('hex');
}

export function resolveSafeDocPaths(
  workspacePath: string,
  docId: string,
  tenantId: string,
): { collabDir: string; snapshotFile: string; binFile: string } {
  if (!TENANT_ID_REGEX.test(tenantId)) {
    throw new BridgeError('YJS_SYNC_FAILED', `yjs-${Date.now()}`, {
      reason: `Invalid tenant identifier for collaboration room: ${tenantId}`,
    });
  }
  if (!docId || docId.includes('\0') || docId.trim().length === 0) {
    throw new BridgeError('YJS_SYNC_FAILED', `yjs-${Date.now()}`, {
      reason: 'Document identifier must be non-empty and valid',
    });
  }

  const collabDir =
    tenantId === DEFAULT_TENANT_ID
      ? path.resolve(workspacePath, '.collab')
      : path.resolve(workspacePath, '.collab', 'tenants', tenantId);
  const snapshotFile = path.resolve(collabDir, `${docId}.yjs`);
  const binFile = path.resolve(collabDir, `${docId}.yjsbin`);
  const relText = path.relative(collabDir, snapshotFile);

  if (
    relText === '' ||
    relText.startsWith('..') ||
    path.isAbsolute(relText) ||
    docId.includes('..') ||
    docId.includes('/') ||
    docId.includes('\\')
  ) {
    throw new BridgeError('YJS_SYNC_FAILED', `yjs-${Date.now()}`, {
      reason: `Path traversal blocked for collaboration document: ${docId}`,
    });
  }

  return { collabDir, snapshotFile, binFile };
}

export function consumeStandaloneTicketRecord(
  tickets: Map<string, PersistedStreamTicketRecord>,
  tenantId: string,
  ticketHash: string,
  resourceId: string | undefined,
  nowIso: string,
): PersistedStreamTicketRecord | null {
  const nowMs = Date.parse(nowIso);
  for (const [id, rec] of tickets.entries()) {
    if (rec.tenantId !== tenantId || rec.channel !== 'collab' || rec.ticketHash !== ticketHash) {
      continue;
    }
    if (rec.usedAt || Date.parse(rec.expiresAt) <= nowMs) {
      return null;
    }
    if (rec.resourceId && rec.resourceId !== (resourceId ?? '')) {
      return null;
    }
    const updated: PersistedStreamTicketRecord = { ...rec, usedAt: nowIso };
    tickets.set(id, updated);
    return updated;
  }
  return null;
}

export function restoreYDocFromDbSnapshot(
  ydoc: Y.Doc,
  ytext: Y.Text,
  snap: { ydocStateBase64?: string; content?: string },
): void {
  if (snap.ydocStateBase64 && snap.ydocStateBase64.length > 0) {
    const bytes = Buffer.from(snap.ydocStateBase64, 'base64');
    if (bytes.length === 0) {
      throw new Error('Empty decoded Yjs binary snapshot');
    }
    Y.applyUpdate(ydoc, new Uint8Array(bytes), 'db-restore');
    return;
  }
  if (snap.content && snap.content.length > 0) {
    ydoc.transact(() => {
      if (ytext.length > 0) {
        ytext.delete(0, ytext.length);
      }
      ytext.insert(0, snap.content ?? '');
    }, 'db-restore');
  }
}

export function attachRoomSyncListeners(
  room: InternalRoom,
  compactionThreshold: number,
  onCompact: () => void,
): void {
  room.ydoc.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin === 'disk-restore' || origin === 'db-restore') return;

    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_SYNC);
    syncProtocol.writeUpdate(encoder, update);
    const payload = encoding.toUint8Array(encoder);

    for (const conn of room.conns.keys()) {
      if (conn !== origin && conn.readyState === conn.OPEN) {
        conn.send(payload);
      }
    }

    if (origin !== 'local-apply') {
      room.version += 1;
      room.updateCount += 1;
      if (room.updateCount >= compactionThreshold) {
        onCompact();
      }
    }
  });

  room.awareness.on(
    'update',
    (changes: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
      const changedClients = changes.added.concat(changes.updated).concat(changes.removed);
      if (origin && room.conns.has(origin as WebSocket)) {
        const controlled = room.conns.get(origin as WebSocket);
        if (controlled) {
          for (const id of changes.added) controlled.add(id);
          for (const id of changes.removed) controlled.delete(id);
        }
      }

      const identity =
        origin && typeof origin === 'object' ? room.connIdentity.get(origin as WebSocket) : undefined;
      const states = room.awareness.getStates();
      for (const id of changedClients) {
        const clientKey = `awareness-${id}`;
        const st = states.get(id) as
          | { user?: { name?: string }; cursor?: { line: number; ch: number } }
          | undefined;
        if (!st) {
          room.peers.delete(clientKey);
        } else if (identity || st.user?.name) {
          // Bind awareness principal identity to authenticated ticket userId when known
          room.peers.set(clientKey, {
            userId: identity?.userId ?? st.user?.name ?? clientKey,
            ...(identity ? { role: identity.role } : {}),
            cursor: st.cursor,
          });
        }
      }

      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
      encoding.writeVarUint8Array(
        encoder,
        awarenessProtocol.encodeAwarenessUpdate(room.awareness, changedClients),
      );
      const payload = encoding.toUint8Array(encoder);

      for (const conn of room.conns.keys()) {
        if (conn !== origin && conn.readyState === conn.OPEN) {
          conn.send(payload);
        }
      }
    },
  );
}

export function sendInitialRoomState(ws: WebSocket, room: InternalRoom): void {
  const syncEncoder = encoding.createEncoder();
  encoding.writeVarUint(syncEncoder, MESSAGE_SYNC);
  syncProtocol.writeSyncStep1(syncEncoder, room.ydoc);
  ws.send(encoding.toUint8Array(syncEncoder));

  const awarenessStates = room.awareness.getStates();
  if (awarenessStates.size > 0) {
    const awarenessEncoder = encoding.createEncoder();
    encoding.writeVarUint(awarenessEncoder, MESSAGE_AWARENESS);
    encoding.writeVarUint8Array(
      awarenessEncoder,
      awarenessProtocol.encodeAwarenessUpdate(room.awareness, Array.from(awarenessStates.keys())),
    );
    ws.send(encoding.toUint8Array(awarenessEncoder));
  }
}

export function processIncomingYjsFrame(
  ws: WebSocket,
  room: InternalRoom,
  buf: Uint8Array,
  role: AppRole,
  docId: string,
): void {
  try {
    const decoder = decoding.createDecoder(buf);
    const messageType = decoding.readVarUint(decoder);

    if (messageType === MESSAGE_SYNC) {
      // Peek sync subtype to enforce read-only ACL for VIEWER connections on SyncStep2 (1) & SyncUpdate (2)
      const peekDecoder = decoding.createDecoder(buf);
      decoding.readVarUint(peekDecoder);
      const syncSubtype = decoding.readVarUint(peekDecoder);
      if (role === APP_ROLES.VIEWER && (syncSubtype === 1 || syncSubtype === 2)) {
        ws.close(WS_CLOSE_CODES.POLICY_VIOLATION, 'Read-only viewer cannot mutate Yjs document');
        return;
      }
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_SYNC);
      syncProtocol.readSyncMessage(decoder, encoder, room.ydoc, ws);
      if (encoding.length(encoder) > 1 && ws.readyState === ws.OPEN) {
        ws.send(encoding.toUint8Array(encoder));
      }
      return;
    }

    if (messageType === MESSAGE_AWARENESS) {
      const update = decoding.readVarUint8Array(decoder);
      awarenessProtocol.applyAwarenessUpdate(room.awareness, update, ws);
      return;
    }

    ws.close(WS_CLOSE_CODES.UNSUPPORTED_DATA, `Unsupported Yjs message type: ${messageType}`);
  } catch (err) {
    logger.warn(`Invalid Yjs frame received for ${docId}`);
    ws.close(
      WS_CLOSE_CODES.UNSUPPORTED_DATA,
      err instanceof Error ? err.message : 'Malformed Yjs frame',
    );
  }
}

export function writeUpgradeProblemResponse(
  socket: Duplex,
  status: number,
  statusText: string,
  type: string,
  title: string,
  detail: string,
): void {
  socket.write(
    `HTTP/1.1 ${status} ${statusText}\r\nContent-Type: application/problem+json\r\nConnection: close\r\n\r\n` +
      JSON.stringify({ type, title, status, detail }),
  );
  socket.destroy();
}

export function wireCollabSocket(params: {
  readonly ws: WebSocket;
  readonly room: InternalRoom;
  readonly tenantId: string;
  readonly docId: string;
  readonly userId?: string;
  readonly role: AppRole;
  readonly rateLimit: number;
  readonly onTeardownPersist: () => void;
}): void {
  const { ws, room, tenantId, docId, userId, role, rateLimit, onTeardownPersist } = params;
  room.conns.set(ws, new Set());
  if (userId) {
    room.connIdentity.set(ws, { tenantId, userId, role });
  }
  sendInitialRoomState(ws, room);

  let windowStart = Date.now();
  let msgCount = 0;

  ws.on('message', (data: RawData) => {
    const now = Date.now();
    if (now - windowStart >= 1000) {
      windowStart = now;
      msgCount = 0;
    }
    msgCount += 1;
    if (msgCount > rateLimit) {
      ws.close(WS_CLOSE_CODES.POLICY_VIOLATION, 'Rate limit exceeded');
      return;
    }
    const buf = rawDataToUint8Array(data);
    if (buf.byteLength > MAX_FRAME_BYTES) {
      ws.close(WS_CLOSE_CODES.MESSAGE_TOO_BIG, 'Frame exceeds 64 KB cap');
      return;
    }
    processIncomingYjsFrame(ws, room, buf, role, docId);
  });

  ws.on('close', () => {
    const controlledIds = room.conns.get(ws);
    room.conns.delete(ws);
    room.connIdentity.delete(ws);
    if (controlledIds && controlledIds.size > 0) {
      awarenessProtocol.removeAwarenessStates(room.awareness, Array.from(controlledIds), null);
    }
    if (room.updateCount > 0) {
      try {
        onTeardownPersist();
      } catch (err) {
        logger.warn(
          `Snapshot persistence skipped on teardown for ${docId}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  });
}

export interface CollabUpgradeAdapter {
  isEnabled(): boolean;
  getDefaultTenantId(): string;
  authenticateTicket(
    rawTicket: string,
    origin?: string,
    resourceId?: string,
  ): Promise<{
    success: boolean;
    error?: string;
    tenantId?: string;
    userId?: string;
    role?: AppRole;
  }>;
  assertSafeDocId(workspacePath: string, docId: string, tenantId?: string): unknown;
  hydrateRoomAsync(workspacePath: string, docId: string, tenantId?: string): Promise<unknown>;
  handleConnection(
    ws: WebSocket,
    options: {
      readonly workspacePath: string;
      readonly docId: string;
      readonly tenantId?: string;
      readonly userId?: string;
      readonly role?: AppRole;
    },
  ): void;
}

async function processCollabUpgrade(params: {
  readonly adapter: CollabUpgradeAdapter;
  readonly wss: WebSocketServer;
  readonly req: http.IncomingMessage;
  readonly socket: Duplex;
  readonly head: Buffer;
  readonly workspacePath: string;
  readonly ticket: string;
  readonly origin: string;
  readonly docId: string;
}): Promise<void> {
  const { adapter, wss, req, socket, head, workspacePath, ticket, origin, docId } = params;
  const auth = await adapter.authenticateTicket(ticket, origin, docId);
  if (!auth.success) {
    const isForbidden = Boolean(auth.error?.includes('Origin') || auth.error?.includes('ACL_DENIED'));
    writeUpgradeProblemResponse(
      socket,
      isForbidden ? 403 : 401,
      isForbidden ? 'Forbidden' : 'Unauthorized',
      'https://polyglot.dev/errors/hocuspocus-auth-failed',
      isForbidden ? 'HOCUSPOCUS_ACL_DENIED' : 'HOCUSPOCUS_AUTH_FAILED',
      auth.error ?? 'Unauthorized',
    );
    return;
  }

  const boundTenantId = auth.tenantId ?? adapter.getDefaultTenantId();
  try {
    adapter.assertSafeDocId(workspacePath, docId, boundTenantId);
  } catch (pathErr) {
    writeUpgradeProblemResponse(
      socket,
      400,
      'Bad Request',
      'https://polyglot.dev/errors/yjs-sync-failed',
      'YJS_SYNC_FAILED',
      pathErr instanceof Error ? pathErr.message : 'Invalid room identifier',
    );
    return;
  }

  try {
    await adapter.hydrateRoomAsync(workspacePath, docId, boundTenantId);
  } catch (hydrateErr) {
    writeUpgradeProblemResponse(
      socket,
      503,
      'Service Unavailable',
      'https://polyglot.dev/errors/service-unavailable',
      'SERVICE_UNAVAILABLE',
      hydrateErr instanceof Error
        ? hydrateErr.message
        : 'Collaboration room could not be safely hydrated from persistence.',
    );
    return;
  }

  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit('connection', ws, req);
    adapter.handleConnection(ws, {
      workspacePath,
      docId,
      tenantId: boundTenantId,
      userId: auth.userId,
      role: auth.role,
    });
  });
}

export function attachCollabUpgradeHandler(
  httpServer: http.Server,
  workspacePath: string,
  adapter: CollabUpgradeAdapter,
): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES });

  httpServer.on('upgrade', (req, socket, head) => {
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    if (url.pathname !== '/collab') return;
    if (!adapter.isEnabled()) {
      writeUpgradeProblemResponse(
        socket,
        503,
        'Service Unavailable',
        'https://polyglot.dev/errors/feature-disabled',
        'FEATURE_DISABLED',
        'ENABLE_YJS_COLLABORATION is disabled.',
      );
      return;
    }
    if (url.searchParams.has('token')) {
      writeUpgradeProblemResponse(
        socket,
        401,
        'Unauthorized',
        'https://polyglot.dev/errors/hocuspocus-auth-failed',
        'HOCUSPOCUS_AUTH_FAILED',
        'Query-parameter ?token= is forbidden. Exchange a Bearer token at POST /api/v1/auth/stream-ticket for a single-use ?ticket=.',
      );
      return;
    }

    const ticket = url.searchParams.get('ticket') ?? '';
    const docId = url.searchParams.get('room') ?? 'Main.lean';
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';

    void processCollabUpgrade({
      adapter,
      wss,
      req,
      socket,
      head,
      workspacePath,
      ticket,
      origin,
      docId,
    }).catch(() => {
      writeUpgradeProblemResponse(
        socket,
        503,
        'Service Unavailable',
        'https://polyglot.dev/errors/service-unavailable',
        'SERVICE_UNAVAILABLE',
        'Persistence service failed while verifying collaboration ticket.',
      );
    });
  });

  return wss;
}
