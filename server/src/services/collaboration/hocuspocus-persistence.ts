import fs from 'node:fs';
import path from 'node:path';
import * as Y from 'yjs';
import { BridgeError } from '../../../../shared/errors/bridge-error';
import { createLogger } from '../../../../shared/logging/logger';
import type { PersistenceStore } from '../../persistence/persistence-types';
import {
  restoreYDocFromDbSnapshot,
  type InternalRoom,
  type RoomRecoverySource,
} from './hocuspocus-helpers';

const logger = createLogger('hocuspocus-persistence');

export interface CollabPersistenceCounters {
  pendingFlushes: number;
  completedFlushes: number;
  failedFlushes: number;
  conflicts: number;
  corruptSnapshots: number;
  recoveryCounts: Record<RoomRecoverySource, number>;
}

export function applyLocalDiskRecoveryToDoc(
  ydoc: Y.Doc,
  ytext: Y.Text,
  paths: { snapshotFile: string; binFile: string },
  docId: string,
  counters: CollabPersistenceCounters,
): { recovered: boolean; source: RoomRecoverySource } {
  if (fs.existsSync(paths.binFile)) {
    try {
      const rawBin = fs.readFileSync(paths.binFile);
      if (rawBin.length > 0) {
        Y.applyUpdate(ydoc, new Uint8Array(rawBin), 'disk-restore');
        return { recovered: true, source: 'loaded_from_verified_local_snapshot' };
      }
    } catch {
      counters.corruptSnapshots += 1;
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
      counters.corruptSnapshots += 1;
      logger.warn(`Failed to read snapshot file for ${docId}, initializing clean`);
    }
  }

  return { recovered: false, source: 'initialized_empty' };
}

export function enqueueRoomDatabaseFlush(params: {
  readonly persistence: PersistenceStore | undefined;
  readonly room: InternalRoom;
  readonly workspacePath: string;
  readonly docId: string;
  readonly throwOnError: boolean;
  readonly counters: CollabPersistenceCounters;
}): Promise<void> {
  const { persistence, room, workspacePath, docId, throwOnError, counters } = params;
  if (!persistence) {
    return Promise.resolve();
  }
  counters.pendingFlushes += 1;

  const task = room.flushChain
    .catch((prevErr) => {
      logger.warn(
        `Continuing flush queue for ${docId} after prior error: ${prevErr instanceof Error ? prevErr.message : String(prevErr)}`,
      );
    })
    .then(async () => {
      const currentContent = room.ytext.toString();
      const encodedState = Buffer.from(Y.encodeStateAsUpdate(room.ydoc));
      let targetVersion = room.version;
      if (targetVersion < room.lastPersistedVersion) {
        counters.conflicts += 1;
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
        counters.completedFlushes += 1;
      } catch (err) {
        counters.failedFlushes += 1;
        logger.error(
          `Yjs DB snapshot flush failed for tenant=${room.tenantId} doc=${docId}: ${err instanceof Error ? err.message : String(err)}`,
        );
        if (throwOnError) throw err;
      } finally {
        counters.pendingFlushes = Math.max(0, counters.pendingFlushes - 1);
      }
    });

  room.flushChain = task.catch((err) => {
    logger.warn(
      `Flush chain recorded rejection for ${docId}: ${err instanceof Error ? err.message : String(err)}`,
    );
  });
  return task;
}

export async function hydrateRoomFromPersistence(params: {
  readonly persistence: PersistenceStore;
  readonly counters: CollabPersistenceCounters;
  readonly key: string;
  readonly tid: string;
  readonly workspaceKey: string;
  readonly workspacePath: string;
  readonly docId: string;
  readonly paths: { snapshotFile: string; binFile: string };
  readonly existingRoom: InternalRoom | undefined;
  readonly createShell: (options: {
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
  }) => InternalRoom;
}): Promise<InternalRoom> {
  const { persistence, counters, key, tid, workspaceKey, workspacePath, docId, paths, existingRoom, createShell } = params;

  let snap: Awaited<ReturnType<PersistenceStore['getCollabSnapshot']>>;
  try {
    snap = await persistence.getCollabSnapshot(tid, workspaceKey, docId);
  } catch (err) {
    counters.recoveryCounts.recovery_failed += 1;
    logger.error(`Failed to hydrate Yjs room ${docId} from database for tenant ${tid}`);
    throw new BridgeError('YJS_SYNC_FAILED', `yjs-hydrate-${Date.now()}`, {
      reason: 'DATABASE_RECOVERY_FAILED',
      docId,
      tenantId: tid,
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  if (snap) {
    const ydoc = existingRoom?.ydoc ?? new Y.Doc();
    const ytext = existingRoom?.ytext ?? ydoc.getText('monaco');
    try {
      restoreYDocFromDbSnapshot(ydoc, ytext, snap);
    } catch (err) {
      counters.corruptSnapshots += 1;
      counters.recoveryCounts.recovery_failed += 1;
      throw new BridgeError('YJS_SYNC_FAILED', `yjs-corrupt-${Date.now()}`, {
        reason: 'CORRUPT_DB_YJS_SNAPSHOT',
        docId,
        tenantId: tid,
        detail: err instanceof Error ? err.message : String(err),
      });
    }

    const dbVersion = Math.max(1, snap.version);
    counters.recoveryCounts.loaded_from_database += 1;
    if (existingRoom) {
      existingRoom.version = Math.max(existingRoom.version, dbVersion);
      existingRoom.lastPersistedVersion = Math.max(existingRoom.lastPersistedVersion, dbVersion);
      existingRoom.lastSnapshotAt = snap.updatedAt;
      existingRoom.recoverySource = 'loaded_from_database';
      existingRoom.hydratedFromDb = true;
      return existingRoom;
    }
    return createShell({
      key,
      tenantId: tid,
      workspacePath,
      docId,
      ydoc,
      ytext,
      recoverySource: 'loaded_from_database',
      hydratedFromDb: true,
      initialVersion: dbVersion,
      lastSnapshotAt: snap.updatedAt,
    });
  }

  if (existingRoom) {
    existingRoom.hydratedFromDb = true;
    return existingRoom;
  }

  const ydoc = new Y.Doc();
  const ytext = ydoc.getText('monaco');
  const localRecovery = applyLocalDiskRecoveryToDoc(ydoc, ytext, paths, docId, counters);
  counters.recoveryCounts[localRecovery.source] += 1;
  return createShell({
    key,
    tenantId: tid,
    workspacePath,
    docId,
    ydoc,
    ytext,
    recoverySource: localRecovery.source,
    hydratedFromDb: true,
    initialVersion: 1,
  });
}
