/**
 * Lean 4 Execution & Consensus Verification Routes (`/api/v1/lean`)
 *
 * Validates snippet execution and hybrid consensus requests via Zod schemas,
 * strictly enforcing:
 * - Single-engine `/execute` NEVER marks outputs as kernel-certified or mints certificates.
 * - `/consensus` performs canonicalization v2 validation, digest verification,
 *   forged-evidence rejection, and deterministic lexical preflight BEFORE calling engines.
 */

import { Router, type NextFunction, type Request, type Response } from 'express';
import crypto from 'node:crypto';
import {
  ConsensusRequestSchema,
  LeanExecuteRequestSchema,
  type ConsensusRequest,
  type LeanExecuteRequest,
} from '../../../shared/contracts/api-contracts';
import { KiminaClientProxy, KiminaTimeoutError } from '../services/kimina-client-proxy';
import { type LeanProjectFile, type LeanProjectRunner } from '../services/lean-project-runner';
import {
  CANONICAL_VERIFICATION_PROTOCOL,
  type AdjudicationResultV1,
  type VerificationRequestV1,
} from '../services/verification/hybrid-adjudicator';
import { ConsensusExecutionOrchestrator } from '../services/verification/consensus-orchestrator';
import { isValidSha256Digest, normalizeSha256, sha256Hex } from '../services/verification/server-provenance';
import {
  canonicalizeProjectPayload,
  compareCodeUnits,
} from '../../../shared/crypto/sha256';
import {
  scanLeanProjectPreflight,
  scanLeanSnippetPreflight,
} from '../../../shared/verification/lean-lexical-preflight';
import { createLogger } from '../../../shared/logging/logger';
import { getErrorMessage } from '../../../shared/errors/error-utils';
import { validateRequest, getValidated } from '../middleware/validate-request';
import { sendProblemCode } from '../middleware/error-handler';

const logger = createLogger('lean-route');

function rejectForgedEvidence(req: Request, res: Response, next: NextFunction): void {
  if (req.body && typeof req.body === 'object' && ('kiminaEvidence' in req.body || 'lakeEvidence' in req.body)) {
    sendProblemCode(req, res, 'INVALID_JSON_INPUT', {
      type: 'https://polyglot.dev/errors/forged-evidence-rejected',
      title: 'Caller-Supplied Evidence Prohibited',
      detail: 'Epistemic Invariant 2 violation: client callers may not supply engine evidence to mint consensus verification.',
    });
    return;
  }
  next();
}

function rejectAmbiguousConsensusPayload(req: Request, res: Response, next: NextFunction): void {
  if (
    req.body &&
    typeof req.body === 'object' &&
    !Array.isArray(req.body) &&
    (req.body as Record<string, unknown>)['code'] !== undefined &&
    (req.body as Record<string, unknown>)['files'] !== undefined
  ) {
    sendProblemCode(req, res, 'INVALID_JSON_INPUT', {
      type: 'https://polyglot.dev/errors/ambiguous-consensus-payload',
      title: 'Ambiguous Consensus Payload',
      detail: 'Supply either "code" (snippet mode) or "files" (project mode), never both. Zero verification engines were invoked.',
    });
    return;
  }
  next();
}

