import http from 'node:http';
import { describe, it, expect, vi, afterEach } from 'vitest';
import fc from 'fast-check';
import { z } from 'zod';
import {
  randomHex,
  randomId,
  randomInt,
  randomPick,
  randomTokenSegment,
} from '../../shared/utils/csprng';
import {
  deepCloneValue,
  parseJsonWithSchema,
  safeParseJson,
} from '../../shared/utils/json';
import {
  BoundedTtlMap,
  createTimeoutAbort,
} from '../../shared/utils/lifecycle';
import { AI_PROVIDERS } from '../../src/services/ai/ai-provider-registry';
import { PROVIDER_CAPABILITIES_MAP } from '../../src/services/ai/providers/provider-capabilities';
import { HttpCacheService } from '../../src/services/storage/http-cache';
import { StructuredLogger } from '../../shared/logging/logger';
import { BlueprintRelay } from '../../server/src/services/collaboration/blueprint-relay';
import { WorkspaceStore } from '../../server/src/services/collaboration/workspace-store';
import { evaluateFormalVerification } from '../../server/src/services/verification-formula';
import { sha256HexSync } from '../../shared/crypto/sha256';
import { WebSocket } from 'ws';

describe('shared/utils/csprng (unit + property)', () => {
  it('generates lowercase hex strings of exact byte length * 2', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 32 }), (byteLen) => {
        const hex = randomHex(byteLen);
        expect(hex).toMatch(/^[0-9a-f]+$/);
        expect(hex.length).toBe(byteLen * 2);
      }),
      { numRuns: 40 },
    );
  });

  it('generates token segments and prefixed IDs with CSPRNG entropy', () => {
    const seg = randomTokenSegment(8);
    expect(seg).toMatch(/^[0-9a-f]{16}$/);

    const id1 = randomId('req', 4);
    const id2 = randomId('   ', 4);
    expect(id1.startsWith('req-')).toBe(true);
    expect(id2.startsWith('id-')).toBe(true);
    expect(id1).not.toBe(id2);
  });

  it('generates bounded uniform integers in [0, maxExclusive)', () => {
    expect(randomInt(0)).toBe(0);
    expect(randomInt(1)).toBe(0);
    fc.assert(
      fc.property(fc.integer({ min: 2, max: 1000 }), (limit) => {
        const value = randomInt(limit);
        expect(Number.isInteger(value)).toBe(true);
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThan(limit);
      }),
      { numRuns: 50 },
    );
  });

  it('picks undefined on empty arrays and an element otherwise', () => {
    expect(randomPick([])).toBeUndefined();
    const choices = ['a', 'b', 'c'] as const;
    const picked = randomPick(choices);
    expect(choices).toContain(picked);
  });

  it('fails closed when WebCrypto getRandomValues is unavailable', () => {
    const original = globalThis.crypto;
    vi.stubGlobal('crypto', undefined);
    try {
      expect(() => randomHex(4)).toThrow(/CSPRNG_UNAVAILABLE/);
    } finally {
      vi.stubGlobal('crypto', original);
    }
  });
});

describe('shared/utils/json (unit + property)', () => {
  it('round-trips arbitrary JSON values safely via safeParseJson and deepCloneValue', () => {
    fc.assert(
      fc.property(
        fc.dictionary(fc.string({ minLength: 1, maxLength: 12 }), fc.oneof(fc.string(), fc.integer(), fc.boolean())),
        (obj) => {
          const serialized = JSON.stringify(obj);
          const parsed = safeParseJson(serialized);
          expect(parsed.ok).toBe(true);
          if (parsed.ok) {
            expect(parsed.value).toEqual(obj);
          }
          const cloned = deepCloneValue(obj);
          expect(cloned).toEqual(obj);
          expect(cloned).not.toBe(obj);
        },
      ),
      { numRuns: 40 },
    );
  });

  it('preserves Date, Map, and Set on deepCloneValue', () => {
    const source = {
      at: new Date('2026-01-01T00:00:00.000Z'),
      tags: new Set(['lean', 'python']),
      meta: new Map([['k', 42]]),
    };
    const cloned = deepCloneValue(source);
    expect(cloned.at).toBeInstanceOf(Date);
    expect(cloned.at.toISOString()).toBe('2026-01-01T00:00:00.000Z');
    expect(cloned.tags.has('lean')).toBe(true);
    expect(cloned.meta.get('k')).toBe(42);
    cloned.tags.add('extra');
    expect(source.tags.has('extra')).toBe(false);
  });

  it('returns structured errors on invalid JSON or schema mismatch', () => {
    const schema = z.object({ count: z.number().int().min(1) });
    expect(safeParseJson('{bad json').ok).toBe(false);
    expect(parseJsonWithSchema('{bad', schema).ok).toBe(false);
    const mismatch = parseJsonWithSchema('{"count":0}', schema);
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) {
      expect(mismatch.error).toContain('count');
    }
    const valid = parseJsonWithSchema('{"count":5}', schema);
    expect(valid).toEqual({ ok: true, value: { count: 5 } });
  });
});

