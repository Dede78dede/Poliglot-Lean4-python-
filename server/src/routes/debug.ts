/**
 * Admin-Gated Real-Time Debug Mode Express Router
 *
 * Implements:
 * - GET /api/v1/debug/logs (filtered snapshot & JSON/NDJSON/TXT download)
 * - GET /api/v1/debug/stream (bounded SSE real-time stream of redacted logs)
 * - DELETE /api/v1/debug/logs (clear ring buffer and notify live SSE viewers)
 *
 * Security Invariants:
 * - Mounted strictly behind `requireRole(APP_ROLES.ADMIN)`.
 * - Every log entry is already recursively redacted by `StructuredLogger`.
 * - Enforces capped SSE client slots, unreffed heartbeat timers, and idempotent cleanup.
 */

import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  clearGlobalLogBuffer,
  getGlobalRecentLogs,
  subscribeGlobalLogs,
  type LogEntry,
  type LogLevel,
} from '../../../shared/logging/logger';
import { DEBUG_LOG_FORMATS, DEBUG_STREAM_EVENTS, type DebugLogFormat } from '../../../shared/constants/domain';
import { sendProblemCode } from '../middleware/error-handler';
import { ObserverBus } from '../../../shared/observability/observer-bus';

const MAX_DEBUG_SSE_CLIENTS = 10;
const HEARTBEAT_INTERVAL_MS = 25_000;

const DebugLogsQuerySchema = z.object({
  level: z.enum(['debug', 'info', 'warn', 'error']).optional(),
  service: z.string().max(120).optional(),
  q: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  format: z.enum(['json', 'ndjson', 'txt']).optional(),
});

interface DebugControlEvents {
  readonly cleared: { readonly timestamp: string };
}

/** Formats a redacted log entry array as JSON, NDJSON, or readable plain text. */
export function serializeDebugLogs(entries: readonly LogEntry[], format: DebugLogFormat): {
  readonly body: string;
  readonly contentType: string;
  readonly extension: DebugLogFormat;
} {
  if (format === DEBUG_LOG_FORMATS.NDJSON) {
    return {
      body: entries.map((entry) => JSON.stringify(entry)).join('\n'),
      contentType: 'application/x-ndjson; charset=utf-8',
      extension: DEBUG_LOG_FORMATS.NDJSON,
    };
  }
  if (format === DEBUG_LOG_FORMATS.TXT) {
    const lines = entries.map((entry) => {
      const dur = entry.durationMs !== undefined ? ` (${entry.durationMs}ms)` : '';
      const details = entry.details ? ` ${JSON.stringify(entry.details)}` : '';
      return `${entry.timestamp} [${entry.level.toUpperCase()}] [${entry.service}] [${entry.correlationId}] ${entry.message}${dur}${details}`;
    });
    return {
      body: lines.join('\n'),
      contentType: 'text/plain; charset=utf-8',
      extension: DEBUG_LOG_FORMATS.TXT,
    };
  }
  return {
    body: JSON.stringify(entries, null, 2),
    contentType: 'application/json; charset=utf-8',
    extension: DEBUG_LOG_FORMATS.JSON,
  };
}

/** Creates the admin-only real-time Debug Mode router. */
export function createDebugRouter(): Router {
  const router = Router();
  const controlBus = new ObserverBus<DebugControlEvents>({ maxListenersPerEvent: MAX_DEBUG_SSE_CLIENTS + 5 });
  let activeStreams = 0;

  router.get('/logs', (req: Request, res: Response): void => {
    const parsed = DebugLogsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      sendProblemCode(req, res, 'INVALID_JSON_INPUT', {
        detail: 'Invalid debug log query parameters.',
      });
      return;
    }

    const q = parsed.data;
    const entries = getGlobalRecentLogs({
      level: q.level,
      service: q.service,
      query: q.q,
      limit: q.limit,
    });

    if (q.format) {
      const serialized = serializeDebugLogs(entries, q.format);
      res.setHeader('Content-Type', serialized.contentType);
      res.setHeader('Content-Disposition', `attachment; filename="polyglot-debug-logs.${serialized.extension}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.status(200).send(serialized.body);
      return;
    }

    res.status(200).json({
      ok: true,
      count: entries.length,
      entries,
    });
  });

  router.delete('/logs', (_req: Request, res: Response): void => {
    clearGlobalLogBuffer();
    controlBus.emit('cleared', { timestamp: new Date().toISOString() });
    res.status(200).json({ ok: true, cleared: true });
  });

  router.get('/stream', (req: Request, res: Response): void => {
    if (activeStreams >= MAX_DEBUG_SSE_CLIENTS) {
      sendProblemCode(req, res, 'RATE_LIMIT_EXCEEDED', {
        detail: 'Maximum concurrent debug log streams reached.',
      });
      return;
    }

    const parsed = DebugLogsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      sendProblemCode(req, res, 'INVALID_JSON_INPUT', {
        detail: 'Invalid debug stream filter parameters.',
      });
      return;
    }

    const levelFilter: LogLevel | undefined = parsed.data.level;
    const serviceFilter = parsed.data.service?.trim().toLowerCase();
    const minRank: Readonly<Record<LogLevel, number>> = {
      debug: 10,
      info: 20,
      warn: 30,
      error: 40,
    };

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    activeStreams += 1;
    let closed = false;

    const sendEvent = (event: string, data: unknown): void => {
      if (closed || res.writableEnded) return;
      res.write(`event: ${event}\n`);
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    };

    const matchesFilter = (entry: LogEntry): boolean => {
      if (levelFilter && minRank[entry.level] < minRank[levelFilter]) return false;
      if (serviceFilter && !entry.service.toLowerCase().includes(serviceFilter)) return false;
      return true;
    };

    sendEvent(DEBUG_STREAM_EVENTS.CONNECTED, {
      timestamp: new Date().toISOString(),
      backlog: getGlobalRecentLogs({ level: levelFilter, service: serviceFilter, limit: 100 }),
    });

    const unsubscribeLogs = subscribeGlobalLogs((entry) => {
      if (matchesFilter(entry)) {
        sendEvent(DEBUG_STREAM_EVENTS.LOG, entry);
      }
    });

    const clearSub = controlBus.subscribe('cleared', (payload) => {
      sendEvent(DEBUG_STREAM_EVENTS.CLEARED, payload);
    });

    const heartbeatTimer = setInterval(() => {
      sendEvent(DEBUG_STREAM_EVENTS.HEARTBEAT, { timestamp: new Date().toISOString() });
    }, HEARTBEAT_INTERVAL_MS);
    heartbeatTimer.unref?.();

    const cleanup = (): void => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeatTimer);
      unsubscribeLogs();
      clearSub.dispose();
      activeStreams = Math.max(0, activeStreams - 1);
    };

    req.on('close', cleanup);
    res.on('close', cleanup);
  });

  return router;
}
