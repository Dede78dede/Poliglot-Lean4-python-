/**
 * Lean 4 Project Runner & Isolated Lake Build Service
 *
 * Manages per-session Lean project workspaces under path-containment guards,
 * resolves installed toolchains strictly against AVAILABLE_LEAN_TOOLCHAINS,
 * enforces production real-runner mode guards, and attaches multi-declaration
 * SHA-256 axiom audit envelopes without minting verification seals directly
 * (hybrid-adjudicator.ts remains the sole certifying authority).
 */

import fs from 'fs/promises';
import path from 'path';
import {
  type LeanRunnerConfig,
  type AvailableLeanToolchain,
  AVAILABLE_LEAN_TOOLCHAINS,
  DEFAULT_LEAN_TOOLCHAIN,
} from '../config/lean-runner-config';
import { sessionManager } from './session-manager';
import { parseLeanProjectSyntax } from './lean-parser-fallback';
import { evaluateFormalVerification } from './verification-formula';
import { assertPathContained } from './verification/server-provenance';
import {
  CANONICAL_VERIFICATION_PROTOCOL,
  STANDARD_AXIOM_ALLOWLIST,
  type AxiomAuditReport,
  type EngineEvidence,
  type VerificationRequestV1,
} from './verification/hybrid-adjudicator';
import { ENGINE_MODES } from '../../../shared/types/verification-ui';
import { createLogger } from '../../../shared/logging/logger';
import { getErrorMessage } from '../../../shared/errors/error-utils';
import {
  buildAxiomAuditEnvelope,
  verifyAxiomAuditEnvelopeDigest,
  type LeanAxiomAuditEnvelope,
} from '../runners/lean-runner-daemon';

const logger = createLogger('lean-project-runner');

function assertRealRunnerModeInProduction(mode: LeanRunnerConfig['mode']): void {
  if (process.env['NODE_ENV'] === 'production' && mode !== ENGINE_MODES.REAL) {
    throw new Error(
      `CRITICAL PRODUCTION GUARD: LeanProjectRunner mode "${mode}" is strictly forbidden in production.`,
    );
  }
}

const MAX_PROJECT_FILES = 500;
const MAX_SINGLE_FILE_BYTES = 5 * 1024 * 1024; // 5 MB

export class ToolchainNotInstalledError extends Error {
  readonly requested: string;
  readonly available: readonly string[];
  readonly statusCode = 409;

  constructor(requested: string, available: readonly string[]) {
    super(`Toolchain "${requested}" is not installed in the isolated --internal=true runtime.`);
    this.name = 'ToolchainNotInstalledError';
    this.requested = requested;
    this.available = available;
  }
}

export class LakeProcessExecutionError extends Error {
  readonly exitCode: number;
  readonly stderr: string;

  constructor(message: string, exitCode: number, stderr: string) {
    super(message);
    this.name = 'LakeProcessExecutionError';
    this.exitCode = exitCode;
    this.stderr = stderr;
  }
}

export interface LeanProjectFile {
  readonly path: string;
  readonly content: string;
}

export interface LeanBuildResultData {
  readonly status: 'success' | 'error' | 'fallback';
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
  readonly durationMs: number;
  readonly verified: boolean;
  readonly fallback: boolean;
  readonly fallbackNotice?: string;
  readonly memoryBytes?: number;
  readonly toolchain?: string;
  readonly imageDigest?: string;
  readonly axioms?: readonly string[];
  readonly axiomAuditEnvelope?: LeanAxiomAuditEnvelope;
}

export class LeanProjectRunner {
  private readonly config: LeanRunnerConfig;

  constructor(config: LeanRunnerConfig) {
    assertRealRunnerModeInProduction(config.mode);
    this.config = config;
  }

