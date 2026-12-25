/**
 * ProjectContext Helpers
 *
 * Extracted from ProjectContext.tsx to keep ZIP extraction/validation,
 * language detection, and backend sync routines cohesive and easy to test.
 */

import { unzipSync } from 'fflate';
import type { Project, ProjectFile } from '../types/projects';
import { vfs } from '../services/vfs';
import { validateZipEntries, type ZipValidationEntry } from '../../shared/archive/zip-validator';
import { authorizedFetch } from '../services/auth/api-client';
import { API_ENDPOINTS } from '../../shared/config/api-endpoints';
import { createLogger } from '../../shared/logging/logger';
import { getErrorMessage } from '../../shared/errors/error-utils';

const logger = createLogger('project-context');

export function detectLanguage(path: string): ProjectFile['language'] {
  if (path.endsWith('.py')) return 'python';
  if (path.endsWith('.lean')) return 'lean4';
  if (path.endsWith('.md')) return 'markdown';
  if (path.endsWith('.json')) return 'json';
  if (path.endsWith('.toml')) return 'toml';
  return 'text';
}

export interface ExtractedZipProject {
  readonly ok: true;
  readonly project: Project;
  readonly arrayBuffer: ArrayBuffer;
  readonly hasPython: boolean;
  readonly hasLean: boolean;
}

export interface FailedZipProject {
  readonly ok: false;
  readonly errors: readonly string[];
}

export async function extractValidatedZipProject(
  file: File
): Promise<ExtractedZipProject | FailedZipProject> {
  const arrayBuffer = await file.arrayBuffer();
  const rawBytes = new Uint8Array(arrayBuffer);

  const unzipped = unzipSync(rawBytes);
  const entries: ZipValidationEntry[] = Object.entries(unzipped).map(([path, data]) => ({
    path,
    uncompressedSize: data.length,
    isDirectory: path.endsWith('/'),
  }));

  const validation = validateZipEntries(entries, arrayBuffer.byteLength);
  if (!validation.valid) {
    return { ok: false, errors: validation.errors };
  }

  const projectFiles: ProjectFile[] = [];
  let hasPython = false;
  let hasLean = false;
  const decoder = new TextDecoder('utf-8');

  for (const [path, data] of Object.entries(unzipped)) {
    if (path.endsWith('/')) continue;
    if (path.includes('__MACOSX') || path.endsWith('.DS_Store')) continue;

    const language = detectLanguage(path);
    if (language === 'python') hasPython = true;
    if (language === 'lean4') hasLean = true;

    projectFiles.push({
      path,
      content: decoder.decode(data),
      language,
    });
  }

  const projectType = hasPython && hasLean ? 'mixed' : hasLean ? 'lean4' : 'python';
  const now = new Date().toISOString();

  return {
    ok: true,
    arrayBuffer,
    hasPython,
    hasLean,
    project: {
      id: crypto.randomUUID(),
      name: file.name.replace(/\.zip$/i, '') || 'Imported Project',
      type: projectType,
      files: projectFiles,
      createdAt: now,
      updatedAt: now,
    },
  };
}

export async function writeProjectFilesToVfs(
  projectId: string,
  files: readonly ProjectFile[],
  clearFirst = false
): Promise<void> {
  if (clearFirst) {
    await vfs.clearProject(projectId);
  }
  for (const f of files) {
    await vfs.writeFile(projectId, f);
  }
}

export async function syncLeanSessionPin(projectId: string, pinned: boolean): Promise<void> {
  try {
    await authorizedFetch(API_ENDPOINTS.projects.leanSessionPin(projectId), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pinned }),
    });
  } catch (e: unknown) {
    logger.warn('Pin Lean session warning', undefined, { projectId, error: getErrorMessage(e) });
  }
}

export async function syncLeanProjectUpload(
  projectId: string,
  files: readonly ProjectFile[]
): Promise<void> {
  try {
    await authorizedFetch(API_ENDPOINTS.projects.leanUpload, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: projectId,
        files: files.filter((f) => f.language === 'lean4' || f.path === 'lakefile.lean'),
      }),
    });
  } catch (e: unknown) {
    logger.warn('Lean upload warning', undefined, { projectId, error: getErrorMessage(e) });
  }
}

export async function mountPythonArchiveWithFallback(
  pyodide: {
    readonly status: string;
    readonly mountZip: (buffer: ArrayBuffer) => Promise<void>;
    readonly syncFiles: (files: readonly ProjectFile[]) => Promise<void>;
  },
  arrayBuffer: ArrayBuffer,
  files: readonly ProjectFile[]
): Promise<void> {
  if (pyodide.status !== 'ready') return;
  await pyodide.mountZip(arrayBuffer).catch((err: unknown) => {
    logger.warn('Pyodide mountZip warning', undefined, { error: getErrorMessage(err) });
    return pyodide.syncFiles(files.filter((f) => f.language === 'python'));
  });
}
