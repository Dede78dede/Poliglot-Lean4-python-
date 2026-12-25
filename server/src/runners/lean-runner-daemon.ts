/**
 * Isolated Lean 4 Project Runner Daemon (Node 22 ESM)
 *
 * Replaces the missing JS runner entrypoint referenced by docker/lean-runner/Dockerfile.
 * Executes inside the isolated --internal=true Docker network (`lean-isolated-net`)
 * exposing:
 * - GET /health  : Liveness probe
 * - GET /readyz  : Toolchain & local Elan smoke-check readiness probe
 * - POST /build  : Authenticated, path-contained `lake build` executor per session
 *
 * Security invariants:
 * - Timing-safe Bearer authentication on POST /build
 * - Strict path-containment inside SESSION_STORE_ROOT (zero traversal)
 * - No shell interpolation (`execFile` / `spawn` with `shell: false`)
 * - Strict subprocess env allowlist (never forwards full parent environment)
 * - Never fabricates axioms or epistemic seals
 */

import http, { type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  AVAILABLE_LEAN_TOOLCHAINS,
  DEFAULT_LEAN_TOOLCHAIN,
  formatElanToolchain,
} from '../../../shared/config/toolchain-policy';
import {
  AXIOM_AUDIT_SCHEMA_VERSION,
  buildAxiomAuditEnvelope,
  buildIsolatedAxiomAuditEnvelope,
  computeAxiomAuditDigest,
  extractObservedAxioms,
  verifyAxiomAuditEnvelopeDigest,
  type AxiomAuditBindingOptions,
  type AxiomAuditTargetRecord,
  type LeanAxiomAuditEnvelope,
} from './lean-runner-audit';

export {
  AXIOM_AUDIT_SCHEMA_VERSION,
  buildAxiomAuditEnvelope,
  buildIsolatedAxiomAuditEnvelope,
  computeAxiomAuditDigest,
  extractObservedAxioms,
  verifyAxiomAuditEnvelopeDigest,
  type AxiomAuditBindingOptions,
  type AxiomAuditTargetRecord,
  type LeanAxiomAuditEnvelope,
};

const MAX_REQUEST_BYTES = 1024 * 1024; // 1 MiB
const MAX_OUTPUT_BYTES = 5 * 1024 * 1024; // 5 MiB capture cap
const DEFAULT_BUILD_TIMEOUT_MS = 240_000;
const SAFE_ID_RE = /^[a-zA-Z0-9._-]+$/;
const SMOKE_PROBE_TIMEOUT_MS = 10_000;
const SMOKE_PROBE_SOURCE = [
  'theorem __polyglot_smoke : True := trivial',
  '#print axioms __polyglot_smoke',
  '',
].join('\n');

const LEAN_SUBPROCESS_ENV_ALLOWLIST = [
  'PATH',
  'HOME',
  'TMPDIR',
  'TEMP',
  'TMP',
  'ELAN_HOME',
  'RUSTUP_HOME',
  'CARGO_HOME',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
] as const;

export interface LeanRunnerBuildInput {
  readonly sessionId: string;
  readonly projectDir: string;
  readonly target: string;
  readonly toolchain: string;
  readonly timeoutMs: number;
  readonly mathlibCacheDir: string;
}

export interface LeanRunnerCommandOutput {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
  readonly durationMs: number;
  readonly memoryBytes?: number;
  readonly isolatedAxiomAudit?: {
    readonly targetRecords: readonly AxiomAuditTargetRecord[];
    readonly source?: 'isolated_kernel_channel';
  };
}

export interface LeanRunnerSmokeResult {
  readonly ok: boolean;
  readonly availableToolchains: readonly string[];
  readonly toolchainsAvailable?: boolean;
  readonly smokeBuildPassed?: boolean;
  readonly smokeProbeDurationMs?: number;
  readonly detail?: string;
}

