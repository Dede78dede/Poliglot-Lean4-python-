/**
 * Wave 10A: Deep Branch Coverage for Backend Routes, Workers & Core Services
 *
 * Strictly zero mocks on verification-formula, session-manager, policy, zip-validator, or proof-outcome.
 */

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import * as fflate from 'fflate';
import WebSocket from 'ws';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { notebookRouter } from '../../server/src/routes/notebook';
import { proofReuseRouter } from '../../server/src/routes/proof-reuse';
import { diffRouter } from '../../server/src/routes/diff';
import { createDiscoveryRouter, processRepositoryZipBytes } from '../../server/src/routes/discovery';
import { createProofAutomationRouter } from '../../server/src/routes/proof-automation';
import { resolveLeanRunnerConfig } from '../../server/src/config/lean-runner-config';
import { LeanstralRepairService } from '../../server/src/services/autocorrect/leanstral-repair';
import { leanProbeClient } from '../../server/src/services/autocorrect/leanprobe-client';
import { proofReuseService } from '../../src/services/proof/reuse/proof-reuse-service';
import { structuralDiffEngine } from '../../src/services/diff/structural-diff';
import { featureFlagRegistry } from '../../shared/flags/feature-flag-registry';
import { LP2Adapter } from '../../src/services/translation/lp2-adapter';
import { evaluateWhenClause, evaluateWhenAST, resolveValue } from '../../src/services/when/when-evaluator';
import { ContextKeyService } from '../../src/services/navigation/context-key-service';
import { scheduledWorkflowsService } from '../../src/services/automation/scheduled-workflows';
import { autoArchiveService } from '../../src/services/automation/auto-archive';
import { settingsStore } from '../../src/services/settings/settings-store';
import {
  getToolchainBinding,
  isToolchainSupported,
  listSupportedToolchains,
} from '../../shared/config/toolchain-policy';
import {
  WorkspaceArchiveService,
  exportWorkspace as exportWorkspaceFn,
  inspectArchive as inspectArchiveFn,
  restoreWorkspace as restoreWorkspaceFn,
} from '../../server/src/services/workspace/workspace-archive-service';
import {
  DefaultLeanBeamClient,
  defaultLeanBeamClient,
  toLeanBeamProofOutcome,
} from '../../src/services/mcp/lean-beam-client';
import { HocuspocusServer } from '../../server/src/services/collaboration/hocuspocus-server';
import { TreeThinkProvider } from '../../src/services/proof/treethink/treethink-provider';
import { ChatStore } from '../../src/services/chat/chat-store';
import { LocalFileSystemProvider } from '../../src/services/storage/local-fs-provider';
import { GitHubProvider } from '../../src/services/storage/github-provider';
import { BridgeError } from '../../shared/errors/bridge-error';
import { centralErrorHandler } from '../../server/src/middleware/error-handler';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as encoding from 'lib0/encoding';

