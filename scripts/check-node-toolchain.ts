/**
 * Non-Mutating Node.js & npm Toolchain Policy Check
 *
 * Verifies that runtime, package metadata, version pin files, Dockerfiles,
 * lockfile engine metadata, and CI workflow steps agree on Node >= 22.
 * Never modifies any repository file.
 */

import fs from 'node:fs';
import path from 'node:path';

export interface NodeToolchainCheckResult {
  readonly valid: boolean;
  readonly runtimeNodeVersion: string;
  readonly checkedFiles: readonly string[];
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
}

function parseSemverMajor(version: string): number | null {
  const cleaned = version.trim().replace(/^v/, '');
  const match = cleaned.match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!match) return null;
  return Number.parseInt(match[1] ?? '', 10);
}

export function checkNodeToolchain(
  rootDir = process.cwd(),
  runtimeNodeVersion = process.versions.node,
): NodeToolchainCheckResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const checkedFiles: string[] = [];

  // 1. Runtime Node version must be >= 22
  const runtimeMajor = parseSemverMajor(runtimeNodeVersion);
  if (runtimeMajor === null || runtimeMajor < 22) {
    errors.push(
      `Runtime Node.js version '${runtimeNodeVersion}' does not satisfy required >=22.0.0`,
    );
  }

  // 2. package.json engines.node & packageManager
  const pkgPath = path.join(rootDir, 'package.json');
  let declaredEnginesNode = '';
  if (!fs.existsSync(pkgPath)) {
    errors.push('package.json is missing');
  } else {
    checkedFiles.push('package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
      engines?: { node?: string };
      packageManager?: string;
    };
    declaredEnginesNode = pkg.engines?.node ?? '';
    const minMatch = declaredEnginesNode.match(/>=\s*(\d+)/);
    const minMajor = minMatch ? Number.parseInt(minMatch[1] ?? '', 10) : null;
    if (minMajor === null || minMajor < 22) {
      errors.push(
        `package.json engines.node must require Node >=22 (found '${declaredEnginesNode || 'missing'}')`,
      );
    }
    if (!pkg.packageManager || !/^npm@\d+\.\d+\.\d+/.test(pkg.packageManager)) {
      errors.push(
        `package.json packageManager must pin npm@<semver> (found '${pkg.packageManager ?? 'missing'}')`,
      );
    }
  }

  // 3. .nvmrc and .node-version exact match & Node 22.x.y pin
  const nvmrcPath = path.join(rootDir, '.nvmrc');
  const nodeVersionPath = path.join(rootDir, '.node-version');
  let nvmrcVal: string | null = null;
  let nodeVersionVal: string | null = null;

  if (!fs.existsSync(nvmrcPath)) {
    errors.push('.nvmrc is missing');
  } else {
    checkedFiles.push('.nvmrc');
    nvmrcVal = fs.readFileSync(nvmrcPath, 'utf8').trim();
    if (!/^22\.\d+\.\d+$/.test(nvmrcVal)) {
      errors.push(`.nvmrc must pin an exact Node 22.x.y version (found '${nvmrcVal}')`);
    }
  }

  if (!fs.existsSync(nodeVersionPath)) {
    errors.push('.node-version is missing');
  } else {
    checkedFiles.push('.node-version');
    nodeVersionVal = fs.readFileSync(nodeVersionPath, 'utf8').trim();
    if (!/^22\.\d+\.\d+$/.test(nodeVersionVal)) {
      errors.push(
        `.node-version must pin an exact Node 22.x.y version (found '${nodeVersionVal}')`,
      );
    }
  }

  if (nvmrcVal !== null && nodeVersionVal !== null && nvmrcVal !== nodeVersionVal) {
    errors.push(
      `.nvmrc ('${nvmrcVal}') does not match .node-version ('${nodeVersionVal}')`,
    );
  }

  // 4. package-lock.json root engines.node parity
  const lockPath = path.join(rootDir, 'package-lock.json');
  if (fs.existsSync(lockPath)) {
    checkedFiles.push('package-lock.json');
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as {
      packages?: Record<string, { engines?: { node?: string } }>;
    };
    const lockEnginesNode = lock.packages?.['']?.engines?.node ?? '';
    if (declaredEnginesNode && lockEnginesNode && lockEnginesNode !== declaredEnginesNode) {
      errors.push(
        `package-lock.json root engines.node ('${lockEnginesNode}') !== package.json engines.node ('${declaredEnginesNode}')`,
      );
    } else if (declaredEnginesNode && !lockEnginesNode) {
      warnings.push('package-lock.json root packages[""].engines.node is omitted');
    }
  }

  // 5. Dockerfiles must use Node 22 base images
  const dockerfiles = [
    'Dockerfile',
    'docker/lean-runner/Dockerfile',
    'docker/femev-runner/Dockerfile',
  ];
  for (const relPath of dockerfiles) {
    const fullPath = path.join(rootDir, relPath);
    if (!fs.existsSync(fullPath)) continue;
    checkedFiles.push(relPath);
    const content = fs.readFileSync(fullPath, 'utf8');
    const fromLines = content
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => /^FROM\s+node:/i.test(line));
    if (fromLines.length === 0) {
      errors.push(`${relPath} does not declare any FROM node: base image`);
      continue;
    }
    for (const line of fromLines) {
      if (!/^FROM\s+node:22([.-]|$|\s)/i.test(line)) {
        errors.push(`${relPath} uses non-Node-22 base image: '${line}'`);
      }
    }
  }

  // 6. GitHub Actions CI workflow node-version pins must be 22
  const ciPath = path.join(rootDir, '.github/workflows/ci.yml');
  if (fs.existsSync(ciPath)) {
    checkedFiles.push('.github/workflows/ci.yml');
    const ci = fs.readFileSync(ciPath, 'utf8');
    const nodeVersionMatches = [...ci.matchAll(/node-version:\s*['"]?([^\s'"]+)['"]?/g)];
    if (nodeVersionMatches.length === 0) {
      errors.push('.github/workflows/ci.yml does not specify any node-version');
    }
    for (const match of nodeVersionMatches) {
      const val = match[1] ?? '';
      if (!/^22(\.|$)/.test(val)) {
        errors.push(`.github/workflows/ci.yml specifies non-Node-22 node-version: '${val}'`);
      }
    }
  }

  return {
    valid: errors.length === 0,
    runtimeNodeVersion,
    checkedFiles,
    errors,
    warnings,
  };
}

if (process.argv[1]?.endsWith('check-node-toolchain.ts')) {
  const result = checkNodeToolchain();
  for (const warning of result.warnings) {
    console.warn(`⚠ ${warning}`);
  }
  if (!result.valid) {
    console.error('❌ Node toolchain policy check FAILED:');
    for (const err of result.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }
  console.log(
    `✔ Node toolchain policy verified (runtime v${result.runtimeNodeVersion}) across ${result.checkedFiles.length} files`,
  );
  process.exit(0);
}
