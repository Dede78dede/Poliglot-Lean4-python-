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

import { randomBytes } from 'node:crypto';
import path from 'node:path';
import type http from 'node:http';
import * as Y from 'yjs';
import * as awarenessProtocol from 'y-protocols/awareness';
import type { WebSocket, WebSocketServer } from 'ws';
import { featureFlagRegistry } from '../../../../shared/flags/feature-flag-registry';
import { BridgeError } from '../../../../shared/errors/bridge-error';
import { APP_ROLES, type AppRole } from '../../../../shared/auth/roles';
import {
  DEFAULT_TENANT_ID,
  resolveTenantId,
  type PersistedStreamTicketRecord,
  type PersistenceStore,
} from '../../persistence/persistence-types';
import { extractTicketTenantHint, type TokenVault } from '../auth/token-vault';
import {
  DEFAULT_RATE_LIMIT_PER_SEC,
  TICKET_PREFIX,
  attachCollabUpgradeHandler,
  attachRoomSyncListeners,
  consumeStandaloneTicketRecord,
  normalizeOrigin,
  resolveAllowedOrigins,
  resolveSafeDocPaths,
  sha256Hex,
  wireCollabSocket,
  writeAtomicFileSync,
  type CollabDocumentState,
  type CollabPeerInfo,
  type CollabPersistenceMetrics,
  type ConnectionIdentity,
  type HocuspocusAuthConfig,
  type InternalRoom,
  type RoomRecoverySource,
} from './hocuspocus-helpers';
import {
  applyLocalDiskRecoveryToDoc,
  enqueueRoomDatabaseFlush,
  hydrateRoomFromPersistence,
  type CollabPersistenceCounters,
} from './hocuspocus-persistence';