export function createLeanRouter(proxy: KiminaClientProxy, runner?: LeanProjectRunner): Router {
  const router = Router();
  const orchestrator = new ConsensusExecutionOrchestrator(proxy, runner);

  // POST /api/v1/lean/execute — strictly non-certifying single-engine check
  router.post(
    '/execute',
    validateRequest({ body: LeanExecuteRequestSchema }),
    async (req: Request, res: Response): Promise<void> => {
      const { body } = getValidated<Record<string, string>, Record<string, unknown>, LeanExecuteRequest>(res);
      const { code, timeoutMs } = body;

      try {
        const result = await proxy.verify(code, timeoutMs);
        const requestId =
          result.correlationId ??
          (typeof req.headers['x-correlation-id'] === 'string' ? req.headers['x-correlation-id'] : undefined) ??
          crypto.randomUUID();
        const success =
          result.exitCode === 0 &&
          !result.simulated &&
          (result.sorries?.length ?? 0) === 0;

        res.setHeader('X-Kimina-Simulated', String(result.simulated));
        res.status(200).json({
          stdout: result.stdout,
          stderr: result.stderr,
          exitCode: result.exitCode,
          durationMs: result.durationMs,
          verified: false,
          simulated: result.simulated,
          executionLevel: 'single_engine_non_certifying',
          certification: null,
          success,
          engine: result.simulated ? 'simulator' : 'kimina',
          requestId,
          correlationId: result.correlationId,
          sorries: result.sorries,
          diagnostics: result.diagnostics,
        });
      } catch (err: unknown) {
        if (err instanceof KiminaTimeoutError) {
          sendProblemCode(req, res, 'REQUEST_TIMEOUT', {
            type: 'https://polyglot.dev/errors/lean-timeout',
            title: 'Lean 4 Execution Timeout',
            detail: err.message,
          });
          return;
        }

        const msg = getErrorMessage(err);
        logger.error('Kimina upstream error', (req.headers['x-correlation-id'] as string) || undefined, {
          error: msg,
        });
        sendProblemCode(req, res, 'BAD_GATEWAY', {
          type: 'https://polyglot.dev/errors/upstream-error',
          title: 'Kimina Lean Server Unavailable',
          detail: msg || 'Unknown upstream error',
        });
      }
    }
  );

  // POST /api/v1/lean/consensus — dual-engine adjudication authority
  router.post(
    '/consensus',
    rejectForgedEvidence,
    rejectAmbiguousConsensusPayload,
    validateRequest({ body: ConsensusRequestSchema }),
    async (req: Request, res: Response): Promise<void> => {
      const { body: requestData } = getValidated<Record<string, string>, Record<string, unknown>, ConsensusRequest>(res);
      const verificationReq: VerificationRequestV1 = {
        protocolVersion: CANONICAL_VERIFICATION_PROTOCOL,
        requestId: requestData.requestId,
        scope: requestData.scope,
        sourceDigest: requestData.sourceDigest,
        contextDigest: requestData.contextDigest,
        targetIds: requestData.targetIds,
        environment: requestData.environment,
        axiomPolicyId: requestData.axiomPolicyId,
        requireConsensus: requestData.requireConsensus,
      };

      const rawCode =
        typeof requestData.code === 'string' && requestData.code.trim().length > 0
          ? requestData.code
          : undefined;
      const rawFiles =
        Array.isArray(requestData.files) && requestData.files.length > 0
          ? requestData.files
          : undefined;

      if (rawCode === undefined && rawFiles === undefined) {
        const adjudication: AdjudicationResultV1 = {
          protocolVersion: CANONICAL_VERIFICATION_PROTOCOL,
          requestId: verificationReq.requestId,
          verdict: 'unconfirmed',
          verified: false,
          seal: null,
          axiomPolicyCompliance: false,
          enginesConsulted: ['kimina', 'lake'],
          consensusAchieved: false,
          reason: 'Server-side dual-engine execution required. Supply canonical code or project files.',
          diagnostics: [],
        };
        res.status(200).json(adjudication);
        return;
      }

      if (!isValidSha256Digest(requestData.sourceDigest)) {
        sendProblemCode(req, res, 'INVALID_JSON_INPUT', {
          type: 'https://polyglot.dev/errors/invalid-digest',
          title: 'Invalid Source Digest',
          detail: 'sourceDigest must be a canonical 64-character SHA-256 hex digest.',
        });
        return;
      }

      let canonicalPayload: string;
      try {
        canonicalPayload =
          rawCode !== undefined
            ? rawCode
            : canonicalizeProjectPayload(rawFiles ?? []);
      } catch (err: unknown) {
        sendProblemCode(req, res, 'INVALID_JSON_INPUT', {
          type: 'https://polyglot.dev/errors/invalid-project-paths',
          title: 'Canonicalization Validation Failed',
          detail: getErrorMessage(err) || 'Invalid or duplicate project file path.',
        });
        return;
      }

      const computedSourceDigest = sha256Hex(canonicalPayload);
      if (normalizeSha256(requestData.sourceDigest) !== normalizeSha256(computedSourceDigest)) {
        sendProblemCode(req, res, 'INVALID_JSON_INPUT', {
          type: 'https://polyglot.dev/errors/digest-mismatch',
          title: 'Source Digest Mismatch',
          detail: `Submitted sourceDigest (${requestData.sourceDigest}) does not match server SHA-256 digest of payload (${computedSourceDigest}).`,
        });
        return;
      }

      // Deterministic Lean lexical preflight BEFORE dispatching to Kimina or Lake
      const preflight =
        rawCode !== undefined
          ? scanLeanSnippetPreflight(rawCode, 'Consensus.lean')
          : scanLeanProjectPreflight(rawFiles ?? []);

      if (!preflight.ok) {
        const firstIssue = preflight.issues[0];
        sendProblemCode(req, res, 'UNPROCESSABLE_ENTITY', {
          type: 'https://polyglot.dev/errors/unproven-sorry-rejected',
          title: 'Unproven Proof Obligation Rejected (Preflight)',
          status: 422,
          detail: firstIssue
            ? `Preflight rejected Lean submission containing "${firstIssue.token}" at ${firstIssue.path}:${firstIssue.line}:${firstIssue.column}. Zero verification engines were invoked.`
            : 'Preflight rejected Lean submission. Zero verification engines were invoked.',
          issues: preflight.issues,
        });
        return;
      }

      const kiminaSource =
        rawCode !== undefined
          ? rawCode
          : (rawFiles ?? [])
              .filter((f) => f.path.endsWith('.lean'))
              .sort((a, b) => compareCodeUnits(a.path, b.path))
              .map((f) => f.content)
              .join('\n\n');

      const effectiveSessionId = requestData.sessionId ?? crypto.randomUUID();
      const timeoutMs = requestData.timeoutMs ?? proxy.getConfig().timeoutMs;

      const lakeFiles: LeanProjectFile[] =
        rawFiles !== undefined
          ? [...rawFiles]
          : [
              { path: 'lean-toolchain', content: `${requestData.environment.leanToolchain}\n` },
              {
                path: 'lakefile.toml',
                content: 'name = "consensus"\ndefaultTargets = ["Consensus"]\n[[lean_lib]]\nname = "Consensus"\n',
              },
              { path: 'Consensus.lean', content: rawCode ?? '' },
            ];

      const adjudication = await orchestrator.executeConsensus({
        verificationReq,
        kiminaSource,
        lakeFiles,
        sessionId: effectiveSessionId,
        timeoutMs,
      });
      res.status(200).json(adjudication);
    }
  );

  return router;
}
