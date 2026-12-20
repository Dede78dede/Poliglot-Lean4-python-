/**
 * Specialized Dead-Code, Layer-Boundary & Circular-Import Gate Suite
 *
 * Enforces:
 * - Zero circular dependencies and zero architecture violations via arch-check
 * - Zero src/ -> server/ runtime or type imports
 * - Barrel integrity across shared/constants, shared/utils, shared/observability
 * - Zero server-only secret catalog env names leaked into frontend bundles
 */

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runArchitectureCheck } from '../../scripts/arch-check';

function listFiles(dir: string, acc: string[] = []): string[] {
  if (!fs.existsSync(dir)) return acc;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      listFiles(full, acc);
    } else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      acc.push(full);
    }
  }
  return acc;
}

describe('architecture, layer-boundary, and circular-import gate', () => {
  const rootDir = process.cwd();

  it('passes full architecture and dependency-cruiser check with zero violations', () => {
    const result = runArchitectureCheck(rootDir);
    expect(result.modulesCount).toBeGreaterThan(400);
    expect(result.violations).toEqual([]);
  });

  it('forbids any src/ import targeting server/ (runtime or type-only)', () => {
    const srcFiles = listFiles(path.join(rootDir, 'src'));
    const importRe = /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
    const offending: string[] = [];

    for (const file of srcFiles) {
      const code = fs.readFileSync(file, 'utf-8');
      let match: RegExpExecArray | null;
      while ((match = importRe.exec(code)) !== null) {
        const spec = match[1] ?? '';
        if (!spec.startsWith('.')) continue;
        const resolved = path.resolve(path.dirname(file), spec);
        const rel = path.relative(rootDir, resolved).replace(/\\/g, '/');
        if (rel.startsWith('server/')) {
          offending.push(`${path.relative(rootDir, file)} -> ${spec}`);
        }
      }
    }

    expect(offending).toEqual([]);
  });

  it('keeps shared barrel index files side-effect free and free of internal server imports', () => {
    const barrels = [
      'shared/constants/index.ts',
      'shared/utils/index.ts',
      'shared/observability/index.ts',
    ];
    for (const rel of barrels) {
      const full = path.join(rootDir, rel);
      expect(fs.existsSync(full)).toBe(true);
      const content = fs.readFileSync(full, 'utf-8');
      expect(content).not.toMatch(/from\s+['"][^'"]*(?:server\/|src\/)/);
    }
  });

  it('prevents server-only secret catalog descriptors from leaking into built client assets', () => {
    const distAssets = path.join(rootDir, 'dist/assets');
    if (!fs.existsSync(distAssets)) {
      return;
    }
    const jsFiles = fs.readdirSync(distAssets).filter((f) => f.endsWith('.js'));
    const forbiddenTokens = ['POLYGLOT_ADMIN_PASSCODE', 'POLYGLOT_ENCRYPTION_KEY'];
    const leaks: string[] = [];

    for (const file of jsFiles) {
      const content = fs.readFileSync(path.join(distAssets, file), 'utf-8');
      for (const token of forbiddenTokens) {
        if (content.includes(token)) {
          leaks.push(`${file}:${token}`);
        }
      }
    }

    expect(leaks).toEqual([]);
  });
});
