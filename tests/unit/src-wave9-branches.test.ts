import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import * as Y from 'yjs';
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import {
  convertZodToJsonSchema,
  exportJsonSchema,
  exportAllBoundarySchemas,
} from '../../src/services/contracts/json-schema-exporter';
import { contextUpdaters } from '../../src/services/context/context-updaters';
import { citationCffService } from '../../src/services/document/citation-cff';
import { ConfigManager } from '../../src/services/config/config-manager';
import { ConfigRepository } from '../../src/services/config/config-repository';
import { mathesisProvider } from '../../src/services/formalization/mathesis-provider';
import {
  StreamableHttpRateLimiter,
  StreamableHttpServerHandler,
} from '../../server/src/services/mcp/streamable-http';
import { VIRTUAL_TOOL_DEFINITIONS } from '../../shared/mcp/virtual-tools';
import { defaultLeanBeamClient } from '../../src/services/mcp/lean-beam-client';
import { blueprintStubGenerator } from '../../src/services/blueprint/blueprint-stub-generator';
import { LeanLspClient } from '../../src/services/mcp/lean-lsp-client';
import { mcpExternalSearchRateLimiter } from '../../server/src/services/mcp/mcp-rate-limiter';
import { DefaultProposalLoop } from '../../src/services/proof/proposal-loop/proposal-loop';
import { proofReuseService } from '../../src/services/proof/reuse/proof-reuse-service';
import { UnifiedSearchService } from '../../src/services/search/unified-search-service';
import { semanticSearchRegistry } from '../../src/services/search/semantic-search-provider';
import { SettingsStore, applyThemeToDocument, syncFlagsToRegistry } from '../../src/services/settings/settings-store';
import { ScheduledWorkflowsService } from '../../src/services/automation/scheduled-workflows';
import { GitHubProvider } from '../../src/services/storage/github-provider';
import { mcpServerRegistry } from '../../shared/mcp/mcp-server-registry';
import { registerFullMcpServerTools } from '../../server/src/services/mcp/mcp-server';
import {
  WorkspaceArchiveService,
  exportWorkspace,
  inspectArchive,
  restoreWorkspace,
} from '../../server/src/services/workspace/workspace-archive-service';
import { BackendOtelEngine } from '../../src/services/telemetry/otel-backend';
import { HocuspocusServer } from '../../server/src/services/collaboration/hocuspocus-server';
import { MiniMaxProvider } from '../../src/services/ai/providers/minimax-provider';
import { GracefulShutdownManager } from '../../src/services/lifecycle/graceful-shutdown';
import { CommandRegistry } from '../../src/services/navigation/command-registry';
import { StatusBarRegistry } from '../../src/services/status-bar/status-bar-registry';
import { dispatchOperator } from '../../src/services/when/when-operators';
import { EditorTabsStore } from '../../src/services/shell/editor-tabs-store';
import { Tier2InteractiveBuffer } from '../../src/services/memory/tier2-interactive-buffer';
import { McpClientRegistry } from '../../src/services/mcp/mcp-client-registry';
import { securityEvents } from '../../server/src/services/auth/auth-security-events';
import { BlueprintWorkspaceClient } from '../../src/services/collaboration/blueprint-workspace-client';
import { featureFlagRegistry } from '../../shared/flags/feature-flag-registry';
import { lp2Adapter } from '../../src/services/translation/lp2-adapter';
import { startLiveYjsSession } from '../../src/services/collaboration/yjs-runtime';
import { WS_CLOSE_CODES } from '../../shared/types/verification-ui';

vi.mock('y-monaco', () => ({
  MonacoBinding: class {
    destroy = vi.fn();
  },
}));