describe('shared/utils/lifecycle (unit + property)', () => {
  it('enforces maxEntries bound and LRU eviction order', () => {
    let clock = 1000;
    const map = new BoundedTtlMap<string, number>({
      maxEntries: 3,
      defaultTtlMs: 5000,
      now: () => clock,
    });

    map.set('a', 1);
    map.set('b', 2);
    map.set('c', 3);
    // Refresh 'a' so 'b' becomes oldest
    expect(map.get('a')).toBe(1);
    map.set('d', 4);

    expect(map.get('b')).toBeUndefined();
    expect(map.get('a')).toBe(1);
    expect(map.get('c')).toBe(3);
    expect(map.get('d')).toBe(4);
    expect(map.size).toBe(3);

    // Advance past TTL
    clock += 6000;
    expect(map.get('a')).toBeUndefined();
    expect(map.pruneExpired()).toBe(2);
    expect(map.size).toBe(0);

    map.set('x', 99);
    expect(map.delete('x')).toBe(true);
    map.set('y', 100);
    map.clear();
    expect(map.size).toBe(0);
  });

  it('maintains capacity invariant under arbitrary sequences of set/get/delete', () => {
    const maxEntries = 5;
    let clock = 0;
    const map = new BoundedTtlMap<string, number>({
      maxEntries,
      defaultTtlMs: 100,
      now: () => clock,
    });

    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            op: fc.constantFrom<'set' | 'get' | 'del' | 'tick'>('set', 'get', 'del', 'tick'),
            key: fc.constantFrom('k1', 'k2', 'k3', 'k4', 'k5', 'k6', 'k7'),
            val: fc.integer({ min: 0, max: 100 }),
          }),
          { minLength: 1, maxLength: 60 },
        ),
        (ops) => {
          for (const step of ops) {
            if (step.op === 'set') map.set(step.key, step.val);
            else if (step.op === 'get') map.get(step.key);
            else if (step.op === 'del') map.delete(step.key);
            else clock += 50;
            expect(map.size).toBeLessThanOrEqual(maxEntries);
          }
        },
      ),
      { numRuns: 30 },
    );
  });

  it('aborts after timeout and supports clean cancellation', async () => {
    const early = createTimeoutAbort(500);
    expect(early.signal.aborted).toBe(false);
    early.clear();
    expect(early.signal.aborted).toBe(false);

    const short = createTimeoutAbort(15);
    await new Promise<void>((resolve) => setTimeout(resolve, 35));
    expect(short.signal.aborted).toBe(true);
    short.clear();
  });
});

