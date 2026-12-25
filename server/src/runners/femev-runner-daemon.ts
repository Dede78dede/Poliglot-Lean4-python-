/**
 * Isolated FEMEV & lean-beam Runner Daemon (Node 22 ESM)
 *
 * Replaces the inline `node -e` mock server in docker/femev-runner/Dockerfile
 * with a structured HTTP daemon supporting:
 * - GET /health  : Liveness probe reporting installed toolchains & beam status
 * - GET /readyz  : Verifies `lean` and `beam` CLI readiness
 * - POST /run-at : Authenticated speculative tactic runner against `beam` / `lean`
 */

import http, { type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const MAX_REQUEST_BYTES = 512 * 1024;
const DEFAULT_RUN_TIMEOUT_MS = 15_000;
const QUALIFIED_TOOLCHAINS = ['v4.34.0-rc1', 'v4.35.0'] as const;

export interface FemevCommandResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
  readonly durationMs: number;
  readonly usedBeam: boolean;
}

export interface FemevReadinessResult {
  readonly ok: boolean;
  readonly leanVersion?: string;
  readonly beamAvailable: boolean;
  readonly error?: string;
}

export interface FemevDaemonDependencies {
  readonly authToken?: string;
  readonly isProduction?: boolean;
  readonly beamBinary?: string;
  readonly toolchains?: readonly string[];
  readonly probeReadiness?: () => Promise<FemevReadinessResult>;
  readonly executeRunAt?: (input: {
    code: string;
    line: number;
    column: number;
    toolchain: string;
    timeoutMs: number;
  }) => Promise<FemevCommandResult>;
}

interface FemevRuntimeContext {
  readonly authToken: string;
  readonly isProduction: boolean;
  readonly toolchains: readonly string[];
  readonly probeReadiness: () => Promise<FemevReadinessResult>;
  readonly executeRunAt: NonNullable<FemevDaemonDependencies['executeRunAt']>;
}

interface ParsedRunAtInput {
  readonly code: string;
  readonly line: number;
  readonly column: number;
  readonly toolchain: string;
}

