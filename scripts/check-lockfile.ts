/**
 * Non-Mutating Lockfile Integrity & Supply-Chain Policy Check
 *
 * Validates package-lock.json (v3) against package.json without ever running
 * npm install or modifying any lockfile. Reports missing resolved/integrity
 * entries honestly and fails closed on drift, unpinned prod deps, insecure
 * URLs, malformed SRI hashes, or competing un-ignored lockfiles.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface LockfileCheckOptions {
  readonly strictIntegrity?: boolean;
  readonly forbidIgnoredBunLock?: boolean;
}

export interface LockfileCheckResult {
  readonly valid: boolean;
  readonly lockfileSha256: string | null;
  readonly packageCount: number;
  readonly pinnedProdDepsCount: number;
  readonly missingIntegrityCount: number;
  readonly missingResolvedCount: number;
  readonly missingIntegritySamples: readonly string[];
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
}

interface PackageLockEntry {
  readonly version?: string;
  readonly resolved?: string;
  readonly integrity?: string;
  readonly link?: boolean;
  readonly dependencies?: Record<string, string>;
  readonly devDependencies?: Record<string, string>;
  readonly engines?: { node?: string };
}

interface PackageLockJson {
  readonly lockfileVersion?: number;
  readonly version?: string;
  readonly packages?: Record<string, PackageLockEntry>;
}

const EXACT_SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const VALID_SRI_RE = /^(sha512|sha256)-[A-Za-z0-9+/]+={0,2}$/;

function isGitIgnored(rootDir: string, fileName: string): boolean {
  const gitignorePath = path.join(rootDir, '.gitignore');
  if (!fs.existsSync(gitignorePath)) return false;
  const lines = fs
    .readFileSync(gitignorePath, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
  return lines.includes(fileName) || lines.includes(`/${fileName}`);
}

function compareDepMaps(
  label: string,
  pkgMap: Record<string, string>,
  lockMap: Record<string, string>,
  errors: string[],
): void {
  const allKeys = new Set([...Object.keys(pkgMap), ...Object.keys(lockMap)]);
  for (const key of allKeys) {
    const expected = pkgMap[key];
    const actual = lockMap[key];
    if (expected !== actual) {
      errors.push(
        `${label} drift for '${key}': package.json='${expected ?? 'missing'}' vs package-lock.json='${actual ?? 'missing'}'`,
      );
    }
  }
}

export function checkLockfile(
  rootDir = process.cwd(),
  options: LockfileCheckOptions = {},
): LockfileCheckResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const strictIntegrity = options.strictIntegrity === true;
  const forbidIgnoredBunLock = options.forbidIgnoredBunLock === true;

  // 1. Disallow competing lockfiles
  const disallowedLockfiles = ['yarn.lock', 'pnpm-lock.yaml', 'bun.lockb'];
  for (const lockName of disallowedLockfiles) {
    if (fs.existsSync(path.join(rootDir, lockName))) {
      errors.push(`Disallowed competing lockfile detected: '${lockName}'`);
    }
  }
  if (fs.existsSync(path.join(rootDir, 'bun.lock'))) {
    if (forbidIgnoredBunLock) {
      errors.push("Competing lockfile 'bun.lock' is forbidden in strict mode");
    } else if (!isGitIgnored(rootDir, 'bun.lock')) {
      errors.push("Competing lockfile 'bun.lock' is present and NOT listed in .gitignore");
    } else {
      warnings.push(
        "Local gitignored 'bun.lock' detected on disk (canonical CI lockfile is package-lock.json)",
      );
    }
  }

  // 2. Read package.json
  const pkgPath = path.join(rootDir, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    return {
      valid: false,
      lockfileSha256: null,
      packageCount: 0,
      pinnedProdDepsCount: 0,
      missingIntegrityCount: 0,
      missingResolvedCount: 0,
      missingIntegritySamples: [],
      errors: [...errors, 'package.json is missing'],
      warnings,
    };
  }
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
    version?: string;
    engines?: { node?: string };
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };

  // 3. Exact SemVer pinning on all production dependencies
  const prodDeps = pkg.dependencies ?? {};
  const devDeps = pkg.devDependencies ?? {};
  for (const [depName, spec] of Object.entries(prodDeps)) {
    if (!EXACT_SEMVER_RE.test(spec)) {
      errors.push(
        `Production dependency '${depName}' must be pinned to an exact SemVer version (found '${spec}')`,
      );
    }
  }

  // 4. Read & validate package-lock.json
  const lockPath = path.join(rootDir, 'package-lock.json');
  if (!fs.existsSync(lockPath)) {
    return {
      valid: false,
      lockfileSha256: null,
      packageCount: 0,
      pinnedProdDepsCount: Object.keys(prodDeps).length,
      missingIntegrityCount: 0,
      missingResolvedCount: 0,
      missingIntegritySamples: [],
      errors: [...errors, 'package-lock.json is missing'],
      warnings,
    };
  }

  const rawLock = fs.readFileSync(lockPath);
  const lockfileSha256 = crypto.createHash('sha256').update(rawLock).digest('hex');

  let lock: PackageLockJson;
  try {
    lock = JSON.parse(rawLock.toString('utf8')) as PackageLockJson;
  } catch (err: unknown) {
    return {
      valid: false,
      lockfileSha256,
      packageCount: 0,
      pinnedProdDepsCount: Object.keys(prodDeps).length,
      missingIntegrityCount: 0,
      missingResolvedCount: 0,
      missingIntegritySamples: [],
      errors: [
        ...errors,
        `package-lock.json is invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
      ],
      warnings,
    };
  }

  if (lock.lockfileVersion !== 3) {
    errors.push(`package-lock.json must use lockfileVersion 3 (found '${lock.lockfileVersion}')`);
  }

  const packages = lock.packages ?? {};
  const rootEntry = packages[''];
  if (!rootEntry) {
    errors.push('package-lock.json is missing root packages[""] entry');
  } else {
    if (lock.version !== pkg.version) {
      errors.push(
        `package-lock.json version '${lock.version ?? 'missing'}' !== package.json '${pkg.version ?? 'missing'}'`,
      );
    }
    if (rootEntry.version !== pkg.version) {
      errors.push(
        `package-lock.json packages[""].version '${rootEntry.version ?? 'missing'}' !== package.json '${pkg.version ?? 'missing'}'`,
      );
    }
    if (pkg.engines?.node && rootEntry.engines?.node !== pkg.engines.node) {
      errors.push(
        `package-lock.json root engines.node '${rootEntry.engines?.node ?? 'missing'}' !== package.json '${pkg.engines.node}'`,
      );
    }
    compareDepMaps('dependencies', prodDeps, rootEntry.dependencies ?? {}, errors);
    compareDepMaps('devDependencies', devDeps, rootEntry.devDependencies ?? {}, errors);
  }

  // 5. Inspect every locked package entry for HTTPS resolved URLs and valid SRI hashes
  let packageCount = 0;
  let missingIntegrityCount = 0;
  let missingResolvedCount = 0;
  const missingIntegritySamples: string[] = [];

  for (const [pkgPathKey, entry] of Object.entries(packages)) {
    if (pkgPathKey === '') continue;
    packageCount += 1;
    if (entry.link === true) continue;

    if (entry.resolved === undefined || entry.resolved === '') {
      missingResolvedCount += 1;
    } else if (!entry.resolved.startsWith('https://')) {
      errors.push(
        `Insecure or non-HTTPS resolved URL for '${pkgPathKey}': '${entry.resolved}'`,
      );
    }

    if (entry.integrity === undefined || entry.integrity === '') {
      missingIntegrityCount += 1;
      if (missingIntegritySamples.length < 10) {
        missingIntegritySamples.push(pkgPathKey);
      }
    } else if (!VALID_SRI_RE.test(entry.integrity)) {
      errors.push(`Malformed SRI integrity hash for '${pkgPathKey}': '${entry.integrity}'`);
    }
  }

  if (missingIntegrityCount > 0 || missingResolvedCount > 0) {
    const summary =
      `package-lock.json has ${missingIntegrityCount} entries missing 'integrity' and ` +
      `${missingResolvedCount} entries missing 'resolved' (e.g. ${missingIntegritySamples.slice(0, 5).join(', ')}). ` +
      'Regenerate cleanly on an authorized Node 22/npm host before GA (never use npm install --package-lock-only blindly).';
    if (strictIntegrity) {
      errors.push(summary);
    } else {
      warnings.push(summary);
    }
  }

  return {
    valid: errors.length === 0,
    lockfileSha256,
    packageCount,
    pinnedProdDepsCount: Object.keys(prodDeps).length,
    missingIntegrityCount,
    missingResolvedCount,
    missingIntegritySamples,
    errors,
    warnings,
  };
}

if (process.argv[1]?.endsWith('check-lockfile.ts')) {
  const strictIntegrity = process.argv.includes('--strict-integrity');
  const forbidIgnoredBunLock = process.argv.includes('--forbid-ignored-bun-lock');
  const result = checkLockfile(process.cwd(), { strictIntegrity, forbidIgnoredBunLock });

  for (const warning of result.warnings) {
    console.warn(`⚠ ${warning}`);
  }
  if (!result.valid) {
    console.error('❌ Lockfile policy check FAILED:');
    for (const err of result.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }
  console.log(
    `✔ Lockfile policy verified (${result.packageCount} entries, ${result.pinnedProdDepsCount} exact prod pins, sha256:${result.lockfileSha256?.slice(0, 16)}...)`,
  );
  process.exit(0);
}
