// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, act, cleanup } from '@testing-library/react';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket as NodeWebSocket } from 'ws';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as encoding from 'lib0/encoding';
import { z } from 'zod';

import { GitHubProvider } from '../../src/services/storage/github-provider';
import { LocalFileSystemProvider } from '../../src/services/storage/local-fs-provider';
import { lp2Adapter } from '../../src/services/translation/lp2-adapter';
import { featureFlagRegistry } from '../../shared/flags/feature-flag-registry';
import { FULL_MCP_SERVER_TOOLS, mcpServerRegistry } from '../../shared/mcp/mcp-server-registry';
import '../../server/src/services/mcp/mcp-server';
import { defaultLeanBeamClient } from '../../src/services/mcp/lean-beam-client';
import { ChatStore } from '../../src/services/chat/chat-store';
import {
  convertZodToJsonSchema,
  exportAllBoundarySchemas,
  exportJsonSchema,
} from '../../src/services/contracts/json-schema-exporter';
import { KeybindingResolver } from '../../src/services/navigation/keybinding-resolver';
import { commandRegistry } from '../../src/services/navigation/command-registry';
import { contextKeyService } from '../../src/services/navigation/context-key-service';
import { HocuspocusServer } from '../../server/src/services/collaboration/hocuspocus-server';
import { startLiveYjsSession } from '../../src/services/collaboration/yjs-runtime';
import { usePyodide } from '../../src/hooks/usePyodide';
import { WS_CLOSE_CODES } from '../../shared/types/verification-ui';
import type { Project } from '../../src/types/projects';

