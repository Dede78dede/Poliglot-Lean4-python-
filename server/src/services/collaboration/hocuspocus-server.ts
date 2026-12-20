/**
 * Hocuspocus CRDT Collaboration Server (Sprint 3 S3.2 / S3.3)
 *
 * Implements real Yjs CRDT synchronization over WebSocket (`y-protocols/sync` &
 * `y-protocols/awareness` with `lib0` binary framing):
 * - Single-use short-lived ticket authentication (?ticket=) + mandatory CORS origin allowlist
 * - Query parameter ?token= strictly rejected with 401 Unauthorized (NEG-015)
 * - Zero hardcoded dev tokens (`DEV_FALLBACK_TOKENS` eliminated)
 * - Tenant-scoped path-contained snapshot persistence + optional PersistenceStore mirroring
 * - Per-room isolation, max 64 KB frame size guard, and per-connection rate limiting
 * - Periodic update compaction (threshold = 50 updates)
 * - Epistemic barrier: edits are collaborative text changes and cannot certify proofs.
 */

import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type http from 'node:http';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import { WebSocketServer, type WebSocket, type RawData } from 'ws';
import { featureFlagRegistry } from '../../../../shared/flags/feature-flag-registry';
import { BridgeError } from '../../../../shared/errors/bridge-error';
import { createLogger } from '../../../../shared/logging/logger';
import { WS_CLOSE_CODES } from '../../../../shared/types/verification-ui';
import { APP_ROLES, type AppRole } from '../../../../shared/auth/roles';
import {
  DEFAULT_TENANT_ID,
  TENANT_ID_REGEX,
  resolveTenantId,
  type PersistedStreamTicketRecord,
  type PersistenceStore,
} from '../../persistence/persistence-types';
import { extractTicketTenantHint, type TokenVault } from '../auth/token-vault';

const logger = createLogger('hocuspocus-server');

const MESSAGE_SYNC = 0;
const MESSAGE_AWARENESS = 1;
const MAX_FRAME_BYTES = 64 * 1024;
const DEFAULT_RATE_LIMIT_PER_SEC = 120;
const TICKET_PREFIX = 'pgtk.';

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

export interface CollabDocumentState {
  readonly tenantId: string;
  readonly docId: string;
  readonly workspacePath: string;
  readonly content: string;
  readonly version: number;
  readonly updateCount: number;
  readonly peers: Map<string, CollabPeerInfo>;
  readonly lastSnapshotAt?: number;
}

interface ConnectionIdentity {
  readonly tenantId: string;
  readonly userId: string;
  readonly role: AppRole;
}

interface InternalRoom {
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
  updateCount: number;
  lastSnapshotAt?: number;
}

function rawDataToUint8Array(data: RawData): Uint8Array {
  if (data instanceof Uint8Array) return data;
  if (Array.isArray(data)) {
    return new Uint8Array(Buffer.concat(data));
  }
  return new Uint8Array(data);
}

function sha256Hex(raw: string): string {
  return createHash('sha256').update(raw.trim(), 'utf8').digest('hex');
}

export class HocuspocusServer {
  private readonly rooms = new Map<string, InternalRoom>();
  private readonly allowedOrigins: readonly string[];
  private readonly defaultTenantId: string;
  private readonly authorizeRoomAccess?: HocuspocusAuthConfig['authorizeRoomAccess'];
  private persistence?: PersistenceStore;
  private vault?: TokenVault;
  private readonly standaloneTickets = new Map<string, PersistedStreamTicketRecord>();
  private readonly compactionThreshold = 50;

  constructor(config?: HocuspocusAuthConfig) {
    this.allowedOrigins = config?.allowedOrigins ?? ['http://localhost:3000', 'http://127.0.0.1:3000'];
    this.persistence = config?.persistence;
    this.vault = config?.tokenVault;
    this.defaultTenantId = resolveTenantId(config?.defaultTenantId ?? DEFAULT_TENANT_ID);
    this.authorizeRoomAccess = config?.authorizeRoomAccess;
  }

  public setPersistence(persistence?: PersistenceStore): void {
    this.persistence = persistence;
  }

  public setTokenVault(vault?: TokenVault): void {
    this.vault = vault;
  }

  public isEnabled(): boolean {
    return featureFlagRegistry.isEnabled('ENABLE_YJS_COLLABORATION');
  }

  public checkEnabled(): void {
    if (!this.isEnabled()) {
      throw new BridgeError('FEATURE_DISABLED', `yjs-${Date.now()}`, {
        feature: 'ENABLE_YJS_COLLABORATION',
        message: 'Yjs collaboration is disabled by feature flag ENABLE_YJS_COLLABORATION',
      });
    }
  }