describe('Registries, Logger, SHA-256, and HttpCacheService invariants', () => {
  it('maps every AI_PROVIDERS descriptor strictly to PROVIDER_CAPABILITIES_MAP', () => {
    expect(AI_PROVIDERS.length).toBe(Object.keys(PROVIDER_CAPABILITIES_MAP).length);
    for (const provider of AI_PROVIDERS) {
      expect(provider.capabilities).toBe(PROVIDER_CAPABILITIES_MAP[provider.id]);
      expect(provider.capabilities.maxTools).toBeGreaterThanOrEqual(0);
    }
  });

  it('generates valid W3C traceparent components and rejects zero trace IDs', () => {
    const traceId = StructuredLogger.generateTraceId();
    const spanId = StructuredLogger.generateSpanId();
    expect(traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(spanId).toMatch(/^[0-9a-f]{16}$/);
    expect(StructuredLogger.parseTraceParent(`00-${traceId}-${spanId}-01`)).toEqual({
      traceId,
      spanId,
      traceFlags: 1,
    });
    expect(
      StructuredLogger.parseTraceParent('00-00000000000000000000000000000000-0000000000000001-01'),
    ).toBeUndefined();
    expect(StructuredLogger.parseTraceParent('invalid')).toBeUndefined();
  });

  it('matches known FIPS 180-4 SHA-256 test vector', () => {
    expect(sha256HexSync('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it('bounds HttpCacheService memoryStore and respects HTTP semantics', async () => {
    const cache = new HttpCacheService('test-1.0', 60_000, 2);
    expect(await cache.set('/a', { v: 1 }, 200)).toBe(true);
    expect(await cache.set('/b', { v: 2 }, 200)).toBe(true);
    expect(await cache.set('/c', { v: 3 }, 200)).toBe(true);
    // '/a' evicted by maxEntries=2
    expect(await cache.get('/a')).toBeNull();
    expect(await cache.get('/b')).toEqual({ v: 2 });
    expect(await cache.get('/c')).toEqual({ v: 3 });

    // Rules: never cache POST, >=400, or no-store
    expect(await cache.set('/mut', { x: 1 }, 200, undefined, undefined, 'POST')).toBe(false);
    expect(await cache.set('/err', { x: 1 }, 500)).toBe(false);
    expect(await cache.set('/ns', { x: 1 }, 200, { 'Cache-Control': 'no-store' })).toBe(false);

    await cache.invalidateVersion('test-1.0');
    expect(await cache.get('/b')).toBeNull();
    await cache.invalidateAll();
  });

  it('enforces the 5-term verification formula invariants', () => {
    const okCode = 'theorem demo : 1 + 1 = 2 := by rfl';
    expect(
      evaluateFormalVerification({
        codeOrFiles: okCode,
        stdout: '',
        stderr: '',
        exitCode: 0,
        simulated: true,
      }).verified,
    ).toBe(false);
    expect(
      evaluateFormalVerification({
        codeOrFiles: 'def pure_val : Nat := 1',
        stdout: '',
        stderr: '',
        exitCode: 0,
        simulated: false,
      }).verified,
    ).toBe(false);
    expect(
      evaluateFormalVerification({
        codeOrFiles: okCode,
        stdout: "warning: declaration uses 'sorry'",
        stderr: '',
        exitCode: 0,
        simulated: false,
      }).verified,
    ).toBe(false);
    expect(
      evaluateFormalVerification({
        codeOrFiles: okCode,
        stdout: '',
        stderr: '',
        exitCode: 0,
        simulated: false,
      }).verified,
    ).toBe(true);
  });
});

describe('BlueprintRelay hardening (origin, schema validation, dispose)', () => {
  let server: http.Server | null = null;
  let relay: BlueprintRelay | null = null;

  afterEach(async () => {
    relay?.dispose();
    relay = null;
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = null;
    }
  });

  it('rejects cross-origin upgrades, rejects malformed payloads, and disposes cleanly', async () => {
    server = http.createServer();
    relay = new BlueprintRelay(server, new WorkspaceStore());
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Expected ephemeral TCP port');

    // 1. Disallowed origin must fail handshake with 403
    const rejected = await new Promise<boolean>((resolve) => {
      const badWs = new WebSocket(`ws://127.0.0.1:${addr.port}/ws/collaboration`, {
        headers: { Origin: 'https://evil.example.invalid' },
      });
      badWs.on('unexpected-response', (_req, res) => {
        resolve(res.statusCode === 403);
        badWs.terminate();
      });
      badWs.on('open', () => {
        badWs.close();
        resolve(false);
      });
      badWs.on('error', () => {
        // Handshake error handled via unexpected-response
      });
    });
    expect(rejected).toBe(true);

    // 2. Valid local client sending malformed JSON receives MALFORMED_MESSAGE
    const errorReply = await new Promise<string>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${addr.port}/ws/collaboration`);
      ws.on('open', () => {
        ws.send('{not valid json');
      });
      ws.on('message', (data) => {
        const parsed = JSON.parse(data.toString()) as { error?: string };
        ws.close();
        resolve(parsed.error ?? '');
      });
      ws.on('error', reject);
    });
    expect(errorReply).toBe('MALFORMED_MESSAGE');

    // 3. Dispose is idempotent
    relay.dispose();
    relay.close();
  });
});
