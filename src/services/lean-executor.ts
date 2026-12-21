import type { ExecutionRequest, ExecutionResult } from '../types/execution';
import { ExecutionError } from '../types/execution';
import type { LeanExecuteResponse } from '../types/contracts';
import { ConsensusAdjudicationResultSchema } from '../../shared/contracts/api-contracts';
import { DEFAULT_LEAN_TOOLCHAIN } from '../../shared/config/toolchain-policy';
import { sha256HexSync } from '../../shared/crypto/sha256';
import { browserOtelTracer } from './telemetry/otel-browser';
import { authorizedFetch } from './auth/api-client';
import { API_ENDPOINTS } from '../../shared/config/api-endpoints';

export async function executeLean(request: ExecutionRequest): Promise<ExecutionResult> {
  const timeoutMs = request.timeoutMs;
  const controller = new AbortController();
  const timeoutTimer = setTimeout(() => controller.abort(), timeoutMs + 3_000);

  const headers = browserOtelTracer.injectTraceHeaders({
    'Content-Type': 'application/json',
    Accept: 'application/json',
  });

  try {
    const response = await authorizedFetch(API_ENDPOINTS.lean.execute, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        code: request.code,
        timeoutMs,
      }),
      signal: controller.signal,
    });

    clearTimeout(timeoutTimer);

    const isSimulatedHeader = response.headers.get('X-Kimina-Simulated') === 'true';

    if (!response.ok) {
      if (response.status === 408) {
        throw new ExecutionError(
          'LEAN_TIMEOUT',
          `Lean 4 verification exceeded timeout limit of ${timeoutMs}ms.`,
        );
      }

      const errorBody = await response.text();
      let detailMessage = errorBody;
      try {
        const errorJson = JSON.parse(errorBody);
        detailMessage = errorJson.detail || errorJson.title || errorBody;
      } catch {
        // Fallback to raw response text when error body is malformed or non-JSON
      }

      throw new ExecutionError(
        'LEAN_EXECUTION_FAILED',
        `Lean backend returned error (HTTP ${response.status}): ${detailMessage}`,
      );
    }

    const json: unknown = await response.json();
    const rec = typeof json === 'object' && json !== null ? (json as Record<string, unknown>) : null;
    if (
      !rec ||
      typeof rec.stdout !== 'string' ||
      typeof rec.stderr !== 'string' ||
      typeof rec.exitCode !== 'number' ||
      !Number.isInteger(rec.exitCode) ||
      typeof rec.durationMs !== 'number' ||
      rec.durationMs < 0
    ) {
      throw new ExecutionError(
        'LEAN_EXECUTION_FAILED',
        'Backend response failed schema contract validation: invalid LeanExecuteResponse payload',
      );
    }

    const data: LeanExecuteResponse = {
      stdout: rec.stdout,
      stderr: rec.stderr,
      exitCode: rec.exitCode,
      durationMs: rec.durationMs,
      simulated: typeof rec.simulated === 'boolean' ? rec.simulated : false,
      verified: false,
      executionLevel: 'single_engine_non_certifying',
      certification: null,
    };
    const isSimulated = Boolean(data.simulated || isSimulatedHeader);

    return {
      status: data.exitCode === 0 ? 'success' : 'error',
      stdout: data.stdout,
      stderr: data.stderr,
      exitCode: data.exitCode,
      durationMs: data.durationMs,
      simulated: isSimulated,
      verified: false,
      executionLevel: 'single_engine_non_certifying',
      certification: null,
      success: data.exitCode === 0 && !isSimulated,
    };
  } catch (err: unknown) {
    clearTimeout(timeoutTimer);

    if (err instanceof ExecutionError) {
      throw err;
    }

    if (err instanceof Error && err.name === 'AbortError') {
      throw new ExecutionError(
        'LEAN_TIMEOUT',
        `Lean execution timed out after ${timeoutMs}ms (network abort).`,
      );
    }

    throw new ExecutionError(
      'LEAN_BACKEND_UNREACHABLE',
      `Cannot connect to Lean execution backend at ${API_ENDPOINTS.lean.execute}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

export async function executeLeanConsensus(request: ExecutionRequest): Promise<ExecutionResult> {
  const timeoutMs = request.timeoutMs;
  const startedAt = performance.now();
  const controller = new AbortController();
  const timeoutTimer = setTimeout(() => controller.abort(), timeoutMs + 5_000);

  const headers = browserOtelTracer.injectTraceHeaders({
    'Content-Type': 'application/json',
    Accept: 'application/json',
  });

  const requestId =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `consensus-${Date.now()}`;
  const sourceDigest = sha256HexSync(request.code);
  const leanToolchain = request.toolchain?.trim() || DEFAULT_LEAN_TOOLCHAIN;

  try {
    const response = await authorizedFetch(API_ENDPOINTS.lean.consensus, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        protocolVersion: 'polyglot.verification.v1',
        requestId,
        scope: 'snippet',
        sourceDigest,
        code: request.code,
        timeoutMs,
        environment: {
          leanToolchain,
        },
        axiomPolicyId: 'polyglot.axioms.standard.v1',
        requireConsensus: true,
      }),
      signal: controller.signal,
    });

    clearTimeout(timeoutTimer);
    const durationMs = Math.max(0, Math.round(performance.now() - startedAt));

    if (response.status === 422) {
      const raw = await response.text();
      let detailMessage = raw;
      try {
        const parsedErr = JSON.parse(raw) as { detail?: string; title?: string };
        detailMessage = parsedErr.detail || parsedErr.title || raw;
      } catch {
        // Fallback to raw response text when non-JSON
      }
      return {
        status: 'error',
        stdout: '',
        stderr: detailMessage,
        exitCode: 1,
        durationMs,
        simulated: false,
        verified: false,
        executionLevel: 'preflight_blocked',
        certification: null,
        verdict: 'confirmed_invalid',
        enginesConsulted: [],
        consensusAchieved: false,
        axiomPolicyCompliance: false,
        reason: detailMessage,
        success: false,
      };
    }

    if (!response.ok) {
      if (response.status === 408) {
        throw new ExecutionError(
          'LEAN_TIMEOUT',
          `Lean 4 consensus verification exceeded timeout limit of ${timeoutMs}ms.`,
        );
      }
      const errorBody = await response.text();
      let detailMessage = errorBody;
      try {
        const errorJson = JSON.parse(errorBody) as { detail?: string; title?: string };
        detailMessage = errorJson.detail || errorJson.title || errorBody;
      } catch {
        // Fallback to raw response text when error body is malformed or non-JSON
      }
      throw new ExecutionError(
        'LEAN_EXECUTION_FAILED',
        `Lean consensus backend returned error (HTTP ${response.status}): ${detailMessage}`,
      );
    }

    const json: unknown = await response.json();
    const parsed = ConsensusAdjudicationResultSchema.safeParse(json);
    if (!parsed.success) {
      throw new ExecutionError(
        'LEAN_EXECUTION_FAILED',
        'Backend response failed schema contract validation: invalid ConsensusAdjudicationResult payload',
      );
    }

    const data = parsed.data;
    // Sole authority invariant: trust server seal only when every adjudication field agrees.
    const serverCertified =
      data.verdict === 'confirmed_valid' &&
      data.verified === true &&
      data.consensusAchieved === true &&
      data.axiomPolicyCompliance === true &&
      data.seal === 'SEAL_KERNEL_VERIFIED_TIER5';

    const executionLevel = serverCertified
      ? 'consensus_certified'
      : data.verdict === 'confirmed_invalid'
        ? 'consensus_rejected'
        : 'consensus_unconfirmed';

    const diagnosticMessages = data.diagnostics
      .map((d) => {
        if (typeof d === 'string') return d;
        if (typeof d === 'object' && d !== null && 'message' in d && typeof (d as { message: unknown }).message === 'string') {
          return (d as { message: string }).message;
        }
        return '';
      })
      .filter(Boolean);

    const summaryLines = [
      `Verdict: ${data.verdict}`,
      `Engines consulted: ${data.enginesConsulted.length > 0 ? data.enginesConsulted.join(', ') : 'none'}`,
      `Consensus achieved: ${String(data.consensusAchieved)}`,
      `Axiom policy compliance: ${String(data.axiomPolicyCompliance)}`,
      `Reason: ${data.reason}`,
    ];

    return {
      status: serverCertified ? 'success' : 'error',
      stdout: serverCertified ? summaryLines.join('\n') : '',
      stderr: serverCertified
        ? ''
        : [...summaryLines, ...diagnosticMessages].join('\n'),
      exitCode: data.verdict === 'confirmed_invalid' ? 1 : 0,
      durationMs,
      simulated: false,
      verified: serverCertified,
      executionLevel,
      certification: serverCertified ? data.seal : null,
      verdict: data.verdict,
      enginesConsulted: data.enginesConsulted,
      consensusAchieved: data.consensusAchieved,
      axiomPolicyCompliance: data.axiomPolicyCompliance,
      reason: data.reason,
      success: serverCertified,
    };
  } catch (err: unknown) {
    clearTimeout(timeoutTimer);

    if (err instanceof ExecutionError) {
      throw err;
    }

    if (err instanceof Error && err.name === 'AbortError') {
      throw new ExecutionError(
        'LEAN_TIMEOUT',
        `Lean consensus verification timed out after ${timeoutMs}ms (network abort).`,
      );
    }

    throw new ExecutionError(
      'LEAN_BACKEND_UNREACHABLE',
      `Cannot connect to Lean consensus backend at ${API_ENDPOINTS.lean.consensus}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}
