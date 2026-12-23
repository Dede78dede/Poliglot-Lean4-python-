import { z } from 'zod';
import { evaluateFormalVerification } from './verification-formula';
import {
  CANONICAL_VERIFICATION_PROTOCOL,
  STANDARD_AXIOM_ALLOWLIST,
  type AxiomAuditReport,
  type EngineEvidence,
  type VerificationRequestV1,
} from './verification/hybrid-adjudicator';

export interface KiminaSorry {
  readonly line?: number;
  readonly column?: number;
  readonly goal?: string;
  readonly proof?: string;
}

export interface KiminaDiagnostic {
  readonly severity: 'error' | 'warning' | 'info';
  readonly message: string;
  readonly line?: number;
  readonly column?: number;
}

export interface LeanServerResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
  readonly durationMs: number;
  readonly verified: boolean;
  readonly simulated: boolean;
  readonly correlationId?: string;
  readonly diagnostics?: readonly KiminaDiagnostic[];
  readonly sorries?: readonly KiminaSorry[];
  readonly axioms?: readonly string[];
  readonly imageDigest?: string;
}

export class KiminaCorrelationMismatchError extends Error {
  constructor(expectedId: string, receivedId: string) {
    super(`Kimina correlation mismatch: expected request ID "${expectedId}", received "${receivedId}".`);
    this.name = 'KiminaCorrelationMismatchError';
  }
}

const MessageItemSchema = z.object({
  severity: z.string(),
  data: z.string().optional(),
  message: z.string().optional(),
  line: z.number().optional(),
  column: z.number().optional(),
});

const SorryItemSchema = z.object({
  line: z.number().optional(),
  column: z.number().optional(),
  goal: z.string().optional(),
  proof: z.string().optional(),
});

const KiminaCheckItemSchema = z.object({
  id: z.string().optional(),
  custom_id: z.string().optional(),
  error: z.string().nullable().optional(),
  exitCode: z.number().int().optional(),
  axioms: z.array(z.string()).optional(),
  imageDigest: z.string().optional(),
  messages: z.array(MessageItemSchema).optional(),
  sorries: z.array(SorryItemSchema).optional(),
});

// Upstream batch or single responses (batch must precede all-optional single schema)
export const KiminaCheckResponseSchema = z.union([
  z.object({
    results: z.array(
      z.object({
        custom_id: z.string().optional(),
        id: z.string().optional(),
        error: z.string().nullable().optional(),
        axioms: z.array(z.string()).optional(),
        imageDigest: z.string().optional(),
        response: z
          .object({
            axioms: z.array(z.string()).optional(),
            messages: z.array(MessageItemSchema).optional(),
            sorries: z.array(SorryItemSchema).optional(),
          })
          .optional(),
      }),
    ),
  }),
  KiminaCheckItemSchema,
]);

export type ParsedKiminaResponse = z.infer<typeof KiminaCheckResponseSchema>;

type NormalizedMessage = { severity: string; data?: string; message?: string; line?: number; column?: number };
type NormalizedSorry = { line?: number; column?: number; goal?: string; proof?: string };

export interface NormalizedKiminaItem {
  readonly id?: string;
  readonly custom_id?: string;
  readonly error?: string | null;
  readonly exitCode?: number;
  readonly axioms?: string[];
  readonly imageDigest?: string;
  readonly messages?: NormalizedMessage[];
  readonly sorries?: NormalizedSorry[];
}

function normalizeMessages(
  msgs: ReadonlyArray<{ severity: string; data?: string | undefined; message?: string | undefined; line?: number | undefined; column?: number | undefined }> | undefined,
): NormalizedMessage[] | undefined {
  return msgs?.map((m) => ({
    severity: m.severity,
    ...(m.data !== undefined ? { data: m.data } : {}),
    ...(m.message !== undefined ? { message: m.message } : {}),
    ...(m.line !== undefined ? { line: m.line } : {}),
    ...(m.column !== undefined ? { column: m.column } : {}),
  }));
}

function normalizeSorries(
  sorries: ReadonlyArray<{ line?: number | undefined; column?: number | undefined; goal?: string | undefined; proof?: string | undefined }> | undefined,
): NormalizedSorry[] | undefined {
  return sorries?.map((s) => ({
    ...(s.line !== undefined ? { line: s.line } : {}),
    ...(s.column !== undefined ? { column: s.column } : {}),
    ...(s.goal !== undefined ? { goal: s.goal } : {}),
    ...(s.proof !== undefined ? { proof: s.proof } : {}),
  }));
}

