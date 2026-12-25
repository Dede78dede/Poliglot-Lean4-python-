// Built from server/src/runners/lean-runner-daemon.ts for Node 22 ESM runtime

// server/src/runners/lean-runner-daemon.ts
import http from "node:http";
import crypto2 from "node:crypto";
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

// server/src/runners/lean-runner-audit.ts
import crypto from "node:crypto";
var AXIOM_AUDIT_SCHEMA_VERSION = "polyglot.axiom-audit.v2";
function computeAxiomAuditDigest(input) {
  const canonicalRecords = [...input.targetRecords].map((r) => ({
    target: r.target,
    status: r.status,
    axioms: [...r.axioms].sort()
  })).sort((a, b) => a.target < b.target ? -1 : a.target > b.target ? 1 : 0);
  const canonical = JSON.stringify({
    schemaVersion: input.schemaVersion,
    source: input.source,
    status: input.status,
    declarationsAudited: input.declarationsAudited,
    observedAxioms: [...input.observedAxioms].sort(),
    expectedTargets: [...input.expectedTargets].sort(),
    auditedTargets: [...input.auditedTargets].sort(),
    missingTargets: [...input.missingTargets].sort(),
    duplicateTargets: [...input.duplicateTargets].sort(),
    targetRecords: canonicalRecords,
    requestId: input.requestId ?? null,
    sourceDigest: input.sourceDigest ?? null,
    manifestDigest: input.manifestDigest ?? null,
    toolchain: input.toolchain ?? null,
    runnerImageDigest: input.runnerImageDigest ?? null
  });
  return crypto.createHash("sha256").update(canonical, "utf8").digest("hex");
}
function finalizeAxiomAuditEnvelope(params) {
  const b = params.binding;
  const bindingFields = {
    ...b?.requestId !== void 0 ? { requestId: b.requestId } : {},
    ...b?.sourceDigest !== void 0 ? { sourceDigest: b.sourceDigest } : {},
    ...b?.manifestDigest !== void 0 ? { manifestDigest: b.manifestDigest } : {},
    ...b?.toolchain !== void 0 ? { toolchain: b.toolchain } : {},
    ...b?.runnerImageDigest !== void 0 ? { runnerImageDigest: b.runnerImageDigest } : {}
  };
  const digestSha256 = computeAxiomAuditDigest({
    schemaVersion: AXIOM_AUDIT_SCHEMA_VERSION,
    source: params.source,
    status: params.status,
    declarationsAudited: params.declarationsAudited,
    observedAxioms: params.observedAxioms,
    expectedTargets: params.expectedTargets,
    auditedTargets: params.auditedTargets,
    missingTargets: params.missingTargets,
    duplicateTargets: params.duplicateTargets,
    targetRecords: params.targetRecords,
    ...bindingFields
  });
  return {
    schemaVersion: AXIOM_AUDIT_SCHEMA_VERSION,
    source: params.source,
    status: params.status,
    declarationsAudited: params.declarationsAudited,
    observedAxioms: [...params.observedAxioms],
    expectedTargets: [...params.expectedTargets],
    auditedTargets: [...params.auditedTargets],
    missingTargets: [...params.missingTargets],
    duplicateTargets: [...params.duplicateTargets],
    targetRecords: [...params.targetRecords],
    ...bindingFields,
    digestSha256
  };
}
function buildIsolatedAxiomAuditEnvelope(records, binding = {}) {
  const expectedTargets = Array.from(
    new Set((binding.expectedTargets ?? []).map((t) => t.trim()).filter(Boolean))
  ).sort();
  const seenCounts = /* @__PURE__ */ new Map();
  const observed = /* @__PURE__ */ new Set();
  const normalizedRecords = [];
  let hasInconclusive = false;
  for (const rec of records) {
    const target = rec.target.trim();
    if (!target) continue;
    seenCounts.set(target, (seenCounts.get(target) ?? 0) + 1);
    const cleanedAxioms = Array.from(
      new Set(rec.axioms.map((a) => a.trim()).filter(Boolean))
    ).sort();
    for (const ax of cleanedAxioms) {
      observed.add(ax);
    }
    if (rec.status !== "audited") {
      hasInconclusive = true;
    }
    normalizedRecords.push({
      target,
      status: rec.status,
      axioms: cleanedAxioms
    });
  }
  const duplicateTargets = [...seenCounts.entries()].filter(([, count]) => count > 1).map(([target]) => target).sort();
  const auditedTargets = normalizedRecords.filter((r) => r.status === "audited").map((r) => r.target).sort();
  const uniqueAuditedSet = new Set(auditedTargets);
  const missingTargets = expectedTargets.filter((t) => !uniqueAuditedSet.has(t));
  const observedAxioms = Array.from(observed).sort();
  const declarationsAudited = normalizedRecords.filter((r) => r.status === "audited").length;
  const isComplete = expectedTargets.length > 0 && missingTargets.length === 0 && duplicateTargets.length === 0 && !hasInconclusive && uniqueAuditedSet.size === expectedTargets.length && normalizedRecords.every((r) => expectedTargets.includes(r.target));
  const status = normalizedRecords.length === 0 ? "not_reported" : isComplete ? "reported" : "incomplete";
  return finalizeAxiomAuditEnvelope({
    source: status === "not_reported" ? "unreported" : "isolated_kernel_channel",
    status,
    declarationsAudited,
    observedAxioms,
    expectedTargets,
    auditedTargets: [...uniqueAuditedSet].sort(),
    missingTargets,
    duplicateTargets,
    targetRecords: normalizedRecords,
    binding
  });
}
function buildAxiomAuditEnvelope(output, binding) {
  const observed = /* @__PURE__ */ new Set();
  const targetRecords = [];
  const seenCounts = /* @__PURE__ */ new Map();
  let declarationsAudited = 0;
  const listRe = /(?:'([^']+)'\s+)?depends on axioms:\s*\[([^\]]*)\]/gi;
  let match;
  while ((match = listRe.exec(output)) !== null) {
    declarationsAudited += 1;
    const rawTarget = (match[1] ?? "").trim();
    const rawList = match[2] ?? "";
    const declAxioms = [];
    for (const item of rawList.split(",")) {
      const cleaned = item.trim();
      if (cleaned) {
        observed.add(cleaned);
        declAxioms.push(cleaned);
      }
    }
    if (rawTarget) {
      seenCounts.set(rawTarget, (seenCounts.get(rawTarget) ?? 0) + 1);
      targetRecords.push({
        target: rawTarget,
        status: "audited",
        axioms: Array.from(new Set(declAxioms)).sort()
      });
    }
  }
  const zeroRe = /(?:'([^']+)'\s+)?does not depend on any axioms/gi;
  while ((match = zeroRe.exec(output)) !== null) {
    declarationsAudited += 1;
    const rawTarget = (match[1] ?? "").trim();
    if (rawTarget) {
      seenCounts.set(rawTarget, (seenCounts.get(rawTarget) ?? 0) + 1);
      targetRecords.push({
        target: rawTarget,
        status: "audited",
        axioms: []
      });
    }
  }
  const observedAxioms = Array.from(observed).sort();
  const expectedTargets = Array.from(
    new Set((binding?.expectedTargets ?? []).map((t) => t.trim()).filter(Boolean))
  ).sort();
  const auditedTargets = Array.from(new Set(targetRecords.map((r) => r.target))).sort();
  const duplicateTargets = [...seenCounts.entries()].filter(([, count]) => count > 1).map(([target]) => target).sort();
  const missingTargets = expectedTargets.filter((t) => !auditedTargets.includes(t));
  let status;
  if (declarationsAudited === 0) {
    status = "not_reported";
  } else if (expectedTargets.length > 0 && (missingTargets.length > 0 || duplicateTargets.length > 0)) {
    status = "incomplete";
  } else {
    status = "reported";
  }
  const source = declarationsAudited > 0 ? "structured_kernel_output" : "unreported";
  return finalizeAxiomAuditEnvelope({
    source,
    status,
    declarationsAudited,
    observedAxioms,
    expectedTargets,
    auditedTargets,
    missingTargets,
    duplicateTargets,
    targetRecords,
    ...binding !== void 0 ? { binding } : {}
  });
}
function verifyAxiomAuditEnvelopeDigest(envelope) {
  if (envelope.schemaVersion !== AXIOM_AUDIT_SCHEMA_VERSION) {
    return false;
  }
  if (!Array.isArray(envelope.observedAxioms) || !Array.isArray(envelope.expectedTargets) || !Array.isArray(envelope.auditedTargets) || !Array.isArray(envelope.missingTargets) || !Array.isArray(envelope.duplicateTargets) || !Array.isArray(envelope.targetRecords)) {
    return false;
  }
  if (!Number.isInteger(envelope.declarationsAudited) || envelope.declarationsAudited < 0) {
    return false;
  }
  if (envelope.source === "unreported" && envelope.status === "reported") {
    return false;
  }
  const expected = computeAxiomAuditDigest({
    schemaVersion: envelope.schemaVersion,
    source: envelope.source,
    status: envelope.status,
    declarationsAudited: envelope.declarationsAudited,
    observedAxioms: envelope.observedAxioms,
    expectedTargets: envelope.expectedTargets,
    auditedTargets: envelope.auditedTargets,
    missingTargets: envelope.missingTargets,
    duplicateTargets: envelope.duplicateTargets,
    targetRecords: envelope.targetRecords,
    ...envelope.requestId !== void 0 ? { requestId: envelope.requestId } : {},
    ...envelope.sourceDigest !== void 0 ? { sourceDigest: envelope.sourceDigest } : {},
    ...envelope.manifestDigest !== void 0 ? { manifestDigest: envelope.manifestDigest } : {},
    ...envelope.toolchain !== void 0 ? { toolchain: envelope.toolchain } : {},
    ...envelope.runnerImageDigest !== void 0 ? { runnerImageDigest: envelope.runnerImageDigest } : {}
  });
  return envelope.digestSha256 === expected;
}
function extractObservedAxioms(output) {
  const envelope = buildAxiomAuditEnvelope(output);
  if (envelope.status !== "reported") {
    return void 0;
  }
  return [...envelope.observedAxioms];
}