  public async issueTicket(params: {
    tenantId?: string;
    userId?: string;
    role?: AppRole;
    resourceId?: string;
    ttlMs?: number;
  } = {}): Promise<{ ticket: string; ticketId: string; expiresAt: string; tenantId: string }> {
    const tenantId = resolveTenantId(params.tenantId ?? this.defaultTenantId);
    const userId = params.userId ?? 'collab-peer';
    const role = params.role ?? APP_ROLES.COLLABORATOR;
    const ttlMs = Math.max(1000, Math.min(30_000, params.ttlMs ?? 15_000));

    if (this.vault) {
      const issued = await this.vault.issueStreamTicketAsync({
        tenantId,
        userId,
        role,
        baseRole: role,
        channel: 'collab',
        resourceId: params.resourceId,
        ttlMs,
      });
      return {
        ticket: issued.ticket,
        ticketId: issued.ticketId,
        expiresAt: issued.expiresAt,
        tenantId: issued.tenantId,
      };
    }

    const ticketId = `stk-${Date.now().toString(36)}-${randomBytes(6).toString('hex')}`;
    const encodedTenant = Buffer.from(tenantId, 'utf8').toString('base64url');
    const ticket = `${TICKET_PREFIX}${encodedTenant}.${randomBytes(32).toString('base64url')}`;
    const createdAt = new Date().toISOString();
    const expiresAt = new Date(Date.now() + ttlMs).toISOString();

    const record: PersistedStreamTicketRecord = {
      tenantId,
      id: ticketId,
      ticketHash: sha256Hex(ticket),
      channel: 'collab',
      ...(params.resourceId ? { resourceId: params.resourceId } : {}),
      userId,
      role,
      baseRole: role,
      expiresAt,
      createdAt,
    };

    if (this.persistence) {
      await this.persistence.createStreamTicket(record);
    } else {
      this.standaloneTickets.set(ticketId, record);
    }

    return { ticket, ticketId, expiresAt, tenantId };
  }

  public async authenticateTicket(
    rawTicket: string,
    origin?: string,
    resourceId?: string,
  ): Promise<{ success: boolean; error?: string; tenantId?: string; userId?: string; role?: AppRole; resourceId?: string }> {
    this.checkEnabled();

    const trimmedOrigin = origin?.trim() ?? '';
    if (!trimmedOrigin) {
      return {
        success: false,
        error: 'HOCUSPOCUS_AUTH_FAILED: Origin header is required',
      };
    }

    if (!this.allowedOrigins.includes(trimmedOrigin)) {
      return {
        success: false,
        error: 'HOCUSPOCUS_AUTH_FAILED: Origin not permitted by CORS allowlist',
      };
    }

    if (!rawTicket || typeof rawTicket !== 'string' || rawTicket.trim().length === 0) {
      return {
        success: false,
        error: 'HOCUSPOCUS_AUTH_FAILED: Single-use collaboration ticket is required',
      };
    }

    let consumed: PersistedStreamTicketRecord | null = null;
    if (this.vault) {
      consumed = await this.vault.consumeStreamTicketAsync(rawTicket, 'collab', resourceId, this.defaultTenantId);
    } else {
      const tenantHint = extractTicketTenantHint(rawTicket) ?? this.defaultTenantId;
      const tid = resolveTenantId(tenantHint);
      const ticketHash = sha256Hex(rawTicket);
      const nowIso = new Date().toISOString();

      if (this.persistence) {
        consumed = await this.persistence.consumeStreamTicket(tid, ticketHash, 'collab', resourceId, nowIso);
      } else {
        const nowMs = Date.parse(nowIso);
        for (const [id, rec] of this.standaloneTickets.entries()) {
          if (rec.tenantId !== tid || rec.channel !== 'collab' || rec.ticketHash !== ticketHash) {
            continue;
          }
          if (rec.usedAt || Date.parse(rec.expiresAt) <= nowMs) {
            consumed = null;
            break;
          }
          if (rec.resourceId && rec.resourceId !== (resourceId ?? '')) {
            consumed = null;
            break;
          }
          const updated: PersistedStreamTicketRecord = { ...rec, usedAt: nowIso };
          this.standaloneTickets.set(id, updated);
          consumed = updated;
          break;
        }
      }
    }

    if (!consumed) {
      return {
        success: false,
        error: 'HOCUSPOCUS_AUTH_FAILED: Invalid, expired, or already-used collaboration ticket',
      };
    }

    if (this.authorizeRoomAccess && resourceId) {
      const aclAllowed = await this.authorizeRoomAccess({
        tenantId: consumed.tenantId,
        userId: consumed.userId,
        role: consumed.role,
        docId: resourceId,
      });
      if (!aclAllowed) {
        return {
          success: false,
          error: `HOCUSPOCUS_ACL_DENIED: Principal ${consumed.userId} lacks access to room ${resourceId}`,
        };
      }
    }

    return {
      success: true,
      tenantId: consumed.tenantId,
      userId: consumed.userId,
      role: consumed.role,
      resourceId: consumed.resourceId,
    };
  }

