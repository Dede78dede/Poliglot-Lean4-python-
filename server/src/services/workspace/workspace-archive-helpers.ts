import fs from 'node:fs';
import path from 'node:path';
import * as fflate from 'fflate';
import {
  POLYGLOT_ARCHIVE_VERSION,
  type PolyglotManifest,
  type WorkspaceExportOptions,
} from '../../../../shared/types/workspace-archive-format';
import { ZIP_LIMITS } from '../../../../shared/archive/zip-validator';
import { TOOLCHAIN_VERSIONS } from '../../../../shared/config/toolchain-policy';
import { BridgeError } from '../../../../shared/errors/bridge-error';

export interface ManifestFileEntry {
  path: string;
  sha256: string;
  sizeBytes: number;
}

export interface ArchiveExtraSections {
  settings?: unknown;
  flags?: unknown;
  audit?: unknown;
  bibliography?: unknown;
  blueprint?: unknown;
  collaboration?: Record<string, Uint8Array>;
}

export type Sha256Fn = (data: Uint8Array | string) => string;

export interface ArchiveAccumulator {
  zipEntries: Record<string, Uint8Array>;
  manifestEntries: ManifestFileEntry[];
  sha256Lines: string[];
}

export function isIllegalArchivePath(relPath: string): boolean {
  return (
    relPath.includes('..') ||
    relPath.startsWith('/') ||
    relPath.startsWith('\\') ||
    relPath.includes('\0')
  );
}

function recordArchiveEntry(
  acc: ArchiveAccumulator,
  entryPath: string,
  data: Uint8Array,
  computeSha256: Sha256Fn
): void {
  const sha256 = computeSha256(data);
  acc.zipEntries[entryPath] = data;
  acc.manifestEntries.push({ path: entryPath, sha256, sizeBytes: data.byteLength });
  acc.sha256Lines.push(`${sha256}  ${entryPath}`);
}

export function appendVfsEntries(
  acc: ArchiveAccumulator,
  vfsFiles: Record<string, string | Uint8Array>,
  computeSha256: Sha256Fn,
  correlationId: string
): void {
  const sortedVfsPaths = Object.keys(vfsFiles).sort();
  for (const relPath of sortedVfsPaths) {
    if (isIllegalArchivePath(relPath)) {
      throw new BridgeError('WORKSPACE_ARCHIVE_INVALID', correlationId, {
        reason: `Illegal path in workspace file: ${relPath}`,
      });
    }

    const raw = vfsFiles[relPath];
    if (raw === undefined) continue;
    const data = typeof raw === 'string' ? fflate.strToU8(raw) : raw;

    if (data.byteLength > ZIP_LIMITS.MAX_FILE_UNCOMPRESSED_BYTES) {
      throw new BridgeError('WORKSPACE_ARCHIVE_INVALID', correlationId, {
        reason: `File ${relPath} exceeds maximum uncompressed size of 5 MiB`,
      });
    }

    recordArchiveEntry(acc, `vfs/${relPath}`, data, computeSha256);
  }
}

export function appendExtraSectionEntries(
  acc: ArchiveAccumulator,
  extraSections: ArchiveExtraSections,
  computeSha256: Sha256Fn
): void {
  const sectionsToInclude: [string, unknown][] = [
    ['settings/polyglot-settings.json', extraSections.settings || {}],
    ['flags.json', extraSections.flags || {}],
    ['audit/polyglot-audit-log.json', extraSections.audit || []],
    ['bibliography/bibliography.json', extraSections.bibliography || []],
    ['blueprint/dag.json', extraSections.blueprint || {}],
  ];

  for (const [secPath, secData] of sectionsToInclude) {
    const jsonStr = JSON.stringify(secData, null, 2);
    recordArchiveEntry(acc, secPath, fflate.strToU8(jsonStr), computeSha256);
  }
}

export function appendCollaborationEntries(
  acc: ArchiveAccumulator,
  collaboration: Record<string, Uint8Array> | undefined,
  computeSha256: Sha256Fn
): void {
  if (!collaboration) return;
  const collabKeys = Object.keys(collaboration).sort();
  for (const k of collabKeys) {
    const data = collaboration[k];
    if (!data) continue;
    recordArchiveEntry(acc, `collaboration/${k}`, data, computeSha256);
  }
}

export function buildArchiveManifest(
  options: WorkspaceExportOptions,
  workspaceId: string,
  workspaceName: string,
  manifestEntries: ManifestFileEntry[]
): PolyglotManifest {
  manifestEntries.sort((a, b) => a.path.localeCompare(b.path));
  return {
    schemaVersion: POLYGLOT_ARCHIVE_VERSION,
    workspaceId,
    workspaceName,
    createdAt: '2026-10-30T00:00:00.000Z',
    appVersion: '1.1.0',
    gitRef: options.gitRef,
    files: manifestEntries,
    integrity: {
      algorithm: 'sha256',
      checksumFile: 'SHA256SUMS',
    },
  };
}