function safeCompareBearer(suppliedHeader: string | undefined, expectedToken: string): boolean {
  if (!suppliedHeader || !suppliedHeader.startsWith('Bearer ')) return false;
  const supplied = suppliedHeader.slice(7).trim();
  if (!supplied) return false;
  const a = Buffer.from(supplied, 'utf8');
  const b = Buffer.from(expectedToken, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function resolveBeamBinary(explicit?: string): string {
  if (explicit) return explicit;
  const candidates = ['/home/femevrunner/.local/bin/beam', '/root/.local/bin/beam'];
  return candidates.find((cand) => fs.existsSync(cand)) ?? 'beam';
}

export async function defaultProbeFemevReadiness(beamBinary?: string): Promise<FemevReadinessResult> {
  const beamBin = resolveBeamBinary(beamBinary);

  const runVersion = (bin: string): Promise<{ ok: boolean; out: string }> =>
    new Promise((resolve) => {
      execFile(bin, ['--version'], { timeout: 4000 }, (err, stdout) => {
        resolve({ ok: !err, out: stdout.trim() });
      });
    });

  const [leanRes, beamRes] = await Promise.all([runVersion('lean'), runVersion(beamBin)]);
  return {
    ok: leanRes.ok,
    leanVersion: leanRes.out || undefined,
    beamAvailable: beamRes.ok,
    error: leanRes.ok ? undefined : 'lean binary unavailable in container PATH',
  };
}

function execSubprocess(
  bin: string,
  args: string[],
  timeoutMs: number,
  usedBeam: boolean,
  startedAt: number,
): Promise<FemevCommandResult> {
  return new Promise<FemevCommandResult>((resolve) => {
    execFile(bin, args, { timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 }, (err, stdout, stderr) => {
      const durationMs = Math.max(1, Math.round(performance.now() - startedAt));
      const numericCode =
        err && typeof (err as { code?: unknown }).code === 'number'
          ? (err as { code: number }).code
          : err
            ? 1
            : 0;
      resolve({
        stdout,
        stderr: stderr || (err ? err.message : ''),
        exitCode: numericCode,
        durationMs,
        usedBeam,
      });
    });
  });
}

export async function defaultExecuteFemevRunAt(
  input: { code: string; line: number; column: number; toolchain: string; timeoutMs: number },
  beamBinary?: string,
): Promise<FemevCommandResult> {
  const beamBin = resolveBeamBinary(beamBinary);
  const startedAt = performance.now();
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'femev-run-'));
  const filePath = path.join(tmpDir, 'SpeculativeCheck.lean');

  try {
    await fsp.writeFile(filePath, input.code, 'utf8');
    const probe = await defaultProbeFemevReadiness(beamBin);

    if (probe.beamAvailable) {
      return await execSubprocess(
        beamBin,
        ['run-at', '--text-file', filePath, '--line', String(input.line), '--column', String(input.column)],
        input.timeoutMs,
        true,
        startedAt,
      );
    }

    return await execSubprocess(
      'elan',
      ['run', `leanprover/lean4:${input.toolchain}`, 'lean', filePath],
      input.timeoutMs,
      false,
      startedAt,
    );
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    req.on('data', (chunk: Buffer) => {
      if (settled) return;
      total += chunk.length;
      if (total > MAX_REQUEST_BYTES) {
        settled = true;
        req.pause();
        reject(Object.assign(new Error('Request payload exceeds 512 KiB'), { status: 413 }));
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
          reject(Object.assign(new Error('Body must be a JSON object'), { status: 400 }));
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

function readSafeInt(value: unknown, min: number, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min ? value : fallback;
}

function authorizeFemevRequest(req: IncomingMessage, res: ServerResponse, ctx: FemevRuntimeContext): boolean {
  if (!ctx.authToken && !ctx.isProduction) return true;
  const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined;
  if (ctx.authToken && safeCompareBearer(authHeader, ctx.authToken)) return true;
  writeJson(res, 401, {
    error: 'UNAUTHORIZED',
    detail: 'Valid Bearer FEMEV_RUNNER_AUTH_TOKEN is required.',
  });
  return false;
}

async function parseRunAtRequest(
  req: IncomingMessage,
  res: ServerResponse,
  toolchains: readonly string[],
): Promise<ParsedRunAtInput | null> {
  let body: Record<string, unknown>;
  try {
    body = await readJsonBody(req);
  } catch (err: unknown) {
    const status = getHttpErrorStatus(err);
    writeJson(res, status, {
      error: status === 413 ? 'PAYLOAD_TOO_LARGE' : 'INVALID_JSON_INPUT',
      detail: err instanceof Error ? err.message : 'Invalid JSON body',
    });
    return null;
  }

  const code = typeof body['code'] === 'string' ? body['code'] : '';
  if (!code.trim()) {
    writeJson(res, 400, {
      error: 'EMPTY_CODE',
      detail: 'code must be a non-empty Lean snippet.',
    });
    return null;
  }

  const toolchain = (typeof body['toolchain'] === 'string' ? body['toolchain'] : toolchains[0] ?? 'v4.34.0-rc1')
    .trim()
    .replace(/^leanprover\/lean4:/, '');
  if (!toolchains.includes(toolchain)) {
    writeJson(res, 422, {
      error: 'LEAN_BEAM_TOOLCHAIN_UNSUPPORTED',
      requested: toolchain,
      supported: toolchains,
    });
    return null;
  }

  return {
    code,
    line: readSafeInt(body['line'], 1, 1),
    column: readSafeInt(body['column'], 0, 0),
    toolchain,
  };
}

async function handleFemevHealth(res: ServerResponse, ctx: FemevRuntimeContext): Promise<void> {
  const readiness = await ctx.probeReadiness();
  writeJson(res, 200, {
    status: 'ok',
    service: 'femev-runner',
    toolchains: ctx.toolchains,
    leanBeam: readiness.beamAvailable,
    nodeVersion: process.version,
    timestamp: new Date().toISOString(),
  });
}

async function handleFemevReadyz(res: ServerResponse, ctx: FemevRuntimeContext): Promise<void> {
  const readiness = await ctx.probeReadiness();
  if (readiness.ok) {
    writeJson(res, 200, {
      status: 'ready',
      smokeBuildPassed: true,
      toolchains: ctx.toolchains,
      leanBeam: readiness.beamAvailable,
      ...(readiness.leanVersion ? { leanVersion: readiness.leanVersion } : {}),
      timestamp: new Date().toISOString(),
    });
    return;
  }
  writeJson(res, 503, {
    status: 'not_ready',
    smokeBuildPassed: false,
    leanBeam: readiness.beamAvailable,
    error: readiness.error ?? 'FEMEV Lean runtime unavailable',
    timestamp: new Date().toISOString(),
  });
}

async function handleFemevRunAt(req: IncomingMessage, res: ServerResponse, ctx: FemevRuntimeContext): Promise<void> {
  if (!authorizeFemevRequest(req, res, ctx)) return;
  const parsed = await parseRunAtRequest(req, res, ctx.toolchains);
  if (!parsed) return;

  const result = await ctx.executeRunAt({
    code: parsed.code,
    line: parsed.line,
    column: parsed.column,
    toolchain: parsed.toolchain,
    timeoutMs: DEFAULT_RUN_TIMEOUT_MS,
  });

  writeJson(res, 200, {
    stdout: result.stdout,
    stderr: result.stderr,
    exitCode: result.exitCode,
    durationMs: result.durationMs,
    toolchain: parsed.toolchain,
    usedBeam: result.usedBeam,
  });
}

export function createFemevRunnerHandler(deps: FemevDaemonDependencies = {}) {
  const ctx: FemevRuntimeContext = {
    authToken: (deps.authToken ?? process.env['FEMEV_RUNNER_AUTH_TOKEN'] ?? '').trim(),
    isProduction: deps.isProduction ?? process.env['NODE_ENV'] === 'production',
    toolchains: deps.toolchains ?? [...QUALIFIED_TOOLCHAINS],
    probeReadiness: deps.probeReadiness ?? (() => defaultProbeFemevReadiness(deps.beamBinary)),
    executeRunAt: deps.executeRunAt ?? ((input) => defaultExecuteFemevRunAt(input, deps.beamBinary)),
  };

  return async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    const method = (req.method ?? 'GET').toUpperCase();

    if (method === 'GET' && reqUrl.pathname === '/health') {
      await handleFemevHealth(res, ctx);
      return;
    }
    if (method === 'GET' && reqUrl.pathname === '/readyz') {
      await handleFemevReadyz(res, ctx);
      return;
    }
    if (method === 'POST' && reqUrl.pathname === '/run-at') {
      await handleFemevRunAt(req, res, ctx);
      return;
    }

    writeJson(res, 404, {
      error: 'NOT_FOUND',
      detail: `Route ${method} ${reqUrl.pathname} is not exposed by femev-runner.`,
    });
  };
}

export function createFemevRunnerServer(deps: FemevDaemonDependencies = {}): Server {
  const handler = createFemevRunnerHandler(deps);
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
  const server = createFemevRunnerServer();
  server.listen(port, '0.0.0.0', () => {
    process.stdout.write(
      `${JSON.stringify({
        level: 'info',
        service: 'femev-runner',
        event: 'listening',
        port,
        host: '0.0.0.0',
      })}\n`,
    );
  });
}
