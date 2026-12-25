// Built from server/src/runners/femev-runner-daemon.ts for Node 22 ESM runtime

// server/src/runners/femev-runner-daemon.ts
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
var MAX_REQUEST_BYTES = 512 * 1024;
var DEFAULT_RUN_TIMEOUT_MS = 15e3;
var QUALIFIED_TOOLCHAINS = ["v4.34.0-rc1", "v4.35.0"];
function safeCompareBearer(suppliedHeader, expectedToken) {
  if (!suppliedHeader || !suppliedHeader.startsWith("Bearer ")) return false;
  const supplied = suppliedHeader.slice(7).trim();
  if (!supplied) return false;
  const a = Buffer.from(supplied, "utf8");
  const b = Buffer.from(expectedToken, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
function resolveBeamBinary(explicit) {
  if (explicit) return explicit;
  const candidates = ["/home/femevrunner/.local/bin/beam", "/root/.local/bin/beam"];
  return candidates.find((cand) => fs.existsSync(cand)) ?? "beam";
}
async function defaultProbeFemevReadiness(beamBinary) {
  const beamBin = resolveBeamBinary(beamBinary);
  const runVersion = (bin) => new Promise((resolve) => {
    execFile(bin, ["--version"], { timeout: 4e3 }, (err, stdout) => {
      resolve({ ok: !err, out: stdout.trim() });
    });
  });
  const [leanRes, beamRes] = await Promise.all([runVersion("lean"), runVersion(beamBin)]);
  return {
    ok: leanRes.ok,
    leanVersion: leanRes.out || void 0,
    beamAvailable: beamRes.ok,
    error: leanRes.ok ? void 0 : "lean binary unavailable in container PATH"
  };
}
function execSubprocess(bin, args, timeoutMs, usedBeam, startedAt) {
  return new Promise((resolve) => {
    execFile(bin, args, { timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 }, (err, stdout, stderr) => {
      const durationMs = Math.max(1, Math.round(performance.now() - startedAt));
      const numericCode = err && typeof err.code === "number" ? err.code : err ? 1 : 0;
      resolve({
        stdout,
        stderr: stderr || (err ? err.message : ""),
        exitCode: numericCode,
        durationMs,
        usedBeam
      });
    });
  });
}
async function defaultExecuteFemevRunAt(input, beamBinary) {
  const beamBin = resolveBeamBinary(beamBinary);
  const startedAt = performance.now();
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "femev-run-"));
  const filePath = path.join(tmpDir, "SpeculativeCheck.lean");
  try {
    await fsp.writeFile(filePath, input.code, "utf8");
    const probe = await defaultProbeFemevReadiness(beamBin);
    if (probe.beamAvailable) {
      return await execSubprocess(
        beamBin,
        ["run-at", "--text-file", filePath, "--line", String(input.line), "--column", String(input.column)],
        input.timeoutMs,
        true,
        startedAt
      );
    }
    return await execSubprocess(
      "elan",
      ["run", `leanprover/lean4:${input.toolchain}`, "lean", filePath],
      input.timeoutMs,
      false,
      startedAt
    );
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => void 0);
  }
}
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    req.on("data", (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > MAX_REQUEST_BYTES) {
        settled = true;
        req.pause();
        reject(Object.assign(new Error("Request payload exceeds 512 KiB"), { status: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          reject(Object.assign(new Error("Body must be a JSON object"), { status: 400 }));
          return;
        }
        resolve(parsed);
      } catch {
        reject(Object.assign(new Error("Malformed JSON request body"), { status: 400 }));
      }
    });
    req.on("error", (err) => {
      if (settled) return;
      settled = true;
      reject(Object.assign(err, { status: 400 }));
    });
  });
}
function writeJson(res, status, body) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...status === 413 ? { Connection: "close" } : {}
  });
  res.end(JSON.stringify(body));
}
function getHttpErrorStatus(err) {
  if (typeof err === "object" && err !== null && "status" in err) {
    const candidate = err.status;
    if (typeof candidate === "number") return candidate;
  }
  return 400;
}
function readSafeInt(value, min, fallback) {
  return typeof value === "number" && Number.isInteger(value) && value >= min ? value : fallback;
}
function authorizeFemevRequest(req, res, ctx) {
  if (!ctx.authToken && !ctx.isProduction) return true;
  const authHeader = typeof req.headers.authorization === "string" ? req.headers.authorization : void 0;
  if (ctx.authToken && safeCompareBearer(authHeader, ctx.authToken)) return true;
  writeJson(res, 401, {
    error: "UNAUTHORIZED",
    detail: "Valid Bearer FEMEV_RUNNER_AUTH_TOKEN is required."
  });
  return false;
}
async function parseRunAtRequest(req, res, toolchains) {
  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    const status = getHttpErrorStatus(err);
    writeJson(res, status, {
      error: status === 413 ? "PAYLOAD_TOO_LARGE" : "INVALID_JSON_INPUT",
      detail: err instanceof Error ? err.message : "Invalid JSON body"
    });
    return null;
  }
  const code = typeof body["code"] === "string" ? body["code"] : "";
  if (!code.trim()) {
    writeJson(res, 400, {
      error: "EMPTY_CODE",
      detail: "code must be a non-empty Lean snippet."
    });
    return null;
  }
  const toolchain = (typeof body["toolchain"] === "string" ? body["toolchain"] : toolchains[0] ?? "v4.34.0-rc1").trim().replace(/^leanprover\/lean4:/, "");
  if (!toolchains.includes(toolchain)) {
    writeJson(res, 422, {
      error: "LEAN_BEAM_TOOLCHAIN_UNSUPPORTED",
      requested: toolchain,
      supported: toolchains
    });
    return null;
  }
  return {
    code,
    line: readSafeInt(body["line"], 1, 1),
    column: readSafeInt(body["column"], 0, 0),
    toolchain
  };
}
async function handleFemevHealth(res, ctx) {
  const readiness = await ctx.probeReadiness();
  writeJson(res, 200, {
    status: "ok",
    service: "femev-runner",
    toolchains: ctx.toolchains,
    leanBeam: readiness.beamAvailable,
    nodeVersion: process.version,
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
}
async function handleFemevReadyz(res, ctx) {
  const readiness = await ctx.probeReadiness();
  if (readiness.ok) {
    writeJson(res, 200, {
      status: "ready",
      smokeBuildPassed: true,
      toolchains: ctx.toolchains,
      leanBeam: readiness.beamAvailable,
      ...readiness.leanVersion ? { leanVersion: readiness.leanVersion } : {},
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    });
    return;
  }
  writeJson(res, 503, {
    status: "not_ready",
    smokeBuildPassed: false,
    leanBeam: readiness.beamAvailable,
    error: readiness.error ?? "FEMEV Lean runtime unavailable",
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
}
async function handleFemevRunAt(req, res, ctx) {
  if (!authorizeFemevRequest(req, res, ctx)) return;
  const parsed = await parseRunAtRequest(req, res, ctx.toolchains);
  if (!parsed) return;
  const result = await ctx.executeRunAt({
    code: parsed.code,
    line: parsed.line,
    column: parsed.column,
    toolchain: parsed.toolchain,
    timeoutMs: DEFAULT_RUN_TIMEOUT_MS
  });
  writeJson(res, 200, {
    stdout: result.stdout,
    stderr: result.stderr,
    exitCode: result.exitCode,
    durationMs: result.durationMs,
    toolchain: parsed.toolchain,
    usedBeam: result.usedBeam
  });
}
function createFemevRunnerHandler(deps = {}) {
  const ctx = {
    authToken: (deps.authToken ?? process.env["FEMEV_RUNNER_AUTH_TOKEN"] ?? "").trim(),
    isProduction: deps.isProduction ?? process.env["NODE_ENV"] === "production",
    toolchains: deps.toolchains ?? [...QUALIFIED_TOOLCHAINS],
    probeReadiness: deps.probeReadiness ?? (() => defaultProbeFemevReadiness(deps.beamBinary)),
    executeRunAt: deps.executeRunAt ?? ((input) => defaultExecuteFemevRunAt(input, deps.beamBinary))
  };
  return async function handleRequest(req, res) {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    const method = (req.method ?? "GET").toUpperCase();
    if (method === "GET" && reqUrl.pathname === "/health") {
      await handleFemevHealth(res, ctx);
      return;
    }
    if (method === "GET" && reqUrl.pathname === "/readyz") {
      await handleFemevReadyz(res, ctx);
      return;
    }
    if (method === "POST" && reqUrl.pathname === "/run-at") {
      await handleFemevRunAt(req, res, ctx);
      return;
    }
    writeJson(res, 404, {
      error: "NOT_FOUND",
      detail: `Route ${method} ${reqUrl.pathname} is not exposed by femev-runner.`
    });
  };
}
function createFemevRunnerServer(deps = {}) {
  const handler = createFemevRunnerHandler(deps);
  return http.createServer((req, res) => {
    void handler(req, res).catch((err) => {
      if (!res.headersSent) {
        writeJson(res, 500, {
          error: "INTERNAL_RUNNER_ERROR",
          detail: err instanceof Error ? err.message : String(err)
        });
      }
    });
  });
}
function isMainEntry() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return path.resolve(entry) === path.resolve(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}
if (isMainEntry()) {
  const port = Number(process.env["PORT"] ?? 8080);
  const server = createFemevRunnerServer();
  server.listen(port, "0.0.0.0", () => {
    process.stdout.write(
      `${JSON.stringify({
        level: "info",
        service: "femev-runner",
        event: "listening",
        port,
        host: "0.0.0.0"
      })}
`
    );
  });
}
export {
  createFemevRunnerHandler,
  createFemevRunnerServer,
  defaultExecuteFemevRunAt,
  defaultProbeFemevReadiness
};
