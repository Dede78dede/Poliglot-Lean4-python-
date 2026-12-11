// Built from server/src/runners/lean-runner-daemon.ts for Node 22 ESM runtime

// server/src/runners/lean-runner-daemon.ts
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";

// shared/config/toolchain-policy.ts
var AVAILABLE_LEAN_TOOLCHAINS = Object.freeze([
  "v4.28.0",
  "v4.31.0",
  "v4.31.0-rc2",
  "v4.32.2",
  "v4.33.1",
  "v4.34.1",
  "v4.35.0-rc4",
  "v4.35.0"
]);
var DEFAULT_LEAN_TOOLCHAIN = "v4.35.0-rc4";
var TOOLCHAIN_VERSIONS = Object.freeze({
  femevDefault: "v4.35.0",
  kiminaDefault: "v4.35.0-rc4",
  leancert: "v4.32.0",
  leanInteract: "v4.32.2",
  lungo: "v4.34.1",
  pantograph: "v4.33.1",
  nerodiaMinimum: "v4.33.0",
  nerodiaDefault: "v4.33.1",
  lspecDefault: "v4.35.0",
  leanflowDefault: "v4.35.0",
  archiveDefault: "v4.34.0-rc1",
  preflightDefault: "v4.34.0"
});
function formatElanToolchain(version) {
  return version.startsWith("leanprover/lean4:") ? version : `leanprover/lean4:${version}`;
}

