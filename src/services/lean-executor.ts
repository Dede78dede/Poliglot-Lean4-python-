import type { ExecutionRequest, ExecutionResult } from '../types/execution';
import { ExecutionError } from '../types/execution';
import type { LeanExecuteResponse } from '../types/contracts';
import { ConsensusAdjudicationResultSchema } from '../../shared/contracts/api-contracts';
import { DEFAULT_LEAN_TOOLCHAIN } from '../../shared/config/toolchain-policy';
import { sha256HexSync } from '../../shared/crypto/sha256';
import { safeParseJson } from '../../shared/utils/json';
import { browserOtelTracer } from './telemetry/otel-browser';
import { authorizedFetch } from './auth/api-client';
import { API_ENDPOINTS } from '../../shared/config/api-endpoints';

interface HttpErrorLabels {
  readonly timeoutSubject: string;
  readonly backendLabel: string;
  readonly abortSubject: string;
  readonly unreachableLabel: string;
  readonly endpoint: string;
}

const EXECUTE_LABELS: HttpErrorLabels = {
  timeoutSubject: 'Lean 4 verification',
  backendLabel: 'Lean backend',
  abortSubject: 'Lean execution',
  unreachableLabel: 'Lean execution backend',
  endpoint: API_ENDPOINTS.lean.execute,
};

const CONSENSUS_LABELS: HttpErrorLabels = {
  timeoutSubject: 'Lean 4 consensus verification',
  backendLabel: 'Lean consensus backend',
  abortSubject: 'Lean consensus verification',
  unreachableLabel: 'Lean consensus backend',
  endpoint: API_ENDPOINTS.lean.consensus,
};

function createJsonHeaders(): Record<string, string> {
  return browserOtelTracer.injectTraceHeaders({
    'Content-Type': 'application/json',
    Accept: 'application/json',
  });
}

async function readErrorDetail(response: Response): Promise<string> {
  const rawBody = await response.text();
  const parsed = safeParseJson(rawBody);
  if (!parsed.ok || typeof parsed.value !== 'object' || parsed.value === null) {
    return rawBody;
  }
  const errObj = parsed.value as { detail?: unknown; title?: unknown };
  if (typeof errObj.detail === 'string' && errObj.detail.length > 0) {
    return errObj.detail;
  }
  if (typeof errObj.title === 'string' && errObj.title.length > 0) {
    return errObj.title;
  }
  return rawBody;
}

async function throwForNonOkResponse(
  response: Response,
  labels: HttpErrorLabels,
  timeoutMs: number,
): Promise<never> {
  if (response.status === 408) {
    throw new ExecutionError(
      'LEAN_TIMEOUT',
      `${labels.timeoutSubject} exceeded timeout limit of ${timeoutMs}ms.`,
    );
  }
  const detailMessage = await readErrorDetail(response);
  throw new ExecutionError(
    'LEAN_EXECUTION_FAILED',
    `${labels.backendLabel} returned error (HTTP ${response.status}): ${detailMessage}`,
  );
}

function normalizeLeanTransportError(
  err: unknown,
  labels: HttpErrorLabels,
  timeoutMs: number,
): ExecutionError {
  if (err instanceof ExecutionError) {
    return err;
  }
  if (err instanceof Error && err.name === 'AbortError') {
    return new ExecutionError(
      'LEAN_TIMEOUT',
      `${labels.abortSubject} timed out after ${timeoutMs}ms (network abort).`,
    );
  }
  const message = err instanceof Error ? err.message : String(err);
  return new ExecutionError(
    'LEAN_BACKEND_UNREACHABLE',
    `Cannot connect to ${labels.unreachableLabel} at ${labels.endpoint}: ${message}`,
  );
}

