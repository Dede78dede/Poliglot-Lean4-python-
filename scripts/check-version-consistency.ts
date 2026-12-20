/**
 * Version Consistency Checker (Sprint 1 S1.2 / ADR-020)
 *
 * Enforces a single unified candidate version across package.json,
 * package-lock.json, shared/version.ts, CHANGELOG.md, bundle scripts,
 * and external gate scripts. Forbids premature GA tags before G0-G5 pass.
 */

import fs from 'node:fs';
import path from 'node:path';
import { CANDIDATE_VERSION } from '../shared/version';

export interface VersionCheckResult {
  readonly valid: boolean;
  readonly candidateVersion: string;
  readonly errors: readonly string[];
  readonly checkedArtifacts: readonly string[];
}

export function checkVersionConsistency(rootDir = process.cwd()): VersionCheckResult {
  const errors: string[] = [];
  const checkedArtifacts: string[] = [];

  const pkgPath = path.join(rootDir, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as {
    version?: string;
    engines?: { node?: string };
    dependencies?: Record<string, string>;
  };
  checkedArtifacts.push('package.json');

  if (pkg.version !== CANDIDATE_VERSION) {
    errors.push(`package.json version '${pkg.version}' !== expected '${CANDIDATE_VERSION}'`);
  }
  if (!pkg.engines?.node || !pkg.engines.node.includes('22')) {
    errors.push(`package.json engines.node must enforce Node >=22 (found '${pkg.engines?.node ?? 'missing'}')`);
  }
  if (!pkg.dependencies?.pg) {
    errors.push('package.json dependencies must explicitly declare pg driver');
  }

  const lockPath = path.join(rootDir, 'package-lock.json');
  if (!fs.existsSync(lockPath)) {
    errors.push('package-lock.json is missing');
  } else {
    checkedArtifacts.push('package-lock.json');
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf-8')) as {
      version?: string;
      packages?: Record<string, { version?: string }>;
    };
    if (lock.version !== CANDIDATE_VERSION) {
      errors.push(`package-lock.json version '${lock.version}' !== expected '${CANDIDATE_VERSION}'`);
    }
    const rootLockVersion = lock.packages?.['']?.version;
    if (rootLockVersion !== CANDIDATE_VERSION) {
      errors.push(`package-lock.json packages[""].version '${rootLockVersion}' !== expected '${CANDIDATE_VERSION}'`);
    }
  }

  const nvmrcPath = path.join(rootDir, '.nvmrc');
  if (!fs.existsSync(nvmrcPath)) {
    errors.push('.nvmrc is missing');
  } else {
    checkedArtifacts.push('.nvmrc');
    const nvmrc = fs.readFileSync(nvmrcPath, 'utf-8').trim();
    if (!nvmrc.startsWith('22.')) {
      errors.push(`.nvmrc must pin Node 22.x (found '${nvmrc}')`);
    }
  }

  const changelogPath = path.join(rootDir, 'CHANGELOG.md');
  if (fs.existsSync(changelogPath)) {
    checkedArtifacts.push('CHANGELOG.md');
    const changelog = fs.readFileSync(changelogPath, 'utf-8');
    const firstReleaseHeading = changelog.match(/^##\s+\[([^\]]+)\]/m)?.[1];
    if (firstReleaseHeading !== CANDIDATE_VERSION) {
      errors.push(
        `CHANGELOG.md top release heading '${firstReleaseHeading ?? 'none'}' !== '${CANDIDATE_VERSION}'`
      );
    }
  }

  const gateScriptPath = path.join(rootDir, 'scripts/ci-docker-gate.sh');
  if (fs.existsSync(gateScriptPath)) {
    checkedArtifacts.push('scripts/ci-docker-gate.sh');
    const gateScript = fs.readFileSync(gateScriptPath, 'utf-8');
    if (/releaseCandidate":\s*"2\.3\.0-ga"/.test(gateScript)) {
      errors.push('scripts/ci-docker-gate.sh must not hardcode releaseCandidate as 2.3.0-ga prior to G0-G5 PASS');
    }
  }

  const measureBundlePath = path.join(rootDir, 'scripts/measure-bundle.ts');
  if (fs.existsSync(measureBundlePath)) {
    checkedArtifacts.push('scripts/measure-bundle.ts');
    const measureContent = fs.readFileSync(measureBundlePath, 'utf-8');
    if (!measureContent.includes(CANDIDATE_VERSION) && !measureContent.includes('CANDIDATE_VERSION')) {
      errors.push(`scripts/measure-bundle.ts must reference '${CANDIDATE_VERSION}'`);
    }
  }

  const dockerfilePath = path.join(rootDir, 'Dockerfile');
  if (fs.existsSync(dockerfilePath)) {
    checkedArtifacts.push('Dockerfile');
    const dockerContent = fs.readFileSync(dockerfilePath, 'utf-8');
    if (!dockerContent.includes('node:22')) {
      errors.push('Dockerfile must use Node 22 base image');
    }
  }

  return {
    valid: errors.length === 0,
    candidateVersion: CANDIDATE_VERSION,
    errors,
    checkedArtifacts,
  };
}

if (process.argv[1]?.endsWith('check-version-consistency.ts')) {
  const result = checkVersionConsistency();
  if (!result.valid) {
    console.error('❌ Version consistency check FAILED:');
    for (const err of result.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }
  console.log(
    `✔ Version consistency verified (${result.candidateVersion}) across ${result.checkedArtifacts.length} artifacts`
  );
  process.exit(0);
}
