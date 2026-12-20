/**
 * Structured JSON Logger Facade (Phase 14.9.9.1 / M6 & Phase 15 Wave 1)
 *
 * Emits uniform JSON log entries containing correlationId, traceId, spanId,
 * service, timestamp, log level, durationMs, and recursively redacted metadata.
 * Uses AsyncLocalStorage in Node.js for concurrent per-request trace isolation
 * without breaking browser bundling.
 */

import { randomHex, randomId } from '../utils/csprng';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface TraceContext {
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId?: string;
  readonly traceState?: string;
}

export interface LogEntry {
  readonly timestamp: string;
  readonly level: LogLevel;
  readonly service: string;
  readonly correlationId: string;
  readonly traceId?: string;
  readonly spanId?: string;
  readonly parentSpanId?: string;
  readonly message: string;
  readonly durationMs?: number;
  readonly details?: Readonly<Record<string, unknown>>;
}

interface AsyncLocalStorageLike<T> {
  getStore(): T | undefined;
  run<R>(store: T, callback: () => R): R;
}

function initTraceStorage(): AsyncLocalStorageLike<TraceContext> | null {
  if ((typeof globalThis !== 'undefined' && 'window' in globalThis) || typeof process === 'undefined' || !process.versions?.node) {
    return null;
  }
  try {
    const nodeProc: typeof process & {
      getBuiltinModule?: (id: string) => {
        AsyncLocalStorage?: new <T>() => AsyncLocalStorageLike<T>;
      } | undefined;
    } = process;
    const mod = nodeProc.getBuiltinModule?.('node:async_hooks');
    if (mod?.AsyncLocalStorage) {
      return new mod.AsyncLocalStorage<TraceContext>();
    }
  } catch {
    // Fallback to explicit context
  }
  return null;
}

const traceAsyncStorage = initTraceStorage();

const SENSITIVE_KEY_PATTERN =
  /(^|[._-])(authorization|cookie|set-cookie|token|rawtoken|secret|api[_-]?key|password|bearer|auth|authheader|privkey|secretkey|jwt)($|[._-])|secretkey|apikey|auth_token|password|[a-z0-9](?:token|secret|key|password)$/i;

export function redactSensitiveData(value: unknown, seen = new WeakSet<object>()): unknown {
  if (value === null || value === undefined) return value;

  if (typeof value === 'string') {
    if (/^bearer\s+[a-zA-Z0-9._~+/-]+=*$/i.test(value)) {
      return 'Bearer [REDACTED]';
    }
    if (/[?&](token|key|api_key|secret|password|auth)=[^&]+/i.test(value)) {
      return value.replace(/([?&](token|key|api_key|secret|password|auth)=)[^&]+/gi, '$1[REDACTED]');
    }
    return value;
  }

  if (typeof value !== 'object') {
    return value;
  }

  if (seen.has(value)) {
    return '[Circular]';
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveData(item, seen));
  }

  const sanitized: Record<string, unknown> = {};
  for (const [key, entryVal] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      sanitized[key] = '[REDACTED]';
    } else {
      sanitized[key] = redactSensitiveData(entryVal, seen);
    }
  }
  return sanitized;
}

export function runWithTraceContext<T>(ctx: TraceContext, fn: () => T): T {
  if (traceAsyncStorage) {
    return traceAsyncStorage.run(ctx, fn);
  }
  const previous = StructuredLogger.getTraceContext();
  StructuredLogger.setTraceContext(ctx);
  try {
    return fn();
  } finally {
    StructuredLogger.setTraceContext(previous);
  }
}

export function getTraceContext(): TraceContext | undefined {
  return traceAsyncStorage?.getStore() ?? StructuredLogger.getTraceContext();
}

export class StructuredLogger {
  private readonly serviceName: string;
  private readonly buffer: LogEntry[] = [];
  private static globalCorrelationId = '00000000-0000-4000-8000-000000000000';
  private static activeTraceContext: TraceContext | undefined;

  constructor(serviceName: string) {
    this.serviceName = serviceName;
  }

