import type { KiminaConfig } from '../config/kimina-config';
import { KiminaSimulator } from './kimina-simulator';
import type { EngineEvidence, VerificationRequestV1 } from './verification/hybrid-adjudicator';
import { ENGINE_MODES } from '../../../shared/types/verification-ui';
import { createLogger } from '../../../shared/logging/logger';
import { getErrorMessage } from '../../../shared/errors/error-utils';
import {
  KiminaCheckResponseSchema,
  KiminaCorrelationMismatchError,
  buildKiminaEngineEvidence,
  buildKiminaLeanResult,
  extractKiminaResultItem,
  parseObservedAxioms,
  type KiminaDiagnostic,
  type KiminaSorry,
  type LeanServerResult,
} from './kimina-response-parser';

export {
  KiminaCorrelationMismatchError,
  parseObservedAxioms,
  type KiminaDiagnostic,
  type KiminaSorry,
  type LeanServerResult,
};

const logger = createLogger('kimina-client-proxy');

function assertRealModeInProduction(mode: KiminaConfig['mode']): void {
  if (process.env['NODE_ENV'] === 'production' && mode !== ENGINE_MODES.REAL) {
    throw new Error(
      `CRITICAL PRODUCTION GUARD: KiminaClientProxy mode "${mode}" is strictly forbidden in production.`,
    );
  }
}

export class KiminaTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Lean 4 verification exceeded timeout limit of ${timeoutMs}ms.`);
    this.name = 'KiminaTimeoutError';
  }
}

export class KiminaClientProxy {
  private readonly config: KiminaConfig;
  private readonly simulator: KiminaSimulator;

  constructor(config: KiminaConfig) {
    assertRealModeInProduction(config.mode);
    this.config = config;
    this.simulator = new KiminaSimulator();
  }

  async verify(code: string, timeoutMs: number): Promise<LeanServerResult> {
    assertRealModeInProduction(this.config.mode);
    const mode = this.config.mode;
    switch (mode) {
      case ENGINE_MODES.REAL:
        return this.verifyReal(code, timeoutMs);
      case ENGINE_MODES.SIMULATOR:
        logger.warn('Executing in SIMULATOR mode — not real verification');
        return this.simulator.verify(code);
      case ENGINE_MODES.AUTO:
        return this.verifyAuto(code, timeoutMs);
      default: {
        const exhaustive: never = mode;
        throw new Error(`Unsupported Kimina mode: ${String(exhaustive)}`);
      }
    }
  }

  async checkReady(): Promise<boolean> {
    if (this.config.mode === ENGINE_MODES.SIMULATOR) return false;
    const baseUrl = 'baseUrl' in this.config ? this.config.baseUrl : 'http://localhost:8000';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(2000, this.config.timeoutMs));
    try {
      const headers: Record<string, string> = {};
      if (this.config.authToken) {
        headers['Authorization'] = `Bearer ${this.config.authToken}`;
      }
      const res = await fetch(`${baseUrl}/health`, { headers, signal: controller.signal });
      return res.ok;
    } catch {
      // Unreachable upstream health endpoint reports not-ready
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  toEngineEvidence(
    req: VerificationRequestV1,
    result: LeanServerResult,
  ): Omit<EngineEvidence, 'provenance'> {
    return buildKiminaEngineEvidence(req, result);
  }

  private async verifyAuto(code: string, timeoutMs: number): Promise<LeanServerResult> {
    const baseUrl = 'baseUrl' in this.config ? this.config.baseUrl : 'http://localhost:8000';
    try {
      return await this.verifyReal(code, timeoutMs);
    } catch (error: unknown) {
      logger.warn('Kimina Server unreachable; falling back to local simulator', undefined, {
        baseUrl,
        error: getErrorMessage(error),
      });
      return this.simulator.verify(code);
    }
  }

  private async postVerifyRequest(
    baseUrl: string,
    correlationId: string,
    code: string,
    timeoutMs: number,
    signal: AbortSignal,
  ): Promise<Response> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    if (this.config.authToken) {
      headers['Authorization'] = `Bearer ${this.config.authToken}`;
    }

    const response = await fetch(`${baseUrl}/api/check`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        id: correlationId,
        code,
        timeout: Math.ceil(timeoutMs / 1000),
      }),
      signal,
    });

    if (response.status !== 404) {
      return response;
    }

    return fetch(`${baseUrl}/verify`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        codes: [{ custom_id: correlationId, proof: code }],
        infotree_type: 'original',
        timeout: Math.ceil(timeoutMs / 1000),
      }),
      signal,
    });
  }

  private async verifyReal(code: string, timeoutMs: number): Promise<LeanServerResult> {
    const baseUrl = 'baseUrl' in this.config ? this.config.baseUrl : 'http://localhost:8000';
    const correlationId = crypto.randomUUID();
    const startTime = performance.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await this.postVerifyRequest(
        baseUrl,
        correlationId,
        code,
        timeoutMs,
        controller.signal,
      );
      clearTimeout(timer);

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Kimina upstream error HTTP ${response.status}: ${errorText}`);
      }

      const json = await response.json();
      const parsed = KiminaCheckResponseSchema.safeParse(json);
      if (!parsed.success) {
        throw new Error(`Invalid response format received from Kimina server: ${parsed.error.message}`);
      }

      const durationMs = Math.round(performance.now() - startTime);
      const itemResult = extractKiminaResultItem(parsed.data, correlationId);
      if (!itemResult) {
        return {
          stdout: '',
          stderr: 'No verification result returned from Kimina.',
          exitCode: 1,
          durationMs,
          verified: false,
          simulated: false,
          correlationId,
        };
      }

      return buildKiminaLeanResult(itemResult, code, durationMs, correlationId);
    } catch (err: unknown) {
      clearTimeout(timer);
      if (err instanceof Error && err.name === 'AbortError') {
        throw new KiminaTimeoutError(timeoutMs);
      }
      throw err;
    }
  }

  getConfig(): KiminaConfig {
    return this.config;
  }
}