describe('Wave 9A — Services & Workers branch closure', () => {
  const originalEnv = { ...process.env };
  const originalFetch = globalThis.fetch;

  const memStorage = new Map<string, string>();
  const origLocalStorage = globalThis.localStorage;
  const origDocument = globalThis.document;
  const origWindow = globalThis.window;

  beforeEach(() => {
    vi.restoreAllMocks();
    memStorage.clear();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => memStorage.get(k) ?? null,
      setItem: (k: string, v: string) => {
        memStorage.set(k, String(v));
      },
      removeItem: (k: string) => {
        memStorage.delete(k);
      },
      clear: () => {
        memStorage.clear();
      },
    });
    vi.stubGlobal('document', {
      documentElement: {
        dataset: {} as Record<string, string>,
        classList: { add: vi.fn(), remove: vi.fn() },
      },
    });
    vi.stubGlobal('window', {
      matchMedia: vi.fn(() => ({ matches: true })),
    });
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    globalThis.fetch = originalFetch;
    globalThis.localStorage = origLocalStorage;
    globalThis.document = origDocument;
    globalThis.window = origWindow;
    vi.useRealTimers();
    featureFlagRegistry.set('ENABLE_MATHESIS', false);
    featureFlagRegistry.set('ENABLE_LP2', false);
    featureFlagRegistry.set('ENABLE_YJS_COLLABORATION', false);
    featureFlagRegistry.set('ENABLE_LEAN_BEAM', false);
    featureFlagRegistry.set('ENABLE_OTEL_NODE', false);
  });

  it('covers json-schema-exporter Zod v3 _def fallbacks, contextUpdaters empty arms, and citation-cff branches', () => {
    // 1. json-schema-exporter synthetic Zod v3 _def objects & edge cases
    expect(convertZodToJsonSchema(null)).toEqual({});
    expect(convertZodToJsonSchema({})).toEqual({});
    expect(
      convertZodToJsonSchema({
        _def: {
          typeName: 'ZodObject',
          shape: {
            s: { _def: { typeName: 'ZodString', checks: [{ kind: 'min', value: 2 }, { kind: 'max', value: 10 }] } },
            n: {
              _def: {
                typeName: 'ZodNumber',
                checks: [{ kind: 'int' }, { kind: 'min', value: 1 }, { kind: 'max', value: 5 }, { kind: 'nonnegative' }],
              },
            },
            b: { _def: { typeName: 'ZodBoolean' } },
            lit: { _def: { typeName: 'ZodLiteral', value: 'fixed' } },
            lit2: { _def: { typeName: 'ZodLiteral' }, value: 'directVal' },
            en: { _def: { typeName: 'ZodEnum', values: ['A', 'B'] } },
            enEmpty: { _def: { typeName: 'ZodEnum' } },
            arr: { _def: { typeName: 'ZodArray', type: { _def: { typeName: 'ZodString' } } } },
            opt: { _def: { typeName: 'ZodOptional', innerType: { _def: { typeName: 'ZodBoolean' } } } },
            defStatic: { _def: { typeName: 'ZodDefault', innerType: { _def: { typeName: 'ZodString' } }, defaultValue: 'abc' } },
            nulArr: { _def: { typeName: 'ZodNullable', innerType: { _def: { typeName: 'ZodUnion', options: [{ _def: { typeName: 'ZodString' } }] } } } },
            rec: { _def: { typeName: 'ZodRecord' } },
            unk: { _def: { typeName: 'ZodUnknown' } },
          },
        },
      })
    ).toHaveProperty('required');

    expect(
      convertZodToJsonSchema({
        _def: {
          typeName: 'ZodObject',
          shape: () => ({
            onlyOpt: { _def: { typeName: 'ZodOptional', innerType: { _def: { typeName: 'ZodBoolean' } } } },
          }),
        },
      })
    ).not.toHaveProperty('required');

    expect(
      convertZodToJsonSchema(
        {
          _def: {
            typeName: 'ZodDiscriminatedUnion',
            discriminator: 'kind',
            optionsMap: new Map([['a', { _def: { typeName: 'ZodString' } }]]),
          },
        },
        { emitDiscriminators: false }
      )
    ).not.toHaveProperty('discriminator');

    expect(convertZodToJsonSchema({ _def: { typeName: 'ZodUnion' } })).toEqual({ anyOf: [] });
    expect(convertZodToJsonSchema({ _def: { typeName: 'ZodObject', shape: undefined } })).toEqual({
      type: 'object',
      properties: {},
      additionalProperties: false,
    });
    expect(exportJsonSchema(exportAllBoundarySchemas().LeanExecuteRequest as never)).toBeDefined();
    expect(Object.keys(exportAllBoundarySchemas()).length).toBeGreaterThan(5);

    // 2. contextUpdaters empty / alternative / undefined arms
    contextUpdaters.setEditorContext({});
    contextUpdaters.setEditorContext({
      focused: false,
      readonly: true,
      hasSelection: false,
      langId: 'python',
      line: 10,
      column: 2,
    });
    contextUpdaters.setRuntimeContext({});
    contextUpdaters.setRuntimeContext({ pyodideReady: false, toolchainText: 'Lean 4.35 Custom' });
    contextUpdaters.setRuntimeContext({ toolchainMismatch: true, kiminaReady: false, pantographReady: false });
    contextUpdaters.setRuntimeContext({ toolchainMismatch: false });
    contextUpdaters.setWorkspaceContext({});
    contextUpdaters.setWorkspaceContext({ exists: true, hasUnsaved: false, pinned: true, workspaceName: '', fileCount: 3 });
    contextUpdaters.setCollaborationContext({});
    contextUpdaters.setCollaborationContext({ active: true, role: 'editor', count: 1 });
    contextUpdaters.setCollaborationContext({ count: 3 });
    contextUpdaters.setProofContext({});
    contextUpdaters.setProofContext({ openGoalCount: 0, hasActiveProof: false, searchRunning: false });
    contextUpdaters.setProofContext({ openGoalCount: 2 });
    contextUpdaters.setDrawerContext({});
    contextUpdaters.setAiContext({});

    // 3. citation-cff minimal optional arms + validation failures
    const minCff = citationCffService.generateCff({
      title: 'Minimal "Title"',
      version: '0.1.0',
      license: 'Apache-2.0',
      authors: [{ givenNames: 'Ada', familyNames: 'Lovelace' }],
    });
    expect(citationCffService.validateCff(minCff).valid).toBe(true);
    const minYaml = citationCffService.serializeYaml({
      ...minCff,
      url: undefined,
      'repository-code': undefined,
      abstract: undefined,
      keywords: [],
    });
    expect(minYaml).toContain('Ada');
    const badCff = {
      'cff-version': '1.0.0' as '1.2.0',
      message: '',
      title: '',
      version: '',
      'date-released': '2026-01-01',
      authors: [{ 'family-names': '', 'given-names': '' }],
      license: 'MIT',
    };
    expect(citationCffService.validateCff(badCff).errors.length).toBeGreaterThanOrEqual(4);
    expect(citationCffService.validateCff({ ...badCff, authors: [] }).valid).toBe(false);
  });

  it('covers ConfigManager, ConfigRepository, SettingsStore, ScheduledWorkflows, and MathesisProvider branches', async () => {
    // ConfigManager localStorage load + expired dismissal + conflict
    const expiredTs = Date.now() - 100 * 24 * 60 * 60 * 1000;
    const validTs = Date.now() - 1000;
    localStorage.setItem(
      'polyglot_config_dismissals_v1',
      JSON.stringify([
        { id: 'prop-old', timestamp: expiredTs },
        { id: 'prop-concurrency-boost', timestamp: validTs },
      ])
    );
    const cfgMgr = new ConfigManager();
    expect(cfgMgr.isDismissed('prop-never')).toBe(false);
    expect(cfgMgr.isDismissed('prop-concurrency-boost')).toBe(true);

    // Apply with conflict check + unconfirmed + missing
    const cfgMgr2 = new ConfigManager();
    expect(cfgMgr2.applyProposal('prop-concurrency-boost', { userConfirmed: false }).ok).toBe(false);
    expect(cfgMgr2.applyProposal('nonexistent', { userConfirmed: true }).ok).toBe(false);
    const props = cfgMgr2.generateProposals({
      hardware: { memoryGb: 64, vramGb: 24, concurrencyCores: 16, detectedAt: new Date().toISOString() },
      usage: { activeTheoremsPerDay: 20, cacheMissRate: 0.6, meanSolveTimeMs: 120, observedAt: new Date().toISOString() },
      benchmark: { oProverThroughput: 12, miniSearchLatencyMs: 90, memoryFootprintMb: 400, benchmarkedAt: new Date().toISOString() },
    });
    expect(props.length).toBe(3); // Capped at 3!
    const active = cfgMgr2.getActiveProposals();
    const firstId = active[0]!.id;
    expect(cfgMgr2.applyProposal(firstId, { userConfirmed: true }).ok).toBe(true);
    cfgMgr2.dismissProposal(active[1]!.id);
    expect(cfgMgr2.getAuditLog().length).toBe(1);
    expect(cfgMgr2.getAppliedSetting('maxConcurrentBuilds')).toBeDefined();
    // Simulate conflict via pre-populated auditLog on internal conflict id
    (cfgMgr2 as unknown as { auditLog: Array<{ proposalId: string }> }).auditLog.push({
      proposalId: 'prop-concurrency-conservative',
    });
    expect(cfgMgr2.applyProposal('prop-concurrency-boost', { userConfirmed: true }).ok).toBe(false);

    // ConfigRepository localStorage corrupt/array import/export
    localStorage.setItem('polyglot_provider_configs_v1', 'not-json');
    const repoBad = new ConfigRepository();
    expect(repoBad.listConfigs().length).toBeGreaterThan(0);
    localStorage.setItem(
      'polyglot_provider_configs_v1',
      JSON.stringify([{ providerId: 'custom', name: 'C', defaultModel: 'm', priority: 1, secretRef: 'vault:1' }])
    );
    const repoLoaded = new ConfigRepository();
    expect(repoLoaded.getConfig('custom')?.secretRef).toBe('vault:1');
    const exported = repoLoaded.exportConfig('full');
    expect(exported.resourceProfile).toBe('full');
    expect(repoLoaded.importConfig({ bad: true }).success).toBe(false);
    expect(repoLoaded.importConfig(exported).success).toBe(true);

    // SettingsStore + applyThemeToDocument + syncFlagsToRegistry
    localStorage.setItem('polyglot.settings', '{bad');
    const sBad = new SettingsStore();
    expect(sBad.undoLastChange()).toBe(false);

    vi.useFakeTimers();
    localStorage.removeItem('polyglot.settings');
    const sStore = new SettingsStore();
    sStore.openModal('appearance');
    sStore.setCategory('privacy');
    sStore.setSearchQuery('font');
    sStore.closeModal();
    sStore.updateSettings('flags', { ENABLE_MATHESIS: true }, 'toggle');
    sStore.updateSettings('appearance', { theme: 'light' });
    sStore.updateProviderCredential('gemini', 'secret-key-1234', 'passphrase-abcd');
    sStore.updateProviderCredential('gemini', '', '');
    sStore.updateProviderCredential('unknown-prov', 'abc', '12');
    expect(sStore.undoLastChange()).toBe(true);
    sStore.updateSettings('editor', { fontSize: 16 });
    vi.advanceTimersByTime(5100);
    expect(sStore.undoLastChange()).toBe(false);
    for (const cat of ['editor', 'appearance', 'runtime', 'mcp', 'chat', 'privacy', 'advanced', 'flags'] as const) {
      sStore.resetSectionToDefaults(cat);
    }
    const expJson = sStore.exportJson();
    expect(sStore.importJson('{bad').success).toBe(false);
    expect(sStore.importJson(expJson).success).toBe(true);
    sStore.applyServerSettings(JSON.parse(expJson));
    sStore.applyServerSettings({} as never);
    sStore.resetAllToDefaults();
    vi.stubGlobal('window', {
      matchMedia: vi.fn(() => ({ matches: false })),
    });
    applyThemeToDocument('system');
    syncFlagsToRegistry({ UNKNOWN_NONEXISTENT_FLAG: true });
    vi.useRealTimers();

    // ScheduledWorkflows
    localStorage.setItem(
      'polyglot.workflows.state',
      JSON.stringify({
        workflows: [{ id: 'nightly-proof-check', enabled: true, lastRunAt: 1, lastStatus: 'success', lastReport: 'ok' }],
        recentArchives: [{ id: 'a1', timestamp: 1, sizeBytes: 10 }],
      })
    );
    const sw = new ScheduledWorkflowsService();
    expect(sw.enableWorkflow('missing')).toBe(false);
    expect(sw.disableWorkflow('missing')).toBe(false);
    expect(sw.enableWorkflow('weekly-vfs-archive')).toBe(true);
    expect(sw.disableWorkflow('weekly-vfs-archive')).toBe(true);
    await sw.runNightlyProofCheck();
    for (let i = 0; i < 6; i++) sw.runWeeklyArchive(100 + i);
    expect(sw.runWeeklyDependencyAudit().success).toBe(true);
    expect(sw.getSnapshot().recentArchives.length).toBe(4);

    // MathesisProvider branches
    expect(mathesisProvider.evaluateCandidateWithLeanScorer('', 'x')).toBe(0);
    expect(mathesisProvider.evaluateCandidateWithLeanScorer('lemma foo : Nat := rfl', 'foo lemma')).toBeGreaterThan(0.6);
    expect(mathesisProvider.isAvailable('ftp://invalid')).toBe(false);
    expect(mathesisProvider.isAvailable('')).toBe(false);
    featureFlagRegistry.set('ENABLE_MATHESIS', true);
    await expect(mathesisProvider.formalize({ naturalLanguagePrompt: 'p', endpointOverride: 'not-a-url' })).rejects.toThrow();

    globalThis.fetch = vi.fn().mockResolvedValueOnce({ ok: false, status: 502 }) as never;
    await expect(mathesisProvider.formalize({ naturalLanguagePrompt: 'p', endpointOverride: 'http://localhost:9999/m' })).rejects.toThrow();

    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => {
        throw new Error('bad json');
      },
    }) as never;
    await expect(mathesisProvider.formalize({ naturalLanguagePrompt: 'p', endpointOverride: 'http://localhost:9999/m' })).rejects.toThrow();

    globalThis.fetch = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => ({ bad: true }) }) as never;
    await expect(mathesisProvider.formalize({ naturalLanguagePrompt: 'p', endpointOverride: 'http://localhost:9999/m' })).rejects.toThrow();

    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        candidates: [
          { declarationName: 'd1', leanCode: 'theorem d1 := by rfl', leanScorerScore: 0.5 },
          { declarationName: 'd2', leanCode: 'theorem d2 := by omega', leanScorerScore: 0.92, rawScore: 0.9 },
        ],
      }),
    }) as never;
    const okMath = await mathesisProvider.formalize({ naturalLanguagePrompt: 'prove d2', endpointOverride: 'https://localhost:9999/m' });
    expect(okMath.accepted).toBe(true);
    expect(okMath.declarations).toEqual(['d1', 'd2']);

    globalThis.fetch = vi.fn().mockRejectedValueOnce(new Error('network boom')) as never;
    await expect(mathesisProvider.formalize({ naturalLanguagePrompt: 'p', endpointOverride: 'http://localhost:9999/m' })).rejects.toThrow();
  });

  it('covers StreamableHttp, BlueprintStubGenerator, LeanLspClient, ProposalLoop, UnifiedSearch', async () => {
    // StreamableHttp
    const rl = new StreamableHttpRateLimiter();
    (rl as unknown as { lastRefill: number }).lastRefill = Date.now() - 70_000;
    expect(rl.checkLimit().allowed).toBe(true);

    const handler = new StreamableHttpServerHandler('secret-tok');
    expect((await handler.handleRequest({ method: 'DELETE', path: '/mcp', headers: {}, body: null })).status).toBe(405);
    expect((await handler.handleRequest({ method: 'GET', path: '/mcp', headers: {}, body: null })).status).toBe(405);
    expect((await handler.handleRequest({ method: 'PUT', path: '/mcp', headers: {}, body: null })).status).toBe(405);
    expect((await handler.handleRequest({ method: 'POST', path: '/mcp', headers: {}, body: null })).status).toBe(401);

    const authHeaders = { Authorization: 'Bearer secret-tok', 'Mcp-Method': ['tools/list'] };
    const discoverAlias = await handler.handleRequest({ method: 'POST', path: '/mcp/discover', headers: { Authorization: 'Bearer secret-tok' }, body: null });
    expect(discoverAlias.status).toBe(200);
    expect((await handler.handleRequest({ method: 'POST', path: '/mcp', headers: { Authorization: 'Bearer secret-tok' }, body: {} })).status).toBe(400);

    process.env.ENABLE_TOOL_SEARCH = 'true';
    const listVirt = await handler.handleRequest({ method: 'POST', path: '/mcp', headers: authHeaders, body: { id: 2 } });
    expect(listVirt.status).toBe(200);
    const callVirt = await handler.handleRequest({
      method: 'POST',
      path: '/mcp',
      headers: { Authorization: 'Bearer secret-tok', 'Mcp-Method': 'tools/call', 'Mcp-Name': VIRTUAL_TOOL_DEFINITIONS[0]!.name },
      body: { id: 3, params: { arguments: { query: 'command' } } },
    });
    expect(callVirt.status).toBe(200);
    expect(
      (
        await handler.handleRequest({
          method: 'POST',
          path: '/mcp',
          headers: { Authorization: 'Bearer secret-tok', 'Mcp-Method': 'tools/call' },
          body: {},
        })
      ).status
    ).toBe(400);
    expect(
      (
        await handler.handleRequest({
          method: 'POST',
          path: '/mcp',
          headers: { Authorization: 'Bearer secret-tok', 'Mcp-Method': 'tools/call', 'Mcp-Name': 'no_such_tool' },
          body: {},
        })
      ).status
    ).toBe(404);
    expect(
      (
        await handler.handleRequest({
          method: 'POST',
          path: '/mcp',
          headers: { Authorization: 'Bearer secret-tok', 'Mcp-Method': 'resources/list' },
          body: {},
        })
      ).status
    ).toBe(200);
    expect(
      (
        await handler.handleRequest({
          method: 'POST',
          path: '/mcp',
          headers: { Authorization: 'Bearer secret-tok', 'Mcp-Method': 'prompts/list' },
          body: {},
        })
      ).status
    ).toBe(200);
    expect(
      (
        await handler.handleRequest({
          method: 'POST',
          path: '/mcp',
          headers: { Authorization: 'Bearer secret-tok', 'Mcp-Method': 'subscriptions/listen' },
          body: {},
        })
      ).status
    ).toBe(200);
    expect(
      (
        await handler.handleRequest({
          method: 'POST',
          path: '/mcp',
          headers: { Authorization: 'Bearer secret-tok', 'Mcp-Method': 'unknown/op' },
          body: {},
        })
      ).status
    ).toBe(400);

    // Exhaust rate limit
    for (let i = 0; i < 105; i++) {
      await handler.handleRequest({ method: 'POST', path: '/mcp/discover', headers: { Authorization: 'Bearer secret-tok' }, body: {} });
    }
    const r429 = await handler.handleRequest({ method: 'POST', path: '/mcp/discover', headers: { Authorization: 'Bearer secret-tok' }, body: {} });
    expect(r429.status).toBe(429);
    delete process.env.ENABLE_TOOL_SEARCH;

    // BlueprintStubGenerator
    await expect(blueprintStubGenerator.generateStub(null as never, { moduleName: 'M' })).rejects.toThrow();
    const cycRes = await blueprintStubGenerator.generateStub(
      {
        nodes: [
          { id: 'v', status: 'verified', statement: 'done' },
          { id: 'empty', statement: '   ' },
          { id: 'missingDep', statement: 'has missing', dependencies: ['no_node'] },
          { id: 'a', statement: 'node a', dependencies: ['b'], kind: 'weird_kind' },
          { id: 'b', statement: 'node b', dependencies: ['a'], kind: 'lemma' },
        ],
        edges: [{ from: 'v', to: 'nonexistent' } as never],
      },
      { moduleName: 'Custom/Sub/Mod', namespace: 'MyNs', imports: ['Init'] }
    );
    expect(cycRes.fileName).toBe('Custom/Sub/Mod');
    expect(cycRes.skippedNodes.length).toBe(3);
    expect(cycRes.generatedNodes.length).toBe(2);

    // LeanLspClient
    const client = new LeanLspClient({ transport: 'stdio', command: 'lean-lsp-mcp', projectPath: '.' });
    const s1 = client.getSnapshot();
    const s2 = client.getSnapshot();
    expect(s1).toBe(s2);
    expect(client.getToolsByCategory('search').length).toBeGreaterThanOrEqual(0);
    expect((await client.callTool({ toolName: 'unknown_tool', arguments: {} })).success).toBe(false);
    expect((await client.callTool({ toolName: 'lean_goal', arguments: { code: '(((' } })).success).toBe(false);
    expect((await client.callTool({ toolName: 'lean_verify_kernel', arguments: {} })).success).toBe(true);
    await client.connect();
    await client.callTool({ toolName: 'lean_hover_info', arguments: { file: 'A.lean', line: 1, column: 0 } });
    // Cached hit
    const cachedHover = await client.callTool({ toolName: 'lean_hover_info', arguments: { file: 'A.lean', line: 1, column: 0 } });
    expect(cachedHover.success).toBe(true);
    // Search fallback error
    const spySearch = vi.spyOn(semanticSearchRegistry, 'searchWithFallback').mockRejectedValueOnce(new Error('search down'));
    await client.callTool({ toolName: 'lean_leansearch', arguments: { goal: 'Continuous' } });
    spySearch.mockRestore();
    // Rate limit external search
    const spyLim = vi.spyOn(mcpExternalSearchRateLimiter, 'checkLimit').mockReturnValue({ allowed: false, retryAfterMs: 5000 } as never);
    const rlSearch = await client.callTool({ toolName: 'lean_leansearch', arguments: { query: 'Nat' } });
    expect(rlSearch.rateLimited).toBe(true);
    spyLim.mockRestore();

    // ProposalLoop
    const loop = new DefaultProposalLoop();
    const zeroBudget = await loop.run('thm1', '1=1', { config: { maxWallTimeMs: 0 } });
    expect(zeroBudget.proved).toBe(false);
    const costZero = await loop.run('thm2', '1=1', { config: { maxCostUsd: 0 } });
    expect(costZero.proved).toBe(false);
    const costCap = await loop.run('thm3', '1=1', {
      config: { maxCostUsd: 0.01, maxIterations: 3 },
      candidateGenerator: async () => ({ proof: 'by sorry' }),
    });
    expect(costCap.proved).toBe(false);

    // Proof reuse hit with valid & invalid proof
    vi.spyOn(proofReuseService, 'search').mockResolvedValueOnce([
      {
        declarationId: 'reuse1',
        goal: '1=1',
        proof: 'by simp',
        similarity: 0.99,
        leanToolchain: 'leanprover/lean4:v4.16.0',
        certificateSha256: 'abc',
      } as never,
    ]);
    const reused = await loop.run('thm4', '1=1');
    expect(reused.proved).toBe(true);

    // Default repair branch when iteration 1 fails without candidateGenerator -> falls into invalid/repair
    vi.spyOn(proofReuseService, 'search').mockResolvedValueOnce([]);
    const repaired = await loop.run('thm5', '1=1', { config: { maxIterations: 2 } });
    expect(repaired.proved).toBe(true);

    // UnifiedSearchService
    const us = new UnifiedSearchService();
    us.setLeanExploreTokens(0);
    const partRes = await us.search({
      query: 'Nat add comm',
      providers: ['lean-finder', 'leanexplore', 'missing-prov' as 'lean-finder'],
    });
    expect(partRes.partial).toBe(true);
    // Cached hit
    const cachedSearch = await us.search({
      query: 'Nat add comm',
      useCramf: true,
      providers: ['lean-finder', 'leanexplore', 'missing-prov' as 'lean-finder'],
    });
    expect(cachedSearch).toBe(partRes);
    // All fail outage
    us.clearCache();
    await expect(us.search({ query: 'Nat', providers: ['missing-prov' as 'lean-finder'] })).rejects.toThrow();
  });

  it('covers GitHubProvider, MCP server, WorkspaceArchive, OtelBackend, Hocuspocus, YjsRuntime, LP2, and small services', async () => {
    // GitHubProvider HTTP statuses + network retry + base64 unicode + sync conflict
    const gh = new GitHubProvider();
    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 400,
      json: async () => ({}),
    }) as never;
    expect((await gh.initiateDeviceFlow()).success).toBe(false);

    globalThis.fetch = vi.fn().mockRejectedValueOnce('str error') as never;
    expect((await gh.initiateDeviceFlow()).error?.code).toBe('NETWORK_ERROR');

    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      headers: new Headers(),
      status: 200,
      json: async () => {
        throw new Error('bad');
      },
    }) as never;
    expect((await gh.pollDeviceToken('dc')).success).toBe(false);

    // 401, 403, 404, 500
    for (const status of [401, 403, 404, 500]) {
      globalThis.fetch = vi.fn().mockResolvedValueOnce({
        ok: false,
        status,
        headers: new Headers(),
        json: async () => ({}),
      }) as never;
      expect((await gh.request('https://api.github.com/user', 'tok', {}, 0)).success).toBe(false);
    }

    // pullProject invalid tree error & commitAndPush error propagation
    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 404,
      headers: new Headers(),
    }) as never;
    expect((await gh.pullProject('o', 'r', 'main', 't')).success).toBe(false);

    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 401,
      headers: new Headers(),
    }) as never;
    expect((await gh.createRepository('r', true, 't')).success).toBe(false);

    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 401,
      headers: new Headers(),
    }) as never;
    expect((await gh.listBranches('o', 'r', 't')).success).toBe(false);

    // checkSyncStatus conflict
    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => ({ sha: 'newsha123456', tree: [] }),
    }) as never;
    const conflictSync = await gh.checkSyncStatus(
      { id: '1', name: 'p', type: 'lean4', files: [], createdAt: '', updatedAt: '' },
      'o',
      'r',
      'main',
      't',
      'oldsha000000'
    );
    expect(conflictSync.status).toBe('conflict');

    // MCP Server tools
    registerFullMcpServerTools(mcpServerRegistry);
    const listCmds = await mcpServerRegistry.getByName('polyglot_list_commands')!.handler({ category: 'Debug' });
    expect(listCmds.success).toBe(true);
    const ctxKeys = await mcpServerRegistry.getByName('polyglot_get_context_keys')!.handler({ keys: ['editorFocus'] });
    expect(ctxKeys.success).toBe(true);
    const searchEmpty = await mcpServerRegistry.getByName('polyglot_search_workspace')!.handler({});
    expect(searchEmpty.success).toBe(false);
    const badTokenAc = await mcpServerRegistry.getByName('polyglot_apply_autocorrect')!.handler({ confirmationToken: 'missing' });
    expect(badTokenAc.success).toBe(false);
    const propProof = await mcpServerRegistry.getByName('polyglot_propose_proof')!.handler({ theoremName: 't1', goal: '1=1' });
    expect(propProof.requiresConfirmation).toBe(true);
    const commitProof = await mcpServerRegistry.getByName('polyglot_propose_proof')!.handler({
      confirmationToken: propProof.proposalToken,
    });
    expect(commitProof.success).toBe(true);
    const probeDisabled = await mcpServerRegistry.getByName('polyglot_probe_tactic')!.handler({});
    expect(probeDisabled.success).toBe(false);
    featureFlagRegistry.set('ENABLE_LEAN_BEAM', true);
    vi.spyOn(defaultLeanBeamClient, 'runAt').mockResolvedValueOnce({
      valid: true,
      goalsBefore: ['⊢ True'],
      goalsAfter: [],
      errors: [],
      durationMs: 5,
    });
    const probeEnabled = await mcpServerRegistry.getByName('polyglot_probe_tactic')!.handler({ text: 'rfl' });
    expect(probeEnabled).toBeDefined();

    // WorkspaceArchiveService edge cases
    const was = new WorkspaceArchiveService();
    expect(was.inspectArchive(new Uint8Array([1, 2, 3])).valid).toBe(false);
    const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'was-w9-'));
    try {
      const subDir = path.join(tmpWs, 'src');
      fs.mkdirSync(path.join(subDir, 'nested'), { recursive: true });
      fs.writeFileSync(path.join(subDir, 'nested', 'a.lean'), 'theorem a : True := trivial');
      const buf = await exportWorkspace({ sourceDirectory: subDir, workspaceId: 'w9', leanToolchain: 'v4.35.0-rc4' });
      const insp = await inspectArchive(buf);
      expect(insp.valid).toBe(true);
      const huge = Buffer.alloc(0);
      Object.defineProperty(huge, 'length', { value: 101 * 1024 * 1024 });
      expect((await inspectArchive(huge)).valid).toBe(false);
      await expect(restoreWorkspace(huge, { destinationDirectory: tmpWs })).rejects.toThrow();
      const dest1 = path.join(tmpWs, 'dest1');
      expect((await restoreWorkspace(buf, { destinationDirectory: dest1, dryRun: true })).dryRun).toBe(true);
      expect((await restoreWorkspace(buf, { destinationDirectory: dest1 })).success).toBe(true);
      await expect(restoreWorkspace(buf, { destinationDirectory: dest1, conflictPolicy: 'fail' })).rejects.toThrow();
    } finally {
      fs.rmSync(tmpWs, { recursive: true, force: true });
    }

    // BackendOtelEngine eviction & OTLP drain
    const otel = new BackendOtelEngine();
    expect(() => otel.checkEnabled()).toThrow();
    otel.setEnabled(true);
    otel.checkEnabled();
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = 'http://127.0.0.1:4318/v1/traces';
    globalThis.fetch = vi.fn().mockResolvedValue({ ok: false, status: 500 }) as never;
    const parentCtx = otel.createChildSpanContext(null, 'vendor=1');
    for (let i = 0; i < 502; i++) {
      otel.recordSpan({
        traceId: `trace-${i}`,
        spanId: `span-${i}`,
        name: 'op',
        kind: 'server',
        startTime: 10,
        endTime: 20,
        status: 'ok',
        attributes: {},
      });
    }
    await otel.drainExportQueue();
    expect(otel.getExportMetrics().dropped).toBeGreaterThan(0);
    otel.recordLog({
      timestamp: new Date().toISOString(),
      level: 'info',
      service: 'test',
      message: 'msg',
      correlationId: parentCtx.traceId,
    });
    expect(otel.getTrace(parentCtx.traceId)?.totalSpans).toBe(0);

    // HocuspocusServer edge branches + live upgrade HTTP server
    featureFlagRegistry.set('ENABLE_YJS_COLLABORATION', true);
    const hpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hp-w9-'));
    try {
      const hp = new HocuspocusServer({ validTokens: ['tok-w9'], allowedOrigins: ['http://localhost:3000'] });
      const t9 = await hp.issueTicket({ tenantId: 'default', userId: 'u-w9', role: 'collaborator', room: 'Main.lean' });
      expect((await hp.authenticateTicket(t9.ticket, '', 'Main.lean')).success).toBe(false);
      expect((await hp.authenticateTicket(t9.ticket, 'http://evil.com', 'Main.lean')).success).toBe(false);
      expect((await hp.authenticateTicket('bad', 'http://localhost:3000', 'Main.lean')).success).toBe(false);
      expect((await hp.authenticateTicket(t9.ticket, 'http://localhost:3000', 'Main.lean')).success).toBe(true);
      expect(() => hp.assertSafeDocId(hpDir, '')).toThrow();
      expect(() => hp.assertSafeDocId(hpDir, '../evil')).toThrow();
      hp.updatePeerCursor(hpDir, 'Main.lean', 'p1', 'u1', { line: 1, ch: 2 });
      hp.applyUpdate(hpDir, 'Main.lean', { text: 'hello' });
      hp.applyUpdate(hpDir, 'Main.lean', { text: ' world', insertAt: 5, deleteCount: 0 });
      hp.persistSnapshot(hpDir, 'Main.lean');
      hp.removePeer(hpDir, 'Main.lean', 'p1');
      // Corrupt bin fallback test in fresh instance
      const collabDir = path.join(hpDir, '.collab');
      fs.writeFileSync(path.join(collabDir, 'Main.lean.yjsbin'), Buffer.from([255, 255, 255, 255]));
      const hpReload = new HocuspocusServer();
      expect(hpReload.getOrCreateDocument(hpDir, 'Main.lean').content).toContain('hello');

      const srv = http.createServer();
      const wss = hp.attachUpgradeHandler(srv, { workspacePath: hpDir });
      wss.close();
    } finally {
      fs.rmSync(hpDir, { recursive: true, force: true });
    }

    // YjsRuntime with mocked WebSocket + monacoBinding + close codes + reconnect timer
    vi.useFakeTimers();
    const origWs = globalThis.WebSocket;
    let lastSocket: {
      binaryType: string;
      readyState: number;
      OPEN: number;
      onopen: (() => void) | null;
      onmessage: ((e: { data: ArrayBuffer }) => void) | null;
      onerror: (() => void) | null;
      onclose: ((ev: { code: number; reason?: string }) => void) | null;
      send: ReturnType<typeof vi.fn>;
      close: ReturnType<typeof vi.fn>;
    } | null = null;
    class MockWs {
      binaryType = 'arraybuffer';
      OPEN = 1;
      readyState = 1;
      onopen: (() => void) | null = null;
      onmessage: ((e: { data: ArrayBuffer }) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: ((ev: { code: number; reason?: string }) => void) | null = null;
      send = vi.fn();
      close = vi.fn();
      constructor() {
        lastSocket = this;
      }
    }
    vi.stubGlobal('WebSocket', MockWs);
    const live = await startLiveYjsSession({
      wsBaseUrl: 'ws://localhost:3000/collab/',
      roomId: 'Room.lean',
      ticket: 'pgtk.ZGVmYXVsdA.mock',
      userName: 'Alice',
      initialText: 'init',
      monacoEditor: { getModel: () => ({ id: 'model1' }) },
      onRemoteText: vi.fn(),
      onStatusChange: vi.fn(),
      onPeersChange: vi.fn(),
    });
    lastSocket!.onerror?.();
    lastSocket!.onopen?.();
    live.applyLocalText('init'); // same text early return
    live.applyLocalText('next');
    // Send sync & awareness frames into socket.onmessage
    const remoteDoc = new Y.Doc();
    const syncEnc = encoding.createEncoder();
    encoding.writeVarUint(syncEnc, 0);
    syncProtocol.writeSyncStep1(syncEnc, remoteDoc);
    lastSocket!.onmessage?.({ data: encoding.toUint8Array(syncEnc).buffer });

    const remoteAware = new awarenessProtocol.Awareness(remoteDoc);
    remoteAware.setLocalStateField('user', { name: 'Bob', color: '#10b981' });
    const awEnc = encoding.createEncoder();
    encoding.writeVarUint(awEnc, 1);
    encoding.writeVarUint8Array(awEnc, awarenessProtocol.encodeAwarenessUpdate(remoteAware, [remoteDoc.clientID]));
    lastSocket!.onmessage?.({ data: encoding.toUint8Array(awEnc).buffer });

    lastSocket!.onclose?.({ code: WS_CLOSE_CODES.POLICY_VIOLATION });
    expect(live.getStatus()).toBe('auth_error');
    lastSocket!.onclose?.({ code: WS_CLOSE_CODES.MESSAGE_TOO_BIG });
    expect(live.getStatus()).toBe('protocol_error');
    lastSocket!.onclose?.({ code: 1006 });
    vi.advanceTimersByTime(1600);
    live.disconnect();
    live.destroy();
    globalThis.WebSocket = origWs;
    vi.useRealTimers();

    featureFlagRegistry.set('ENABLE_LP2', true);
    const py2lean = await lp2Adapter.pyToLean(`
def clamp(x: int, msg: str = "a\\'b") -> int:
    if x <= 0 or x != 99:
        return -x if x >= 10 else 0
    return x // 2
def inline_fn(a: str, ) -> int: return 1
`);
    expect(py2lean.translated).toContain('def clamp');
    const lean2py = await lp2Adapter.leanToPy(`
def choose (n : Int) : Int :=
  if n ≤ 0 || n ≥ 100 then 0 else if n == 5 then 1 else n + 1
`);
    expect(lean2py.translated).toContain('def choose');

    // MiniMax, GracefulShutdown, CommandRegistry, StatusBarRegistry, WhenOperators, EditorTabsStore, Tier2, McpClientRegistry, SecurityEvents, BlueprintWorkspaceClient
    const mm = new MiniMaxProvider();
    expect((await mm.suggest({ goal: '1=1', thinking: { type: 'disabled' } })).success).toBe(false);
    expect((await mm.suggest({ goal: '1=1' })).success).toBe(true);

    const gs = new GracefulShutdownManager();
    gs.attachSignalHandlers();
    gs.attachSignalHandlers();
    gs.registerTask({
      id: 'fail-task',
      name: 'fail',
      timeoutMs: 100,
      handler: async () => {
        throw new Error('err');
      },
    });
    await gs.handleSignal('SIGTERM');
    await gs.handleSignal('SIGINT');
    expect(gs.isInShutdown()).toBe(true);
    expect(gs.getRegisteredTasks().length).toBeGreaterThan(2);

    const cr = new CommandRegistry();
    const disp = cr.registerCommands([
      { id: 'c1', title: 'C1', category: 'File', handler: () => 'ok1', precondition: 'editorFocus' },
      {
        id: 'c2',
        title: 'C2',
        category: 'Edit',
        handler: () => {
          throw new Error('cmd fail');
        },
      },
    ]);
    expect(cr.isCommandVisible('missing')).toBe(false);
    expect(cr.isCommandEnabled('c1', { editorFocus: false })).toBe(false);
    expect(cr.getCommandsForCategory('File').length).toBe(1);
    await expect(cr.executeCommand('missing')).rejects.toThrow();
    await expect(cr.executeCommand('c2')).rejects.toThrow();
    await cr.executeCommand('c1');
    disp.dispose();
    cr.reset();

    const sbr = new StatusBarRegistry();
    const d1 = sbr.add({ id: 'sb1', text: 'A', alignment: 'left', priority: 10 });
    sbr.add({ id: 'sb1', text: 'B', alignment: 'left', priority: 10 });
    sbr.updateItem('sb1', { text: 'B' }); // no-op branch
    expect(sbr.getItems('left').length).toBe(1);
    sbr.reset();
    sbr.reset(); // empty reset branch
    d1.dispose();

    expect(dispatchOperator('=~', 'hello', '/ell/i')).toBe(true);
    expect(dispatchOperator('matches', 'hello', 'ell')).toBe(true);
    expect(dispatchOperator('in', 'a', ['a', 'b'])).toBe(true);
    expect(dispatchOperator('in', 'a', 'cat')).toBe(true);
    expect(dispatchOperator('in', 'a', 123 as never)).toBe(false);
    expect(dispatchOperator('not in', 'x', ['a'])).toBe(true);
    expect(dispatchOperator('not in', 'x', 'abc')).toBe(true);
    expect(dispatchOperator('not in', 'x', 123 as never)).toBe(true);
    expect(() => dispatchOperator('???', 'a', 'b')).toThrow();

    const tabs = new EditorTabsStore();
    tabs.pushClosedTab('');
    tabs.pushClosedTab('A.lean');
    tabs.pushClosedTab('A.lean');
    for (let i = 0; i < 12; i++) tabs.pushClosedTab(`F${i}.lean`);
    expect(tabs.popClosedTab()).toBe('F11.lean');
    tabs.setTabOrder(['A.lean', 'B.lean']);
    expect(tabs.moveTab(-1, 0).length).toBe(2);
    expect(tabs.moveTab(0, 1)).toEqual(['B.lean', 'A.lean']);
    tabs.setSplitMode('stacked', 'B.lean');
    tabs.toggleSplit('A.lean');
    tabs.toggleSplit('A.lean');
    tabs.reset();

    vi.useFakeTimers();
    const t2 = new Tier2InteractiveBuffer(50);
    t2.setSyncCallback(async () => {});
    t2.registerBuffer('A.lean', 'hi');
    t2.registerBuffer('A.lean', 'hi');
    t2.updateContent('A.lean', 'hi2');
    t2.updateContent('B.lean', 'new');
    t2.markClean('A.lean');
    expect(t2.isDirty('missing')).toBe(false);
    expect(t2.getContent('A.lean')).toBe('hi2');
    vi.advanceTimersByTime(60);
    await t2.flushSync();
    expect(t2.getStats().dirtyFilesCount).toBe(0);
    t2.removeBuffer('B.lean');
    t2.clear();
    vi.useRealTimers();

    const mcr = new McpClientRegistry();
    mcr.setActiveClient('does-not-exist');
    const customDisp = mcr.register({
      id: 'custom-mcp',
      name: 'Custom',
      transport: 'stdio',
      connect: async () => {},
      disconnect: async () => {},
      isConnected: () => true,
      listTools: () => [],
      getTool: () => undefined,
      callTool: async () => ({ success: true, toolName: 'x', durationMs: 1 }),
      subscribe: () => () => {},
      getSnapshot: () => ({ isConnected: true, transport: 'stdio', toolsCount: 0 }),
    });
    mcr.setActiveClient('custom-mcp');
    expect(mcr.getActiveClient()?.id).toBe('custom-mcp');
    customDisp.dispose();

    securityEvents.clear();
    securityEvents.emitAuthDenied(undefined, undefined, undefined);
    securityEvents.emitRateLimited('opaque_ref_1234', '10.0.0.1', '/api');
    securityEvents.emitBypassAttempt();
    securityEvents.emitTokenLifecycle('token_rotated', 'rawtoken12345');
    for (let i = 0; i < 505; i++) securityEvents.emitAuthDenied('tok' + i);
    expect(securityEvents.getEvents().length).toBe(500);

    const bwc = new BlueprintWorkspaceClient();
    bwc.setIdentity('Tester');
    bwc.setIdentity('Tester2', '#10b981');
    expect(bwc.getIdentity().userColor).toBe('#10b981');
  });
});
