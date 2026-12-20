/**
 * Unit & Supertest Integration Suite for Shared Constants, Utilities,
 * ObserverBus, Functional Wrappers, StructuredLogger Ring Buffer, and
 * Admin-Gated Real-Time Debug Mode Router.
 */

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AI_PROVIDER_IDS,
  APP_ROLES,
  CANONICAL_FILES,
  CODE_LANGUAGES,
  COMMON_ERROR_CODES,
  DEBUG_LOG_FORMATS,
  DEBUG_STREAM_EVENTS,
  DECLARATION_KINDS,
  HTTP_HEADERS,
  RUNTIME_MODES,
  VERIFICATION_STATUSES,
} from '../../shared/constants';
import {
  assertNever,
  BoundedTtlMap,
  deepCloneValue,
  randomHex,
  randomId,
  safeParseJson,
  sha256SyncHex,
} from '../../shared/utils';
import {
  clearGlobalLogBuffer,
  getGlobalRecentLogs,
  observabilityBus,
  ObserverBus,
  subscribeGlobalLogs,
  withErrorCapture,
  withLogging,
  withRetry,
  withTiming,
} from '../../shared/observability';
import { StructuredLogger } from '../../shared/logging/logger';
import { createDebugRouter, serializeDebugLogs } from '../../server/src/routes/debug';
import { createApp } from '../../server/src/app';
import { TokenVault } from '../../server/src/services/auth/token-vault';
import { UserStore } from '../../server/src/services/auth/user-store';
import { InMemoryPersistenceStore } from '../../server/src/persistence/persistence-types';

describe('shared/constants and shared/utils index barrels', () => {
  it('exposes frozen SSOT domain constants aligned with shared/auth/roles', () => {
    expect(Object.isFrozen(CODE_LANGUAGES)).toBe(true);
    expect(CODE_LANGUAGES.LEAN4).toBe('lean4');
    expect(CODE_LANGUAGES.PYTHON).toBe('python');
    expect(VERIFICATION_STATUSES.KERNEL_VERIFIED).toBe('kernel_verified');
    expect(DECLARATION_KINDS.THEOREM).toBe('theorem');
    expect(AI_PROVIDER_IDS.GEMINI).toBe('gemini');
    expect(CANONICAL_FILES.LAKEFILE_LEAN).toBe('lakefile.lean');
    expect(COMMON_ERROR_CODES.INVALID_JSON_INPUT).toBe('INVALID_JSON_INPUT');
    expect(RUNTIME_MODES.PRODUCTION).toBe('production');
    expect(DEBUG_LOG_FORMATS.NDJSON).toBe('ndjson');
    expect(DEBUG_STREAM_EVENTS.CONNECTED).toBe('connected');
    expect(HTTP_HEADERS.AUTHORIZATION).toBe('Authorization');
    expect(APP_ROLES.ADMIN).toBe('admin');
    expect(APP_ROLES.VERIFIER).toBe('verifier');
  });

  it('re-exports isomorphic utilities from shared/utils index', () => {
    expect(randomHex(4)).toMatch(/^[0-9a-f]{8}$/);
    expect(randomId('dbg')).toContain('dbg');
    expect(sha256SyncHex('polyglot')).toHaveLength(64);
    expect(deepCloneValue({ a: [1, 2] })).toEqual({ a: [1, 2] });
    expect(safeParseJson('{"ok":true}')).toEqual({ ok: true, value: { ok: true } });

    const map = new BoundedTtlMap<string, number>({ maxEntries: 4, defaultTtlMs: 1000 });
    map.set('k', 1);
    expect(map.get('k')).toBe(1);
    map.clear();
    expect(map.get('k')).toBeUndefined();
    expect(() => assertNever('unexpected' as never)).toThrow();
  });
});

