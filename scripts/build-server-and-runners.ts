/**
 * Node 22 Production Server & Container Runner Bundler
 *
 * Compiles:
 * 1. `server.ts` -> `dist-server/server.mjs` (externals preserved for Slim non-root prod image;
 *    verified fail-closed not to bundle standalone `lean-runner`/`femev-runner` daemons)
 * 2. `server/src/runners/lean-runner-daemon.ts` -> `docker/lean-runner/server.mjs` (self-contained ESM)
 * 3. `server/src/runners/femev-runner-daemon.ts` -> `docker/femev-runner/server.mjs` (self-contained ESM)
 */

import path from 'node:path';
import fs from 'node:fs';
import { build } from 'esbuild';

export interface BuildTarget {
  readonly name: string;
  readonly entryPoint: string;
  readonly outfile: string;
  readonly externalPackages: boolean;
}

const DEFAULT_TARGETS: readonly BuildTarget[] = [
  {
    name: 'studio-server',
    entryPoint: 'server.ts',
    outfile: 'dist-server/server.mjs',
    externalPackages: true,
  },
  {
    name: 'lean-runner-daemon',
    entryPoint: 'server/src/runners/lean-runner-daemon.ts',
    outfile: 'docker/lean-runner/server.mjs',
    externalPackages: false,
  },
  {
    name: 'femev-runner-daemon',
    entryPoint: 'server/src/runners/femev-runner-daemon.ts',
    outfile: 'docker/femev-runner/server.mjs',
    externalPackages: false,
  },
];

/**
 * Bundles the selected server and/or standalone container runner targets via esbuild.
 * For `studio-server`, fails closed if standalone runner daemon listeners are bundled
 * into `dist-server/server.mjs` (preventing `EADDRINUSE` auto-listen crashes on startup).
 */
export async function buildTargets(
  rootDir = process.cwd(),
  filterNames?: readonly string[],
): Promise<Array<{ name: string; outfile: string; bytes: number }>> {
  const results: Array<{ name: string; outfile: string; bytes: number }> = [];
  const selected = filterNames && filterNames.length > 0
    ? DEFAULT_TARGETS.filter((t) => filterNames.includes(t.name))
    : DEFAULT_TARGETS;

  for (const target of selected) {
    const absEntry = path.resolve(rootDir, target.entryPoint);
    const absOut = path.resolve(rootDir, target.outfile);
    fs.mkdirSync(path.dirname(absOut), { recursive: true });

    await build({
      entryPoints: [absEntry],
      outfile: absOut,
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node22',
      sourcemap: false,
      minify: false,
      packages: target.externalPackages ? 'external' : 'bundle',
      banner: {
        js: `// Built from ${target.entryPoint} for Node 22 ESM runtime`,
      },
    });

    if (target.name === 'studio-server') {
      const bundledSource = fs.readFileSync(absOut, 'utf8');
      if (
        /service:\s*['"](?:lean-runner|femev-runner)['"]/.test(bundledSource)
      ) {
        throw new Error(
          `CRITICAL BUNDLE ISOLATION VIOLATION: ${target.outfile} bundled a standalone runner daemon (lean-runner/femev-runner). Import pure helpers from lean-runner-audit.ts instead.`,
        );
      }
    }

    const stat = fs.statSync(absOut);
    results.push({
      name: target.name,
      outfile: target.outfile,
      bytes: stat.size,
    });
  }

  return results;
}

const isCli = process.argv[1]?.endsWith('build-server-and-runners.ts');
if (isCli) {
  const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const runnersOnly = process.argv.includes('--runners-only');
  const serverOnly = process.argv.includes('--server-only');
  const filter = runnersOnly
    ? ['lean-runner-daemon', 'femev-runner-daemon']
    : serverOnly
      ? ['studio-server']
      : args;

  buildTargets(process.cwd(), filter)
    .then((outputs) => {
      for (const item of outputs) {
        console.log(`✔ Built ${item.name} -> ${item.outfile} (${(item.bytes / 1024).toFixed(1)} KB)`);
      }
      process.exit(0);
    })
    .catch((err: unknown) => {
      console.error('❌ Server/runner build failed:', err);
      process.exit(1);
    });
}