  public static generateCorrelationId(): string {
    if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function') {
      return globalThis.crypto.randomUUID();
    }
    return randomId('corr', 6);
  }

  public static generateTraceId(): string {
    let hex = randomHex(16);
    if (/^0+$/.test(hex)) hex = `${hex.slice(0, 31)}1`;
    return hex;
  }

  public static generateSpanId(): string {
    let hex = randomHex(8);
    if (/^0+$/.test(hex)) hex = `${hex.slice(0, 15)}1`;
    return hex;
  }

  public static setTraceContext(ctx: TraceContext | undefined): void {
    StructuredLogger.activeTraceContext = ctx;
  }

  public static getTraceContext(): TraceContext | undefined {
    return traceAsyncStorage?.getStore() ?? StructuredLogger.activeTraceContext;
  }

  public static parseTraceParent(traceparent: string): { traceId: string; spanId: string; traceFlags: number } | undefined {
    // W3C traceparent: version(2)-traceId(32)-spanId(16)-flags(2)
    const match = traceparent.trim().match(/^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/i);
    if (!match) return undefined;
    const [, rawTraceId, rawSpanId, rawFlags] = match;
    if (!rawTraceId || !rawSpanId || !rawFlags) return undefined;
    const traceId = rawTraceId.toLowerCase();
    const spanId = rawSpanId.toLowerCase();
    if (/^0+$/.test(traceId) || /^0+$/.test(spanId)) {
      return undefined;
    }
    return {
      traceId,
      spanId,
      traceFlags: Number.parseInt(rawFlags, 16),
    };
  }

  public static setGlobalCorrelationId(id: string): void {
    StructuredLogger.globalCorrelationId = id;
  }

  public static getGlobalCorrelationId(): string {
    return StructuredLogger.globalCorrelationId;
  }

  private log(
    level: LogLevel,
    message: string,
    correlationId?: string,
    details?: Readonly<Record<string, unknown>>,
    durationMs?: number
  ): LogEntry {
    const traceCtx = StructuredLogger.getTraceContext();
    const sanitizedDetails =
      details !== undefined
        ? (redactSensitiveData(details) as Record<string, unknown>)
        : undefined;

    const entry: LogEntry = {
      timestamp: new Date().toISOString(),
      level,
      service: this.serviceName,
      correlationId: correlationId ?? traceCtx?.traceId ?? StructuredLogger.globalCorrelationId,
      ...(traceCtx?.traceId ? { traceId: traceCtx.traceId } : {}),
      ...(traceCtx?.spanId ? { spanId: traceCtx.spanId } : {}),
      ...(traceCtx?.parentSpanId ? { parentSpanId: traceCtx.parentSpanId } : {}),
      message,
      ...(durationMs !== undefined ? { durationMs } : {}),
      ...(sanitizedDetails !== undefined ? { details: Object.freeze({ ...sanitizedDetails }) } : {}),
    };

    this.buffer.push(entry);
    if (this.buffer.length > 100) this.buffer.shift();
    recordGlobalLogEntry(entry);
    return entry;
  }

  public debug(message: string, correlationId?: string, details?: Record<string, unknown>): LogEntry {
    return this.log('debug', message, correlationId, details);
  }

  public info(message: string, correlationId?: string, details?: Record<string, unknown>): LogEntry {
    return this.log('info', message, correlationId, details);
  }

  public warn(message: string, correlationId?: string, details?: Record<string, unknown>): LogEntry {
    return this.log('warn', message, correlationId, details);
  }

  public error(message: string, correlationId?: string, details?: Record<string, unknown>): LogEntry {
    return this.log('error', message, correlationId, details);
  }

  public getRecentLogs(): readonly LogEntry[] {
    return Object.freeze([...this.buffer]);
  }
}

export interface GlobalLogFilter {
  readonly level?: LogLevel;
  readonly service?: string;
  readonly query?: string;
  readonly limit?: number;
}

const LOG_LEVEL_RANK: Readonly<Record<LogLevel, number>> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const MAX_GLOBAL_LOG_BUFFER = 500;
const globalLogBuffer: LogEntry[] = [];
const globalLogListeners = new Set<(entry: LogEntry) => void>();

function recordGlobalLogEntry(entry: LogEntry): void {
  globalLogBuffer.push(entry);
  if (globalLogBuffer.length > MAX_GLOBAL_LOG_BUFFER) {
    globalLogBuffer.shift();
  }
  if (globalLogListeners.size === 0) return;
  for (const listener of Array.from(globalLogListeners)) {
    try {
      listener(entry);
    } catch {
      // Non-fatal: isolate observer failure so logging itself is never disrupted
    }
  }
}

/** Subscribes to every newly recorded redacted LogEntry across all StructuredLogger instances. */
export function subscribeGlobalLogs(listener: (entry: LogEntry) => void): () => void {
  globalLogListeners.add(listener);
  return () => {
    globalLogListeners.delete(listener);
  };
}

/** Returns a filtered snapshot of the bounded global redacted log ring buffer. */
export function getGlobalRecentLogs(filter: GlobalLogFilter = {}): readonly LogEntry[] {
  const minRank = filter.level ? LOG_LEVEL_RANK[filter.level] : 0;
  const serviceNeedle = filter.service?.trim().toLowerCase();
  const queryNeedle = filter.query?.trim().toLowerCase();
  const limit = Math.max(1, Math.min(MAX_GLOBAL_LOG_BUFFER, filter.limit ?? MAX_GLOBAL_LOG_BUFFER));

  const matched = globalLogBuffer.filter((entry) => {
    if (LOG_LEVEL_RANK[entry.level] < minRank) return false;
    if (serviceNeedle && !entry.service.toLowerCase().includes(serviceNeedle)) return false;
    if (queryNeedle) {
      const hay = `${entry.message} ${entry.service} ${entry.correlationId} ${entry.details ? JSON.stringify(entry.details) : ''}`.toLowerCase();
      if (!hay.includes(queryNeedle)) return false;
    }
    return true;
  });

  return Object.freeze(matched.slice(-limit));
}

/** Clears the global in-memory redacted log ring buffer. */
export function clearGlobalLogBuffer(): void {
  globalLogBuffer.length = 0;
}

/** Creates a StructuredLogger scoped to the provided service name. */
export function createLogger(serviceName: string): StructuredLogger {
  return new StructuredLogger(serviceName);
}
