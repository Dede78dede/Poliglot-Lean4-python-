import { z } from 'zod';
import { BridgeError } from '../../../shared/errors/bridge-error';
import {
  ERROR_REGISTRY,
  createProblemDetails,
  type ProblemDetails,
} from '../../../shared/errors/error-registry';

export interface DomainErrorShape {
  readonly type?: string;
  readonly status?: number;
  readonly statusCode?: number;
  readonly code?: string;
  readonly message?: string;
  readonly retryAfter?: number;
  readonly retryAfterSeconds?: number;
  readonly validationErrors?: readonly unknown[];
  readonly toProblemDetails?: (correlationId?: string) => ProblemDetails;
}

export interface ClassifiedProblem {
  readonly problem: ProblemDetails;
  readonly extraHeaders?: Readonly<Record<string, string>>;
}

export function classifyStructuredError(
  err: unknown,
  correlationId: string,
): ClassifiedProblem | null {
  if (err instanceof BridgeError) {
    const pd = err.toProblemDetails();
    return { problem: pd.correlationId ? pd : { ...pd, correlationId } };
  }

  if (typeof err === 'object' && err !== null) {
    const candidate = err as { readonly toProblemDetails?: (cid?: string) => ProblemDetails };
    if (typeof candidate.toProblemDetails === 'function') {
      const pd = candidate.toProblemDetails(correlationId);
      return { problem: pd.correlationId ? pd : { ...pd, correlationId } };
    }
  }

  if (err instanceof z.ZodError) {
    return {
      problem: createProblemDetails(ERROR_REGISTRY.INVALID_JSON_INPUT, correlationId, {
        detail: err.issues.map((i) => `${i.path.map(String).join('.')}: ${i.message}`).join('; '),
        validationErrors: err.issues,
      }),
    };
  }

  if (err instanceof SyntaxError && typeof err === 'object' && err !== null) {
    const bpErr = err as DomainErrorShape;
    if (bpErr.type === 'entity.parse.failed' || bpErr.status === 400) {
      return {
        problem: createProblemDetails(ERROR_REGISTRY.INVALID_JSON_INPUT, correlationId, {
          detail: 'Malformed JSON request body.',
        }),
      };
    }
  }

  return null;
}

export function classifyDomainObjectError(
  domainErr: DomainErrorShape,
  correlationId: string,
  message: string,
): ClassifiedProblem | null {
  const status = domainErr.status ?? domainErr.statusCode;

  if (domainErr.type === 'entity.too.large' || status === 413) {
    return { problem: createProblemDetails(ERROR_REGISTRY.PAYLOAD_TOO_LARGE, correlationId) };
  }

  if (domainErr.code === 'LEAN_BEAM_TOOLCHAIN_UNSUPPORTED') {
    return {
      problem: createProblemDetails(ERROR_REGISTRY.LEAN_BEAM_TOOLCHAIN_UNSUPPORTED, correlationId, {
        detail: message,
      }),
    };
  }

  if (domainErr.code === 'LEAN_BEAM_UNAVAILABLE') {
    return {
      problem: createProblemDetails(ERROR_REGISTRY.LEAN_BEAM_UNAVAILABLE, correlationId, {
        detail: message,
      }),
    };
  }

  if (domainErr.code === 'CONSENT_REQUIRED' || status === 403) {
    return {
      problem: createProblemDetails(ERROR_REGISTRY.FORBIDDEN_OPERATION, correlationId, {
        error: 'CONSENT_REQUIRED',
        detail: message,
      }),
    };
  }

  if (domainErr.code === 'RATE_LIMITED' || status === 429) {
    const retryAfter = String(domainErr.retryAfter ?? domainErr.retryAfterSeconds ?? 60);
    return {
      problem: createProblemDetails(ERROR_REGISTRY.RATE_LIMIT_EXCEEDED, correlationId, {
        detail: message,
      }),
      extraHeaders: { 'Retry-After': retryAfter },
    };
  }

  if (
    domainErr.code === 'LEANPROBE_UNAVAILABLE' ||
    domainErr.code === 'SAGE_UNAVAILABLE' ||
    status === 503
  ) {
    const detail =
      domainErr.code === 'LEANPROBE_UNAVAILABLE'
        ? 'LeanProbe compiler daemon offline.'
        : domainErr.code === 'SAGE_UNAVAILABLE'
          ? 'SageMath 10.x binary not found on PATH.'
          : message;
    return {
      problem: createProblemDetails(ERROR_REGISTRY.SERVICE_UNAVAILABLE, correlationId, {
        ...(domainErr.code ? { error: domainErr.code } : {}),
        detail,
      }),
    };
  }

  if (status === 400 || Array.isArray(domainErr.validationErrors)) {
    return {
      problem: createProblemDetails(ERROR_REGISTRY.INVALID_JSON_INPUT, correlationId, {
        ...(Array.isArray(domainErr.validationErrors)
          ? { error: 'ZIP_VALIDATION_FAILED', errors: domainErr.validationErrors }
          : {}),
        detail: message,
      }),
    };
  }

  return null;
}

export function classifyMessageError(
  message: string,
  correlationId: string,
): ClassifiedProblem | null {
  if (message.includes('VALIDATION_FAILED') || message.startsWith('PATH_TRAVERSAL_REJECTED')) {
    return {
      problem: createProblemDetails(ERROR_REGISTRY.INVALID_JSON_INPUT, correlationId, {
        ...(message.startsWith('PATH_TRAVERSAL_REJECTED')
          ? {
              type: 'https://polyglot.dev/errors/invalid-path',
              title: 'Path Traversal Rejected',
            }
          : {}),
        detail: message,
      }),
    };
  }

  if (message.includes('TIMEOUT')) {
    return {
      problem: createProblemDetails(ERROR_REGISTRY.REQUEST_TIMEOUT, correlationId, {
        detail: 'Proof search deadline exceeded',
      }),
      extraHeaders: { 'Retry-After': '30' },
    };
  }

  return null;
}