// server/src/runners/lean-runner-daemon.ts
var MAX_REQUEST_BYTES = 1024 * 1024;
var MAX_OUTPUT_BYTES = 5 * 1024 * 1024;
var DEFAULT_BUILD_TIMEOUT_MS = 24e4;
var SAFE_ID_RE = /^[a-zA-Z0-9._-]+$/;
var SMOKE_PROBE_TIMEOUT_MS = 1e4;
var SMOKE_PROBE_SOURCE = [
  "theorem __polyglot_smoke : True := trivial",
  "#print axioms __polyglot_smoke",
  ""
].join("\n");
var LEAN_SUBPROCESS_ENV_ALLOWLIST = [
  "PATH",
  "HOME",
  "TMPDIR",
  "TEMP",
  "TMP",
  "ELAN_HOME",
  "RUSTUP_HOME",
  "CARGO_HOME",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR"
];
function safeCompareBearer(suppliedHeader, expectedToken) {
  if (!suppliedHeader || !suppliedHeader.startsWith("Bearer ")) {
    return false;
  }
  const supplied = suppliedHeader.slice(7).trim();
  if (!supplied) return false;
  const a = Buffer.from(supplied, "utf8");
  const b = Buffer.from(expectedToken, "utf8");
  if (a.length !== b.length) return false;
  return crypto2.timingSafeEqual(a, b);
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
    throw new Error("PATH_TRAVERSAL_BLOCKED: Session path escapes SESSION_STORE_ROOT.");
  }
  return candidate;
}
function buildLeanSubprocessEnv(mathlibCacheDir, sourceEnv = process.env) {
  const sanitized = {};
  for (const key of LEAN_SUBPROCESS_ENV_ALLOWLIST) {
    const value = sourceEnv[key];
    if (typeof value === "string" && value.length > 0) {
      sanitized[key] = value;
    }
  }
  if (typeof mathlibCacheDir === "string" && mathlibCacheDir.length > 0) {
    sanitized["MATHLIB_CACHE_DIR"] = mathlibCacheDir;
  } else if (typeof sourceEnv["MATHLIB_CACHE_DIR"] === "string" && sourceEnv["MATHLIB_CACHE_DIR"].length > 0) {
    sanitized["MATHLIB_CACHE_DIR"] = sourceEnv["MATHLIB_CACHE_DIR"];
  }
  return sanitized;
}
function normalizeExitCode(err) {
  const code = err.code;
  return typeof code === "number" && Number.isInteger(code) ? code : 1;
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
        env: buildLeanSubprocessEnv(input.mathlibCacheDir)
      },
      (err, stdout, stderr) => {
        const durationMs = Math.max(1, Math.round(performance.now() - startedAt));
        if (!err) {
          resolve({ stdout, stderr, exitCode: 0, durationMs });
          return;
        }
        const killed = Boolean(err.killed);
        const suffix = killed ? `
[Process terminated after ${input.timeoutMs}ms timeout]` : "";
        resolve({
          stdout,
          stderr: `${stderr || err.message}${suffix}`.trim(),
          exitCode: normalizeExitCode(err),
          durationMs
        });
      }
    );
  });
}
async function listInstalledElanToolchains() {
  return new Promise((resolve) => {
    execFile(
      "elan",
      ["toolchain", "list"],
      { timeout: 4e3, maxBuffer: 256 * 1024, env: buildLeanSubprocessEnv() },
      (err, stdout, stderr) => {
        if (err) {
          resolve({ ok: false, lines: [], detail: stderr || err.message });
          return;
        }
        const lines = stdout.split("\n").map((line) => line.trim()).filter(Boolean);
        resolve({ ok: true, lines });
      }
    );
  });
}
async function runSmokeKernelProbe(probeToolchain) {
  const elanRef = formatElanToolchain(probeToolchain);
  const probeStart = performance.now();
  return new Promise((resolve) => {
    const child = execFile(
      "elan",
      ["run", elanRef, "lean", "--stdin"],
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
          durationMs
        });
      }
    );
    if (child.stdin) {
      child.stdin.on("error", () => {
      });
      child.stdin.write(SMOKE_PROBE_SOURCE);
      child.stdin.end();
    }
  });
}
async function defaultRunSmokeCheck(toolchains) {
  const installedLines = await listInstalledElanToolchains();
  if (!installedLines.ok) {
    return {
      ok: false,
      toolchainsAvailable: false,
      smokeBuildPassed: false,
      availableToolchains: [],
      detail: installedLines.detail ?? "Failed to list elan toolchains."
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
      detail: `None of the requested Lean toolchains (${toolchains.join(", ")}) are installed.`
    };
  }
  const smokeProbe = await runSmokeKernelProbe(probeToolchain);
  const audit = buildAxiomAuditEnvelope(`${smokeProbe.stdout}
${smokeProbe.stderr}`);
  const smokePassed = smokeProbe.exitCode === 0 && audit.status === "reported" && audit.observedAxioms.length === 0;
  if (!smokePassed) {
    return {
      ok: false,
      toolchainsAvailable: true,
      smokeBuildPassed: false,
      availableToolchains: matched,
      smokeProbeDurationMs: smokeProbe.durationMs,
      detail: smokeProbe.stderr.trim() || `Smoke kernel probe failed for ${probeToolchain} (exitCode=${smokeProbe.exitCode}, axiomStatus=${audit.status}).`
    };
  }
  return {
    ok: true,
    toolchainsAvailable: true,
    smokeBuildPassed: true,
    availableToolchains: matched,
    smokeProbeDurationMs: smokeProbe.durationMs
  };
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
function getHttpErrorStatus(err) {
  if (typeof err === "object" && err !== null && "status" in err) {
    const candidate = err.status;
    if (typeof candidate === "number") return candidate;
  }
  return 400;
}
function readOptionalTrimmedString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : void 0;
}
function parseExpectedTargets(raw) {
  if (!Array.isArray(raw)) return void 0;
  return raw.filter((t) => typeof t === "string" && SAFE_ID_RE.test(t.trim()) && t.trim().length <= 128).map((t) => t.trim());
}
function authorizeBuildRequest(req, res, ctx) {
  if (!ctx.authToken && !ctx.isProduction) return true;
  const authHeader = typeof req.headers.authorization === "string" ? req.headers.authorization : void 0;
  if (ctx.authToken && safeCompareBearer(authHeader, ctx.authToken)) return true;
  writeJson(res, 401, {
    error: "UNAUTHORIZED",
    detail: "Valid Bearer LEAN_RUNNER_AUTH_TOKEN is required."
  });
  return false;
}
async function parseAndValidateBuildRequest(req, res, ctx) {
  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    const status = getHttpErrorStatus(err);
    writeJson(res, status, {
      error: status === 413 ? "PAYLOAD_TOO_LARGE" : "INVALID_JSON_INPUT",
      detail: err instanceof Error ? err.message : "Invalid request payload"
    });
    return null;
  }
  const sessionId = typeof body["sessionId"] === "string" ? body["sessionId"] : "";
  const target = typeof body["target"] === "string" ? body["target"].trim() : "default";
  const rawToolchain = typeof body["toolchain"] === "string" ? body["toolchain"].trim() : DEFAULT_LEAN_TOOLCHAIN;
  const toolchain = rawToolchain.replace(/^leanprover\/lean4:/, "") || DEFAULT_LEAN_TOOLCHAIN;
  let projectDir;
  try {
    projectDir = assertSafeSessionDirectory(ctx.sessionStoreRoot, sessionId);
  } catch (err) {
    writeJson(res, 400, {
      error: "INVALID_SESSION_PATH",
      detail: err instanceof Error ? err.message : "Invalid session identifier"
    });
    return null;
  }
  if (!target || !SAFE_ID_RE.test(target) || target.length > 64) {
    writeJson(res, 400, {
      error: "INVALID_TARGET",
      detail: "Build target must be a safe alphanumeric Lake target name."
    });
    return null;
  }
  if (!ctx.installedToolchains.includes(toolchain)) {
    writeJson(res, 409, {
      error: "TOOLCHAIN_NOT_INSTALLED",
      requested: toolchain,
      available: ctx.installedToolchains
    });
    return null;
  }
  const expectedTargets = parseExpectedTargets(body["expectedTargets"]);
  const requestId = readOptionalTrimmedString(body["requestId"]);
  const sourceDigest = readOptionalTrimmedString(body["sourceDigest"]);
  const manifestDigest = readOptionalTrimmedString(body["manifestDigest"]);
  const auditBinding = {
    ...expectedTargets !== void 0 ? { expectedTargets } : {},
    ...requestId !== void 0 ? { requestId } : {},
    ...sourceDigest !== void 0 ? { sourceDigest } : {},
    ...manifestDigest !== void 0 ? { manifestDigest } : {},
    toolchain,
    ...ctx.imageDigest !== void 0 ? { runnerImageDigest: ctx.imageDigest } : {}
  };
  return { sessionId: sessionId.trim(), projectDir, target, toolchain, expectedTargets, auditBinding };
}
function resolveBuildAxiomEnvelope(result, expectedTargets, auditBinding) {
  if (result.isolatedAxiomAudit) {
    return buildIsolatedAxiomAuditEnvelope(result.isolatedAxiomAudit.targetRecords, auditBinding);
  }
  if (expectedTargets !== void 0 && expectedTargets.length > 0) {
    return buildIsolatedAxiomAuditEnvelope([], auditBinding);
  }
  return buildAxiomAuditEnvelope(`${result.stdout}
${result.stderr}`, auditBinding);
}
async function handleReadyzRequest(res, ctx) {
  const smoke = await ctx.runSmokeCheck([...ctx.installedToolchains]);
  const toolchainsAvailable = smoke.toolchainsAvailable ?? smoke.availableToolchains.length > 0;
  const smokeBuildPassed = smoke.smokeBuildPassed ?? smoke.ok;
  const ready = smoke.ok && smokeBuildPassed;
  const common = {
    toolchainsAvailable,
    smokeBuildPassed: ready,
    toolchains: smoke.availableToolchains,
    imageDigestConfigured: Boolean(ctx.imageDigest),
    ...ctx.imageDigest ? { imageDigest: ctx.imageDigest } : {},
    ...smoke.smokeProbeDurationMs !== void 0 ? { smokeProbeDurationMs: smoke.smokeProbeDurationMs } : {},
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  };
  if (ready) {
    writeJson(res, 200, {
      status: "ready",
      defaultToolchain: DEFAULT_LEAN_TOOLCHAIN,
      sessionStoreRoot: ctx.sessionStoreRoot,
      mathlibCacheAvailable: fs.existsSync(ctx.mathlibCacheDir),
      ...common
    });
    return;
  }
  writeJson(res, 503, {
    status: "not_ready",
    error: smoke.detail ?? "Lean toolchain smoke verification failed",
    ...common
  });
}
async function handleBuildRequest(req, res, ctx) {
  if (!authorizeBuildRequest(req, res, ctx)) return;
  const validated = await parseAndValidateBuildRequest(req, res, ctx);
  if (!validated) return;
  const timeoutMs = Number.isFinite(ctx.buildTimeoutMs) && ctx.buildTimeoutMs > 0 ? ctx.buildTimeoutMs : DEFAULT_BUILD_TIMEOUT_MS;
  const result = await ctx.executeBuild({
    sessionId: validated.sessionId,
    projectDir: validated.projectDir,
    target: validated.target,
    toolchain: validated.toolchain,
    timeoutMs,
    mathlibCacheDir: ctx.mathlibCacheDir
  });
  const axiomAuditEnvelope = resolveBuildAxiomEnvelope(
    result,
    validated.expectedTargets,
    validated.auditBinding
  );
  writeJson(res, 200, {
    stdout: result.stdout,
    stderr: result.stderr,
    exitCode: result.exitCode,
    durationMs: result.durationMs,
    toolchain: validated.toolchain,
    toolchains: ctx.installedToolchains,
    ...ctx.imageDigest ? { imageDigest: ctx.imageDigest } : {},
    ...result.memoryBytes !== void 0 ? { memoryBytes: result.memoryBytes } : {},
    axiomAuditEnvelope,
    ...axiomAuditEnvelope.status === "reported" ? { axioms: [...axiomAuditEnvelope.observedAxioms] } : {}
  });
}
function createLeanRunnerHandler(deps = {}) {
  const rawImageDigest = (deps.imageDigest ?? process.env["LEAN_RUNNER_IMAGE_DIGEST"] ?? "").trim();
  const ctx = {
    sessionStoreRoot: path.resolve(
      deps.sessionStoreRoot ?? process.env["SESSION_STORE_ROOT"] ?? "/workspace/projects"
    ),
    mathlibCacheDir: path.resolve(
      deps.mathlibCacheDir ?? process.env["MATHLIB_CACHE_DIR"] ?? "/home/leanrunner/.cache/mathlib"
    ),
    authToken: (deps.authToken ?? process.env["LEAN_RUNNER_AUTH_TOKEN"] ?? "").trim(),
    isProduction: deps.isProduction ?? process.env["NODE_ENV"] === "production",
    installedToolchains: deps.installedToolchains ?? [...AVAILABLE_LEAN_TOOLCHAINS],
    imageDigest: rawImageDigest.length > 0 ? rawImageDigest : void 0,
    buildTimeoutMs: deps.buildTimeoutMs ?? Number(process.env["LEAN_BUILD_TIMEOUT_MS"] ?? DEFAULT_BUILD_TIMEOUT_MS),
    executeBuild: deps.executeBuild ?? defaultExecuteBuild,
    runSmokeCheck: deps.runSmokeCheck ?? defaultRunSmokeCheck
  };
  return async function handleRequest(req, res) {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    const method = (req.method ?? "GET").toUpperCase();
    if (method === "GET" && reqUrl.pathname === "/health") {
      writeJson(res, 200, {
        status: "ok",
        service: "lean-runner",
        nodeVersion: process.version,
        toolchains: ctx.installedToolchains,
        timestamp: (/* @__PURE__ */ new Date()).toISOString()
      });
      return;
    }
    if (method === "GET" && reqUrl.pathname === "/readyz") {
      await handleReadyzRequest(res, ctx);
      return;
    }
    if (method === "POST" && reqUrl.pathname === "/build") {
      await handleBuildRequest(req, res, ctx);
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
  AXIOM_AUDIT_SCHEMA_VERSION,
  assertSafeSessionDirectory,
  buildAxiomAuditEnvelope,
  buildIsolatedAxiomAuditEnvelope,
  buildLeanSubprocessEnv,
  computeAxiomAuditDigest,
  createLeanRunnerHandler,
  createLeanRunnerServer,
  defaultExecuteBuild,
  defaultRunSmokeCheck,
  extractObservedAxioms,
  safeCompareBearer,
  verifyAxiomAuditEnvelopeDigest
};