export interface LeanRunnerDaemonDependencies {
  readonly sessionStoreRoot?: string;
  readonly mathlibCacheDir?: string;
  readonly authToken?: string;
  readonly installedToolchains?: readonly string[];
  readonly imageDigest?: string;
  readonly buildTimeoutMs?: number;
  readonly isProduction?: boolean;
  readonly executeBuild?: (input: LeanRunnerBuildInput) => Promise<LeanRunnerCommandOutput>;
  readonly runSmokeCheck?: (toolchains: readonly string[]) => Promise<LeanRunnerSmokeResult>;
}

export interface LeanRunnerHttpResponse {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

interface LeanRunnerRuntimeContext {
  readonly sessionStoreRoot: string;
  readonly mathlibCacheDir: string;
  readonly authToken: string;
  readonly isProduction: boolean;
  readonly installedToolchains: readonly string[];
  readonly imageDigest: string | undefined;
  readonly buildTimeoutMs: number;
  readonly executeBuild: NonNullable<LeanRunnerDaemonDependencies['executeBuild']>;
  readonly runSmokeCheck: NonNullable<LeanRunnerDaemonDependencies['runSmokeCheck']>;
}

interface ValidatedBuildRequest {
  readonly sessionId: string;
  readonly projectDir: string;
  readonly target: string;
  readonly toolchain: string;
  readonly expectedTargets?: readonly string[] | undefined;
  readonly auditBinding: AxiomAuditBindingOptions;
}

export function safeCompareBearer(suppliedHeader: string | undefined, expectedToken: string): boolean {
  if (!suppliedHeader || !suppliedHeader.startsWith('Bearer ')) {
    return false;
  }
  const supplied = suppliedHeader.slice(7).trim();
  if (!supplied) return false;
  const a = Buffer.from(supplied, 'utf8');
  const b = Buffer.from(expectedToken, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function assertSafeSessionDirectory(sessionStoreRoot: string, sessionId: string): string {
  const trimmed = sessionId.trim();
  if (!trimmed || !SAFE_ID_RE.test(trimmed) || trimmed.includes('..') || trimmed === '.') {
    throw new Error(`INVALID_SESSION_ID: Session identifier "${sessionId}" is invalid.`);
  }

  const rootResolved = path.resolve(sessionStoreRoot);
  const candidate = path.resolve(rootResolved, trimmed);
  const rel = path.relative(rootResolved, candidate);

  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('PATH_TRAVERSAL_BLOCKED: Session path escapes SESSION_STORE_ROOT.');
  }
  return candidate;
}

export function buildLeanSubprocessEnv(
  mathlibCacheDir?: string,
  sourceEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const sanitized: NodeJS.ProcessEnv = {};
  for (const key of LEAN_SUBPROCESS_ENV_ALLOWLIST) {
    const value = sourceEnv[key];
    if (typeof value === 'string' && value.length > 0) {
      sanitized[key] = value;
    }
  }
  if (typeof mathlibCacheDir === 'string' && mathlibCacheDir.length > 0) {
    sanitized['MATHLIB_CACHE_DIR'] = mathlibCacheDir;
  } else if (typeof sourceEnv['MATHLIB_CACHE_DIR'] === 'string' && sourceEnv['MATHLIB_CACHE_DIR'].length > 0) {
    sanitized['MATHLIB_CACHE_DIR'] = sourceEnv['MATHLIB_CACHE_DIR'];
  }
  return sanitized;
}

function normalizeExitCode(err: { readonly code?: string | number | null }): number {
  const code = err.code;
  return typeof code === 'number' && Number.isInteger(code) ? code : 1;
}

export async function defaultExecuteBuild(input: LeanRunnerBuildInput): Promise<LeanRunnerCommandOutput> {
  const startedAt = performance.now();
  await fsp.mkdir(input.projectDir, { recursive: true });

  const elanRef = formatElanToolchain(input.toolchain);
  const args =
    input.target && input.target !== 'default'
      ? ['run', elanRef, 'lake', 'build', input.target]
      : ['run', elanRef, 'lake', 'build'];

  return new Promise<LeanRunnerCommandOutput>((resolve) => {
    execFile(
      'elan',
      args,
      {
        cwd: input.projectDir,
        timeout: input.timeoutMs,
        maxBuffer: MAX_OUTPUT_BYTES,
        env: buildLeanSubprocessEnv(input.mathlibCacheDir),
      },
      (err, stdout, stderr) => {
        const durationMs = Math.max(1, Math.round(performance.now() - startedAt));
        if (!err) {
          resolve({ stdout, stderr, exitCode: 0, durationMs });
          return;
        }
        const killed = Boolean((err as { killed?: boolean }).killed);
        const suffix = killed ? `\n[Process terminated after ${input.timeoutMs}ms timeout]` : '';
        resolve({
          stdout,
          stderr: `${stderr || err.message}${suffix}`.trim(),
          exitCode: normalizeExitCode(err),
          durationMs,
        });
      },
    );
  });
}

async function listInstalledElanToolchains(): Promise<{ ok: boolean; lines: string[]; detail?: string }> {
  return new Promise((resolve) => {
    execFile(
      'elan',
      ['toolchain', 'list'],
      { timeout: 4000, maxBuffer: 256 * 1024, env: buildLeanSubprocessEnv() },
      (err, stdout, stderr) => {
        if (err) {
          resolve({ ok: false, lines: [], detail: stderr || err.message });
          return;
        }
        const lines = stdout
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean);
        resolve({ ok: true, lines });
      },
    );
  });
}

async function runSmokeKernelProbe(probeToolchain: string): Promise<{
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
}> {
  const elanRef = formatElanToolchain(probeToolchain);
  const probeStart = performance.now();

  return new Promise((resolve) => {
    const child = execFile(
      'elan',
      ['run', elanRef, 'lean', '--stdin'],
      { timeout: SMOKE_PROBE_TIMEOUT_MS, maxBuffer: 256 * 1024, env: buildLeanSubprocessEnv() },
      (err, stdout, stderr) => {
        const durationMs = Math.max(1, Math.round(performance.now() - probeStart));
        if (!err) {
          resolve({ exitCode: 0, stdout, stderr, durationMs });
          return;
        }
        resolve({
          exitCode: normalizeExitCode(err),
          stdout,
          stderr: stderr || err.message,
          durationMs,
        });
      },
    );
    if (child.stdin) {
      child.stdin.on('error', () => {
        // Ignore EPIPE when child exits before consuming stdin; exit handler reports failure.
      });
      child.stdin.write(SMOKE_PROBE_SOURCE);
      child.stdin.end();
    }
  });
}

export async function defaultRunSmokeCheck(toolchains: readonly string[]): Promise<LeanRunnerSmokeResult> {
  const installedLines = await listInstalledElanToolchains();
  if (!installedLines.ok) {
    return {
      ok: false,
      toolchainsAvailable: false,
      smokeBuildPassed: false,
      availableToolchains: [],
      detail: installedLines.detail ?? 'Failed to list elan toolchains.',
    };
  }

  const matched = toolchains.filter((tc) => installedLines.lines.some((line) => line.includes(tc)));
  const probeToolchain = matched[0];
  if (!probeToolchain) {
    return {
      ok: false,
      toolchainsAvailable: false,
      smokeBuildPassed: false,
      availableToolchains: [],
      detail: `None of the requested Lean toolchains (${toolchains.join(', ')}) are installed.`,
    };
  }

  const smokeProbe = await runSmokeKernelProbe(probeToolchain);
  const audit = buildAxiomAuditEnvelope(`${smokeProbe.stdout}\n${smokeProbe.stderr}`);
  const smokePassed =
    smokeProbe.exitCode === 0 && audit.status === 'reported' && audit.observedAxioms.length === 0;

  if (!smokePassed) {
    return {
      ok: false,
      toolchainsAvailable: true,
      smokeBuildPassed: false,
      availableToolchains: matched,
      smokeProbeDurationMs: smokeProbe.durationMs,
      detail:
        smokeProbe.stderr.trim() ||
        `Smoke kernel probe failed for ${probeToolchain} (exitCode=${smokeProbe.exitCode}, axiomStatus=${audit.status}).`,
    };
  }

  return {
    ok: true,
    toolchainsAvailable: true,
    smokeBuildPassed: true,
    availableToolchains: matched,
    smokeProbeDurationMs: smokeProbe.durationMs,
  };
}

function readJsonBody(req: IncomingMessage, maxBytes = MAX_REQUEST_BYTES): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    req.on('data', (chunk: Buffer) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        req.pause();
        reject(Object.assign(new Error('Request payload too large'), { status: 413 }));
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          reject(Object.assign(new Error('Request body must be a JSON object'), { status: 400 }));
          return;
        }
        resolve(parsed as Record<string, unknown>);
      } catch {
        reject(Object.assign(new Error('Malformed JSON request body'), { status: 400 }));
      }
    });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(Object.assign(err, { status: 400 }));
    });
  });
}

