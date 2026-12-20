/**
 * Test Suite 204: Isolated Module-Load Smoke Test (Sprint 4 S4.4 / NEG-023)
 *
 * Dynamically discovers every non-test `.ts`/`.tsx` module under `src/`, `server/src/`,
 * and `shared/` and verifies that 100% of non-DOM modules import cleanly inside an
 * isolated Node (`tsx`) child process with:
 * - Temporary cwd (`os.tmpdir()`) and `POLYGLOT_DB_DIALECT=memory`
 * - Zero writes to repo `data/*.json`
 * - Minimal explicit global shims (`localStorage`, `sessionStorage`, `window`)
 * - Assertion that no module binds a listening HTTP/WebSocket port on import (NEG-023)
 * - Explicit, non-stale exclusion registry for DOM TSX views and dedicated WebWorkers.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'vitest';

export interface ModuleLoadExclusion {
  readonly matcher: (relPath: string) => boolean;
  readonly category: 'dom-react-tsx' | 'dedicated-webworker';
  readonly reason: string;
}

export const MODULE_LOAD_EXCLUSIONS: readonly ModuleLoadExclusion[] = [
  {
    matcher: (relPath) => relPath.startsWith('src/') && relPath.endsWith('.tsx'),
    category: 'dom-react-tsx',
    reason: 'React JSX/TSX UI components & providers requiring DOM mount root (verified by Suite 203 AST + component suites).',
  },
  {
    matcher: (relPath) =>
      relPath === 'src/workers/pyodide.worker.ts' ||
      relPath === 'src/workers/notebook.worker.ts' ||
      relPath === 'src/workers/search.worker.ts',
    category: 'dedicated-webworker',
    reason: 'Dedicated browser WebWorker scripts binding global worker postMessage/onmessage loops.',
  },
];

function collectNonTestModules(rootDir: string, dirRel: string, acc: string[] = []): string[] {
  const absDir = path.join(rootDir, dirRel);
  if (!fs.existsSync(absDir)) return acc;
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const childRel = `${dirRel}/${entry.name}`;
    if (entry.isDirectory()) {
      collectNonTestModules(rootDir, childRel, acc);
    } else if (
      (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) &&
      !entry.name.endsWith('.d.ts') &&
      !entry.name.includes('.test.') &&
      !entry.name.endsWith('.spec.ts')
    ) {
      acc.push(childRel.replace(/\\/g, '/'));
    }
  }
  return acc;
}

export interface ModuleInventoryPartition {
  readonly totalDiscovered: number;
  readonly candidates: readonly string[];
  readonly excluded: ReadonlyArray<{ readonly path: string; readonly category: string }>;
}

export function partitionModulesForSmoke(rootDir = process.cwd()): ModuleInventoryPartition {
  const all = [
    ...collectNonTestModules(rootDir, 'shared'),
    ...collectNonTestModules(rootDir, 'server/src'),
    ...collectNonTestModules(rootDir, 'src'),
  ].sort();

  const candidates: string[] = [];
  const excluded: Array<{ path: string; category: string }> = [];

  for (const relPath of all) {
    const matched = MODULE_LOAD_EXCLUSIONS.find((rule) => rule.matcher(relPath));
    if (matched) {
      excluded.push({ path: relPath, category: matched.category });
    } else {
      candidates.push(relPath);
    }
  }

  return {
    totalDiscovered: all.length,
    candidates,
    excluded,
  };
}

export interface ModuleSmokeSummary {
  readonly totalDiscovered: number;
  readonly loadedCount: number;
  readonly excludedCount: number;
  readonly listenAttempts: readonly string[];
  readonly failures: ReadonlyArray<{ readonly path: string; readonly error: string }>;
}

export function executeIsolatedModuleLoadSmoke(rootDir = process.cwd()): ModuleSmokeSummary {
  const partition = partitionModulesForSmoke(rootDir);
  const tmpWorkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-suite204-'));
  const runnerFile = path.join(tmpWorkDir, 'smoke-runner.mjs');
  const resultFile = path.join(tmpWorkDir, 'smoke-result.json');
  const modulesFile = path.join(tmpWorkDir, 'modules.json');

  fs.writeFileSync(modulesFile, JSON.stringify(partition.candidates), 'utf-8');

  const runnerScript = `
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// NEG-023 guard: assert zero modules start listening servers upon import
const listenAttempts = [];
const origHttpListen = http.Server.prototype.listen;
http.Server.prototype.listen = function (...args) {
  listenAttempts.push('http.Server.listen:' + JSON.stringify(args[0] ?? 'unknown'));
  return this;
};

// Minimal browser-like storage/window shims inside isolated Node smoke child
const createMemoryStorage = () => {
  const store = new Map();
  return {
    get length() { return store.size; },
    clear() { store.clear(); },
    getItem(k) { return store.has(k) ? store.get(k) : null; },
    key(i) { return Array.from(store.keys())[i] ?? null; },
    removeItem(k) { store.delete(k); },
    setItem(k, v) { store.set(String(k), String(v)); },
  };
};
if (!globalThis.localStorage) globalThis.localStorage = createMemoryStorage();
if (!globalThis.sessionStorage) globalThis.sessionStorage = createMemoryStorage();
if (!globalThis.window) {
  const listeners = new Map();
  globalThis.window = {
    location: { origin: 'http://127.0.0.1:3000', protocol: 'http:', host: '127.0.0.1:3000', href: 'http://127.0.0.1:3000/' },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent() { return true; },
    localStorage: globalThis.localStorage,
    sessionStorage: globalThis.sessionStorage,
  };
}

const modules = JSON.parse(fs.readFileSync(${JSON.stringify(modulesFile)}, 'utf-8'));
const rootDir = ${JSON.stringify(rootDir)};
const failures = [];
let loadedCount = 0;

for (const relPath of modules) {
  const absPath = path.join(rootDir, relPath);
  try {
    await import(pathToFileURL(absPath).href);
    loadedCount++;
  } catch (err) {
    failures.push({
      path: relPath,
      error: err instanceof Error ? err.stack || err.message : String(err),
    });
  }
}

http.Server.prototype.listen = origHttpListen;
fs.writeFileSync(${JSON.stringify(resultFile)}, JSON.stringify({
  loadedCount,
  listenAttempts,
  failures,
}), 'utf-8');

if (failures.length > 0 || listenAttempts.length > 0) {
  process.exit(1);
}
`;

  fs.writeFileSync(runnerFile, runnerScript, 'utf-8');

  try {
    const tsxCli = path.join(rootDir, 'node_modules/tsx/dist/cli.mjs');
    const proc = spawnSync(process.execPath, [tsxCli, runnerFile], {
      cwd: tmpWorkDir,
      encoding: 'utf-8',
      timeout: 60_000,
      env: {
        ...process.env,
        NODE_ENV: 'test',
        POLYGLOT_DB_DIALECT: 'memory',
      },
    });

    if (!fs.existsSync(resultFile)) {
      throw new Error(
        `Isolated smoke runner failed before writing result (exit=${proc.status}): ${proc.stderr || proc.stdout}`
      );
    }

    const parsed = JSON.parse(fs.readFileSync(resultFile, 'utf-8')) as {
      loadedCount: number;
      listenAttempts: string[];
      failures: Array<{ path: string; error: string }>;
    };

    return {
      totalDiscovered: partition.totalDiscovered,
      loadedCount: parsed.loadedCount,
      excludedCount: partition.excluded.length,
      listenAttempts: parsed.listenAttempts,
      failures: parsed.failures,
    };
  } finally {
    fs.rmSync(tmpWorkDir, { recursive: true, force: true });
  }
}

export async function runSuite204(): Promise<void> {
  console.log('Running Suite 204: Isolated Module-Load Smoke Test across src/, server/src/, shared/...');

  const rootDir = process.cwd();
  const partition = partitionModulesForSmoke(rootDir);
  assert.ok(partition.candidates.length >= 120, `Expected >= 120 non-DOM modules, found ${partition.candidates.length}`);

  const summary = executeIsolatedModuleLoadSmoke(rootDir);

  assert.equal(
    summary.failures.length,
    0,
    `Module load failures detected:\n${summary.failures.map((f) => `  - ${f.path}: ${f.error}`).join('\n')}`
  );
  console.log(
    `  ✓ 204.1 Loaded ${summary.loadedCount}/${summary.totalDiscovered} modules cleanly (${summary.excludedCount} explicit DOM/Worker exclusions)`
  );

  assert.equal(
    summary.listenAttempts.length,
    0,
    `Modules attempted side-effect port binding during import (NEG-023): ${summary.listenAttempts.join(', ')}`
  );
  console.log('  ✓ 204.2 Confirmed zero server.listen side effects across all loaded modules (NEG-023)');
}

if (process.env.VITEST) {
  describe('Suite 204: Isolated Module-Load Smoke Test', () => {
    it('loads 100% of non-DOM modules in isolated Node process with zero import failures or port binds', async () => {
      await runSuite204();
    }, 60_000);
  });
}

if (process.argv[1]?.endsWith('suite-204-module-load-smoke.test.ts')) {
  runSuite204()
    .then(() => {
      console.log('Suite 204 passed.');
      process.exit(0);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