  public assertSafeDocId(
    workspacePath: string,
    docId: string,
    tenantId = this.defaultTenantId,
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

  private toPublicState(room: InternalRoom): CollabDocumentState {
    return {
      tenantId: room.tenantId,
      docId: room.docId,
      workspacePath: room.workspacePath,
      content: room.ytext.toString(),
      version: room.version,
      updateCount: room.updateCount,
      peers: room.peers,
      lastSnapshotAt: room.lastSnapshotAt,
    };
  }

  private getOrCreateInternalRoom(
    workspacePath: string,
    docId: string,
    tenantId = this.defaultTenantId,
  ): InternalRoom {
    const tid = resolveTenantId(tenantId);
    const paths = this.assertSafeDocId(workspacePath, docId, tid);
    const key = `${tid}::${path.resolve(workspacePath)}::${docId}`;

    const existing = this.rooms.get(key);
    if (existing) {
      return existing;
    }

    const ydoc = new Y.Doc();
    const ytext = ydoc.getText('monaco');

    let recovered = false;
    if (fs.existsSync(paths.binFile)) {
      try {
        const rawBin = fs.readFileSync(paths.binFile);
        if (rawBin.length > 0) {
          Y.applyUpdate(ydoc, new Uint8Array(rawBin), 'disk-restore');
          recovered = true;
        }
      } catch {
        logger.warn(`Corrupt binary Yjs snapshot for ${docId}, falling back to UTF-8 snapshot`);
      }
    }

    if (!recovered && fs.existsSync(paths.snapshotFile)) {
      try {
        const initialContent = fs.readFileSync(paths.snapshotFile, 'utf8');
        if (initialContent.length > 0) {
          ydoc.transact(() => {
            ytext.insert(0, initialContent);
          }, 'disk-restore');
        }
      } catch {
        logger.warn(`Failed to read snapshot file for ${docId}, initializing clean`);
      }
    }

    const awareness = new awarenessProtocol.Awareness(ydoc);
    const peers = new Map<string, CollabPeerInfo>();
    const conns = new Map<WebSocket, Set<number>>();
    const connIdentity = new Map<WebSocket, ConnectionIdentity>();

    const room: InternalRoom = {
      key,
      tenantId: tid,
      workspacePath,
      docId,
      ydoc,
      ytext,
      awareness,
      peers,
      conns,
      connIdentity,
      version: 1,
      updateCount: 0,
    };

    ydoc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === 'disk-restore') return;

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
        if (room.updateCount >= this.compactionThreshold) {
          this.persistSnapshot(workspacePath, docId, tid);
        }
      }
    });

    awareness.on(
      'update',
      (
        changes: { added: number[]; updated: number[]; removed: number[] },
        origin: unknown,
      ) => {
        const changedClients = changes.added.concat(changes.updated).concat(changes.removed);
        if (origin && room.conns.has(origin as WebSocket)) {
          const controlled = room.conns.get(origin as WebSocket)!;
          for (const id of changes.added) controlled.add(id);
          for (const id of changes.removed) controlled.delete(id);
        }

        const identity =
          origin && typeof origin === 'object' ? room.connIdentity.get(origin as WebSocket) : undefined;
        const states = awareness.getStates();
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
          awarenessProtocol.encodeAwarenessUpdate(awareness, changedClients),
        );
        const payload = encoding.toUint8Array(encoder);

        for (const conn of room.conns.keys()) {
          if (conn !== origin && conn.readyState === conn.OPEN) {
            conn.send(payload);
          }
        }
      },
    );

    this.rooms.set(key, room);
    return room;
  }

  public getOrCreateDocument(
    workspacePath: string,
    docId: string,
    tenantId = this.defaultTenantId,
  ): CollabDocumentState {
    const room = this.getOrCreateInternalRoom(workspacePath, docId, tenantId);
    return this.toPublicState(room);
  }

  public getYDoc(workspacePath: string, docId: string, tenantId = this.defaultTenantId): Y.Doc {
    return this.getOrCreateInternalRoom(workspacePath, docId, tenantId).ydoc;
  }

  public applyUpdate(
    workspacePath: string,
    docId: string,
    diff: { text: string; insertAt?: number; deleteCount?: number },
    tenantId = this.defaultTenantId,
  ): CollabDocumentState {
    const room = this.getOrCreateInternalRoom(workspacePath, docId, tenantId);

    room.ydoc.transact(() => {
      if (diff.insertAt !== undefined) {
        if (diff.deleteCount && diff.deleteCount > 0) {
          room.ytext.delete(diff.insertAt, diff.deleteCount);
        }
        if (diff.text.length > 0) {
          room.ytext.insert(diff.insertAt, diff.text);
        }
      } else {
        if (room.ytext.length > 0) {
          room.ytext.delete(0, room.ytext.length);
        }
        if (diff.text.length > 0) {
          room.ytext.insert(0, diff.text);
        }
      }
    }, 'local-apply');

    room.version += 1;
    room.updateCount += 1;

    if (room.updateCount >= this.compactionThreshold) {
      this.persistSnapshot(workspacePath, docId, room.tenantId);
    }

    return this.toPublicState(room);
  }

  public persistSnapshot(
    workspacePath: string,
    docId: string,
    tenantId = this.defaultTenantId,
  ): string {
    const room = this.getOrCreateInternalRoom(workspacePath, docId, tenantId);
    const { collabDir, snapshotFile, binFile } = this.assertSafeDocId(workspacePath, docId, room.tenantId);

    if (!fs.existsSync(collabDir)) {
      fs.mkdirSync(collabDir, { recursive: true });
    }

    const content = room.ytext.toString();
    const encodedState = Buffer.from(Y.encodeStateAsUpdate(room.ydoc));

    fs.writeFileSync(snapshotFile, content, 'utf8');
    fs.writeFileSync(binFile, encodedState);

    room.updateCount = 0;
    room.lastSnapshotAt = Date.now();

    if (this.persistence) {
      void this.persistence
        .upsertCollabSnapshot({
          tenantId: room.tenantId,
          workspaceKey: path.resolve(workspacePath),
          docId,
          content,
          ydocStateBase64: encodedState.toString('base64'),
          version: room.version,
          updatedAt: room.lastSnapshotAt,
        })
        .catch(() => {
          // Non-blocking DB snapshot mirror during synchronous WS close
        });
    }

    return snapshotFile;
  }

  public async persistSnapshotAsync(
    workspacePath: string,
    docId: string,
    tenantId = this.defaultTenantId,
  ): Promise<string> {
    const file = this.persistSnapshot(workspacePath, docId, tenantId);
    if (this.persistence) {
      const room = this.getOrCreateInternalRoom(workspacePath, docId, tenantId);
      const encodedState = Buffer.from(Y.encodeStateAsUpdate(room.ydoc));
      await this.persistence.upsertCollabSnapshot({
        tenantId: room.tenantId,
        workspaceKey: path.resolve(workspacePath),
        docId,
        content: room.ytext.toString(),
        ydocStateBase64: encodedState.toString('base64'),
        version: room.version,
        updatedAt: room.lastSnapshotAt ?? Date.now(),
      });
    }
    return file;
  }

  public updatePeerCursor(
    workspacePath: string,
    docId: string,
    peerId: string,
    userId: string,
    cursor?: { line: number; ch: number },
    tenantId = this.defaultTenantId,
  ): void {
    const room = this.getOrCreateInternalRoom(workspacePath, docId, tenantId);
    room.peers.set(peerId, { userId, cursor });
  }

  public removePeer(
    workspacePath: string,
    docId: string,
    peerId: string,
    tenantId = this.defaultTenantId,
  ): void {
    const room = this.getOrCreateInternalRoom(workspacePath, docId, tenantId);
    room.peers.delete(peerId);
  }

  public handleConnection(
    ws: WebSocket,
    options: {
      readonly workspacePath: string;
      readonly docId: string;
      readonly tenantId?: string;
      readonly userId?: string;
      readonly role?: AppRole;
      readonly maxMessagesPerSecond?: number;
    },
  ): void {
    const tenantId = resolveTenantId(options.tenantId ?? this.defaultTenantId);
    const role = options.role ?? APP_ROLES.COLLABORATOR;
    const room = this.getOrCreateInternalRoom(options.workspacePath, options.docId, tenantId);
    room.conns.set(ws, new Set());
    if (options.userId) {
      room.connIdentity.set(ws, {
        tenantId,
        userId: options.userId,
        role,
      });
    }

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

    const rateLimit = options.maxMessagesPerSecond ?? DEFAULT_RATE_LIMIT_PER_SEC;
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
        } else if (messageType === MESSAGE_AWARENESS) {
          const update = decoding.readVarUint8Array(decoder);
          awarenessProtocol.applyAwarenessUpdate(room.awareness, update, ws);
        } else {
          ws.close(WS_CLOSE_CODES.UNSUPPORTED_DATA, `Unsupported Yjs message type: ${messageType}`);
        }
      } catch (err) {
        logger.warn(`Invalid Yjs frame received for ${options.docId}`);
        ws.close(WS_CLOSE_CODES.UNSUPPORTED_DATA, err instanceof Error ? err.message : 'Malformed Yjs frame');
      }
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
          this.persistSnapshot(options.workspacePath, options.docId, tenantId);
        } catch {
          // ignore snapshot persistence failure on teardown if temp dir was removed
        }
      }
    });
  }

  public attachUpgradeHandler(
    httpServer: http.Server,
    options: { readonly workspacePath: string },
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

      if (url.pathname !== '/collab') {
        return;
      }

      if (!this.isEnabled()) {
        socket.write(
          'HTTP/1.1 503 Service Unavailable\r\nContent-Type: application/problem+json\r\nConnection: close\r\n\r\n' +
            JSON.stringify({
              type: 'https://polyglot.dev/errors/feature-disabled',
              title: 'FEATURE_DISABLED',
              status: 503,
              detail: 'ENABLE_YJS_COLLABORATION is disabled.',
            }),
        );
        socket.destroy();
        return;
      }

      // Ban ?token= in WebSocket query strings (NEG-015)
      if (url.searchParams.has('token')) {
        socket.write(
          'HTTP/1.1 401 Unauthorized\r\nContent-Type: application/problem+json\r\nConnection: close\r\n\r\n' +
            JSON.stringify({
              type: 'https://polyglot.dev/errors/hocuspocus-auth-failed',
              title: 'HOCUSPOCUS_AUTH_FAILED',
              status: 401,
              detail: 'Query-parameter ?token= is forbidden. Exchange a Bearer token at POST /api/v1/auth/stream-ticket for a single-use ?ticket=.',
            }),
        );
        socket.destroy();
        return;
      }

      const ticket = url.searchParams.get('ticket') ?? '';
      const docId = url.searchParams.get('room') ?? 'Main.lean';
      const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';

      void (async () => {
        try {
          const auth = await this.authenticateTicket(ticket, origin, docId);
          if (!auth.success) {
            const isForbidden = Boolean(
              auth.error?.includes('Origin') || auth.error?.includes('ACL_DENIED'),
            );
            const statusLine = isForbidden ? '403 Forbidden' : '401 Unauthorized';
            socket.write(
              `HTTP/1.1 ${statusLine}\r\nContent-Type: application/problem+json\r\nConnection: close\r\n\r\n` +
                JSON.stringify({
                  type: 'https://polyglot.dev/errors/hocuspocus-auth-failed',
                  title: isForbidden ? 'HOCUSPOCUS_ACL_DENIED' : 'HOCUSPOCUS_AUTH_FAILED',
                  status: isForbidden ? 403 : 401,
                  detail: auth.error ?? 'Unauthorized',
                }),
            );
            socket.destroy();
            return;
          }

          const boundTenantId = auth.tenantId ?? this.defaultTenantId;
          try {
            this.assertSafeDocId(options.workspacePath, docId, boundTenantId);
          } catch (pathErr) {
            socket.write(
              'HTTP/1.1 400 Bad Request\r\nContent-Type: application/problem+json\r\nConnection: close\r\n\r\n' +
                JSON.stringify({
                  type: 'https://polyglot.dev/errors/yjs-sync-failed',
                  title: 'YJS_SYNC_FAILED',
                  status: 400,
                  detail: pathErr instanceof Error ? pathErr.message : 'Invalid room identifier',
                }),
            );
            socket.destroy();
            return;
          }

          wss.handleUpgrade(req, socket, head, (ws) => {
            wss.emit('connection', ws, req);
            this.handleConnection(ws, {
              workspacePath: options.workspacePath,
              docId,
              tenantId: boundTenantId,
              userId: auth.userId,
              role: auth.role,
            });
          });
        } catch {
          socket.write(
            'HTTP/1.1 503 Service Unavailable\r\nContent-Type: application/problem+json\r\nConnection: close\r\n\r\n' +
              JSON.stringify({
                type: 'https://polyglot.dev/errors/service-unavailable',
                title: 'SERVICE_UNAVAILABLE',
                status: 503,
                detail: 'Persistence service failed while verifying collaboration ticket.',
              }),
          );
          socket.destroy();
        }
      })();
    });

    return wss;
  }
}

export const hocuspocusServer = new HocuspocusServer();