describe('ObserverBus', () => {
  interface TestEvents {
    readonly ping: { readonly value: number };
    readonly note: string;
  }

  it('delivers typed events, isolates failing listeners, and disposes cleanly', () => {
    const errors: Array<{ event: string; message: string }> = [];
    const bus = new ObserverBus<TestEvents>({
      maxListenersPerEvent: 3,
      onListenerError: (event, err) => {
        errors.push({ event, message: err instanceof Error ? err.message : String(err) });
      },
    });

    const received: number[] = [];
    const subBad = bus.subscribe('ping', () => {
      throw new Error('listener boom');
    });
    const subGood = bus.subscribe('ping', (p) => {
      received.push(p.value);
    });
    const subNote = bus.subscribe('note', () => undefined);

    expect(bus.listenerCount('ping')).toBe(2);
    expect(bus.listenerCount()).toBe(3);

    bus.emit('ping', { value: 42 });
    expect(received).toEqual([42]);
    expect(errors).toEqual([{ event: 'ping', message: 'listener boom' }]);

    subBad.dispose();
    subGood.unsubscribe();
    subGood.unsubscribe(); // idempotent
    expect(bus.listenerCount('ping')).toBe(0);

    bus.clear('note');
    expect(bus.listenerCount()).toBe(0);

    bus.subscribe('note', () => undefined);
    bus.clear();
    expect(bus.listenerCount()).toBe(0);

    subNote.dispose();
  });

  it('enforces maxListenersPerEvent cap', () => {
    const bus = new ObserverBus<{ readonly tick: number }>({ maxListenersPerEvent: 1 });
    const s1 = bus.subscribe('tick', () => undefined);
    expect(() => bus.subscribe('tick', () => undefined)).toThrow(/cap \(1\)/);
    s1.dispose();
  });
});

describe('typed observability wrappers', () => {
  afterEach(() => {
    observabilityBus.clear();
    clearGlobalLogBuffer();
  });

  it('withTiming emits ok and error timing events without altering behavior', async () => {
    const busEvents: string[] = [];
    const callbackEvents: string[] = [];
    const sub = observabilityBus.subscribe('operation:completed', (e) => {
      busEvents.push(`${e.operation}:${e.status}`);
    });

    const okFn = withTiming('load-data', async (n: number) => n * 2, {
      onComplete: (e) => callbackEvents.push(e.status),
    });
    expect(await okFn(21)).toBe(42);

    const failFn = withTiming(
      'load-fail',
      async () => {
        throw new Error('upstream fail');
      },
      { publishToBus: false, onComplete: (e) => callbackEvents.push(`${e.status}:${e.errorMessage}`) },
    );
    await expect(failFn()).rejects.toThrow('upstream fail');

    const failPublished = withTiming('load-fail-bus', async () => {
      throw new Error('bus fail');
    });
    await expect(failPublished()).rejects.toThrow('bus fail');

    expect(busEvents).toEqual(['load-data:ok', 'load-fail-bus:error']);
    expect(callbackEvents).toEqual(['ok', 'error:upstream fail']);
    sub.dispose();
  });

  it('withLogging records redacted completion and error entries', async () => {
    const logger = new StructuredLogger('wrapper-test');
    const okFn = withLogging(logger, 'compute', async (x: number) => x + 1, {
      correlationId: 'cid-1',
      logStart: true,
    });
    expect(await okFn(4)).toBe(5);

    const errFn = withLogging(
      logger,
      'explode',
      async () => {
        throw new Error('bad input');
      },
      { correlationId: 'cid-2' },
    );
    await expect(errFn()).rejects.toThrow('bad input');

    const logs = getGlobalRecentLogs({ service: 'wrapper-test' });
    expect(logs.some((l) => l.message === 'Completed compute' && l.correlationId === 'cid-1')).toBe(true);
    expect(logs.some((l) => l.message === 'Failed explode' && l.correlationId === 'cid-2')).toBe(true);
  });

  it('withRetry retries transient failures, honors shouldRetry, and respects AbortSignal', async () => {
    const retries: number[] = [];
    const sub = observabilityBus.subscribe('operation:retried', (e) => retries.push(e.attempt));

    let calls = 0;
    const flaky = withRetry(
      'flaky-op',
      async () => {
        calls += 1;
        if (calls < 3) throw new Error('transient');
        return 'recovered';
      },
      { maxAttempts: 3, baseDelayMs: 0 },
    );
    expect(await flaky()).toBe('recovered');
    expect(retries).toEqual([1, 2]);

    const nonRetryable = withRetry(
      'fatal-op',
      async () => {
        throw new Error('fatal');
      },
      { maxAttempts: 3, baseDelayMs: 5, shouldRetry: () => false },
    );
    await expect(nonRetryable()).rejects.toThrow('fatal');

    const controller = new AbortController();
    controller.abort(new Error('cancelled'));
    const aborted = withRetry(
      'aborted-op',
      async () => {
        throw new Error('retry-me');
      },
      { maxAttempts: 2, baseDelayMs: 50, signal: controller.signal },
    );
    await expect(aborted()).rejects.toThrow('cancelled');

    const midAbortController = new AbortController();
    const midAbort = withRetry(
      'mid-abort',
      async () => {
        setTimeout(() => midAbortController.abort(new Error('stopped-midway')), 5);
        throw new Error('retry-later');
      },
      { maxAttempts: 2, baseDelayMs: 200, signal: midAbortController.signal },
    );
    await expect(midAbort()).rejects.toThrow('stopped-midway');

    sub.dispose();
  });

  it('withErrorCapture logs warning and returns fallback on rejection', async () => {
    const logger = new StructuredLogger('capture-test');
    const safeOk = withErrorCapture(logger, 'ok-op', async () => 'ok', 'fallback');
    const safeFail = withErrorCapture(
      logger,
      'fail-op',
      async () => {
        throw new Error('oops');
      },
      'fallback',
    );
    expect(await safeOk()).toBe('ok');
    expect(await safeFail()).toBe('fallback');
    expect(getGlobalRecentLogs({ service: 'capture-test', level: 'warn' })).toHaveLength(1);
  });
});

