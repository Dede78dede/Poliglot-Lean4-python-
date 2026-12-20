/**
 * Typed Functional Wrappers (Decorator Alternatives)
 *
 * Replaces fragile experimental TypeScript class decorators with strict,
 * tree-shakeable higher-order functions that preserve exact parameter and
 * return types across Node.js, Vite browser bundles, and Web Workers.
 */

import type { StructuredLogger } from '../logging/logger';
import { getErrorMessage } from '../errors/error-utils';
import { observabilityBus, type OperationObservedEvent } from './observer-bus';

export interface TimingOptions {
  /** Optional custom callback invoked with timing metadata upon completion. */
  readonly onComplete?: (event: OperationObservedEvent) => void;
  /** When true, also publishes to the shared observabilityBus. Defaults to true. */
  readonly publishToBus?: boolean;
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

/**
 * Wraps an async function to measure execution duration and emit structured
 * timing events without altering its signature or error propagation.
 */
export function withTiming<TArgs extends readonly unknown[], TResult>(
  operation: string,
  fn: (...args: TArgs) => Promise<TResult>,
  options: TimingOptions = {},
): (...args: TArgs) => Promise<TResult> {
  const publishToBus = options.publishToBus ?? true;

  return async (...args: TArgs): Promise<TResult> => {
    const start = nowMs();
    try {
      const result = await fn(...args);
      const event: OperationObservedEvent = {
        operation,
        durationMs: Math.max(0, Math.round((nowMs() - start) * 100) / 100),
        status: 'ok',
        timestamp: new Date().toISOString(),
      };
      options.onComplete?.(event);
      if (publishToBus) observabilityBus.emit('operation:completed', event);
      return result;
    } catch (error: unknown) {
      const event: OperationObservedEvent = {
        operation,
        durationMs: Math.max(0, Math.round((nowMs() - start) * 100) / 100),
        status: 'error',
        timestamp: new Date().toISOString(),
        errorMessage: getErrorMessage(error),
      };
      options.onComplete?.(event);
      if (publishToBus) observabilityBus.emit('operation:completed', event);
      throw error;
    }
  };
}

export interface LoggingWrapperOptions {
  /** Optional correlation ID override passed to StructuredLogger. */
  readonly correlationId?: string;
  /** When true, emits a debug log before invoking the wrapped function. Defaults to false. */
  readonly logStart?: boolean;
}

/**
 * Wraps an async function to emit redacted structured logs on completion and failure.
 */
export function withLogging<TArgs extends readonly unknown[], TResult>(
  logger: StructuredLogger,
  operation: string,
  fn: (...args: TArgs) => Promise<TResult>,
  options: LoggingWrapperOptions = {},
): (...args: TArgs) => Promise<TResult> {
  return async (...args: TArgs): Promise<TResult> => {
    const start = nowMs();
    if (options.logStart) {
      logger.debug(`Starting ${operation}`, options.correlationId);
    }
    try {
      const result = await fn(...args);
      const durationMs = Math.max(0, Math.round((nowMs() - start) * 100) / 100);
      logger.info(`Completed ${operation}`, options.correlationId, { durationMs });
      return result;
    } catch (error: unknown) {
      const durationMs = Math.max(0, Math.round((nowMs() - start) * 100) / 100);
      logger.error(`Failed ${operation}`, options.correlationId, {
        durationMs,
        error: getErrorMessage(error),
      });
      throw error;
    }
  };
}

export interface RetryOptions {
  /** Total attempts including the initial call. Defaults to 3. */
  readonly maxAttempts?: number;
  /** Initial backoff delay in milliseconds. Defaults to 50. */
  readonly baseDelayMs?: number;
  /** Maximum backoff cap in milliseconds. Defaults to 2000. */
  readonly maxDelayMs?: number;
  /** Optional AbortSignal to cancel pending retries promptly. */
  readonly signal?: AbortSignal;
  /** Optional predicate restricting which errors are retryable. */
  readonly shouldRetry?: (error: unknown, attempt: number) => boolean;
}

function waitWithAbort(delayMs: number, signal?: AbortSignal): Promise<void> {
  if (delayMs <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('Retry aborted'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, delayMs);
    (timer as { unref?: () => void }).unref?.();
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error('Retry aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Wraps an async operation with bounded exponential backoff and AbortSignal support.
 */
export function withRetry<TArgs extends readonly unknown[], TResult>(
  operation: string,
  fn: (...args: TArgs) => Promise<TResult>,
  options: RetryOptions = {},
): (...args: TArgs) => Promise<TResult> {
  const maxAttempts = Math.max(1, Math.floor(options.maxAttempts ?? 3));
  const baseDelayMs = Math.max(0, options.baseDelayMs ?? 50);
  const maxDelayMs = Math.max(baseDelayMs, options.maxDelayMs ?? 2000);

  return async (...args: TArgs): Promise<TResult> => {
    let lastError: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await fn(...args);
      } catch (error: unknown) {
        lastError = error;
        const canRetry =
          attempt < maxAttempts && (options.shouldRetry ? options.shouldRetry(error, attempt) : true);
        if (!canRetry) {
          throw error;
        }
        observabilityBus.emit('operation:retried', {
          operation,
          attempt,
          maxAttempts,
          errorMessage: getErrorMessage(error),
        });
        const delay = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
        await waitWithAbort(delay, options.signal);
      }
    }
    throw lastError;
  };
}

/**
 * Wraps an async function so unexpected errors are logged and converted into a safe fallback value.
 */
export function withErrorCapture<TArgs extends readonly unknown[], TResult>(
  logger: StructuredLogger,
  operation: string,
  fn: (...args: TArgs) => Promise<TResult>,
  fallback: TResult,
): (...args: TArgs) => Promise<TResult> {
  return async (...args: TArgs): Promise<TResult> => {
    try {
      return await fn(...args);
    } catch (error: unknown) {
      logger.warn(`Captured error in ${operation}; returning fallback`, undefined, {
        error: getErrorMessage(error),
      });
      return fallback;
    }
  };
}
