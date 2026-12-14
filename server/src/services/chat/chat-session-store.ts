/**
 * Disk-Backed Chat Session Store (Atomic JSON Persistence)
 *
 * Persists chat sessions safely across server restarts with confined paths
 * and temp-file atomic rename semantics.
 */

import fs from 'node:fs';
import path from 'node:path';

import {
  DEFAULT_TENANT_ID,
  resolveTenantId,
  type PersistenceStore,
  type SyncPersistenceBridge,
} from '../../persistence/persistence-types';

export interface StoredChatMessage {
  id: string;
  role: string;
  content: string;
  timestamp: number;
  status?: string;
  error?: string;
  fallbackUsed?: boolean;
}

export interface ChatSessionDto {
  id: string;
  title: string;
  providerId: string;
  modelId: string;
  messages: StoredChatMessage[];
  createdAt: number;
  updatedAt: number;
}

export interface ChatSessionStoreOptions {
  readonly storagePath?: string;
  readonly persistence?: PersistenceStore;
  readonly tenantId?: string;
}

export const DEFAULT_CHAT_STORAGE_PATH = path.resolve('data/chat-sessions.json');

function resolveConfinedStoragePath(storagePath: string): { dir: string; filePath: string } {
  const filePath = path.resolve(storagePath);
  const dir = path.dirname(filePath);
  if (!filePath.startsWith(dir + path.sep) && filePath !== dir) {
    throw new Error('CHAT_STORAGE_PATH_ESCAPE');
  }
  return { dir, filePath };
}

export class ChatSessionDiskStore {
  private readonly dir: string;
  private readonly filePath: string;
  private readonly persistenceSync?: SyncPersistenceBridge;
  private readonly defaultTenantId: string;
  private readonly sessions = new Map<string, ChatSessionDto>();

  constructor(storagePathOrOptions: string | ChatSessionStoreOptions = DEFAULT_CHAT_STORAGE_PATH) {
    if (typeof storagePathOrOptions === 'string') {
      const resolved = resolveConfinedStoragePath(storagePathOrOptions);
      this.dir = resolved.dir;
      this.filePath = resolved.filePath;
      this.defaultTenantId = DEFAULT_TENANT_ID;
      this.loadFromDisk();
      return;
    }

    const resolved = resolveConfinedStoragePath(storagePathOrOptions.storagePath ?? DEFAULT_CHAT_STORAGE_PATH);
    this.dir = resolved.dir;
    this.filePath = resolved.filePath;
    this.persistenceSync = storagePathOrOptions.persistence?.sync;
    this.defaultTenantId = resolveTenantId(storagePathOrOptions.tenantId);
    if (!this.persistenceSync) {
      this.loadFromDisk();
    }
  }

  private loadFromDisk(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, 'utf-8');
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return;
      for (const item of parsed) {
        if (
          item &&
          typeof item === 'object' &&
          typeof (item as ChatSessionDto).id === 'string' &&
          Array.isArray((item as ChatSessionDto).messages)
        ) {
          this.sessions.set((item as ChatSessionDto).id, item as ChatSessionDto);
        }
      }
    } catch {
      // Ignore corrupt or unreadable JSON cleanly on boot
    }
  }

  private flushToDisk(): void {
    try {
      if (!fs.existsSync(this.dir)) {
        fs.mkdirSync(this.dir, { recursive: true });
      }
      const tmpPath = path.resolve(
        this.dir,
        `.${path.basename(this.filePath)}.tmp-${process.pid}-${Date.now()}`,
      );
      if (!tmpPath.startsWith(this.dir + path.sep)) {
        return;
      }
      const snapshot = Array.from(this.sessions.values());
      fs.writeFileSync(tmpPath, JSON.stringify(snapshot, null, 2), {
        encoding: 'utf-8',
        mode: 0o600,
      });
      fs.renameSync(tmpPath, this.filePath);
    } catch {
      // Best-effort in read-only test contexts
    }
  }

  list(tenantId = this.defaultTenantId): ChatSessionDto[] {
    if (this.persistenceSync) {
      return this.persistenceSync.listChatSessionsSync(resolveTenantId(tenantId)).map((row) => ({
        id: row.id,
        title: row.title,
        providerId: row.providerId,
        modelId: row.modelId,
        messages: JSON.parse(row.messagesJson) as StoredChatMessage[],
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      }));
    }
    return Array.from(this.sessions.values()).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  get(id: string, tenantId = this.defaultTenantId): ChatSessionDto | undefined {
    if (this.persistenceSync) {
      const row = this.persistenceSync.getChatSessionSync(resolveTenantId(tenantId), id);
      if (!row) return undefined;
      return {
        id: row.id,
        title: row.title,
        providerId: row.providerId,
        modelId: row.modelId,
        messages: JSON.parse(row.messagesJson) as StoredChatMessage[],
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      };
    }
    return this.sessions.get(id);
  }

  upsert(session: ChatSessionDto, tenantId = this.defaultTenantId): void {
    if (this.persistenceSync) {
      this.persistenceSync.upsertChatSessionSync({
        tenantId: resolveTenantId(tenantId),
        id: session.id,
        title: session.title,
        providerId: session.providerId,
        modelId: session.modelId,
        messagesJson: JSON.stringify(session.messages),
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
      });
      return;
    }
    this.sessions.set(session.id, session);
    this.flushToDisk();
  }

  delete(id: string, tenantId = this.defaultTenantId): boolean {
    if (this.persistenceSync) {
      return this.persistenceSync.deleteChatSessionSync(resolveTenantId(tenantId), id);
    }
    const existed = this.sessions.delete(id);
    if (existed) {
      this.flushToDisk();
    }
    return existed;
  }
}
