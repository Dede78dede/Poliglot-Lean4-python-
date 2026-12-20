import type { ExecutionRequest, ExecutionResult } from '../types/execution';
import { ExecutionError } from '../types/execution';
import type { LeanExecuteResponse } from '../types/contracts';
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