describe('StructuredLogger global ring buffer', () => {
  beforeEach(() => {
    clearGlobalLogBuffer();
  });

  it('filters by level, service, text query, and limit while redacting secrets', () => {
    const apiLogger = new StructuredLogger('api-service');
    const workerLogger = new StructuredLogger('worker-service');
    const seen: string[] = [];
    const unsubscribe = subscribeGlobalLogs((entry) => {
      seen.push(entry.message);
    });

    apiLogger.debug('debug msg', 'c1');
    apiLogger.info('user login', 'c2', { apiKey: 'sk-1234567890abcdef' });
    workerLogger.warn('slow query', 'c3', { durationMs: 250 });
    workerLogger.error('boom failure', 'c4');

    expect(seen).toHaveLength(4);
    expect(getGlobalRecentLogs({ level: 'warn' }).map((e) => e.level)).toEqual(['warn', 'error']);
    expect(getGlobalRecentLogs({ service: 'api' })).toHaveLength(2);
    expect(getGlobalRecentLogs({ query: 'boom' })).toHaveLength(1);
    expect(getGlobalRecentLogs({ limit: 2 })).toHaveLength(2);

    const loginEntry = getGlobalRecentLogs({ query: 'user login' })[0];
    expect(JSON.stringify(loginEntry?.details ?? {})).not.toContain('sk-1234567890abcdef');

    unsubscribe();
    clearGlobalLogBuffer();
    expect(getGlobalRecentLogs()).toHaveLength(0);
  });
});