function writeJson(res: ServerResponse, status: number, body: Record<string, unknown>): void {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...(status === 413 ? { Connection: 'close' } : {}),
  });
  res.end(JSON.stringify(body));
}

function getHttpErrorStatus(err: unknown): number {
  if (typeof err === 'object' && err !== null && 'status' in err) {
    const candidate = (err as { status: unknown }).status;
    if (typeof candidate === 'number') return candidate;
  }
  return 400;
}

function readOptionalTrimmedString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function parseExpectedTargets(raw: unknown): readonly string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw
    .filter((t): t is string => typeof t === 'string' && SAFE_ID_RE.test(t.trim()) && t.trim().length <= 128)
    .map((t) => t.trim());
}

function authorizeBuildRequest(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: LeanRunnerRuntimeContext,
): boolean {
  if (!ctx.authToken && !ctx.isProduction) return true;
  const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined;
  if (ctx.authToken && safeCompareBearer(authHeader, ctx.authToken)) return true;
  writeJson(res, 401, {
    error: 'UNAUTHORIZED',
    detail: 'Valid Bearer LEAN_RUNNER_AUTH_TOKEN is required.',
  });
  return false;
}

async function parseAndValidateBuildRequest(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: LeanRunnerRuntimeContext,
): Promise<ValidatedBuildRequest | null> {
  let body: Record<string, unknown>;
  try {
    body = await readJsonBody(req);
  } catch (err: unknown) {
    const status = getHttpErrorStatus(err);
    writeJson(res, status, {
      error: status === 413 ? 'PAYLOAD_TOO_LARGE' : 'INVALID_JSON_INPUT',
      detail: err instanceof Error ? err.message : 'Invalid request payload',
    });
    return null;
  }

  const sessionId = typeof body['sessionId'] === 'string' ? body['sessionId'] : '';
  const target = typeof body['target'] === 'string' ? body['target'].trim() : 'default';
  const rawToolchain = typeof body['toolchain'] === 'string' ? body['toolchain'].trim() : DEFAULT_LEAN_TOOLCHAIN;
  const toolchain = rawToolchain.replace(/^leanprover\/lean4:/, '') || DEFAULT_LEAN_TOOLCHAIN;

  let projectDir: string;
  try {
    projectDir = assertSafeSessionDirectory(ctx.sessionStoreRoot, sessionId);
  } catch (err: unknown) {
    writeJson(res, 400, {
      error: 'INVALID_SESSION_PATH',
      detail: err instanceof Error ? err.message : 'Invalid session identifier',
    });
    return null;
  }

  if (!target || !SAFE_ID_RE.test(target) || target.length > 64) {
    writeJson(res, 400, {
      error: 'INVALID_TARGET',
      detail: 'Build target must be a safe alphanumeric Lake target name.',
    });
    return null;
  }

  if (!ctx.installedToolchains.includes(toolchain)) {
    writeJson(res, 409, {
      error: 'TOOLCHAIN_NOT_INSTALLED',
      requested: toolchain,
      available: ctx.installedToolchains,
    });
    return null;
  }

  const expectedTargets = parseExpectedTargets(body['expectedTargets']);
  const requestId = readOptionalTrimmedString(body['requestId']);
  const sourceDigest = readOptionalTrimmedString(body['sourceDigest']);
  const manifestDigest = readOptionalTrimmedString(body['manifestDigest']);
  const auditBinding: AxiomAuditBindingOptions = {
    ...(expectedTargets !== undefined ? { expectedTargets } : {}),
    ...(requestId !== undefined ? { requestId } : {}),
    ...(sourceDigest !== undefined ? { sourceDigest } : {}),
    ...(manifestDigest !== undefined ? { manifestDigest } : {}),
    toolchain,
    ...(ctx.imageDigest !== undefined ? { runnerImageDigest: ctx.imageDigest } : {}),
  };

  return { sessionId: sessionId.trim(), projectDir, target, toolchain, expectedTargets, auditBinding };
}

