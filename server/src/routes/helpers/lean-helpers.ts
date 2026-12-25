/**
 * Cohesive request validation, canonicalization, preflight, and execution
 * helpers for `/api/v1/lean` routes.
 */

import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type {
  ConsensusRequest,
  LeanExecuteRequest,
} from '../../../../shared/contracts/api-contracts';
import {
  canonicalizeProjectPayload,
  compareCodeUnits,
} from '../../../../shared/crypto/sha256';
import { getErrorMessage } from '../../../../shared/errors/error-utils';
import { createLogger } from '../../../../shared/logging/logger';
import {
  scanLeanProjectPreflight,
  scanLeanSnippetPreflight,
} from '../../../../shared/verification/lean-lexical-preflight';
import { sendProblemCode } from '../../middleware/error-handler';
import { getValidated } from '../../middleware/validate-request';
import { KiminaTimeoutError, type KiminaClientProxy } from '../../services/kimina-client-proxy';
import type { LeanProjectFile } from '../../services/lean-project-runner';
import type { ConsensusExecutionOrchestrator } from '../../services/verification/consensus-orchestrator';
import {
  CANONICAL_VERIFICATION_PROTOCOL,
  type VerificationRequestV1,
} from '../../services/verification/hybrid-adjudicator';
import {
  isValidSha256Digest,
  normalizeSha256,
  sha256Hex,
} from '../../services/verification/server-provenance';

const logger = createLogger('lean-route');

interface ValidatedConsensusInput {
  readonly rawCode?: string;
  readonly rawFiles?: readonly LeanProjectFile[];
}

function sendConsensusInputError(
  req: Request,
  res: Response,
  type: string,
  title: string,
  detail: string,
): void {
  sendProblemCode(req, res, 'INVALID_JSON_INPUT', { type, title, detail });
}

export function rejectForgedEvidence(req: Request, res: Response, next: NextFunction): void {
  if (
    req.body &&
    typeof req.body === 'object' &&
    ('kiminaEvidence' in req.body || 'lakeEvidence' in req.body)
  ) {
    sendConsensusInputError(
      req,
      res,
      'https://polyglot.dev/errors/forged-evidence-rejected',
      'Caller-Supplied Evidence Prohibited',
      'Epistemic Invariant 2 violation: client callers may not supply engine evidence to mint consensus verification.',
    );
    return;
  }
  next();
}

function validateScopeAndPresence(
  req: Request,
  res: Response,
  body: Record<string, unknown>,
  scope: 'snippet' | 'project',
  hasCode: boolean,
  hasFiles: boolean,
): boolean {
  if (!hasCode && !hasFiles) {
    sendConsensusInputError(
      req,
      res,
      'https://polyglot.dev/errors/invalid-consensus-payload',
      'Missing Consensus Payload',
      'Supply non-empty "code" (snippet mode) or non-empty "files" (project mode). Zero verification engines were invoked.',
    );
    return false;
  }
  if (scope === 'snippet' && !hasCode) {
    sendConsensusInputError(
      req,
      res,
      'https://polyglot.dev/errors/consensus-scope-mismatch',
      'Consensus Scope Mismatch',
      'Scope "snippet" requires "code", not "files". Zero verification engines were invoked.',
    );
    return false;
  }
  if (scope === 'project' && !hasFiles) {
    sendConsensusInputError(
      req,
      res,
      'https://polyglot.dev/errors/consensus-scope-mismatch',
      'Consensus Scope Mismatch',
      'Scope "project" requires "files", not "code". Zero verification engines were invoked.',
    );
    return false;
  }
  const emptySnippet =
    scope === 'snippet' && (typeof body['code'] !== 'string' || body['code'].trim().length === 0);
  const emptyProject =
    scope === 'project' && (!Array.isArray(body['files']) || body['files'].length === 0);
  if (emptySnippet || emptyProject) {
    sendConsensusInputError(
      req,
      res,
      'https://polyglot.dev/errors/invalid-consensus-payload',
      'Empty Consensus Payload',
      'Consensus payload must contain non-empty "code" (snippet mode) or at least one file (project mode). Zero verification engines were invoked.',
    );
    return false;
  }
  return true;
}

export function validateConsensusPayloadContract(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    next();
    return;
  }
  const body = req.body as Record<string, unknown>;
  const hasCode = body['code'] !== undefined;
  const hasFiles = body['files'] !== undefined;
  const scope = body['scope'];

  if (hasCode && hasFiles) {
    sendConsensusInputError(
      req,
      res,
      'https://polyglot.dev/errors/ambiguous-consensus-payload',
      'Ambiguous Consensus Payload',
      'Supply either "code" (snippet mode) or "files" (project mode), never both. Zero verification engines were invoked.',
    );
    return;
  }

  if (scope !== 'snippet' && scope !== 'project') {
    next();
    return;
  }

  if (!validateScopeAndPresence(req, res, body, scope, hasCode, hasFiles)) {
    return;
  }

  next();
}