async function withServer(
  router: express.Router,
  mountPath: string,
  fn: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use(mountPath, router);
  app.use(centralErrorHandler);
  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const addr = server.address() as { port: number };
    await fn(`http://127.0.0.1:${addr.port}${mountPath}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('Wave 10A — Backend Routes, Config & Services Branch Coverage', () => {
  const tmpDirs: string[] = [];

  function makeTmpDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-w10a-'));
    tmpDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    vi.restoreAllMocks();
    for (const d of tmpDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('covers notebook, proof-reuse, diff & lean-runner-config branches', async () => {
    // LeanRunnerConfig edge cases
    expect(() => resolveLeanRunnerConfig({ LEAN_RUNNER_MODE: 'invalid' })).toThrow(/Invalid LEAN_RUNNER_MODE/);
    expect(() =>
      resolveLeanRunnerConfig({ NODE_ENV: 'production', LEAN_RUNNER_MODE: 'simulator' }),
    ).toThrow(/CRITICAL PRODUCTION GUARD/);
    expect(() =>
      resolveLeanRunnerConfig({ LEAN_RUNNER_MODE: 'auto', LEAN_BUILD_TIMEOUT_MS: '0' }),
    ).toThrow(/Invalid LEAN_BUILD_TIMEOUT_MS/);
    expect(() =>
      resolveLeanRunnerConfig({ LEAN_RUNNER_MODE: 'real', LEAN_RUNNER_URL: '' }),
    ).toThrow(/requires LEAN_RUNNER_URL/);
    const okCfg = resolveLeanRunnerConfig({
      NODE_ENV: 'production',
      LEAN_RUNNER_URL: 'https://runner.example.com',
      LEAN_RUNNER_AUTH_TOKEN: '  tok  ',
      LEAN_BUILD_TIMEOUT_MS: '12000',
    });
    expect(okCfg).toEqual({
      mode: 'real',
      runnerUrl: 'https://runner.example.com',
      timeoutMs: 12000,
      authToken: 'tok',
    });

    // Notebook router
    await withServer(notebookRouter, '/api/v1/notebook', async (base) => {
      const flagSpy = vi.spyOn(featureFlagRegistry, 'isEnabled').mockReturnValue(false);
      const disabledRes = await fetch(`${base}/sessions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      expect(disabledRes.status).toBe(403);

      flagSpy.mockReturnValue(true);
      const createRes = await fetch(`${base}/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(createRes.status).toBe(201);
      const created = (await createRes.json()) as { id: string; name: string };
      expect(created.name).toBe('Untitled Notebook');

      expect((await fetch(`${base}/sessions/missing-id`)).status).toBe(404);
      expect((await fetch(`${base}/sessions/${created.id}`)).status).toBe(200);

      expect((await fetch(`${base}/sessions/missing-id/cells`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(404);
      expect((await fetch(`${base}/sessions/${created.id}/cells`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cellId: '' }) })).status).toBe(400);
      expect((await fetch(`${base}/sessions/${created.id}/cells`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cellId: 'c1', code: 'print(1)' }) })).status).toBe(200);

      expect((await fetch(`${base}/sessions/missing-id`, { method: 'DELETE' })).status).toBe(404);
      expect((await fetch(`${base}/sessions/${created.id}`, { method: 'DELETE' })).status).toBe(200);
    });

    // Proof-reuse router
    await withServer(proofReuseRouter, '/api/v1/proof-reuse', async (base) => {
      expect((await fetch(`${base}/search`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(400);

      const searchSpy = vi.spyOn(proofReuseService, 'search');
      searchSpy.mockResolvedValueOnce([]);
      expect((await fetch(`${base}/search`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ goal: 'n = n', leanToolchain: 'v4.35.0' }) })).status).toBe(200);

      searchSpy.mockResolvedValueOnce([{ lemmaName: 'x', statement: 'n = n', proof: 'rfl', similarity: 0.99, leanToolchain: 'v4.35.0' } as never]);
      expect((await fetch(`${base}/search`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ goal: 'n = n', leanToolchain: 'v4.35.0', minSimilarity: 0.9 }) })).status).toBe(200);

      searchSpy.mockRejectedValueOnce(new Error('index corrupt'));
      expect((await fetch(`${base}/search`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ goal: 'n = n', leanToolchain: 'v4.35.0' }) })).status).toBe(500);
      searchSpy.mockRejectedValueOnce('plain failure');
      expect((await fetch(`${base}/search`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ goal: 'n = n', leanToolchain: 'v4.35.0' }) })).status).toBe(500);

      const metricsSpy = vi.spyOn(proofReuseService, 'metrics');
      metricsSpy.mockResolvedValueOnce({ indexedCount: 1, hitRate: 0.5 } as never);
      expect((await fetch(`${base}/metrics`)).status).toBe(200);
      metricsSpy.mockRejectedValueOnce(new Error('metrics fail'));
      expect((await fetch(`${base}/metrics`)).status).toBe(500);
      metricsSpy.mockRejectedValueOnce('metrics string fail');
      expect((await fetch(`${base}/metrics`)).status).toBe(500);

      expect((await fetch(`${base}/reindex`, { method: 'POST' })).status).toBe(200);
    });

    // Diff router
    await withServer(diffRouter, '/api/v1/diff', async (base) => {
      expect((await fetch(`${base}/structural`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ originalSource: 123 }) })).status).toBe(400);
      expect((await fetch(`${base}/structural`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ originalSource: 'a', modifiedSource: 'b' }) })).status).toBe(200);
      vi.spyOn(structuralDiffEngine, 'diff').mockImplementationOnce(() => {
        throw new Error('diff crash');
      });
      expect((await fetch(`${base}/structural`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ originalSource: 'a', modifiedSource: 'b' }) })).status).toBe(500);
    });
  });

  it('covers leanstral-repair, discovery & proof-automation branches', async () => {
    const repair = new LeanstralRepairService('http://127.0.0.1:9999/api/generate');
    const realFetch = globalThis.fetch;

    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    fetchSpy.mockResolvedValueOnce(new Response('{}', { status: 200 }));
    expect(await repair.isAvailable()).toBe(true);
    fetchSpy.mockRejectedValueOnce(new Error('offline'));
    expect(await repair.isAvailable()).toBe(false);
    fetchSpy.mockRestore();

    const probeSpy = vi.spyOn(leanProbeClient, 'checkDeclaration');
    probeSpy.mockResolvedValueOnce({ ok: true, simulated: false, diagnostics: [], rawOutput: 'ok' } as never);
    const r1 = await repair.repairProof('theorem t (n : Nat) : n = n := by induction m');
    expect(r1.success && r1.data.ok).toBe(true);

    probeSpy.mockResolvedValueOnce({ ok: false, simulated: false, diagnostics: [{ message: 'err1' }], rawOutput: 'bad' } as never);
    const r2 = await repair.repairProof('theorem t : True := by add_comm_deprecated');
    expect(r2.success && r2.data.repairedProof).toContain('Nat.add_comm');

    probeSpy.mockResolvedValueOnce({ ok: true, simulated: true, diagnostics: [], rawOutput: 'sim' } as never);
    const r3 = await repair.repairProof('theorem t : 1 = 1 := by sorry');
    expect(r3.success && r3.data.candidateValid).toBe(false);

    probeSpy.mockResolvedValueOnce({ ok: true, simulated: false, diagnostics: [], rawOutput: 'ok' } as never);
    const r4 = await repair.repairProof('theorem t : 1 = 1 := by rfl');
    expect(r4.success && r4.data.repairedProof).toContain('rfl');

    // Discovery router + processRepositoryZipBytes branches
    expect(() => processRepositoryZipBytes(fflate.zipSync({}), 'empty')).toThrow(/Empty ZIP/);
    const leanZip = fflate.zipSync({
      'owner-repo-abc/': new Uint8Array(0),
      'owner-repo-abc/lean-toolchain': fflate.strToU8('leanprover/lean4:v4.35.0\n'),
      'owner-repo-abc/Main.lean': fflate.strToU8('def x := 1'),
    });
    const leanImported = processRepositoryZipBytes(leanZip, 'repo', 'owner');
    expect(leanImported.project.type).toBe('lean4');

    const cExtZip = fflate.zipSync({
      'requirements.txt': fflate.strToU8('numpy==2.2.0\ntorch==2.5.0\n'),
      'pyproject.toml': fflate.strToU8('[project]\nrequires-python = ">=3.11"\n'),
      'app.py': fflate.strToU8('print(1)'),
      'notes.txt': fflate.strToU8('hi'),
    });
    const cExtRes = processRepositoryZipBytes(cExtZip, 'c-repo', 'owner', 'desc', 10, 'MIT');
    expect(cExtRes.package.tags).toContain('scientific');

    await withServer(createDiscoveryRouter(), '/api/v1/discovery', async (base) => {
      // Search: GitHub rate limited (429), ok items, network error, cache hit
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.startsWith('http://127.0.0.1:')) return realFetch(input, init);
        if (url.includes('ratelimit')) {
          return new Response('{}', { status: 429, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 5) } });
        }
        if (url.includes('neterr')) {
          throw new Error('github down');
        }
        if (url.includes('badzip')) {
          return new Response(Buffer.from(fflate.zipSync({ 'root/ok.py': fflate.strToU8('ok'), 'root/../../evil.py': fflate.strToU8('bad') })), { status: 200 });
        }
        if (url.includes('notfound')) {
          return new Response('nope', { status: 404, statusText: 'Not Found' });
        }
        if (url.includes('emptybody')) {
          return new Response(null, { status: 200 });
        }
        if (url.includes('toolargehdr')) {
          return new Response(new Uint8Array(10), { status: 200, headers: { 'content-length': String(600 * 1024 * 1024) } });
        }
        if (url.includes('streamover')) {
          const stream = new ReadableStream<Uint8Array>({
            start(ctrl) {
              ctrl.enqueue(new Uint8Array(300 * 1024 * 1024));
              ctrl.enqueue(new Uint8Array(300 * 1024 * 1024));
              ctrl.close();
            },
          });
          return new Response(stream, { status: 200 });
        }
        if (url.includes('zipball')) {
          return new Response(Buffer.from(cExtZip), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            items: [
              { id: 1, name: 'gh-item', description: null, stargazers_count: 5, html_url: 'https://github.com/o/gh-item' },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      });

      expect((await fetch(`${base}/search?q=ratelimit&ecosystem=lean4`, { headers: { 'x-github-token': 't' } })).status).toBe(429);
      expect((await fetch(`${base}/search?q=algebra&ecosystem=all`, { headers: { 'x-github-token': 't' } })).status).toBe(200);
      expect((await fetch(`${base}/search?q=algebra&ecosystem=all`)).status).toBe(200); // cache hit
      expect((await fetch(`${base}/search?q=neterr&ecosystem=python`)).status).toBe(200);

      // Import endpoints
      expect((await fetch(`${base}/import`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ repositoryUrl: 'http://evil.com/a/b' }) })).status).toBe(400);
      expect((await fetch(`${base}/import`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ repositoryUrl: 'not-a-url' }) })).status).toBe(400);
      expect((await fetch(`${base}/import`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ owner: 'owner', repo: 'notfound' }) })).status).toBe(404);
      expect((await fetch(`${base}/import`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ owner: 'owner', repo: 'emptybody' }) })).status).toBe(502);
      expect((await fetch(`${base}/import`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ owner: 'owner', repo: 'toolargehdr' }) })).status).toBe(413);
      expect((await fetch(`${base}/import`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ owner: 'owner', repo: 'badzip' }) })).status).toBe(400);
      expect((await fetch(`${base}/import`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ repositoryUrl: 'https://github.com/owner/okrepo.git', token: 'ghp_123' }) })).status).toBe(200);

      expect((await fetch(`${base}/package/missing`)).status).toBe(404);
      expect((await fetch(`${base}/inspect`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ files: 'bad' }) })).status).toBe(400);
      expect((await fetch(`${base}/inspect`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ecosystem: 'python', files: [] }) })).status).toBe(200);
    });

    // Proof Automation router
    const mockCoordinator = {
      isDuperEnabled: vi.fn().mockReturnValue(true),
      autoProve: vi.fn().mockResolvedValue({ proved: false }),
    };
    const mockAxle = {
      disprove: vi.fn().mockResolvedValue({ disproved: false }),
      extractProofStates: vi.fn().mockResolvedValue({ states: [] }),
      simplifyTheorem: vi.fn().mockResolvedValue({ simplified: '' }),
    };
    const mockSync = {
      syncWorkspace: vi.fn().mockReturnValue({ synced: true }),
    };
    const mockWs = {
      getWorkspace: vi.fn().mockReturnValue({ id: 'ws1' }),
    };
    await withServer(
      createProofAutomationRouter(mockCoordinator as never, mockAxle as never, mockSync as never, mockWs as never),
      '/api/v1/proof',
      async (base) => {
        // Duper error branches
        mockCoordinator.autoProve.mockRejectedValueOnce(new Error('VALIDATION_FAILED: bad'));
        expect((await fetch(`${base}/duper`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ goal: 'g' }) })).status).toBe(400);
        mockCoordinator.autoProve.mockRejectedValueOnce(new Error('TIMEOUT: too slow'));
        expect((await fetch(`${base}/duper`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ goal: 'g', timeoutMs: 500 }) })).status).toBe(408);
        mockCoordinator.autoProve.mockRejectedValueOnce('plain error');
        expect((await fetch(`${base}/duper`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ goal: 'g' }) })).status).toBe(500);

        // Axle branches
        mockAxle.disprove.mockRejectedValueOnce(Object.assign(new Error('limit'), { code: 'RATE_LIMITED', retryAfter: 5 }));
        expect((await fetch(`${base}/disprove`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ statement: 's' }) })).status).toBe(429);
        mockAxle.disprove.mockRejectedValueOnce(Object.assign(new Error('bad'), { status: 400 }));
        expect((await fetch(`${base}/disprove`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ statement: 's' }) })).status).toBe(400);
        mockAxle.disprove.mockRejectedValueOnce('boom');
        expect((await fetch(`${base}/disprove`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ statement: 's' }) })).status).toBe(500);

        mockAxle.extractProofStates.mockRejectedValueOnce(new Error('fail'));
        expect((await fetch(`${base}/extract-states`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: 'x' }) })).status).toBe(500);
        mockAxle.simplifyTheorem.mockRejectedValueOnce('fail-str');
        expect((await fetch(`${base}/simplify`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: 'x' }) })).status).toBe(500);

        mockSync.syncWorkspace.mockImplementationOnce(() => {
          throw 'sync str fail';
        });
        expect((await fetch(`${base}/workspaces/ws1/blueprint/sync`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'extract' }) })).status).toBe(500);

        // Probe & Speculative with real lean-beam client failing over HTTP
        vi.spyOn(featureFlagRegistry, 'isEnabled').mockImplementation(
          (k) => k === 'ENABLE_LEAN_BEAM' || k === 'ENABLE_PAPERPROOF_PLAYBACK',
        );
        defaultLeanBeamClient.setEndpoint('http://127.0.0.1:9999/mcp');
        defaultLeanBeamClient.setAvailable(true);
        vi.spyOn(defaultLeanBeamClient, 'runAt').mockRejectedValueOnce(
          new BridgeError('LEAN_BEAM_TOOLCHAIN_UNSUPPORTED', 'c1', { message: 'unsupported tc' }),
        );
        expect((await fetch(`${base}/probe`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'rfl', workspace: 'w', toolchain: 'v4.0.0' }) })).status).toBe(422);

        vi.spyOn(defaultLeanBeamClient, 'runAt').mockRejectedValueOnce(new Error('generic crash'));
        expect((await fetch(`${base}/probe`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'rfl' }) })).status).toBe(500);

        vi.spyOn(defaultLeanBeamClient, 'runAt').mockRejectedValueOnce(
          new BridgeError('LEAN_BEAM_TOOLCHAIN_UNSUPPORTED', 'c2', { message: 'tc' }),
        );
        expect((await fetch(`${base}/speculative`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'rfl', workspace: 'w', toolchain: 'bad' }) })).status).toBe(422);

        vi.spyOn(defaultLeanBeamClient, 'runAt').mockRejectedValueOnce(
          new BridgeError('LEAN_BEAM_UNAVAILABLE', 'c3', { message: 'down' }),
        );
        expect((await fetch(`${base}/speculative`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tactics: ['rfl'] }) })).status).toBe(503);

        vi.spyOn(defaultLeanBeamClient, 'runAt').mockRejectedValueOnce(new Error('unexpected'));
        expect((await fetch(`${base}/speculative`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tactics: ['rfl'] }) })).status).toBe(200);

        // Paperproof
        const { defaultPaperproofClient } = await import('../../src/services/mcp/paperproof-mcp-client');
        vi.spyOn(defaultPaperproofClient, 'callTool').mockResolvedValueOnce({
          success: true,
          toolName: 'lean_proof_steps',
          data: { steps: [] },
          durationMs: 1,
        });
        expect((await fetch(`${base}/paperproof`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: 'Main.lean', theoremName: 't1', action: 'steps' }) })).status).toBe(200);
        vi.spyOn(defaultPaperproofClient, 'callTool').mockResolvedValueOnce({
          success: false,
          toolName: 'lean_proof_structure',
          error: 'bad theorem',
          durationMs: 1,
        });
        expect((await fetch(`${base}/paperproof`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: 'Main.lean' }) })).status).toBe(400);
        const origEnv = process.env.NODE_ENV;
        const origPp = process.env.ENABLE_PAPERPROOF_PLAYBACK;
        process.env.NODE_ENV = 'production';
        delete process.env.ENABLE_PAPERPROOF_PLAYBACK;
        expect((await fetch(`${base}/paperproof`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) })).status).toBe(503);
        process.env.NODE_ENV = origEnv;
        if (origPp !== undefined) process.env.ENABLE_PAPERPROOF_PLAYBACK = origPp;
      },
    );
  });

  it('covers LP2Adapter, WhenEvaluator, ScheduledWorkflows, AutoArchive, ToolchainPolicy & WorkspaceArchiveService', async () => {
    // LP2Adapter
    const lp2 = new LP2Adapter();
    const flagSpy = vi.spyOn(featureFlagRegistry, 'isEnabled').mockReturnValue(false);
    await expect(lp2.pyToLean('def f(): return 1')).rejects.toThrow(/LP2_DISABLED/);
    await expect(lp2.leanToPy('def f : Int := 1')).rejects.toThrow(/LP2_DISABLED/);

    flagSpy.mockReturnValue(true);
    const pyCode = [
      'import math',
      'from typing import List',
      'def helper(x, items: list[int] = 0) -> bool:',
      '    while x > 0:',
      '        x = x - 1',
      '    for k in items:',
      '        pass',
      '    class Inner:',
      '        pass',
      '    yield x',
      '    items.append(1)',
      '    comp = [a for a in items]',
      '    msg = f"val={x}"',
      '    if x >= 1 and not False or x != 2:',
      '        return True',
      '    elif x == 0:',
      '        return False',
      '    else:',
      '        return 1 if x > 0 else -1',
      'def bare() -> None:',
      '    return',
      'def inline(n: int) -> int: return n * 2 // 2 % 3',
      'top_x = helper(1, 2)',
    ].join('\n');
    const pyRes = await lp2.pyToLean(pyCode);
    expect(pyRes.unsupportedConstructs).toEqual(
      expect.arrayContaining(['dynamic_import', 'while_loop', 'for_loop', 'class_definition', 'generator_yield', 'in_place_mutation', 'f_string']),
    );
    expect(pyRes.diagnostics.some((d) => d.code === 'LP2_INFERRED_PARAM_TYPE')).toBe(true);

    const leanCode = [
      'theorem thm1 : True := by trivial',
      'def f (n : Nat) (b : Bool) (xs : List Int) : Int :=',
      '  let y : Nat := if n = 0 then (if b then 1 else 2) else (g n b)',
      '  y',
      'def single : Unit := ()',
      '1 + 2',
    ].join('\n');
    const leanRes = await lp2.leanToPy(leanCode);
    expect(leanRes.unsupportedConstructs).toContain('lean_proof_or_monadic_construct');
    expect(leanRes.translated).toContain('def f(n: int, b: bool, xs: list[int]) -> int:');

    // WhenEvaluator
    const cks = new ContextKeyService();
    cks.setKey('editorLangId', 'lean4');
    expect(evaluateWhenClause(undefined, {})).toBe(true);
    expect(evaluateWhenClause('!editorHasMultipleSelections && (editorLangId == "lean4" || resourceExtname == ".py")', cks)).toBe(true);
    expect(evaluateWhenClause('invalid === syntax === ??', {})).toBe(false);
    expect(evaluateWhenAST({ type: 'unary', operator: '~' as never, operand: { type: 'literal', value: true } }, () => undefined)).toBe(false);
    expect(evaluateWhenAST({ type: 'unknown' as never } as never, () => undefined)).toBe(false);
    expect(resolveValue({ type: 'group', expression: { type: 'literal', value: 'ok' } }, () => undefined)).toBe('ok');
    expect(resolveValue({ type: 'unary', operator: '!', operand: { type: 'literal', value: false } }, () => undefined)).toBe(true);
    expect(evaluateWhenClause('k == "v"', new Map([['k', 'v']]))).toBe(true);
    expect(evaluateWhenClause('k == "v"', (k) => (k === 'k' ? 'v' : undefined))).toBe(true);

    // ScheduledWorkflows & AutoArchive & ToolchainPolicy
    expect(scheduledWorkflowsService.enableWorkflow('unknown-wf')).toBe(false);
    expect(scheduledWorkflowsService.disableWorkflow('unknown-wf')).toBe(false);
    expect(scheduledWorkflowsService.enableWorkflow('nightly-proof-check')).toBe(true);
    expect(scheduledWorkflowsService.disableWorkflow('nightly-proof-check')).toBe(true);
    expect((await scheduledWorkflowsService.runNightlyProofCheck()).success).toBe(true);
    for (let k = 0; k < 5; k++) {
      expect(scheduledWorkflowsService.runWeeklyArchive(100 + k).keptCount).toBeLessThanOrEqual(4);
    }
    expect(scheduledWorkflowsService.runWeeklyDependencyAudit().success).toBe(true);

    flagSpy.mockReturnValue(false);
    settingsStore.updateSettings('chat', { autoArchiveEnabled: false });
    expect(autoArchiveService.proposeArchive(['a.py'])).toBeNull();
    flagSpy.mockReturnValue(true);
    expect(autoArchiveService.proposeArchive(['.lake/build', 'node_modules/x'])).toBeNull();
    expect(autoArchiveService.proposeArchive(['Main.lean'])).not.toBeNull();
    autoArchiveService.acceptProposal();
    expect(autoArchiveService.proposeArchive(['Main.lean'])).not.toBeNull();
    autoArchiveService.rejectProposal();
    autoArchiveService.acceptProposal(); // no-op when null
    autoArchiveService.rejectProposal();

    expect(getToolchainBinding('v4.35.0')?.owner).toBe('femev-runner');
    expect(isToolchainSupported('v4.35.0')).toBe(true);
    expect(listSupportedToolchains().length).toBeGreaterThanOrEqual(11);

    // WorkspaceArchiveService edge branches
    const wsSvc = new WorkspaceArchiveService();
    expect(() => wsSvc.exportWorkspace({ workspaceId: 'w' }, { '../bad.py': 'x' })).toThrow(BridgeError);
    expect(() =>
      wsSvc.exportWorkspace({ workspaceId: 'w' }, { 'big.bin': new Uint8Array(6 * 1024 * 1024) }),
    ).toThrow(BridgeError);

    const exported = wsSvc.exportWorkspace(
      { workspaceId: 'w1', includeCollaboration: true },
      { 'Main.lean': 'def a := 1' },
      { collaboration: { 'doc1.bin': new Uint8Array([1, 2, 3]) } },
    );
    expect(wsSvc.inspectArchive(new Uint8Array([1, 2, 3])).valid).toBe(false);
    const noManifestZip = fflate.zipSync({ 'a.txt': fflate.strToU8('hi') });
    expect(wsSvc.inspectArchive(noManifestZip).errors).toContain('Missing manifest.json in archive root');
    const badJsonZip = fflate.zipSync({ 'manifest.json': fflate.strToU8('{not json') });
    expect(wsSvc.inspectArchive(badJsonZip).valid).toBe(false);
    const futureZip = fflate.zipSync({
      'manifest.json': fflate.strToU8(JSON.stringify({ schemaVersion: '999.0.0', files: [] })),
    });
    expect(wsSvc.inspectArchive(futureZip).errors.some((e) => e.includes('newer than supported'))).toBe(true);
    expect(() => wsSvc.restoreWorkspace({}, futureZip)).toThrow(BridgeError);

    const mismatchZip = fflate.zipSync({
      'manifest.json': fflate.strToU8(JSON.stringify({ schemaVersion: 1, workspaceId: 'w', files: [] })),
      'SHA256SUMS': fflate.strToU8('0000  vfs/Main.lean\ndead  missing.txt\n'),
      'vfs/Main.lean': fflate.strToU8('hello'),
    });
    expect(() => wsSvc.restoreWorkspace({}, mismatchZip)).toThrow(BridgeError);

    const srcDir = makeTmpDir();
    const destDir = makeTmpDir();
    fs.writeFileSync(path.join(srcDir, 'Main.lean'), 'def x := 1');
    fs.writeFileSync(path.join(destDir, 'Main.lean'), 'old');
    const buf = await exportWorkspaceFn({ sourceDirectory: srcDir, workspaceId: 'w2', leanToolchain: 'v4.35.0' });
    expect((await inspectArchiveFn(buf)).valid).toBe(true);
    expect((await inspectArchiveFn(Buffer.alloc(101 * 1024 * 1024).subarray(0))).valid).toBe(false);
    expect(() => wsSvc.restoreWorkspace({ targetWorkspaceId: path.basename(destDir), conflictPolicy: 'fail' }, buf, path.dirname(destDir))).toThrow(BridgeError);
    const dryRes = wsSvc.restoreWorkspace({ targetWorkspaceId: path.basename(destDir), conflictPolicy: 'rename', dryRun: true }, buf, path.dirname(destDir));
    expect(dryRes.dryRun).toBe(true);
    const renameRes = wsSvc.restoreWorkspace({ targetWorkspaceId: path.basename(destDir), conflictPolicy: 'rename', dryRun: false }, buf, path.dirname(destDir));
    expect(renameRes.applied).toBe(true);
    expect(fs.existsSync(path.join(destDir, 'Main.lean.bak'))).toBe(true);

    const dest2 = makeTmpDir();
    fs.writeFileSync(path.join(dest2, 'keep.txt'), 'k');
    await expect(restoreWorkspaceFn(buf, { destinationDirectory: dest2, conflictPolicy: 'fail' })).rejects.toThrow(BridgeError);
    const dryFn = await restoreWorkspaceFn(buf, { destinationDirectory: makeTmpDir(), dryRun: true });
    expect(dryFn.dryRun).toBe(true);
    const liveFn = await restoreWorkspaceFn(buf, { destinationDirectory: makeTmpDir(), dryRun: false });
    expect(liveFn.success).toBe(true);
  });

  it('covers LeanBeamClient, TreeThinkProvider, HocuspocusServer, ChatStore, LocalFS, GitHub & PyodideWorker', async () => {
    // LeanBeamClient
    const flagSpy = vi.spyOn(featureFlagRegistry, 'isEnabled').mockReturnValue(true);
    const beam = new DefaultLeanBeamClient({ available: true, endpoint: 'http://127.0.0.1:9001/mcp' });
    expect(await beam.isAvailable()).toBe(true);
    await expect(new DefaultLeanBeamClient({ available: false }).connect()).rejects.toThrow(/unavailable|unconfigured/i);
    await beam.connect();
    expect(beam.isConnected()).toBe(true);
    expect(beam.getSnapshot().toolsCount).toBeGreaterThan(10);
    expect(beam.getTool('lean_run_at')?.name).toBe('lean_run_at');
    expect(toLeanBeamProofOutcome({ valid: true, goalsBefore: [], goalsAfter: [], errors: [], durationMs: 2 }).kind).toBe('preflight');
    expect(toLeanBeamProofOutcome({ valid: false, goalsBefore: [], goalsAfter: [], errors: ['contains sorry'], durationMs: 2 }).sorryFree).toBe(false);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: '1',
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
                  durationMs: 3,
                }),
              },
            ],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    expect((await beam.callTool({ toolName: 'lean_run_at', arguments: { path: 'A.lean', version: 1, line: 1, character: 0, text: 'trivial', workspace: 'w1' } })).success).toBe(true);
    expect((await beam.callTool({ toolName: 'lean_run_at_handle', arguments: { path: 'A.lean', version: 1, line: 1, character: 0, text: 'trivial', workspace: 'w2' } })).success).toBe(true);
    expect((await beam.callTool({ toolName: 'lean_run_with', arguments: { path: 'A.lean', handle: 'h-1', text: 'rfl', workspace: 'w3' } })).success).toBe(true);
    expect((await beam.callTool({ toolName: 'lean_run_with_linear', arguments: { path: 'A.lean', handle: 'h-1', text: 'rfl', workspace: 'w4' } })).success).toBe(true);
    expect(beam.getActiveWorkspaces().length).toBe(3);

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ jsonrpc: '2.0', result: { structuredContent: [{ path: 'A.lean', line: 10, type: 'sorry', goal: 'True' }] } }), { status: 200 }),
    );
    expect((await beam.callTool({ toolName: 'lean_todo', arguments: { path: 'A.lean', version: 1, startLine: 1, startCharacter: 0, endLine: 20, endCharacter: 0 } })).success).toBe(true);

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message: 'rpc err' } }), { status: 200 }),
    );
    expect((await beam.callTool({ toolName: 'custom_tool', arguments: {} })).success).toBe(false);

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('fail', { status: 502 }));
    await expect(beam.runAt({ path: 'A.lean', version: 1, line: 1, character: 0, text: 'rfl' })).rejects.toThrow(BridgeError);

    const ac = new AbortController();
    ac.abort();
    await expect(beam.runAt({ path: 'A.lean', version: 1, line: 1, character: 0, text: 'rfl', signal: ac.signal })).rejects.toThrow();
    await beam.disconnect();

    // TreeThinkProvider
    const tt = new TreeThinkProvider();
    expect(tt.isAvailable('ftp://invalid')).toBe(false);
    expect(tt.isAvailable('http://127.0.0.1:9999/expand')).toBe(true);
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('net down'));
    await expect(tt.treeSearch({ goal: 'n = n', endpointOverride: 'http://127.0.0.1:9999/expand' })).rejects.toThrow(BridgeError);
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('bad', { status: 500 }));
    await expect(tt.treeSearch({ goal: 'n = n', endpointOverride: 'http://127.0.0.1:9999/expand' })).rejects.toThrow(BridgeError);
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('{invalid', { status: 200 }));
    await expect(tt.treeSearch({ goal: 'n = n', endpointOverride: 'http://127.0.0.1:9999/expand' })).rejects.toThrow(BridgeError);
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({ bad: true }), { status: 200 }));
    await expect(tt.treeSearch({ goal: 'n = n', endpointOverride: 'http://127.0.0.1:9999/expand' })).rejects.toThrow(BridgeError);
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ candidates: [{ tactic: 'rfl', score: 1, closed: true }] }), { status: 200 }),
    );
    const ttOk = await tt.treeSearch({ goal: 'n = n', method: 'beam', endpointOverride: 'http://127.0.0.1:9999/expand' });
    expect(ttOk.candidateClosed).toBe(true);

    // HocuspocusServer recovery, diff insertAt & live WS upgrade
    const collabRoot = makeTmpDir();
    fs.mkdirSync(path.join(collabRoot, '.collab'), { recursive: true });
    fs.writeFileSync(path.join(collabRoot, '.collab', 'Doc.lean.yjsbin'), Buffer.from([255, 254, 0, 1])); // corrupt bin
    fs.writeFileSync(path.join(collabRoot, '.collab', 'Doc.lean.yjs'), 'def restored := 1', 'utf8');
    const hp = new HocuspocusServer();
    const docState = hp.getOrCreateDocument(collabRoot, 'Doc.lean');
    expect(docState.content).toBe('def restored := 1');
    const edited = hp.applyUpdate(collabRoot, 'Doc.lean', { text: '2', insertAt: 16, deleteCount: 1 });
    expect(edited.content).toBe('def restored := 2');
    hp.updatePeerCursor(collabRoot, 'Doc.lean', 'p1', 'alice', { line: 1, ch: 1 });
    hp.removePeer(collabRoot, 'Doc.lean', 'p1');

    const rawHttp = http.createServer((_req, res) => res.end('ok'));
    const wss = hp.attachUpgradeHandler(rawHttp, { workspacePath: collabRoot });
    await new Promise<void>((r) => rawHttp.listen(0, '127.0.0.1', () => r()));
    const port = (rawHttp.address() as { port: number }).port;
    try {
      // Query ?token= rejected (401)
      await expect(
        new Promise<void>((resolve, reject) => {
          const ws = new WebSocket(`ws://127.0.0.1:${port}/collab?token=polyglot-collab-token-default&room=Doc.lean`, {
            headers: { Origin: 'http://localhost:3000' },
          });
          ws.once('unexpected-response', (_req, res) => {
            expect(res.statusCode).toBe(401);
            resolve();
          });
          ws.once('open', () => reject(new Error('Expected 401')));
        }),
      ).resolves.toBeUndefined();

      // Bad origin rejected (403)
      const badOriginTicket = await hp.issueTicket({ tenantId: 'default', userId: 'w10a-bad', role: 'collaborator', room: 'Doc.lean' });
      await expect(
        new Promise<void>((resolve, reject) => {
          const ws = new WebSocket(`ws://127.0.0.1:${port}/collab?ticket=${encodeURIComponent(badOriginTicket.ticket)}&room=Doc.lean`, {
            headers: { Origin: 'https://evil.com' },
          });
          ws.once('error', reject);
          ws.once('open', () => resolve());
        }),
      ).rejects.toThrow();

      // Valid WS connection + sync + awareness + unsupported frame -> close
      const goodTicket = await hp.issueTicket({ tenantId: 'default', userId: 'w10a-ok', role: 'collaborator', room: 'Doc.lean' });
      await new Promise<void>((resolve) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/collab?ticket=${encodeURIComponent(goodTicket.ticket)}&room=Doc.lean`, {
          headers: { Origin: 'http://localhost:3000' },
        });
        ws.once('open', () => {
          const awDoc = new Y.Doc();
          const aw = new awarenessProtocol.Awareness(awDoc);
          aw.setLocalStateField('user', { name: 'bob' });
          const enc = encoding.createEncoder();
          encoding.writeVarUint(enc, 1);
          encoding.writeVarUint8Array(enc, awarenessProtocol.encodeAwarenessUpdate(aw, [awDoc.clientID]));
          ws.send(encoding.toUint8Array(enc));

          const syncEnc = encoding.createEncoder();
          encoding.writeVarUint(syncEnc, 0);
          syncProtocol.writeSyncStep1(syncEnc, awDoc);
          ws.send(encoding.toUint8Array(syncEnc));

          // Unsupported message type (99) closes cleanly
          const badEnc = encoding.createEncoder();
          encoding.writeVarUint(badEnc, 99);
          ws.send(encoding.toUint8Array(badEnc));
        });
        ws.once('close', () => resolve());
      });
    } finally {
      wss.close();
      await new Promise<void>((r) => rawHttp.close(() => r()));
    }

    // ChatStore slash commands & branches
    const chat = new ChatStore();
    const sess = chat.createNewSession('Test Chat', 'no-ai', 'none');
    chat.setAutonomousMode(sess.id, true);
    chat.selectSession('non-existent');
    await chat.sendMessage('/formalize even > 2');
    await chat.sendMessage('/search prime');
    await chat.sendMessage('/blueprint');
    await chat.sendMessage('/skill prover');
    await chat.sendMessage('/archive');
    await chat.sendMessage('/unknown-cmd');
    await chat.sendMessage('/prove goal', [], { path: 'Main.lean', content: 'def x := 1' });
    const withDiff = chat.getActiveSession()!.messages.find((m) => m.proposedDiff);
    expect(chat.applyDiff(withDiff!.id, () => undefined)).toBe(true);
    chat.rejectDiff('none');
    await chat.sendMessage('hello deterministic');
    expect(() => chat.exportSessionJson('missing')).toThrow();
    expect(chat.exportSessionJson(sess.id)).toContain('Test Chat');
    chat.stopGeneration();
    chat.deleteSession(sess.id);

    // LocalFileSystemProvider & GitHubProvider edge branches
    const localFs = new LocalFileSystemProvider();
    expect(await localFs.promptSelectDirectory()).toMatchObject({ success: false });
    expect(await localFs.readProjectFromDirectory()).toMatchObject({ success: false });
    expect(await localFs.saveProject({ id: 'p', name: 'n', type: 'python', files: [], createdAt: '', updatedAt: '' })).toMatchObject({ success: false });
    expect((await localFs.checkSyncStatus({ id: 'p', name: 'n', type: 'python', files: [], createdAt: '', updatedAt: '' })).status).toBe('disconnected');

    const gh = new GitHubProvider();
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('offline'));
    expect((await gh.initiateDeviceFlow()).success).toBe(false);
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('offline'));
    expect((await gh.pollDeviceToken('dc')).success).toBe(false);
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('{}', { status: 401 }));
    expect((await gh.getUserProfile('tok')).error).toMatchObject({ code: 'UNAUTHORIZED' });
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('{}', { status: 403 }));
    expect((await gh.listRepositories('tok')).error).toMatchObject({ code: 'RATE_LIMITED' });
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('{}', { status: 404 }));
    expect((await gh.listBranches('o', 'r', 'tok')).error).toMatchObject({ code: 'NOT_FOUND' });
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({ message: 'bad' }), { status: 500 }));
    expect((await gh.createRepository('r', true, 'tok')).error).toMatchObject({ code: 'INTERNAL_ERROR' });

    // PyodideWorker message handlers
    const messages: unknown[] = [];
    const origSelf = (globalThis as Record<string, unknown>).self;
    (globalThis as Record<string, unknown>).self = {
      postMessage: (m: unknown) => messages.push(m),
      onmessage: null,
    };
    vi.resetModules();
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline wasm'));
    await import('../../src/workers/pyodide.worker');
    await new Promise((r) => setTimeout(r, 20));
    const onMsg = ((globalThis as Record<string, unknown>).self as { onmessage: (e: { data: unknown }) => Promise<void> }).onmessage;
    await onMsg({ data: null });
    await onMsg({ data: { type: 'PING' } });
    await onMsg({ data: { type: 'EXECUTE', payload: { code: 'print(1)' } } });
    await onMsg({ data: { type: 'MOUNT_ZIP', payload: { buffer: new Uint8Array([1]) } } });
    await onMsg({ data: { type: 'WRITE_FILES', payload: { files: [{ path: 'dir/a.py', content: 'x=1' }] } } });
    expect(messages.some((m) => (m as { type?: string }).type === 'PONG')).toBe(true);
    expect(messages.some((m) => (m as { type?: string }).type === 'EXECUTION_ERROR')).toBe(true);
    expect(messages.some((m) => (m as { type?: string }).type === 'ZIP_MOUNTED_SUCCESS')).toBe(true);
    expect(messages.some((m) => (m as { type?: string }).type === 'FILES_WRITTEN_SUCCESS')).toBe(true);
    if (origSelf === undefined) {
      delete (globalThis as Record<string, unknown>).self;
    } else {
      (globalThis as Record<string, unknown>).self = origSelf;
    }
  });
});
