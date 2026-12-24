/**
 * Sprint 2 Docker & Provenance Gate Contract Tests
 *
 * Verifies:
 * 1. Both gate shell scripts pass `bash -n`.
 * 2. No placeholder all-zero Kimina SHA-256 digests or static fallback tokens exist.
 * 3. `ci-docker-gate.sh` fails closed in live stack mode when `KIMINA_SERVER_IMAGE`
 *    is missing, uses `:latest`, or uses a placeholder digest.
 * 4. `ci-docker-gate.sh` reports honest non-passed status in static mode when Docker
 *    is unavailable or the digest is missing.
 * 5. `ci-provenance-g0.sh` validates CycloneDX/SPDX SBOM JSON, fails closed without
 *    SBOM or git worktree, and emits structured provenance attestation with `--allow-no-git`.
 * 6. `.github/workflows/ci.yml` keeps G0 non-Docker and enables `RUN_COMPOSE_STACK: 'true'`
 *    for G1/G2 with artifact uploads.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT_DIR = process.cwd();
const DOCKER_GATE_SCRIPT = path.join(ROOT_DIR, 'scripts', 'ci-docker-gate.sh');
const G0_SCRIPT = path.join(ROOT_DIR, 'scripts', 'ci-provenance-g0.sh');
const CI_WORKFLOW = path.join(ROOT_DIR, '.github', 'workflows', 'ci.yml');

function runBash(
  script: string,
  args: string[] = [],
  envOverrides: Record<string, string | undefined> = {},
) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const [key, value] of Object.entries(envOverrides)) {
    if (value === undefined) {
      delete env[key];
    } else {
      env[key] = value;
    }
  }
  return spawnSync('bash', [script, ...args], {
    cwd: ROOT_DIR,
    env,
    encoding: 'utf8',
    timeout: 15_000,
  });
}

describe('Sprint 2 G0/G1/G2 Docker & Provenance Gate Contracts', () => {
  it('passes bash syntax check and contains no placeholder digests or static fallback tokens', () => {
    expect(spawnSync('bash', ['-n', DOCKER_GATE_SCRIPT], { encoding: 'utf8' }).status).toBe(0);
    expect(spawnSync('bash', ['-n', G0_SCRIPT], { encoding: 'utf8' }).status).toBe(0);

    const dockerGateSrc = fs.readFileSync(DOCKER_GATE_SCRIPT, 'utf8');
    const g0Src = fs.readFileSync(G0_SCRIPT, 'utf8');
    const composeSrc = fs.readFileSync(path.join(ROOT_DIR, 'docker-compose.yml'), 'utf8');
    const gatewaySrc = fs.readFileSync(path.join(ROOT_DIR, 'docker-compose.gateway.yml'), 'utf8');

    const zeroDigestRegex = /@sha256:0{64}\b/;
    expect(dockerGateSrc).not.toMatch(zeroDigestRegex);
    expect(g0Src).not.toMatch(zeroDigestRegex);
    expect(composeSrc).not.toMatch(zeroDigestRegex);
    expect(gatewaySrc).not.toMatch(zeroDigestRegex);

    expect(dockerGateSrc).not.toContain('ci-lean-runner-token-2026');
    expect(dockerGateSrc).not.toContain('ci-kimina-token-2026');
    expect(dockerGateSrc).toContain('validate_kimina_image_digest');
  });

  it('fails closed in live Compose mode when KIMINA_SERVER_IMAGE is missing, floating, or placeholder', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-s2-docker-'));
    const reportPath = path.join(tmpDir, 'report.json');
    try {
      const missingRes = runBash(DOCKER_GATE_SCRIPT, [], {
        RUN_COMPOSE_STACK: 'true',
        KIMINA_SERVER_IMAGE: undefined,
        DOCKER_GATE_REPORT: reportPath,
      });
      expect(missingRes.status).not.toBe(0);
      expect(missingRes.stdout + missingRes.stderr).toContain('KIMINA_SERVER_IMAGE');

      const latestRes = runBash(DOCKER_GATE_SCRIPT, [], {
        RUN_COMPOSE_STACK: 'true',
        KIMINA_SERVER_IMAGE: 'projectnumina/kimina-lean-server:latest',
        DOCKER_GATE_REPORT: reportPath,
      });
      expect(latestRes.status).not.toBe(0);
      expect(latestRes.stdout + latestRes.stderr).toContain(':latest');

      const placeholderDigest = '0'.repeat(64);
      const zeroRes = runBash(DOCKER_GATE_SCRIPT, [], {
        RUN_COMPOSE_STACK: 'true',
        KIMINA_SERVER_IMAGE: `projectnumina/kimina-lean-server@sha256:${placeholderDigest}`,
        DOCKER_GATE_REPORT: reportPath,
      });
      expect(zeroRes.status).not.toBe(0);
      expect(zeroRes.stdout + zeroRes.stderr).toContain('placeholder');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('emits honest non-passed status in static mode without Docker or verified Kimina digest', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-s2-static-'));
    const reportPath = path.join(tmpDir, 'nested', 'reports', 'docker-gate-summary.json');
    const fakeBinDir = path.join(tmpDir, 'fake-bin');
    fs.mkdirSync(fakeBinDir, { recursive: true });
    const fakeDockerPath = path.join(fakeBinDir, 'docker');
    fs.writeFileSync(
      fakeDockerPath,
      '#!/usr/bin/env bash\necho "unexpected docker invocation: $*" >&2\nexit 99\n',
      { mode: 0o755 },
    );
    try {
      // Without docker on PATH
      const res = runBash(DOCKER_GATE_SCRIPT, [], {
        RUN_COMPOSE_STACK: 'false',
        KIMINA_SERVER_IMAGE: undefined,
        DOCKER_GATE_REPORT: reportPath,
      });
      expect(res.status).toBe(0);
      const report = JSON.parse(fs.readFileSync(reportPath, 'utf8')) as {
        gateMode: string;
        overallStatus: string;
        g1g2: { stackReady: boolean; kiminaImageDigestStatus: string };
      };
      expect(report.gateMode).toBe('static_only');
      expect(report.overallStatus).not.toBe('passed');
      expect(report.g1g2.stackReady).toBe(false);
      expect(report.g1g2.kiminaImageDigestStatus).toBe('missing');

      // With docker present on PATH (mirrors GitHub Actions ubuntu-latest)
      const ciReportPath = path.join(tmpDir, 'nested-ci', 'docker-gate-summary.json');
      const ciRes = runBash(DOCKER_GATE_SCRIPT, [], {
        PATH: `${fakeBinDir}${path.delimiter}${process.env.PATH ?? ''}`,
        RUN_COMPOSE_STACK: 'false',
        KIMINA_SERVER_IMAGE: undefined,
        DOCKER_GATE_REPORT: ciReportPath,
      });
      expect(ciRes.status).toBe(0);
      const ciReport = JSON.parse(fs.readFileSync(ciReportPath, 'utf8')) as {
        gateMode: string;
        overallStatus: string;
        g1g2: { dockerAvailable: boolean; stackReady: boolean; kiminaImageDigestStatus: string };
      };
      expect(ciReport.gateMode).toBe('static_only');
      expect(ciReport.overallStatus).toBe('blocked_missing_kimina_digest');
      expect(ciReport.g1g2.dockerAvailable).toBe(true);
      expect(ciReport.g1g2.stackReady).toBe(false);
      expect(ciReport.g1g2.kiminaImageDigestStatus).toBe('missing');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('validates G0 provenance script fail-closed behavior and CycloneDX/SPDX report generation', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-s2-g0-'));
    const reportPath = path.join(tmpDir, 'g0-summary.json');
    const cdxPath = path.join(tmpDir, 'sbom.cdx.json');
    const spdxPath = path.join(tmpDir, 'sbom.spdx.json');
    try {
      // Missing SBOM must fail closed even with --allow-no-git
      const missingSbomRes = runBash(G0_SCRIPT, ['--allow-no-git'], {
        G0_REPORT_PATH: reportPath,
        SBOM_CDX_PATH: cdxPath,
        SBOM_SPDX_PATH: spdxPath,
      });
      expect(missingSbomRes.status).not.toBe(0);

      fs.writeFileSync(
        cdxPath,
        JSON.stringify({ bomFormat: 'CycloneDX', specVersion: '1.5', components: [{ name: 'express' }] }),
      );
      fs.writeFileSync(
        spdxPath,
        JSON.stringify({ spdxVersion: 'SPDX-2.3', packages: [{ name: 'express' }] }),
      );

      // Without .git and without --allow-no-git, strict G0 must fail closed
      if (!fs.existsSync(path.join(ROOT_DIR, '.git'))) {
        const strictRes = runBash(G0_SCRIPT, [], {
          G0_REPORT_PATH: reportPath,
          SBOM_CDX_PATH: cdxPath,
          SBOM_SPDX_PATH: spdxPath,
        });
        expect(strictRes.status).not.toBe(0);
      }

      const okRes = runBash(G0_SCRIPT, ['--allow-no-git'], {
        G0_REPORT_PATH: reportPath,
        SBOM_CDX_PATH: cdxPath,
        SBOM_SPDX_PATH: spdxPath,
      });
      expect(okRes.status).toBe(0);
      const report = JSON.parse(fs.readFileSync(reportPath, 'utf8')) as {
        g0: {
          status: string;
          lockfileSha256: string;
          composeTagHygiene: string;
          sbom: {
            cyclonedx: { componentCount: number; sha256: string };
            spdx: { spdxVersion: string; packageCount: number; sha256: string };
          };
        };
      };
      expect(report.g0.composeTagHygiene).toBe('passed');
      expect(report.g0.lockfileSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(report.g0.sbom.cyclonedx.componentCount).toBe(1);
      expect(report.g0.sbom.spdx.spdxVersion).toBe('SPDX-2.3');
      expect(report.g0.sbom.spdx.packageCount).toBe(1);
      if (!fs.existsSync(path.join(ROOT_DIR, '.git'))) {
        expect(report.g0.status).toBe('blocked_no_git');
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('keeps G0 and G1/G2 cleanly separated in ci.yml with live stack mode enabled for G1/G2', () => {
    const ciSrc = fs.readFileSync(CI_WORKFLOW, 'utf8');
    expect(ciSrc).toContain('./scripts/ci-provenance-g0.sh');
    expect(ciSrc).toContain("RUN_COMPOSE_STACK: 'true'");
    expect(ciSrc).toContain('vars.KIMINA_SERVER_IMAGE');
    expect(ciSrc).toContain('name: release-provenance-g0');
    expect(ciSrc).toContain('name: docker-integration-g1-g2');
  });
});