function parseLeanExecuteResponse(json: unknown): LeanExecuteResponse {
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

  return {
    stdout: rec.stdout,
    stderr: rec.stderr,
    exitCode: rec.exitCode,
    durationMs: rec.durationMs,
    simulated: typeof rec.simulated === 'boolean' ? rec.simulated : false,
    verified: false,
    executionLevel: 'single_engine_non_certifying',
    certification: null,
  };
}

function buildConsensusRequestPayload(request: ExecutionRequest): string {
  const requestId =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `consensus-${Date.now()}`;
  const sourceDigest = sha256HexSync(request.code);
  const leanToolchain = request.toolchain?.trim() || DEFAULT_LEAN_TOOLCHAIN;

  return JSON.stringify({
    protocolVersion: 'polyglot.verification.v1',
    requestId,
    scope: 'snippet',
    sourceDigest,
    code: request.code,
    timeoutMs: request.timeoutMs,
    environment: {
      leanToolchain,
    },
    axiomPolicyId: 'polyglot.axioms.standard.v1',
    requireConsensus: true,
  });
}

function buildPreflightBlockedResult(detailMessage: string, durationMs: number): ExecutionResult {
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

function extractDiagnosticMessages(diagnostics: readonly unknown[]): string[] {
  const messages: string[] = [];
  for (const item of diagnostics) {
    if (typeof item === 'string' && item.length > 0) {
      messages.push(item);
    } else if (
      typeof item === 'object' &&
      item !== null &&
      'message' in item &&
      typeof (item as { message: unknown }).message === 'string'
    ) {
      const msg = (item as { message: string }).message;
      if (msg.length > 0) messages.push(msg);
    }
  }
  return messages;
}

function mapConsensusPayloadToResult(json: unknown, durationMs: number): ExecutionResult {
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

  const diagnosticMessages = extractDiagnosticMessages(data.diagnostics);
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
    stderr: serverCertified ? '' : [...summaryLines, ...diagnosticMessages].join('\n'),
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
}

export async function executeLean(request: ExecutionRequest): Promise<ExecutionResult> {
  const timeoutMs = request.timeoutMs;
  const controller = new AbortController();
  const timeoutTimer = setTimeout(() => controller.abort(), timeoutMs + 3_000);

  try {
    const response = await authorizedFetch(API_ENDPOINTS.lean.execute, {
      method: 'POST',
      headers: createJsonHeaders(),
      body: JSON.stringify({ code: request.code, timeoutMs }),
      signal: controller.signal,
    });
    clearTimeout(timeoutTimer);

    if (!response.ok) {
      await throwForNonOkResponse(response, EXECUTE_LABELS, timeoutMs);
    }

    const isSimulatedHeader = response.headers.get('X-Kimina-Simulated') === 'true';
    const data = parseLeanExecuteResponse(await response.json());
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
    throw normalizeLeanTransportError(err, EXECUTE_LABELS, timeoutMs);
  }
}

export async function executeLeanConsensus(request: ExecutionRequest): Promise<ExecutionResult> {
  const timeoutMs = request.timeoutMs;
  const startedAt = performance.now();
  const controller = new AbortController();
  const timeoutTimer = setTimeout(() => controller.abort(), timeoutMs + 5_000);

  try {
    const response = await authorizedFetch(API_ENDPOINTS.lean.consensus, {
      method: 'POST',
      headers: createJsonHeaders(),
      body: buildConsensusRequestPayload(request),
      signal: controller.signal,
    });
    clearTimeout(timeoutTimer);
    const durationMs = Math.max(0, Math.round(performance.now() - startedAt));

    if (response.status === 422) {
      return buildPreflightBlockedResult(await readErrorDetail(response), durationMs);
    }
    if (!response.ok) {
      await throwForNonOkResponse(response, CONSENSUS_LABELS, timeoutMs);
    }

    return mapConsensusPayloadToResult(await response.json(), durationMs);
  } catch (err: unknown) {
    clearTimeout(timeoutTimer);
    throw normalizeLeanTransportError(err, CONSENSUS_LABELS, timeoutMs);
  }
}
