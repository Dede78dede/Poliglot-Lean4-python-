import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as fflate from 'fflate';
import { GitHubProvider } from '../../src/services/storage/github-provider';
import { LocalFileSystemProvider } from '../../src/services/storage/local-fs-provider';
import { TokenVault } from '../../src/services/storage/webcrypto-keystore';
import { HttpCacheService } from '../../src/services/storage/http-cache';
import { startLiveYjsSession } from '../../src/services/collaboration/yjs-runtime';
import { BlueprintWorkspaceClient } from '../../src/services/collaboration/blueprint-workspace-client';
import { extractBlueprintDAG } from '../../shared/collaboration/blueprint-extractor';
import { lp2Adapter } from '../../src/services/translation/lp2-adapter';
import { ChatStore, MAX_AUTONOMOUS_FILE_EDITS, MAX_AUTONOMOUS_TOOL_CALLS } from '../../src/services/chat/chat-store';
import { Tier5ColdStorage, computeCanonicalProjectHash } from '../../src/services/memory/tier5-cold-storage';
import {
  WorkspaceArchiveService,
  exportWorkspace as exportWsHelper,
  inspectArchive as inspectWsHelper,
  restoreWorkspace as restoreWsHelper,
} from '../../server/src/services/workspace/workspace-archive-service';
import { FULL_MCP_SERVER_TOOLS } from '../../server/src/services/mcp/mcp-server';
import { DefaultLeanBeamClient, toLeanBeamProofOutcome } from '../../src/services/mcp/lean-beam-client';
import { StreamableHttpServerHandler } from '../../server/src/services/mcp/streamable-http';
import { PaperproofClient } from '../../src/services/mcp/paperproof-mcp-client';
import { featureFlagRegistry } from '../../shared/flags/feature-flag-registry';
import { WS_CLOSE_CODES } from '../../shared/types/verification-ui';
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';

function installMemoryLocalStorage() {
  const store = new Map<string, string>();
  const mockStorage: Storage = {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (k: string) => store.get(k) ?? null,
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    removeItem: (k: string) => {
      store.delete(k);
    },
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
  };
  vi.stubGlobal('localStorage', mockStorage);
  return mockStorage;
}