function resolveBuildAxiomEnvelope(
  result: LeanRunnerCommandOutput,
  expectedTargets: readonly string[] | undefined,
  auditBinding: AxiomAuditBindingOptions,
): LeanAxiomAuditEnvelope {
  // Security invariant (EPI-01): when expectedTargets are explicitly requested,
  // ONLY trust the runner's isolated machine-readable kernel channel — never infer
  // target completion from untrusted project stdout/stderr.
  if (result.isolatedAxiomAudit) {
    return buildIsolatedAxiomAuditEnvelope(result.isolatedAxiomAudit.targetRecords, auditBinding);
  }
  if (expectedTargets !== undefined && expectedTargets.length > 0) {
    return buildIsolatedAxiomAuditEnvelope([], auditBinding);
  }
  return buildAxiomAuditEnvelope(`${result.stdout}\n${result.stderr}`, auditBinding);
}

async function handleReadyzRequest(res: ServerResponse, ctx: LeanRunnerRuntimeContext): Promise<void> {
  const smoke = await ctx.runSmokeCheck([...ctx.installedToolchains]);
  const toolchainsAvailable = smoke.toolchainsAvailable ?? smoke.availableToolchains.length > 0;
  const smokeBuildPassed = smoke.smokeBuildPassed ?? smoke.ok;
  const ready = smoke.ok && smokeBuildPassed;
  const common = {
    toolchainsAvailable,
    smokeBuildPassed: ready,
    toolchains: smoke.availableToolchains,
    imageDigestConfigured: Boolean(ctx.imageDigest),
    ...(ctx.imageDigest ? { imageDigest: ctx.imageDigest } : {}),
    ...(smoke.smokeProbeDurationMs !== undefined
      ? { smokeProbeDurationMs: smoke.smokeProbeDurationMs }
      : {}),
    timestamp: new Date().toISOString(),
  };

  if (ready) {
    writeJson(res, 200, {
      status: 'ready',
      defaultToolchain: DEFAULT_LEAN_TOOLCHAIN,
      sessionStoreRoot: ctx.sessionStoreRoot,
      mathlibCacheAvailable: fs.existsSync(ctx.mathlibCacheDir),
      ...common,
    });
    return;
  }

  writeJson(res, 503, {
    status: 'not_ready',
    error: smoke.detail ?? 'Lean toolchain smoke verification failed',
    ...common,
  });
}