  async build(
    sessionId: string,
    files: readonly LeanProjectFile[],
  ): Promise<LeanBuildResultData> {
    assertRealRunnerModeInProduction(this.config.mode);
    if (files.length > MAX_PROJECT_FILES) {
      throw new Error(`PROJECT_QUOTA_EXCEEDED: File count ${files.length} exceeds limit of ${MAX_PROJECT_FILES}.`);
    }

    const sessionDir = sessionManager.getSessionPath(sessionId);
    await sessionManager.createOrTouchSession(sessionId);

    let batchBytes = 0;
    for (const f of files) {
      const byteLen = Buffer.byteLength(f.content, 'utf-8');
      if (byteLen > MAX_SINGLE_FILE_BYTES) {
        throw new Error(`PROJECT_QUOTA_EXCEEDED: File "${f.path}" exceeds 5 MB limit.`);
      }
      batchBytes += byteLen;
    }

    const withinQuota = await sessionManager.checkQuota(sessionId, batchBytes);
    if (!withinQuota) {
      throw new Error('PROJECT_QUOTA_EXCEEDED: Session or aggregate host storage quota exceeded.');
    }

    for (const f of files) {
      const safeFullPath = assertPathContained(sessionDir, f.path);
      await fs.mkdir(path.dirname(safeFullPath), { recursive: true });
      await fs.writeFile(safeFullPath, f.content, 'utf-8');
    }

    if (files.length > 0) {
      sessionManager.updateSessionBytes(sessionId, batchBytes, files.length);
    }

    const toolchainFile = files.find(
      (f) => f.path === 'lean-toolchain' || f.path.endsWith('/lean-toolchain'),
    );
    let toolchainNotice: string | undefined;
    let resolvedToolchain = DEFAULT_LEAN_TOOLCHAIN as string;

    if (toolchainFile) {
      const requested = toolchainFile.content.trim().replace(/^leanprover\/lean4:/, '');
      if (requested && !AVAILABLE_LEAN_TOOLCHAINS.includes(requested as AvailableLeanToolchain)) {
        throw new ToolchainNotInstalledError(requested, AVAILABLE_LEAN_TOOLCHAINS);
      }
      if (requested) {
        resolvedToolchain = requested;
      }
    } else {
      toolchainNotice = `[Diagnostic Notice] No lean-toolchain file detected; defaulting to pre-installed ${DEFAULT_LEAN_TOOLCHAIN}.`;
    }

    let result: LeanBuildResultData;
    const runnerMode = this.config.mode;
    switch (runnerMode) {
      case ENGINE_MODES.REAL:
        result = await this.buildReal(sessionId, files, resolvedToolchain);
        break;
      case ENGINE_MODES.SIMULATOR:
        result = this.buildWithParser(files);
        break;
      case ENGINE_MODES.AUTO:
        result = await this.buildAuto(sessionId, files, resolvedToolchain);
        break;
      default: {
        const exhaustive: never = runnerMode;
        throw new Error(`Unsupported LeanProjectRunner mode: ${String(exhaustive)}`);
      }
    }

    if (toolchainNotice) {
      result = {
        ...result,
        stdout: `${toolchainNotice}\n${result.stdout}`,
      };
    }

    return result;
  }

