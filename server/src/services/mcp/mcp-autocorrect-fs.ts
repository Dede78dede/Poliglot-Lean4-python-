/**
 * Filesystem Containment & Deterministic Autocorrect Helpers for Server MCP Tools (Sprint 4 MCP-01)
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createLogger } from '../../../../shared/logging/logger';

const logger = createLogger('mcp-autocorrect-fs');

export function sha256Hex(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

export function assertWorkspaceFileContained(
  workspaceRoot: string,
  rawFilePath: string,
):
  | { readonly ok: true; readonly resolvedRoot: string; readonly resolvedFile: string }
  | { readonly ok: false; readonly error: string } {
  if (!rawFilePath || rawFilePath.includes('\0') || path.isAbsolute(rawFilePath)) {
    return {
      ok: false,
      error: `PATH_TRAVERSAL_BLOCKED: Target path must be a safe relative path (${rawFilePath}).`,
    };
  }
  const resolvedRoot = fs.existsSync(workspaceRoot)
    ? fs.realpathSync(workspaceRoot)
    : path.resolve(workspaceRoot);
  const candidate = path.resolve(resolvedRoot, rawFilePath);
  const rel = path.relative(resolvedRoot, candidate);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    return {
      ok: false,
      error: `PATH_TRAVERSAL_BLOCKED: Target escapes workspace root (${rawFilePath}).`,
    };
  }

  let probe = candidate;
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  if (fs.existsSync(probe)) {
    const probeRel = path.relative(resolvedRoot, fs.realpathSync(probe));
    if (probeRel.startsWith('..') || path.isAbsolute(probeRel)) {
      return {
        ok: false,
        error: `PATH_TRAVERSAL_BLOCKED: Symlink target escapes workspace root (${rawFilePath}).`,
      };
    }
  }

  if (fs.existsSync(candidate) && fs.lstatSync(candidate).isSymbolicLink()) {
    const realRel = path.relative(resolvedRoot, fs.realpathSync(candidate));
    if (realRel.startsWith('..') || path.isAbsolute(realRel)) {
      return {
        ok: false,
        error: `PATH_TRAVERSAL_BLOCKED: Symlink escapes workspace root (${rawFilePath}).`,
      };
    }
  }

  return { ok: true, resolvedRoot, resolvedFile: candidate };
}

export function writeFileAtomicSync(targetPath: string, content: string): void {
  const dir = path.dirname(targetPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${targetPath}.mcp-tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  try {
    fs.writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch (cleanupErr) {
      logger.warn(`Failed to clean temp file ${tmpPath}: ${cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr)}`);
    }
    throw err;
  }
}

export function computeDeterministicAutocorrect(
  source: string,
  filePath: string,
): {
  readonly nextContent: string;
  readonly diff: string;
  readonly rulesApplied: readonly string[];
} {
  const rulesApplied: string[] = [];
  let working = source;

  if (working.includes('\r\n')) {
    working = working.replace(/\r\n/g, '\n');
    rulesApplied.push('L1_NORMALIZE_EOL');
  }

  const lines = working.split('\n');
  const nextLines: string[] = [];
  let expandedImports = false;
  let trimmedWhitespace = false;

  for (const rawLine of lines) {
    const trimmedRight = rawLine.replace(/[ \t]+$/, '');
    if (trimmedRight !== rawLine) {
      trimmedWhitespace = true;
    }

    if (filePath.endsWith('.py')) {
      const importMatch = /^import\s+([A-Za-z0-9_.,\s]+)$/.exec(trimmedRight);
      if (importMatch && importMatch[1] && importMatch[1].includes(',')) {
        const modules = importMatch[1]
          .split(',')
          .map((m) => m.trim())
          .filter((m) => m.length > 0)
          .sort((a, b) => a.localeCompare(b));
        for (const mod of modules) {
          nextLines.push(`import ${mod}`);
        }
        expandedImports = true;
        continue;
      }
    }

    nextLines.push(trimmedRight);
  }

  if (trimmedWhitespace) rulesApplied.push('L1_TRIM_TRAILING_WHITESPACE');
  if (expandedImports) rulesApplied.push('L2_IMPORT_SPLIT_AND_SORT');

  let nextContent = nextLines.join('\n');
  if (nextContent.length > 0 && !nextContent.endsWith('\n')) {
    nextContent += '\n';
    rulesApplied.push('L1_TRAILING_NEWLINE');
  }

  const oldLines = source.replace(/\r\n/g, '\n').split('\n');
  const newLines = nextContent.split('\n');
  const diffLines: string[] = [`--- a/${filePath}`, `+++ b/${filePath}`];
  if (source === nextContent) {
    diffLines.push('@@ -0,0 +0,0 @@ (no changes)');
  } else {
    diffLines.push(`@@ -1,${oldLines.length} +1,${newLines.length} @@`);
    const maxLen = Math.max(oldLines.length, newLines.length);
    for (let i = 0; i < maxLen; i++) {
      const prev = oldLines[i];
      const curr = newLines[i];
      if (prev === curr) {
        if (prev !== undefined) diffLines.push(` ${prev}`);
      } else {
        if (prev !== undefined) diffLines.push(`-${prev}`);
        if (curr !== undefined) diffLines.push(`+${curr}`);
      }
    }
  }

  return {
    nextContent,
    diff: diffLines.join('\n') + '\n',
    rulesApplied,
  };
}