async function handleBuildRequest(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: LeanRunnerRuntimeContext,
): Promise<void> {
  if (!authorizeBuildRequest(req, res, ctx)) return;
  const validated = await parseAndValidateBuildRequest(req, res, ctx);
  if (!validated) return;

  const timeoutMs =
    Number.isFinite(ctx.buildTimeoutMs) && ctx.buildTimeoutMs > 0 ? ctx.buildTimeoutMs : DEFAULT_BUILD_TIMEOUT_MS;
  const result = await ctx.executeBuild({
    sessionId: validated.sessionId,
    projectDir: validated.projectDir,
    target: validated.target,
    toolchain: validated.toolchain,
    timeoutMs,
    mathlibCacheDir: ctx.mathlibCacheDir,
  });

  const axiomAuditEnvelope = resolveBuildAxiomEnvelope(
    result,
    validated.expectedTargets,
    validated.auditBinding,
  );

  writeJson(res, 200, {
    stdout: result.stdout,
    stderr: result.stderr,
    exitCode: result.exitCode,
    durationMs: result.durationMs,
    toolchain: validated.toolchain,
    toolchains: ctx.installedToolchains,
    ...(ctx.imageDigest ? { imageDigest: ctx.imageDigest } : {}),
    ...(result.memoryBytes !== undefined ? { memoryBytes: result.memoryBytes } : {}),
    axiomAuditEnvelope,
    ...(axiomAuditEnvelope.status === 'reported'
      ? { axioms: [...axiomAuditEnvelope.observedAxioms] }
      : {}),
  });
}

