/**
 * Archive Blueprint Staging Migration Helper (Sprint 2 MIG-04)
 *
 * Migrates legacy `blueprint/dag.json` records inside staging before a restored
 * archive is exposed, preserving raw quarantined records in `quarantine.json`.
 */

import fs from 'node:fs';
import path from 'node:path';
import * as fflate from 'fflate';
import { BridgeError } from '../../../../shared/errors/bridge-error';
import {
  migrateWorkspaceHashesToV2,
  type HashMigrationReport,
} from '../../../../shared/collaboration/hash-migration';
import type { ArchonWorkspace } from '../../../../shared/types/blueprint';
import { TOOLCHAIN_VERSIONS } from '../../../../shared/config/toolchain-policy';

export function stageAndMigrateArchiveBlueprint(
  blueprintEntry: Uint8Array | undefined,
  workspaceId: string,
  destDir: string,
  stagingDir: string,
  correlationId: string,
): HashMigrationReport | undefined {
  if (!blueprintEntry || blueprintEntry.byteLength === 0) {
    return undefined;
  }

  let parsedDag: Partial<ArchonWorkspace>;
  try {
    parsedDag = JSON.parse(fflate.strFromU8(blueprintEntry)) as Partial<ArchonWorkspace>;
  } catch {
    throw new BridgeError('WORKSPACE_ARCHIVE_INVALID', correlationId, {
      reason: 'Corrupted blueprint/dag.json inside workspace archive.',
    });
  }

  if (!parsedDag || !Array.isArray(parsedDag.nodes) || !Array.isArray(parsedDag.roadmap) || !parsedDag.budget) {
    return undefined;
  }

  const candidateWs: ArchonWorkspace = {
    id: parsedDag.id || workspaceId,
    name: parsedDag.name || workspaceId,
    description: parsedDag.description || '',
    rootPath: parsedDag.rootPath || destDir,
    toolchain: parsedDag.toolchain || TOOLCHAIN_VERSIONS.archiveDefault,
    createdAt: parsedDag.createdAt || Date.now(),
    updatedAt: parsedDag.updatedAt || Date.now(),
    budget: parsedDag.budget,
    nodes: parsedDag.nodes,
    edges: Array.isArray(parsedDag.edges) ? parsedDag.edges : [],
    ledger: Array.isArray(parsedDag.ledger) ? parsedDag.ledger : [],
    roadmap: parsedDag.roadmap,
    collaborators: Array.isArray(parsedDag.collaborators) ? parsedDag.collaborators : [],
  };

  const migrated = migrateWorkspaceHashesToV2(candidateWs, { tenantId: workspaceId });
  const migratedDagDir = path.resolve(stagingDir, '__migrated_blueprint');
  fs.mkdirSync(migratedDagDir, { recursive: true });
  fs.writeFileSync(
    path.resolve(migratedDagDir, 'dag.json'),
    JSON.stringify(migrated.workspace, null, 2),
    'utf-8',
  );
  if (migrated.report.quarantinedNodes.length > 0) {
    fs.writeFileSync(
      path.resolve(migratedDagDir, 'quarantine.json'),
      JSON.stringify(migrated.report.quarantinedNodes, null, 2),
      'utf-8',
    );
  }
  return migrated.report;
}

export function throwForInvalidArchiveInspection(
  errors: readonly string[],
  correlationId: string,
): never {
  if (errors.some((e) => e.includes('newer than supported'))) {
    throw new BridgeError('WORKSPACE_ARCHIVE_SCHEMA_TOO_NEW', correlationId, { errors });
  }
  if (errors.some((e) => e.includes('Checksum mismatch'))) {
    throw new BridgeError('WORKSPACE_ARCHIVE_CHECKSUM_MISMATCH', correlationId, { errors });
  }
  throw new BridgeError('WORKSPACE_ARCHIVE_INVALID', correlationId, { errors });
}

export function stageAndVerifyArchiveEntries(
  unzipped: Record<string, Uint8Array>,
  manifestFiles: readonly { path: string; sha256: string }[],
  stagingDir: string,
  computeSha256: (data: Uint8Array) => string,
  correlationId: string,
): number {
  const vfsPrefix = 'vfs/';
  let restoredCount = 0;

  for (const archiveFilePath of Object.keys(unzipped)) {
    if (!archiveFilePath.startsWith(vfsPrefix)) continue;
    const entryData = unzipped[archiveFilePath];
    if (!entryData) continue;
    const relPath = archiveFilePath.slice(vfsPrefix.length);
    const stagingFile = path.resolve(stagingDir, relPath);
    fs.mkdirSync(path.dirname(stagingFile), { recursive: true });
    fs.writeFileSync(stagingFile, entryData);
    restoredCount++;
  }

  for (const entry of manifestFiles) {
    if (!entry.path.startsWith(vfsPrefix)) continue;
    const relPath = entry.path.slice(vfsPrefix.length);
    const stagingFile = path.resolve(stagingDir, relPath);
    const actualSha = computeSha256(fs.readFileSync(stagingFile));
    if (actualSha !== entry.sha256) {
      throw new BridgeError('WORKSPACE_ARCHIVE_CHECKSUM_MISMATCH', correlationId, {
        path: relPath,
        expected: entry.sha256,
        actual: actualSha,
      });
    }
  }

  return restoredCount;
}

export function applyStagedArchiveEntries(
  unzipped: Record<string, Uint8Array>,
  stagingDir: string,
  destDir: string,
  conflictPolicy: string,
  correlationId: string,
): void {
  const vfsPrefix = 'vfs/';
  if (!fs.existsSync(destDir)) {
    fs.mkdirSync(destDir, { recursive: true });
  }

  for (const archiveFilePath of Object.keys(unzipped)) {
    if (!archiveFilePath.startsWith(vfsPrefix)) continue;
    const relPath = archiveFilePath.slice(vfsPrefix.length);
    const stagingFile = path.resolve(stagingDir, relPath);
    const destFile = path.resolve(destDir, relPath);
    const destRel = path.relative(destDir, destFile);
    if (!destRel || destRel.startsWith('..') || path.isAbsolute(destRel)) {
      throw new BridgeError('WORKSPACE_ARCHIVE_INVALID', correlationId, {
        reason: `Archive path escapes destination workspace: ${relPath}`,
      });
    }
    fs.mkdirSync(path.dirname(destFile), { recursive: true });
    if (fs.existsSync(destFile) && conflictPolicy === 'rename') {
      fs.renameSync(destFile, `${destFile}.bak`);
    }
    fs.copyFileSync(stagingFile, destFile);
  }

  const migratedDagFile = path.resolve(stagingDir, '__migrated_blueprint', 'dag.json');
  if (fs.existsSync(migratedDagFile)) {
    const bpDestDir = path.resolve(destDir, '.polyglot-blueprint');
    fs.mkdirSync(bpDestDir, { recursive: true });
    fs.copyFileSync(migratedDagFile, path.resolve(bpDestDir, 'dag.json'));
    const qFile = path.resolve(stagingDir, '__migrated_blueprint', 'quarantine.json');
    if (fs.existsSync(qFile)) {
      fs.copyFileSync(qFile, path.resolve(bpDestDir, 'quarantine.json'));
    }
  }
}
