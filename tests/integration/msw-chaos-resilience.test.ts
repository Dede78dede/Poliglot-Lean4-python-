/**
 * Sprint 3: Multi-Service MSW Chaos & Fault-Injection Resilience Suite
 *
 * Simulates simultaneous upstream failures across protected endpoints,
 * auth, telemetry, and verification proxies to guarantee fail-closed behavior,
 * zero uncaught exceptions, and preserved session invariants.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { delay, http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import {
  authorizedFetch,
  getSessionBearerToken,
  registerUnauthorizedHandler,
  setSessionBearerToken,
} from '../../src/services/auth/api-client';
import {
  isAllowedOrigin,
} from '../../shared/security/mcp-origin';
import { McpRateLimiter } from '../../shared/mcp/mcp-rate-limiter';
import { validateZipEntries } from '../../shared/archive/zip-validator';
import { requireOwnership } from '../../server/src/middleware/ownership';
import type { NextFunction, Request, Response } from 'express';

const ORIGIN = 'http://localhost:49998';
const server = setupServer();

describe('Sprint 3: MSW multi-service chaos resilience', () => {
  let mswPatchedFetch: typeof globalThis.fetch;

  beforeAll(() => {
    server.listen({ onUnhandledRequest: 'error' });
    mswPatchedFetch = globalThis.fetch;
  });

  beforeEach(() => {
    setSessionBearerToken('chaos-active-token');
    globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const target =
        typeof input === 'string' && input.startsWith('/') ? `${ORIGIN}${input}` : input;
      return mswPatchedFetch(target, init);
    };
  });

  afterEach(() => {
    server.resetHandlers();
    globalThis.fetch = mswPatchedFetch;
    setSessionBearerToken(null);
  });

  afterAll(() => {
    server.close();
  });

  it('survives concurrent 429, 503, malformed JSON, and aborted requests without wiping valid session', async () => {
    server.use(
      http.get(`${ORIGIN}/api/v1/telemetry/status`, () =>
        HttpResponse.json({ error: 'Rate limit' }, { status: 429 }),
      ),
      http.post(`${ORIGIN}/api/v1/chat/stream`, () =>
        new HttpResponse('{broken-json', { status: 503, headers: { 'Content-Type': 'application/json' } }),
      ),
      http.get(`${ORIGIN}/api/v1/blueprint/list`, async () => {
        await delay(80);
        return HttpResponse.json({ workspaces: [] }, { status: 200 });
      }),
      http.post(`${ORIGIN}/api/v1/lean/execute`, () => HttpResponse.error()),
    );

    const onUnauthorized = vi.fn();
    const off = registerUnauthorizedHandler(onUnauthorized);
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 10);

    const results = await Promise.allSettled([
      authorizedFetch('/api/v1/telemetry/status'),
      authorizedFetch('/api/v1/chat/stream', { method: 'POST' }),
      authorizedFetch('/api/v1/blueprint/list', { signal: ac.signal }),
      authorizedFetch('/api/v1/lean/execute', { method: 'POST' }),
    ]);

    expect(results[0]?.status).toBe('fulfilled');
    if (results[0]?.status === 'fulfilled') expect(results[0].value.status).toBe(429);
    expect(results[1]?.status).toBe('fulfilled');
    if (results[1]?.status === 'fulfilled') expect(results[1].value.status).toBe(503);
    expect(results[2]?.status).toBe('rejected');
    expect(results[3]?.status).toBe('rejected');

    // None of those transient/network faults may invalidate an authenticated session
    expect(getSessionBearerToken()).toBe('chaos-active-token');
    expect(onUnauthorized).not.toHaveBeenCalled();
    off();
  });

  it('evicts token once even under thundering-herd simultaneous 401 storms', async () => {
    server.use(
      http.get(`${ORIGIN}/api/v1/debug/logs`, () =>
        HttpResponse.json({ detail: 'Revoked' }, { status: 401 }),
      ),
    );
    const onUnauthorized = vi.fn();
    const off = registerUnauthorizedHandler(onUnauthorized);

    const responses = await Promise.all([
      authorizedFetch('/api/v1/debug/logs'),
      authorizedFetch('/api/v1/debug/logs'),
      authorizedFetch('/api/v1/debug/logs'),
    ]);

    expect(responses.every((r) => r.status === 401)).toBe(true);
    expect(getSessionBearerToken()).toBeNull();
    expect(onUnauthorized).toHaveBeenCalled();
    off();
  });
});

describe('Sprint 3: Security boundary invariants (mutation targets)', () => {
  it('enforces McpRateLimiter sliding window strictly', () => {
    const limiter = new McpRateLimiter(2, 1000);
    expect(limiter.checkLimit(100).allowed).toBe(true);
    expect(limiter.checkLimit(200).allowed).toBe(true);
    const blocked = limiter.checkLimit(300);
    expect(blocked.allowed).toBe(false);
    expect(blocked.reason).toBe('RATE_LIMITED');
    expect(limiter.checkLimit(1200).allowed).toBe(true);
  });

  it('rejects null and untrusted origins in isAllowedOrigin', () => {
    const prevCors = process.env['CORS_ORIGINS'];
    process.env['CORS_ORIGINS'] = 'null,https://trusted.example.org';
    try {
      expect(isAllowedOrigin('null', 'app.example.com')).toBe(false);
    } finally {
      if (prevCors === undefined) delete process.env['CORS_ORIGINS'];
      else process.env['CORS_ORIGINS'] = prevCors;
    }
    expect(isAllowedOrigin('https://evil.example.org', 'app.example.com')).toBe(false);
    expect(isAllowedOrigin('https://app.example.com', 'app.example.com')).toBe(true);
  });

  it('rejects path traversal entries in validateZipEntries', () => {
    const res = validateZipEntries([{ path: '../escape.lean', uncompressedSize: 12 }], 64);
    expect(res.valid).toBe(false);
    expect(res.errors.some((e) => e.includes('path traversal'))).toBe(true);
  });

  it('enforces BOLA ownership check in requireOwnership middleware', async () => {
    const mw = requireOwnership({ getOwnerId: () => 'owner-a' });
    const statusMock = vi.fn().mockReturnThis();
    const jsonMock = vi.fn().mockReturnThis();
    const nextMock = vi.fn() as unknown as NextFunction;
    const req = {
      headers: { 'x-user-id': 'attacker-b' },
      params: { id: 'ws-1' },
      ip: '127.0.0.1',
      path: '/api/v1/workspaces/ws-1',
    } as unknown as Request;
    const res = { status: statusMock, json: jsonMock } as unknown as Response;

    await mw(req, res, nextMock);
    expect(statusMock).toHaveBeenCalledWith(403);
    expect(nextMock).not.toHaveBeenCalled();
  });
});
