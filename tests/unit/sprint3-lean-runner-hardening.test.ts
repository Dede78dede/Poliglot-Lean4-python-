/**
 * Sprint 3 Lean Runner Readiness, Multi-Declaration Axiom Envelope & Digest Hardening Tests
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AXIOM_AUDIT_SCHEMA_VERSION,
  buildAxiomAuditEnvelope,
  createLeanRunnerServer,
  defaultRunSmokeCheck,
  extractObservedAxioms,
  verifyAxiomAuditEnvelopeDigest,
} from '../../server/src/runners/lean-runner-daemon';
import { LeanProjectRunner } from '../../server/src/services/lean-project-runner';
import { CANONICAL_VERIFICATION_PROTOCOL, type VerificationRequestV1 } from '../../server/src/services/verification/hybrid-adjudicator';
import { ENGINE_MODES } from '../../shared/types/verification-ui';

async function startServer(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as AddressInfo;
  return `http://127.0.0.1:${addr.port}`;
}

describe('Sprint 3 Lean Runner Readiness & Evidence Hardening', () => {
  const servers: Server[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const s = servers.pop();
      if (s) await new Promise<void>((resolve) => s.close(() => resolve()));
    }
    while (tempDirs.length > 0) {
      const d = tempDirs.pop();
      if (d) fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('audits ALL declarations deterministically and closes the single-match regex bypass', () => {
    const multiOutput = [
      "'thm_clean' depends on axioms: [propext, Quot.sound]",
      "'thm_zero' does not depend on any axioms",
      "'thm_bad' depends on axioms: [propext, Lean.ofReduceBool, sorryAx]",
    ].join('\n');

    const envA = buildAxiomAuditEnvelope(multiOutput);
    const envB = buildAxiomAuditEnvelope(multiOutput.split('\n').reverse().join('\n'));

    expect(envA.schemaVersion).toBe(AXIOM_AUDIT_SCHEMA_VERSION);
    expect(envA.status).toBe('reported');
    expect(envA.source).toBe('structured_kernel_output');
    expect(envA.declarationsAudited).toBe(3);
    expect(envA.observedAxioms).toEqual(['Lean.ofReduceBool', 'propext', 'quot.sound'.replace('q', 'Q'), 'sorryAx'].sort());
    expect(envA.digestSha256).toBe(envB.digestSha256);
    expect(verifyAxiomAuditEnvelopeDigest(envA)).toBe(true);
    expect(extractObservedAxioms(multiOutput)).toContain('sorryAx');
    expect(extractObservedAxioms(multiOutput)).toContain('Lean.ofReduceBool');

    const tampered = { ...envA, observedAxioms: ['propext'] };
    expect(verifyAxiomAuditEnvelopeDigest(tampered)).toBe(false);

    const unreported = buildAxiomAuditEnvelope('Lake build finished without axiom printout');
    expect(unreported.status).toBe('not_reported');
    expect(unreported.source).toBe('unreported');
    expect(unreported.declarationsAudited).toBe(0);
    expect(verifyAxiomAuditEnvelopeDigest(unreported)).toBe(true);
  });

  it('separates toolchainsAvailable from smokeBuildPassed and omits fabricated imageDigest', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 's3-ready-'));
    tempDirs.push(tmp);

    const server = createLeanRunnerServer({
      sessionStoreRoot: tmp,
      mathlibCacheDir: tmp,
      authToken: 's3-token',
      installedToolchains: ['v4.35.0'],
      runSmokeCheck: async (toolchains) => ({
        ok: false,
        toolchainsAvailable: true,
        smokeBuildPassed: false,
        availableToolchains: toolchains,
        smokeProbeDurationMs: 42,
        detail: 'kernel smoke exited with 1',
      }),
      executeBuild: async () => ({
        stdout: "'thm_a' depends on axioms: [propext]\n'thm_b' depends on axioms: [sorryAx]",
        stderr: '',
        exitCode: 0,
        durationMs: 15,
      }),
    });
    servers.push(server);
    const baseUrl = await startServer(server);

    const readyRes = await fetch(`${baseUrl}/readyz`);
    expect(readyRes.status).toBe(503);
    const readyBody = (await readyRes.json()) as Record<string, unknown>;
    expect(readyBody['toolchainsAvailable']).toBe(true);
    expect(readyBody['smokeBuildPassed']).toBe(false);
    expect(readyBody['imageDigestConfigured']).toBe(false);
    expect(readyBody['imageDigest']).toBeUndefined();
    expect(readyBody['smokeProbeDurationMs']).toBe(42);

    const buildRes = await fetch(`${baseUrl}/build`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer s3-token',
      },
      body: JSON.stringify({ sessionId: 'sess-s3', toolchain: 'v4.35.0' }),
    });
    expect(buildRes.status).toBe(200);
    const buildBody = (await buildRes.json()) as {
      imageDigest?: string;
      axioms?: string[];
      axiomAuditEnvelope: ReturnType<typeof buildAxiomAuditEnvelope>;
    };
    expect(buildBody.imageDigest).toBeUndefined();
    expect(buildBody.axioms).toEqual(['propext', 'sorryAx']);
    expect(buildBody.axiomAuditEnvelope.declarationsAudited).toBe(2);
    expect(verifyAxiomAuditEnvelopeDigest(buildBody.axiomAuditEnvelope)).toBe(true);
  });

  it('fails defaultRunSmokeCheck when toolchain list succeeds but lean --stdin smoke probe fails', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 's3-smoke-'));
    tempDirs.push(tmp);
    const binDir = path.join(tmp, 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    const elanBin = path.join(binDir, 'elan');
    const origPath = process.env['PATH'] ?? '';

    try {
      process.env['PATH'] = binDir;
      fs.writeFileSync(
        elanBin,
        `#!/bin/sh
if [ "$1" = "toolchain" ]; then
  echo "leanprover/lean4:v4.35.0 (default)"
  exit 0
fi
if [ "$3" = "lean" ] && [ "$4" = "--stdin" ]; then
  echo "kernel failure" 1>&2
  exit 1
fi
exit 1
`,
        { mode: 0o755 },
      );

      const smoke = await defaultRunSmokeCheck(['v4.35.0']);
      expect(smoke.ok).toBe(false);
      expect(smoke.toolchainsAvailable).toBe(true);
      expect(smoke.smokeBuildPassed).toBe(false);
      expect(smoke.availableToolchains).toEqual(['v4.35.0']);
    } finally {
      process.env['PATH'] = origPath;
    }
  });

  it('fails closed in LeanProjectRunner on tampered axiomAuditEnvelope and omits lake-runner-live fallback', () => {
    const runner = new LeanProjectRunner({
      mode: ENGINE_MODES.REAL,
      runnerUrl: 'http://127.0.0.1:8080',
      authToken: 's3-token',
      timeoutMs: 2000,
    });
    const req: VerificationRequestV1 = {
      protocolVersion: CANONICAL_VERIFICATION_PROTOCOL,
      requestId: 'req-s3-1',
      scope: 'project',
      sourceDigest: 'a'.repeat(64),
      environment: { leanToolchain: 'v4.35.0' },
      axiomPolicyId: 'polyglot.axioms.standard.v1',
      requireConsensus: true,
    };

    const validEnvelope = buildAxiomAuditEnvelope("'t' depends on axioms: [propext]");
    const cleanEv = runner.toEngineEvidence(req, {
      status: 'success',
      stdout: "'t' depends on axioms: [propext]",
      stderr: '',
      exitCode: 0,
      durationMs: 10,
      verified: true,
      fallback: false,
      axiomAuditEnvelope: validEnvelope,
    });
    expect(cleanEv.outcome).toBe('accepted');
    expect(cleanEv.imageDigest).toBeUndefined();

    const tamperedEv = runner.toEngineEvidence(req, {
      status: 'success',
      stdout: "'t' depends on axioms: [propext]",
      stderr: '',
      exitCode: 0,
      durationMs: 10,
      verified: true,
      fallback: false,
      axiomAuditEnvelope: { ...validEnvelope, observedAxioms: [] },
    });
    expect(tamperedEv.outcome).toBe('rejected');
    expect(tamperedEv.axiomAudit.status).toBe('failed');
    expect(tamperedEv.axiomAudit.violations).toContain('AXIOM_AUDIT_DIGEST_MISMATCH');
  });
});