describe('createDebugRouter and /api/v1/debug RBAC', () => {
  beforeEach(() => {
    clearGlobalLogBuffer();
  });

  it('serializes log entries to json, ndjson, and txt', () => {
    const entries = [
      {
        timestamp: '2026-12-18T10:00:00.000Z',
        level: 'info' as const,
        service: 'ser-test',
        correlationId: 'cid-s',
        message: 'hello',
        durationMs: 12,
        details: { ok: true },
      },
    ];

    const jsonOut = serializeDebugLogs(entries, 'json');
    expect(jsonOut.contentType).toContain('application/json');
    expect(JSON.parse(jsonOut.body)).toHaveLength(1);

    const ndjsonOut = serializeDebugLogs(entries, 'ndjson');
    expect(ndjsonOut.contentType).toContain('application/x-ndjson');
    expect(ndjsonOut.body.split('\n')).toHaveLength(1);

    const txtOut = serializeDebugLogs(entries, 'txt');
    expect(txtOut.contentType).toContain('text/plain');
    expect(txtOut.body).toContain('hello (12ms)');
  });

  it('serves filtered logs, downloadable exports, clears buffer, and rejects invalid query params', async () => {
    const app = express();
    app.use('/api/v1/debug', createDebugRouter());
    const logger = new StructuredLogger('dbg-route');
    logger.info('alpha event', 'cid-a');
    logger.error('beta error', 'cid-b');

    const bad = await request(app).get('/api/v1/debug/logs?format=xml');
    expect(bad.status).toBe(400);

    const list = await request(app).get('/api/v1/debug/logs?level=error&service=dbg-route');
    expect(list.status).toBe(200);
    expect(list.body.count).toBe(1);
    expect(list.body.entries[0].message).toBe('beta error');

    const dlJson = await request(app).get('/api/v1/debug/logs?format=json');
    expect(dlJson.status).toBe(200);
    expect(dlJson.headers['x-content-type-options']).toBe('nosniff');
    expect(dlJson.headers['content-disposition']).toContain('polyglot-debug-logs.json');

    const dlTxt = await request(app).get('/api/v1/debug/logs?format=txt');
    expect(dlTxt.status).toBe(200);
    expect(dlTxt.headers['content-disposition']).toContain('polyglot-debug-logs.txt');

    const badStream = await request(app).get('/api/v1/debug/stream?level=verbose');
    expect(badStream.status).toBe(400);

    const cleared = await request(app).delete('/api/v1/debug/logs');
    expect(cleared.status).toBe(200);
    expect(cleared.body).toEqual({ ok: true, cleared: true });
    expect(getGlobalRecentLogs()).toHaveLength(0);
  });

  it('streams connected backlog, live logs, cleared control event, and enforces max concurrent clients', async () => {
    const app = express();
    app.use('/api/v1/debug', createDebugRouter());
    const server = app.listen(0);
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      server.close();
      throw new Error('Failed to bind ephemeral server port');
    }

    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const logger = new StructuredLogger('sse-test');
    logger.info('initial backlog entry', 'cid-0');

    const receivedChunks: string[] = [];
    const req = http.get(`${baseUrl}/api/v1/debug/stream?level=info&service=sse-test`);
    let resolved = false;

    await new Promise<void>((resolve, reject) => {
      req.on('error', (err) => {
        if (!resolved) reject(err);
      });
      req.on('response', (res) => {
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          receivedChunks.push(chunk);
          const joined = receivedChunks.join('');
          if (!resolved && joined.includes('event: cleared')) {
            resolved = true;
            req.destroy();
            resolve();
          }
        });
        setTimeout(() => {
          logger.debug('filtered out debug', 'cid-d');
          logger.warn('live warning entry', 'cid-1');
          const delReq = http.request(`${baseUrl}/api/v1/debug/logs`, { method: 'DELETE' });
          delReq.on('response', (delRes) => delRes.resume());
          delReq.on('error', () => undefined);
          delReq.end();
        }, 30);
      });
    });

    const combined = receivedChunks.join('');
    expect(combined).toContain('event: connected');
    expect(combined).toContain('initial backlog entry');
    expect(combined).toContain('event: log');
    expect(combined).toContain('live warning entry');
    expect(combined).not.toContain('filtered out debug');
    expect(combined).toContain('event: cleared');

    // Verify max client cap (10 concurrent streams -> 11th returns 429)
    const openReqs: http.ClientRequest[] = [];
    const openPromises: Promise<void>[] = [];
    for (let i = 0; i < 10; i++) {
      openPromises.push(
        new Promise<void>((resolve) => {
          const clientReq = http.get(`${baseUrl}/api/v1/debug/stream`, (res) => {
            res.once('data', () => resolve());
          });
          clientReq.on('error', () => resolve());
          openReqs.push(clientReq);
        }),
      );
    }
    await Promise.all(openPromises);

    const overflowStatus = await new Promise<number>((resolve, reject) => {
      const ov = http.get(`${baseUrl}/api/v1/debug/stream`, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      ov.on('error', reject);
    });
    expect(overflowStatus).toBe(429);

    for (const r of openReqs) r.destroy();
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('blocks unauthenticated and non-admin users on mounted /api/v1/debug routes', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-dbg-rbac-'));
    try {
      const persistence = new InMemoryPersistenceStore();
      const tokenVault = new TokenVault(path.join(tmpDir, 'tokens.json'));
      const userStore = new UserStore(path.join(tmpDir, 'users.json'));
      const app = createApp({ persistence, tokenVault, userStore });

      const admin = userStore.createUser({
        username: 'dbgadmin',
        displayName: 'Debug Admin',
        password: 'StrongAdminPassword!1',
        role: 'admin',
      });
      const viewer = userStore.createUser({
        username: 'dbgviewer',
        displayName: 'Debug Viewer',
        password: 'StrongViewerPassword!1',
        role: 'viewer',
      });
      const adminToken = tokenVault.createToken('admin-dbg', 'tok-admin-dbg', {
        userId: admin.id,
        role: 'admin',
        baseRole: 'admin',
      }).rawToken;
      const viewerToken = tokenVault.createToken('viewer-dbg', 'tok-viewer-dbg', {
        userId: viewer.id,
        role: 'viewer',
        baseRole: 'viewer',
      }).rawToken;

      const unauth = await request(app).get('/api/v1/debug/logs');
      expect(unauth.status).toBe(401);

      const forbidden = await request(app)
        .get('/api/v1/debug/logs')
        .set('Authorization', `Bearer ${viewerToken}`);
      expect(forbidden.status).toBe(403);

      const allowed = await request(app)
        .get('/api/v1/debug/logs')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(allowed.status).toBe(200);
      expect(allowed.body.ok).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