describe('Src Core Services Coverage Suite (Wave 2A)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    featureFlagRegistry.reset();
  });

  describe('GitHubProvider & LocalFileSystemProvider & TokenVault & HttpCacheService', () => {
    it('covers GitHubProvider device flow, request error/retry handling, repo ops, pull, commit, and sync', async () => {
      const gh = new GitHubProvider();
      expect(gh.id).toBe('github');

      vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response(JSON.stringify({ message: 'bad client' }), { status: 400 }))
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              device_code: 'dev1',
              user_code: 'USR-1',
              verification_uri: 'https://github.com/login/device',
              expires_in: 900,
              interval: 5,
            }),
            { status: 200 }
          )
        )
        .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: 'gho_123', token_type: 'bearer', scope: 'repo' }), { status: 200 }));

      expect((await gh.initiateDeviceFlow('c1')).success).toBe(false);
      expect((await gh.initiateDeviceFlow('c1')).success).toBe(true);
      expect((await gh.pollDeviceToken('dev1', 'c1')).success).toBe(true);

      vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('offline'));
      expect((await gh.initiateDeviceFlow('c1')).success).toBe(false);
      vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('offline'));
      expect((await gh.pollDeviceToken('d', 'c1')).success).toBe(false);

      // request error statuses (401, 403, 404, 500, 429 no retries)
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('{}', { status: 401 }));
      expect((await gh.request('/user', 't', {}, 0)).error?.code).toBe('UNAUTHORIZED');
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('{}', { status: 403 }));
      expect((await gh.request('/user', 't', {}, 0)).error?.code).toBe('RATE_LIMITED');
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('{}', { status: 404 }));
      expect((await gh.request('/user', 't', {}, 0)).error?.code).toBe('NOT_FOUND');
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({ message: 'boom' }), { status: 500 }));
      expect((await gh.request('/user', 't', {}, 0)).error?.code).toBe('INTERNAL_ERROR');
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response('{}', { status: 429, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '123' } })
      );
      expect((await gh.request('/user', 't', {}, 0)).error?.code).toBe('RATE_LIMITED');

      // Profile, repos, createRepo, branches
      vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response(JSON.stringify({ login: 'ada', name: 'Ada', avatar_url: 'https://a' }), { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify([{ id: 1, name: 'r', full_name: 'ada/r', default_branch: 'main', private: false, html_url: 'https://h' }]), { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ id: 2, name: 'newr', full_name: 'ada/newr', default_branch: 'main', private: true, html_url: 'https://h2' }), { status: 201 }))
        .mockResolvedValueOnce(new Response(JSON.stringify([{ name: 'main' }, { name: 'dev' }]), { status: 200 }));

      expect((await gh.getUserProfile('tok')).data?.login).toBe('ada');
      expect((await gh.listRepositories('tok')).data?.length).toBe(1);
      expect((await gh.createRepository('newr', true, 'tok')).data?.isPrivate).toBe(true);
      expect((await gh.listBranches('ada', 'r', 'tok')).data).toEqual(['main', 'dev']);

      // pullProject
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const u = String(input);
        if (u.includes('/git/trees/')) {
          return new Response(
            JSON.stringify({
              sha: 'tree-sha-1',
              truncated: false,
              tree: [
                { path: 'Main.lean', mode: '100644', type: 'blob', sha: 'b1' },
                { path: 'helper.py', mode: '100644', type: 'blob', sha: 'b2' },
                { path: 'README.md', mode: '100644', type: 'blob', sha: 'b3' },
              ],
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({ content: Buffer.from('theorem t : True := trivial').toString('base64'), encoding: 'base64' }),
          { status: 200 }
        );
      });
      const pulled = await gh.pullProject('ada', 'r', 'main', 'tok');
      expect(pulled.success).toBe(true);
      expect(pulled.data?.type).toBe('mixed');

      // checkSyncStatus (conflict, unchanged/added)
      if (pulled.data) {
        const conflict = await gh.checkSyncStatus(pulled.data, 'ada', 'r', 'main', 'tok', 'old-sha');
        expect(conflict.status).toBe('conflict');
        const unsynced = await gh.checkSyncStatus(
          { ...pulled.data, files: [...pulled.data.files, { path: 'extra.txt', content: 'hi', language: 'text' }] },
          'ada',
          'r',
          'main',
          'tok',
          'tree-sha-1'
        );
        expect(unsynced.status).toBe('uncommitted');
      }

      // commitAndPush + createConflictBranch
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const u = String(input);
        if (u.includes('/git/ref/heads/')) return new Response(JSON.stringify({ object: { sha: 'head1' } }), { status: 200 });
        if (u.includes('/git/commits/head1')) return new Response(JSON.stringify({ tree: { sha: 'base1' } }), { status: 200 });
        if (u.includes('/git/blobs')) return new Response(JSON.stringify({ sha: 'blobsha' }), { status: 201 });
        if (u.includes('/git/trees')) return new Response(JSON.stringify({ sha: 'newtree' }), { status: 201 });
        if (u.includes('/git/commits') && init?.method === 'POST') return new Response(JSON.stringify({ sha: 'newcommit' }), { status: 201 });
        if (u.includes('/git/refs/heads/')) return new Response(JSON.stringify({ object: { sha: 'newcommit' } }), { status: 200 });
        return new Response('{}', { status: 200 });
      });
      const pushRes = await gh.commitAndPush(
        'ada',
        'r',
        'main',
        { message: 'sync', files: [{ path: 'Main.lean', content: 'theorem t : True := trivial', language: 'lean4' }] },
        'tok'
      );
      expect(pushRes.success).toBe(true);
      const conflictBranchRes = await gh.createConflictBranch(
        'ada',
        'r',
        'main',
        { message: 'conflict', files: [{ path: 'Main.lean', content: 'x', language: 'lean4' }] },
        'tok'
      );
      expect(conflictBranchRes.success).toBe(true);
    });

    it('covers LocalFileSystemProvider selection, scanning, saving, sync status, and error cases', async () => {
      const fsProv = new LocalFileSystemProvider();
      expect((await fsProv.readProjectFromDirectory()).error?.code).toBe('NOT_FOUND');
      expect((await fsProv.saveProject({ id: 'p', name: 'p', type: 'python', files: [], createdAt: '', updatedAt: '' })).error?.code).toBe('NOT_FOUND');
      expect((await fsProv.checkSyncStatus({ id: 'p', name: 'p', type: 'python', files: [], createdAt: '', updatedAt: '' })).status).toBe('disconnected');

      // Unsupported in Node without window.showDirectoryPicker
      expect((await fsProv.promptSelectDirectory()).success).toBe(false);

      const written: Record<string, string> = {};
      const makeDirHandle = (name: string): FileSystemDirectoryHandle =>
        ({
          kind: 'directory',
          name,
          queryPermission: async () => 'granted',
          requestPermission: async () => 'granted',
          async *values() {
            yield {
              kind: 'file',
              name: 'main.py',
              getFile: async () => ({ size: 12, text: async () => 'print(123)' }),
            };
            yield {
              kind: 'directory',
              name: '.git',
              values: async function* () {},
            };
          },
          getDirectoryHandle: async (subName: string) => makeDirHandle(subName),
          getFileHandle: async (fileName: string) => ({
            kind: 'file',
            name: fileName,
            createWritable: async () => ({
              write: async (data: string) => {
                written[fileName] = data;
              },
              close: async () => {},
            }),
          }),
        }) as unknown as FileSystemDirectoryHandle;

      vi.stubGlobal('window', {
        showDirectoryPicker: vi.fn(async () => makeDirHandle('demo-folder')),
      });
      expect(LocalFileSystemProvider.isSupported()).toBe(true);

      const picked = await fsProv.promptSelectDirectory();
      expect(picked.success).toBe(true);
      expect(fsProv.hasDirectoryHandle()).toBe(true);
      expect(fsProv.getDirectoryName()).toBe('demo-folder');

      const readRes = await fsProv.readProjectFromDirectory();
      expect(readRes.success).toBe(true);
      expect(readRes.data?.files[0]?.path).toBe('main.py');

      const syncSynced = await fsProv.checkSyncStatus(readRes.data!);
      expect(syncSynced.status).toBe('synced');

      const modifiedProj = {
        ...readRes.data!,
        files: [
          { path: 'main.py', content: 'print(999)', language: 'python' as const },
          { path: 'sub/New.lean', content: 'theorem t : True := trivial', language: 'lean4' as const },
        ],
      };
      expect((await fsProv.checkSyncStatus(modifiedProj)).status).toBe('uncommitted');
      const saveRes = await fsProv.saveProject(modifiedProj);
      expect(saveRes.success).toBe(true);
      expect(written['New.lean']).toContain('theorem t');

      fsProv.disconnect();
      expect(fsProv.hasDirectoryHandle()).toBe(false);

      // Abort error
      vi.stubGlobal('window', {
        showDirectoryPicker: vi.fn(async () => {
          throw Object.assign(new Error('canceled'), { name: 'AbortError' });
        }),
      });
      expect((await fsProv.promptSelectDirectory()).error?.code).toBe('PERMISSION_DENIED');
    });

    it('covers TokenVault encryption, multi-secret lifecycle, cost calc, audit log, and errors', async () => {
      installMemoryLocalStorage();
      const vault = new TokenVault();
      vault.clear();

      await expect(vault.encrypt('secret', '12')).rejects.toThrow(/at least 4/);
      const payload = await vault.encrypt('my-token', 'passphrase-123');
      expect(vault.getActiveToken()).toBe('my-token');
      vault.saveEncryptedPayload(payload);
      expect(vault.hasStoredVault()).toBe(true);
      expect(vault.getStoredPayload()?.cipher).toBe('AES-GCM-256');
      expect(await vault.decrypt(payload, 'passphrase-123')).toBe('my-token');
      await expect(vault.decrypt(payload, 'wrong-pass')).rejects.toThrow(/Decryption failed/);

      const secId = await vault.storeSecret('gemini', 'AIza-secret', 'master-1234', { label: 'My Gemini' });
      expect(vault.listSecrets().length).toBe(1);
      expect(await vault.getSecret(secId, 'master-1234')).toBe('AIza-secret');
      expect(await vault.getSecret('gemini', 'master-1234')).toBe('AIza-secret');
      await vault.rotateSecret(secId, 'AIza-rotated', 'master-1234');
      expect(await vault.getSecret(secId, 'master-1234')).toBe('AIza-rotated');
      expect(typeof vault.calculateCostUsd('gemini', 1000, 500)).toBe('number');
      expect(await vault.deleteSecret(secId)).toBe(true);
      expect(await vault.deleteSecret('missing')).toBe(false);
      await expect(vault.getSecret('missing', 'master-1234')).rejects.toThrow(/Secret not found/);
      expect(vault.getAuditLog().length).toBeGreaterThanOrEqual(4);

      vault.setActiveToken('ephemeral');
      expect(vault.getActiveToken()).toBe('ephemeral');
      vault.lock();
      expect(vault.getActiveToken()).toBeNull();
      vault.clear();
    });

    it('covers HttpCacheService Vary: Authorization, policy filters, cachedFetch, and invalidation', async () => {
      const cache = new HttpCacheService('1.1.0', 60_000);
      expect(await cache.set('/a', { ok: true }, 200, {}, {}, 'POST')).toBe(false);
      expect(await cache.set('/a', { ok: true }, 500, {}, {}, 'GET')).toBe(false);
      expect(await cache.set('/a', { ok: true }, 200, { 'Cache-Control': 'no-store' }, {}, 'GET')).toBe(false);

      expect(await cache.set('/items', { v: 1 }, 200, {}, { Authorization: 'Bearer user-1' }, 'GET')).toBe(true);
      expect(await cache.get('/items', { Authorization: 'Bearer user-1' })).toEqual({ v: 1 });
      expect(await cache.get('/items', { Authorization: 'Bearer user-2' })).toBeNull();

      let calls = 0;
      const fetcher = async () => {
        calls++;
        return { data: { n: 42 }, status: 200 };
      };
      const first = await cache.cachedFetch('/cached', fetcher);
      const second = await cache.cachedFetch('/cached', fetcher);
      expect(first.fromCache).toBe(false);
      expect(second.fromCache).toBe(true);
      expect(calls).toBe(1);

      await cache.invalidateVersion('1.1.0');
      expect(await cache.get('/cached')).toBeNull();
      await cache.invalidateAll();
    });
  });

  describe('Collaboration (YjsRuntime, BlueprintWorkspaceClient, BlueprintExtractor)', () => {
    it('covers startLiveYjsSession lifecycle, sync messages, errors, disconnect and destroy', async () => {
      const sent: Uint8Array[] = [];
      const sockets: FakeSocket[] = [];
      class FakeSocket {
        static OPEN = 1;
        OPEN = 1;
        readyState = 1;
        binaryType = 'arraybuffer';
        onopen: (() => void) | null = null;
        onmessage: ((ev: { data: unknown }) => void) | null = null;
        onerror: (() => void) | null = null;
        onclose: ((ev: { code: number; reason?: string }) => void) | null = null;
        constructor(public url: string) {
          sockets.push(this);
        }
        send(data: Uint8Array) {
          sent.push(data);
        }
        close() {
          this.readyState = 3;
        }
      }
      vi.stubGlobal('WebSocket', FakeSocket);

      const statuses: string[] = [];
      const remotes: string[] = [];
      const session = await startLiveYjsSession({
        wsBaseUrl: 'ws://localhost:3000/ws/yjs/',
        roomId: 'room-1',
        ticket: 'pgtk.ZGVmYXVsdA.mock',
        userName: 'Alice',
        initialText: 'init',
        onRemoteText: (t) => remotes.push(t),
        onStatusChange: (s) => statuses.push(s),
      });

      const sock = sockets[0]!;
      sock.onopen?.();
      expect(session.getStatus()).toBe('connected');
      expect(sent.length).toBeGreaterThanOrEqual(2);

      // Simulate incoming sync message
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, 0);
      syncProtocol.writeSyncStep1(enc, session.ydoc);
      sock.onmessage?.({ data: encoding.toUint8Array(enc).buffer });

      session.applyLocalText('updated text');
      expect(session.ytext.toString()).toBe('updated text');

      // Simulate protocol close codes & error
      sock.onclose?.({ code: WS_CLOSE_CODES.POLICY_VIOLATION, reason: 'bad token' });
      expect(session.getStatus()).toBe('auth_error');
      sock.onclose?.({ code: WS_CLOSE_CODES.MESSAGE_TOO_BIG, reason: 'too big' });
      expect(session.getStatus()).toBe('protocol_error');
      sock.onerror?.();

      session.disconnect();
      expect(session.getStatus()).toBe('offline_queue');
      session.destroy();
    });

    it('covers BlueprintWorkspaceClient WebSocket + REST methods and BlueprintExtractor DAG extraction', async () => {
      installMemoryLocalStorage();
      let latestWs: MockWs | null = null;
      class MockWs {
        static OPEN = 1;
        static CONNECTING = 0;
        readyState = 1;
        onopen: (() => void) | null = null;
        onmessage: ((e: { data: string }) => void) | null = null;
        onclose: (() => void) | null = null;
        onerror: ((e: unknown) => void) | null = null;
        sent: string[] = [];
        constructor(public url: string) {
          latestWs = this;
        }
        send(s: string) {
          this.sent.push(s);
        }
        close() {
          this.readyState = 3;
        }
      }
      vi.stubGlobal('WebSocket', MockWs);
      vi.stubGlobal('window', { location: { protocol: 'http:', host: 'localhost:3000' } });

      const client = new BlueprintWorkspaceClient();
      client.setIdentity('Euler', '#10b981');
      expect(client.getIdentity().userName).toBe('Euler');
      const events: string[] = [];
      const unsub = client.subscribe((ev) => events.push(ev.type));
      client.connect('ws-1');
      latestWs!.onopen?.();
      latestWs!.onmessage?.({
        data: JSON.stringify({ type: 'workspace_snapshot', workspace: { ledger: [{ seq: 3 }] } }),
      });
      client.updateCursor('ws-1', 'thm_a');
      client.sendChatMessage('ws-1', 'hello');
      expect(events).toContain('workspace_snapshot');

      vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response(JSON.stringify({ workspaces: [{ id: 'ws-1' }] }), { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ workspace: { id: 'ws-1' } }), { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ success: true }), { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ success: true }), { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ success: true }), { status: 200 }));

      expect((await client.fetchWorkspaces()).length).toBe(1);
      expect((await client.fetchWorkspace('ws-1'))?.id).toBe('ws-1');
      expect((await client.claimNode('ws-1', 'n1')).success).toBe(true);
      expect((await client.releaseNode('ws-1', 'n1')).success).toBe(true);
      expect((await client.verifyNode('ws-1', 'n1', 'theorem n1 : True := trivial')).success).toBe(true);

      unsub();
      client.disconnect();

      const dag = extractBlueprintDAG([
        {
          path: 'Spec.lean',
          content: [
            '-- Base axiom comment',
            'axiom BaseAx : Prop',
            '',
            'def helperDef (x : Nat) : Nat := x + 1',
            '',
            'theorem main_spec : helperDef 1 = 2 := by sorry',
            '',
            'theorem final_thm : BaseAx := by exact main_spec',
          ].join('\n\n'),
        },
        {
          path: 'witness.py',
          content: [
            'def test_main_spec():',
            '    # Witness for: main_spec',
            '    assert 1 + 1 == 2',
          ].join('\n'),
        },
      ]);
      expect(dag.nodes.length).toBeGreaterThanOrEqual(5);
      expect(dag.edges.length).toBeGreaterThanOrEqual(1);
      expect(dag.acyclic).toBe(true);
    });
  });

  describe('LP2Adapter & ChatStore & Tier5ColdStorage & WorkspaceArchiveService', () => {
    it('transpiles pure subset Python <-> Lean 4 and emits diagnostics for unsupported constructs', async () => {
      featureFlagRegistry.set('ENABLE_LP2', false);
      await expect(lp2Adapter.pyToLean('def f(x: int) -> int:\n  return x')).rejects.toThrow(/LP2_DISABLED/);
      await expect(lp2Adapter.leanToPy('def f (x : Int) : Int := x')).rejects.toThrow(/LP2_DISABLED/);

      featureFlagRegistry.set('ENABLE_LP2', true);
      const py = [
        'import math',
        'def compute(a: int, b, xs: list[int]) -> bool:',
        '  z: int = 1 if a > 0 else 2',
        '  while a > 0:',
        '  for i in xs:',
        '  class Foo:',
        '  yield a',
        '  xs.append(1)',
        '  ys = [i for i in xs]',
        '  s = f"val={a}"',
        '  if a == 1 and not b:',
        '    return True',
        '  elif a == 2:',
        '    return False',
        '  else:',
        '    return True',
      ].join('\n');
      const toLean = await lp2Adapter.pyToLean(py);
      expect(toLean.source).toBe('lp2');
      expect(toLean.translated).toContain('def compute');
      expect(toLean.unsupportedConstructs.length).toBeGreaterThanOrEqual(5);

      const lean = [
        '-- comment',
        'theorem t : True := by',
        'def addTwo (x : Int) (ys : List Int) : Int :=',
        '  let y : Int := if x <= 10 then (x + 2) else -x',
        '  (helper y 1)',
      ].join('\n');
      const toPy = await lp2Adapter.leanToPy(lean);
      expect(toPy.translated).toContain('def addTwo(x: int, ys: list[int]) -> int:');
      expect(toPy.unsupportedConstructs).toContain('lean_proof_or_monadic_construct');
    });

    it('covers ChatStore sessions, slash commands, streaming, diffs, and autonomous limits', async () => {
      installMemoryLocalStorage();
      featureFlagRegistry.set('ENABLE_LEAN_BEAM', true);
      const store = new ChatStore();
      const s1 = store.getActiveSession()!;
      const s2 = store.createNewSession('Second');
      store.selectSession(s1.id);
      store.setAutonomousMode(s1.id, true);
      store.setProviderAndModel(s1.id, 'no-ai', 'deterministic');
      expect(store.exportSessionJson(s1.id)).toContain('no-ai');

      await store.sendMessage('check this');
      await store.sendMessage('/probe rfl', [], { path: 'Main.lean', content: 'theorem a : 1 = 1 := rfl' });
      await store.sendMessage('/prove', [], { path: 'Main.lean', content: 'theorem a : True := trivial' });
      const diffMsg = store.getActiveSession()!.messages.find((m) => m.proposedDiff);
      expect(diffMsg).toBeDefined();
      const applied: string[] = [];
      expect(store.applyDiff(diffMsg!.id, (p) => applied.push(p))).toBe(true);
      expect(applied).toEqual(['Main.lean']);

      await store.sendMessage('/formalize goldbach');
      await store.sendMessage('/search prime');
      await store.sendMessage('/blueprint');
      await store.sendMessage('/skill prover');
      await store.sendMessage('/archive');
      await store.sendMessage('/unknown_cmd');

      // Streaming general conversation
      store.setProviderAndModel(s1.id, 'gemini', 'gemini-2.5-flash');
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('Hello streamed'));
          controller.close();
        },
      });
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(stream, { status: 200 }));
      await store.sendMessage('stream test');
      store.stopGeneration();
      const sAfter = store.getActiveSession()!;
      sAfter.toolCallsCount = MAX_AUTONOMOUS_TOOL_CALLS;
      await store.sendMessage('blocked by limit');
      sAfter.fileEditsCount = MAX_AUTONOMOUS_FILE_EDITS;
      expect(store.applyDiff('none', () => {})).toBe(false);
      store.rejectDiff(diffMsg!.id);
      store.deleteSession(s2.id);
    });

    it('covers Tier5ColdStorage dedup/restore and WorkspaceArchiveService export/inspect/restore', async () => {
      const cold = new Tier5ColdStorage();
      const proj = {
        id: 'p-cold',
        name: 'ColdProj',
        type: 'lean4' as const,
        files: [{ path: 'Main.lean', content: 'theorem c : True := trivial\n', language: 'lean4' as const }],
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
        isPinned: true,
      };
      const hash = await computeCanonicalProjectHash(proj.files);
      expect(hash).toHaveLength(64);
      const m1 = await cold.archiveProject(proj);
      const m2 = await cold.archiveProject(proj);
      expect(m1.isDeduplicated).toBe(false);
      expect(m2.isDeduplicated).toBe(true);
      const restoredCold = await cold.restoreProject(m1.id);
      expect(restoredCold.files.length).toBe(1);
      expect((await cold.getStats()).deduplicatedSavingsBytes).toBeGreaterThan(0);

      // WorkspaceArchiveService + helpers
      const archSvc = new WorkspaceArchiveService();
      expect(() => archSvc.exportWorkspace({ workspaceId: 'w' }, { '../evil.lean': 'x' })).toThrow(/malformed or corrupted/);
      const exp = archSvc.exportWorkspace(
        { workspaceId: 'ws-test', workspaceName: 'Test', includeCollaboration: true },
        { 'src/Main.lean': 'theorem a : True := trivial\n' },
        { collaboration: { 'doc.json': new Uint8Array([1, 2, 3]) } }
      );
      expect(archSvc.inspectArchive(exp.archiveData).valid).toBe(true);
      expect(archSvc.inspectArchive(new Uint8Array([1, 2])).valid).toBe(false);

      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-ws-arch-'));
      try {
        const helperZip = await exportWsHelper({ sourceDirectory: tmpDir, workspaceId: 'ws-h', leanToolchain: 'v4.35.0-rc4' });
        expect((await inspectWsHelper(helperZip)).valid).toBe(true);
        const destSub = path.join(tmpDir, 'restore-out');
        const dry = archSvc.restoreWorkspace({ dryRun: true, targetWorkspaceId: 'sub' }, exp.archiveData, tmpDir);
        expect(dry.dryRun).toBe(true);
        const applied = archSvc.restoreWorkspace({ dryRun: false, targetWorkspaceId: 'sub' }, exp.archiveData, tmpDir);
        expect(applied.applied).toBe(true);
        // Conflict fail & rename
        expect(() => archSvc.restoreWorkspace({ dryRun: false, targetWorkspaceId: 'sub', conflictPolicy: 'fail' }, exp.archiveData, tmpDir)).toThrow();
        expect(archSvc.restoreWorkspace({ dryRun: false, targetWorkspaceId: 'sub', conflictPolicy: 'rename' }, exp.archiveData, tmpDir).applied).toBe(true);

        const helperRes = await restoreWsHelper(exp.archiveData, { destinationDirectory: destSub, conflictPolicy: 'overwrite' });
        expect(helperRes.success).toBe(true);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  });

  describe('MCP Server Tools, StreamableHttpServerHandler, LeanBeamClient, PaperproofClient', () => {
    it('invokes all 11 FULL_MCP_SERVER_TOOLS and covers StreamableHttpServerHandler', async () => {
      featureFlagRegistry.set('ENABLE_LEAN_BEAM', true);
      const toolMap = new Map(FULL_MCP_SERVER_TOOLS.map((t) => [t.name, t]));
      expect((await toolMap.get('polyglot_list_commands')!.handler({ category: 'Proof' })).success).toBe(true);
      expect((await toolMap.get('polyglot_get_context_keys')!.handler({ keys: ['editorFocus'] })).success).toBe(true);
      expect((await toolMap.get('polyglot_get_proof_automation_status')!.handler({})).success).toBe(true);
      expect((await toolMap.get('polyglot_get_project_manifest')!.handler({ projectName: 'Demo' })).success).toBe(true);
      expect((await toolMap.get('polyglot_get_bibliography')!.handler({ style: 'apa' })).success).toBe(true);
      expect((await toolMap.get('polyglot_search_workspace')!.handler({ query: '' })).success).toBe(false);
      expect((await toolMap.get('polyglot_search_workspace')!.handler({ query: 'mul_assoc' })).success).toBe(true);
      expect((await toolMap.get('polyglot_get_blueprint')!.handler({})).success).toBe(true);
      expect((await toolMap.get('polyglot_suggest_tactic')!.handler({ goal: 'n + 0 = n' })).success).toBe(true);

      const propAuto = await toolMap.get('polyglot_apply_autocorrect')!.handler({ filePath: 'a.py', code: 'import os, sys' });
      expect(propAuto.requiresConfirmation).toBe(true);
      const unboundAuto = await toolMap.get('polyglot_apply_autocorrect')!.handler({ confirmationToken: propAuto.proposalToken });
      expect(unboundAuto.success).toBe(false);
      expect((unboundAuto.data as { committed: boolean }).committed).toBe(false);
      expect((await toolMap.get('polyglot_apply_autocorrect')!.handler({ confirmationToken: 'invalid' })).success).toBe(false);

      const propProof = await toolMap.get('polyglot_propose_proof')!.handler({ theoremName: 't1', goal: '1 = 1' });
      expect((await toolMap.get('polyglot_propose_proof')!.handler({ confirmationToken: propProof.proposalToken })).success).toBe(true);
      expect((await toolMap.get('polyglot_propose_proof')!.handler({ confirmationToken: 'invalid' })).success).toBe(false);

      const handler = new StreamableHttpServerHandler('mcp-secret');
      expect((await handler.handleRequest({ method: 'GET', path: '/mcp', headers: {}, body: {} })).status).toBe(405);
      expect((await handler.handleRequest({ method: 'DELETE', path: '/mcp', headers: {}, body: {} })).status).toBe(405);
      expect((await handler.handleRequest({ method: 'PUT', path: '/mcp', headers: {}, body: {} })).status).toBe(405);
      expect((await handler.handleRequest({ method: 'POST', path: '/mcp', headers: {}, body: {} })).status).toBe(401);

      const authH = { authorization: 'Bearer mcp-secret' };
      expect((await handler.handleRequest({ method: 'POST', path: '/mcp/discover', headers: authH, body: {} })).status).toBe(200);
      expect((await handler.handleRequest({ method: 'POST', path: '/mcp', headers: authH, body: {} })).status).toBe(400);
      expect((await handler.handleRequest({ method: 'POST', path: '/mcp', headers: { ...authH, 'Mcp-Method': 'server/discover' }, body: {} })).status).toBe(200);
      expect((await handler.handleRequest({ method: 'POST', path: '/mcp', headers: { ...authH, 'Mcp-Method': 'tools/list' }, body: {} })).status).toBe(200);
      expect((await handler.handleRequest({ method: 'POST', path: '/mcp', headers: { ...authH, 'Mcp-Method': 'resources/list' }, body: {} })).status).toBe(200);
      expect((await handler.handleRequest({ method: 'POST', path: '/mcp', headers: { ...authH, 'Mcp-Method': 'prompts/list' }, body: {} })).status).toBe(200);
      expect((await handler.handleRequest({ method: 'POST', path: '/mcp', headers: { ...authH, 'Mcp-Method': 'subscriptions/listen' }, body: {} })).status).toBe(200);
      expect((await handler.handleRequest({ method: 'POST', path: '/mcp', headers: { ...authH, 'Mcp-Method': 'tools/call' }, body: {} })).status).toBe(400);
      expect((await handler.handleRequest({ method: 'POST', path: '/mcp', headers: { ...authH, 'Mcp-Method': 'tools/call', 'Mcp-Name': 'nonexistent' }, body: {} })).status).toBe(404);
      expect((await handler.handleRequest({ method: 'POST', path: '/mcp', headers: { ...authH, 'Mcp-Method': 'tools/call', 'Mcp-Name': 'polyglot_get_blueprint' }, body: {} })).status).toBe(200);
      expect((await handler.handleRequest({ method: 'POST', path: '/mcp', headers: { ...authH, 'Mcp-Method': 'unknown/op' }, body: {} })).status).toBe(400);
    });

    it('covers DefaultLeanBeamClient JSON-RPC calls, handle workflow, LRU eviction, errors, and PaperproofClient', async () => {
      featureFlagRegistry.set('ENABLE_LEAN_BEAM', true);
      const beam = new DefaultLeanBeamClient({ available: true, endpoint: 'http://beam.local/mcp' });
      await beam.connect();
      expect(beam.isConnected()).toBe(true);
      expect(await beam.isAvailable()).toBe(true);
      expect(beam.listTools().length).toBeGreaterThan(50);
      expect(beam.getTool('lean_run_at')?.name).toBe('lean_run_at');
      expect((await beam.listMcpTools()).length).toBeGreaterThan(50);

      expect(() => beam.checkToolchainQualification('v3.0.0')).toThrow();
      const probeOk = { valid: true, goalsBefore: ['⊢ True'], goalsAfter: [], errors: [], handle: 'h1' };
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (_u, init) => {
        const rpc = JSON.parse(String(init?.body));
        if (rpc.params.name === 'lean_todo') {
          return new Response(JSON.stringify({ jsonrpc: '2.0', result: { structuredContent: [{ path: 'A.lean', line: 3, type: 'sorry', goal: '⊢ True' }] } }), { status: 200 });
        }
        return new Response(JSON.stringify({ jsonrpc: '2.0', result: { content: [{ type: 'text', text: JSON.stringify(probeOk) }] } }), { status: 200 });
      });

      expect((await beam.runAt({ path: 'A.lean', version: 1, line: 1, character: 0, text: 'rfl', workspace: 'w1' })).valid).toBe(true);
      expect((await beam.runAtHandle({ path: 'A.lean', version: 1, line: 1, character: 0, text: 'rfl', workspace: 'w2' })).handle).toBe('h1');
      expect((await beam.runWith({ path: 'A.lean', handle: 'h1', text: 'trivial', workspace: 'w3' })).valid).toBe(true);
      expect((await beam.runWithLinear({ path: 'A.lean', handle: 'h1', text: 'exact True.intro', workspace: 'w4' })).valid).toBe(true);
      expect(beam.getActiveWorkspaces()).toEqual(['w2', 'w3', 'w4']);
      expect((await beam.todo({ path: 'A.lean', version: 1, startLine: 1, startCharacter: 0, endLine: 10, endCharacter: 0 })).length).toBe(1);
      expect(toLeanBeamProofOutcome(probeOk).kind).toBe('preflight');
      expect((await beam.callTool({ toolName: 'lean_run_at', arguments: { path: 'A.lean', version: 1, line: 1, character: 0, text: 'rfl' } })).success).toBe(true);
      await beam.disconnect();

      featureFlagRegistry.set('ENABLE_PAPERPROOF', true);
      const pp = new PaperproofClient();
      await pp.connect();
      expect(pp.isConnected()).toBe(true);
      expect((await pp.callTool({ toolName: 'lean_proof_structure', arguments: { path: 'Main.lean' } })).success).toBe(true);
      expect((await pp.callTool({ toolName: 'lean_proof_steps', arguments: { path: 'Main.lean' } })).success).toBe(true);
      expect((await pp.callTool({ toolName: 'missing', arguments: { path: 'Main.lean' } })).success).toBe(false);
      await pp.disconnect();
    });
  });
});