export function checkTotalUncompressedSize(
  zipEntries: Record<string, Uint8Array>,
  correlationId: string
): void {
  let totalUncompressed = 0;
  for (const k of Object.keys(zipEntries)) {
    const entry = zipEntries[k];
    if (entry) {
      totalUncompressed += entry.byteLength;
    }
  }
  if (totalUncompressed > ZIP_LIMITS.MAX_TOTAL_UNCOMPRESSED_BYTES) {
    throw new BridgeError('WORKSPACE_ARCHIVE_INVALID', correlationId, {
      reason: `Total uncompressed workspace size (${totalUncompressed} bytes) exceeds manual limit of 50 MiB`,
    });
  }
}

export function packDeterministicZip(
  zipEntries: Record<string, Uint8Array>,
  deterministicDate: Date
): Uint8Array {
  const fflateInput: fflate.AsyncZippable = {};
  const sortedKeys = Object.keys(zipEntries).sort();
  for (const k of sortedKeys) {
    const entry = zipEntries[k];
    if (entry) {
      fflateInput[k] = [entry, { mtime: deterministicDate }];
    }
  }
  return fflate.zipSync(fflateInput as fflate.Zippable);
}

export function parseChecksumLine(line: string): { expectedSha: string; filePath: string } | null {
  const twoSpaceMatch = /^([0-9a-fA-F]{64})\s{2}(.+)$/.exec(line);
  const parts =
    twoSpaceMatch && twoSpaceMatch[1] && twoSpaceMatch[2]
      ? [twoSpaceMatch[1], twoSpaceMatch[2]]
      : line.split(/\s+/);
  if (parts.length < 2) return null;
  const expectedSha = parts[0];
  const filePath = twoSpaceMatch ? parts[1] : parts.slice(1).join(' ');
  if (!expectedSha || !filePath) return null;
  return { expectedSha, filePath };
}

export function verifyArchiveChecksums(
  unzipped: Record<string, Uint8Array>,
  computeSha256: Sha256Fn,
  errors: string[]
): void {
  const sumsBytes = unzipped['SHA256SUMS'];
  if (!sumsBytes) {
    errors.push('Missing SHA256SUMS checksum file');
    return;
  }
  const sumsText = fflate.strFromU8(sumsBytes);
  const lines = sumsText.split('\n').filter((l) => l.trim().length > 0);
  for (const line of lines) {
    const parsed = parseChecksumLine(line);
    if (!parsed) continue;
    const fileData = unzipped[parsed.filePath];
    if (!fileData) {
      errors.push(`File ${parsed.filePath} listed in SHA256SUMS is missing in archive`);
      continue;
    }
    const actualSha = computeSha256(fileData);
    if (actualSha !== parsed.expectedSha) {
      errors.push(
        `Checksum mismatch for ${parsed.filePath}: expected ${parsed.expectedSha}, got ${actualSha}`
      );
    }
  }
}

export function collectArchiveSections(unzipped: Record<string, Uint8Array>): string[] {
  const sections = new Set<string>();
  for (const p of Object.keys(unzipped)) {
    const rootPart = p.split('/')[0];
    if (rootPart) {
      sections.add(rootPart);
    }
  }
  return Array.from(sections);
}

export function parseArchiveManifest(
  unzipped: Record<string, Uint8Array>,
  errors: string[]
): PolyglotManifest | null {
  const manifestBytes = unzipped['manifest.json'];
  if (!manifestBytes) {
    errors.push('Missing manifest.json in archive root');
    return null;
  }
  try {
    const manifestStr = fflate.strFromU8(manifestBytes);
    return JSON.parse(manifestStr) as PolyglotManifest;
  } catch {
    errors.push('Failed to parse manifest.json as valid JSON');
    return null;
  }
}

export function readDirRecursiveIntoMap(
  dir: string,
  vfsFiles: Record<string, string | Uint8Array>,
  base = ''
): void {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    const relPath = base ? `${base}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      readDirRecursiveIntoMap(fullPath, vfsFiles, relPath);
    } else {
      vfsFiles[relPath] = fs.readFileSync(fullPath);
    }
  }
}

export function formatStandaloneInspection(manifest: PolyglotManifest | undefined): {
  manifest: Record<string, unknown>;
  files: Array<{ path: string; sha256?: string }>;
} {
  const manifestRecord: Record<string, unknown> = manifest ? { ...manifest } : {};
  const files =
    manifest?.files.map((f) => ({
      path: f.path.startsWith('vfs/') ? f.path.slice(4) : f.path,
      sha256: f.sha256,
    })) ?? [];
  const manifestToolchain =
    typeof manifestRecord['toolchain'] === 'string'
      ? manifestRecord['toolchain']
      : TOOLCHAIN_VERSIONS.archiveDefault;

  return {
    manifest: {
      format: 'polyglot-workspace',
      version: manifest?.schemaVersion || '1.0.0',
      toolchain: manifestToolchain,
      exportedAt: manifest?.createdAt,
      fileCount: files.length,
      ...manifestRecord,
    },
    files,
  };
}
