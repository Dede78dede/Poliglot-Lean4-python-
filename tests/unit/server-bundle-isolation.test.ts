/**
 * Studio Server Bundle Isolation Regression Tests
 *
 * Ensures standalone container runner daemons (lean-runner-daemon.ts /
 * femev-runner-daemon.ts) are never imported by production server modules.
 * Importing them caused esbuild to bundle `isMainEntry()` auto-listen code into
 * `dist-server/server.mjs`, causing immediate EADDRINUSE crashes on port 3000 in
 * both Playwright W4 and Docker Compose G1/G2.
 */

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildTargets } from '../../scripts/build-server-and-runners';

const ROOT_DIR = process.cwd();

function collectTsFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTsFiles(full));
    } else if (entry.isFile() && /\.(?:ts|tsx|mjs|js)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

describe('Studio Server Bundle Isolation (no bundled runner daemon auto-listen)', () => {
  it('prevents server.ts and server/src modules outside runners/ from importing runner daemons', () => {
    const serverFiles = [
      path.join(ROOT_DIR, 'server.ts'),
      ...collectTsFiles(path.join(ROOT_DIR, 'server', 'src')),
    ].filter((file) => !file.includes(`${path.sep}runners${path.sep}`));

    const offenders: string[] = [];
    const daemonImportRe = /(?:from|import)\s*['"][^'"]*(?:lean-runner-daemon|femev-runner-daemon)['"]/;

    for (const file of serverFiles) {
      const content = fs.readFileSync(file, 'utf8');
      if (daemonImportRe.test(content)) {
        offenders.push(path.relative(ROOT_DIR, file));
      }
    }

    expect(offenders).toEqual([]);
  });

  it('builds dist-server/server.mjs without bundling lean-runner or femev-runner daemon listeners', async () => {
    const bundlePath = path.join(ROOT_DIR, 'dist-server', 'server.mjs');
    if (!fs.existsSync(bundlePath)) {
      const built = await buildTargets(ROOT_DIR, ['studio-server']);
      expect(built).toHaveLength(1);
    }

    const bundleSrc = fs.readFileSync(bundlePath, 'utf8');
    expect(bundleSrc).not.toMatch(/service:\s*['"]lean-runner['"]/);
    expect(bundleSrc).not.toMatch(/service:\s*['"]femev-runner['"]/);
    expect(bundleSrc).not.toContain('createLeanRunnerServer');
    expect(bundleSrc).not.toContain('createFemevRunnerServer');
  });
});
