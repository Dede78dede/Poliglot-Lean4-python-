/**
 * Wave 4 Gap Closure — Bucket B (src/ Services, Workers, Stores & Adapters)
 *
 * Comprehensive coverage across LP2Adapter, ChatStore, LeanBeamClient,
 * Tier5ColdStorage, SettingsStore, HocuspocusServer, GitHubProvider,
 * PyodideWorker, YjsRuntime, LocalFileSystemProvider, WorkspaceArchiveService,
 * TreeThinkProvider, McpServer, KeybindingResolver, BlueprintWorkspaceClient,
 * JsonSchemaExporter, RoCrate, CodeMeta, HttpCache, ActivityBarStore, OtelBackend,
 * StreamableHttp, MathesisProvider, Tier1AstCache, ContextKeyService, Tier5Lifecycle,
 * PreviewService, ApprovalFlowMapper, VirtualTools, ContextUpdaters, EvidenceTimeline,
 * TokenVaults, ConfigManager, AutoformalizationRouter, PypiSnapshotRegistry,
 * Executors, SemanticSearchRegistry, MCP Gateways, and LSpecCiTemplateGenerator.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as encoding from 'lib0/encoding';
import * as fflate from 'fflate';
import { z } from 'zod';

import { featureFlagRegistry } from '../../shared/flags/feature-flag-registry';
import { BridgeError } from '../../shared/errors/bridge-error';
import { LP2Adapter } from '../../src/services/translation/lp2-adapter';
import { ChatStore } from '../../src/services/chat/chat-store';
import {
  DefaultLeanBeamClient,
  toLeanBeamProofOutcome,
  ALL_LEAN_BEAM_TOOLS,
} from '../../src/services/mcp/lean-beam-client';
import {
  Tier5ColdStorage,
  computeCanonicalProjectHash,
} from '../../src/services/memory/tier5-cold-storage';
import {
  SettingsStore,
  DEFAULT_SETTINGS,
  applyThemeToDocument,
  syncFlagsToRegistry,
} from '../../src/services/settings/settings-store';
import { HocuspocusServer } from '../../server/src/services/collaboration/hocuspocus-server';
import { GitHubProvider } from '../../src/services/storage/github-provider';
import { startLiveYjsSession } from '../../src/services/collaboration/yjs-runtime';
import { LocalFileSystemProvider } from '../../src/services/storage/local-fs-provider';
import {
  WorkspaceArchiveService,
  exportWorkspace,
  inspectArchive,
  restoreWorkspace,
} from '../../server/src/services/workspace/workspace-archive-service';
import { TreeThinkProvider } from '../../src/services/proof/treethink/treethink-provider';
import { FULL_MCP_SERVER_TOOLS, registerFullMcpServerTools } from '../../server/src/services/mcp/mcp-server';
import { KeybindingResolver } from '../../src/services/navigation/keybinding-resolver';
import { commandRegistry } from '../../src/services/navigation/command-registry';
import { registerDefaultCommands } from '../../src/services/navigation/default-commands';
import { contextKeyService, ContextKeyService } from '../../src/services/navigation/context-key-service';
import { BlueprintWorkspaceClient } from '../../src/services/collaboration/blueprint-workspace-client';
import {
  convertZodToJsonSchema,
  exportJsonSchema,
  exportAllBoundarySchemas,
} from '../../src/services/contracts/json-schema-exporter';
import { roCrateService } from '../../src/services/document/ro-crate';
import { codeMetaService } from '../../src/services/document/codemeta';
import { HttpCacheService } from '../../src/services/storage/http-cache';
import { ActivityBarStore } from '../../src/services/shell/activity-bar-store';
import { BackendOtelEngine } from '../../src/services/telemetry/otel-backend';
import {
  StreamableHttpRateLimiter,
  StreamableHttpServerHandler,
} from '../../server/src/services/mcp/streamable-http';
import { MathesisProvider } from '../../src/services/formalization/mathesis-provider';
import { Tier1AstCache } from '../../src/services/memory/tier1-ast-cache';
import { evaluateSessionLifecycle } from '../../src/services/memory/tier5-lifecycle';
import { previewService } from '../../src/services/files/preview-service';
import { archiveService } from '../../src/services/files/archive-service';
import { approvalFlowMapper } from '../../src/services/mcp/approval-flow-mapper';
import { VIRTUAL_TOOL_DEFINITIONS } from '../../src/services/mcp/virtual-tools';
import { contextUpdaters } from '../../src/services/context/context-updaters';
import { EvidenceTimelineService } from '../../src/services/femev/evidence-timeline';
import { TokenVault as AuthTokenVault } from '../../server/src/services/auth/token-vault';
import { TokenVault as StorageTokenVault } from '../../src/services/storage/webcrypto-keystore';
import { ConfigManager } from '../../src/services/config/config-manager';
import { AutoformalizationRouter } from '../../src/services/formalization/autoformalization-router';
import { localSnapshotRegistry } from '../../src/services/discovery/pypi-snapshot-registry';
import { executePython } from '../../src/services/python-executor';
import { executeCode } from '../../src/services/execution-orchestrator';
import { executeLean } from '../../src/services/lean-executor';
import { routeDataType, DATA_TYPES } from '../../src/services/memory/MemoryTierRouter';
import { SemanticSearchRegistry } from '../../src/services/search/semantic-search-provider';
import { AgentgatewayAdapter } from '../../src/services/mcp/gateway/agentgateway-adapter';
import { LiteLlmGatewayAdapter } from '../../src/services/mcp/gateway/litellm-adapter';
import { McpClientRegistry } from '../../src/services/mcp/mcp-client-registry';
import { lspecCiTemplateGenerator, validateYamlSyntax } from '../../server/src/services/lean-tooling/lspec-ci-template-generator';
import { computeSha256 } from '../../src/services/storage/hash-utils';

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    clear: () => map.clear(),
  };
}

function createFakeIndexedDb(initialRecords: Record<string, Record<string, unknown[]>> = {}) {
  const stores = new Map<string, Map<string, unknown[]>>();
  for (const [dbName, obj] of Object.entries(initialRecords)) {
    const m = new Map<string, unknown[]>();
    for (const [storeName, arr] of Object.entries(obj)) m.set(storeName, [...arr]);
    stores.set(dbName, m);
  }

  return {
    open: (dbName: string) => {
      if (!stores.has(dbName)) stores.set(dbName, new Map());
      const dbStores = stores.get(dbName)!;
      const req: Record<string, any> = {
        result: {
          objectStoreNames: {
            contains: (name: string) => dbStores.has(name),
          },
          createObjectStore: (name: string) => {
            if (!dbStores.has(name)) dbStores.set(name, []);
            return {};
          },
          transaction: (storeName: string) => ({
            objectStore: () => {
              if (!dbStores.has(storeName)) dbStores.set(storeName, []);
              const arr = dbStores.get(storeName)!;
              return {
                put: (val: unknown) => {
                  arr.push(val);
                  const r: Record<string, any> = { result: val };
                  queueMicrotask(() => r.onsuccess?.({ target: r }));
                  return r;
                },
                get: (key: string) => {
                  const found = arr.find((item: any) => item?.sha256 === key || item?.id === key);
                  const r: Record<string, any> = { result: found };
                  queueMicrotask(() => r.onsuccess?.({ target: r }));
                  return r;
                },
                getAll: () => {
                  const r: Record<string, any> = { result: [...arr] };
                  queueMicrotask(() => r.onsuccess?.({ target: r }));
                  return r;
                },
              };
            },
          }),
        },
      };
      queueMicrotask(() => {
        req.onupgradeneeded?.({ target: req });
        req.onsuccess?.({ target: req });
      });
      return req;
    },
  };
}

const tempDirs: string[] = [];
function makeTmpDir(prefix = 'polyglot-b-'): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(d);
  return d;
}

describe('Wave 4 Bucket B: src Services, Workers & Stores Coverage', () => {
  const prevLp2 = featureFlagRegistry.isEnabled('ENABLE_LP2');
  const prevBeam = featureFlagRegistry.isEnabled('ENABLE_LEAN_BEAM');
  const prevYjs = featureFlagRegistry.isEnabled('ENABLE_YJS_COLLABORATION');
  const prevTree = featureFlagRegistry.isEnabled('ENABLE_TREETHINK');
  const prevMathesis = featureFlagRegistry.isEnabled('ENABLE_MATHESIS');
  const prevOtel = featureFlagRegistry.isEnabled('ENABLE_OTEL_NODE');
  const prevPasta = featureFlagRegistry.isEnabled('ENABLE_PASTALEAN');

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    featureFlagRegistry.set('ENABLE_LP2', prevLp2);
    featureFlagRegistry.set('ENABLE_LEAN_BEAM', prevBeam);
    featureFlagRegistry.set('ENABLE_YJS_COLLABORATION', prevYjs);
    featureFlagRegistry.set('ENABLE_TREETHINK', prevTree);
    featureFlagRegistry.set('ENABLE_MATHESIS', prevMathesis);
    featureFlagRegistry.set('ENABLE_OTEL_NODE', prevOtel);
    featureFlagRegistry.set('ENABLE_PASTALEAN', prevPasta);
    delete process.env.LEAN_BEAM_MCP_URL;
    delete process.env.LEAN_TREETHINK_ENDPOINT;
    delete process.env.MATHESIS_ENDPOINT;
    delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    delete process.env.ENABLE_OTEL_NODE;
    delete process.env.ENABLE_TOOL_SEARCH;
    delete process.env.POLYGLOT_COLLAB_TOKENS;
    delete process.env.POLYGLOT_BOOTSTRAP_TOKEN;

    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('1. LP2Adapter handles pyToLean, leanToPy, expressions, types, and unsupported diagnostics', async () => {
    const adapter = new LP2Adapter();
    featureFlagRegistry.set('ENABLE_LP2', false);
    expect(adapter.isEnabled()).toBe(false);
    await expect(adapter.pyToLean('x = 1')).rejects.toThrow(/LP2_DISABLED/);
    await expect(adapter.leanToPy('def x : Int := 1')).rejects.toThrow(/LP2_DISABLED/);

    featureFlagRegistry.set('ENABLE_LP2', true);
    const pyCode = [
      '# comment',
      'import math',
      'from os import path',
      '',
      'def classify(n: int, items: list[str], untyped) -> bool:',
      '    flag: bool = True and not False or (1 <= 2 and 3 >= 2 and 4 != 5 and 6 == 6)',
      '    val: int = 10 // 2 + 3 * -1',
      '    msg = f"hi {n}"',
      '    while n > 0:',
      '        pass',
      '    for k in items:',
      '        pass',
      '    items.append("x")',
      '    items[0] = "y"',
      '    comp = [x for x in items]',
      '    yield n',
      '    if n > 10:',
      '        return True',
      '    elif n == 0:',
      '        return False',
      '    else:',
      '        return True if flag else False',
      '',
      'def inline_fn(a: float) -> str: return "ok"',
      'def void_fn() -> None:',
      '    return',
      'class Helper:',
      '    pass',
      'top_level_expr(1, 2)',
    ].join('\n');

    const leanRes = await adapter.pyToLean(pyCode);
    expect(leanRes.source).toBe('lp2');
    expect(leanRes.requiresFidelityCheck).toBe(true);
    expect(leanRes.translated).toContain('def classify (n : Int) (items : List String) (untyped : Int) : Bool :=');
    expect(leanRes.translated).toContain('let flag : Bool :=');
    expect(leanRes.translated).toContain('def inline_fn (a : Float) : String :=');
    expect(leanRes.translated).toContain('()');
    expect(leanRes.unsupportedConstructs).toEqual(
      expect.arrayContaining([
        'dynamic_import',
        'while_loop',
        'for_loop',
        'in_place_mutation',
        'comprehension',
        'f_string',
        'generator_yield',
        'class_definition',
      ]),
    );

    const leanCode = [
      '-- header',
      'theorem bad : 1 = 1 := by rfl',
      'def fib (n : Nat) (xs : List String) (flag : Bool) : Int :=',
      '  let acc : Int := if n <= 1 && !flag || (add 1 2) = 3 then -1 else 10 // 2',
      '  acc',
      'def inline_id (x : CustomType) : CustomType := x',
      'standalone_call 5',
    ].join('\n');

    const pyRes = await adapter.leanToPy(leanCode);
    expect(pyRes.source).toBe('lp2');
    expect(pyRes.translated).toContain('def fib(n: int, xs: list[str], flag: bool) -> int:');
    expect(pyRes.translated).toContain('if ');
    expect(pyRes.translated).toContain('def inline_id(x: CustomType) -> CustomType:');
    expect(pyRes.unsupportedConstructs).toContain('lean_proof_or_monadic_construct');
  });

  it('2. ChatStore manages sessions, slash commands, streaming, diffs, and IDB/localStorage persistence', async () => {
    const ls = createMemoryStorage();
    const idb = createFakeIndexedDb();
    vi.stubGlobal('localStorage', ls);
    vi.stubGlobal('indexedDB', idb);

    ls.setItem('polyglot.chat.sessions', 'invalid-json');
    const store = new ChatStore();
    const s1 = store.getActiveSession()!;
    expect(s1).toBeTruthy();

    const s2 = store.createNewSession('Second', 'no-ai', 'local');
    store.setAutonomousMode(s2.id, true);
    await store.sendMessage('hello local', [], { path: 'Main.lean', content: 'def a := 1' });
    expect(store.getActiveSession()!.messages.at(-1)!.content).toContain('Deterministic Local Heuristic');

    // Autonomous cap checks
    s2.toolCallsCount = 50;
    await store.sendMessage('hit tool limit');
    expect(store.getSnapshot().error).toContain('maximum allowed tool calls');
    s2.toolCallsCount = 0;
    s2.fileEditsCount = 10;
    await store.sendMessage('hit file edit limit');
    expect(store.getSnapshot().error).toContain('maximum allowed file edits');
    s2.fileEditsCount = 0;

    // Slash commands
    await store.sendMessage('/probe simp', [], { path: 'Main.lean', content: 'def a := 1' });
    await store.sendMessage('/prove n + 0 = n', [], { path: 'Main.lean', content: 'def a := 1' });
    const proveMsg = store.getActiveSession()!.messages.at(-1)!;
    expect(proveMsg.proposedDiff).toBeTruthy();
    const appliedFiles: string[] = [];
    expect(store.applyDiff(proveMsg.id, (p) => appliedFiles.push(p))).toBe(true);
    expect(appliedFiles).toEqual(['Main.lean']);

    await store.sendMessage('/prove second diff', [], { path: 'Main.lean', content: 'def a := 1' });
    const rejectMsg = store.getActiveSession()!.messages.at(-1)!;
    store.rejectDiff(rejectMsg.id);
    expect(rejectMsg.proposedDiff).toBeUndefined();

    await store.sendMessage('/formalize All primes > 2 are odd');
    await store.sendMessage('/search Nat.Prime');
    await store.sendMessage('/blueprint');
    await store.sendMessage('/skill lean-prover');
    await store.sendMessage('/archive');
    await store.sendMessage('/help');
    await store.sendMessage('/does-not-exist');

    // Fetch streaming conversation branch
    store.setProviderAndModel(s2.id, 'gemini', 'gemini-2.5-flash');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/v1/chat/completions') {
          const stream = new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('Streamed reply chunk'));
              controller.close();
            },
          });
          return new Response(stream, { status: 200 });
        }
        return new Response(JSON.stringify({ message: 'probe error' }), { status: 500 });
      }),
    );
    vi.stubGlobal('window', { fetch: globalThis.fetch });
    await store.sendMessage('stream test');
    expect(store.getActiveSession()!.messages.at(-1)!.content).toBe('Streamed reply chunk');

    await store.sendMessage('/probe omega');
    expect(store.getActiveSession()!.messages.at(-1)!.content).toContain('Speculative probe failed');

    // Non-ok response and network throw fallback branches
    vi.stubGlobal('fetch', vi.fn(async () => new Response('fail', { status: 502 })));
    await store.sendMessage('fallback non-ok');
    expect(store.getActiveSession()!.messages.at(-1)!.content).toContain('all local solvers are synchronized');

    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    await store.sendMessage('fallback throw');
    expect(store.getActiveSession()!.messages.at(-1)!.content).toContain('I analyzed your request');

    expect(store.exportSessionJson(s2.id)).toContain(s2.id);
    expect(() => store.exportSessionJson('missing')).toThrow();

    store.selectSession(s1.id);
    store.stopGeneration();
    store.deleteSession(s2.id);
    store.deleteSession(s1.id);
    expect(store.getActiveSession()).toBeTruthy();

    // Verify localStorage restore works on fresh instance
    const storeRestored = new ChatStore();
    expect(storeRestored.getSnapshot().sessions.length).toBeGreaterThan(0);
  });

  it('3. DefaultLeanBeamClient handles RPC, LRU workspaces, handles, toolchains, errors & ProofOutcome', async () => {
    featureFlagRegistry.set('ENABLE_LEAN_BEAM', true);
    const client = new DefaultLeanBeamClient({ available: true, endpoint: 'http://beam.local/mcp' });
    expect(await client.isAvailable()).toBe(true);
    expect(client.listTools().length).toBe(ALL_LEAN_BEAM_TOOLS.length);
    expect(await client.listMcpTools()).toHaveLength(ALL_LEAN_BEAM_TOOLS.length);
    expect(client.getTool('lean_run_at')?.name).toBe('lean_run_at');

    const unsub = client.subscribe(() => {});
    await client.connect();
    expect(client.isConnected()).toBe(true);
    expect(client.getSnapshot().isConnected).toBe(true);

    // Unsupported toolchain
    expect(() => client.checkToolchainQualification('v4.1.0-bad')).toThrow(BridgeError);

    // LRU workspaces > 3
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}'));
        const toolName = body.params?.name;
        if (toolName === 'lean_todo') {
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: body.id,
              result: { structuredContent: [{ path: 'Main.lean', line: 5, type: 'sorry', goal: 'True' }] },
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    valid: true,
                    goalsBefore: ['⊢ True'],
                    goalsAfter: [],
                    errors: [],
                    handle: 'h-1',
                  }),
                },
              ],
            },
          }),
          { status: 200 },
        );
      }),
    );

    await client.runAt({ path: 'Main.lean', version: 1, line: 1, character: 0, text: 'rfl', workspace: 'ws1' });
    await client.runAtHandle({ path: 'Main.lean', version: 1, line: 1, character: 0, text: 'rfl', workspace: 'ws2' });
    await client.runWith({ path: 'Main.lean', handle: 'h-1', text: 'simp', workspace: 'ws3' });
    await client.runWithLinear({ path: 'Main.lean', handle: 'h-1', text: 'omega', workspace: 'ws4' });
    expect(client.getActiveWorkspaces()).toEqual(['ws2', 'ws3', 'ws4']);

    const todos = await client.todo({
      path: 'Main.lean',
      version: 1,
      startLine: 1,
      startCharacter: 0,
      endLine: 10,
      endCharacter: 0,
    });
    expect(todos).toHaveLength(1);

    expect((await client.callTool({ toolName: 'lean_run_at', arguments: { path: 'Main.lean', version: 1, line: 1, character: 0, text: 'rfl' } })).success).toBe(true);
    expect((await client.callTool({ toolName: 'lean_run_at_handle', arguments: { path: 'Main.lean', version: 1, line: 1, character: 0, text: 'rfl' } })).success).toBe(true);
    expect((await client.callTool({ toolName: 'lean_run_with', arguments: { path: 'Main.lean', handle: 'h-1', text: 'rfl' } })).success).toBe(true);
    expect((await client.callTool({ toolName: 'lean_run_with_linear', arguments: { path: 'Main.lean', handle: 'h-1', text: 'rfl' } })).success).toBe(true);
    expect((await client.callTool({ toolName: 'lean_todo', arguments: { path: 'Main.lean', version: 1, startLine: 1, startCharacter: 0, endLine: 2, endCharacter: 0 } })).success).toBe(true);
    expect((await client.callTool({ toolName: 'ctx_overview', arguments: {} })).success).toBe(true);

    // ProofOutcome conversion (valid + sorry failure)
    expect(toLeanBeamProofOutcome({ valid: true, goalsBefore: [], goalsAfter: [], errors: [], durationMs: 5 }).syntaxValid).toBe(true);
    expect(toLeanBeamProofOutcome({ valid: false, goalsBefore: [], goalsAfter: [], errors: ['declaration uses sorry'], durationMs: 5 }).sorryFree).toBe(false);

    // JSON-RPC error / HTTP 500 / malformed schema / aborted signal branches
    vi.stubGlobal('fetch', vi.fn(async () => new Response('bad', { status: 502 })));
    const errRes = await client.callTool({ toolName: 'lean_run_at', arguments: { path: 'Main.lean', version: 1, line: 1, character: 0, text: 'rfl' } });
    expect(errRes.success).toBe(false);

    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message: 'boom' } }), { status: 200 })));
    await expect(client.runAt({ path: 'Main.lean', version: 1, line: 1, character: 0, text: 'rfl' })).rejects.toThrow(BridgeError);

    const ac = new AbortController();
    ac.abort();
    await expect(client.runAt({ path: 'Main.lean', version: 1, line: 1, character: 0, text: 'rfl', signal: ac.signal })).rejects.toThrow(/SPECULATIVE_BEAM_TIMEOUT/);

    await client.disconnect();
    client.setAvailable(false);
    client.setEndpoint('');
    expect(client.getEndpoint()).toBe('');
    await expect(client.connect()).rejects.toThrow(BridgeError);
    unsub();
  });

  it('4. Tier5ColdStorage deduplicates archives, restores languages, and calculates stats', async () => {
    vi.stubGlobal('indexedDB', createFakeIndexedDb());
    const storage = new Tier5ColdStorage();

    const files = [
      { path: 'Main.lean', content: 'def x := 1\r\n', language: 'lean4' as const, isDirty: false },
      { path: 'script.py', content: 'print(1)\n', language: 'python' as const, isDirty: false },
      { path: 'README.md', content: '# Hi\n', language: 'markdown' as const, isDirty: false },
      { path: 'meta.json', content: '{}', language: 'json' as const, isDirty: false },
      { path: 'lakefile.toml', content: 'name = "p"', language: 'toml' as const, isDirty: false },
      { path: 'notes.txt', content: 'ok', language: 'text' as const, isDirty: false },
    ];
    const hash1 = await computeCanonicalProjectHash(files);
    const hash2 = await computeCanonicalProjectHash([...files].reverse());
    expect(hash1).toBe(hash2);

    const project = {
      id: 'proj-cold-1',
      name: 'ColdProj',
      type: 'mixed' as const,
      files,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      isPinned: true,
    };

    const meta1 = await storage.archiveProject(project);
    expect(meta1.isDeduplicated).toBe(false);
    expect(meta1.bytesStored).toBeGreaterThan(0);

    const meta2 = await storage.archiveProject({ ...project, id: 'proj-cold-2' });
    expect(meta2.isDeduplicated).toBe(true);
    expect(meta2.bytesStored).toBe(0);

    const restoredById = await storage.restoreProject(meta1.id);
    expect(restoredById.files.map((f) => f.language)).toEqual(
      expect.arrayContaining(['lean4', 'python', 'markdown', 'json', 'toml', 'text']),
    );
    const restoredBySha = await storage.restoreProject(meta1.contentSha256);
    expect(restoredBySha.name).toBe('ColdProj');

    const stats = await storage.getStats();
    expect(stats.snapshotCount).toBe(2);
    expect(stats.uniqueHashesCount).toBe(1);
    expect(stats.deduplicatedSavingsBytes).toBeGreaterThan(0);

    await expect(storage.restoreProject('missing-id')).rejects.toThrow(/not found/);
  });

  it('5. SettingsStore handles updates, undo toast, reset sections, import/export & themes', async () => {
    const ls = createMemoryStorage();
    vi.stubGlobal('localStorage', ls);
    vi.stubGlobal('indexedDB', createFakeIndexedDb());
    const addedClasses = new Set<string>();
    const rootEl = {
      dataset: {} as Record<string, string>,
      classList: {
        add: (c: string) => addedClasses.add(c),
        remove: (c: string) => addedClasses.delete(c),
      },
    };
    vi.stubGlobal('document', { documentElement: rootEl });
    vi.stubGlobal('window', {
      matchMedia: () => ({ matches: false }),
    });

    const store = new SettingsStore();
    store.openModal('appearance');
    expect(store.getSnapshot().isModalOpen).toBe(true);
    store.setCategory('editor');
    store.setSearchQuery('font');
    store.closeModal();

    store.updateSettings('editor', { fontSize: 18 }, 'Font size 18');
    expect(store.getSnapshot().settings.editor.fontSize).toBe(18);
    expect(store.getSnapshot().undoAvailable).toBe(true);
    expect(store.undoLastChange()).toBe(true);
    expect(store.getSnapshot().settings.editor.fontSize).toBe(14);
    expect(store.undoLastChange()).toBe(false);

    store.updateSettings('appearance', { theme: 'system' });
    expect(rootEl.dataset.theme).toBe('light');
    applyThemeToDocument('high-contrast');
    expect(addedClasses.has('dark')).toBe(true);

    store.updateSettings('flags', { ENABLE_LP2: true });
    syncFlagsToRegistry({ UNKNOWN_FLAG_IGNORED: true });

    // Exercise resetSectionToDefaults for all sections
    for (const cat of ['editor', 'appearance', 'runtime', 'mcp', 'chat', 'privacy', 'advanced'] as const) {
      store.resetSectionToDefaults(cat);
    }
    store.updateProviderCredential('gemini', 'test-key-1234', 'passphrase-1');
    store.resetAllToDefaults();
    expect(store.getSnapshot().settings.providers.gemini.apiKey).toBe('••••••••');

    const exported = store.exportJson();
    expect(store.importJson(exported).success).toBe(true);
    expect(store.importJson('{invalid').success).toBe(false);
    store.applyServerSettings({ ...DEFAULT_SETTINGS });
  });

  it('6. HocuspocusServer & startLiveYjsSession perform real Yjs WebSocket sync, compaction, rate-limit & auth', async () => {
    featureFlagRegistry.set('ENABLE_YJS_COLLABORATION', false);
    const serverDisabled = new HocuspocusServer();
    expect(() => serverDisabled.checkEnabled()).toThrow(BridgeError);
    await expect(serverDisabled.authenticateTicket('t', 'http://localhost:3000', 'Main.lean')).rejects.toThrow(BridgeError);

    featureFlagRegistry.set('ENABLE_YJS_COLLABORATION', true);
    const wsDir = makeTmpDir('hocuspocus-');
    const hp = new HocuspocusServer({
      validTokens: ['tok-secret'],
      allowedOrigins: ['http://localhost:3000'],
    });

    const tGood = await hp.issueTicket({ tenantId: 'default', userId: 'w4-u1', role: 'collaborator', room: 'Main.lean' });
    expect((await hp.authenticateTicket(tGood.ticket, '', 'Main.lean')).success).toBe(false);
    expect((await hp.authenticateTicket(tGood.ticket, 'http://evil.local', 'Main.lean')).success).toBe(false);
    expect((await hp.authenticateTicket('bad-tok', 'http://localhost:3000', 'Main.lean')).success).toBe(false);
    expect((await hp.authenticateTicket(tGood.ticket, 'http://localhost:3000', 'Main.lean')).success).toBe(true);

    expect(() => hp.assertSafeDocId(wsDir, '../escape')).toThrow(BridgeError);
    expect(() => hp.assertSafeDocId(wsDir, '')).toThrow(BridgeError);

    // Apply updates past compaction threshold (50) and reload on fresh server instance
    for (let i = 0; i < 51; i++) {
      hp.applyUpdate(wsDir, 'Main.lean', { text: `v${i}\n`, insertAt: 0, deleteCount: i > 0 ? 3 : 0 });
    }
    hp.updatePeerCursor(wsDir, 'Main.lean', 'peer-1', 'Alice', { line: 2, ch: 4 });
    hp.removePeer(wsDir, 'Main.lean', 'peer-1');
    const persistedDoc = hp.getYDoc(wsDir, 'Main.lean');
    expect(persistedDoc.toString().length).toBeGreaterThan(0);

    const hpReloaded = new HocuspocusServer({
      validTokens: ['tok-secret'],
      allowedOrigins: ['http://localhost:3000'],
    });
    expect(hpReloaded.getOrCreateDocument(wsDir, 'Main.lean').content.length).toBeGreaterThan(0);

    // Real WebSocket server + client sync via startLiveYjsSession
    const httpServer = http.createServer();
    const wss = hpReloaded.attachUpgradeHandler(httpServer, { workspacePath: wsDir });
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
    const port = (httpServer.address() as { port: number }).port;

    // 403 rejected origin upgrade test (valid ticket + evil Origin)
    const badOriginTicket = await hpReloaded.issueTicket({
      tenantId: 'default',
      userId: 'w4-u2',
      role: 'collaborator',
      room: 'Main.lean',
    });
    await new Promise<void>((resolve) => {
      const badWs = new WebSocket(
        `ws://127.0.0.1:${port}/collab?room=Main.lean&ticket=${encodeURIComponent(badOriginTicket.ticket)}`,
        { origin: 'http://evil.local' },
      );
      badWs.on('error', () => resolve());
      badWs.on('unexpected-response', (_req, res) => {
        expect(res.statusCode).toBe(403);
        resolve();
      });
    });

    // Valid WebSocket client via real ws + Yjs protocol
    vi.stubGlobal('WebSocket', class extends WebSocket {
      constructor(url: string) {
        super(url, { origin: 'http://localhost:3000' });
      }
    });

    const liveTicket = await hpReloaded.issueTicket({
      tenantId: 'default',
      userId: 'w4-live',
      role: 'collaborator',
      room: 'Live.lean',
    });
    const remoteUpdates: string[] = [];
    const statuses: string[] = [];
    const session = await startLiveYjsSession({
      wsBaseUrl: `ws://127.0.0.1:${port}/collab`,
      roomId: 'Live.lean',
      ticket: liveTicket.ticket,
      userName: 'Researcher',
      initialText: 'theorem t : True := trivial',
      onRemoteText: (t) => remoteUpdates.push(t),
      onStatusChange: (s) => statuses.push(s),
    });

    await new Promise((r) => setTimeout(r, 80));
    session.applyLocalText('theorem t2 : True := trivial');
    await new Promise((r) => setTimeout(r, 80));
    expect(hpReloaded.getOrCreateDocument(wsDir, 'Live.lean').content).toContain('t2');
    expect(statuses).toContain('connected');

    session.disconnect();
    session.destroy();
    wss.close();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  });

  it('7. GitHubProvider handles Device Flow, retries, pullProject, commitAndPush, conflict branch & sync status', async () => {
    const provider = new GitHubProvider();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.includes('/device/code')) {
          return new Response(
            JSON.stringify({
              device_code: 'dc-1',
              user_code: 'ABCD-EFGH',
              verification_uri: 'https://github.com/login/device',
              expires_in: 900,
              interval: 5,
            }),
            { status: 200 },
          );
        }
        if (url.includes('/device/token')) {
          return new Response(
            JSON.stringify({ access_token: 'ghu_abc', token_type: 'bearer', scope: 'repo' }),
            { status: 200 },
          );
        }
        if (url.endsWith('/user')) {
          return new Response(JSON.stringify({ login: 'octocat', name: 'Octo', avatar_url: 'https://a/b.png' }), { status: 200 });
        }
        if (url.includes('/user/repos') && (!init?.method || init.method === 'GET')) {
          return new Response(
            JSON.stringify([{ id: 1, name: 'poly', full_name: 'octo/poly', default_branch: 'main', private: false, html_url: 'https://gh/p' }]),
            { status: 200 },
          );
        }
        if (url.includes('/user/repos') && init?.method === 'POST') {
          return new Response(
            JSON.stringify({ id: 2, name: 'newrepo', full_name: 'octo/newrepo', default_branch: 'main', private: true, html_url: 'https://gh/n' }),
            { status: 201 },
          );
        }
        if (url.includes('/branches')) {
          return new Response(JSON.stringify([{ name: 'main' }]), { status: 200 });
        }
        if (url.includes('/git/trees/')) {
          return new Response(
            JSON.stringify({
              sha: 'tree-sha-1',
              truncated: false,
              tree: [
                { path: 'Main.lean', mode: '100644', type: 'blob', sha: 'blob-1' },
                { path: 'run.py', mode: '100644', type: 'blob', sha: 'blob-2' },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.includes('/git/blobs/') && (!init?.method || init.method === 'GET')) {
          const isPy = url.endsWith('blob-2');
          const content = Buffer.from(isPy ? 'print(1)' : 'def x := 1', 'utf8').toString('base64');
          return new Response(JSON.stringify({ content, encoding: 'base64' }), { status: 200 });
        }
        if (url.includes('/git/ref/heads/main')) {
          return new Response(JSON.stringify({ object: { sha: 'head-1' } }), { status: 200 });
        }
        if (url.includes('/git/ref/heads/sync-conflict')) {
          return new Response('Not found', { status: 404 });
        }
        if (url.includes('/git/commits/head-1')) {
          return new Response(JSON.stringify({ tree: { sha: 'base-tree-1' } }), { status: 200 });
        }
        if (url.includes('/git/blobs') && init?.method === 'POST') {
          return new Response(JSON.stringify({ sha: 'new-blob-sha' }), { status: 201 });
        }
        if (url.includes('/git/trees') && init?.method === 'POST') {
          return new Response(JSON.stringify({ sha: 'new-tree-sha' }), { status: 201 });
        }
        if (url.includes('/git/commits') && init?.method === 'POST') {
          return new Response(JSON.stringify({ sha: 'new-commit-sha' }), { status: 201 });
        }
        return new Response(JSON.stringify({ object: { sha: 'new-commit-sha' } }), { status: 200 });
      }),
    );

    expect((await provider.initiateDeviceFlow()).success).toBe(true);
    expect((await provider.pollDeviceToken('dc-1')).success).toBe(true);
    expect((await provider.getUserProfile('tok')).success).toBe(true);
    expect((await provider.listRepositories('tok')).success).toBe(true);
    expect((await provider.createRepository('newrepo', true, 'tok')).success).toBe(true);
    expect((await provider.listBranches('octo', 'poly', 'tok')).success).toBe(true);

    const pulled = await provider.pullProject('octo', 'poly', 'main', 'tok');
    expect(pulled.success).toBe(true);
    if (pulled.success) {
      expect(pulled.data.type).toBe('mixed');
      const syncConflict = await provider.checkSyncStatus(pulled.data, 'octo', 'poly', 'main', 'tok', 'old-sha');
      expect(syncConflict.status).toBe('conflict');
      const syncSame = await provider.checkSyncStatus(
        { ...pulled.data, files: [...pulled.data.files, { path: 'extra.md', content: 'x', language: 'markdown', isDirty: true }] },
        'octo',
        'poly',
        'main',
        'tok',
        'tree-sha-1',
      );
      expect(syncSame.status).toBe('uncommitted');
    }

    const push = await provider.commitAndPush(
      'octo',
      'poly',
      'main',
      { message: 'sync', files: [{ path: 'Main.lean', content: 'def x := 2' }] },
      'tok',
    );
    expect(push.success).toBe(true);

    const conflictPush = await provider.createConflictBranch(
      'octo',
      'poly',
      'main',
      { message: 'conflict branch', files: [{ path: 'Main.lean', content: 'def x := 3' }] },
      'tok',
    );
    expect(conflictPush.success).toBe(true);

    // Error status handling (401, 403 non-exhausted)
    vi.stubGlobal('fetch', vi.fn(async () => new Response('unauthorized', { status: 401 })));
    expect((await provider.request('/user', 'bad', {}, 0)).success).toBe(false);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('forbidden', { status: 403, headers: { 'x-ratelimit-remaining': '5' } })));
    expect((await provider.request('/user', 'bad', {}, 0)).success).toBe(false);
  });

  it('8. LocalFileSystemProvider handles folder selection, permissions, scan, save & sync status', async () => {
    const fsProv = new LocalFileSystemProvider();
    expect(LocalFileSystemProvider.isSupported()).toBe(false);
    expect((await fsProv.promptSelectDirectory()).success).toBe(false);
    expect((await fsProv.readProjectFromDirectory()).success).toBe(false);
    expect((await fsProv.checkSyncStatus({ id: '1', name: 'p', type: 'lean4', files: [], createdAt: '', updatedAt: '' })).status).toBe('disconnected');

    const written: Record<string, string> = {};
    const mockDirHandle: any = {
      name: 'MyWorkspace',
      queryPermission: async () => 'granted',
      values: async function* () {
        yield { kind: 'directory', name: '.git' };
        yield {
          kind: 'file',
          name: 'Main.lean',
          getFile: async () => ({ size: 20, text: async () => 'def main := 1' }),
        };
        yield {
          kind: 'file',
          name: 'app.py',
          getFile: async () => ({ size: 12, text: async () => 'print(1)' }),
        };
      },
      getDirectoryHandle: async () => mockDirHandle,
      getFileHandle: async (fileName: string) => ({
        createWritable: async () => ({
          write: async (c: string) => {
            written[fileName] = c;
          },
          close: async () => {},
        }),
      }),
    };

    vi.stubGlobal('window', {
      showDirectoryPicker: async () => mockDirHandle,
    });
    expect(LocalFileSystemProvider.isSupported()).toBe(true);
    const sel = await fsProv.promptSelectDirectory();
    expect(sel.success).toBe(true);
    expect(fsProv.hasDirectoryHandle()).toBe(true);
    expect(fsProv.getDirectoryName()).toBe('MyWorkspace');

    const readRes = await fsProv.readProjectFromDirectory();
    expect(readRes.success).toBe(true);
    if (readRes.success) {
      expect(readRes.data.type).toBe('mixed');
      const saveRes = await fsProv.saveProject({
        ...readRes.data,
        files: [...readRes.data.files, { path: 'src/helper.py', content: 'x=2', language: 'python', isDirty: true }],
      });
      expect(saveRes.success).toBe(true);
      expect(written['helper.py']).toBe('x=2');

      const synced = await fsProv.checkSyncStatus({
        ...readRes.data,
        files: [...readRes.data.files, { path: 'src/helper.py', content: 'x=2', language: 'python', isDirty: false }],
      });
      expect(synced.status).toBe('synced');

      const dirty = await fsProv.checkSyncStatus({
        ...readRes.data,
        files: [{ path: 'Main.lean', content: 'modified', language: 'lean4', isDirty: true }],
      });
      expect(dirty.status).toBe('uncommitted');
    }

    fsProv.disconnect();
    expect(fsProv.hasDirectoryHandle()).toBe(false);
  });

  it('9. WorkspaceArchiveService & standalone helpers export, inspect & restore safely', async () => {
    const svc = new WorkspaceArchiveService();
    const rootDir = makeTmpDir('ws-arch-');
    const srcDir = path.join(rootDir, 'src');
    const destDir = path.join(rootDir, 'dest');
    fs.mkdirSync(srcDir, { recursive: true });
    fs.writeFileSync(path.join(srcDir, 'Main.lean'), 'def x := 1\n', 'utf8');

    const archiveBuf = await exportWorkspace({
      sourceDirectory: srcDir,
      workspaceId: 'ws-test',
      name: 'TestWS',
      leanToolchain: 'v4.35.0-rc4',
    });
    const inspected = await inspectArchive(archiveBuf);
    expect(inspected.valid).toBe(true);
    expect(inspected.files.length).toBeGreaterThan(0);

    // Dry run then live restore
    const dryRes = svc.restoreWorkspace({ dryRun: true }, archiveBuf, rootDir);
    expect(dryRes.dryRun).toBe(true);
    expect(dryRes.applied).toBe(false);

    const liveRes = svc.restoreWorkspace({ dryRun: false, targetWorkspaceId: 'restored-ws' }, archiveBuf, rootDir);
    expect(liveRes.applied).toBe(true);
    expect(liveRes.restoredFilesCount).toBeGreaterThan(0);

    // Conflict policy rename
    const renameRes = svc.restoreWorkspace(
      { dryRun: false, targetWorkspaceId: 'restored-ws', conflictPolicy: 'rename' },
      archiveBuf,
      rootDir,
    );
    expect(renameRes.conflicts.length).toBeGreaterThan(0);

    // Conflict fail policy
    expect(() =>
      svc.restoreWorkspace({ dryRun: false, targetWorkspaceId: 'restored-ws', conflictPolicy: 'fail' }, archiveBuf, rootDir),
    ).toThrow(BridgeError);

    // Standalone restoreWorkspace
    const saDry = await restoreWorkspace(archiveBuf, { destinationDirectory: destDir, dryRun: true });
    expect(saDry.dryRun).toBe(true);
    const saLive = await restoreWorkspace(archiveBuf, { destinationDirectory: destDir, dryRun: false });
    expect(saLive.restoredFiles?.length).toBeGreaterThan(0);

    // Corrupt / schema too new checks
    const futureZip = fflate.zipSync({
      'manifest.json': fflate.strToU8(JSON.stringify({ schemaVersion: '99.0.0', workspaceId: 'x', files: [] })),
      SHA256SUMS: fflate.strToU8(''),
    });
    expect(svc.inspectArchive(futureZip).valid).toBe(false);
    expect(() => svc.restoreWorkspace({ dryRun: true }, futureZip, rootDir)).toThrow(BridgeError);
  });

  it('10. TreeThinkProvider & MathesisProvider execute search/formalization with fail-closed validation', async () => {
    featureFlagRegistry.set('ENABLE_TREETHINK', true);
    const tree = new TreeThinkProvider();
    await expect(tree.treeSearch({ goal: 'True' })).rejects.toThrow(BridgeError);

    const mctsRes = await tree.treeSearch({
      goal: '⊢ 1 + 1 = 2',
      method: 'mcts',
      maxDepth: 3,
      stepEvaluator: async ({ depth }) =>
        depth === 0
          ? [{ tactic: 'intro', score: 0.9, closed: false, subgoals: ['⊢ 2 = 2'] }]
          : [{ tactic: 'rfl', score: 1.0, closed: true }],
    });
    expect(mctsRes.status).toBe('candidate_found');
    expect(mctsRes.certified).toBe(false);

    const beamExhausted = await tree.treeSearch({
      goal: '⊢ False',
      method: 'beam',
      beamWidth: 1,
      maxNodes: 2,
      maxDepth: 2,
      stepEvaluator: async () => [
        { tactic: 't1', score: 0.5, closed: false, subgoals: ['g1'] },
        { tactic: 't2', score: 0.7, closed: false, subgoals: ['g2'] },
      ],
    });
    expect(beamExhausted.status).toBe('search_exhausted');

    // HTTP TreeThink branch
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ candidates: [{ tactic: 'omega', score: 0.99, closed: true }] }), { status: 200 }),
      ),
    );
    const httpTreeRes = await tree.treeSearch({
      goal: '⊢ a + 0 = a',
      endpointOverride: 'http://treethink.local/expand',
    });
    expect(httpTreeRes.candidateClosed).toBe(true);

    // MathesisProvider
    featureFlagRegistry.set('ENABLE_MATHESIS', true);
    const mathesis = new MathesisProvider();
    expect(mathesis.evaluateCandidateWithLeanScorer('theorem sum_comm : a + b = b + a := by rfl', 'prove sum commutativity')).toBeGreaterThan(0.7);
    expect(mathesis.evaluateCandidateWithLeanScorer('', 'x')).toBe(0);

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            candidates: [{ declarationName: 'thm_1', leanCode: 'theorem thm_1 : True := trivial', leanScorerScore: 0.92 }],
          }),
          { status: 200 },
        ),
      ),
    );
    const mRes = await mathesis.formalize({
      naturalLanguagePrompt: 'True is trivial',
      endpointOverride: 'http://mathesis.local/formalize',
    });
    expect(mRes.accepted).toBe(true);
    expect(mRes.leanScorerScore).toBe(0.92);
  });

  it('11. McpServer, VirtualTools, ApprovalFlowMapper, StreamableHttp & Gateways enforce 2-phase commit & protocol', async () => {
    registerFullMcpServerTools();
    expect(FULL_MCP_SERVER_TOOLS.length).toBeGreaterThanOrEqual(11);

    const listTool = FULL_MCP_SERVER_TOOLS.find((t) => t.name === 'polyglot_list_commands')!;
    expect((await listTool.handler({ category: 'File' })).success).toBe(true);

    const ctxTool = FULL_MCP_SERVER_TOOLS.find((t) => t.name === 'polyglot_get_context_keys')!;
    expect((await ctxTool.handler({ keys: ['leanFile'] })).success).toBe(true);

    const searchTool = FULL_MCP_SERVER_TOOLS.find((t) => t.name === 'polyglot_search_workspace')!;
    expect((await searchTool.handler({ query: '   ' })).success).toBe(false);
    expect((await searchTool.handler({ query: 'theorem' })).success).toBe(true);

    const autoTool = FULL_MCP_SERVER_TOOLS.find((t) => t.name === 'polyglot_apply_autocorrect')!;
    const p1 = await autoTool.handler({ filePath: 'a.py', code: 'import os, sys' });
    expect(p1.requiresConfirmation).toBe(true);
    const p2 = await autoTool.handler({ filePath: 'a.py', code: 'import os, sys', confirmationToken: p1.proposalToken });
    expect(p2.success).toBe(false);
    expect((p2.data as { committed?: boolean } | undefined)?.committed).toBe(false);
    expect((await autoTool.handler({ filePath: 'a.py', code: '', confirmationToken: 'expired' })).success).toBe(false);

    const proveTool = FULL_MCP_SERVER_TOOLS.find((t) => t.name === 'polyglot_propose_proof')!;
    const pp1 = await proveTool.handler({ theoremName: 't1', goal: 'True' });
    expect(pp1.requiresConfirmation).toBe(true);
    const pp2 = await proveTool.handler({ theoremName: 't1', goal: 'True', confirmationToken: pp1.proposalToken });
    expect(pp2.success).toBe(true);

    // Virtual tools
    const vSearch = VIRTUAL_TOOL_DEFINITIONS.find((t) => t.name === 'polyglot_search_tools')!;
    expect((await vSearch.handler({ query: 'proof' })).success).toBe(true);
    const vDesc = VIRTUAL_TOOL_DEFINITIONS.find((t) => t.name === 'polyglot_describe_tool')!;
    expect((await vDesc.handler({ name: 'polyglot_list_commands' })).success).toBe(true);
    expect((await vDesc.handler({ name: 'nope' })).success).toBe(false);
    const vInvoke = VIRTUAL_TOOL_DEFINITIONS.find((t) => t.name === 'polyglot_invoke_tool')!;
    expect((await vInvoke.handler({ name: 'polyglot_apply_autocorrect', arguments: {} })).requiresConfirmation).toBe(true);
    expect((await vInvoke.handler({ name: 'polyglot_list_commands', arguments: {} })).success).toBe(true);

    // Approval flow mapper
    for (const p of ['openai', 'deepseek', 'gemini', 'unknown-provider']) {
      const req = approvalFlowMapper.formatApprovalRequest(p, {
        proposalToken: 'tok-1',
        toolName: 't',
        target: 'a.lean',
        diffOrProof: 'rfl',
        createdAt: Date.now(),
      });
      expect(req).toBeTruthy();
    }
    expect(approvalFlowMapper.verifyApprovalResponse('openai', { approve: true, proposalToken: 'tok-1' }, 'tok-1')).toBe(true);
    expect(approvalFlowMapper.verifyApprovalResponse('deepseek', { confirmed: true, proposalToken: 'tok-1' }, 'tok-1')).toBe(true);
    expect(approvalFlowMapper.verifyApprovalResponse('gemini', { proposalToken: 'tok-1' }, 'tok-1')).toBe(true);
    expect(approvalFlowMapper.verifyApprovalResponse('gemini', null, 'tok-1')).toBe(false);

    // StreamableHttpRateLimiter & Handler
    const limiter = new StreamableHttpRateLimiter();
    expect(limiter.checkLimit().allowed).toBe(true);
    limiter.reset();

    const handler = new StreamableHttpServerHandler('mcp-secret');
    expect((await handler.handleRequest({ method: 'GET', path: '/mcp', headers: {}, body: {} })).status).toBe(405);
    expect((await handler.handleRequest({ method: 'DELETE', path: '/mcp', headers: {}, body: {} })).status).toBe(405);
    expect((await handler.handleRequest({ method: 'POST', path: '/mcp', headers: {}, body: {} })).status).toBe(401);

    const authHeaders = {
      authorization: 'Bearer mcp-secret',
      'Mcp-Method': 'server/discover',
    };
    expect((await handler.handleRequest({ method: 'POST', path: '/mcp/discover', headers: authHeaders, body: {} })).status).toBe(200);
    expect((await handler.handleRequest({ method: 'POST', path: '/mcp', headers: authHeaders, body: {} })).status).toBe(200);
    process.env.ENABLE_TOOL_SEARCH = 'true';
    expect((await handler.handleRequest({ method: 'POST', path: '/mcp', headers: { authorization: 'Bearer mcp-secret', 'Mcp-Method': 'tools/list' }, body: {} })).status).toBe(200);
    expect((await handler.handleRequest({ method: 'POST', path: '/mcp', headers: { authorization: 'Bearer mcp-secret', 'Mcp-Method': 'tools/call', 'Mcp-Name': 'polyglot_search_tools' }, body: { params: { arguments: { query: 'mathlib' } } } })).status).toBe(200);
    expect((await handler.handleRequest({ method: 'POST', path: '/mcp', headers: { authorization: 'Bearer mcp-secret', 'Mcp-Method': 'tools/call', 'Mcp-Name': 'missing' }, body: {} })).status).toBe(404);
    expect((await handler.handleRequest({ method: 'POST', path: '/mcp', headers: { authorization: 'Bearer mcp-secret', 'Mcp-Method': 'resources/list' }, body: {} })).status).toBe(200);
    expect((await handler.handleRequest({ method: 'POST', path: '/mcp', headers: { authorization: 'Bearer mcp-secret', 'Mcp-Method': 'prompts/list' }, body: {} })).status).toBe(200);
    expect((await handler.handleRequest({ method: 'POST', path: '/mcp', headers: { authorization: 'Bearer mcp-secret', 'Mcp-Method': 'subscriptions/listen' }, body: {} })).status).toBe(200);
    expect((await handler.handleRequest({ method: 'POST', path: '/mcp', headers: { authorization: 'Bearer mcp-secret', 'Mcp-Method': 'unknown/x' }, body: {} })).status).toBe(400);

    // Gateways fail-closed & success
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/health')) return new Response('ok', { status: 200 });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }));
    const ag = new AgentgatewayAdapter('http://ag.local');
    expect((await ag.forwardRequest({ providerId: 'openai', body: {} })).status).toBe(200);
    const ll = new LiteLlmGatewayAdapter('http://ll.local');
    expect((await ll.forwardRequest({ providerId: 'deepseek', body: {} })).status).toBe(200);

    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('down'); }));
    await expect(ag.forwardRequest({ providerId: 'openai', body: {} })).rejects.toThrow(BridgeError);
    await expect(ll.forwardRequest({ providerId: 'deepseek', body: {} })).rejects.toThrow(BridgeError);

    const mcpReg = new McpClientRegistry();
    expect(mcpReg.list().length).toBe(3);
    mcpReg.setActiveClient('lean-beam');
    expect(mcpReg.getActiveClient()?.id).toBe('lean-beam');
  });

  it('12. Remaining Wave 4 stores & utilities (KeybindingResolver, BlueprintWorkspaceClient, Schemas, RO-Crate, CodeMeta, Cache, ActivityBar, OTel, Vaults, Config, Router, Executors, LSpec)', async () => {
    // KeybindingResolver
    const listeners = new Map<string, (e: any) => void>();
    const fakeWindow: any = {
      addEventListener: (ev: string, cb: (e: any) => void) => listeners.set(ev, cb),
      removeEventListener: (ev: string) => listeners.delete(ev),
    };
    vi.stubGlobal('window', fakeWindow);
    const kr = new KeybindingResolver();
    const disp = kr.registerKeybinding({ commandId: 'tools.commandPalette', key: '$mod+k', mac: 'Meta+k' });
    kr.attach(fakeWindow);
    expect(kr.getKeybindingForCommand('tools.commandPalette')).toBe('$mod+k');
    expect(kr.formatKeybindingDisplay('$mod+Shift+p')).toContain('CTRL');
    disp.dispose();
    kr.reset();

    // ContextKeyService & ContextUpdaters
    const parentCtx = new ContextKeyService();
    const scoped = parentCtx.createScoped();
    scoped.setKeys({ leanFile: true });
    expect(scoped.getKey('leanFile')).toBe(true);
    parentCtx.reset();
    contextUpdaters.setEditorContext({ focused: true, readonly: false, hasSelection: true, langId: 'python', line: 3, column: 7 });
    contextUpdaters.setRuntimeContext({ pyodideReady: true, kiminaReady: false, pantographReady: false, toolchainMismatch: true });
    contextUpdaters.setWorkspaceContext({ exists: true, hasUnsaved: true, pinned: true, workspaceName: 'W', fileCount: 3 });
    contextUpdaters.setCollaborationContext({ active: true, role: 'editor', count: 2 });
    contextUpdaters.setProofContext({ openGoalCount: 0, hasActiveProof: true, searchRunning: false });
    contextUpdaters.setDrawerContext({ open: true, tab: 'femev' });
    contextUpdaters.setAiContext({ configured: true, consentGiven: true });
    expect(contextKeyService.getKey('pythonFile')).toBe(true);

    // JsonSchemaExporter, RO-Crate, CodeMeta
    const customSchema = z.object({
      a: z.string().min(1).max(10),
      b: z.number().int().min(0).max(5).nullable(),
      c: z.boolean().default(true),
      d: z.enum(['x', 'y']).optional(),
      e: z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('k1'), v: z.array(z.string()) }),
        z.object({ kind: z.literal('k2'), n: z.number() }),
      ]),
    });
    const exported = exportJsonSchema(customSchema);
    expect(exported.type).toBe('object');
    expect(convertZodToJsonSchema(null)).toEqual({});
    expect(Object.keys(exportAllBoundarySchemas()).length).toBeGreaterThan(5);

    const crate = roCrateService.generateManifest({
      name: 'Pkg',
      version: '1.0.0',
      description: 'Desc',
      authors: [{ name: 'A', orcid: '0000-0001', email: 'a@b.c' }],
      license: 'MIT',
      files: [{ path: 'Main.lean', encodingFormat: 'text/plain' }],
      kernelVerified: true,
      kernelSeal: 'SEAL_KERNEL_VERIFIED_TIER5',
    });
    expect(roCrateService.validateManifest(crate).valid).toBe(true);
    expect(roCrateService.validateManifest({ '@context': 'bad' as any, '@graph': [] }).valid).toBe(false);

    const cm = codeMetaService.generateCodeMeta({
      name: 'Pkg',
      version: '1.0.0',
      description: 'Desc',
      license: 'MIT',
      authors: [{ givenName: 'A', familyName: 'B', orcid: '0000-0001' }],
    });
    expect(codeMetaService.validateCodeMeta(cm).valid).toBe(true);
    expect(codeMetaService.validateCodeMeta({ '@context': 'bad' as any, '@type': 'x' as any, name: '', version: '', license: '', programmingLanguage: [] } as any).valid).toBe(false);

    // HttpCacheService
    const cache = new HttpCacheService('1.1.0', 5000);
    expect(await cache.set('/a', { x: 1 }, 200, undefined, { Authorization: 'Bearer 1' }, 'POST')).toBe(false);
    expect(await cache.set('/a', { x: 1 }, 500)).toBe(false);
    expect(await cache.set('/a', { x: 1 }, 200, { 'Cache-Control': 'no-store' })).toBe(false);
    const cf1 = await cache.cachedFetch('/a', async () => ({ data: { v: 1 }, status: 200 }), { Authorization: 'Bearer A' });
    const cf2 = await cache.cachedFetch('/a', async () => ({ data: { v: 2 }, status: 200 }), { Authorization: 'Bearer A' });
    expect(cf1.fromCache).toBe(false);
    expect(cf2.fromCache).toBe(true);
    await cache.invalidateVersion('1.1.0');
    await cache.invalidateAll();

    // ActivityBarStore
    vi.stubGlobal('window', { localStorage: createMemoryStorage() });
    const ab = new ActivityBarStore();
    ab.setActiveActivity('proof');
    ab.toggleActivity('proof');
    expect(ab.getSnapshot().activeActivity).toBeNull();
    ab.toggleSize();
    ab.togglePosition();
    ab.toggleZenMode();
    ab.setBadge('chat', 3);
    ab.reset();
    expect(ab.getSnapshot().activeActivity).toBe('explorer');

    // BackendOtelEngine
    featureFlagRegistry.set('ENABLE_OTEL_NODE', true);
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = 'http://otel.local/v1/traces';
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    const otel = new BackendOtelEngine();
    expect(otel.getVersion()).toBeTruthy();
    const ctx = otel.parseTraceparent('00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01');
    const child = otel.createChildSpanContext(ctx, 'k=v');
    expect(otel.parseTracestate('a=1,b=2').a).toBe('1');
    otel.recordSpan({
      traceId: child.traceId,
      spanId: child.spanId,
      parentSpanId: child.parentSpanId,
      name: 'lean.exec',
      kind: 'INTERNAL',
      startTime: 10,
      endTime: 25,
      status: 'OK',
      attributes: { apiKey: 'secret-token-should-redact' },
    });
    otel.recordLog({
      timestamp: new Date().toISOString(),
      level: 'info',
      service: 'test',
      message: 'msg',
      correlationId: 'c1',
      traceId: child.traceId,
    });
    await otel.drainExportQueue();
    expect(otel.getTrace(child.traceId)?.totalSpans).toBe(1);
    expect(otel.getExportMetrics().exported).toBeGreaterThanOrEqual(1);
    otel.clear();

    // Tier1AstCache, Tier5Lifecycle, MemoryTierRouter
    const lru = new Tier1AstCache(20);
    lru.set('k1', '12345', 10);
    lru.set('k2', '67890', 10);
    lru.set('k3', 'abcde', 10); // Evicts k1
    expect(lru.has('k1')).toBe(false);
    expect(lru.get<string>('k2')).toBe('67890');
    expect(lru.delete('k2')).toBe(true);
    expect(lru.getStats().hits).toBe(1);
    lru.clear();

    expect(evaluateSessionLifecycle({ sessionId: '1', projectName: 'P', lastActivityHoursAgo: 100, isPinned: true, isArchived: false }).status).toBe('exempt_pinned');
    expect(evaluateSessionLifecycle({ sessionId: '1', projectName: 'P', lastActivityHoursAgo: 100, isPinned: false, isArchived: true }).status).toBe('already_promoted');
    expect(evaluateSessionLifecycle({ sessionId: '1', projectName: 'P', lastActivityHoursAgo: 50, sessionAgeHours: 60, isPinned: false, isArchived: false }).status).toBe('auto_promote_triggered');
    expect(evaluateSessionLifecycle({ sessionId: '1', projectName: 'P', lastActivityHoursAgo: 10, sessionAgeHours: 60, isPinned: false, isArchived: false }).status).toBe('warning_ttl_threshold');
    expect(evaluateSessionLifecycle({ sessionId: '1', projectName: 'P', lastActivityHoursAgo: 2, isPinned: false, isArchived: false }).status).toBe('active');
    for (const dt of DATA_TYPES) {
      expect(routeDataType(dt)).toContain('Tier');
    }

    // PreviewService & ArchiveService
    const archBytes = archiveService.createArchive([
      { path: 'Main.lean', content: 'def x := 1' },
      { path: 'sub/helper.py', content: 'x = 1' },
    ]);
    expect(previewService.resolveFileInfo('bundle.zip', archBytes).isArchive).toBe(true);
    expect(previewService.resolveFileInfo('Main.lean', 'def x := 1').language).toBe('lean4');
    expect(previewService.resolveFileInfo('script.py', 'x=1').language).toBe('python');
    expect(previewService.resolveFileInfo('a.json', '{}').kind).toBe('json');
    expect(previewService.resolveFileInfo('README.md', '# hi').kind).toBe('markdown');
    expect(archiveService.extractArchive(archBytes).fileCount).toBe(2);
    expect(() => archiveService.createArchive([])).toThrow(BridgeError);
    expect(() => archiveService.createArchive([{ path: '../x', content: 'a' }])).toThrow(BridgeError);

    // EvidenceTimelineService
    const et = new EvidenceTimelineService();
    const tList = await et.timeline('feigenbaum-delta-bound');
    expect(tList.length).toBeGreaterThanOrEqual(2);
    await expect(
      et.append('custom-decl', {
        declarationId: 'custom-decl',
        actor: 'kernel',
        transition: { from: 'conjecture', to: 'formally-proven' },
        evidenceKind: 'kernel-proof',
        summary: 'Invalid jump',
      }),
    ).rejects.toThrow(BridgeError);
    const validEv = await et.append('custom-decl', {
      declarationId: 'custom-decl',
      actor: 'veriphy',
      transition: { from: 'conjecture', to: 'heuristically-validated' },
      evidenceKind: 'numerical-test',
      summary: 'Checked',
    });
    expect(validEv.id).toBeTruthy();

    // AuthTokenVault (isolated temp file!) & StorageTokenVault
    const vaultDir = makeTmpDir('vault-');
    const authVault = new AuthTokenVault(path.join(vaultDir, 'tokens.json'));
    const tok = authVault.createToken('CI Token', undefined, { userId: 'u1', expiresInMs: 60_000 });
    expect(authVault.validateToken(tok.rawToken).valid).toBe(true);
    expect(authVault.updateTokenRole(tok.id, 'researcher' as any)).toBe(false);
    expect(authVault.updateTokenRole(tok.id, 'collaborator')).toBe(true);
    const rot = authVault.rotateToken(tok.id);
    expect(authVault.validateToken(rot.newRawToken).valid).toBe(true);
    expect(authVault.revokeToken(rot.id)).toBe(true);
    expect(authVault.listTokens('u1').length).toBeGreaterThanOrEqual(2);
    expect(authVault.revokeTokensForUser('u1')).toBe(0);

    const lsVault = createMemoryStorage();
    vi.stubGlobal('localStorage', lsVault);
    const sVault = new StorageTokenVault();
    const secId = await sVault.storeSecret('gemini', 'my-secret-api-key', 'pass-1234', 'Gemini');
    expect(await sVault.getSecret(secId, 'pass-1234')).toBe('my-secret-api-key');
    await sVault.rotateSecret('gemini', 'new-secret', 'pass-1234');
    expect(await sVault.getSecret('gemini', 'pass-1234')).toBe('new-secret');
    expect(sVault.calculateCostUsd('gemini', 1000, 500)).toBeGreaterThanOrEqual(0);
    expect(await sVault.deleteSecret('gemini')).toBe(true);
    sVault.clear();

    // ConfigManager
    const cfg = new ConfigManager();
    const props = cfg.generateProposals({
      hardware: { memoryGb: 64, vramGb: 24, concurrencyCores: 16, detectedAt: new Date().toISOString() },
      usage: { activeTheoremsPerDay: 20, cacheMissRate: 0.5, meanSolveTimeMs: 1200, observedAt: new Date().toISOString() },
      benchmark: { oProverThroughput: 2, miniSearchLatencyMs: 90, memoryFootprintMb: 512, benchmarkedAt: new Date().toISOString() },
    });
    expect(props.length).toBe(3);
    expect(cfg.applyProposal(props[0].id, { userConfirmed: false }).ok).toBe(false);
    expect(cfg.applyProposal(props[0].id, { userConfirmed: true }).ok).toBe(true);
    cfg.dismissProposal(props[1].id);
    expect(cfg.isDismissed(props[1].id)).toBe(true);
    expect(cfg.getAuditLog().length).toBe(1);

    // AutoformalizationRouter
    const router = new AutoformalizationRouter();
    featureFlagRegistry.set('ENABLE_PASTALEAN', false);
    await expect(router.routeFormalization({ inputType: 'python', sourceCode: 'def f(x): return x' })).rejects.toThrow(BridgeError);
    featureFlagRegistry.set('ENABLE_PASTALEAN', true);
    const rPasta = await router.routeFormalization({ inputType: 'python', sourceCode: 'def f(x: int) -> int:\n  return x + 1' });
    expect(rPasta.providerUsed).toBe('pastalean');
    router.destroy();

    // PyPI Snapshot Registry
    expect(localSnapshotRegistry.lookup('numpy')?.tier).toBe('pyodide-recipe');
    expect(localSnapshotRegistry.lookup('torch')?.isWasmSupported).toBe(false);
    expect(localSnapshotRegistry.getStats().total).toBeGreaterThan(300);

    // Executors
    await expect(executePython({ language: 'python', code: 'print(1)', timeoutMs: 1000 })).rejects.toThrow();
    await expect(executePython({ language: 'python', code: 'print(1)', timeoutMs: 1000 }, { status: 'loading', execute: vi.fn(), initialize: vi.fn(), installPackages: vi.fn(), error: null })).rejects.toThrow();
    await expect(executePython({ language: 'python', code: 'print(1)', timeoutMs: 1000 }, { status: 'error', execute: vi.fn(), initialize: vi.fn(), installPackages: vi.fn(), error: 'bad' })).rejects.toThrow();
    const pyExecOk = await executeCode(
      { language: 'python', code: 'print(1)', timeoutMs: 1000 },
      {
        status: 'ready',
        error: null,
        initialize: vi.fn(),
        installPackages: vi.fn(),
        execute: async () => ({ status: 'success', stdout: '1', stderr: '', exitCode: 0, durationMs: 2, verified: false }),
      },
    );
    expect(pyExecOk.stdout).toBe('1');
    await expect(executeCode({ language: 'ruby' as any, code: '', timeoutMs: 100 })).rejects.toThrow();

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({ stdout: 'ok', stderr: '', exitCode: 0, durationMs: 3, verified: false, simulated: true }),
          { status: 200, headers: { 'X-Kimina-Simulated': 'true' } },
        ),
      ),
    );
    const leanExecRes = await executeLean({ language: 'lean4', code: 'def a := 1', timeoutMs: 2000 });
    expect(leanExecRes.simulated).toBe(true);
    expect(leanExecRes.verified).toBe(false);

    // SemanticSearchRegistry
    const searchReg = new SemanticSearchRegistry();
    const regDisp = searchReg.register({
      id: 'lean-finder',
      name: 'Lean Finder',
      isAvailable: async () => true,
      search: async () => [{ name: 'Nat.add_comm', module: 'Init.Data.Nat', signature: 'a + b = b + a', score: 0.99, source: 'lean-finder' }],
    });
    expect((await searchReg.searchWithFallback('add_comm')).length).toBe(1);
    regDisp.dispose();
    await expect(searchReg.searchWithFallback('add_comm')).rejects.toThrow(/SEARCH_UNAVAILABLE/);
    searchReg.destroy();

    // BlueprintWorkspaceClient
    const bwClient = new BlueprintWorkspaceClient();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ workspaces: [{ id: 'w1' }], workspace: { id: 'w1', ledger: [] }, success: true }), { status: 200 })));
    expect((await bwClient.fetchWorkspaces()).length).toBe(1);
    expect(await bwClient.fetchWorkspace('w1')).toBeTruthy();
    expect((await bwClient.claimNode('w1', 'n1')).success).toBe(true);
    expect((await bwClient.releaseNode('w1', 'n1')).success).toBe(true);
    expect((await bwClient.verifyNode('w1', 'n1', 'rfl')).success).toBe(true);
    bwClient.setIdentity('Tester', '#111111');
    expect(bwClient.getIdentity().userName).toBe('Tester');

    // LSpecCiTemplateGenerator + validateYamlSyntax
    const leanProjDir = makeTmpDir('lspec-');
    fs.writeFileSync(path.join(leanProjDir, 'lean-toolchain'), 'leanprover/lean4:v4.35.0-rc4\n', 'utf8');
    fs.writeFileSync(path.join(leanProjDir, 'lakefile.toml'), 'name = "demo"\n', 'utf8');
    const ciTpl = await lspecCiTemplateGenerator.generateTemplate(leanProjDir, { projectName: 'demo' });
    expect(ciTpl.warnings).toContain('LSpec not found in lakefile.toml');
    expect(validateYamlSyntax(ciTpl.content).valid).toBe(true);
    expect(validateYamlSyntax('').valid).toBe(false);
    expect(validateYamlSyntax('invalid line without colon').valid).toBe(false);

    // hash-utils SHA-256
    const digest = await computeSha256('polyglot');
    expect(digest).toHaveLength(64);
  });

  it('13. pyodide.worker.ts handles PING, EXECUTE, MOUNT_ZIP, WRITE_FILES & init error cleanly', async () => {
    const messages: any[] = [];
    const fakeSelf: Record<string, any> = {
      postMessage: (m: any) => messages.push(m),
      onmessage: null,
    };
    vi.stubGlobal('self', fakeSelf);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline wasm fetch'); }));

    // Import worker module dynamically under stubbed self
    await import('../../src/workers/pyodide.worker');
    await new Promise((r) => setTimeout(r, 30));

    expect(messages.some((m) => m.type === 'PYODIDE_ERROR')).toBe(true);

    // Exercise message handlers
    await fakeSelf.onmessage({ data: { type: 'PING' } });
    expect(messages.some((m) => m.type === 'PONG' && m.ready === false)).toBe(true);

    await fakeSelf.onmessage({ data: { type: 'EXECUTE', payload: { code: 'print(1)' } } });
    expect(messages.some((m) => m.type === 'EXECUTION_ERROR')).toBe(true);

    await fakeSelf.onmessage({ data: { type: 'MOUNT_ZIP', payload: { buffer: new Uint8Array([1, 2]) } } });
    expect(messages.some((m) => m.type === 'ZIP_MOUNTED_SUCCESS')).toBe(true);

    await fakeSelf.onmessage({ data: { type: 'WRITE_FILES', payload: { files: [{ path: 'a/b.py', content: 'x=1' }] } } });
    expect(messages.some((m) => m.type === 'FILES_WRITTEN_SUCCESS')).toBe(true);

    // Command registry sanity check
    const cmdDisp = registerDefaultCommands();
    expect(commandRegistry.getAllCommands().length).toBeGreaterThan(20);
    cmdDisp.dispose();
  });
});