function handleLeanExecuteError(req: Request, res: Response, err: unknown): void {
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

export async function handleLeanExecuteRequest(
  req: Request,
  res: Response,
  proxy: KiminaClientProxy,
): Promise<void> {
  const { body } = getValidated<Record<string, string>, Record<string, unknown>, LeanExecuteRequest>(res);
  const { code, timeoutMs } = body;

  try {
    const result = await proxy.verify(code, timeoutMs);
    const requestId =
      result.correlationId ??
      (typeof req.headers['x-correlation-id'] === 'string'
        ? req.headers['x-correlation-id']
        : undefined) ??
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
    handleLeanExecuteError(req, res, err);
  }
}

function buildVerificationRequest(requestData: ConsensusRequest): VerificationRequestV1 {
  return {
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
}

function verifyDigestAndPreflight(
  req: Request,
  res: Response,
  requestData: ConsensusRequest,
  input: ValidatedConsensusInput,
): boolean {
  const { rawCode, rawFiles } = input;
  if (!isValidSha256Digest(requestData.sourceDigest)) {
    sendConsensusInputError(
      req,
      res,
      'https://polyglot.dev/errors/invalid-digest',
      'Invalid Source Digest',
      'sourceDigest must be a canonical 64-character SHA-256 hex digest.',
    );
    return false;
  }

  let canonicalPayload: string;
  try {
    canonicalPayload =
      rawCode !== undefined ? rawCode : canonicalizeProjectPayload(rawFiles ?? []);
  } catch (err: unknown) {
    sendConsensusInputError(
      req,
      res,
      'https://polyglot.dev/errors/invalid-project-paths',
      'Canonicalization Validation Failed',
      getErrorMessage(err) || 'Invalid or duplicate project file path.',
    );
    return false;
  }

  const computedSourceDigest = sha256Hex(canonicalPayload);
  if (normalizeSha256(requestData.sourceDigest) !== normalizeSha256(computedSourceDigest)) {
    sendConsensusInputError(
      req,
      res,
      'https://polyglot.dev/errors/digest-mismatch',
      'Source Digest Mismatch',
      `Submitted sourceDigest (${requestData.sourceDigest}) does not match server SHA-256 digest of payload (${computedSourceDigest}).`,
    );
    return false;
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
    return false;
  }

  return true;
}

function buildKiminaSource(input: ValidatedConsensusInput): string {
  if (input.rawCode !== undefined) {
    return input.rawCode;
  }
  return (input.rawFiles ?? [])
    .filter((f) => f.path.endsWith('.lean'))
    .sort((a, b) => compareCodeUnits(a.path, b.path))
    .map((f) => f.content)
    .join('\n\n');
}

function buildLakeFiles(
  requestData: ConsensusRequest,
  input: ValidatedConsensusInput,
): LeanProjectFile[] {
  if (input.rawFiles !== undefined) {
    return [...input.rawFiles];
  }
  return [
    { path: 'lean-toolchain', content: `${requestData.environment.leanToolchain}\n` },
    {
      path: 'lakefile.toml',
      content: 'name = "consensus"\ndefaultTargets = ["Consensus"]\n[[lean_lib]]\nname = "Consensus"\n',
    },
    { path: 'Consensus.lean', content: input.rawCode ?? '' },
  ];
}

export async function handleLeanConsensusRequest(
  req: Request,
  res: Response,
  proxy: KiminaClientProxy,
  orchestrator: ConsensusExecutionOrchestrator,
): Promise<void> {
  const { body: requestData } = getValidated<Record<string, string>, Record<string, unknown>, ConsensusRequest>(res);
  const rawCode =
    typeof requestData.code === 'string' && requestData.code.trim().length > 0
      ? requestData.code
      : undefined;
  const rawFiles =
    Array.isArray(requestData.files) && requestData.files.length > 0
      ? requestData.files
      : undefined;

  if (rawCode === undefined && rawFiles === undefined) {
    sendConsensusInputError(
      req,
      res,
      'https://polyglot.dev/errors/invalid-consensus-payload',
      'Invalid Consensus Payload',
      'Server-side dual-engine execution requires non-empty "code" or project "files". Zero verification engines were invoked.',
    );
    return;
  }

  const input: ValidatedConsensusInput = { rawCode, rawFiles };
  if (!verifyDigestAndPreflight(req, res, requestData, input)) {
    return;
  }

  const adjudication = await orchestrator.executeConsensus({
    verificationReq: buildVerificationRequest(requestData),
    kiminaSource: buildKiminaSource(input),
    lakeFiles: buildLakeFiles(requestData, input),
    sessionId: requestData.sessionId ?? crypto.randomUUID(),
    timeoutMs: requestData.timeoutMs ?? proxy.getConfig().timeoutMs,
  });
  res.status(200).json(adjudication);
}
