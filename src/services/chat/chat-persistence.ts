import type { StructuredLogger } from '../../../shared/logging/logger';
import type { ChatSession } from './chat-types';

const STORAGE_KEY = 'polyglot.chat.sessions';
const IDB_DB_NAME = 'polyglot-chat-sessions';
const IDB_STORE_NAME = 'sessions';

export function loadChatSessionsFromStorage(logger: StructuredLogger): ChatSession[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as ChatSession[];
    if (Array.isArray(parsed) && parsed.length > 0 && parsed[0]) {
      return parsed;
    }
  } catch (err) {
    logger.warn('Failed to parse cached chat sessions', undefined, { err: String(err) });
  }
  return [];
}

export function persistChatSessions(sessions: readonly ChatSession[], logger: StructuredLogger): void {
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(sessions));
    } catch (err) {
      logger.warn('Failed to save sessions to localStorage', undefined, { err: String(err) });
    }
  }

  if (typeof indexedDB !== 'undefined') {
    try {
      const req = indexedDB.open(IDB_DB_NAME, 1);
      req.onupgradeneeded = (e) => {
        const db = (e.target as IDBOpenDBRequest).result;
        if (!db.objectStoreNames.contains(IDB_STORE_NAME)) {
          db.createObjectStore(IDB_STORE_NAME, { keyPath: 'id' });
        }
      };
      req.onsuccess = (e) => {
        const db = (e.target as IDBOpenDBRequest).result;
        const tx = db.transaction(IDB_STORE_NAME, 'readwrite');
        const store = tx.objectStore(IDB_STORE_NAME);
        for (const s of sessions) {
          store.put(s);
        }
      };
    } catch {
      // Non-fatal fallback: IndexedDB unsupported or unavailable in test environments
    }
  }
}
