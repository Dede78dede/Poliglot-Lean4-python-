import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ConfigRepository,
  PolyglotConfigExportSchema,
  ProviderConfigSchema,
} from '../../src/services/config/config-repository';
import { DefaultLeanBeamClient } from '../../shared/mcp/lean-beam-client';
import { featureFlagRegistry } from '../../shared/flags/feature-flag-registry';
import {
  BrowserOpfsAdapter,
  MemoryOpfsAdapter,
  extractLockfileManifest,
  invalidatePyodideCache,
  resolvePyodideIndexUrl,
} from '../../src/workers/pyodide-opfs-cache';
import { hasUnsafeRegexQuantifiers, safeTestRegExp } from '../../shared/utils/safe-regexp';
import { OPERATOR_HANDLERS } from '../../shared/when/when-operators';

describe('Sprint 5 branch closure — config, lean-beam, pyodide-opfs-cache', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe('ConfigRepository & schemas', () => {
    it('rejects every invalid ProviderConfig and PolyglotConfigExport field cleanly', () => {
      const valid = {
        providerId: 'custom',
        name: 'Custom',
        endpoint: 'https://example.org/v1',
        defaultModel: 'm1',
        rateLimitRpm: 10,
        priority: 1,
        secretRef: 'env:CUSTOM_KEY',
        enabled: true,
      };

      expect(ProviderConfigSchema.safeParse(null).success).toBe(false);
      expect(ProviderConfigSchema.safeParse({ ...valid, providerId: '' }).success).toBe(false);
      expect(ProviderConfigSchema.safeParse({ ...valid, name: '' }).success).toBe(false);
      expect(ProviderConfigSchema.safeParse({ ...valid, endpoint: 123 }).success).toBe(false);
      expect(ProviderConfigSchema.safeParse({ ...valid, endpoint: 'not-a-url' }).success).toBe(false);
      expect(ProviderConfigSchema.safeParse({ ...valid, defaultModel: '' }).success).toBe(false);
      expect(ProviderConfigSchema.safeParse({ ...valid, rateLimitRpm: -1 }).success).toBe(false);
      expect(ProviderConfigSchema.safeParse({ ...valid, priority: 0 }).success).toBe(false);
      expect(ProviderConfigSchema.safeParse({ ...valid, secretRef: 42 }).success).toBe(false);
      expect(ProviderConfigSchema.safeParse({ ...valid, enabled: 'yes' }).success).toBe(false);
      expect(ProviderConfigSchema.parse(valid).providerId).toBe('custom');
      expect(() => ProviderConfigSchema.parse({ ...valid, priority: 999 })).toThrow('priority invalid');

      const validExport = {
        version: '1.0.0',
        exportedAt: new Date().toISOString(),
        checksum: 'abc123',
        providers: [valid],
        resourceProfile: 'lite',
      };
      expect(PolyglotConfigExportSchema.safeParse(null).success).toBe(false);
      expect(PolyglotConfigExportSchema.safeParse({ ...validExport, version: '2.0.0' }).success).toBe(false);
      expect(PolyglotConfigExportSchema.safeParse({ ...validExport, checksum: 99 }).success).toBe(false);
      expect(PolyglotConfigExportSchema.safeParse({ ...validExport, resourceProfile: 'ultra' }).success).toBe(false);
      expect(PolyglotConfigExportSchema.safeParse({ ...validExport, providers: [null] }).success).toBe(false);
      expect(PolyglotConfigExportSchema.parse(validExport).checksum).toBe('abc123');
      expect(
        PolyglotConfigExportSchema.parse({
          version: '1.0.0',
          exportedAt: '2026-01-01T00:00:00Z',
          providers: [],
        }).resourceProfile,
      ).toBe('standard');
      expect(() => PolyglotConfigExportSchema.parse(null)).toThrow('Expected object');

      const repo = new ConfigRepository();
      repo.setConfig(valid);
      expect(repo.exportConfig('full').providers.some((p) => p.secretRef === 'env:CUSTOM_KEY')).toBe(true);
    });
  });

  describe('LeanBeamMcpClient validation & envelope parsing', () => {
    it('validates callTool arguments, optional fields, and malformed JSON-RPC envelopes', async () => {
      vi.spyOn(featureFlagRegistry, 'isEnabled').mockReturnValue(true);
      const client = new DefaultLeanBeamClient({ endpoint: 'http://localhost:9999/mcp' });

      // Missing required string/number arguments
      const missingStr = await client.callTool({ toolName: 'lean_run_at', arguments: {} });
      expect(missingStr.success).toBe(false);
      expect(missingStr.error).toBeDefined();

      const missingNum = await client.callTool({
        toolName: 'lean_run_at',
        arguments: { path: 'A.lean', version: 'bad' },
      });
      expect(missingNum.success).toBe(false);

      // Optional arguments forwarded cleanly
      const runAtSpy = vi.spyOn(client, 'runAt').mockResolvedValueOnce({
        valid: true,
        goalsBefore: [],
        goalsAfter: [],
        errors: [],
        durationMs: 1,
      });
      const ctrl = new AbortController();
      const okRunAt = await client.callTool({
        toolName: 'lean_run_at',
        arguments: {
          path: 'A.lean',
          version: 1,
          line: 1,
          character: 0,
          text: 'rfl',
          workspace: 'ws1',
          toolchain: 'v4.20.0',
          signal: ctrl.signal,
          timeoutMs: 2500,
          endpointOverride: 'http://localhost:8888/mcp',
        },
      });
      expect(okRunAt.success).toBe(true);
      expect(runAtSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          workspace: 'ws1',
          toolchain: 'v4.20.0',
          timeoutMs: 2500,
          endpointOverride: 'http://localhost:8888/mcp',
        }),
      );

      // runWith optional arguments
      const runWithSpy = vi.spyOn(client, 'runWith').mockResolvedValueOnce({
        valid: true,
        goalsBefore: [],
        goalsAfter: [],
        errors: [],
        durationMs: 1,
      });
      const okRunWith = await client.callTool({
        toolName: 'lean_run_with',
        arguments: {
          path: 'A.lean',
          handle: 'h1',
          text: 'simp',
          workspace: 'ws1',
          toolchain: 'v4.20.0',
          signal: ctrl.signal,
          timeoutMs: 1000,
          endpointOverride: 'http://localhost:8888/mcp',
        },
      });
      expect(okRunWith.success).toBe(true);
      expect(runWithSpy).toHaveBeenCalled();

      // Malformed JSON-RPC envelopes and payloads
      const badPayloads: unknown[] = [
        null,
        { jsonrpc: '1.0' },
        { jsonrpc: '2.0', id: {} },
        { jsonrpc: '2.0', error: 'bad-error' },
        { jsonrpc: '2.0', error: { code: 'x', message: 42 } },
        { jsonrpc: '2.0', result: null },
        { jsonrpc: '2.0', result: { valid: 'nope' } },
        { jsonrpc: '2.0', result: { valid: true, goalsBefore: [123] } },
        { jsonrpc: '2.0', result: { valid: true, handle: 42 } },
        { jsonrpc: '2.0', result: { valid: true, durationMs: -5 } },
        { jsonrpc: '2.0', result: { valid: true, speculativelyTested: 'yes' } },
      ];
      for (const body of badPayloads) {
        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })));
        await expect(
          client.runAt({ path: 'A.lean', version: 1, line: 1, character: 0, text: 'rfl' }),
        ).rejects.toThrow();
      }

      // Malformed todo items
      for (const todoResult of ['not-array', [null], [{ path: 12, line: 'x' }]]) {
        vi.stubGlobal(
          'fetch',
          vi.fn(async () => new Response(JSON.stringify({ jsonrpc: '2.0', result: todoResult }), { status: 200 })),
        );
        await expect(
          client.todo({ path: 'A.lean', version: 1, startLine: 0, startCharacter: 0, endLine: 1, endCharacter: 0 }),
        ).rejects.toThrow();
      }

      // Valid todo item with missing optional type/goal defaults
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          new Response(JSON.stringify({ jsonrpc: '2.0', result: [{ path: 'A.lean', line: 3 }] }), { status: 200 }),
        ),
      );
      const todos = await client.todo({
        path: 'A.lean',
        version: 1,
        startLine: 0,
        startCharacter: 0,
        endLine: 5,
        endCharacter: 0,
      });
      expect(todos[0]?.type).toBe('sorry');
      expect(todos[0]?.goal).toBe('');
    });
  });

  describe('pyodide-opfs-cache edge branches', () => {
    it('covers URL validation, lockfile parsing, MemoryOpfsAdapter & BrowserOpfsAdapter fallbacks', async () => {
      expect(() => resolvePyodideIndexUrl('ftp://bad.example.org/')).toThrow('Unsafe');
      expect(resolvePyodideIndexUrl('https://mirror.example.org/pyodide')).toBe(
        'https://mirror.example.org/pyodide/',
      );
      expect(resolvePyodideIndexUrl('/local-pyodide/')).toBe('/local-pyodide/');
      expect(extractLockfileManifest(null)).toEqual({});
      expect(
        extractLockfileManifest({
          packages: {
            bad: null,
            noHash: { file_name: 'a.whl' },
            good: { file_name: 'b.whl', sha256: 'ABCD' },
          },
        }),
      ).toEqual({ 'b.whl': 'abcd' });

      const mem = new MemoryOpfsAdapter();
      await mem.writeFile('a.whl', new Uint8Array([1, 2]), 'v1');
      await mem.writeFile('b.whl', new Uint8Array([3, 4]), 'v2');
      await mem.invalidateVersion('v1');
      expect(await mem.readFile('a.whl', 'v1')).toBeNull();
      expect(await mem.readFile('b.whl', 'v2')).not.toBeNull();

      // BrowserOpfsAdapter with minimal handles (no sync handle, no getFile, no removeEntry)
      vi.stubGlobal('navigator', {
        storage: {
          getDirectory: async () => ({
            getDirectoryHandle: async () => ({
              getFileHandle: async () => ({}),
            }),
          }),
        },
      });
      const browser = new BrowserOpfsAdapter();
      expect(await browser.readFile('x.whl', 'v1')).toBeNull();
      await expect(browser.writeFile('x.whl', new Uint8Array([1]), 'v1')).resolves.toBeUndefined();
      await expect(browser.deleteFile('x.whl', 'v1')).resolves.toBeUndefined();
      await expect(browser.invalidateVersion('v1')).resolves.toBeUndefined();

      // invalidatePyodideCache without global caches
      vi.stubGlobal('caches', undefined);
      await expect(invalidatePyodideCache('v0', mem)).resolves.toBeUndefined();
    });
  });

  describe('safe-regexp & when-operators edge branches', () => {
    it('covers nested group quantifiers, safeTestRegExp rejection, and nullish match operands', () => {
      expect(safeTestRegExp('[unclosed', 'abc')).toBe(false);
      expect(safeTestRegExp('abc', 'abcdef')).toBe(true);
      expect(hasUnsafeRegexQuantifiers('((a)+)+')).toBe(true);
      expect(hasUnsafeRegexQuantifiers('((a+))')).toBe(false);
      expect(hasUnsafeRegexQuantifiers('((a))+')).toBe(false);
      expect(hasUnsafeRegexQuantifiers('(foo)+')).toBe(false);

      const matchOp = OPERATOR_HANDLERS.get('=~')!;
      expect(matchOp(null as never, null as never)).toBe(true);
      expect(matchOp('abc', '/abc/')).toBe(true);
      expect(matchOp('abc', '//')).toBe(true);
    });
  });
});
