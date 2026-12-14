import type { ExecutionErrorCode } from '../types/execution';
import type { ErrorCode } from '../../shared/errors/error-registry';

export interface ExecutionErrorHint {
  readonly errorCode: ErrorCode;
  readonly title: string;
  readonly recovery: string;
}

const EXECUTION_ERROR_RFC_META: Readonly<
  Record<
    'SERVICE_UNAVAILABLE' | 'UNPROCESSABLE_ENTITY' | 'REQUEST_TIMEOUT' | 'INVALID_JSON_INPUT',
    { readonly httpStatus: number; readonly problemType: string }
  >
> = Object.freeze({
  SERVICE_UNAVAILABLE: {
    httpStatus: 503,
    problemType: 'https://polyglot.dev/errors/service-unavailable',
  },
  UNPROCESSABLE_ENTITY: {
    httpStatus: 422,
    problemType: 'https://polyglot.dev/errors/unprocessable-entity',
  },
  REQUEST_TIMEOUT: {
    httpStatus: 408,
    problemType: 'https://polyglot.dev/errors/request-timeout',
  },
  INVALID_JSON_INPUT: {
    httpStatus: 400,
    problemType: 'https://polyglot.dev/errors/invalid-json-input',
  },
});

/**
 * UI execution error hints linked programmatically to canonical RFC 9457 ERROR_REGISTRY keys.
 */
export const EXECUTION_ERROR_HINTS = Object.freeze({
  PYODIDE_LOAD_FAILED: Object.freeze({
    errorCode: 'SERVICE_UNAVAILABLE',
    title: 'Pyodide WebAssembly initialization failed',
    recovery:
      'Check your network connection to the CDN, disable restrictive content blockers, or refresh the page.',
  }),
  PYODIDE_EXECUTION_FAILED: Object.freeze({
    errorCode: 'UNPROCESSABLE_ENTITY',
    title: 'Python runtime error',
    recovery:
      'Inspect the stderr trace below for syntax errors, missing variables, or unhandled exceptions.',
  }),
  PYODIDE_TIMEOUT: Object.freeze({
    errorCode: 'REQUEST_TIMEOUT',
    title: 'Python execution timed out',
    recovery:
      'The worker process was automatically terminated to prevent UI lockup. Check for infinite loops or increase the execution timeout in settings.',
  }),
  LEAN_BACKEND_UNREACHABLE: Object.freeze({
    errorCode: 'SERVICE_UNAVAILABLE',
    title: 'Kimina Lean Server connection error',
    recovery:
      'Ensure the backend server is running. In dev mode, adaptive simulation will engage automatically if enabled.',
  }),
  LEAN_EXECUTION_FAILED: Object.freeze({
    errorCode: 'UNPROCESSABLE_ENTITY',
    title: 'Lean 4 elaboration or typecheck error',
    recovery:
      'Inspect the Infoview or stderr output for unsatisfied goals, unsolved typeclass instances, or syntax errors.',
  }),
  LEAN_TIMEOUT: Object.freeze({
    errorCode: 'REQUEST_TIMEOUT',
    title: 'Lean 4 verification timed out',
    recovery:
      'Complex tactic automation (e.g. omega, aesop) may require more steps. Break down proof lemmas or raise timeoutMs.',
  }),
  INVALID_REQUEST: Object.freeze({
    errorCode: 'INVALID_JSON_INPUT',
    title: 'Invalid execution request',
    recovery:
      'The payload exceeded the 100,000 character limit or specified an invalid execution parameter.',
  }),
} as const satisfies Record<ExecutionErrorCode, ExecutionErrorHint>);

export function getExecutionErrorHint(code: ExecutionErrorCode) {
  const hint = EXECUTION_ERROR_HINTS[code];
  const rfcDef = EXECUTION_ERROR_RFC_META[hint.errorCode];
  return {
    ...hint,
    rfcStatus: rfcDef.httpStatus,
    rfcProblemType: rfcDef.problemType,
  };
}
