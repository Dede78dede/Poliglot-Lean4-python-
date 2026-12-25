import { zipSync, type Zippable } from 'fflate';
import type { Project, ProjectFile } from '../types/projects';
import { ZIP_EXPORT_EXCLUSIONS } from '../../shared/archive/zip-validator';

const VALID_LANGUAGES = new Set(['python', 'lean4', 'markdown', 'json', 'toml', 'text']);
const VALID_PROJECT_TYPES = new Set(['python', 'lean4', 'mixed']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function parseProjectRecord(raw: unknown): Project {
  if (typeof raw !== 'object' || raw === null) {
    throw new Error('Invalid project record');
  }
  const rec = raw as Record<string, unknown>;
  if (
    typeof rec.id !== 'string' ||
    !UUID_RE.test(rec.id) ||
    typeof rec.name !== 'string' ||
    rec.name.length < 1 ||
    rec.name.length > 100 ||
    typeof rec.type !== 'string' ||
    !VALID_PROJECT_TYPES.has(rec.type) ||
    !Array.isArray(rec.files) ||
    typeof rec.createdAt !== 'string' ||
    typeof rec.updatedAt !== 'string'
  ) {
    throw new Error('Invalid project metadata');
  }
  const files: ProjectFile[] = rec.files.map((item) => {
    if (typeof item !== 'object' || item === null) throw new Error('Invalid project file');
    const f = item as Record<string, unknown>;
    if (
      typeof f.path !== 'string' ||
      f.path.length < 1 ||
      f.path.length > 500 ||
      typeof f.content !== 'string' ||
      f.content.length > 5_000_000 ||
      typeof f.language !== 'string' ||
      !VALID_LANGUAGES.has(f.language)
    ) {
      throw new Error('Invalid project file entry');
    }
    return {
      path: f.path,
      content: f.content,
      language: f.language as ProjectFile['language'],
      ...(typeof f.isDirty === 'boolean' ? { isDirty: f.isDirty } : {}),
    };
  });
  return {
    id: rec.id,
    name: rec.name,
    type: rec.type as Project['type'],
    files,
    createdAt: rec.createdAt,
    updatedAt: rec.updatedAt,
    ...(typeof rec.isPinned === 'boolean' ? { isPinned: rec.isPinned } : {}),
  };
}

const REPO_DB_NAME = 'polyglot_studio_projects';
const REPO_STORE_NAME = 'saved_projects';
const REPO_DB_VERSION = 1;

function openRepoDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(REPO_DB_NAME, REPO_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(REPO_STORE_NAME)) {
        db.createObjectStore(REPO_STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export class ProjectRepository {
  private readonly memoryRepo = new Map<string, Project>();

  async listProjects(): Promise<Project[]> {
    try {
      const db = await openRepoDb();
      return new Promise<Project[]>((resolve, reject) => {
        const tx = db.transaction(REPO_STORE_NAME, 'readonly');
        const store = tx.objectStore(REPO_STORE_NAME);
        const req = store.getAll();
        req.onsuccess = () => {
          const list = (req.result as unknown[]).map((raw) => parseProjectRecord(raw));
          for (const p of list) this.memoryRepo.set(p.id, p);
          resolve(list);
        };
        req.onerror = () => reject(req.error);
      });
    } catch {
      return Array.from(this.memoryRepo.values());
    }
  }

  async getProject(id: string): Promise<Project | null> {
    const cached = this.memoryRepo.get(id);
    if (cached) return cached;

    try {
      const db = await openRepoDb();
      return new Promise<Project | null>((resolve, reject) => {
        const tx = db.transaction(REPO_STORE_NAME, 'readonly');
        const store = tx.objectStore(REPO_STORE_NAME);
        const req = store.get(id);
        req.onsuccess = () => {
          if (!req.result) {
            resolve(null);
            return;
          }
          const p = parseProjectRecord(req.result);
          this.memoryRepo.set(id, p);
          resolve(p);
        };
        req.onerror = () => reject(req.error);
      });
    } catch {
      return null;
    }
  }

  async saveProject(project: Project): Promise<void> {
    this.memoryRepo.set(project.id, project);

    try {
      const db = await openRepoDb();
      return new Promise<void>((resolve, reject) => {
        const tx = db.transaction(REPO_STORE_NAME, 'readwrite');
        const store = tx.objectStore(REPO_STORE_NAME);
        const req = store.put(project);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      });
    } catch {
      // Memory fallback active
    }
  }

  async deleteProject(id: string): Promise<void> {
    this.memoryRepo.delete(id);

    try {
      const db = await openRepoDb();
      return new Promise<void>((resolve, reject) => {
        const tx = db.transaction(REPO_STORE_NAME, 'readwrite');
        const store = tx.objectStore(REPO_STORE_NAME);
        const req = store.delete(id);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      });
    } catch {
      // Memory fallback active
    }
  }

  exportProjectAsZip(project: Project): Blob {
    const zipData: Zippable = {};
    const encoder = new TextEncoder();

    for (const file of project.files) {
      // Check exclusion list
      const isExcluded = ZIP_EXPORT_EXCLUSIONS.some((exc) => file.path.includes(exc));
      if (isExcluded) continue;

      // Robust path normalization (POSIX format, no leading slashes, no backslashes)
      const cleanPath = file.path.replace(/\\/g, '/').replace(/^\/+/, '');
      const pathSegments = cleanPath.split('/').filter(Boolean);
      if (pathSegments.length === 0) continue;

      let currentLevel = zipData as Record<string, unknown>;

      for (let i = 0; i < pathSegments.length; i++) {
        const segment = pathSegments[i];
        if (segment === undefined) continue;
        if (i === pathSegments.length - 1) {
          // File data as Uint8Array
          currentLevel[segment] = encoder.encode(file.content);
        } else {
          const existing = currentLevel[segment];
          if (typeof existing !== 'object' || existing === null || existing instanceof Uint8Array) {
            currentLevel[segment] = {};
          }
          currentLevel = currentLevel[segment] as Record<string, unknown>;
        }
      }
    }

    const zippedBytes = zipSync(zipData, { level: 6 });
    return new Blob([zippedBytes], { type: 'application/zip' });
  }

  triggerDownload(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }
}

export const projectRepository = new ProjectRepository();
