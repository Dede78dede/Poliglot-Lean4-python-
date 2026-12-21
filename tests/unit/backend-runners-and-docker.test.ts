import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import {
  assertSafeSessionDirectory,
  createLeanRunnerServer,
  defaultExecuteBuild,
  defaultRunSmokeCheck,
  extractObservedAxioms,
  safeCompareBearer,
} from '../../server/src/runners/lean-runner-daemon';
import {
  createFemevRunnerServer,
  defaultExecuteFemevRunAt,
  defaultProbeFemevReadiness,
} from '../../server/src/runners/femev-runner-daemon';

async function startEphemeral(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as AddressInfo;
  return `http://127.0.0.1:${addr.port}`;
}

async function stopServer(server: Server): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

describe('Sprint 1: Node 22 Runner Daemons & Container Hardening Linter', () => {
  const servers: Server[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const s = servers.pop();
      if (s) await stopServer(s);
    }
    while (tempDirs.length > 0) {
      const d = tempDirs.pop();
      if (d) fs.rmSync(d, { recursive: true, force: true });
    }
  });

  describe('lean-runner Node 22 HTTP daemon', () => {
    it('serves /health and /readyz reflecting smoke check state', async () => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lr-test-'));
      tempDirs.push(tmp);

      let smokeShouldPass = true;
      const server = createLeanRunnerServer({
        sessionStoreRoot: tmp,
        mathlibCacheDir: tmp,
        authToken: 'runner-secret-token-2026',
        runSmokeCheck: async (toolchains) =>
          smokeShouldPass
            ? { ok: true, availableToolchains: toolchains }
            : { ok: false, availableToolchains: [], detail: 'elan smoke failed' },
      });
      servers.push(server);
      const baseUrl = await startEphemeral(server);

      const healthRes = await fetch(`${baseUrl}/health`);
      expect(healthRes.status).toBe(200);
      const healthBody = (await healthRes.json()) as { status: string; service: string; nodeVersion: string };
      expect(healthBody.status).toBe('ok');
      expect(healthBody.service).toBe('lean-runner');
      expect(healthBody.nodeVersion.startsWith('v')).toBe(true);

      const readyRes = await fetch(`${baseUrl}/readyz`);
      expect(readyRes.status).toBe(200);
      const readyBody = (await readyRes.json()) as { status: string; smokeBuildPassed: boolean; mathlibCacheAvailable: boolean };
      expect(readyBody.status).toBe('ready');
      expect(readyBody.smokeBuildPassed).toBe(true);
      expect(readyBody.mathlibCacheAvailable).toBe(true);

      smokeShouldPass = false;
      const failReadyRes = await fetch(`${baseUrl}/readyz`);
      expect(failReadyRes.status).toBe(503);
      const failReadyBody = (await failReadyRes.json()) as { status: string; smokeBuildPassed: boolean };
      expect(failReadyBody.status).toBe('not_ready');
      expect(failReadyBody.smokeBuildPassed).toBe(false);
    });

    it('enforces Bearer auth, path containment, target/toolchain validation, and real axiom parsing on POST /build', async () => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lr-build-'));
      tempDirs.push(tmp);

      let simulatedOutput = "info: Main built cleanly\n'thm_ok' depends on axioms: [propext, Classical.choice]";
      let simulatedExit = 0;
      let includeMemoryBytes = true;

      const server = createLeanRunnerServer({
        sessionStoreRoot: tmp,
        mathlibCacheDir: tmp,
        authToken: 'runner-secret-token-2026',
        installedToolchains: ['v4.35.0', 'v4.35.0-rc4'],
        executeBuild: async (input) => ({
          stdout: `${simulatedOutput}\ntoolchain=${input.toolchain}\ntarget=${input.target}`,
          stderr: '',
          exitCode: simulatedExit,
          durationMs: 12,
          ...(includeMemoryBytes ? { memoryBytes: 4096 } : {}),
        }),
      });
      servers.push(server);
      const baseUrl = await startEphemeral(server);

      // 1. Unauthorized without token, and production mode fails closed when authToken is empty
      const unauthRes = await fetch(`${baseUrl}/build`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: 'sess-1' }),
      });
      expect(unauthRes.status).toBe(401);

      const failClosedServer = createLeanRunnerServer({
        sessionStoreRoot: tmp,
        mathlibCacheDir: tmp,
        authToken: '',
        isProduction: true,
      });
      servers.push(failClosedServer);
      const failClosedUrl = await startEphemeral(failClosedServer);
      const prodUnauthRes = await fetch(`${failClosedUrl}/build`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer anything' },
        body: JSON.stringify({ sessionId: 'sess-1' }),
      });
      expect(prodUnauthRes.status).toBe(401);

      // Unknown /healthz fallback detail on /readyz when smoke returns no detail
      const noDetailServer = createLeanRunnerServer({
        sessionStoreRoot: tmp,
        mathlibCacheDir: tmp,
        authToken: 'runner-secret-token-2026',
        runSmokeCheck: async () => ({ ok: false, availableToolchains: [] }),
        executeBuild: async () => {
          throw new Error('simulated runner crash');
        },
      });
      servers.push(noDetailServer);
      const noDetailUrl = await startEphemeral(noDetailServer);
      const noDetailReady = await fetch(`${noDetailUrl}/readyz`);
      expect(noDetailReady.status).toBe(503);
      const crashRes = await fetch(`${noDetailUrl}/build`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer runner-secret-token-2026' },
        body: JSON.stringify({ sessionId: 'sess-1' }),
      });
      expect(crashRes.status).toBe(500);

      const authHeaders = {
        'Content-Type': 'application/json',
        Authorization: 'Bearer runner-secret-token-2026',
      };

      // 2. Empty JSON, malformed JSON & array JSON rejected
      const emptyBodyRes = await fetch(`${baseUrl}/build`, {
        method: 'POST',
        headers: authHeaders,
        body: '',
      });
      expect(emptyBodyRes.status).toBe(400);

      const malformedRes = await fetch(`${baseUrl}/build`, {
        method: 'POST',
        headers: authHeaders,
        body: '{invalid-json',
      });
      expect(malformedRes.status).toBe(400);

      const arrayRes = await fetch(`${baseUrl}/build`, {
        method: 'POST',
        headers: authHeaders,
        body: '[]',
      });
      expect(arrayRes.status).toBe(400);

      // 3. Oversized body (> 1 MiB) -> 413
      const hugeRes = await fetch(`${baseUrl}/build`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ sessionId: 'sess-1', padding: 'a'.repeat(1_100_000) }),
      });
      expect(hugeRes.status).toBe(413);

      // 4. Path traversal & invalid sessionId rejected -> 400
      const traversalRes = await fetch(`${baseUrl}/build`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ sessionId: '../etc/passwd', toolchain: 'v4.35.0' }),
      });
      expect(traversalRes.status).toBe(400);

      // 5. Invalid build target (empty / bad chars / >64 chars) -> 400
      const badTargetRes = await fetch(`${baseUrl}/build`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ sessionId: 'sess-1', target: '../bad', toolchain: 'v4.35.0' }),
      });
      expect(badTargetRes.status).toBe(400);

      const longTargetRes = await fetch(`${baseUrl}/build`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ sessionId: 'sess-1', target: 'T'.repeat(70), toolchain: 'v4.35.0' }),
      });
      expect(longTargetRes.status).toBe(400);

      // 6. Uninstalled toolchain -> 409
      const badToolchainRes = await fetch(`${baseUrl}/build`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ sessionId: 'sess-1', target: 'default', toolchain: 'v4.99.0' }),
      });
      expect(badToolchainRes.status).toBe(409);

      // 7. Valid build with axiom list parsing
      const okRes = await fetch(`${baseUrl}/build`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ sessionId: 'sess-1', target: 'Main', toolchain: 'leanprover/lean4:v4.35.0' }),
      });
      expect(okRes.status).toBe(200);
      const okBody = (await okRes.json()) as {
        exitCode: number;
        toolchain: string;
        axioms?: string[];
        memoryBytes?: number;
      };
      expect(okBody.exitCode).toBe(0);
      expect(okBody.toolchain).toBe('v4.35.0');
      expect(okBody.axioms).toEqual(['Classical.choice', 'propext']);
      expect(okBody.memoryBytes).toBe(4096);

      // 8. Valid build with zero axioms reported, plus build omitting memoryBytes & axioms
      simulatedOutput = "'thm_zero' does not depend on any axioms";
      simulatedExit = 0;
      const zeroAxRes = await fetch(`${baseUrl}/build`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ sessionId: 'sess-2' }),
      });
      expect(zeroAxRes.status).toBe(200);
      const zeroAxBody = (await zeroAxRes.json()) as { axioms?: string[] };
      expect(zeroAxBody.axioms).toEqual([]);

      includeMemoryBytes = false;
      simulatedOutput = 'plain build output';
      const plainRes = await fetch(`${baseUrl}/build`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ sessionId: 'sess-3', toolchain: 'leanprover/lean4:' }),
      });
      expect(plainRes.status).toBe(200);
      const plainBody = (await plainRes.json()) as Record<string, unknown>;
      expect(plainBody['memoryBytes']).toBeUndefined();
      expect(plainBody['axioms']).toBeUndefined();

      // Default deps server check
      const defaultLeanServer = createLeanRunnerServer();
      servers.push(defaultLeanServer);
      const defaultLeanUrl = await startEphemeral(defaultLeanServer);
      expect((await fetch(`${defaultLeanUrl}/health`)).status).toBe(200);

      // 9. Unknown route -> 404
      const notFoundRes = await fetch(`${baseUrl}/does-not-exist`);
      expect(notFoundRes.status).toBe(404);
    });

    it('handles helper edge cases and default elan probes across success, non-zero exit, and timeout', async () => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lr-helper-'));
      tempDirs.push(tmp);

      expect(safeCompareBearer(undefined, 'secret')).toBe(false);
      expect(safeCompareBearer('Basic abc', 'secret')).toBe(false);
      expect(safeCompareBearer('Bearer ', 'secret')).toBe(false);
      expect(safeCompareBearer('Bearer wronglen', 'secret')).toBe(false);
      expect(safeCompareBearer('Bearer secret', 'secret')).toBe(true);

      expect(() => assertSafeSessionDirectory(tmp, '')).toThrow(/INVALID_SESSION_ID/);
      expect(() => assertSafeSessionDirectory(tmp, '.')).toThrow(/INVALID_SESSION_ID/);
      expect(() => assertSafeSessionDirectory(tmp, 'a..b')).toThrow(/INVALID_SESSION_ID/);
      expect(assertSafeSessionDirectory(tmp, 'proj-123')).toBe(path.resolve(tmp, 'proj-123'));

      expect(extractObservedAxioms('no axiom info here')).toBeUndefined();
      expect(extractObservedAxioms('thm does not depend on any axioms')).toEqual([]);
      expect(extractObservedAxioms('thm depends on axioms: [propext, Quot.sound]')).toEqual([
        'Quot.sound',
        'propext',
      ]);

      // Missing elan branch
      const origPath = process.env['PATH'] ?? '';
      const binDir = path.join(tmp, 'bin');
      fs.mkdirSync(binDir, { recursive: true });
      const elanBin = path.join(binDir, 'elan');

      try {
        process.env['PATH'] = binDir; // empty binDir -> elan unavailable
        const smokeMissing = await defaultRunSmokeCheck(['v4.35.0']);
        expect(smokeMissing.ok).toBe(false);

        const buildMissing = await defaultExecuteBuild({
          sessionId: 's-missing',
          projectDir: path.join(tmp, 's-missing'),
          target: 'default',
          toolchain: 'v4.35.0',
          timeoutMs: 2000,
          mathlibCacheDir: tmp,
        });
        expect(buildMissing.exitCode).toBe(1);

        // Mock elan binary: success for toolchain list, real bounded lean --stdin smoke probe, build target, non-zero, and timeout
        fs.writeFileSync(
          elanBin,
          `#!/bin/sh
if [ "$1" = "toolchain" ]; then
  echo "leanprover/lean4:v4.35.0 (default)"
  exit 0
fi
if [ "$3" = "lean" ] && [ "$4" = "--stdin" ]; then
  echo "'__polyglot_smoke' does not depend on any axioms"
  exit 0
fi
if [ "$5" = "Main" ] || [ -z "$5" ]; then
  echo "built Main cleanly"
  exit 0
fi
if [ "$5" = "Slow" ]; then
  exec /bin/sleep 2
fi
echo "lake failed" 1>&2
exit 3
`,
          { mode: 0o755 },
        );

        const smokeMatched = await defaultRunSmokeCheck(['v4.35.0']);
        expect(smokeMatched.ok).toBe(true);
        expect(smokeMatched.toolchainsAvailable).toBe(true);
        expect(smokeMatched.smokeBuildPassed).toBe(true);
        expect(smokeMatched.availableToolchains).toContain('v4.35.0');

        const smokeUnmatched = await defaultRunSmokeCheck(['v4.99.0']);
        expect(smokeUnmatched.ok).toBe(false);
        expect(smokeUnmatched.toolchainsAvailable).toBe(false);
        expect(smokeUnmatched.smokeBuildPassed).toBe(false);
        expect(smokeUnmatched.availableToolchains).toEqual([]);

        const buildOk = await defaultExecuteBuild({
          sessionId: 's-ok',
          projectDir: path.join(tmp, 's-ok'),
          target: 'Main',
          toolchain: 'v4.35.0',
          timeoutMs: 2000,
          mathlibCacheDir: tmp,
        });
        expect(buildOk.exitCode).toBe(0);
        expect(buildOk.stdout).toContain('built Main cleanly');

        const buildErr = await defaultExecuteBuild({
          sessionId: 's-err',
          projectDir: path.join(tmp, 's-err'),
          target: 'BadTarget',
          toolchain: 'v4.35.0',
          timeoutMs: 2000,
          mathlibCacheDir: tmp,
        });
        expect(buildErr.exitCode).toBe(3);
        expect(buildErr.stderr).toContain('lake failed');

        const buildTimeout = await defaultExecuteBuild({
          sessionId: 's-timeout',
          projectDir: path.join(tmp, 's-timeout'),
          target: 'Slow',
          toolchain: 'v4.35.0',
          timeoutMs: 80,
          mathlibCacheDir: tmp,
        });
        expect(buildTimeout.exitCode).toBe(1);
        expect(buildTimeout.stderr).toContain('timeout');
      } finally {
        process.env['PATH'] = origPath;
      }
    });
  });

  describe('femev-runner Node 22 HTTP daemon', () => {
    it('serves /health, /readyz, /run-at validation & auth, error paths, and child-process execution cleanly', async () => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'femev-test-'));
      tempDirs.push(tmp);

      let ready = true;
      let shouldThrowExec = false;
      const server = createFemevRunnerServer({
        authToken: 'femev-secret-2026',
        probeReadiness: async () =>
          ready
            ? { ok: true, leanVersion: 'Lean (version 4.35.0)', beamAvailable: true }
            : { ok: false, beamAvailable: false },
        executeRunAt: async (input) => {
          if (shouldThrowExec) throw new Error('femev crashed');
          return {
            stdout: `checked ${input.toolchain} at ${input.line}:${input.column}`,
            stderr: '',
            exitCode: 0,
            durationMs: 9,
            usedBeam: true,
          };
        },
      });
      servers.push(server);
      const baseUrl = await startEphemeral(server);

      const hRes = await fetch(`${baseUrl}/health`);
      expect(hRes.status).toBe(200);
      expect(((await hRes.json()) as { leanBeam: boolean }).leanBeam).toBe(true);

      const rRes = await fetch(`${baseUrl}/readyz`);
      expect(rRes.status).toBe(200);
      expect(((await rRes.json()) as { smokeBuildPassed: boolean }).smokeBuildPassed).toBe(true);

      ready = false;
      const rFailRes = await fetch(`${baseUrl}/readyz`);
      expect(rFailRes.status).toBe(503);

      const prodClosedServer = createFemevRunnerServer({
        authToken: '',
        isProduction: true,
      });
      servers.push(prodClosedServer);
      const prodClosedUrl = await startEphemeral(prodClosedServer);
      const prodDenied = await fetch(`${prodClosedUrl}/run-at`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer nope' },
        body: JSON.stringify({ code: 'def a := 1' }),
      });
      expect(prodDenied.status).toBe(401);

      const unauth = await fetch(`${baseUrl}/run-at`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'theorem t : True := trivial' }),
      });
      expect(unauth.status).toBe(401);

      const badBearer = await fetch(`${baseUrl}/run-at`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer wrong' },
        body: JSON.stringify({ code: 'theorem t : True := trivial' }),
      });
      expect(badBearer.status).toBe(401);

      const emptyBearer = await fetch(`${baseUrl}/run-at`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' },
        body: JSON.stringify({ code: 'theorem t : True := trivial' }),
      });
      expect(emptyBearer.status).toBe(401);

      const defaultFemevServer = createFemevRunnerServer();
      servers.push(defaultFemevServer);
      const defaultFemevUrl = await startEphemeral(defaultFemevServer);
      expect((await fetch(`${defaultFemevUrl}/health`)).status).toBe(200);

      const headers = {
        'Content-Type': 'application/json',
        Authorization: 'Bearer femev-secret-2026',
      };

      const emptyBody = await fetch(`${baseUrl}/run-at`, {
        method: 'POST',
        headers,
        body: '',
      });
      expect(emptyBody.status).toBe(400);

      const malformed = await fetch(`${baseUrl}/run-at`, {
        method: 'POST',
        headers,
        body: '{bad',
      });
      expect(malformed.status).toBe(400);

      const arrBody = await fetch(`${baseUrl}/run-at`, {
        method: 'POST',
        headers,
        body: '[]',
      });
      expect(arrBody.status).toBe(400);

      const hugeBody = await fetch(`${baseUrl}/run-at`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ code: 'a'.repeat(600_000) }),
      });
      expect(hugeBody.status).toBe(413);

      const emptyCode = await fetch(`${baseUrl}/run-at`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ code: '   ' }),
      });
      expect(emptyCode.status).toBe(400);

      const badTc = await fetch(`${baseUrl}/run-at`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ code: 'theorem t : True := trivial', toolchain: 'v4.99.0' }),
      });
      expect(badTc.status).toBe(422);

      // Default line/column/toolchain branch
      const defaultRun = await fetch(`${baseUrl}/run-at`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ code: 'theorem t : True := trivial' }),
      });
      expect(defaultRun.status).toBe(200);
      const defaultRunBody = (await defaultRun.json()) as { stdout: string };
      expect(defaultRunBody.stdout).toContain('at 1:0');

      const validRun = await fetch(`${baseUrl}/run-at`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          code: 'theorem t : True := trivial',
          line: 2,
          column: 10,
          toolchain: 'leanprover/lean4:v4.34.0-rc1',
        }),
      });
      expect(validRun.status).toBe(200);
      const validBody = (await validRun.json()) as { exitCode: number; usedBeam: boolean; stdout: string };
      expect(validBody.exitCode).toBe(0);
      expect(validBody.usedBeam).toBe(true);
      expect(validBody.stdout).toContain('v4.34.0-rc1 at 2:10');

      shouldThrowExec = true;
      const errRun = await fetch(`${baseUrl}/run-at`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ code: 'theorem t : True := trivial' }),
      });
      expect(errRun.status).toBe(500);
      shouldThrowExec = false;

      const notFound = await fetch(`${baseUrl}/missing`);
      expect(notFound.status).toBe(404);

      // Child-process branches via isolated temp PATH mocks for lean, elan, and beam
      const origPath = process.env['PATH'] ?? '';
      const binDir = path.join(tmp, 'bin');
      fs.mkdirSync(binDir, { recursive: true });
      const leanBin = path.join(binDir, 'lean');
      const elanBin = path.join(binDir, 'elan');
      const beamBin = path.join(binDir, 'beam');

      try {
        process.env['PATH'] = binDir;
        const missingProbe = await defaultProbeFemevReadiness('/nonexistent/beam');
        expect(missingProbe.ok).toBe(false);

        fs.writeFileSync(leanBin, '#!/bin/sh\necho "Lean 4.35.0"\nexit 0\n', { mode: 0o755 });
        fs.writeFileSync(elanBin, '#!/bin/sh\necho "elan ok"\nexit 0\n', { mode: 0o755 });
        fs.writeFileSync(
          beamBin,
          '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "beam 0.1"; exit 0; fi\necho "beam tactic ok"\nexit 0\n',
          { mode: 0o755 },
        );

        const beamProbe = await defaultProbeFemevReadiness();
        expect(beamProbe.ok).toBe(true);
        expect(beamProbe.beamAvailable).toBe(true);

        const beamExec = await defaultExecuteFemevRunAt(
          { code: 'def x := 1', line: 1, column: 2, toolchain: 'v4.35.0', timeoutMs: 2000 },
        );
        expect(beamExec.usedBeam).toBe(true);
        expect(beamExec.exitCode).toBe(0);
        expect(beamExec.stdout).toContain('beam tactic ok');

        // Fallback to elan when beam binary fails readiness
        const elanExec = await defaultExecuteFemevRunAt(
          { code: 'def y := 2', line: 1, column: 0, toolchain: 'v4.35.0', timeoutMs: 2000 },
          '/nonexistent/beam',
        );
        expect(elanExec.usedBeam).toBe(false);
        expect(elanExec.exitCode).toBe(0);

        // Non-zero exit from beam
        fs.writeFileSync(
          beamBin,
          '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "beam 0.1"; exit 0; fi\necho "tactic err" 1>&2\nexit 2\n',
          { mode: 0o755 },
        );
        const beamFail = await defaultExecuteFemevRunAt(
          { code: 'def z := 3', line: 1, column: 0, toolchain: 'v4.35.0', timeoutMs: 2000 },
          beamBin,
        );
        expect(beamFail.usedBeam).toBe(true);
        expect(beamFail.exitCode).toBe(2);
      } finally {
        process.env['PATH'] = origPath;
      }
    });
  });

  describe('Dockerfiles & Compose Static Security Linter', () => {
    it('enforces multi-stage Node 22 non-root Studio image, valid COPY targets, and zero Dockerfile anti-patterns', () => {
      const rootDir = process.cwd();
      const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8')) as {
        engines?: { node?: string };
        scripts?: Record<string, string>;
      };
      expect(pkg.engines?.node).toBe('>=22.0.0');
      expect(pkg.scripts?.['build:server']).toBeTruthy();
      expect(pkg.scripts?.['build:runners']).toBeTruthy();

      const studioDocker = fs.readFileSync(path.join(rootDir, 'Dockerfile'), 'utf8');
      expect(studioDocker).toContain('FROM node:22-slim AS builder');
      expect(studioDocker).toContain('FROM node:22-slim AS prod-deps');
      expect(studioDocker).toContain('FROM node:22-slim AS runner');
      expect(studioDocker).toContain('USER polyglot');
      expect(studioDocker).toContain('HEALTHCHECK');
      expect(studioDocker).toContain('CMD ["node", "dist-server/server.mjs"]');
      expect(studioDocker).not.toContain('npx');
      expect(fs.existsSync(path.join(rootDir, '.dockerignore'))).toBe(true);

      const runnerDirs = [
        'lean-runner',
        'femev-runner',
        'leancert-runner',
        'pantograph',
        'pastalean-runner',
      ];

      for (const dir of runnerDirs) {
        const runnerDir = path.join(rootDir, 'docker', dir);
        const dockerfilePath = path.join(runnerDir, 'Dockerfile');
        expect(fs.existsSync(dockerfilePath), `${dockerfilePath} must exist`).toBe(true);
        const content = fs.readFileSync(dockerfilePath, 'utf8');

        const nonCommentContent = content
          .split('\n')
          .filter((l) => !l.trim().startsWith('#'))
          .join('\n');

        expect(content, `${dir} must run as non-root USER`).toMatch(/\nUSER\s+(?!root\b)[a-z0-9_-]+/);
        expect(content, `${dir} must define HEALTHCHECK`).toContain('HEALTHCHECK');
        expect(nonCommentContent, `${dir} must not use silent || true suppressions`).not.toContain('|| true');
        expect(nonCommentContent, `${dir} must not use world-writable chmod 777`).not.toContain('chmod 777');
        expect(nonCommentContent, `${dir} must not clone unpinned @ "main"`).not.toContain('@ "main"');
        expect(nonCommentContent, `${dir} must not embed inline node -e stubs`).not.toContain('node -e');
        expect(nonCommentContent, `${dir} must not install legacy apt nodejs`).not.toMatch(/\bapt-get\b[\s\S]*?\bnodejs\b/);

        // Verify local COPY sources exist within the build context (ignoring COPY --from=...)
        const copyLines = content
          .split('\n')
          .map((l) => l.trim())
          .filter((l) => l.startsWith('COPY ') && !l.includes('--from='));
        for (const line of copyLines) {
          const withoutFlags = line.replace(/^COPY\s+(?:--\S+\s+)*/, '');
          const parts = withoutFlags.split(/\s+/);
          const srcRel = parts[0];
          expect(srcRel, `${dir}: missing COPY source`).toBeTruthy();
          const fullSrc = path.join(runnerDir, srcRel!);
          expect(fs.existsSync(fullSrc), `${dir}: COPY source missing on disk: ${srcRel}`).toBe(true);
        }
      }

      // Check generated runner bundles are non-empty ESM files
      for (const compiledRunner of [
        'docker/lean-runner/server.mjs',
        'docker/femev-runner/server.mjs',
      ]) {
        const abs = path.join(rootDir, compiledRunner);
        expect(fs.existsSync(abs)).toBe(true);
        const code = fs.readFileSync(abs, 'utf8');
        expect(code.length).toBeGreaterThan(1000);
        expect(code).toContain('node:http');
      }

      // Check docker-compose.yml and docker-compose.gateway.yml hardening
      const composeYml = fs.readFileSync(path.join(rootDir, 'docker-compose.yml'), 'utf8');
      expect(composeYml).toContain('internal: true');
      expect(composeYml).toContain('/home/pantograph/.cache/mathlib:ro');
      expect(composeYml).toContain('cap_drop:');
      expect(composeYml).toContain('no-new-privileges:true');
      expect(composeYml).toContain('pids_limit:');
      expect(composeYml).not.toMatch(/image:\s+\S+:latest\b/);

      const gatewayYml = fs.readFileSync(path.join(rootDir, 'docker-compose.gateway.yml'), 'utf8');
      expect(gatewayYml).toContain('cap_drop:');
      expect(gatewayYml).toContain('no-new-privileges:true');
      expect(gatewayYml).toContain('pids_limit:');
      expect(gatewayYml).toContain('resources:');
      expect(gatewayYml).not.toMatch(/:latest\b/);
      expect(gatewayYml).not.toMatch(/:main-latest\b/);
      expect(gatewayYml).not.toContain('sk-polyglot-gateway');
    });
  });
});
