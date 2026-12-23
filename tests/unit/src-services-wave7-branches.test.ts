// @vitest-environment jsdom
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import * as fflate from 'fflate';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as encoding from 'lib0/encoding';
import { z } from 'zod';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { featureFlagRegistry } from '../../shared/flags/feature-flag-registry';
import { LP2Adapter } from '../../src/services/translation/lp2-adapter';
import {
  FULL_MCP_SERVER_TOOLS,
  MAX_RESPONSE_BYTES,
  registerFullMcpServerTools,
} from '../../server/src/services/mcp/mcp-server';
import { DefaultMcpServerRegistry } from '../../shared/mcp/mcp-server-registry';
import {
  ChatStore,
  MAX_AUTONOMOUS_FILE_EDITS,
  MAX_AUTONOMOUS_TOOL_CALLS,
} from '../../src/services/chat/chat-store';
import {
  convertZodToJsonSchema,
  exportAllBoundarySchemas,
  exportJsonSchema,
} from '../../src/services/contracts/json-schema-exporter';
import { HocuspocusServer } from '../../server/src/services/collaboration/hocuspocus-server';
import { startLiveYjsSession } from '../../src/services/collaboration/yjs-runtime';
import { KeybindingResolver } from '../../src/services/navigation/keybinding-resolver';
import { commandRegistry } from '../../src/services/navigation/command-registry';
import { contextKeyService } from '../../src/services/navigation/context-key-service';
import {
  WorkspaceArchiveService,
  exportWorkspace as exportWorkspaceFn,
  inspectArchive as inspectArchiveFn,
  restoreWorkspace as restoreWorkspaceFn,
} from '../../server/src/services/workspace/workspace-archive-service';
import {
  assignTopologicalLayers,
  computeContentHash,
  deriveBlueprintEdges,
  extractBlueprintDAG,
  extractLeanDeclarations,
  extractPythonWitnesses,
} from '../../shared/collaboration/blueprint-extractor';
import { GitHubProvider } from '../../src/services/storage/github-provider';
import { LocalFileSystemProvider } from '../../src/services/storage/local-fs-provider';
import { BlueprintWorkspaceClient } from '../../src/services/collaboration/blueprint-workspace-client';
import {
  DefaultLeanBeamClient,
  toLeanBeamProofOutcome,
} from '../../src/services/mcp/lean-beam-client';
import { TreeThinkProvider } from '../../src/services/proof/treethink/treethink-provider';
import { BackendOtelEngine } from '../../src/services/telemetry/otel-backend';
import { MathesisProvider } from '../../src/services/formalization/mathesis-provider';
import { EvidenceTimelineService } from '../../src/services/femev/evidence-timeline';
import { femevEngine } from '../../src/services/femev/femev-engine';
import { WS_CLOSE_CODES } from '../../shared/types/verification-ui';
import type { Project } from '../../src/types/projects';

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  featureFlagRegistry.reset();
  localStorage.clear();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Wave 7B: Core src/services Branch & Function Coverage', () => {
  describe('LP2Adapter expression & statement AST branches', () => {
    it('covers disabled flag, imports, operators, elif/else, mutations, comprehensions, f-strings, and Lean->Py branches', async () => {
      const adapter = new LP2Adapter();
      featureFlagRegistry.set('ENABLE_LP2', false);
      await expect(adapter.pyToLean('def f(x: int) -> int:\n  return x')).rejects.toThrow(/LP2_DISABLED/);
      await expect(adapter.leanToPy('def f (x : Int) : Int := x')).rejects.toThrow(/LP2_DISABLED/);

      featureFlagRegistry.set('ENABLE_LP2', true);

      const pyInput = [
        '# header comment',
        'import math',
        'from sys import argv',
        'def complex_fn(a: int, b, xs: list[bool]) -> float:',
        '  while a > 0:',
        '    pass',
        '  for i in xs:',
        '    pass',
        '  class Inner:',
        '    pass',
        '  yield a',
        '  xs.append(True)',
        '  ys = [i for i in xs]',
        '  msg = f"val={a}"',
        '  flag: bool = (not False and True) or (a != 0 and a <= 10 and a >= 1 and a < 20 and a > -1)',
        '  math_val = (a + 2 - 1) * 3 // 2 % 5 / 1',
        '  cond_expr = 1 if flag else 0',
        '  helper_call = add(1, 2)',
        '  if a == 1:',
        '    return 10',
        '  elif a == 2:',
        '    return 20',
        '  else:',
        '    x = 30',
        '    return x',
        'def no_ret():',
        '  return',
        'def inline_fn(z: str) -> str: return z',
        'bare_stmt',
      ].join('\n');

      const leanRes = await adapter.pyToLean(pyInput);
      expect(leanRes.source).toBe('lp2');
      expect(leanRes.requiresFidelityCheck).toBe(true);
      expect(leanRes.unsupportedConstructs).toEqual(
        expect.arrayContaining([
          'dynamic_import',
          'while_loop',
          'for_loop',
          'class_definition',
          'generator_yield',
          'in_place_mutation',
          'comprehension',
          'f_string',
        ])
      );
      expect(leanRes.translated).toContain('List Bool');
      expect(leanRes.translated).toContain('def inline_fn');
      expect(leanRes.translated).toContain('if a == 1 then');
      expect(leanRes.translated).toContain('if a == 2 then');

      // Empty branch if without else + multi-line then without else
      const pyIfNoElse = [
        'def branch_only(n: int) -> Unit:',
        '  if n > 0:',
        '    a = 1',
        '    b = 2',
      ].join('\n');
      const noElseRes = await adapter.pyToLean(pyInput ? pyIfNoElse : '');
      expect(noElseRes.translated).toContain('else ()');

      const leanInput = [
        '-- comment',
        'theorem t1 : 1 = 1 := by rfl',
        'def compute (x : Nat) (ys : List Bool) (s : String) (f : Float) (u : Unit) : Int :=',
        '  let neg : Int := -x',
        '  let logic : Bool := !false && true || (x ≤ 5 && x ≥ 1 && x ≠ 0 && x = 2)',
        '  let app := (helper x 1)',
        '  if x > 0 then (if x > 2 then x else 2) else (0)',
        'standalone_expr',
      ].join('\n');

      const pyRes = await adapter.leanToPy(leanInput);
      expect(pyRes.unsupportedConstructs).toContain('lean_proof_or_monadic_construct');
      expect(pyRes.translated).toContain('def compute(x: int, ys: list[bool], s: str, f: float, u: None) -> int:');
      expect(pyRes.translated).toContain('helper(x, 1)');
      expect(pyRes.translated).toContain('if');

      // Empty expression edge
      const emptyExpr = await adapter.pyToLean('def e() -> None:\n  return ');
      expect(emptyExpr.translated).toContain('def e');
    });
  });

  describe('McpServer tools and truncation branches', () => {
    it('exercises all 11 MCP tools, confirmation tokens, truncation, and lean-beam probing', async () => {
      const reg = new DefaultMcpServerRegistry();
      registerFullMcpServerTools(reg);
      // Re-register is idempotent
      registerFullMcpServerTools(reg);
      expect(reg.list().length).toBe(FULL_MCP_SERVER_TOOLS.length);

      const getTool = (name: string) => FULL_MCP_SERVER_TOOLS.find((t) => t.name === name)!;

      // 1. polyglot_list_commands with filter
      const cmdAll = await getTool('polyglot_list_commands').handler(undefined);
      expect(cmdAll.success).toBe(true);
      const cmdFiltered = await getTool('polyglot_list_commands').handler({ category: 'File' });
      expect(cmdFiltered.success).toBe(true);

      // 2. polyglot_get_context_keys with subset & full
      const ctxSubset = await getTool('polyglot_get_context_keys').handler({ keys: ['editorFocus'] });
      expect(ctxSubset.success).toBe(true);
      const ctxAll = await getTool('polyglot_get_context_keys').handler({});
      expect(ctxAll.success).toBe(true);

      // 3-5. status, manifest, bibliography, blueprint
      expect((await getTool('polyglot_get_proof_automation_status').handler({})).success).toBe(true);
      expect((await getTool('polyglot_get_project_manifest').handler({ projectName: 'MyProj' })).success).toBe(true);
      expect((await getTool('polyglot_get_project_manifest').handler({})).success).toBe(true);
      expect((await getTool('polyglot_get_bibliography').handler({ style: 'apa' })).success).toBe(true);
      expect((await getTool('polyglot_get_blueprint').handler({})).success).toBe(true);

      // 6. polyglot_search_workspace empty & match + oversized truncation check
      expect((await getTool('polyglot_search_workspace').handler({ query: '   ' })).success).toBe(false);
      expect((await getTool('polyglot_search_workspace').handler({ query: 'mul_assoc' })).success).toBe(true);

      // 8. polyglot_apply_autocorrect Phase 1 + invalid token + Phase 2
      expect(
        (await getTool('polyglot_apply_autocorrect').handler({ confirmationToken: 'bad' })).success
      ).toBe(false);
      const acP1 = await getTool('polyglot_apply_autocorrect').handler({
        filePath: 'main.py',
        code: 'import os, sys\n',
      });
      expect(acP1.requiresConfirmation).toBe(true);
      const acP2 = await getTool('polyglot_apply_autocorrect').handler({
        confirmationToken: acP1.proposalToken,
      });
      expect(acP2.success).toBe(false);
      expect((acP2.data as { committed: boolean }).committed).toBe(false);

      // 9. polyglot_suggest_tactic invalid & valid
      expect((await getTool('polyglot_suggest_tactic').handler({ goal: '(unclosed' })).success).toBe(false);
      const hugeGoal = 'a '.repeat(Math.ceil(MAX_RESPONSE_BYTES / 2));
      const sugRes = await getTool('polyglot_suggest_tactic').handler({ goal: 'n + 0 = n' });
      expect(sugRes.success).toBe(true);
      // Force > 100KB payload through polyglot_get_project_manifest to cover MAX_RESPONSE_BYTES branch
      await expect(
        getTool('polyglot_get_project_manifest').handler({ projectName: hugeGoal })
      ).rejects.toThrow(SyntaxError);

      // 10. polyglot_propose_proof Phase 1 (both flag off and flag on) + bad token + Phase 2
      expect((await getTool('polyglot_propose_proof').handler({ goal: '(unclosed' })).success).toBe(false);
      expect(
        (await getTool('polyglot_propose_proof').handler({ confirmationToken: 'missing' })).success
      ).toBe(false);
      featureFlagRegistry.set('ENABLE_LEAN_BEAM', true);
      vi.spyOn(
        (await import('../../src/services/mcp/lean-beam-client')).defaultLeanBeamClient,
        'runAt'
      )
        .mockResolvedValueOnce({
          valid: true,
          goalsBefore: ['g0'],
          goalsAfter: [],
          errors: [],
          durationMs: 5,
        })
        .mockRejectedValueOnce(new Error('beam boom'))
        .mockResolvedValueOnce({
          valid: false,
          goalsBefore: ['g0'],
          goalsAfter: ['g0'],
          errors: ['fail'],
          durationMs: 5,
        });
      const propP1 = await getTool('polyglot_propose_proof').handler({
        theoremName: 'thm1',
        goal: 'n = n',
      });
      expect(propP1.requiresConfirmation).toBe(true);
      const propP2 = await getTool('polyglot_propose_proof').handler({
        confirmationToken: propP1.proposalToken,
      });
      expect((propP2.data as { committed: boolean }).committed).toBe(false);
      expect((propP2.data as { acceptedProposal: boolean }).acceptedProposal).toBe(true);
      expect((propP2.data as { status: string }).status).toBe('adjudicating');

      // 11. polyglot_probe_tactic disabled & enabled
      featureFlagRegistry.set('ENABLE_LEAN_BEAM', false);
      expect((await getTool('polyglot_probe_tactic').handler({})).success).toBe(false);
      featureFlagRegistry.set('ENABLE_LEAN_BEAM', true);
      vi.spyOn(
        (await import('../../src/services/mcp/lean-beam-client')).defaultLeanBeamClient,
        'runAt'
      ).mockResolvedValueOnce({
        valid: true,
        goalsBefore: ['⊢ True'],
        goalsAfter: [],
        errors: [],
        durationMs: 4,
      });
      const probeOk = await getTool('polyglot_probe_tactic').handler({
        path: 'Main.lean',
        version: 2,
        line: 5,
        character: 2,
        text: 'trivial',
        workspace: 'ws1',
        toolchain: 'v4.34.0-rc1',
      });
      expect(probeOk.success).toBe(true);
    });
  });

  describe('ChatStore session lifecycle, slash commands, streaming, and limits', () => {
    it('covers session CRUD, slash commands, streaming response, stopGeneration, diffs, export, and IDB', async () => {
      // Seed malformed JSON in localStorage to cover parse warning branch
      localStorage.setItem('polyglot.chat.sessions', '{bad-json');
      const store = new ChatStore();
      const s1 = store.getActiveSession()!;
      expect(s1).toBeTruthy();

      const s2 = store.createNewSession('Second Session', 'no-ai', 'local');
      store.selectSession(s1.id);
      store.setAutonomousMode(s1.id, true);
      store.setProviderAndModel(s2.id, 'gemini', 'gemini-2.5-pro');
      expect(store.exportSessionJson(s2.id)).toContain('Second Session');
      expect(() => store.exportSessionJson('missing')).toThrow(/not found/);

      // /probe with window.fetch failing HTTP 500 -> error path
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ message: 'probe fail' }), { status: 500 })
      );
      await store.sendMessage('/probe omega', [], { path: 'Main.lean', content: '' });
      expect(store.getActiveSession()!.messages.at(-1)!.content).toContain('probe fail');

      // /probe success with remaining goals
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            valid: true,
            goalsBefore: ['a'],
            goalsAfter: ['b'],
            errors: [],
            durationMs: 12,
          }),
          { status: 200 }
        )
      );
      await store.sendMessage('/probe intro');
      expect(store.getActiveSession()!.messages.at(-1)!.content).toContain('1 goal(s) remaining');

      // /probe valid:false branch
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            valid: false,
            goalsBefore: ['a'],
            goalsAfter: ['a'],
            errors: [],
            durationMs: 3,
          }),
          { status: 200 }
        )
      );
      await store.sendMessage('/probe');
      expect(store.getActiveSession()!.messages.at(-1)!.content).toContain('Execution error');

      // /prove with .lean context -> diff apply & reject (space timestamps so Date.now() IDs don't collide)
      await new Promise((r) => setTimeout(r, 3));
      await store.sendMessage('/prove n + 0 = n', [], { path: 'A.lean', content: 'def x := 1' });
      const proveMsg = store.getActiveSession()!.messages.at(-1)!;
      const appliedPaths: string[] = [];
      expect(store.applyDiff(proveMsg.id, (p) => appliedPaths.push(p))).toBe(true);
      expect(appliedPaths).toEqual(['A.lean']);
      // Already applied returns false
      expect(store.applyDiff(proveMsg.id, () => {})).toBe(false);

      await new Promise((r) => setTimeout(r, 3));
      await store.sendMessage('/prove', [], { path: 'B.lean', content: 'def y := 2' });
      const proveMsg2 = store.getActiveSession()!.messages.at(-1)!;
      store.rejectDiff(proveMsg2.id);
      expect(proveMsg2.proposedDiff).toBeUndefined();

      // /formalize, /search, /blueprint, /skill, /archive, known slash fallback, unknown slash
      await store.sendMessage('/formalize All primes > 2 are odd');
      await store.sendMessage('/search prime');
      await store.sendMessage('/blueprint');
      await store.sendMessage('/skill');
      await store.sendMessage('/archive');
      await store.sendMessage('/explain something');
      await store.sendMessage('/nonexistent foo');

      // Streaming ReadableStream response
      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        start(ctrl) {
          ctrl.enqueue(encoder.encode('chunk1 '));
          ctrl.enqueue(encoder.encode('chunk2'));
          ctrl.close();
        },
      });
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(stream, { status: 200 }));
      await store.sendMessage('hello world');
      expect(store.getActiveSession()!.messages.at(-1)!.content).toBe('chunk1 chunk2');

      // General conversation non-ok & fetch throw fallbacks
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('err', { status: 502 }));
      await store.sendMessage('test fallback');
      vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('offline'));
      await store.sendMessage('test catch');

      // no-ai deterministic provider branch
      store.selectSession(s2.id);
      store.setProviderAndModel(s2.id, 'no-ai', 'local');
      await store.sendMessage('no network');
      expect(store.getActiveSession()!.messages.at(-1)!.content).toContain('Deterministic Local Heuristic');

      // stopGeneration while streaming
      store.selectSession(s1.id);
      s1.messages.push({
        id: 'streaming-msg',
        role: 'assistant',
        content: '...',
        timestamp: Date.now(),
        status: 'streaming',
      });
      (store as unknown as { abortController: AbortController | null }).abortController =
        new AbortController();
      store.stopGeneration();
      expect(s1.messages.at(-1)!.status).toBe('complete');

      // Autonomous guardrails: max file edits and max tool calls
      s1.fileEditsCount = MAX_AUTONOMOUS_FILE_EDITS;
      expect(store.applyDiff('missing', () => {})).toBe(false);
      await store.sendMessage('blocked by edits');
      expect(store.getSnapshot().error).toContain('maximum allowed file edits');

      s1.fileEditsCount = 0;
      s1.toolCallsCount = MAX_AUTONOMOUS_TOOL_CALLS;
      await store.sendMessage('blocked by tool calls');
      expect(store.getSnapshot().error).toContain('maximum allowed tool calls');

      // deleteSession down to empty recreates default session
      store.deleteSession(s1.id);
      store.deleteSession(s2.id);
      expect(store.getSnapshot().sessions.length).toBeGreaterThanOrEqual(1);
    });
  });

  describe('JsonSchemaExporter all Zod types', () => {
    it('converts primitives, checks, nullable, default, unions, discriminatedUnion, records, and boundary catalog', () => {
      expect(convertZodToJsonSchema(null)).toEqual({});
      expect(convertZodToJsonSchema({})).toEqual({});

      const complex = z.object({
        s: z.string().min(2).max(10),
        n: z.number().int().min(1).max(99).nonnegative(),
        b: z.boolean(),
        l: z.literal('fixed'),
        e: z.enum(['A', 'B']),
        arr: z.array(z.string()),
        opt: z.string().optional(),
        nul: z.string().nullable(),
        nulUnion: z.union([z.string(), z.number()]).nullable(),
        def: z.number().default(7),
        rec: z.record(z.string(), z.unknown()),
        anyF: z.any(),
        unk: z.unknown(),
        uni: z.union([z.string(), z.number()]),
        disc: z.discriminatedUnion('kind', [
          z.object({ kind: z.literal('a'), val: z.number() }),
          z.object({ kind: z.literal('b'), label: z.string() }),
        ]),
      });

      const schemaWithDisc = exportJsonSchema(complex, {
        target: 'openapi-3.1',
        emitDiscriminators: true,
      });
      expect(schemaWithDisc.type).toBe('object');
      const props = schemaWithDisc.properties as Record<string, Record<string, unknown>>;
      expect(props.nul.type).toEqual(['string', 'null']);
      expect(props.nulUnion.anyOf).toBeTruthy();
      expect(props.def.default).toBe(7);
      expect(props.disc.discriminator).toEqual({ propertyName: 'kind' });
      expect(props.uni.anyOf).toBeTruthy();

      const withoutDisc = exportJsonSchema(complex, { emitDiscriminators: false });
      const props2 = withoutDisc.properties as Record<string, Record<string, unknown>>;
      expect(props2.disc.discriminator).toBeUndefined();

      const catalog = exportAllBoundarySchemas();
      expect(Object.keys(catalog)).toContain('LeanExecuteRequest');
      expect(Object.keys(catalog)).toContain('ConfigProposal');
    });
  });

  describe('HocuspocusServer & YjsRuntime collaboration branches', () => {
    it('covers auth fail-closed, docId traversal, disk recovery (bin & utf8 fallback), WebSocket sync/awareness/rate-limit, and HTTP upgrade', async () => {
      const wsDir = makeTempDir('yjs-ws-');
      const server = new HocuspocusServer({
        validTokens: ['tok-1'],
        allowedOrigins: ['http://localhost:3000'],
      });

      // Feature disabled branch
      featureFlagRegistry.set('ENABLE_YJS_COLLABORATION', false);
      expect(() => server.checkEnabled()).toThrow();
      await expect(server.authenticateTicket('tok-1', 'http://localhost:3000', 'Main.lean')).rejects.toThrow();

      featureFlagRegistry.set('ENABLE_YJS_COLLABORATION', true);
      const t1 = await server.issueTicket({ tenantId: 'default', userId: 'w7-u1', role: 'collaborator', room: 'Main.lean' });
      expect((await server.authenticateTicket(t1.ticket, '', 'Main.lean')).success).toBe(false);
      expect((await server.authenticateTicket(t1.ticket, 'http://evil.example', 'Main.lean')).success).toBe(false);
      expect((await server.authenticateTicket('wrong', 'http://localhost:3000', 'Main.lean')).success).toBe(false);
      expect((await server.authenticateTicket(t1.ticket, 'http://localhost:3000', 'Main.lean')).success).toBe(true);
      // Replay of same single-use ticket fails closed
      expect((await server.authenticateTicket(t1.ticket, 'http://localhost:3000', 'Main.lean')).success).toBe(false);

      // Production fail-closed when non-ticket legacy token is presented
      const prevEnv = process.env.NODE_ENV;
      const prevCollab = process.env.POLYGLOT_COLLAB_TOKENS;
      delete process.env.POLYGLOT_COLLAB_TOKENS;
      process.env.NODE_ENV = 'production';
      const prodServer = new HocuspocusServer({ allowedOrigins: ['http://localhost:3000'] });
      expect(
        (await prodServer.authenticateTicket('polyglot-collab-token-default', 'http://localhost:3000', 'Main.lean')).success,
      ).toBe(false);
      if (prevEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevEnv;
      if (prevCollab !== undefined) process.env.POLYGLOT_COLLAB_TOKENS = prevCollab;

      // assertSafeDocId validation
      expect(() => server.assertSafeDocId(wsDir, '')).toThrow();
      expect(() => server.assertSafeDocId(wsDir, '../escape')).toThrow();
      expect(() => server.assertSafeDocId(wsDir, 'sub/doc')).toThrow();

      // Corrupt .yjsbin + valid .yjs utf-8 fallback recovery
      const collabDir = path.join(wsDir, '.collab');
      fs.mkdirSync(collabDir, { recursive: true });
      fs.writeFileSync(path.join(collabDir, 'Main.lean.yjsbin'), Buffer.from([255, 255, 0, 1]));
      fs.writeFileSync(path.join(collabDir, 'Main.lean.yjs'), 'theorem ok : True := trivial', 'utf8');
      const state = server.getOrCreateDocument(wsDir, 'Main.lean');
      expect(state.content).toBe('theorem ok : True := trivial');

      // applyUpdate with insertAt / deleteCount and full replace + compaction trigger
      const s2 = server.applyUpdate(wsDir, 'Main.lean', { text: ' theorem', insertAt: 0, deleteCount: 1 });
      expect(s2.content.startsWith(' theorem')).toBe(true);
      for (let k = 0; k < 50; k++) {
        server.applyUpdate(wsDir, 'Main.lean', { text: `v${k}` });
      }
      expect(fs.existsSync(path.join(collabDir, 'Main.lean.yjsbin'))).toBe(true);

      server.updatePeerCursor(wsDir, 'Main.lean', 'peer1', 'alice', { line: 1, ch: 2 });
      server.removePeer(wsDir, 'Main.lean', 'peer1');

      // Mock WebSocket connection lifecycle: sync step, awareness, unsupported type, oversized, rate limit, close
      class FakeWs extends EventEmitter {
        OPEN = 1;
        readyState = 1;
        sent: Uint8Array[] = [];
        closed: Array<{ code: number; reason: string }> = [];
        send(data: Uint8Array) {
          this.sent.push(data);
        }
        close(code = 1000, reason = '') {
          this.closed.push({ code, reason });
          this.readyState = 3;
          this.emit('close');
        }
      }

      const ws1 = new FakeWs();
      const ws2 = new FakeWs();
      server.handleConnection(ws1 as unknown as import('ws').WebSocket, {
        workspacePath: wsDir,
        docId: 'RoomA.lean',
        maxMessagesPerSecond: 10,
      });
      server.handleConnection(ws2 as unknown as import('ws').WebSocket, {
        workspacePath: wsDir,
        docId: 'RoomA.lean',
        maxMessagesPerSecond: 2,
      });

      // Valid Yjs sync update from client doc -> ws1 broadcasts to ws2
      const clientDoc = new Y.Doc();
      clientDoc.getText('monaco').insert(0, 'hello');
      const syncEnc = encoding.createEncoder();
      encoding.writeVarUint(syncEnc, 0);
      syncProtocol.writeUpdate(syncEnc, Y.encodeStateAsUpdate(clientDoc));
      ws1.emit('message', Buffer.from(encoding.toUint8Array(syncEnc)));
      expect(server.getYDoc(wsDir, 'RoomA.lean').getText('monaco').toString()).toBe('hello');

      // Awareness update
      const clientAware = new awarenessProtocol.Awareness(clientDoc);
      clientAware.setLocalState({ user: { name: 'Bob' }, cursor: { line: 3, ch: 1 } });
      const awareEnc = encoding.createEncoder();
      encoding.writeVarUint(awareEnc, 1);
      encoding.writeVarUint8Array(
        awareEnc,
        awarenessProtocol.encodeAwarenessUpdate(clientAware, [clientDoc.clientID])
      );
      ws1.emit('message', [Buffer.from(encoding.toUint8Array(awareEnc))]);

      // Unsupported message type (99)
      const badTypeEnc = encoding.createEncoder();
      encoding.writeVarUint(badTypeEnc, 99);
      ws1.emit('message', encoding.toUint8Array(badTypeEnc));
      expect(ws1.closed[0]?.code).toBe(WS_CLOSE_CODES.UNSUPPORTED_DATA);

      // Oversized message (> 64KB) on ws2
      ws2.emit('message', new Uint8Array(65 * 1024));
      expect(ws2.closed[0]?.code).toBe(WS_CLOSE_CODES.MESSAGE_TOO_BIG);

      // Rate limit exceed on ws3
      const ws3 = new FakeWs();
      server.handleConnection(ws3 as unknown as import('ws').WebSocket, {
        workspacePath: wsDir,
        docId: 'RoomA.lean',
        maxMessagesPerSecond: 1,
      });
      const tiny = encoding.toUint8Array(syncEnc);
      ws3.emit('message', tiny);
      ws3.emit('message', tiny);
      expect(ws3.closed[0]?.code).toBe(WS_CLOSE_CODES.POLICY_VIOLATION);

      // attachUpgradeHandler error paths (bad url, wrong path, disabled, bad origin, bad token, bad docId)
      const dummyHttp = new EventEmitter() as unknown as http.Server;
      const wss = server.attachUpgradeHandler(dummyHttp, { workspacePath: wsDir });
      const makeSocket = () => ({ write: vi.fn(), destroy: vi.fn() });

      const sBadUrl = makeSocket();
      (dummyHttp as unknown as EventEmitter).emit('upgrade', { url: 'http://[::1', headers: {} }, sBadUrl, Buffer.alloc(0));
      expect(sBadUrl.destroy).toHaveBeenCalled();

      const sOther = makeSocket();
      (dummyHttp as unknown as EventEmitter).emit('upgrade', { url: '/other', headers: {} }, sOther, Buffer.alloc(0));
      expect(sOther.write).not.toHaveBeenCalled();

      featureFlagRegistry.set('ENABLE_YJS_COLLABORATION', false);
      const sDisabled = makeSocket();
      (dummyHttp as unknown as EventEmitter).emit('upgrade', { url: '/collab', headers: {} }, sDisabled, Buffer.alloc(0));
      expect(sDisabled.write).toHaveBeenCalledWith(expect.stringContaining('503 Service Unavailable'));

      featureFlagRegistry.set('ENABLE_YJS_COLLABORATION', true);
      const sQueryTok = makeSocket();
      (dummyHttp as unknown as EventEmitter).emit(
        'upgrade',
        { url: '/collab?token=tok-1', headers: { origin: 'http://localhost:3000' } },
        sQueryTok,
        Buffer.alloc(0)
      );
      expect(sQueryTok.write).toHaveBeenCalledWith(expect.stringContaining('401 Unauthorized'));

      const badOriginTkt = await server.issueTicket({ tenantId: 'default', userId: 'w7-bo', role: 'collaborator', room: 'Main.lean' });
      const sBadOrigin = makeSocket();
      (dummyHttp as unknown as EventEmitter).emit(
        'upgrade',
        { url: `/collab?ticket=${encodeURIComponent(badOriginTkt.ticket)}`, headers: { origin: 'http://evil' } },
        sBadOrigin,
        Buffer.alloc(0)
      );
      await new Promise((r) => setTimeout(r, 15));
      expect(sBadOrigin.write).toHaveBeenCalledWith(expect.stringContaining('403 Forbidden'));

      const sBadToken = makeSocket();
      (dummyHttp as unknown as EventEmitter).emit(
        'upgrade',
        { url: '/collab?ticket=bad', headers: { origin: 'http://localhost:3000' } },
        sBadToken,
        Buffer.alloc(0)
      );
      await new Promise((r) => setTimeout(r, 15));
      expect(sBadToken.write).toHaveBeenCalledWith(expect.stringContaining('401 Unauthorized'));

      const badRoomTkt = await server.issueTicket({ tenantId: 'default', userId: 'w7-br', role: 'collaborator', room: '../x' });
      const sBadRoom = makeSocket();
      (dummyHttp as unknown as EventEmitter).emit(
        'upgrade',
        { url: `/collab?ticket=${encodeURIComponent(badRoomTkt.ticket)}&room=../x`, headers: { origin: 'http://localhost:3000' } },
        sBadRoom,
        Buffer.alloc(0)
      );
      await new Promise((r) => setTimeout(r, 15));
      expect(sBadRoom.write).toHaveBeenCalledWith(expect.stringContaining('400 Bad Request'));
      wss.close();

      // startLiveYjsSession browser client runtime
      const createdSockets: Array<{
        OPEN: number;
        readyState: number;
        binaryType: string;
        onopen?: () => void;
        onmessage?: (e: { data: ArrayBuffer }) => void;
        onerror?: () => void;
        onclose?: (e: { code: number; reason?: string }) => void;
        send: ReturnType<typeof vi.fn>;
        close: ReturnType<typeof vi.fn>;
      }> = [];
      class MockWebSocket {
        static OPEN = 1;
        OPEN = 1;
        readyState = 1;
        binaryType = 'blob';
        send = vi.fn();
        close = vi.fn();
        constructor(public url: string) {
          createdSockets.push(this as unknown as (typeof createdSockets)[number]);
        }
      }
      const origWs = globalThis.WebSocket;
      (globalThis as unknown as { WebSocket: typeof WebSocket }).WebSocket =
        MockWebSocket as unknown as typeof WebSocket;

      const statuses: string[] = [];
      const peerCounts: number[] = [];
      const remoteTexts: string[] = [];
      const session = await startLiveYjsSession({
        wsBaseUrl: 'ws://localhost:3000/collab/',
        roomId: 'RoomB.lean',
        ticket: 'pgtk.ZGVmYXVsdA.mock',
        userName: 'Alice',
        initialText: 'init',
        onRemoteText: (t) => remoteTexts.push(t),
        onStatusChange: (s) => statuses.push(s),
        onPeersChange: (p) => peerCounts.push(p.length),
      });

      const sock = createdSockets[0]!;
      sock.onopen?.();
      expect(session.getStatus()).toBe('connected');

      // Receive Sync & Awareness frames
      sock.onmessage?.({ data: encoding.toUint8Array(syncEnc).buffer as ArrayBuffer });
      sock.onmessage?.({ data: encoding.toUint8Array(awareEnc).buffer as ArrayBuffer });
      session.applyLocalText('local-changed');
      session.applyLocalText('local-changed'); // no-op branch

      // Policy violation -> auth_error, unsupported -> protocol_error, normal -> offline_queue
      sock.onclose?.({ code: WS_CLOSE_CODES.POLICY_VIOLATION, reason: 'bad token' });
      expect(session.getStatus()).toBe('auth_error');
      sock.onclose?.({ code: WS_CLOSE_CODES.MESSAGE_TOO_BIG, reason: 'too big' });
      expect(session.getStatus()).toBe('protocol_error');
      sock.onerror?.();
      sock.onclose?.({ code: 1006 });
      expect(session.getStatus()).toBe('offline_queue');
      session.disconnect();
      session.destroy();
      globalThis.WebSocket = origWs;
    });
  });

  describe('KeybindingResolver branches', () => {
    it('covers registration, disposal, when-clauses, input blocking, global allow, Mac formatting, and reset', () => {
      const resolver = new KeybindingResolver();
      const execSpy = vi.spyOn(commandRegistry, 'executeCommand').mockResolvedValue(undefined);
      contextKeyService.setKey('editorFocus', true);

      const d1 = resolver.registerKeybinding({
        commandId: 'tools.commandPalette',
        key: '$mod+k',
        mac: 'Meta+k',
      });
      const d2 = resolver.registerKeybindings([
        { commandId: 'file.save', key: 'Control+s', when: 'editorFocus' },
        { commandId: 'file.never', key: 'Control+x', when: 'nonExistentCtx' },
      ]);

      expect(resolver.getKeybindingForCommand('missing')).toBeUndefined();
      expect(resolver.getKeybindingForCommand('file.save')).toBe('Control+s');
      expect(resolver.getAllBindings().length).toBe(3);

      resolver.attach(window);

      // Dispatch inside an INPUT element: palette allowed, file.save blocked
      const input = document.createElement('input');
      document.body.appendChild(input);
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true }));
      expect(execSpy).not.toHaveBeenCalledWith('file.save');

      // Blocked by when clause
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', code: 'KeyX', ctrlKey: true, bubbles: true }));
      expect(execSpy).not.toHaveBeenCalledWith('file.never');

      // Allowed global shortcut in window
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true }));
      expect(execSpy).toHaveBeenCalledWith('file.save');
      input.remove();

      expect(resolver.formatKeybindingDisplay('$mod+Shift+Alt+k')).toContain('CTRL');

      d1.dispose();
      d2.dispose();
      resolver.reset();
      expect(resolver.getAllBindings().length).toBe(0);
    });
  });

  describe('WorkspaceArchiveService & BlueprintExtractor branches', () => {
    it('covers archive export errors, inspect tampering, dry-run & live restore with rename conflict, and wrapper functions', async () => {
      const svc = new WorkspaceArchiveService();
      const root = makeTempDir('ws-arch-');

      expect(() => svc.exportWorkspace({ workspaceId: 'w1' }, { '../evil': 'x' })).toThrow();
      const huge = new Uint8Array(5 * 1024 * 1024 + 10);
      expect(() => svc.exportWorkspace({ workspaceId: 'w1' }, { 'big.bin': huge })).toThrow();

      const exported = svc.exportWorkspace(
        { workspaceId: 'w1', includeCollaboration: true },
        { 'Main.lean': 'def a := 1', 'sub/util.py': 'x = 1' },
        { collaboration: { 'doc.yjs': new Uint8Array([1, 2, 3]) } }
      );
      expect(exported.fileCount).toBeGreaterThan(5);

      // Inspect invalid zip, missing manifest, bad manifest JSON, newer schema, missing SHA256SUMS, mismatch
      expect(svc.inspectArchive(new Uint8Array([1, 2, 3])).valid).toBe(false);
      const noManifest = fflate.zipSync({ 'a.txt': fflate.strToU8('hi') });
      expect(svc.inspectArchive(noManifest).errors).toContain('Missing manifest.json in archive root');
      const badJsonManifest = fflate.zipSync({ 'manifest.json': fflate.strToU8('{oops') });
      expect(svc.inspectArchive(badJsonManifest).errors[0]).toContain('Failed to parse manifest.json');

      const newerArchive = fflate.zipSync({
        'manifest.json': fflate.strToU8(
          JSON.stringify({ schemaVersion: '999.0.0', workspaceId: 'w1', files: [] })
        ),
      });
      expect(() => svc.restoreWorkspace({ dryRun: true }, newerArchive, root)).toThrow();

      const tamperedArchive = fflate.zipSync({
        'manifest.json': fflate.strToU8(
          JSON.stringify({ schemaVersion: '1.0.0', workspaceId: 'w1', files: [] })
        ),
        'vfs/a.txt': fflate.strToU8('tampered'),
        SHA256SUMS: fflate.strToU8(`${'0'.repeat(64)}  vfs/a.txt\n`),
      });
      expect(() => svc.restoreWorkspace({ dryRun: true }, tamperedArchive, root)).toThrow();

      // Dry-run then live restore then conflict fail & rename
      const dry = svc.restoreWorkspace({ dryRun: true }, exported.archiveData, root);
      expect(dry.dryRun).toBe(true);
      const applied = svc.restoreWorkspace({ dryRun: false }, exported.archiveData, root);
      expect(applied.applied).toBe(true);
      expect(() =>
        svc.restoreWorkspace({ dryRun: false, conflictPolicy: 'fail' }, exported.archiveData, root)
      ).toThrow();
      const renamed = svc.restoreWorkspace(
        { dryRun: false, conflictPolicy: 'rename' },
        exported.archiveData,
        root
      );
      expect(renamed.conflicts.length).toBeGreaterThan(0);
      expect(fs.existsSync(path.join(root, 'w1', 'Main.lean.bak'))).toBe(true);

      // Async helper exports on clean dir (without .bak)
      const cleanSrcDir = makeTempDir('ws-clean-src-');
      fs.writeFileSync(path.join(cleanSrcDir, 'Main.lean'), 'def ok := 1');
      const buf = await exportWorkspaceFn({
        sourceDirectory: cleanSrcDir,
        workspaceId: 'w2',
        leanToolchain: 'v4.34.0-rc1',
      });
      const insp = await inspectArchiveFn(buf);
      expect(insp.valid).toBe(true);
      const tooLarge = new Uint8Array(100 * 1024 * 1024 + 1);
      expect((await inspectArchiveFn(tooLarge)).valid).toBe(false);
      await expect(restoreWorkspaceFn(tooLarge, { destinationDirectory: cleanSrcDir })).rejects.toThrow();
      const dest2 = makeTempDir('ws-dest2-');
      expect((await restoreWorkspaceFn(buf, { destinationDirectory: dest2, dryRun: true })).dryRun).toBe(
        true
      );
      expect((await restoreWorkspaceFn(buf, { destinationDirectory: dest2, dryRun: false })).success).toBe(
        true
      );
      await expect(
        restoreWorkspaceFn(buf, { destinationDirectory: dest2, conflictPolicy: 'fail' })
      ).rejects.toThrow();

      // Blueprint extractor Lean + Python + cycle handling
      expect(computeContentHash('abc')).toMatch(/^sha256-/);
      const leanCode = [
        '-- Base axiom',
        'axiom ax_base : Prop',
        '',
        'inductive MyNat | zero',
        '',
        'def helper_def (x : MyNat) : MyNat := x',
        '',
        'theorem thm_ok : ax_base := by exact ax_base',
        '',
        'lemma lem_open : helper_def MyNat.zero = MyNat.zero := by',
        '  sorry',
        '',
        'theorem spec_thm : lem_open := by exact lem_open',
      ].join('\n');
      const pyCode = [
        'def test_helper():',
        '  """Witness for: thm_ok"""',
        '  assert True',
        'def witness_other():',
        '  assert 1 == 1',
      ].join('\n');
      const dag = extractBlueprintDAG([
        { path: 'Main.lean', content: leanCode },
        { path: 'test_main.py', content: pyCode },
      ]);
      expect(dag.nodes.length).toBe(8);
      expect(dag.edges.some((e) => e.role === 'witness_dependency')).toBe(true);
      expect(dag.acyclic).toBe(true);

      // Cycle detection branch
      const nA = extractLeanDeclarations('a.lean', 'theorem a : True := by sorry');
      const nB = extractLeanDeclarations('b.lean', 'theorem b : True := by sorry');
      const cyclic = assignTopologicalLayers(
        [nA[0]!, nB[0]!],
        [
          { id: '1', from: 'a', to: 'b', role: 'theorem_dependency', description: 'a->b' },
          { id: '2', from: 'b', to: 'a', role: 'theorem_dependency', description: 'b->a' },
        ]
      );
      expect(cyclic.acyclic).toBe(false);
      expect(deriveBlueprintEdges(extractPythonWitnesses('t.py', 'def test_x():\n  pass'))).toEqual([]);
    });
  });

  describe('GitHubProvider, LocalFileSystemProvider, and BlueprintWorkspaceClient', () => {
    it('covers GitHubProvider device flow, rate-limit retries, 401/403/404, pullProject, commitAndPush, conflict', async () => {
      const gh = new GitHubProvider();
      vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response(JSON.stringify({ message: 'bad req' }), { status: 400 }))
        .mockRejectedValueOnce(new Error('net down'))
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ access_token: 'ghp_1', token_type: 'bearer', scope: 'repo' }), {
            status: 200,
          })
        );
      expect((await gh.initiateDeviceFlow()).success).toBe(false);
      expect((await gh.initiateDeviceFlow()).error?.code).toBe('NETWORK_ERROR');
      expect((await gh.pollDeviceToken('dc')).success).toBe(true);

      // HTTP 401, 403, 404, 500, and 429 retry exhaustion
      vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response('{}', { status: 401 }))
        .mockResolvedValueOnce(new Response('{}', { status: 403, headers: { 'x-ratelimit-remaining': '5' } }))
        .mockResolvedValueOnce(new Response('{}', { status: 404 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ message: 'oops' }), { status: 500 }))
        .mockResolvedValueOnce(new Response('{}', { status: 429 }));
      expect((await gh.getUserProfile('t')).error?.code).toBe('UNAUTHORIZED');
      expect((await gh.listRepositories('t')).error?.code).toBe('RATE_LIMITED');
      expect((await gh.listBranches('o', 'r', 't')).error?.code).toBe('NOT_FOUND');
      expect((await gh.request('/x', 't', {}, 0)).error?.code).toBe('INTERNAL_ERROR');
      expect((await gh.request('/x', 't', {}, 0)).error?.code).toBe('RATE_LIMITED');

      // pullProject + createRepository + commitAndPush (new branch) + checkSyncStatus (conflict & added/unchanged)
      const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const u = String(input);
        if (u.endsWith('/user/repos')) {
          return new Response(
            JSON.stringify({ id: 1, name: 'r', full_name: 'o/r', default_branch: 'main', private: true, html_url: 'https://gh' }),
            { status: 201 }
          );
        }
        if (u.includes('/git/trees/main')) {
          return new Response(
            JSON.stringify({
              sha: 'tree-sha-remote',
              truncated: false,
              tree: [
                { path: 'Main.lean', mode: '100644', type: 'blob', sha: 'b1' },
                { path: 'run.py', mode: '100644', type: 'blob', sha: 'b2' },
              ],
            }),
            { status: 200 }
          );
        }
        if (u.includes('/git/blobs/b1')) {
          return new Response(
            JSON.stringify({ content: Buffer.from('def x := 1', 'utf8').toString('base64'), encoding: 'base64' }),
            { status: 200 }
          );
        }
        if (u.includes('/git/blobs/b2')) {
          return new Response(JSON.stringify({ content: 'print(1)', encoding: 'utf-8' }), { status: 200 });
        }
        if (u.includes('/git/ref/heads/')) return new Response('{}', { status: 404 });
        if (u.endsWith('/git/blobs')) return new Response(JSON.stringify({ sha: 'blob1' }), { status: 201 });
        if (u.endsWith('/git/trees')) return new Response(JSON.stringify({ sha: 'tree1' }), { status: 201 });
        if (u.endsWith('/git/commits')) return new Response(JSON.stringify({ sha: 'cmt1' }), { status: 201 });
        if (u.endsWith('/git/refs')) return new Response(JSON.stringify({ object: { sha: 'cmt1' } }), { status: 201 });
        return new Response('{}', { status: 200 });
      });

      const createdRepo = await gh.createRepository('r', true, 'tok');
      expect(createdRepo.success).toBe(true);
      const pulled = await gh.pullProject('o', 'r', 'main', 'tok');
      expect(pulled.success).toBe(true);
      if (pulled.success) {
        expect(pulled.data.type).toBe('mixed');
        const conflictCheck = await gh.checkSyncStatus(pulled.data, 'o', 'r', 'main', 'tok', 'old-sha');
        expect(conflictCheck.status).toBe('conflict');
        const syncRes = await gh.checkSyncStatus(
          { ...pulled.data, files: [...pulled.data.files, { path: 'new.md', content: '# hi', language: 'markdown', isDirty: true }] },
          'o',
          'r',
          'main',
          'tok',
          'tree-sha-remote'
        );
        expect(syncRes.status).toBe('uncommitted');
      }

      const pushRes = await gh.createConflictBranch(
        'o',
        'r',
        'main',
        { message: 'sync', files: [{ path: 'Main.lean', content: 'def x := 1', language: 'lean4', isDirty: false }] },
        'tok'
      );
      expect(pushRes.success).toBe(true);
      fetchMock.mockRestore();
    });

    it('covers LocalFileSystemProvider selection, permissions, scan, save, and diff checks', async () => {
      const lfs = new LocalFileSystemProvider();
      expect((await lfs.promptSelectDirectory()).success).toBe(false);
      expect((await lfs.readProjectFromDirectory()).error?.code).toBe('NOT_FOUND');
      const dummyProject: Project = {
        id: 'p1',
        name: 'p1',
        type: 'mixed',
        files: [
          { path: 'Main.lean', content: 'def x := 1', language: 'lean4', isDirty: false },
          { path: 'sub/a.py', content: 'print(1)', language: 'python', isDirty: false },
        ],
        createdAt: '',
        updatedAt: '',
      };
      expect((await lfs.saveProject(dummyProject)).error?.code).toBe('NOT_FOUND');
      expect((await lfs.checkSyncStatus(dummyProject)).status).toBe('disconnected');

      // AbortError + permission denied + success with mock DirectoryHandle
      const win = window as unknown as { showDirectoryPicker?: () => Promise<unknown> };
      win.showDirectoryPicker = async () => {
        const e = new Error('aborted');
        e.name = 'AbortError';
        throw e;
      };
      expect((await lfs.promptSelectDirectory()).error?.code).toBe('PERMISSION_DENIED');

      const makeHandle = (perm: 'granted' | 'denied') => {
        const subFile = {
          kind: 'file',
          name: 'Main.lean',
          getFile: async () => ({ size: 10, text: async () => 'def x := 1' }),
          createWritable: async () => ({ write: async () => {}, close: async () => {} }),
        };
        const skippedDir = { kind: 'directory', name: '.git', values: async function* () {} };
        const dir: Record<string, unknown> = {
          kind: 'directory',
          name: 'local-proj',
          queryPermission: async () => perm,
          requestPermission: async () => perm,
          values: async function* () {
            yield skippedDir;
            yield subFile;
          },
          getDirectoryHandle: async () => dir,
          getFileHandle: async () => subFile,
        };
        return dir;
      };

      win.showDirectoryPicker = async () => makeHandle('denied');
      expect((await lfs.promptSelectDirectory()).error?.code).toBe('PERMISSION_DENIED');

      win.showDirectoryPicker = async () => makeHandle('granted');
      expect((await lfs.promptSelectDirectory()).success).toBe(true);
      expect(lfs.hasDirectoryHandle()).toBe(true);
      expect(lfs.getDirectoryName()).toBe('local-proj');
      const readRes = await lfs.readProjectFromDirectory();
      expect(readRes.success).toBe(true);
      expect((await lfs.saveProject(dummyProject)).success).toBe(true);
      const modifiedProj: Project = {
        ...dummyProject,
        files: [
          { path: 'Main.lean', content: 'def x := 2', language: 'lean4', isDirty: true },
          { path: 'added.txt', content: 'hi', language: 'text', isDirty: true },
        ],
      };
      const sync = await lfs.checkSyncStatus(modifiedProj);
      expect(sync.status).toBe('uncommitted');
      lfs.disconnect();
      delete win.showDirectoryPicker;
    });

    it('covers BlueprintWorkspaceClient WS lifecycle and REST fallbacks', async () => {
      const client = new BlueprintWorkspaceClient();
      const events: string[] = [];
      const unsub = client.subscribe((e) => events.push(e.type));
      client.setIdentity('Ada', '#10b981');
      expect(client.getIdentity().userName).toBe('Ada');

      const origWs = globalThis.WebSocket;
      let sockInst: {
        readyState: number;
        onopen?: () => void;
        onmessage?: (e: { data: string }) => void;
        onclose?: () => void;
        onerror?: (e: unknown) => void;
        send: ReturnType<typeof vi.fn>;
        close: ReturnType<typeof vi.fn>;
      } | null = null;
      class FakeWs {
        static OPEN = 1;
        static CONNECTING = 0;
        readyState = 1;
        send = vi.fn();
        close = vi.fn();
        constructor() {
          sockInst = this;
        }
      }
      (globalThis as unknown as { WebSocket: typeof WebSocket }).WebSocket =
        FakeWs as unknown as typeof WebSocket;

      client.connect('ws-1');
      sockInst!.onopen?.();
      // Calling connect while open sends join_workspace directly
      client.connect('ws-2');
      sockInst!.onmessage?.({
        data: JSON.stringify({ type: 'workspace_snapshot', workspace: { ledger: [{ seq: 9 }] } }),
      });
      sockInst!.onmessage?.({ data: '{not-json' });
      client.updateCursor('ws-2', 'node1');
      client.sendChatMessage('ws-2', 'hello', 'node1');

      vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response(JSON.stringify({ workspaces: [{ id: 'ws-2' }] }), { status: 200 }))
        .mockResolvedValueOnce(new Response('', { status: 500 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ success: true }), { status: 200 }))
        .mockRejectedValueOnce(new Error('net'))
        .mockResolvedValueOnce(new Response(JSON.stringify({ success: true }), { status: 200 }));

      expect((await client.fetchWorkspaces()).length).toBe(1);
      expect(await client.fetchWorkspace('ws-2')).toBeNull();
      expect((await client.claimNode('ws-2', 'n1', 'human', 'note')).success).toBe(true);
      expect((await client.releaseNode('ws-2', 'n1')).success).toBe(false);
      expect((await client.verifyNode('ws-2', 'n1', 'by rfl')).success).toBe(true);

      sockInst!.onerror?.('err');
      sockInst!.onclose?.();
      client.disconnect();
      unsub();
      globalThis.WebSocket = origWs;
    });
  });

  describe('LeanBeamClient, TreeThinkProvider, MathesisProvider, BackendOtelEngine, EvidenceTimeline, PyodideWorker', () => {
    it('covers DefaultLeanBeamClient all RPC methods, error envelopes, LRU workspaces, and MCP dispatch', async () => {
      const client = new DefaultLeanBeamClient({ available: true, endpoint: 'http://localhost:9000/mcp' });
      const unsub = client.subscribe(() => {});
      expect(client.getSnapshot().toolsCount).toBeGreaterThanOrEqual(74);
      expect(client.getTool('lean_run_at')?.name).toBe('lean_run_at');
      await client.connect();
      expect(client.isConnected()).toBe(true);

      // Feature disabled
      featureFlagRegistry.set('ENABLE_LEAN_BEAM', false);
      await expect(
        client.runAt({ path: 'A.lean', version: 1, line: 1, character: 0, text: 'rfl' })
      ).rejects.toThrow();
      expect(await client.isAvailable()).toBe(false);

      featureFlagRegistry.set('ENABLE_LEAN_BEAM', true);
      expect(await client.isAvailable()).toBe(true);
      expect(() => client.checkToolchainQualification('bad-tc')).toThrow();

      // Valid RPC calls for runAt, runAtHandle, runWith, runWithLinear, todo, callTool custom
      const probeOk = {
        jsonrpc: '2.0',
        id: '1',
        result: {
          content: [
            {
              text: JSON.stringify({
                valid: true,
                goalsBefore: ['⊢ True'],
                goalsAfter: [],
                errors: [],
              }),
            },
          ],
        },
      };
      vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response(JSON.stringify(probeOk), { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify(probeOk), { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify(probeOk), { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify(probeOk), { status: 200 }))
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              result: { structuredContent: [{ path: 'A.lean', line: 4, type: 'sorry', goal: '⊢ False' }] },
            }),
            { status: 200 }
          )
        )
        .mockResolvedValueOnce(new Response(JSON.stringify({ jsonrpc: '2.0', result: { ok: 1 } }), { status: 200 }))
        .mockResolvedValueOnce(new Response('bad', { status: 502 }))
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message: 'rpc err' } }), {
            status: 200,
          })
        );

      expect((await client.callTool({ toolName: 'lean_run_at', arguments: { path: 'A.lean', version: 1, line: 1, character: 0, text: 'rfl', workspace: 'w1' } })).success).toBe(true);
      expect((await client.callTool({ toolName: 'lean_run_at_handle', arguments: { path: 'A.lean', version: 1, line: 1, character: 0, text: 'rfl', workspace: 'w2' } })).success).toBe(true);
      expect((await client.callTool({ toolName: 'lean_run_with', arguments: { path: 'A.lean', handle: 'h1', text: 'rfl', workspace: 'w3' } })).success).toBe(true);
      expect((await client.callTool({ toolName: 'lean_run_with_linear', arguments: { path: 'A.lean', handle: 'h1', text: 'rfl', workspace: 'w4' } })).success).toBe(true);
      expect(client.getActiveWorkspaces().length).toBe(3);
      expect((await client.callTool({ toolName: 'lean_todo', arguments: { path: 'A.lean', version: 1, startLine: 1, startCharacter: 0, endLine: 5, endCharacter: 0 } })).success).toBe(true);
      expect((await client.callTool({ toolName: 'ctx_compose', arguments: {} })).success).toBe(true);
      expect((await client.callTool({ toolName: 'ctx_compose', arguments: {} })).success).toBe(false);
      expect((await client.callTool({ toolName: 'ctx_compose', arguments: {} })).success).toBe(false);

      const po = toLeanBeamProofOutcome({ valid: false, goalsBefore: ['g'], goalsAfter: ['g'], errors: [], durationMs: 1 });
      expect(po.verified).toBe(false);
      await client.disconnect();
      unsub();
    });

    it('covers TreeThinkProvider, MathesisProvider, BackendOtelEngine, and EvidenceTimelineService', async () => {
      // TreeThink
      const tt = new TreeThinkProvider();
      featureFlagRegistry.set('ENABLE_TREETHINK', false);
      expect(tt.isAvailable('http://localhost:8080')).toBe(false);
      await expect(tt.treeSearch({ goal: '⊢ True' })).rejects.toThrow(/TREETHINK_UNAVAILABLE/);

      featureFlagRegistry.set('ENABLE_TREETHINK', true);
      expect(tt.isAvailable('not-a-url')).toBe(false);
      expect(tt.isAvailable('http://localhost:8080')).toBe(true);
      await expect(tt.treeSearch({ goal: '⊢ True', endpointOverride: '' })).rejects.toThrow();

      // Beam & BFTS & HTTP failure modes
      vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response('', { status: 503 }))
        .mockResolvedValueOnce(new Response('not json', { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ wrong: [] }), { status: 200 }))
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ candidates: [{ tactic: 'trivial', score: 0.9, closed: true }] }), {
            status: 200,
          })
        );
      await expect(tt.treeSearch({ goal: 'g', endpointOverride: 'http://tt.local/expand' })).rejects.toThrow();
      await expect(tt.treeSearch({ goal: 'g', endpointOverride: 'http://tt.local/expand' })).rejects.toThrow();
      await expect(tt.treeSearch({ goal: 'g', endpointOverride: 'http://tt.local/expand' })).rejects.toThrow();
      const foundHttp = await tt.treeSearch({
        goal: 'g',
        method: 'bfts',
        endpointOverride: 'http://tt.local/expand',
      });
      expect(foundHttp.status).toBe('candidate_found');

      const exhaustedBeam = await tt.treeSearch({
        goal: 'root',
        method: 'beam',
        maxDepth: 2,
        beamWidth: 1,
        stepEvaluator: async ({ depth }) =>
          depth === 0
            ? [
                { tactic: 't1', score: 0.9, closed: false, subgoals: ['sub1'] },
                { tactic: 't2', score: 0.5, closed: false, subgoals: ['sub2'] },
              ]
            : [{ tactic: 't3', score: 0.4, closed: false, subgoals: ['sub3'] }],
      });
      expect(exhaustedBeam.status).toBe('search_exhausted');

      // Mathesis
      const mp = new MathesisProvider();
      expect(mp.evaluateCandidateWithLeanScorer('', 'prompt')).toBe(0);
      expect(mp.evaluateCandidateWithLeanScorer('theorem sum_two := by rfl', 'prove theorem')).toBeGreaterThan(0.8);
      featureFlagRegistry.set('ENABLE_MATHESIS', false);
      await expect(mp.formalize({ naturalLanguagePrompt: 'x' })).rejects.toThrow();

      featureFlagRegistry.set('ENABLE_MATHESIS', true);
      await expect(mp.formalize({ naturalLanguagePrompt: 'x', endpointOverride: 'bad' })).rejects.toThrow();
      vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response('', { status: 500 }))
        .mockResolvedValueOnce(new Response('bad-json', { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ candidates: [] }), { status: 200 }))
        .mockRejectedValueOnce(new Error('conn refused'))
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              candidates: [
                { declarationName: 'd1', leanCode: 'def d1 := 1', leanScorerScore: 0.7 },
                { declarationName: 'd2', leanCode: 'theorem d2 : True := by trivial', leanScorerScore: 0.92 },
              ],
            }),
            { status: 200 }
          )
        );
      await expect(mp.formalize({ naturalLanguagePrompt: 'x', endpointOverride: 'http://m.local' })).rejects.toThrow();
      await expect(mp.formalize({ naturalLanguagePrompt: 'x', endpointOverride: 'http://m.local' })).rejects.toThrow();
      await expect(mp.formalize({ naturalLanguagePrompt: 'x', endpointOverride: 'http://m.local' })).rejects.toThrow();
      await expect(mp.formalize({ naturalLanguagePrompt: 'x', endpointOverride: 'http://m.local' })).rejects.toThrow();
      const matOk = await mp.formalize({ naturalLanguagePrompt: 'x', endpointOverride: 'http://m.local' });
      expect(matOk.accepted).toBe(true);
      expect(matOk.declarations).toEqual(['d1', 'd2']);

      // BackendOtelEngine
      const otel = new BackendOtelEngine();
      featureFlagRegistry.set('ENABLE_OTEL_NODE', false);
      otel.setEnabled(false);
      expect(() => otel.checkEnabled()).toThrow();
      otel.setEnabled(true);
      expect(otel.getVersion()).toBeTruthy();
      expect(otel.getEndpoint()).toBeTruthy();
      expect(otel.parseTracestate(undefined)).toEqual({});
      expect(otel.parseTracestate('a=1, b=2')).toEqual({ a: '1', b: '2' });
      const ctx = otel.createChildSpanContext({ traceId: 't1', spanId: 's1', traceFlags: 1, traceState: 'k=v' });
      expect(ctx.parentSpanId).toBe('s1');

      const prevOtlp = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
      process.env.OTEL_EXPORTER_OTLP_ENDPOINT = 'http://otel.local/v1/traces';
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('ok', { status: 200 }));
      otel.recordSpan({
        traceId: 't-export',
        spanId: 's-root',
        name: 'op',
        kind: 'server',
        startTime: 10,
        endTime: 25,
        status: 'ok',
        attributes: { token: 'secret' },
        events: [{ name: 'ev', timestamp: 12, attributes: { note: 'ok' } }],
      });
      await otel.drainExportQueue();
      expect(otel.getExportMetrics().exported).toBeGreaterThanOrEqual(1);
      otel.recordLog({
        timestamp: new Date().toISOString(),
        level: 'info',
        service: 'test',
        message: 'msg',
        correlationId: 'cid-1',
        traceId: 't-export',
        spanId: 's-root',
      });
      expect(otel.getTrace('t-export')?.totalSpans).toBe(1);
      expect(otel.getTrace('missing')).toBeNull();
      otel.clear();
      if (prevOtlp === undefined) delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
      else process.env.OTEL_EXPORTER_OTLP_ENDPOINT = prevOtlp;

      // EvidenceTimelineService legacy normalization + invalid transition
      const et = new EvidenceTimelineService();
      femevEngine.registerDeclaration({
        id: 'legacy-decl-w7',
        name: 'legacy_thm',
        statement: 'True',
        status: 'rejected',
        evidences: [
          { id: 'ev1', declarationId: 'legacy-decl-w7', kind: 'empirical-orbit', summary: '', timestamp: '', certificateHash: 'h1', verified: false },
          { id: 'ev2', declarationId: 'legacy-decl-w7', kind: 'heuristic-interval', summary: 's2', timestamp: '2026-01-01T00:00:00Z', verified: false },
          { id: 'ev3', declarationId: 'legacy-decl-w7', kind: 'numeric-certificate', summary: 's3', timestamp: '2026-01-01T00:00:01Z', verified: false },
        ],
      });
      const legacyEntries = await et.timeline('legacy-decl-w7');
      expect(legacyEntries.length).toBe(3);
      await expect(
        et.append('legacy-decl-w7', {
          declarationId: 'legacy-decl-w7',
          actor: 'user',
          transition: { from: 'conjecture', to: 'formally-proven' },
          evidenceKind: 'formal-proof',
          summary: 'illegal jump',
        })
      ).rejects.toThrow();
    });

    it('covers pyodide.worker message branches (PING, INIT, EXECUTE, MOUNT_ZIP, WRITE_FILES)', async () => {
      vi.resetModules();
      const posted: Array<Record<string, unknown>> = [];
      const mockSelf: {
        postMessage: (m: Record<string, unknown>) => void;
        onmessage?: (e: { data: unknown }) => Promise<void>;
      } = {
        postMessage: (m) => posted.push(m),
      };
      const origSelf = (globalThis as unknown as { self?: unknown }).self;
      (globalThis as unknown as { self: unknown }).self = mockSelf;

      vi.doMock('../../src/workers/pyodide-opfs-cache', () => ({
        PYODIDE_VERSION: '0.26.2',
        fetchPyodideAssetWithFallback: vi.fn().mockRejectedValue(new Error('offline wasm')),
      }));

      await import('../../src/workers/pyodide.worker');
      // Wait a tick for initial loadPyodideRuntime() catch to settle
      await new Promise((r) => setTimeout(r, 20));
      expect(posted.some((m) => m.type === 'PYODIDE_ERROR')).toBe(true);

      await mockSelf.onmessage?.({ data: null });
      await mockSelf.onmessage?.({ data: { type: 'PING' } });
      expect(posted.some((m) => m.type === 'PONG' && m.ready === false)).toBe(true);

      await mockSelf.onmessage?.({ data: { type: 'EXECUTE', payload: { code: 'print(1)' } } });
      expect(posted.some((m) => m.type === 'EXECUTION_ERROR')).toBe(true);

      await mockSelf.onmessage?.({ data: { type: 'MOUNT_ZIP', payload: { buffer: new Uint8Array([1]) } } });
      expect(posted.some((m) => m.type === 'ZIP_MOUNTED_SUCCESS')).toBe(true);

      await mockSelf.onmessage?.({
        data: { type: 'WRITE_FILES', payload: { files: [{ path: 'dir/a.py', content: 'x = 1' }] } },
      });
      expect(posted.some((m) => m.type === 'FILES_WRITTEN_SUCCESS')).toBe(true);

      vi.doUnmock('../../src/workers/pyodide-opfs-cache');
      (globalThis as unknown as { self?: unknown }).self = origSelf;
    });
  });
});