export function parseObservedAxioms(
  explicitAxioms: readonly string[] | undefined,
  messages: readonly KiminaDiagnostic[],
): { observed: string[]; extracted: boolean } {
  if (Array.isArray(explicitAxioms)) {
    return {
      observed: explicitAxioms.map((a) => a.trim()).filter(Boolean),
      extracted: true,
    };
  }

  for (const diag of messages) {
    const match = diag.message.match(/depends on axioms:\s*\[([^\]]*)\]/i);
    if (match && match[1] !== undefined) {
      const items = match[1]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      return { observed: items, extracted: true };
    }
    if (/does not depend on any axioms/i.test(diag.message)) {
      return { observed: [], extracted: true };
    }
  }

  return { observed: [], extracted: false };
}

export function extractKiminaResultItem(
  data: ParsedKiminaResponse,
  correlationId: string,
): NormalizedKiminaItem | undefined {
  if ('results' in data) {
    const matched =
      data.results.find((r) => r.custom_id === correlationId || r.id === correlationId) ??
      data.results[0];
    if (!matched) return undefined;

    const receivedId = matched.custom_id || matched.id;
    if (receivedId && receivedId !== correlationId) {
      throw new KiminaCorrelationMismatchError(correlationId, receivedId);
    }

    const axioms = matched.axioms ?? matched.response?.axioms;
    const messages = normalizeMessages(matched.response?.messages);
    const sorries = normalizeSorries(matched.response?.sorries);
    return {
      ...(receivedId !== undefined ? { id: receivedId } : {}),
      ...(matched.error !== undefined ? { error: matched.error } : {}),
      ...(axioms !== undefined ? { axioms } : {}),
      ...(matched.imageDigest !== undefined ? { imageDigest: matched.imageDigest } : {}),
      ...(messages !== undefined ? { messages } : {}),
      ...(sorries !== undefined ? { sorries } : {}),
    };
  }

  const receivedId = data.id || data.custom_id;
  if (receivedId && receivedId !== correlationId) {
    throw new KiminaCorrelationMismatchError(correlationId, receivedId);
  }
  const messages = normalizeMessages(data.messages);
  const sorries = normalizeSorries(data.sorries);
  return {
    ...(data.id !== undefined ? { id: data.id } : {}),
    ...(data.custom_id !== undefined ? { custom_id: data.custom_id } : {}),
    ...(data.error !== undefined ? { error: data.error } : {}),
    ...(data.exitCode !== undefined ? { exitCode: data.exitCode } : {}),
    ...(data.axioms !== undefined ? { axioms: data.axioms } : {}),
    ...(data.imageDigest !== undefined ? { imageDigest: data.imageDigest } : {}),
    ...(messages !== undefined ? { messages } : {}),
    ...(sorries !== undefined ? { sorries } : {}),
  };
}

function normalizeSeverity(raw: string): 'error' | 'warning' | 'info' {
  const lower = raw.toLowerCase();
  if (lower === 'error') return 'error';
  if (lower === 'warning') return 'warning';
  return 'info';
}

export function buildKiminaLeanResult(
  itemResult: NormalizedKiminaItem,
  code: string,
  durationMs: number,
  correlationId: string,
): LeanServerResult {
  const diagnostics: KiminaDiagnostic[] = (itemResult.messages ?? []).map((m) => ({
    severity: normalizeSeverity(m.severity),
    message: m.data ?? m.message ?? '',
    ...(m.line !== undefined ? { line: m.line } : {}),
    ...(m.column !== undefined ? { column: m.column } : {}),
  }));

  const stdout = diagnostics.map((d) => d.message).join('\n');
  const stderr = itemResult.error ?? '';
  const hasErrorSeverity = diagnostics.some((d) => d.severity === 'error');
  const parsedExitCode =
    itemResult.exitCode !== undefined ? itemResult.exitCode : itemResult.error || hasErrorSeverity ? 1 : 0;

  const structuredSorries: KiminaSorry[] = (itemResult.sorries ?? []).map((s) => ({
    ...(s.line !== undefined ? { line: s.line } : {}),
    ...(s.column !== undefined ? { column: s.column } : {}),
    ...(s.goal !== undefined ? { goal: s.goal } : {}),
    ...(s.proof !== undefined ? { proof: s.proof } : {}),
  }));

  const hasSorryInResult = structuredSorries.length > 0;
  const evalResult = evaluateFormalVerification({
    codeOrFiles: code,
    stdout: hasSorryInResult ? `${stdout}\n[Kimina] declaration uses 'sorry'` : stdout,
    stderr,
    exitCode: parsedExitCode,
    simulated: false,
    hasErrorSeverity,
  });

  return {
    stdout,
    stderr,
    exitCode: parsedExitCode,
    durationMs,
    verified: evalResult.verified && !hasSorryInResult,
    simulated: false,
    correlationId,
    diagnostics,
    sorries: structuredSorries,
    ...(itemResult.axioms !== undefined ? { axioms: itemResult.axioms } : {}),
    ...(itemResult.imageDigest !== undefined ? { imageDigest: itemResult.imageDigest } : {}),
  };
}