// server/src/runners/lean-runner-daemon.ts
var MAX_REQUEST_BYTES = 1024 * 1024;
var MAX_OUTPUT_BYTES = 5 * 1024 * 1024;
var DEFAULT_BUILD_TIMEOUT_MS = 24e4;
var SAFE_ID_RE = /^[a-zA-Z0-9._-]+$/;
function safeCompareBearer(suppliedHeader, expectedToken) {
  if (!suppliedHeader || !suppliedHeader.startsWith("Bearer ")) {
    return false;
  }
  const supplied = suppliedHeader.slice(7).trim();
  if (!supplied) return false;
  const a = Buffer.from(supplied, "utf8");
  const b = Buffer.from(expectedToken, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
function assertSafeSessionDirectory(sessionStoreRoot, sessionId) {
  const trimmed = sessionId.trim();
  if (!trimmed || !SAFE_ID_RE.test(trimmed) || trimmed.includes("..") || trimmed === ".") {
    throw new Error(`INVALID_SESSION_ID: Session identifier "${sessionId}" is invalid.`);
  }
  const rootResolved = path.resolve(sessionStoreRoot);
  const candidate = path.resolve(rootResolved, trimmed);
  const rel = path.relative(rootResolved, candidate);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`PATH_TRAVERSAL_BLOCKED: Session path escapes SESSION_STORE_ROOT.`);
  }
  return candidate;
}
function extractObservedAxioms(output) {
  const match = output.match(/depends on axioms:\s*\[([^\]]*)\]/i);
  if (match && match[1] !== void 0) {
    return match[1].split(",").map((s) => s.trim()).filter(Boolean);
  }
  if (/does not depend on any axioms/i.test(output)) {
    return [];
  }
  return void 0;
}
async function defaultExecuteBuild(input) {
  const startedAt = performance.now();
  await fsp.mkdir(input.projectDir, { recursive: true });
  const elanRef = formatElanToolchain(input.toolchain);
  const args = input.target && input.target !== "default" ? ["run", elanRef, "lake", "build", input.target] : ["run", elanRef, "lake", "build"];
  return new Promise((resolve) => {
    execFile(
      "elan",
      args,
      {
        cwd: input.projectDir,
        timeout: input.timeoutMs,
        maxBuffer: MAX_OUTPUT_BYTES,
        env: {
          ...process.env,
          MATHLIB_CACHE_DIR: input.mathlibCacheDir
        }
      },
      (err, stdout, stderr) => {
        const durationMs = Math.max(1, Math.round(performance.now() - startedAt));
        if (!err) {
          resolve({
            stdout,
            stderr,
            exitCode: 0,
            durationMs
          });
          return;
        }
        const errWithCode = err;
        const numericCode = typeof errWithCode.code === "number" && Number.isInteger(errWithCode.code) ? errWithCode.code : 1;
        const messageSuffix = errWithCode.killed ? `
[Process terminated after ${input.timeoutMs}ms timeout]` : "";
        const errText = stderr || err.message;
        resolve({
          stdout,
          stderr: `${errText}${messageSuffix}`.trim(),
          exitCode: numericCode,
          durationMs
        });
      }
    );
  });
}
async function defaultRunSmokeCheck(toolchains) {
  return new Promise((resolve) => {
    execFile(
      "elan",
      ["toolchain", "list"],
      { timeout: 4e3, maxBuffer: 256 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          resolve({
            ok: false,
            availableToolchains: [],
            detail: stderr || err.message
          });
          return;
        }
        const installedLines = stdout.split("\n").map((line) => line.trim()).filter(Boolean);
        const matched = toolchains.filter(
          (tc) => installedLines.some((line) => line.includes(tc))
        );
        resolve({
          ok: matched.length > 0 || installedLines.length > 0,
          availableToolchains: matched.length > 0 ? matched : toolchains
        });
      }
    );
  });
}
function readJsonBody(req, maxBytes = MAX_REQUEST_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    req.on("data", (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        req.pause();
        reject(Object.assign(new Error("Request payload too large"), { status: 413 }));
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
          reject(Object.assign(new Error("Request body must be a JSON object"), { status: 400 }));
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
function createLeanRunnerHandler(deps = {}) {
  const sessionStoreRoot = path.resolve(
    deps.sessionStoreRoot ?? process.env["SESSION_STORE_ROOT"] ?? "/workspace/projects"
  );
  const mathlibCacheDir = path.resolve(
    deps.mathlibCacheDir ?? process.env["MATHLIB_CACHE_DIR"] ?? "/home/leanrunner/.cache/mathlib"
  );
  const authToken = (deps.authToken ?? process.env["LEAN_RUNNER_AUTH_TOKEN"] ?? "").trim();
  const isProduction = deps.isProduction ?? process.env["NODE_ENV"] === "production";
  const installedToolchains = deps.installedToolchains ?? [...AVAILABLE_LEAN_TOOLCHAINS];
  const imageDigest = deps.imageDigest ?? process.env["LEAN_RUNNER_IMAGE_DIGEST"] ?? "lean-runner-node22";
  const buildTimeoutMs = deps.buildTimeoutMs ?? Number(process.env["LEAN_BUILD_TIMEOUT_MS"] ?? DEFAULT_BUILD_TIMEOUT_MS);
  const executeBuild = deps.executeBuild ?? defaultExecuteBuild;
  const runSmokeCheck = deps.runSmokeCheck ?? defaultRunSmokeCheck;
  return async function handleRequest(req, res) {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    const method = (req.method ?? "GET").toUpperCase();
    if (method === "GET" && reqUrl.pathname === "/health") {
      writeJson(res, 200, {
        status: "ok",
        service: "lean-runner",
        nodeVersion: process.version,
        toolchains: installedToolchains,
        timestamp: (/* @__PURE__ */ new Date()).toISOString()
      });
      return;
    }
    if (method === "GET" && reqUrl.pathname === "/readyz") {
      const smoke = await runSmokeCheck(installedToolchains);
      if (smoke.ok) {
        writeJson(res, 200, {
          status: "ready",
          smokeBuildPassed: true,
          toolchains: smoke.availableToolchains,
          defaultToolchain: DEFAULT_LEAN_TOOLCHAIN,
          sessionStoreRoot,
          mathlibCacheAvailable: fs.existsSync(mathlibCacheDir),
          imageDigest,
          timestamp: (/* @__PURE__ */ new Date()).toISOString()
        });
      } else {
        writeJson(res, 503, {
          status: "not_ready",
          smokeBuildPassed: false,
          error: smoke.detail ?? "Lean toolchain smoke verification failed",
          timestamp: (/* @__PURE__ */ new Date()).toISOString()
        });
      }
      return;
    }
    if (method === "POST" && reqUrl.pathname === "/build") {
      if (authToken || isProduction) {
        const authHeader = typeof req.headers.authorization === "string" ? req.headers.authorization : void 0;
        if (!authToken || !safeCompareBearer(authHeader, authToken)) {
          writeJson(res, 401, {
            error: "UNAUTHORIZED",
            detail: "Valid Bearer LEAN_RUNNER_AUTH_TOKEN is required."
          });
          return;
        }
      }
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        const status = typeof err === "object" && err !== null && "status" in err && typeof err.status === "number" ? err.status : 400;
        writeJson(res, status, {
          error: status === 413 ? "PAYLOAD_TOO_LARGE" : "INVALID_JSON_INPUT",
          detail: err instanceof Error ? err.message : "Invalid request payload"
        });
        return;
      }
      const sessionId = typeof body["sessionId"] === "string" ? body["sessionId"] : "";
      const rawTarget = typeof body["target"] === "string" ? body["target"].trim() : "default";
      const rawToolchain = typeof body["toolchain"] === "string" ? body["toolchain"].trim() : DEFAULT_LEAN_TOOLCHAIN;
      const requestedToolchain = rawToolchain.replace(/^leanprover\/lean4:/, "") || DEFAULT_LEAN_TOOLCHAIN;
      let projectDir;
      try {
        projectDir = assertSafeSessionDirectory(sessionStoreRoot, sessionId);
      } catch (err) {
        writeJson(res, 400, {
          error: "INVALID_SESSION_PATH",
          detail: err instanceof Error ? err.message : "Invalid session identifier"
        });
        return;
      }
      if (!rawTarget || !SAFE_ID_RE.test(rawTarget) || rawTarget.length > 64) {
        writeJson(res, 400, {
          error: "INVALID_TARGET",
          detail: "Build target must be a safe alphanumeric Lake target name."
        });
        return;
      }
      if (!installedToolchains.includes(requestedToolchain)) {
        writeJson(res, 409, {
          error: "TOOLCHAIN_NOT_INSTALLED",
          requested: requestedToolchain,
          available: installedToolchains
        });
        return;
      }
      const result = await executeBuild({
        sessionId: sessionId.trim(),
        projectDir,
        target: rawTarget,
        toolchain: requestedToolchain,
        timeoutMs: Number.isFinite(buildTimeoutMs) && buildTimeoutMs > 0 ? buildTimeoutMs : DEFAULT_BUILD_TIMEOUT_MS,
        mathlibCacheDir
      });
      const observedAxioms = extractObservedAxioms(`${result.stdout}
${result.stderr}`);
      writeJson(res, 200, {
        stdout: result.stdout,
        stderr: result.stderr,
        exitCode: result.exitCode,
        durationMs: result.durationMs,
        toolchain: requestedToolchain,
        toolchains: installedToolchains,
        imageDigest,
        ...result.memoryBytes !== void 0 ? { memoryBytes: result.memoryBytes } : {},
        ...observedAxioms !== void 0 ? { axioms: observedAxioms } : {}
      });
      return;
    }
    writeJson(res, 404, {
      error: "NOT_FOUND",
      detail: `Route ${method} ${reqUrl.pathname} is not exposed by lean-runner.`
    });
  };
}
function createLeanRunnerServer(deps = {}) {
  const handler = createLeanRunnerHandler(deps);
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
  const server = createLeanRunnerServer();
  server.listen(port, "0.0.0.0", () => {
    process.stdout.write(
      `${JSON.stringify({
        level: "info",
        service: "lean-runner",
        event: "listening",
        port,
        host: "0.0.0.0"
      })}
`
    );
  });
}
export {
  assertSafeSessionDirectory,
  createLeanRunnerHandler,
  createLeanRunnerServer,
  defaultExecuteBuild,
  defaultRunSmokeCheck,
  extractObservedAxioms,
  safeCompareBearer
};