  async checkReady(): Promise<boolean> {
    if (this.config.mode === ENGINE_MODES.SIMULATOR) return false;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(2000, this.config.timeoutMs));
    try {
      const headers: Record<string, string> = {};
      if (this.config.authToken) {
        headers['Authorization'] = `Bearer ${this.config.authToken}`;
      }
      const res = await fetch(`${this.config.runnerUrl}/readyz`, { headers, signal: controller.signal });
      if (!res.ok) return false;
      const body = (await res.json()) as {
        status?: string;
        smokeBuildPassed?: boolean;
        toolchainsAvailable?: boolean;
      };
      return (
        body.status === 'ready' &&
        body.smokeBuildPassed === true &&
        body.toolchainsAvailable !== false
      );
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  toEngineEvidence(
    req: VerificationRequestV1,
    result: LeanBuildResultData,
  ): Omit<EngineEvidence, 'provenance'> {
    const output = `${result.stdout}\n${result.stderr}`;
    const hasSorry = /uses 'sorry'|sorryAx/i.test(output);
    const explicitAxioms = result.axioms;
    let observedAxioms: string[] = [];
    let extracted = false;
    let envelopeTampered = false;

    if (result.axiomAuditEnvelope !== undefined) {
      if (!verifyAxiomAuditEnvelopeDigest(result.axiomAuditEnvelope)) {
        envelopeTampered = true;
      } else if (result.axiomAuditEnvelope.status === 'reported') {
        observedAxioms = Array.from(
          new Set(result.axiomAuditEnvelope.observedAxioms.map((a) => a.trim()).filter(Boolean)),
        ).sort();
        extracted = true;
      }
    } else if (Array.isArray(explicitAxioms)) {
      observedAxioms = Array.from(
        new Set(explicitAxioms.map((a) => a.trim()).filter(Boolean)),
      ).sort();
      extracted = true;
    } else {
      const parsedEnvelope = buildAxiomAuditEnvelope(output);
      if (parsedEnvelope.status === 'reported') {
        observedAxioms = [...parsedEnvelope.observedAxioms];
        extracted = true;
      }
    }

    const violations = observedAxioms.filter((ax) => !STANDARD_AXIOM_ALLOWLIST.includes(ax));

    const axiomAudit: AxiomAuditReport = result.fallback
      ? { status: 'not_run', observedAxioms: [], allowedAxioms: [...STANDARD_AXIOM_ALLOWLIST] }
      : envelopeTampered
        ? {
            status: 'failed',
            observedAxioms: [],
            allowedAxioms: [...STANDARD_AXIOM_ALLOWLIST],
            violations: ['AXIOM_AUDIT_DIGEST_MISMATCH'],
          }
        : !extracted
          ? {
              status: 'not_run',
              observedAxioms: [],
              allowedAxioms: [...STANDARD_AXIOM_ALLOWLIST],
              violations: ['Axiom audit telemetry not reported by Lake build output.'],
            }
          : violations.length > 0 || hasSorry
            ? {
                status: 'failed',
                observedAxioms,
                allowedAxioms: [...STANDARD_AXIOM_ALLOWLIST],
                violations: [...violations, ...(hasSorry ? ['sorryAx'] : [])],
              }
            : {
                status: 'passed',
                observedAxioms,
                allowedAxioms: [...STANDARD_AXIOM_ALLOWLIST],
              };

    const diagnostics = result.stderr
      ? [{ severity: 'error' as const, message: result.stderr }]
      : [];

    if (result.fallback) {
      return {
        engine: 'simulator',
        contractVersion: CANONICAL_VERIFICATION_PROTOCOL,
        outcome: 'simulated',
        requestId: req.requestId,
        sourceDigest: req.sourceDigest,
        ...(req.contextDigest !== undefined ? { contextDigest: req.contextDigest } : {}),
        ...(req.environment.manifestDigest !== undefined ? { manifestDigest: req.environment.manifestDigest } : {}),
        ...(req.targetIds !== undefined ? { targetIds: req.targetIds } : {}),
        toolchain: result.toolchain ?? req.environment.leanToolchain,
        durationMs: result.durationMs,
        exitCode: result.exitCode,
        diagnostics,
        axiomAudit,
        error: result.fallbackNotice ?? 'Lake runner fell back to parser; real kernel execution unavailable.',
      };
    }

    const passed =
      result.exitCode === 0 &&
      result.verified &&
      !hasSorry &&
      axiomAudit.status === 'passed';

    const outcome = passed
      ? 'accepted'
      : result.exitCode === 0 && !result.verified
        ? 'inconclusive'
        : 'rejected';

    const resolvedImageDigest =
      result.imageDigest?.trim() || req.environment.lakeRunnerImageDigest?.trim() || undefined;

    return {
      engine: 'lake',
      contractVersion: CANONICAL_VERIFICATION_PROTOCOL,
      outcome,
      requestId: req.requestId,
      sourceDigest: req.sourceDigest,
      ...(req.contextDigest !== undefined ? { contextDigest: req.contextDigest } : {}),
      ...(req.environment.manifestDigest !== undefined ? { manifestDigest: req.environment.manifestDigest } : {}),
      ...(resolvedImageDigest !== undefined ? { imageDigest: resolvedImageDigest } : {}),
      ...(req.targetIds !== undefined ? { targetIds: req.targetIds } : {}),
      toolchain: result.toolchain ?? req.environment.leanToolchain,
      durationMs: result.durationMs,
      exitCode: result.exitCode,
      diagnostics,
      axiomAudit,
      error: passed ? null : result.stderr || 'Lake build did not pass formal verification and axiom audit.',
    };
  }

  private async buildAuto(
    sessionId: string,
    files: readonly LeanProjectFile[],
    toolchain: string,
  ): Promise<LeanBuildResultData> {
    try {
      return await this.buildReal(sessionId, files, toolchain);
    } catch (err: unknown) {
      logger.warn('Lake runner unreachable; falling back to syntax validator (forbidden in production)', undefined, {
        runnerUrl: this.config.runnerUrl,
        error: getErrorMessage(err),
      });
      return this.buildWithParser(files);
    }
  }

  private async buildReal(
    sessionId: string,
    files: readonly LeanProjectFile[],
    toolchain: string,
  ): Promise<LeanBuildResultData> {
    const startTime = performance.now();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.config.timeoutMs);

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    if (this.config.authToken) {
      headers['Authorization'] = `Bearer ${this.config.authToken}`;
    }

    try {
      const response = await fetch(`${this.config.runnerUrl}/build`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          sessionId,
          target: 'default',
          toolchain,
        }),
        signal: controller.signal,
      });

      clearTimeout(timeout);

      if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Lake runner HTTP ${response.status}: ${errText}`);
      }

      const json = (await response.json()) as {
        stdout?: string;
        stderr?: string;
        exitCode?: number;
        durationMs?: number;
        memoryBytes?: number;
        toolchain?: string;
        toolchains?: string[];
        axioms?: string[];
        axiomAuditEnvelope?: LeanAxiomAuditEnvelope;
        imageDigest?: string;
      };

      const durationMs = json.durationMs ?? Math.round(performance.now() - startTime);
      const stdout = json.stdout ?? '';
      const stderr = json.stderr ?? '';

      if (typeof json.exitCode !== 'number') {
        throw new LakeProcessExecutionError(
          'Lake runner upstream response did not contain an explicit integer exitCode.',
          1,
          stderr || 'Missing exitCode from Lake runner process.',
        );
      }
      const exitCode = json.exitCode;

      const toolchainFile = files.find(
        (f) => f.path === 'lean-toolchain' || f.path.endsWith('/lean-toolchain'),
      );
      let toolchainMismatch: { required: string; current: string } | undefined;
      if (toolchainFile) {
        const required = toolchainFile.content.trim().replace(/^leanprover\/lean4:/, '');
        const runnerToolchains: string[] = Array.isArray(json.toolchains) ? json.toolchains : [];
        const current =
          (json.toolchain as string) ||
          (runnerToolchains.includes(required) ? required : DEFAULT_LEAN_TOOLCHAIN);
        const isSupported =
          runnerToolchains.length > 0
            ? runnerToolchains.includes(required)
            : (AVAILABLE_LEAN_TOOLCHAINS as readonly string[]).includes(required);
        if (!isSupported) {
          toolchainMismatch = { required, current };
        }
      }

      const evalResult = evaluateFormalVerification({
        codeOrFiles: files,
        stdout,
        stderr,
        exitCode,
        simulated: false,
        ...(toolchainMismatch !== undefined ? { toolchainMismatch } : {}),
      });

      return {
        status: exitCode === 0 ? 'success' : 'error',
        stdout: evalResult.reason ? `${stdout}\n[Formal Verification Notice] ${evalResult.reason}` : stdout,
        stderr,
        exitCode,
        durationMs,
        verified: evalResult.verified,
        fallback: false,
        ...(json.memoryBytes !== undefined ? { memoryBytes: json.memoryBytes } : {}),
        ...(json.toolchain !== undefined ? { toolchain: json.toolchain } : {}),
        ...(json.imageDigest !== undefined ? { imageDigest: json.imageDigest } : {}),
        ...(json.axioms !== undefined ? { axioms: json.axioms } : {}),
        ...(json.axiomAuditEnvelope !== undefined ? { axiomAuditEnvelope: json.axiomAuditEnvelope } : {}),
      };
    } catch (err: unknown) {
      clearTimeout(timeout);
      throw err;
    }
  }

  private buildWithParser(files: readonly LeanProjectFile[]): LeanBuildResultData {
    const startTime = performance.now();
    const parseRes = parseLeanProjectSyntax(files);
    const durationMs = Math.round(performance.now() - startTime);

    return {
      status: parseRes.status === 'success' ? 'fallback' : 'error',
      stdout:
        parseRes.status === 'success'
          ? `${parseRes.notice}\nSyntax parsed across ${files.length} project files. No syntax structural errors found.`
          : '',
      stderr: parseRes.errors.join('\n'),
      exitCode: parseRes.status === 'success' ? 0 : 1,
      durationMs,
      verified: false,
      fallback: true,
      fallbackNotice: parseRes.notice,
    };
  }

  getConfig(): LeanRunnerConfig {
    return this.config;
  }
}