function buildAxiomAuditReport(
  result: LeanServerResult,
  diagnostics: readonly KiminaDiagnostic[],
  hasSorries: boolean,
): AxiomAuditReport {
  if (result.simulated) {
    return { status: 'not_run', observedAxioms: [], allowedAxioms: [...STANDARD_AXIOM_ALLOWLIST] };
  }
  const { observed, extracted } = parseObservedAxioms(result.axioms, diagnostics);
  if (!extracted) {
    return {
      status: 'not_run',
      observedAxioms: [],
      allowedAxioms: [...STANDARD_AXIOM_ALLOWLIST],
      violations: ['Axiom set not reported by Kimina kernel response.'],
    };
  }
  const violations = observed.filter((ax) => !STANDARD_AXIOM_ALLOWLIST.includes(ax));
  if (violations.length > 0 || hasSorries) {
    return {
      status: 'failed',
      observedAxioms: observed,
      allowedAxioms: [...STANDARD_AXIOM_ALLOWLIST],
      violations: [...violations, ...(hasSorries ? ['sorryAx'] : [])],
    };
  }
  return {
    status: 'passed',
    observedAxioms: observed,
    allowedAxioms: [...STANDARD_AXIOM_ALLOWLIST],
  };
}

export function buildKiminaEngineEvidence(
  req: VerificationRequestV1,
  result: LeanServerResult,
): Omit<EngineEvidence, 'provenance'> {
  const diagnostics: KiminaDiagnostic[] = (result.diagnostics ?? []).map((d) => ({
    severity: d.severity,
    message: d.message,
    ...(d.line !== undefined ? { line: d.line } : {}),
    ...(d.column !== undefined ? { column: d.column } : {}),
  }));
  const hasSorries = (result.sorries?.length ?? 0) > 0;
  const axiomAudit = buildAxiomAuditReport(result, diagnostics, hasSorries);

  const common = {
    contractVersion: CANONICAL_VERIFICATION_PROTOCOL,
    requestId: req.requestId,
    sourceDigest: req.sourceDigest,
    ...(req.contextDigest !== undefined ? { contextDigest: req.contextDigest } : {}),
    ...(req.environment.manifestDigest !== undefined ? { manifestDigest: req.environment.manifestDigest } : {}),
    ...(req.targetIds !== undefined ? { targetIds: req.targetIds } : {}),
    toolchain: req.environment.leanToolchain,
    durationMs: result.durationMs,
    exitCode: result.exitCode,
    diagnostics,
    axiomAudit,
  };

  if (result.simulated) {
    return {
      engine: 'simulator',
      outcome: 'simulated',
      ...common,
      error: 'Kimina fell back to simulator; real kernel execution unavailable.',
    };
  }

  const passed =
    result.exitCode === 0 &&
    result.verified &&
    !hasSorries &&
    axiomAudit.status === 'passed';
  const outcome = passed
    ? 'accepted'
    : result.exitCode === 0 && !result.verified
      ? 'inconclusive'
      : 'rejected';

  const serverKiminaImage = process.env['KIMINA_SERVER_IMAGE']?.trim() || undefined;
  const reportedImageDigest = result.imageDigest?.trim() || undefined;
  if (reportedImageDigest && serverKiminaImage && reportedImageDigest !== serverKiminaImage) {
    return {
      engine: 'kimina',
      outcome: 'inconclusive',
      ...common,
      imageDigest: reportedImageDigest,
      error: `Kimina reported image digest (${reportedImageDigest}) does not match server-configured KIMINA_SERVER_IMAGE (${serverKiminaImage}).`,
    };
  }
  const resolvedImageDigest = reportedImageDigest ?? serverKiminaImage;

  return {
    engine: 'kimina',
    outcome,
    ...common,
    ...(resolvedImageDigest !== undefined ? { imageDigest: resolvedImageDigest } : {}),
    error: passed ? null : result.stderr || 'Kimina kernel did not pass verification and axiom audit.',
  };
}