export type {
  HocuspocusAuthConfig,
  CollabPeerInfo,
  RoomRecoverySource,
  CollabPersistenceMetrics,
  CollabDocumentState,
} from './hocuspocus-helpers';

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
  private readonly counters: CollabPersistenceCounters = {
    pendingFlushes: 0,
    completedFlushes: 0,
    failedFlushes: 0,
    conflicts: 0,
    corruptSnapshots: 0,
    recoveryCounts: {
      loaded_from_database: 0,
      loaded_from_verified_local_snapshot: 0,
      initialized_empty: 0,
      recovery_failed: 0,
    },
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
      pendingFlushes: this.counters.pendingFlushes,
      completedFlushes: this.counters.completedFlushes,
      failedFlushes: this.counters.failedFlushes,
      conflicts: this.counters.conflicts,
      corruptSnapshots: this.counters.corruptSnapshots,
      recoveryCounts: { ...this.counters.recoveryCounts },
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

  public async issueTicket(
    params: {
      tenantId?: string;
      userId?: string;
      role?: AppRole;
      resourceId?: string;
      ttlMs?: number;
    } = {},
  ): Promise<{ ticket: string; ticketId: string; expiresAt: string; tenantId: string }> {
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
    const record: PersistedStreamTicketRecord = {
      tenantId,
      id: ticketId,
      ticketHash: sha256Hex(ticket),
      channel: 'collab',
      ...(params.resourceId ? { resourceId: params.resourceId } : {}),
      userId,
      role,
      baseRole: role,
      expiresAt: new Date(Date.now() + ttlMs).toISOString(),
      createdAt: new Date().toISOString(),
    };

    if (this.persistence) {
      await this.persistence.createStreamTicket(record);
    } else {
      this.standaloneTickets.set(ticketId, record);
    }

    return { ticket, ticketId, expiresAt: record.expiresAt, tenantId };
  }

  private async consumeTicket(
    rawTicket: string,
    resourceId?: string,
  ): Promise<PersistedStreamTicketRecord | null> {
    if (this.vault) {
      return this.vault.consumeStreamTicketAsync(rawTicket, 'collab', resourceId, this.defaultTenantId);
    }
    const tid = resolveTenantId(extractTicketTenantHint(rawTicket) ?? this.defaultTenantId);
    const ticketHash = sha256Hex(rawTicket);
    const nowIso = new Date().toISOString();

    if (this.persistence) {
      return this.persistence.consumeStreamTicket(tid, ticketHash, 'collab', resourceId, nowIso);
    }
    return consumeStandaloneTicketRecord(this.standaloneTickets, tid, ticketHash, resourceId, nowIso);
  }

  public async authenticateTicket(
    rawTicket: string,
    origin?: string,
    resourceId?: string,
  ): Promise<{
    success: boolean;
    error?: string;
    tenantId?: string;
    userId?: string;
    role?: AppRole;
    resourceId?: string;
  }> {
    this.checkEnabled();

    const trimmedOrigin = normalizeOrigin(origin ?? '');
    if (!trimmedOrigin) {
      return { success: false, error: 'HOCUSPOCUS_AUTH_FAILED: Origin header is required' };
    }
    if (!this.getAllowedOrigins().includes(trimmedOrigin)) {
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

    const consumed = await this.consumeTicket(rawTicket, resourceId);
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
    return resolveSafeDocPaths(workspacePath, docId, tenantId);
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

  private createInternalRoomShell(options: {
    readonly key: string;
    readonly tenantId: string;
    readonly workspacePath: string;
    readonly docId: string;
    readonly ydoc: Y.Doc;
    readonly ytext: Y.Text;
    readonly recoverySource: RoomRecoverySource;
    readonly hydratedFromDb: boolean;
    readonly initialVersion?: number;
    readonly lastSnapshotAt?: number;
  }): InternalRoom {
    const initialVersion = options.initialVersion ?? 1;
    const room: InternalRoom = {
      key: options.key,
      tenantId: options.tenantId,
      workspacePath: options.workspacePath,
      docId: options.docId,
      ydoc: options.ydoc,
      ytext: options.ytext,
      awareness: new awarenessProtocol.Awareness(options.ydoc),
      peers: new Map<string, CollabPeerInfo>(),
      conns: new Map<WebSocket, Set<number>>(),
      connIdentity: new Map<WebSocket, ConnectionIdentity>(),
      version: Math.max(1, initialVersion),
      lastPersistedVersion:
        options.hydratedFromDb && options.recoverySource === 'loaded_from_database'
          ? Math.max(1, initialVersion)
          : 0,
      updateCount: 0,
      lastSnapshotAt: options.lastSnapshotAt,
      recoverySource: options.recoverySource,
      hydratedFromDb: options.hydratedFromDb,
      flushChain: Promise.resolve(),
    };

    attachRoomSyncListeners(room, this.compactionThreshold, () => {
      this.persistSnapshot(options.workspacePath, options.docId, options.tenantId);
    });

    this.rooms.set(options.key, room);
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
    const localRecovery = applyLocalDiskRecoveryToDoc(ydoc, ytext, paths, docId, this.counters);
    this.counters.recoveryCounts[localRecovery.source] += 1;

    return this.createInternalRoomShell({
      key,
      tenantId: tid,
      workspacePath,
      docId,
      ydoc,
      ytext,
      recoverySource: localRecovery.source,
      hydratedFromDb: false,
      initialVersion: 1,
    });
  }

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

    const hydratePromise = this.persistence
      ? hydrateRoomFromPersistence({
          persistence: this.persistence,
          counters: this.counters,
          key,
          tid,
          workspaceKey,
          workspacePath,
          docId,
          paths,
          existingRoom: this.rooms.get(key),
          createShell: (opts) => this.createInternalRoomShell(opts),
        })
      : Promise.resolve(this.getOrCreateInternalRoom(workspacePath, docId, tid));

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
    return this.toPublicState(this.getOrCreateInternalRoom(workspacePath, docId, tenantId));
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
    const { snapshotFile, binFile } = this.assertSafeDocId(workspacePath, docId, room.tenantId);

    writeAtomicFileSync(snapshotFile, room.ytext.toString(), 0o600);
    writeAtomicFileSync(binFile, Buffer.from(Y.encodeStateAsUpdate(room.ydoc)), 0o600);

    room.lastSnapshotAt = Date.now();
    if (!this.persistence) {
      room.updateCount = 0;
      room.lastPersistedVersion = Math.max(room.lastPersistedVersion, room.version);
      return snapshotFile;
    }

    void enqueueRoomDatabaseFlush({
      persistence: this.persistence,
      room,
      workspacePath,
      docId,
      throwOnError: false,
      counters: this.counters,
    });
    return snapshotFile;
  }

  public async persistSnapshotAsync(
    workspacePath: string,
    docId: string,
    tenantId = this.defaultTenantId,
  ): Promise<string> {
    const room = this.getOrCreateInternalRoom(workspacePath, docId, tenantId);
    const { snapshotFile, binFile } = this.assertSafeDocId(workspacePath, docId, room.tenantId);

    writeAtomicFileSync(snapshotFile, room.ytext.toString(), 0o600);
    writeAtomicFileSync(binFile, Buffer.from(Y.encodeStateAsUpdate(room.ydoc)), 0o600);

    if (this.persistence) {
      await enqueueRoomDatabaseFlush({
        persistence: this.persistence,
        room,
        workspacePath,
        docId,
        throwOnError: true,
        counters: this.counters,
      });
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
        pending.push(
          enqueueRoomDatabaseFlush({
            persistence: this.persistence,
            room,
            workspacePath: room.workspacePath,
            docId: room.docId,
            throwOnError: true,
            counters: this.counters,
          }),
        );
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
    wireCollabSocket({
      ws,
      room,
      tenantId,
      docId: options.docId,
      userId: options.userId,
      role,
      rateLimit: options.maxMessagesPerSecond ?? DEFAULT_RATE_LIMIT_PER_SEC,
      onTeardownPersist: () => this.persistSnapshot(options.workspacePath, options.docId, tenantId),
    });
  }

  public attachUpgradeHandler(
    httpServer: http.Server,
    options: { readonly workspacePath: string },
  ): WebSocketServer {
    return attachCollabUpgradeHandler(httpServer, options.workspacePath, {
      isEnabled: () => this.isEnabled(),
      getDefaultTenantId: () => this.defaultTenantId,
      authenticateTicket: (rawTicket, origin, resourceId) =>
        this.authenticateTicket(rawTicket, origin, resourceId),
      assertSafeDocId: (workspacePath, docId, tenantId) =>
        this.assertSafeDocId(workspacePath, docId, tenantId),
      hydrateRoomAsync: (workspacePath, docId, tenantId) =>
        this.hydrateRoomAsync(workspacePath, docId, tenantId),
      handleConnection: (ws, connOpts) => this.handleConnection(ws, connOpts),
    });
  }
}

export const hocuspocusServer = new HocuspocusServer();
