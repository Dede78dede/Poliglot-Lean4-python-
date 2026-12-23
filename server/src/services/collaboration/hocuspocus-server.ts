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
  lastPersistedVersion: number;
  updateCount: number;
  lastSnapshotAt?: number;
  recoverySource: RoomRecoverySource;
  hydratedFromDb: boolean;
  flushChain: Promise<void>;
}

const DEFAULT_DEV_ORIGINS: readonly string[] = ['http://localhost:3000', 'http://127.0.0.1:3000'];

function normalizeOrigin(origin: string): string {
  return origin.trim().replace(/\/+$/, '');
}

function resolveAllowedOrigins(explicitOrigins?: readonly string[]): readonly string[] {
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

function writeAtomicFileSync(targetPath: string, data: string | Buffer, mode = 0o600): void {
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
  private readonly hydratingRooms = new Map<string, Promise<InternalRoom>>();
  private readonly explicitAllowedOrigins?: readonly string[];
  private readonly defaultTenantId: string;
  private readonly authorizeRoomAccess?: HocuspocusAuthConfig['authorizeRoomAccess'];
  private persistence?: PersistenceStore;
  private vault?: TokenVault;
  private readonly standaloneTickets = new Map<string, PersistedStreamTicketRecord>();
  private readonly compactionThreshold = 50;
  private pendingFlushes = 0;
  private completedFlushes = 0;
  private failedFlushes = 0;
  private conflicts = 0;
  private corruptSnapshots = 0;
  private readonly recoveryCounts: Record<RoomRecoverySource, number> = {
    loaded_from_database: 0,
    loaded_from_verified_local_snapshot: 0,
    initialized_empty: 0,
    recovery_failed: 0,
  };

  constructor(config?: HocuspocusAuthConfig) {
    this.explicitAllowedOrigins = config?.allowedOrigins;
    this.persistence = config?.persistence;
    this.vault = config?.tokenVault;
    this.defaultTenantId = resolveTenantId(config?.defaultTenantId ?? DEFAULT_TENANT_ID);
    this.authorizeRoomAccess = config?.authorizeRoomAccess;
  }

  public getAllowedOrigins(): readonly string[] {
    return resolveAllowedOrigins(this.explicitAllowedOrigins);
  }

  public getPersistenceMetrics(): CollabPersistenceMetrics {
    return {
      pendingFlushes: this.pendingFlushes,
      completedFlushes: this.completedFlushes,
      failedFlushes: this.failedFlushes,
      conflicts: this.conflicts,
      corruptSnapshots: this.corruptSnapshots,
      recoveryCounts: { ...this.recoveryCounts },
    };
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

    const trimmedOrigin = normalizeOrigin(origin ?? '');
    if (!trimmedOrigin) {
      return {
        success: false,
        error: 'HOCUSPOCUS_AUTH_FAILED: Origin header is required',
      };
    }

    const allowedOrigins = this.getAllowedOrigins();
    if (!allowedOrigins.includes(trimmedOrigin)) {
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
      recoverySource: room.recoverySource,
    };
  }

  private applyLocalDiskRecovery(
    ydoc: Y.Doc,
    ytext: Y.Text,
    paths: { snapshotFile: string; binFile: string },
    docId: string,
  ): { recovered: boolean; source: RoomRecoverySource } {
    if (fs.existsSync(paths.binFile)) {
      try {
        const rawBin = fs.readFileSync(paths.binFile);
        if (rawBin.length > 0) {
          Y.applyUpdate(ydoc, new Uint8Array(rawBin), 'disk-restore');
          return { recovered: true, source: 'loaded_from_verified_local_snapshot' };
        }
      } catch {
        this.corruptSnapshots += 1;
        logger.warn(`Corrupt binary Yjs snapshot for ${docId}, falling back to UTF-8 snapshot`);
      }
    }

    if (fs.existsSync(paths.snapshotFile)) {
      try {
        const initialContent = fs.readFileSync(paths.snapshotFile, 'utf8');
        if (initialContent.length > 0) {
          ydoc.transact(() => {
            ytext.insert(0, initialContent);
          }, 'disk-restore');
          return { recovered: true, source: 'loaded_from_verified_local_snapshot' };
        }
      } catch {
        this.corruptSnapshots += 1;
        logger.warn(`Failed to read snapshot file for ${docId}, initializing clean`);
      }
    }

    return { recovered: false, source: 'initialized_empty' };
  }

  private createInternalRoomShell(
    key: string,
    tenantId: string,
    workspacePath: string,
    docId: string,
    ydoc: Y.Doc,
    ytext: Y.Text,
    recoverySource: RoomRecoverySource,
    hydratedFromDb: boolean,
    initialVersion = 1,
    lastSnapshotAt?: number,
  ): InternalRoom {
    const awareness = new awarenessProtocol.Awareness(ydoc);
    const peers = new Map<string, CollabPeerInfo>();
    const conns = new Map<WebSocket, Set<number>>();
    const connIdentity = new Map<WebSocket, ConnectionIdentity>();

    const room: InternalRoom = {
      key,
      tenantId,
      workspacePath,
      docId,
      ydoc,
      ytext,
      awareness,
      peers,
      conns,
      connIdentity,
      version: Math.max(1, initialVersion),
      lastPersistedVersion: hydratedFromDb && recoverySource === 'loaded_from_database' ? Math.max(1, initialVersion) : 0,
      updateCount: 0,
      lastSnapshotAt,
      recoverySource,
      hydratedFromDb,
      flushChain: Promise.resolve(),
    };

    ydoc.on('update', (update: Uint8Array, origin: unknown) => {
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
        if (room.updateCount >= this.compactionThreshold) {
          this.persistSnapshot(workspacePath, docId, tenantId);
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
          const controlled = room.conns.get(origin as WebSocket);
          if (controlled) {
            for (const id of changes.added) controlled.add(id);
            for (const id of changes.removed) controlled.delete(id);
          }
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
    const localRecovery = this.applyLocalDiskRecovery(ydoc, ytext, paths, docId);
    this.recoveryCounts[localRecovery.source] += 1;

    return this.createInternalRoomShell(
      key,
      tid,
      workspacePath,
      docId,
      ydoc,
      ytext,
      localRecovery.source,
      false,
      1,
    );
  }

  /**
   * DB-first, single-flight asynchronous room hydration (Sprint 3 PER-01 / PER-02).
   * Always consults PersistenceStore before opening a room or falling back to local disk.
   * Fails closed on DB read errors or corrupt DB snapshots instead of opening an empty room.
   */
  public async hydrateRoomAsync(
    workspacePath: string,
    docId: string,
    tenantId = this.defaultTenantId,
  ): Promise<{ state: CollabDocumentState; recoverySource: RoomRecoverySource }> {
    const tid = resolveTenantId(tenantId);
    const paths = this.assertSafeDocId(workspacePath, docId, tid);
    const workspaceKey = path.resolve(workspacePath);
    const key = `${tid}::${workspaceKey}::${docId}`;

    const existing = this.rooms.get(key);
    if (existing && (!this.persistence || existing.hydratedFromDb)) {
      return { state: this.toPublicState(existing), recoverySource: existing.recoverySource };
    }

    const inflight = this.hydratingRooms.get(key);
    if (inflight) {
      const resolved = await inflight;
      return { state: this.toPublicState(resolved), recoverySource: resolved.recoverySource };
    }

    const hydratePromise = (async (): Promise<InternalRoom> => {
      if (!this.persistence) {
        return this.getOrCreateInternalRoom(workspacePath, docId, tid);
      }

      let snap: Awaited<ReturnType<PersistenceStore['getCollabSnapshot']>>;
      try {
        snap = await this.persistence.getCollabSnapshot(tid, workspaceKey, docId);
      } catch (err) {
        this.recoveryCounts.recovery_failed += 1;
        logger.error(`Failed to hydrate Yjs room ${docId} from database for tenant ${tid}`);
        throw new BridgeError('YJS_SYNC_FAILED', `yjs-hydrate-${Date.now()}`, {
          reason: 'DATABASE_RECOVERY_FAILED',
          docId,
          tenantId: tid,
          detail: err instanceof Error ? err.message : String(err),
        });
      }

      const targetRoom = this.rooms.get(key);
      if (snap) {
        const ydoc = targetRoom?.ydoc ?? new Y.Doc();
        const ytext = targetRoom?.ytext ?? ydoc.getText('monaco');

        try {
          if (snap.ydocStateBase64 && snap.ydocStateBase64.length > 0) {
            const bytes = Buffer.from(snap.ydocStateBase64, 'base64');
            if (bytes.length === 0) {
              throw new Error('Empty decoded Yjs binary snapshot');
            }
            Y.applyUpdate(ydoc, new Uint8Array(bytes), 'db-restore');
          } else if (snap.content && snap.content.length > 0) {
            ydoc.transact(() => {
              if (ytext.length > 0) {
                ytext.delete(0, ytext.length);
              }
              ytext.insert(0, snap.content);
            }, 'db-restore');
          }
        } catch (err) {
          this.corruptSnapshots += 1;
          this.recoveryCounts.recovery_failed += 1;
          throw new BridgeError('YJS_SYNC_FAILED', `yjs-corrupt-${Date.now()}`, {
            reason: 'CORRUPT_DB_YJS_SNAPSHOT',
            docId,
            tenantId: tid,
            detail: err instanceof Error ? err.message : String(err),
          });
        }

        const dbVersion = Math.max(1, snap.version);
        if (targetRoom) {
          targetRoom.version = Math.max(targetRoom.version, dbVersion);
          targetRoom.lastPersistedVersion = Math.max(targetRoom.lastPersistedVersion, dbVersion);
          targetRoom.lastSnapshotAt = snap.updatedAt;
          targetRoom.recoverySource = 'loaded_from_database';
          targetRoom.hydratedFromDb = true;
          this.recoveryCounts.loaded_from_database += 1;
          return targetRoom;
        }

        this.recoveryCounts.loaded_from_database += 1;
        return this.createInternalRoomShell(
          key,
          tid,
          workspacePath,
          docId,
          ydoc,
          ytext,
          'loaded_from_database',
          true,
          dbVersion,
          snap.updatedAt,
        );
      }

      if (targetRoom) {
        targetRoom.hydratedFromDb = true;
        return targetRoom;
      }

      const ydoc = new Y.Doc();
      const ytext = ydoc.getText('monaco');
      const localRecovery = this.applyLocalDiskRecovery(ydoc, ytext, paths, docId);
      this.recoveryCounts[localRecovery.source] += 1;
      return this.createInternalRoomShell(
        key,
        tid,
        workspacePath,
        docId,
        ydoc,
        ytext,
        localRecovery.source,
        true,
        1,
      );
    })();

    this.hydratingRooms.set(key, hydratePromise);
    try {
      const room = await hydratePromise;
      return { state: this.toPublicState(room), recoverySource: room.recoverySource };
    } finally {
      this.hydratingRooms.delete(key);
    }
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

  private writeLocalSnapshotFiles(
    snapshotFile: string,
    binFile: string,
    content: string,
    encodedState: Buffer,
  ): void {
    writeAtomicFileSync(snapshotFile, content, 0o600);
    writeAtomicFileSync(binFile, encodedState, 0o600);
  }

  private enqueueDatabaseFlush(
    room: InternalRoom,
    workspacePath: string,
    docId: string,
    throwOnError: boolean,
  ): Promise<void> {
    if (!this.persistence) {
      return Promise.resolve();
    }
    const persistence = this.persistence;
    this.pendingFlushes += 1;

    const task = room.flushChain
      .catch((prevErr) => {
        logger.warn(`Continuing flush queue for ${docId} after prior error: ${prevErr instanceof Error ? prevErr.message : String(prevErr)}`);
      })
      .then(async () => {
        const currentContent = room.ytext.toString();
        const encodedState = Buffer.from(Y.encodeStateAsUpdate(room.ydoc));
        let targetVersion = room.version;
        if (targetVersion < room.lastPersistedVersion) {
          this.conflicts += 1;
          targetVersion = room.lastPersistedVersion + 1;
          room.version = targetVersion;
        }
        const now = Date.now();
        try {
          await persistence.upsertCollabSnapshot({
            tenantId: room.tenantId,
            workspaceKey: path.resolve(workspacePath),
            docId,
            content: currentContent,
            ydocStateBase64: encodedState.toString('base64'),
            version: targetVersion,
            updatedAt: now,
          });
          room.lastPersistedVersion = Math.max(room.lastPersistedVersion, targetVersion);
          room.lastSnapshotAt = now;
          room.updateCount = 0;
          this.completedFlushes += 1;
        } catch (err) {
          this.failedFlushes += 1;
          logger.error(
            `Yjs DB snapshot flush failed for tenant=${room.tenantId} doc=${docId}: ${err instanceof Error ? err.message : String(err)}`,
          );
          if (throwOnError) {
            throw err;
          }
        } finally {
          this.pendingFlushes = Math.max(0, this.pendingFlushes - 1);
        }
      });

    room.flushChain = task.catch((err) => {
      logger.warn(`Flush chain recorded rejection for ${docId}: ${err instanceof Error ? err.message : String(err)}`);
    });
    return task;
  }

  public persistSnapshot(
    workspacePath: string,
    docId: string,
    tenantId = this.defaultTenantId,
  ): string {
    const room = this.getOrCreateInternalRoom(workspacePath, docId, tenantId);
    const { snapshotFile, binFile } = this.assertSafeDocId(workspacePath, docId, room.tenantId);

    const content = room.ytext.toString();
    const encodedState = Buffer.from(Y.encodeStateAsUpdate(room.ydoc));
    this.writeLocalSnapshotFiles(snapshotFile, binFile, content, encodedState);

    room.lastSnapshotAt = Date.now();
    if (!this.persistence) {
      room.updateCount = 0;
      room.lastPersistedVersion = Math.max(room.lastPersistedVersion, room.version);
      return snapshotFile;
    }

    void this.enqueueDatabaseFlush(room, workspacePath, docId, false);
    return snapshotFile;
  }

  public async persistSnapshotAsync(
    workspacePath: string,
    docId: string,
    tenantId = this.defaultTenantId,
  ): Promise<string> {
    const room = this.getOrCreateInternalRoom(workspacePath, docId, tenantId);
    const { snapshotFile, binFile } = this.assertSafeDocId(workspacePath, docId, room.tenantId);

    const content = room.ytext.toString();
    const encodedState = Buffer.from(Y.encodeStateAsUpdate(room.ydoc));
    this.writeLocalSnapshotFiles(snapshotFile, binFile, content, encodedState);

    if (this.persistence) {
      await this.enqueueDatabaseFlush(room, workspacePath, docId, true);
    } else {
      room.updateCount = 0;
      room.lastSnapshotAt = Date.now();
      room.lastPersistedVersion = Math.max(room.lastPersistedVersion, room.version);
    }

    return snapshotFile;
  }

  public async flushAll(): Promise<void> {
    const pending: Promise<void>[] = [];
    for (const room of this.rooms.values()) {
      if (this.persistence && room.updateCount > 0) {
        pending.push(this.enqueueDatabaseFlush(room, room.workspacePath, room.docId, true));
      } else {
        pending.push(room.flushChain);
      }
    }
    const results = await Promise.allSettled(pending);
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (rejected.length > 0) {
      throw new BridgeError('YJS_SYNC_FAILED', `yjs-flush-${Date.now()}`, {
        reason: 'COLLAB_FLUSH_ALL_FAILED',
        failedCount: rejected.length,
        detail: rejected.map((r) => (r.reason instanceof Error ? r.reason.message : String(r.reason))).join('; '),
      });
    }
  }

  public async shutdown(): Promise<void> {
    await this.flushAll();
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

          try {
            await this.hydrateRoomAsync(options.workspacePath, docId, boundTenantId);
          } catch (hydrateErr) {
            socket.write(
              'HTTP/1.1 503 Service Unavailable\r\nContent-Type: application/problem+json\r\nConnection: close\r\n\r\n' +
                JSON.stringify({
                  type: 'https://polyglot.dev/errors/service-unavailable',
                  title: 'SERVICE_UNAVAILABLE',
                  status: 503,
                  detail:
                    hydrateErr instanceof Error
                      ? hydrateErr.message
                      : 'Collaboration room could not be safely hydrated from persistence.',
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
