/**
 * Non-Mutating Security Lockfile & Toolchain Policy Verification Suite
 *
 * Exercises both:
 * 1. Real repository policy invariants (CI uses `npm ci --ignore-scripts`,
 *    GitHub Actions pinned to 40-char SHAs, zero `--package-lock-only` scripts,
 *    all three policy scripts wired into package.json and CI, zero mutation of
 *    package-lock.json).
 * 2. Isolated adversarial negative tests in temporary directories proving
 *    checkNodeToolchain and checkLockfile fail closed on drift, unpinned prod
 *    dependencies, insecure URLs, malformed SRI hashes, competing lockfiles,
 *    missing integrity under --strict-integrity, and Node < 22 regressions.
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkLockfile } from './check-lockfile';
import { checkNodeToolchain } from './check-node-toolchain';

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function makeTempFixture(
  pkgOverrides: Record<string, unknown> = {},
  lockOverrides: Record<string, unknown> = {},
): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-lock-policy-'));
  const basePkg = {
    name: 'fixture',
    version: '2.3.0-rc',
    engines: { node: '>=22.0.0' },
    packageManager: 'npm@10.8.2',
    dependencies: { zod: '4.6.6' },
    devDependencies: { vitest: '^5.1.0' },
    ...pkgOverrides,
  };
  const baseLock = {
    name: 'fixture',
    version: '2.3.0-rc',
    lockfileVersion: 3,
    requires: true,
    packages: {
      '': {
        name: 'fixture',
        version: '2.3.0-rc',
        engines: { node: '>=22.0.0' },
        dependencies: { zod: '4.6.6' },
        devDependencies: { vitest: '^5.1.0' },
      },
      'node_modules/zod': {
        version: '4.6.6',
        resolved: 'https://registry.npmjs.org/zod/-/zod-4.6.6.tgz',
        integrity: `sha512-${Buffer.from('valid-integrity-payload').toString('base64')}`,
      },
    },
    ...lockOverrides,
  };
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(basePkg, null, 2));
  fs.writeFileSync(path.join(dir, 'package-lock.json'), JSON.stringify(baseLock, null, 2));
  fs.writeFileSync(path.join(dir, '.nvmrc'), '22.23.3\n');
  fs.writeFileSync(path.join(dir, '.node-version'), '22.23.3\n');
  fs.writeFileSync(path.join(dir, '.gitignore'), 'node_modules/\nbun.lock\n');
  fs.writeFileSync(path.join(dir, 'Dockerfile'), 'FROM node:22-slim AS runner\n');
  fs.mkdirSync(path.join(dir, '.github/workflows'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, '.github/workflows/ci.yml'),
    "jobs:\n  verify:\n    steps:\n      - run: echo ok\n        with:\n          node-version: 22\n",
  );
  return dir;
}

export function runSecurityLockfilePolicyTests(rootDir = process.cwd()): {
  readonly passed: number;
  readonly failed: number;
  readonly details: readonly string[];
} {
  const details: string[] = [];
  let passed = 0;

  const runCase = (name: string, fn: () => void) => {
    fn();
    passed += 1;
    details.push(`PASS: ${name}`);
  };

  // --- Repository policy assertions ---
  runCase('package.json wires all 3 policy scripts and forbids --package-lock-only', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8')) as {
      scripts?: Record<string, string>;
    };
    const scripts = pkg.scripts ?? {};
    assert.ok(scripts['check:node-toolchain'], 'missing script check:node-toolchain');
    assert.ok(scripts['check:lockfile'], 'missing script check:lockfile');
    assert.ok(
      scripts['test:security:lockfile-policy'],
      'missing script test:security:lockfile-policy',
    );
    for (const [key, cmd] of Object.entries(scripts)) {
      assert.equal(
        /--package-lock-only/.test(cmd),
        false,
        `script '${key}' must not mutate lockfile with --package-lock-only`,
      );
    }
  });

  runCase('CI workflow enforces npm ci --ignore-scripts, SHA-pinned actions, and policy scripts', () => {
    const ci = fs.readFileSync(path.join(rootDir, '.github/workflows/ci.yml'), 'utf8');
    assert.ok(ci.includes('npm ci --ignore-scripts'), 'CI must use npm ci --ignore-scripts');
    assert.equal(
      /--package-lock-only/.test(ci),
      false,
      'CI must not run npm install --package-lock-only',
    );
    assert.equal(
      /^\s*run:\s*npm install(\s|$)/m.test(ci),
      false,
      'CI must not run bare npm install',
    );
    assert.ok(
      ci.includes('npm run check:node-toolchain'),
      'CI must invoke check:node-toolchain',
    );
    assert.ok(ci.includes('npm run check:lockfile'), 'CI must invoke check:lockfile');
    assert.ok(
      ci.includes('npm run test:security:lockfile-policy'),
      'CI must invoke test:security:lockfile-policy',
    );
    const usesLines = [...ci.matchAll(/uses:\s*([^\s#]+)/g)].map((m) => m[1] ?? '');
    assert.ok(usesLines.length > 0, 'CI must declare pinned actions');
    for (const ref of usesLines) {
      assert.match(
        ref,
        /@[0-9a-f]{40}$/,
        `GitHub Action '${ref}' must be pinned to a full 40-char commit SHA`,
      );
    }
  });

  runCase('real repo checks are non-mutating and pass structural invariants', () => {
    const lockPath = path.join(rootDir, 'package-lock.json');
    const beforeSha = sha256File(lockPath);
    const nodeRes = checkNodeToolchain(rootDir);
    const lockRes = checkLockfile(rootDir);
    const afterSha = sha256File(lockPath);

    assert.equal(afterSha, beforeSha, 'policy checks must never mutate package-lock.json');
    assert.equal(nodeRes.valid, true, `node toolchain check failed: ${nodeRes.errors.join('; ')}`);
    assert.equal(lockRes.valid, true, `lockfile check failed: ${lockRes.errors.join('; ')}`);
  });

  // --- Adversarial negative fixtures ---
  runCase('valid fixture passes both node toolchain and strict lockfile checks', () => {
    const dir = makeTempFixture();
    try {
      assert.equal(checkNodeToolchain(dir, '22.23.3').valid, true);
      assert.equal(
        checkLockfile(dir, { strictIntegrity: true, forbidIgnoredBunLock: true }).valid,
        true,
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  runCase('rejects unpinned caret range in production dependencies', () => {
    const dir = makeTempFixture({ dependencies: { zod: '^4.6.6' } });
    try {
      const res = checkLockfile(dir);
      assert.equal(res.valid, false);
      assert.ok(res.errors.some((e) => e.includes("Production dependency 'zod'")));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  runCase('rejects dependency drift between package.json and package-lock.json', () => {
    const dir = makeTempFixture({ dependencies: { zod: '4.6.7' } });
    try {
      const res = checkLockfile(dir);
      assert.equal(res.valid, false);
      assert.ok(res.errors.some((e) => e.includes('drift for')));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  runCase('rejects insecure resolved URLs and malformed SRI integrity hashes', () => {
    const dir = makeTempFixture(
      {},
      {
        packages: {
          '': {
            name: 'fixture',
            version: '2.3.0-rc',
            engines: { node: '>=22.0.0' },
            dependencies: { zod: '4.6.6' },
            devDependencies: { vitest: '^5.1.0' },
          },
          'node_modules/zod': {
            version: '4.6.6',
            resolved: 'http://insecure.example/zod.tgz',
            integrity: 'md5-weakhash',
          },
        },
      },
    );
    try {
      const res = checkLockfile(dir);
      assert.equal(res.valid, false);
      assert.ok(res.errors.some((e) => e.includes('Insecure or non-HTTPS')));
      assert.ok(res.errors.some((e) => e.includes('Malformed SRI')));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  runCase('rejects missing integrity/resolved entries under --strict-integrity', () => {
    const dir = makeTempFixture(
      {},
      {
        packages: {
          '': {
            name: 'fixture',
            version: '2.3.0-rc',
            engines: { node: '>=22.0.0' },
            dependencies: { zod: '4.6.6' },
            devDependencies: { vitest: '^5.1.0' },
          },
          'node_modules/zod': {
            version: '4.6.6',
          },
        },
      },
    );
    try {
      const warnRes = checkLockfile(dir, { strictIntegrity: false });
      assert.equal(warnRes.valid, true);
      assert.equal(warnRes.missingIntegrityCount, 1);
      assert.equal(warnRes.missingResolvedCount, 1);

      const strictRes = checkLockfile(dir, { strictIntegrity: true });
      assert.equal(strictRes.valid, false);
      assert.ok(strictRes.errors.some((e) => e.includes("missing 'integrity'")));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  runCase('rejects competing yarn.lock and un-ignored bun.lock', () => {
    const dir = makeTempFixture();
    try {
      fs.writeFileSync(path.join(dir, 'yarn.lock'), '');
      fs.writeFileSync(path.join(dir, '.gitignore'), 'node_modules/\n');
      fs.writeFileSync(path.join(dir, 'bun.lock'), '');
      const res = checkLockfile(dir);
      assert.equal(res.valid, false);
      assert.ok(res.errors.some((e) => e.includes('yarn.lock')));
      assert.ok(res.errors.some((e) => e.includes('bun.lock')));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  runCase('rejects Node < 22 runtime, .nvmrc/.node-version drift, and Node 20 Dockerfile', () => {
    const dir = makeTempFixture();
    try {
      fs.writeFileSync(path.join(dir, '.node-version'), '22.22.0\n');
      fs.writeFileSync(path.join(dir, 'Dockerfile'), 'FROM node:20-slim AS runner\n');
      const res = checkNodeToolchain(dir, '20.18.0');
      assert.equal(res.valid, false);
      assert.ok(res.errors.some((e) => e.includes('does not satisfy required >=22.0.0')));
      assert.ok(res.errors.some((e) => e.includes('.nvmrc') && e.includes('.node-version')));
      assert.ok(res.errors.some((e) => e.includes('non-Node-22 base image')));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  return { passed, failed: 0, details };
}

if (process.argv[1]?.endsWith('test-security-lockfile-policy.ts')) {
  const outcome = runSecurityLockfilePolicyTests();
  for (const line of outcome.details) {
    console.log(`✔ ${line}`);
  }
  console.log(
    `✔ Security lockfile & toolchain policy suite PASSED (${outcome.passed}/${outcome.passed})`,
  );
  process.exit(0);
}