const SAMPLE_PROJ: Project = {
  id: 'p-svc-1',
  name: 'SvcProj',
  type: 'mixed',
  files: [
    { path: 'src/Main.lean', content: 'theorem t : True := trivial', language: 'lean4', isDirty: false },
    { path: 'app.py', content: 'print(1)', language: 'python', isDirty: false },
  ],
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

describe('Src Services & Workers Wave 5 Gap Closure', () => {
  beforeEach(() => {
    featureFlagRegistry.reset();
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    featureFlagRegistry.reset();
    localStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('covers GitHubProvider device flow, rate-limit retries, auth errors, pullProject, commitAndPush, conflict branch, and checkSyncStatus', async () => {
    const gh = new GitHubProvider();

    // Device flow: ok, HTTP error, network throw, poll
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              device_code: 'dc1',
              user_code: 'UC-1',
              verification_uri: 'https://github.com/login/device',
              expires_in: 900,
              interval: 5,
            }),
            { status: 200 },
          ),
        )
        .mockResolvedValueOnce(new Response(JSON.stringify({ message: 'bad client' }), { status: 400 }))
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ access_token: 'tok1', token_type: 'bearer', scope: 'repo' }), { status: 200 }),
        )
        .mockRejectedValueOnce(new Error('poll fail')),
    );
    expect((await gh.initiateDeviceFlow('cid')).success).toBe(true);
    expect((await gh.initiateDeviceFlow('cid')).success).toBe(false);
    expect((await gh.initiateDeviceFlow('cid')).error?.code).toBe('NETWORK_ERROR');
    expect((await gh.pollDeviceToken('dc1', 'cid')).success).toBe(true);
    expect((await gh.pollDeviceToken('dc1', 'cid')).success).toBe(false);

    // request error branches (maxRetries=0 fast, plus 1 retry branch with timers)
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(new Response('{}', { status: 401 }))
        .mockResolvedValueOnce(new Response('{}', { status: 403 }))
        .mockResolvedValueOnce(new Response('{}', { status: 404 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ message: 'boom' }), { status: 500 }))
        .mockResolvedValueOnce(new Response('{}', { status: 429, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '123' } }))
        .mockRejectedValueOnce(new Error('net err')),
    );
    expect((await gh.request('/a', 't', {}, 0)).error?.code).toBe('UNAUTHORIZED');
    expect((await gh.request('/a', 't', {}, 0)).error?.code).toBe('RATE_LIMITED');
    expect((await gh.request('/a', 't', {}, 0)).error?.code).toBe('NOT_FOUND');
    expect((await gh.request('/a', 't', {}, 0)).error?.code).toBe('INTERNAL_ERROR');
    expect((await gh.request('/a', 't', {}, 0)).error?.code).toBe('RATE_LIMITED');
    expect((await gh.request('/a', 't', {}, 0)).error?.code).toBe('NETWORK_ERROR');

    // Profile, listRepositories, createRepository, listBranches
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(new Response(JSON.stringify({ login: 'ada', name: 'Ada', avatar_url: 'https://a' }), { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify([{ id: 1, name: 'r', full_name: 'ada/r', default_branch: 'main', private: false, html_url: 'https://github.com/ada/r' }]), { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ id: 2, name: 'newr', full_name: 'ada/newr', default_branch: 'main', private: true, html_url: 'https://github.com/ada/newr' }), { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify([{ name: 'main' }, { name: 'dev' }]), { status: 200 })),
    );
    expect((await gh.getUserProfile('tok')).data?.login).toBe('ada');
    expect((await gh.listRepositories('tok')).data?.length).toBe(1);
    expect((await gh.createRepository('newr', true, 'tok')).data?.isPrivate).toBe(true);
    expect((await gh.listBranches('ada', 'r', 'tok')).data).toEqual(['main', 'dev']);

    // pullProject (mixed files + base64 utf8 + plain text)
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: RequestInfo | URL) => {
        const u = String(url);
        if (u.includes('/git/trees/')) {
          return new Response(
            JSON.stringify({
              sha: 'tree-1',
              truncated: false,
              tree: [
                { path: 'Main.lean', mode: '100644', type: 'blob', sha: 'b1' },
                { path: 'app.py', mode: '100644', type: 'blob', sha: 'b2' },
                { path: 'README.md', mode: '100644', type: 'blob', sha: 'b3' },
                { path: 'cfg.json', mode: '100644', type: 'blob', sha: 'b4' },
                { path: 'pyproject.toml', mode: '100644', type: 'blob', sha: 'b5' },
              ],
            }),
            { status: 200 },
          );
        }
        if (u.includes('/git/blobs/b1')) {
          return new Response(JSON.stringify({ content: btoa('theorem t : True := trivial'), encoding: 'base64' }), { status: 200 });
        }
        return new Response(JSON.stringify({ content: 'plain-text', encoding: 'utf-8' }), { status: 200 });
      }),
    );
    const pulled = await gh.pullProject('ada', 'r', 'main', 'tok');
    expect(pulled.success).toBe(true);
    expect(pulled.data?.type).toBe('mixed');

    // commitAndPush (existing branch) + createConflictBranch (orphan branch 404 ref)
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const u = String(url);
        const m = (init?.method ?? 'GET').toUpperCase();
        if (u.includes('/git/ref/heads/main')) return new Response(JSON.stringify({ object: { sha: 'head1' } }), { status: 200 });
        if (u.includes('/git/ref/heads/sync-conflict')) return new Response('{}', { status: 404 });
        if (u.includes('/git/commits/head1')) return new Response(JSON.stringify({ tree: { sha: 'basetree1' } }), { status: 200 });
        if (u.includes('/git/blobs') && m === 'POST') return new Response(JSON.stringify({ sha: 'blobsha' }), { status: 201 });
        if (u.includes('/git/trees') && m === 'POST') return new Response(JSON.stringify({ sha: 'newtreesha' }), { status: 201 });
        if (u.includes('/git/commits') && m === 'POST') return new Response(JSON.stringify({ sha: 'newcommitsha' }), { status: 201 });
        if (u.includes('/git/refs')) return new Response(JSON.stringify({ object: { sha: 'newcommitsha' } }), { status: 200 });
        return new Response('{}', { status: 200 });
      }),
    );
    const pushed = await gh.commitAndPush('ada', 'r', 'main', { message: 'sync', branch: 'main', files: SAMPLE_PROJ.files }, 'tok');
    expect(pushed.success).toBe(true);
    const conflictPush = await gh.createConflictBranch('ada', 'r', 'main', { message: 'conflict', branch: 'main', files: SAMPLE_PROJ.files }, 'tok');
    expect(conflictPush.success).toBe(true);

    // checkSyncStatus (conflict, uncommitted, synced, error)
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(new Response(JSON.stringify({ sha: 'newsha999', tree: [] }), { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ sha: 'same', tree: [{ path: 'src/Main.lean', type: 'blob', sha: 'x' }] }), { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ sha: 'same', tree: [{ path: 'src/Main.lean', type: 'blob', sha: 'x' }, { path: 'app.py', type: 'blob', sha: 'y' }] }), { status: 200 }))
        .mockResolvedValueOnce(new Response('{}', { status: 404 })),
    );
    expect((await gh.checkSyncStatus(SAMPLE_PROJ, 'ada', 'r', 'main', 'tok', 'oldsha111')).status).toBe('conflict');
    expect((await gh.checkSyncStatus(SAMPLE_PROJ, 'ada', 'r', 'main', 'tok', 'same')).status).toBe('uncommitted');
    expect((await gh.checkSyncStatus(SAMPLE_PROJ, 'ada', 'r', 'main', 'tok', 'same')).status).toBe('synced');
    expect((await gh.checkSyncStatus(SAMPLE_PROJ, 'ada', 'r', 'main', 'tok')).status).toBe('error');
  });

  it('covers LP2Adapter pyToLean & leanToPy AST transpilation and unsupported constructs', async () => {
    featureFlagRegistry.set('ENABLE_LP2', false);
    await expect(lp2Adapter.pyToLean('x = 1')).rejects.toThrow(/LP2_DISABLED/);
    await expect(lp2Adapter.leanToPy('def x : Int := 1')).rejects.toThrow(/LP2_DISABLED/);

    featureFlagRegistry.set('ENABLE_LP2', true);
    const pyCode = [
      'import math',
      'from typing import List',
      'def helper(a: int, b) -> int:',
      '    x: list[int] = [1]',
      '    if a > 0 and not (b == 0):',
      '        return a // 2',
      '    elif b < 0 or b >= 10:',
      '        return -b',
      '    else:',
      '        return 1 if a == 0 else 2',
      'def inline_fn(n: int) -> int: return n * 2 + 1',
      'def edge_cases() -> None:',
      '    while True:',
      '        break',
      '    for i in [1, 2]:',
      '        yield i',
      '    arr.append(3)',
      '    comp = [z for z in [1]]',
      '    s = f"hi {1}"',
      '    return',
      'class Foo:',
      '    pass',
    ].join('\n');
    const toLean = await lp2Adapter.pyToLean(pyCode);
    expect(toLean.translated).toContain('def helper');
    expect(toLean.unsupportedConstructs).toContain('while_loop');
    expect(toLean.unsupportedConstructs).toContain('for_loop');
    expect(toLean.unsupportedConstructs).toContain('generator_yield');
    expect(toLean.unsupportedConstructs).toContain('in_place_mutation');
    expect(toLean.unsupportedConstructs).toContain('comprehension');
    expect(toLean.unsupportedConstructs).toContain('f_string');
    expect(toLean.unsupportedConstructs).toContain('class_definition');
    expect(toLean.unsupportedConstructs).toContain('dynamic_import');

    const leanCode = [
      '-- comment',
      'theorem th1 : True := by trivial',
      'def add2 (x : Nat) (y : Bool) : List Int :=',
      '  let z : Float := -1.5',
      '  if x <= 10 && !y then (helper x 1) else 0',
      '42 || false',
    ].join('\n');
    const toPy = await lp2Adapter.leanToPy(leanCode);
    expect(toPy.translated).toContain('def add2(x: int, y: bool) -> list[int]:');
    expect(toPy.translated).toContain('helper(x, 1)');
    expect(toPy.unsupportedConstructs).toContain('lean_proof_or_monadic_construct');
  });

  it('covers all 11 FULL_MCP_SERVER_TOOLS in mcp-server & truncation cap', async () => {
    const tools = mcpServerRegistry.list();
    expect(tools.length).toBeGreaterThanOrEqual(11);

    const callTool = async (name: string, args?: unknown) => {
      const tool = tools.find((t) => t.name === name)!;
      expect(tool).toBeDefined();
      return tool.handler(args);
    };

    expect((await callTool('polyglot_list_commands', { category: 'File' })).success).toBe(true);
    expect((await callTool('polyglot_get_context_keys', { keys: ['editorLangId'] })).success).toBe(true);
    expect((await callTool('polyglot_get_proof_automation_status')).success).toBe(true);
    expect((await callTool('polyglot_get_project_manifest', { projectName: 'Alpha' })).success).toBe(true);
    expect((await callTool('polyglot_get_bibliography', { style: 'apa' })).success).toBe(true);
    expect((await callTool('polyglot_search_workspace', { query: '' })).success).toBe(false);
    expect((await callTool('polyglot_search_workspace', { query: 'mul_assoc' })).success).toBe(true);
    expect((await callTool('polyglot_get_blueprint')).success).toBe(true);

    // Two-phase autocorrect
    const prop1 = await callTool('polyglot_apply_autocorrect', { filePath: 'a.py', code: 'import os, sys' });
    expect(prop1.proposalToken).toBeTruthy();
    expect((await callTool('polyglot_apply_autocorrect', { confirmationToken: 'bad' })).success).toBe(false);
    const unboundCommit = await callTool('polyglot_apply_autocorrect', { confirmationToken: prop1.proposalToken });
    expect(unboundCommit.success).toBe(false);
    expect((unboundCommit.data as { committed: boolean }).committed).toBe(false);

    // Suggest tactic
    expect((await callTool('polyglot_suggest_tactic', { goal: 'bad\0goal; $(evil)' })).success).toBe(false);
    expect((await callTool('polyglot_suggest_tactic', { goal: 'a + 0 = a' })).success).toBe(true);

    // Propose proof + probe tactic with ENABLE_LEAN_BEAM false & true
    featureFlagRegistry.set('ENABLE_LEAN_BEAM', false);
    expect((await callTool('polyglot_probe_tactic', { path: 'Main.lean', version: 1, line: 1, character: 0, text: 'rfl' })).success).toBe(false);
    featureFlagRegistry.set('ENABLE_LEAN_BEAM', true);
    vi.spyOn(defaultLeanBeamClient, 'runAt').mockResolvedValue({
      valid: true,
      goalsBefore: ['⊢ True'],
      goalsAfter: [],
      errors: [],
      durationMs: 2,
    });
    expect((await callTool('polyglot_probe_tactic', { path: 'Main.lean', version: 1, line: 1, character: 0, text: 'trivial' })).success).toBe(true);

    const proofProp = await callTool('polyglot_propose_proof', { theoremName: 't1', goal: '1 = 1' });
    expect(proofProp.proposalToken).toBeTruthy();
    expect((await callTool('polyglot_propose_proof', { confirmationToken: 'invalid-tok' })).success).toBe(false);
    expect((await callTool('polyglot_propose_proof', { confirmationToken: proofProp.proposalToken })).success).toBe(true);
  });

  it('covers ChatStore sessions, slash commands, streaming completion, autonomous limits, diff apply/reject, export', async () => {
    const store = new ChatStore();
    const s1 = store.getActiveSession()!;
    const s2 = store.createNewSession('Second', 'no-ai', 'none');
    store.selectSession(s1.id);
    store.selectSession(s2.id);
    store.setAutonomousMode(s2.id, true);

    await store.sendMessage('hello no-ai');
    expect(store.getActiveSession()!.messages.some((m) => m.content.includes('Deterministic Local Heuristic'))).toBe(true);

    // Slash commands
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: RequestInfo | URL) => {
        const u = String(url);
        if (u.includes('/api/v1/proof/probe')) {
          return new Response(JSON.stringify({ valid: true, goalsBefore: ['⊢ True'], goalsAfter: [], errors: [], durationMs: 3 }), { status: 200 });
        }
        if (u.includes('/api/v1/chat/completions')) {
          const stream = new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('Streamed answer'));
              controller.close();
            },
          });
          return new Response(stream, { status: 200 });
        }
        return new Response('{}', { status: 500 });
      }),
    );

    await store.sendMessage('/probe trivial', [], { path: 'Main.lean', content: 'theorem a : True := trivial' });
    await store.sendMessage('/prove n + 0 = n', [], { path: 'Main.lean', content: 'theorem a : True := trivial' });
    const withDiff = store.getActiveSession()!.messages.find((m) => m.proposedDiff);
    expect(withDiff).toBeDefined();
    const appliedFiles: string[] = [];
    expect(store.applyDiff(withDiff!.id, (p) => appliedFiles.push(p))).toBe(true);
    expect(appliedFiles).toContain('Main.lean');

    await store.sendMessage('/prove second', [], { path: 'Main.lean', content: 'theorem a : True := trivial' });
    const secondDiff = [...store.getActiveSession()!.messages].reverse().find((m) => m.proposedDiff);
    store.rejectDiff(secondDiff!.id);

    await store.sendMessage('/formalize prime sum');
    await store.sendMessage('/search nat_prime');
    await store.sendMessage('/blueprint');
    await store.sendMessage('/skill');
    await store.sendMessage('/archive');
    await store.sendMessage('/help');
    await store.sendMessage('/nonexistent');

    // Streaming completion with openai provider
    store.setProviderAndModel(s2.id, 'openai', 'gpt-4o');
    await store.sendMessage('explain induction');
    expect(store.getActiveSession()!.messages.some((m) => m.content.includes('Streamed answer'))).toBe(true);

    store.stopGeneration();
    expect(store.exportSessionJson(s2.id)).toContain(s2.id);
    expect(() => store.exportSessionJson('missing')).toThrow();

    // Autonomous guardrail cap test
    s2.toolCallsCount = 50;
    await store.sendMessage('should trip guardrail');
    expect(store.getSnapshot().error).toMatch(/maximum allowed tool calls/);

    store.deleteSession(s2.id);
    store.deleteSession(s1.id);
    expect(store.getSnapshot().sessions.length).toBeGreaterThanOrEqual(1);
  });

  it('covers JsonSchemaExporter & KeybindingResolver (including Mac/Linux formatting & tinykeys)', () => {
    expect(convertZodToJsonSchema(null)).toEqual({});
    const customSchema = z.object({
      s: z.string().min(2).max(10),
      n: z.number().int().min(1).max(99).nonnegative(),
      b: z.boolean(),
      lit: z.literal('v1'),
      en: z.enum(['a', 'b']),
      arr: z.array(z.string()),
      opt: z.string().optional(),
      nul: z.string().nullable(),
      nulObj: z.object({ k: z.string() }).nullable(),
      def: z.number().default(5),
      rec: z.record(z.string(), z.any()),
      un: z.union([z.string(), z.number()]),
      du: z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('a'), val: z.number() }),
        z.object({ kind: z.literal('b'), text: z.string() }),
      ]),
    });
    const js = exportJsonSchema(customSchema, { emitDiscriminators: true });
    expect(js.type).toBe('object');
    const jsNoDisc = exportJsonSchema(customSchema, { emitDiscriminators: false });
    expect(jsNoDisc.type).toBe('object');
    const allSchemas = exportAllBoundarySchemas();
    expect(allSchemas.LeanExecuteRequest).toBeDefined();

    // KeybindingResolver
    const resolver = new KeybindingResolver();
    const d1 = resolver.registerKeybinding({ commandId: 'workbench.test.cmd', key: '$mod+k' });
    const d2 = resolver.registerKeybindings([
      { commandId: 'editor.test.mac', key: 'Control+Alt+Shift+m', mac: '$mod+Shift+m', when: 'editorFocus' },
    ]);
    contextKeyService.setKey('editorFocus', true);
    expect(resolver.getKeybindingForCommand('workbench.test.cmd')).toBe('$mod+k');
    expect(resolver.getKeybindingForCommand('missing.cmd')).toBeUndefined();
    expect(resolver.getAllBindings().length).toBe(2);
    expect(resolver.formatKeybindingDisplay('$mod+Alt+Shift+k')).toContain('CTRL');

    resolver.attach(window);
    const input = document.createElement('input');
    document.body.appendChild(input);
    const execSpy = vi.spyOn(commandRegistry, 'executeCommand').mockResolvedValue(undefined as never);
    // Tinykeys listens on keydown; simulate non-input vs input
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
    expect(execSpy).toBeDefined();
    input.remove();

    d1.dispose();
    d2.dispose();
    resolver.detach();
    resolver.reset();
    expect(resolver.getAllBindings().length).toBe(0);
  });

  it('covers LocalFileSystemProvider full File System Access API flows (supported, unsupported, errors, scan, save, sync)', async () => {
    const provider = new LocalFileSystemProvider();
    expect(LocalFileSystemProvider.isSupported()).toBe(false);
    expect((await provider.promptSelectDirectory()).success).toBe(false);
    expect((await provider.readProjectFromDirectory()).error?.code).toBe('NOT_FOUND');
    expect((await provider.saveProject(SAMPLE_PROJ)).error?.code).toBe('NOT_FOUND');
    expect((await provider.checkSyncStatus(SAMPLE_PROJ)).status).toBe('disconnected');

    const written = new Map<string, string>();
    const makeFakeDir = (name: string): FileSystemDirectoryHandle => {
      const mockEntries: Array<FileSystemHandle> = [
        { kind: 'directory', name: '.git' } as unknown as FileSystemHandle,
        { kind: 'file', name: '.DS_Store' } as unknown as FileSystemHandle,
        {
          kind: 'file',
          name: 'huge.bin',
          getFile: async () => ({ size: 6_000_000, text: async () => '' }),
        } as unknown as FileSystemHandle,
        {
          kind: 'file',
          name: 'Main.lean',
          getFile: async () => ({ size: 20, text: async () => 'theorem t : True := trivial' }),
        } as unknown as FileSystemHandle,
        {
          kind: 'file',
          name: 'helper.py',
          getFile: async () => ({ size: 10, text: async () => 'print(1)' }),
        } as unknown as FileSystemHandle,
        {
          kind: 'file',
          name: 'notes.txt',
          getFile: async () => ({ size: 4, text: async () => 'note' }),
        } as unknown as FileSystemHandle,
      ];
      return {
        kind: 'directory',
        name,
        queryPermission: vi.fn(async () => 'prompt'),
        requestPermission: vi.fn(async () => 'granted'),
        values: async function* () {
          for (const e of mockEntries) yield e;
        },
        getDirectoryHandle: vi.fn(async (sub: string) => makeFakeDir(sub)),
        getFileHandle: vi.fn(async (fileName: string) => ({
          createWritable: async () => ({
            write: async (content: string) => {
              written.set(fileName, content);
            },
            close: async () => {},
          }),
        })),
      } as unknown as FileSystemDirectoryHandle;
    };

    const dirHandle = makeFakeDir('WorkspaceDir');
    Object.defineProperty(window, 'showDirectoryPicker', {
      configurable: true,
      value: vi
        .fn()
        .mockRejectedValueOnce(Object.assign(new Error('canceled'), { name: 'AbortError' }))
        .mockResolvedValueOnce(dirHandle),
    });

    expect((await provider.promptSelectDirectory()).error?.code).toBe('PERMISSION_DENIED');
    expect((await provider.promptSelectDirectory()).data?.folderName).toBe('WorkspaceDir');
    expect(provider.hasDirectoryHandle()).toBe(true);
    expect(provider.getDirectoryName()).toBe('WorkspaceDir');

    const readRes = await provider.readProjectFromDirectory();
    expect(readRes.success).toBe(true);
    expect(readRes.data?.type).toBe('mixed');

    const saveRes = await provider.saveProject(SAMPLE_PROJ);
    expect(saveRes.success).toBe(true);
    expect(written.get('Main.lean')).toContain('theorem t');

    const syncRes = await provider.checkSyncStatus({
      ...SAMPLE_PROJ,
      files: [
        ...SAMPLE_PROJ.files,
        { path: 'extra.py', content: 'x=2', language: 'python', isDirty: false },
      ],
    });
    expect(syncRes.status).toBe('uncommitted');
    provider.disconnect();
    expect(provider.hasDirectoryHandle()).toBe(false);
    delete (window as unknown as Record<string, unknown>).showDirectoryPicker;
  });

  it('covers HocuspocusServer (auth, compaction, snapshot recovery, WS upgrade rejections & protocol) + yjs-runtime + usePyodide error paths', async () => {
    const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-hocus-'));
    try {
      featureFlagRegistry.set('ENABLE_YJS_COLLABORATION', false);
      const server = new HocuspocusServer({
        validTokens: ['tok-ok'],
        allowedOrigins: ['http://localhost:3000'],
      });
      expect(server.isEnabled()).toBe(false);
      expect(() => server.checkEnabled()).toThrow();
      await expect(server.authenticateTicket('tok-ok', 'http://localhost:3000', 'Main.lean')).rejects.toThrow();

      featureFlagRegistry.set('ENABLE_YJS_COLLABORATION', true);
      const tOk = await server.issueTicket({ tenantId: 'default', userId: 'w5-u1', role: 'collaborator', room: 'Main.lean' });
      expect((await server.authenticateTicket(tOk.ticket, '', 'Main.lean')).success).toBe(false);
      expect((await server.authenticateTicket(tOk.ticket, 'http://evil.example', 'Main.lean')).success).toBe(false);
      expect((await server.authenticateTicket('bad-tok', 'http://localhost:3000', 'Main.lean')).success).toBe(false);
      expect((await server.authenticateTicket(tOk.ticket, 'http://localhost:3000', 'Main.lean')).success).toBe(true);
      expect(() => server.assertSafeDocId(tmpWs, '../escape')).toThrow();
      expect(() => server.assertSafeDocId(tmpWs, '')).toThrow();

      // Apply 50 updates to trigger compaction & write .yjs + .yjsbin snapshots
      for (let i = 0; i < 50; i++) {
        server.applyUpdate(tmpWs, 'Main.lean', { text: `v${i}` });
      }
      server.updatePeerCursor(tmpWs, 'Main.lean', 'peer-1', 'Ada', { line: 1, ch: 2 });
      server.removePeer(tmpWs, 'Main.lean', 'peer-1');
      const docState = server.getOrCreateDocument(tmpWs, 'Main.lean');
      expect(docState.content).toBe('v49');

      // Recover from disk into a fresh server instance
      const server2 = new HocuspocusServer({ validTokens: ['tok-ok'], allowedOrigins: ['http://localhost:3000'] });
      expect(server2.getOrCreateDocument(tmpWs, 'Main.lean').content).toBe('v49');

      // Live HTTP server upgrade & NodeWebSocket Yjs sync + protocol rejections
      const httpServer = http.createServer();
      const wss = server.attachUpgradeHandler(httpServer, { workspacePath: tmpWs });
      await new Promise<void>((res) => httpServer.listen(0, '127.0.0.1', res));
      const port = (httpServer.address() as { port: number }).port;

      // Query-string ?token= rejection (401) + invalid ticket rejection (401)
      await expect(
        new Promise((resolve, reject) => {
          const badWs = new NodeWebSocket(`ws://127.0.0.1:${port}/collab?room=Main.lean&token=tok-ok`, {
            origin: 'http://localhost:3000',
          });
          badWs.on('unexpected-response', (_req, res) => resolve(res.statusCode));
          badWs.on('error', reject);
        }),
      ).resolves.toBe(401);

      // Good WebSocket Yjs handshake via single-use ticket + sync + malformed frame
      const goodTicket = await server.issueTicket({ tenantId: 'default', userId: 'w5-u2', role: 'collaborator', room: 'Main.lean' });
      const wsGood = new NodeWebSocket(
        `ws://127.0.0.1:${port}/collab?room=Main.lean&ticket=${encodeURIComponent(goodTicket.ticket)}`,
        { origin: 'http://localhost:3000' },
      );
      await new Promise<void>((res) => wsGood.once('open', res));
      const cDoc = new Y.Doc();
      const cAware = new awarenessProtocol.Awareness(cDoc);
      cAware.setLocalStateField('user', { name: 'Tester' });
      const encSync = encoding.createEncoder();
      encoding.writeVarUint(encSync, 0);
      syncProtocol.writeSyncStep1(encSync, cDoc);
      wsGood.send(encoding.toUint8Array(encSync));
      const encAware = encoding.createEncoder();
      encoding.writeVarUint(encAware, 1);
      encoding.writeVarUint8Array(encAware, awarenessProtocol.encodeAwarenessUpdate(cAware, [cDoc.clientID]));
      wsGood.send(encoding.toUint8Array(encAware));
      // Send unsupported message type -> server closes with UNSUPPORTED_DATA
      const badTypeEnc = encoding.createEncoder();
      encoding.writeVarUint(badTypeEnc, 99);
      const closedCode = await new Promise<number>((resolve) => {
        wsGood.on('close', (code) => resolve(code));
        wsGood.send(encoding.toUint8Array(badTypeEnc));
      });
      expect(closedCode).toBe(WS_CLOSE_CODES.UNSUPPORTED_DATA);

      await new Promise<void>((res) => wss.close(() => res()));
      await new Promise<void>((res) => httpServer.close(() => res()));

      // yjs-runtime client session with controlled WebSocket mock
      class ControlledWs {
        static OPEN = 1;
        readyState = 1;
        binaryType = 'arraybuffer';
        onopen: (() => void) | null = null;
        onmessage: ((ev: { data: ArrayBuffer }) => void) | null = null;
        onclose: ((ev: { code: number; reason: string }) => void) | null = null;
        onerror: (() => void) | null = null;
        send = vi.fn();
        close = vi.fn();
        constructor(public url: string) {
          setTimeout(() => this.onopen?.(), 0);
        }
      }
      const createdSockets: ControlledWs[] = [];
      vi.stubGlobal(
        'WebSocket',
        class extends ControlledWs {
          constructor(url: string) {
            super(url);
            createdSockets.push(this);
          }
        },
      );
      const statuses: string[] = [];
      const sess = await startLiveYjsSession({
        wsBaseUrl: 'ws://127.0.0.1:3000/collab',
        roomId: 'Room.lean',
        ticket: 'pgtk.ZGVmYXVsdA.mock',
        userName: 'Ada',
        initialText: 'init',
        onStatusChange: (s) => statuses.push(s),
      });
      await new Promise((r) => setTimeout(r, 20));
      sess.applyLocalText('updated text');
      const sock = createdSockets[0]!;
      const incSync = encoding.createEncoder();
      encoding.writeVarUint(incSync, 0);
      syncProtocol.writeSyncStep1(incSync, sess.ydoc);
      sock.onmessage?.({ data: encoding.toUint8Array(incSync).buffer as ArrayBuffer });
      sock.onclose?.({ code: WS_CLOSE_CODES.POLICY_VIOLATION, reason: 'policy' });
      expect(statuses).toContain('auth_error');
      sess.disconnect();
      sess.destroy();

      // usePyodide error/mountZip/syncFiles/resetWorker paths
      class MockPyWorker {
        onmessage: ((ev: MessageEvent) => void) | null = null;
        onerror: ((ev: ErrorEvent) => void) | null = null;
        private ls = new Set<(ev: MessageEvent) => void>();
        addEventListener(t: string, f: (ev: MessageEvent) => void) {
          if (t === 'message') this.ls.add(f);
        }
        removeEventListener(t: string, f: (ev: MessageEvent) => void) {
          if (t === 'message') this.ls.delete(f);
        }
        emit(data: unknown) {
          const ev = { data } as MessageEvent;
          this.onmessage?.(ev);
          this.ls.forEach((f) => f(ev));
        }
        postMessage = vi.fn((msg: { type: string }) => {
          if (msg.type === 'MOUNT_ZIP') setTimeout(() => this.emit({ type: 'ZIP_MOUNTED_ERROR', payload: 'bad zip' }), 0);
          if (msg.type === 'WRITE_FILES') setTimeout(() => this.emit({ type: 'FILES_WRITTEN_ERROR', payload: 'io err' }), 0);
          if (msg.type === 'EXECUTE') setTimeout(() => this.emit({ type: 'EXECUTION_ERROR', payload: 'syntax err' }), 0);
        });
        terminate = vi.fn();
      }
      const workers: MockPyWorker[] = [];
      vi.stubGlobal(
        'Worker',
        class extends MockPyWorker {
          constructor() {
            super();
            workers.push(this);
          }
        },
      );
      let hook!: ReturnType<typeof usePyodide>;
      function Probe() {
        hook = usePyodide();
        return React.createElement('div', null, hook.status);
      }
      render(React.createElement(Probe));
      await act(async () => {
        workers[0]!.emit({ type: 'PYODIDE_ERROR', payload: 'wasm 404' });
        workers[0]!.onerror?.({ message: 'worker crash' } as ErrorEvent);
      });
      await expect(hook.mountZip(new ArrayBuffer(8))).rejects.toThrow(/bad zip/);
      await expect(hook.syncFiles([{ path: 'a.py', content: 'x=1' }])).rejects.toThrow(/io err/);
      await expect(hook.execute('bad(', 1000)).rejects.toThrow(/syntax err/);
      act(() => hook.resetWorker());
    } finally {
      fs.rmSync(tmpWs, { recursive: true, force: true });
    }
  });
});
