/**
 * Typed Isomorphic Error Helpers & CodedError
 *
 * Eliminates unsafe `(err as any)` casts across server routers, bridge services,
 * and React components when reading `message`, `code`, `status`, `retryAfter`,
 * or `details` from caught `unknown` values.
 */

export interface CodedErrorOptions {
  readonly code?: string;
  readonly status?: number;
  readonly retryAfter?: number;
  readonly details?: Readonly<Record<string, unknown>>;
}

export class CodedError extends Error {
  public readonly code: string | undefined;
  public readonly status: number | undefined;
  public readonly retryAfter: number | undefined;
  public readonly details: Readonly<Record<string, unknown>> | undefined;

  constructor(message: string, options: CodedErrorOptions = {}) {
    super(message);
    this.name = 'CodedError';
    this.code = options.code;
    this.status = options.status;
    this.retryAfter = options.retryAfter;
    this.details = options.details;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface ExtractedErrorInfo {
  readonly message: string;
  readonly code: string | undefined;
  readonly status: number | undefined;
  readonly retryAfter: number | undefined;
  readonly details: Readonly<Record<string, unknown>> | undefined;
}

export function getErrorMessage(err: unknown, fallback = 'Unknown error'): string {
  if (err instanceof Error && err.message.length > 0) {
    return err.message;
  }
  if (typeof err === 'string' && err.length > 0) {
    return err;
  }
  if (typeof err === 'object' && err !== null && 'message' in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === 'string' && msg.length > 0) {
      return msg;
    }
  }
  return fallback;
}

export function extractErrorInfo(err: unknown, fallback = 'Unknown error'): ExtractedErrorInfo {
  const message = getErrorMessage(err, fallback);
  if (typeof err !== 'object' || err === null) {
    return {
      message,
      code: undefined,
      status: undefined,
      retryAfter: undefined,
      details: undefined,
    };
  }

  const record = err as Record<string, unknown>;
  const rawDetails = record['details'];
  const details =
    typeof rawDetails === 'object' && rawDetails !== null && !Array.isArray(rawDetails)
      ? (rawDetails as Readonly<Record<string, unknown>>)
      : undefined;

  return {
    message,
    code: typeof record['code'] === 'string' ? record['code'] : undefined,
    status: typeof record['status'] === 'number'
      ? record['status']
      : typeof record['httpStatus'] === 'number'
        ? record['httpStatus']
        : undefined,
    retryAfter: typeof record['retryAfter'] === 'number' ? record['retryAfter'] : undefined,
    details,
  };
}
