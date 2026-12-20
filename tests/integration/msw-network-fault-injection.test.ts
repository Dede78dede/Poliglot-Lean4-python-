/**
 * Specialized Network Fault-Injection Suite (MSW v3)
 *
 * Verifies deterministic resilience of the browser API client against:
 * - 401 session expiration & in-memory token eviction
 * - 401 on public auth endpoints (must NOT wipe active token)
 * - 403 forbidden, 429 rate-limited, 500 internal error, 503 unavailable
 * - Malformed JSON error bodies
 * - Hard network disconnection errors
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import {
  authorizedFetch,
  fetchAuthStatus,
  fetchCurrentSession,
  getSessionBearerToken,
  registerUnauthorizedHandler,
  setSessionBearerToken,
} from '../../src/services/auth/api-client';

const ORIGIN = 'http://localhost:49999';
const server = setupServer();

describe('MSW network fault-injection suite', () => {
  let mswPatchedFetch: typeof globalThis.fetch;

  beforeAll(() => {
    server.listen({ onUnhandledRequest: 'error' });
    mswPatchedFetch = globalThis.fetch;
  });

  beforeEach(() => {
    setSessionBearerToken('session-secret-in-memory');
    // Resolve relative /api/* URLs against ORIGIN and delegate to MSW-patched fetch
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

  it('evicts in-memory bearer token and notifies listeners on protected 401', async () => {
    server.use(
      http.get(`${ORIGIN}/api/v1/auth/me`, () =>
        HttpResponse.json({ detail: 'Session expired' }, { status: 401 }),
      ),
    );

    const onUnauthorized = vi.fn();
    const unregister = registerUnauthorizedHandler(onUnauthorized);

    await expect(fetchCurrentSession()).rejects.toThrow('Session expired');
    expect(getSessionBearerToken()).toBeNull();
    expect(onUnauthorized).toHaveBeenCalledTimes(1);

    unregister();
  });

  it('preserves active token if a public auth status endpoint returns 401', async () => {
    server.use(
      http.get(`${ORIGIN}/api/v1/auth/status`, () =>
        HttpResponse.json({ title: 'Unauthorized probe' }, { status: 401 }),
      ),
    );

    await expect(fetchAuthStatus()).rejects.toThrow('Unauthorized probe');
    expect(getSessionBearerToken()).toBe('session-secret-in-memory');
  });

  it('surfaces structured error messages for 403, 429, 500, and 503 fault responses', async () => {
    const cases: Array<{ status: number; body: Record<string, string>; expected: string }> = [
      { status: 403, body: { detail: 'Admin required' }, expected: 'Admin required' },
      { status: 429, body: { message: 'Too many requests' }, expected: 'Too many requests' },
      { status: 500, body: { title: 'Internal failure' }, expected: 'Internal failure' },
      { status: 503, body: { detail: 'Runner unavailable' }, expected: 'Runner unavailable' },
    ];

    for (const c of cases) {
      server.use(
        http.get(`${ORIGIN}/api/v1/auth/me`, () =>
          HttpResponse.json(c.body, { status: c.status }),
        ),
      );
      await expect(fetchCurrentSession()).rejects.toThrow(c.expected);
    }
  });

  it('handles malformed non-JSON bodies and hard network errors gracefully', async () => {
    server.use(
      http.get(`${ORIGIN}/api/v1/auth/me`, () =>
        new HttpResponse('upstream gateway html error', {
          status: 502,
          headers: { 'Content-Type': 'text/plain' },
        }),
      ),
    );
    await expect(fetchCurrentSession()).rejects.toThrow('upstream gateway html error');

    server.use(http.get(`${ORIGIN}/api/v1/debug/logs`, () => HttpResponse.error()));
    await expect(authorizedFetch('/api/v1/debug/logs')).rejects.toThrow();
  });

  it('isolates exceptions thrown by unauthorized subscribers', async () => {
    server.use(
      http.get(`${ORIGIN}/api/v1/debug/logs`, () =>
        HttpResponse.json({ detail: 'Expired' }, { status: 401 }),
      ),
    );
    const badSub = registerUnauthorizedHandler(() => {
      throw new Error('broken listener');
    });
    const goodListener = vi.fn();
    const goodSub = registerUnauthorizedHandler(goodListener);

    const res = await authorizedFetch('/api/v1/debug/logs');
    expect(res.status).toBe(401);
    expect(goodListener).toHaveBeenCalledTimes(1);

    badSub();
    goodSub();
  });
});
