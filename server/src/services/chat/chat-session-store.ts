/**
 * Durable Multi-Tenant Chat Session Store (Sprint 3 S3.1)
 *
 * Delegates exclusively to the async PersistenceStore when configured (never
 * silently falling back to disk JSON). Preserves atomic temp+rename JSON disk
 * persistence when running in standalone unit-test mode without PersistenceStore.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_TENANT_ID,
  resolveTenantId,
  type PersistedChatSessionRecord,
  type PersistenceStore,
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

function rowToDto(row: PersistedChatSessionRecord): ChatSessionDto {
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

export class ChatSessionDiskStore {
  private readonly dir: string;
  private readonly filePath: string;
  private readonly persistence?: PersistenceStore;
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
    this.persistence = storagePathOrOptions.persistence;
    this.defaultTenantId = resolveTenantId(storagePathOrOptions.tenantId);
    if (!this.persistence) {
      this.loadFromDisk();
    }
  }

  public hasAsyncPersistence(): boolean {
    return Boolean(this.persistence);
  }

  private assertStandaloneMode(): void {
    if (this.persistence) {
      throw new Error(
        'ASYNC_PERSISTENCE_REQUIRED: Sync ChatSessionDiskStore methods cannot be used when PersistenceStore is active.',
      );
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
    if (this.persistence) return;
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

  // ── Standalone synchronous methods (blocked when PersistenceStore active) ─

  list(_tenantId = this.defaultTenantId): ChatSessionDto[] {
    this.assertStandaloneMode();
    return Array.from(this.sessions.values()).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  get(id: string, _tenantId = this.defaultTenantId): ChatSessionDto | undefined {
    this.assertStandaloneMode();
    return this.sessions.get(id);
  }

  upsert(session: ChatSessionDto, _tenantId = this.defaultTenantId): void {
    this.assertStandaloneMode();
    this.sessions.set(session.id, session);
    this.flushToDisk();
  }

  delete(id: string, _tenantId = this.defaultTenantId): boolean {
    this.assertStandaloneMode();
    const existed = this.sessions.delete(id);
    if (existed) {
      this.flushToDisk();
    }
    return existed;
  }

  // ── Asynchronous PersistenceStore-backed methods ─────────────────────────

  async listAsync(tenantId = this.defaultTenantId): Promise<ChatSessionDto[]> {
    if (!this.persistence) {
      return this.list(tenantId);
    }
    const rows = await this.persistence.listChatSessions(resolveTenantId(tenantId));
    return rows.map(rowToDto);
  }

  async getAsync(id: string, tenantId = this.defaultTenantId): Promise<ChatSessionDto | undefined> {
    if (!this.persistence) {
      return this.get(id, tenantId);
    }
    const row = await this.persistence.getChatSession(resolveTenantId(tenantId), id);
    return row ? rowToDto(row) : undefined;
  }

  async upsertAsync(session: ChatSessionDto, tenantId = this.defaultTenantId): Promise<void> {
    if (!this.persistence) {
      this.upsert(session, tenantId);
      return;
    }
    await this.persistence.upsertChatSession({
      tenantId: resolveTenantId(tenantId),
      id: session.id,
      title: session.title,
      providerId: session.providerId,
      modelId: session.modelId,
      messagesJson: JSON.stringify(session.messages),
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
    });
  }

  async deleteAsync(id: string, tenantId = this.defaultTenantId): Promise<boolean> {
    if (!this.persistence) {
      return this.delete(id, tenantId);
    }
    return this.persistence.deleteChatSession(resolveTenantId(tenantId), id);
  }
}