export function createLeanRunnerHandler(deps: LeanRunnerDaemonDependencies = {}) {
  const rawImageDigest = (deps.imageDigest ?? process.env['LEAN_RUNNER_IMAGE_DIGEST'] ?? '').trim();
  const ctx: LeanRunnerRuntimeContext = {
    sessionStoreRoot: path.resolve(
      deps.sessionStoreRoot ?? process.env['SESSION_STORE_ROOT'] ?? '/workspace/projects',
    ),
    mathlibCacheDir: path.resolve(
      deps.mathlibCacheDir ?? process.env['MATHLIB_CACHE_DIR'] ?? '/home/leanrunner/.cache/mathlib',
    ),
    authToken: (deps.authToken ?? process.env['LEAN_RUNNER_AUTH_TOKEN'] ?? '').trim(),
    isProduction: deps.isProduction ?? process.env['NODE_ENV'] === 'production',
    installedToolchains: deps.installedToolchains ?? [...AVAILABLE_LEAN_TOOLCHAINS],
    imageDigest: rawImageDigest.length > 0 ? rawImageDigest : undefined,
    buildTimeoutMs: deps.buildTimeoutMs ?? Number(process.env['LEAN_BUILD_TIMEOUT_MS'] ?? DEFAULT_BUILD_TIMEOUT_MS),
    executeBuild: deps.executeBuild ?? defaultExecuteBuild,
    runSmokeCheck: deps.runSmokeCheck ?? defaultRunSmokeCheck,
  };

  return async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    const method = (req.method ?? 'GET').toUpperCase();

    if (method === 'GET' && reqUrl.pathname === '/health') {
      writeJson(res, 200, {
        status: 'ok',
        service: 'lean-runner',
        nodeVersion: process.version,
        toolchains: ctx.installedToolchains,
        timestamp: new Date().toISOString(),
      });
      return;
    }

    if (method === 'GET' && reqUrl.pathname === '/readyz') {
      await handleReadyzRequest(res, ctx);
      return;
    }

    if (method === 'POST' && reqUrl.pathname === '/build') {
      await handleBuildRequest(req, res, ctx);
      return;
    }

    writeJson(res, 404, {
      error: 'NOT_FOUND',
      detail: `Route ${method} ${reqUrl.pathname} is not exposed by lean-runner.`,
    });
  };
}

export function createLeanRunnerServer(deps: LeanRunnerDaemonDependencies = {}): Server {
  const handler = createLeanRunnerHandler(deps);
  return http.createServer((req, res) => {
    void handler(req, res).catch((err: unknown) => {
      if (!res.headersSent) {
        writeJson(res, 500, {
          error: 'INTERNAL_RUNNER_ERROR',
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    });
  });
}

function isMainEntry(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return path.resolve(entry) === path.resolve(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainEntry()) {
  const port = Number(process.env['PORT'] ?? 8080);
  const server = createLeanRunnerServer();
  server.listen(port, '0.0.0.0', () => {
    process.stdout.write(
      `${JSON.stringify({
        level: 'info',
        service: 'lean-runner',
        event: 'listening',
        port,
        host: '0.0.0.0',
      })}\n`,
    );
  });
}
