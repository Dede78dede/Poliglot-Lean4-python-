import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import * as fflate from 'fflate';
import WebSocket from 'ws';

import { createProofAutomationRouter } from '../../server/src/routes/proof-automation';
import {
  createDiscoveryRouter,
  derivePythonMetadata,
  processRepositoryZipBytes,
} from '../../server/src/routes/discovery';
import {
  createPublicAuthRouter,
  createProtectedAuthRouter,
} from '../../server/src/routes/auth';
import { createProjectsRouter } from '../../server/src/routes/projects';
import { createWorkspacesRouter } from '../../server/src/routes/workspaces';
import { createWorkspaceArchiveRouter } from '../../server/src/routes/workspace';
import { createFilesRouter } from '../../server/src/routes/files';
import { createAutoCorrectRouter } from '../../server/src/routes/autocorrect';
import { createLeanRouter } from '../../server/src/routes/lean';
import { createBlueprintRouter } from '../../server/src/routes/blueprint';
import { createGitHubAuthRouter } from '../../server/src/routes/github-auth';
import { translationRouter } from '../../server/src/routes/translation';
import { configRouter } from '../../server/src/routes/config';
import { createFemevRouter } from '../../server/src/routes/femev';
import { proposalLoopRouter } from '../../server/src/routes/proposal-loop';

import { WorkspaceStore } from '../../server/src/services/collaboration/workspace-store';
import { BlueprintRelay } from '../../server/src/services/collaboration/blueprint-relay';
import {
  LeanProjectRunner,
  ToolchainNotInstalledError,
  LakeProcessExecutionError,
} from '../../server/src/services/lean-project-runner';
import {
  KiminaClientProxy,
  KiminaTimeoutError,
  KiminaCorrelationMismatchError,
  parseObservedAxioms,
} from '../../server/src/services/kimina-client-proxy';
import {
  canonicalizeJsonJcs,
  resolveServerProvenanceKeyRing,
  verifyServerExecutionProvenance,
  SingleInstanceAtomicReplayStore,
  assertPathContained,
  buildCanonicalProvenancePayload,
  sha256Hex,
  PROVENANCE_SCHEMA_VERSION,
  PROVENANCE_ISSUER,
  type ServerExecutionProvenance,
  type ProvenanceSubject,
} from '../../server/src/services/verification/server-provenance';
import {
  evaluateComparability,
  auditAxioms,
  adjudicateHybridConsensus,
  hybridAdjudicator,
  toAdjudicationResultV1,
  CANONICAL_VERIFICATION_PROTOCOL,
  STANDARD_AXIOM_POLICY,
  type VerificationRequestV1,
  type EngineEvidence,
} from '../../server/src/services/verification/hybrid-adjudicator';
import { SessionManager } from '../../server/src/services/session-manager';
import { UserStore } from '../../server/src/services/auth/user-store';
import { BlueprintSyncService } from '../../server/src/services/proof/blueprint-sync';
import { NumpySpecBridge } from '../../server/src/services/numpyspec/numpyspec-bridge';
import { ProvepyBridge } from '../../server/src/services/provepy/provepy-bridge';
import { AxleRepairService } from '../../server/src/services/autocorrect/axle-repair';
import { parseLeanProjectSyntax } from '../../server/src/services/lean-parser-fallback';
import { featureFlagRegistry } from '../../shared/flags/feature-flag-registry';
import { ENGINE_MODES } from '../../shared/types/verification-ui';
import { authMiddleware } from '../../server/src/middleware/auth';
import { centralErrorHandler } from '../../server/src/middleware/error-handler';
import { tokenVault } from '../../server/src/services/auth/token-vault';
import { APP_ROLES } from '../../shared/auth/roles';
import { leanProbeClient } from '../../server/src/services/autocorrect/leanprobe-client';
import { leanstralRepairService } from '../../server/src/services/autocorrect/leanstral-repair';
import { axleRepairService } from '../../server/src/services/autocorrect/axle-repair';
import { veriphyClient } from '../../server/src/services/autocorrect/veriphy-client';
import { defaultLeanBeamClient } from '../../src/services/mcp/lean-beam-client';
import { defaultPaperproofClient } from '../../src/services/mcp/paperproof-mcp-client';
import { paperproofClient } from '../../src/services/femev/paperproof-http-client';
import { lp2Adapter } from '../../src/services/translation/lp2-adapter';
import { proposalLoop } from '../../src/services/proof/proposal-loop/proposal-loop';

async function withHttpServer<T>(
  app: express.Express,
  fn: (baseUrl: string, server: http.Server) => Promise<T>,
): Promise<T> {
  app.use(centralErrorHandler);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  try {
    return await fn(`http://127.0.0.1:${port}`, server);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const tempPaths: string[] = [];

afterAll(async () => {
  for (const p of tempPaths) {
    await fsp.rm(p, { recursive: true, force: true }).catch(() => {});
  }
  await fsp.rm(path.resolve(process.cwd(), 'projects'), { recursive: true, force: true }).catch(() => {});
});

describe('Backend Routes & Services Gap Closure', () => {
  const realFetch = globalThis.fetch;

  beforeEach(() => {
    featureFlagRegistry.reset();
  });

  afterEach(() => {
    featureFlagRegistry.reset();
    vi.restoreAllMocks();
    globalThis.fetch = realFetch;
    delete process.env.POLYGLOT_ADMIN_PASSCODE;
    delete process.env.GITHUB_CLIENT_ID;
    delete process.env.ENABLE_PAPERPROOF_PLAYBACK;
  });

  it('exercises proof-automation routes across error, validation, consent, speculative & paperproof branches', async () => {
    const store = new WorkspaceStore();
    const ws = store.createWorkspace({
      id: 'ws-pa-test',
      name: 'PA Test',
      nodes: [
        {
          id: 'n1',
          name: 'T1',
          kind: 'theorem',
          layer: 0,
          status: 'unproven',
          signature: 'theorem t1 : True',
          filePath: 'Main.lean',
          lineRange: { start: 1, end: 2 },
          code: 'theorem t1 : True := by sorry',
          language: 'lean4',
        },
      ],
      edges: [],
    });

    const coordinatorStub = {
      isDuperEnabled: vi.fn(() => true),
      autoProve: vi.fn(async () => ({ proved: true, durationMs: 5 })),
    };
    const axleStub = {
      disprove: vi.fn(async () => ({ hasCounterexample: false })),
      extractProofStates: vi.fn(async () => ({ totalLines: 1, perLineStates: [] })),
      simplifyTheorem: vi.fn(async () => ({ simplifiedCode: 'rfl' })),
    };
    const syncService = new BlueprintSyncService();

    const app = express();
    app.use(express.json());
    app.use('/api/v1/proof', createProofAutomationRouter(coordinatorStub as never, axleStub as never, syncService, store));

    await withHttpServer(app, async (base) => {
      let res = await realFetch(`${base}/api/v1/proof/duper`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(400);

      coordinatorStub.isDuperEnabled.mockReturnValueOnce(false);
      res = await realFetch(`${base}/api/v1/proof/duper`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ goal: '1=1' }),
      });
      expect(res.status).toBe(503);

      res = await realFetch(`${base}/api/v1/proof/duper`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ goal: '1=1', timeoutMs: 200 }),
      });
      expect(res.status).toBe(200);

      coordinatorStub.autoProve.mockRejectedValueOnce(new Error('VALIDATION_FAILED bad goal'));
      expect((await realFetch(`${base}/api/v1/proof/duper`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ goal: '1=1' }),
      })).status).toBe(400);

      coordinatorStub.autoProve.mockRejectedValueOnce(new Error('TIMEOUT exceeded'));
      expect((await realFetch(`${base}/api/v1/proof/duper`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ goal: '1=1' }),
      })).status).toBe(408);

      coordinatorStub.autoProve.mockRejectedValueOnce(new Error('BOOM'));
      expect((await realFetch(`${base}/api/v1/proof/duper`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ goal: '1=1' }),
      })).status).toBe(500);

      // /disprove branches
      expect((await realFetch(`${base}/api/v1/proof/disprove`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(400);
      expect((await realFetch(`${base}/api/v1/proof/disprove`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ statement: '1=2', consentGiven: true }),
      })).status).toBe(200);

      axleStub.disprove.mockRejectedValueOnce(Object.assign(new Error('consent'), { code: 'CONSENT_REQUIRED' }));
      expect((await realFetch(`${base}/api/v1/proof/disprove`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ statement: 'x' }) })).status).toBe(403);

      axleStub.disprove.mockRejectedValueOnce(Object.assign(new Error('rate'), { code: 'RATE_LIMITED', retryAfter: 12 }));
      expect((await realFetch(`${base}/api/v1/proof/disprove`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ statement: 'x' }) })).status).toBe(429);

      axleStub.disprove.mockRejectedValueOnce(Object.assign(new Error('VALIDATION_FAILED bad'), { status: 400 }));
      expect((await realFetch(`${base}/api/v1/proof/disprove`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ statement: 'x' }) })).status).toBe(400);

      axleStub.disprove.mockRejectedValueOnce(new Error('unexpected'));
      expect((await realFetch(`${base}/api/v1/proof/disprove`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ statement: 'x' }) })).status).toBe(500);

      // /extract-states & /simplify
      expect((await realFetch(`${base}/api/v1/proof/extract-states`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(400);
      expect((await realFetch(`${base}/api/v1/proof/extract-states`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: 'rfl', consentGiven: true }) })).status).toBe(200);
      axleStub.extractProofStates.mockRejectedValueOnce(Object.assign(new Error('no'), { status: 403 }));
      expect((await realFetch(`${base}/api/v1/proof/extract-states`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: 'rfl' }) })).status).toBe(403);
      axleStub.extractProofStates.mockRejectedValueOnce(new Error('err'));
      expect((await realFetch(`${base}/api/v1/proof/extract-states`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: 'rfl' }) })).status).toBe(500);

      expect((await realFetch(`${base}/api/v1/proof/simplify`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(400);
      expect((await realFetch(`${base}/api/v1/proof/simplify`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: 'rfl', consentGiven: true }) })).status).toBe(200);
      axleStub.simplifyTheorem.mockRejectedValueOnce(Object.assign(new Error('no'), { code: 'CONSENT_REQUIRED' }));
      expect((await realFetch(`${base}/api/v1/proof/simplify`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: 'rfl' }) })).status).toBe(403);
      axleStub.simplifyTheorem.mockRejectedValueOnce(new Error('err'));
      expect((await realFetch(`${base}/api/v1/proof/simplify`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: 'rfl' }) })).status).toBe(500);

      // /workspaces/:id/blueprint/sync
      expect((await realFetch(`${base}/api/v1/proof/workspaces/${ws.id}/blueprint/sync`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(400);
      expect((await realFetch(`${base}/api/v1/proof/workspaces/missing/blueprint/sync`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'reconcile' }) })).status).toBe(404);
      expect((await realFetch(`${base}/api/v1/proof/workspaces/${ws.id}/blueprint/sync`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'reconcile' }) })).status).toBe(200);

      // /probe & /speculative
      featureFlagRegistry.set('ENABLE_LEAN_BEAM', false);
      expect((await realFetch(`${base}/api/v1/proof/probe`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'rfl' }) })).status).toBe(503);
      expect((await realFetch(`${base}/api/v1/proof/speculative`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'rfl' }) })).status).toBe(503);

      featureFlagRegistry.set('ENABLE_LEAN_BEAM', true);
      expect((await realFetch(`${base}/api/v1/proof/probe`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(400);
      expect((await realFetch(`${base}/api/v1/proof/speculative`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(400);
      expect((await realFetch(`${base}/api/v1/proof/speculative`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tactics: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'] }) })).status).toBe(400);

      vi.spyOn(defaultLeanBeamClient, 'runAt').mockResolvedValue({
        valid: true,
        goalsBefore: ['1 = 1'],
        goalsAfter: [],
        errors: [],
        durationMs: 2,
      });
      expect((await realFetch(`${base}/api/v1/proof/probe`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'rfl' }) })).status).toBe(200);
      expect((await realFetch(`${base}/api/v1/proof/speculative`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tactics: ['rfl', 'omega'] }) })).status).toBe(200);

      vi.spyOn(defaultLeanBeamClient, 'runAt').mockRejectedValue(Object.assign(new Error('bad toolchain'), { code: 'LEAN_BEAM_TOOLCHAIN_UNSUPPORTED' }));
      expect((await realFetch(`${base}/api/v1/proof/probe`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'rfl' }) })).status).toBe(422);
      expect((await realFetch(`${base}/api/v1/proof/speculative`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'rfl' }) })).status).toBe(422);

      vi.spyOn(defaultLeanBeamClient, 'runAt').mockRejectedValue(Object.assign(new Error('offline'), { code: 'LEAN_BEAM_UNAVAILABLE' }));
      expect((await realFetch(`${base}/api/v1/proof/probe`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'rfl' }) })).status).toBe(503);
      expect((await realFetch(`${base}/api/v1/proof/speculative`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tactics: ['rfl', 'simp'] }) })).status).toBe(503);

      vi.spyOn(defaultLeanBeamClient, 'runAt').mockRejectedValue(new Error('unexpected beam error'));
      expect((await realFetch(`${base}/api/v1/proof/probe`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'rfl' }) })).status).toBe(500);
      expect((await realFetch(`${base}/api/v1/proof/speculative`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'rfl' }) })).status).toBe(200);

      // /paperproof
      vi.spyOn(defaultPaperproofClient, 'callTool').mockResolvedValueOnce({ success: true, data: { steps: [] } });
      expect((await realFetch(`${base}/api/v1/proof/paperproof`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'steps', force: true }) })).status).toBe(200);
      vi.spyOn(defaultPaperproofClient, 'callTool').mockResolvedValueOnce({ success: false, error: 'missing theorem' });
      expect((await realFetch(`${base}/api/v1/proof/paperproof`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ force: true }) })).status).toBe(400);
      vi.spyOn(defaultPaperproofClient, 'callTool').mockRejectedValueOnce(new Error('crash'));
      expect((await realFetch(`${base}/api/v1/proof/paperproof`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ force: true }) })).status).toBe(500);
    });
  });

  it('exercises discovery metadata, ZIP processing, GitHub import, streaming limits & search fallback', async () => {
    const metaPure = derivePythonMetadata([
      { path: 'pkg/setup.cfg', content: '[options]\npython_requires = >=3.10\n' },
      { path: 'requirements.txt', content: 'numpy>=1.26\n' },
      { path: 'main.py', content: 'import numpy as np\nprint(np.array([1]))\n' },
    ]);
    expect(metaPure.purePython).toBe(true);
    expect(metaPure.tags).toContain('scientific');

    const metaEnvYml = derivePythonMetadata([
      { path: 'environment.yml', content: 'dependencies:\n  - python=3.12\n' },
      { path: 'requirements.txt', content: 'torch==2.5.0\n' },
    ]);
    expect(metaEnvYml.pythonVersion).toContain('3.12');

    const emptyZip = fflate.zipSync({});
    expect(() => processRepositoryZipBytes(emptyZip, 'empty')).toThrow(/Empty ZIP archive/i);

    const leanZip = fflate.zipSync({
      'owner-repo-sha/lean-toolchain': fflate.strToU8('v4.35.0-rc4\n'),
      'owner-repo-sha/Main.lean': fflate.strToU8('theorem t : True := trivial\n'),
    });
    expect(processRepositoryZipBytes(leanZip, 'repo', 'owner').project.type).toBe('lean4');

    const pyZip = fflate.zipSync({
      'owner-py-sha/pyproject.toml': fflate.strToU8('[project]\nrequires-python = ">=3.11"\n'),
      'owner-py-sha/app.py': fflate.strToU8('x = 1\n'),
    });
    expect(processRepositoryZipBytes(pyZip, 'pyrepo', 'owner').project.type).toBe('python');

    const app = express();
    app.use(express.json());
    app.use('/api/v1/discovery', createDiscoveryRouter());

    await withHttpServer(app, async (base) => {
      expect((await realFetch(`${base}/api/v1/discovery/package/missing-id`)).status).toBe(404);
      expect((await realFetch(`${base}/api/v1/discovery/package/mathlib4-topology-sample`)).status).toBe(200);
      expect((await realFetch(`${base}/api/v1/discovery/inspect`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(400);
      expect((await realFetch(`${base}/api/v1/discovery/inspect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ecosystem: 'lean4', files: [{ path: 'Main.lean', content: 'theorem t : True := trivial' }] }),
      })).status).toBe(200);
      expect((await realFetch(`${base}/api/v1/discovery/inspect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ecosystem: 'python', files: [{ path: 'main.py', content: 'x = 1' }] }),
      })).status).toBe(200);

      globalThis.fetch = vi.fn(async () =>
        new Response(
          JSON.stringify({
            items: [
              {
                id: 99,
                name: 'lean-algo',
                description: null,
                stargazers_count: 10,
                html_url: 'https://github.com/org/lean-algo',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      ) as typeof fetch;

      let res = await realFetch(`${base}/api/v1/discovery/search?q=matrix&ecosystem=all`, {
        headers: { 'x-github-token': 'ghp_123' },
      });
      expect(res.status).toBe(200);
      res = await realFetch(`${base}/api/v1/discovery/search?q=matrix&ecosystem=all`);
      expect(res.status).toBe(200);

      globalThis.fetch = vi.fn(async () =>
        new Response('{}', {
          status: 403,
          headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 30) },
        }),
      ) as typeof fetch;
      res = await realFetch(`${base}/api/v1/discovery/search?q=ratecheck&ecosystem=python`);
      expect(res.status).toBe(429);

      expect((await realFetch(`${base}/api/v1/discovery/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repositoryUrl: 'http://evil.example.com/a/b' }),
      })).status).toBe(400);
      expect((await realFetch(`${base}/api/v1/discovery/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repositoryUrl: 'not a url' }),
      })).status).toBe(400);
      expect((await realFetch(`${base}/api/v1/discovery/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ owner: '..', repo: 'bad' }),
      })).status).toBe(400);

      globalThis.fetch = vi.fn(async () => new Response('{}', { status: 429 })) as typeof fetch;
      expect((await realFetch(`${base}/api/v1/discovery/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repositoryUrl: 'https://github.com/org/repo.git' }),
      })).status).toBe(429);

      globalThis.fetch = vi.fn(async () => new Response('Not Found', { status: 404, statusText: 'Not Found' })) as typeof fetch;
      expect((await realFetch(`${base}/api/v1/discovery/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ owner: 'org', repo: 'missing' }),
      })).status).toBe(404);

      globalThis.fetch = vi.fn(async () =>
        new Response(new Uint8Array([1]), {
          status: 200,
          headers: { 'content-length': String(600 * 1024 * 1024) },
        }),
      ) as typeof fetch;
      expect((await realFetch(`${base}/api/v1/discovery/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-github-token': 'tok' },
        body: JSON.stringify({ owner: 'org', repo: 'huge' }),
      })).status).toBe(413);

      globalThis.fetch = vi.fn(async () => new Response(Buffer.from(pyZip), { status: 200 })) as typeof fetch;
      res = await realFetch(`${base}/api/v1/discovery/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ owner: 'org', repo: 'valid' }),
      });
      expect(res.status).toBe(200);
    });
  });

  it('exercises UserStore, auth routes, projects, workspaces, workspace archive & files routes', async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'polyglot-gap-a-'));
    tempPaths.push(tmpDir);

    const userJsonPath = path.join(tmpDir, 'users.json');
    const localStore = new UserStore(userJsonPath);
    expect(localStore.isBootstrapRequired()).toBe(true);
    expect(() => localStore.createUser({ username: 'x', password: 'password123', role: APP_ROLES.VIEWER })).toThrow('INVALID_USERNAME');
    expect(() => localStore.createUser({ username: 'validuser', password: '123', role: APP_ROLES.VIEWER })).toThrow('PASSWORD_TOO_SHORT');
    expect(() => localStore.createUser({ username: 'validuser', password: 'password123', role: 'invalid' as never })).toThrow('INVALID_ROLE');

    const admin1 = localStore.bootstrapAdmin({ username: 'admin1', password: 'password123' });
    expect(() => localStore.bootstrapAdmin({ username: 'admin2', password: 'password123' })).toThrow('BOOTSTRAP_ALREADY_COMPLETED');
    expect(() => localStore.createUser({ username: 'ADMIN1', password: 'password123', role: APP_ROLES.VIEWER })).toThrow('USERNAME_ALREADY_EXISTS');
    expect(() => localStore.updateUserRole(admin1.id, 'bad' as never)).toThrow('INVALID_ROLE');
    expect(() => localStore.updateUserRole('missing', APP_ROLES.VIEWER)).toThrow('USER_NOT_FOUND');
    expect(() => localStore.updateUserRole(admin1.id, APP_ROLES.VIEWER)).toThrow('CANNOT_DEMOTE_LAST_ADMIN');
    expect(() => localStore.deleteUser(admin1.id)).toThrow('CANNOT_DELETE_LAST_ADMIN');
    expect(localStore.deleteUser('missing')).toBe(false);
    expect(localStore.getUserByUsername('admin1')?.id).toBe(admin1.id);
    expect(localStore.getUserByUsername('ghost')).toBeNull();
    expect(localStore.authenticate('ghost', 'password123')).toBeNull();
    expect(localStore.authenticate('admin1', 'wrongpass12')).toBeNull();
    expect(localStore.authenticate('admin1', 'password123')?.username).toBe('admin1');
    expect(new UserStore(userJsonPath).countUsers()).toBe(1);

    process.env.POLYGLOT_ADMIN_PASSCODE = 'super-secret-passcode-123';
    const app = express();
    app.use(express.json());
    app.use('/api/v1/auth', createPublicAuthRouter());
    app.use('/api/v1/auth', authMiddleware, createProtectedAuthRouter());

    const store = new WorkspaceStore();
    const runner = new LeanProjectRunner({ mode: ENGINE_MODES.SIMULATOR, runnerUrl: 'http://localhost:9001', timeoutMs: 2000 });
    app.use('/api/v1/projects', createProjectsRouter(runner));
    app.use('/api/v1/workspaces', createWorkspacesRouter(store));
    app.use('/api/v1/workspace', createWorkspaceArchiveRouter());
    app.use('/api/v1/files', createFilesRouter());

    await withHttpServer(app, async (base) => {
      expect((await realFetch(`${base}/api/v1/auth/status`)).status).toBe(200);
      expect((await realFetch(`${base}/api/v1/auth/bootstrap`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(400);
      expect((await realFetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 123 }) })).status).toBe(400);
      expect((await realFetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(401);
      expect((await realFetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'nobody', password: 'wrong' }) })).status).toBe(401);

      const loginRes = await realFetch(`${base}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: 'super-secret-passcode-123' }),
      });
      expect(loginRes.status).toBe(200);
      const loginJson = (await loginRes.json()) as { token: string; tokenId: string };
      const authHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${loginJson.token}` };

      expect((await realFetch(`${base}/api/v1/auth/me`, { headers: authHeaders })).status).toBe(200);
      expect((await realFetch(`${base}/api/v1/auth/switch-role`, { method: 'POST', headers: authHeaders, body: '{}' })).status).toBe(400);
      expect((await realFetch(`${base}/api/v1/auth/switch-role`, { method: 'POST', headers: authHeaders, body: JSON.stringify({ role: 'verifier' }) })).status).toBe(200);
      tokenVault.updateTokenRole(loginJson.tokenId, APP_ROLES.ADMIN);

      const collabTok = tokenVault.createToken('collab-tok', undefined, { userId: 'u-col', role: APP_ROLES.COLLABORATOR, baseRole: APP_ROLES.COLLABORATOR });
      expect((await realFetch(`${base}/api/v1/auth/switch-role`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${collabTok.rawToken}` },
        body: JSON.stringify({ role: 'admin' }),
      })).status).toBe(403);
      expect((await realFetch(`${base}/api/v1/auth/tokens`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${collabTok.rawToken}` },
        body: JSON.stringify({ name: 'esc', role: 'admin' }),
      })).status).toBe(403);

      expect((await realFetch(`${base}/api/v1/auth/users`, { headers: authHeaders })).status).toBe(200);
      expect((await realFetch(`${base}/api/v1/auth/users`, { method: 'POST', headers: authHeaders, body: '{}' })).status).toBe(400);
      expect((await realFetch(`${base}/api/v1/auth/users/bad/role`, { method: 'PATCH', headers: authHeaders, body: '{}' })).status).toBe(400);
      expect((await realFetch(`${base}/api/v1/auth/users/bad/role`, { method: 'PATCH', headers: authHeaders, body: JSON.stringify({ role: 'viewer' }) })).status).toBe(404);
      expect((await realFetch(`${base}/api/v1/auth/users/bad`, { method: 'DELETE', headers: authHeaders })).status).toBe(404);

      expect((await realFetch(`${base}/api/v1/auth/tokens`, { headers: authHeaders })).status).toBe(200);
      expect((await realFetch(`${base}/api/v1/auth/tokens`, { method: 'POST', headers: authHeaders, body: '{}' })).status).toBe(400);
      const tokRes = await realFetch(`${base}/api/v1/auth/tokens`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ name: 'ci-tok', expiresInHours: 2 }),
      });
      expect(tokRes.status).toBe(201);
      const tokJson = (await tokRes.json()) as { id: string };
      expect((await realFetch(`${base}/api/v1/auth/tokens/${tokJson.id}/rotate`, { method: 'POST', headers: authHeaders })).status).toBe(200);
      expect((await realFetch(`${base}/api/v1/auth/tokens/missing/rotate`, { method: 'POST', headers: authHeaders })).status).toBe(404);
      expect((await realFetch(`${base}/api/v1/auth/tokens/${tokJson.id}/revoke`, { method: 'POST', headers: authHeaders })).status).toBe(200);
      expect((await realFetch(`${base}/api/v1/auth/tokens/missing/revoke`, { method: 'POST', headers: authHeaders })).status).toBe(404);
      expect((await realFetch(`${base}/api/v1/auth/logout`, { method: 'POST', headers: authHeaders })).status).toBe(200);
      tokenVault.revokeToken(collabTok.id);

      // Projects routes
      const sid = crypto.randomUUID();
      expect((await realFetch(`${base}/api/v1/projects`)).status).toBe(200);
      expect((await realFetch(`${base}/api/v1/projects/lean/toolchains`)).status).toBe(200);
      expect((await realFetch(`${base}/api/v1/projects/lean/upload`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(400);
      expect((await realFetch(`${base}/api/v1/projects/lean/upload`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: sid, files: [{ path: '../escape.lean', content: 'x' }] }),
      })).status).toBe(400);
      expect((await realFetch(`${base}/api/v1/projects/lean/upload`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: sid, files: [{ path: 'Main.lean', content: 'theorem t : True := trivial' }] }),
      })).status).toBe(200);
      expect((await realFetch(`${base}/api/v1/projects/lean/build`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(400);
      expect((await realFetch(`${base}/api/v1/projects/lean/build`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: sid, files: [{ path: 'lean-toolchain', content: 'v9.99.9' }] }),
      })).status).toBe(409);
      expect((await realFetch(`${base}/api/v1/projects/lean/build-stream?sessionId=invalid`)).status).toBe(400);
      const sseRes = await realFetch(`${base}/api/v1/projects/lean/build-stream?sessionId=${sid}`);
      expect(sseRes.status).toBe(200);
      expect(await sseRes.text()).toContain('fallback');
      expect((await realFetch(`${base}/api/v1/projects/lean/session/bad/pin`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(400);
      expect((await realFetch(`${base}/api/v1/projects/lean/session/${crypto.randomUUID()}/pin`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(404);
      expect((await realFetch(`${base}/api/v1/projects/lean/session/${sid}/pin`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pinned: true }) })).status).toBe(200);
      expect((await realFetch(`${base}/api/v1/projects/lean/session/${sid}`)).status).toBe(200);
      expect((await realFetch(`${base}/api/v1/projects/lean/session/${crypto.randomUUID()}`)).status).toBe(404);
      expect((await realFetch(`${base}/api/v1/projects/lean/files?sessionId=${sid}`)).status).toBe(200);
      expect((await realFetch(`${base}/api/v1/projects/${sid}`, { method: 'DELETE' })).status).toBe(200);

      featureFlagRegistry.set('ENABLE_LSPEC_CI_TEMPLATE', false);
      expect((await realFetch(`${base}/api/v1/projects/demo/lspec-ci-template`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(503);
      featureFlagRegistry.set('ENABLE_LSPEC_CI_TEMPLATE', true);
      expect((await realFetch(`${base}/api/v1/projects/bad!id/lspec-ci-template`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(400);
      expect((await realFetch(`${base}/api/v1/projects/demo-lspec/lspec-ci-template`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectName: 'Demo' }) })).status).toBeGreaterThanOrEqual(400);
      expect((await realFetch(`${base}/api/v1/projects/demo-lspec/lspec-ci-template`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectName: 'Demo', leanVersion: 'v4.35.0-rc4' }) })).status).toBe(200);

      // Workspaces routes
      expect((await realFetch(`${base}/api/v1/workspaces`)).status).toBe(200);
      expect((await realFetch(`${base}/api/v1/workspaces`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(400);
      expect((await realFetch(`${base}/api/v1/workspaces`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'ws-2', name: 'WS 2', nodes: [{ id: 'n1', name: 'N1', kind: 'theorem', layer: 0, status: 'unproven', signature: 'theorem n1 : True', filePath: 'A.lean', lineRange: { start: 1, end: 1 }, code: 'theorem n1 : True := by rfl', language: 'lean4' }], edges: [] }),
      })).status).toBe(201);
      expect((await realFetch(`${base}/api/v1/workspaces/missing`)).status).toBe(404);
      expect((await realFetch(`${base}/api/v1/workspaces/ws-2/blueprint`)).status).toBe(200);
      expect((await realFetch(`${base}/api/v1/workspaces/ws-2/blueprint/extract`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(400);
      expect((await realFetch(`${base}/api/v1/workspaces/ws-2/blueprint/extract`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ files: [{ path: 'A.lean', content: 'theorem a : True := trivial' }] }) })).status).toBe(200);
      expect((await realFetch(`${base}/api/v1/workspaces/ws-2/blueprint/claim`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nodeId: 'n1', userId: 'u1', userName: 'Ada' }) })).status).toBe(200);
      expect((await realFetch(`${base}/api/v1/workspaces/ws-2/blueprint/claim`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nodeId: 'n1', userId: 'u2', userName: 'Bob' }) })).status).toBe(409);
      expect((await realFetch(`${base}/api/v1/workspaces/ws-2/blueprint/release`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nodeId: 'n1', userId: 'u1' }) })).status).toBe(200);
      expect((await realFetch(`${base}/api/v1/workspaces/ws-2/blueprint/verify`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nodeId: 'n1', proofCode: 'theorem n1 : True := by sorry' }) })).status).toBe(422);
      expect((await realFetch(`${base}/api/v1/workspaces/ws-2/blueprint/verify`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nodeId: 'n1', userId: 'u1', userName: 'Ada' }) })).status).toBe(200);
      expect((await realFetch(`${base}/api/v1/workspaces/ws-2/ledger`)).status).toBe(200);
      expect((await realFetch(`${base}/api/v1/workspaces/ws-2/ledger`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ author: { id: 'u1', name: 'Ada', role: 'admin' }, type: 'note' }) })).status).toBe(201);

      // Workspace archive routes
      featureFlagRegistry.set('ENABLE_WORKSPACE_ARCHIVE', false);
      expect((await realFetch(`${base}/api/v1/workspace/export`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(404);
      featureFlagRegistry.set('ENABLE_WORKSPACE_ARCHIVE', true);
      expect((await realFetch(`${base}/api/v1/workspace/export`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(400);
      const expRes = await realFetch(`${base}/api/v1/workspace/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceId: 'ws-2' }),
      });
      expect(expRes.status).toBe(200);
      const expJson = (await expRes.json()) as { archivePath: string };
      tempPaths.push(expJson.archivePath);
      expect((await realFetch(`${base}/api/v1/workspace/inspect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ archivePath: expJson.archivePath }),
      })).status).toBe(200);
      expect((await realFetch(`${base}/api/v1/workspace/inspect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ archivePath: '/etc/passwd' }),
      })).status).toBe(403);
      expect((await realFetch(`${base}/api/v1/workspace/restore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ archivePath: expJson.archivePath, dryRun: true }),
      })).status).toBe(200);

      // Files routes
      expect((await realFetch(`${base}/api/v1/files/tree`)).status).toBe(200);
      expect((await realFetch(`${base}/api/v1/files/archive`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(400);
      const archRes = await realFetch(`${base}/api/v1/files/archive`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ files: [{ path: 'a.py', content: 'x = 1' }] }),
      });
      expect(archRes.status).toBe(200);
      const archJson = (await archRes.json()) as { archiveBase64: string };
      expect((await realFetch(`${base}/api/v1/files/preview`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ archiveBase64: archJson.archiveBase64 }),
      })).status).toBe(200);
      expect((await realFetch(`${base}/api/v1/files/extract`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ archiveBase64: archJson.archiveBase64 }),
      })).status).toBe(200);
      expect((await realFetch(`${base}/api/v1/files/notes/temp.py`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: 'y = 2' }) })).status).toBe(200);
      expect((await realFetch(`${base}/api/v1/files/trash`)).status).toBe(200);
      expect((await realFetch(`${base}/api/v1/files/notes/temp.py/restore`, { method: 'POST' })).status).toBe(200);
      expect((await realFetch(`${base}/api/v1/files/notes/missing.py/restore`, { method: 'POST' })).status).toBeGreaterThanOrEqual(400);
      expect((await realFetch(`${base}/api/v1/files/trash`, { method: 'DELETE' })).status).toBe(200);
    });
  });

  it('exercises autocorrect, lean, blueprint, github-auth, translation, config, femev & proposal-loop routes', async () => {
    const store = new WorkspaceStore();
    store.createWorkspace({ id: 'ws-bp-1', name: 'BP 1', nodes: [], edges: [] });

    const proxy = new KiminaClientProxy({ mode: ENGINE_MODES.SIMULATOR, baseUrl: 'http://localhost:8000', timeoutMs: 2000 });

    const app = express();
    app.use(express.json());
    app.use('/api/v1/autocorrect', createAutoCorrectRouter());
    app.use('/api/v1/lean', createLeanRouter(proxy));
    app.use('/api/v1/blueprint', createBlueprintRouter(store));
    app.use('/api/v1/auth/github', createGitHubAuthRouter());
    app.use('/api/v1/translation', translationRouter);
    app.use('/api/v1/config', configRouter);
    app.use('/api/v1/femev', createFemevRouter());
    app.use('/api/v1/proof/proposal-loop', proposalLoopRouter);

    await withHttpServer(app, async (base) => {
      expect((await realFetch(`${base}/api/v1/autocorrect/levels`)).status).toBe(200);
      expect((await realFetch(`${base}/api/v1/autocorrect/deterministic`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(400);
      expect((await realFetch(`${base}/api/v1/autocorrect/deterministic`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: 'x = 1\n' }) })).status).toBe(200);
      vi.spyOn(leanProbeClient, 'repairLoop').mockRejectedValueOnce(Object.assign(new Error('off'), { code: 'LEANPROBE_UNAVAILABLE' }));
      expect((await realFetch(`${base}/api/v1/autocorrect/feedback-loop`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: 'theorem t : True := by sorry' }) })).status).toBe(503);
      vi.spyOn(leanstralRepairService, 'repairProof').mockResolvedValueOnce({ success: false, error: { code: 'OFFLINE', message: 'offline' } } as never);
      expect((await realFetch(`${base}/api/v1/autocorrect/specialized`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ brokenProof: 'sorry' }) })).status).toBe(503);
      vi.spyOn(axleRepairService, 'repairProofCloud').mockResolvedValueOnce({
        ok: false,
        repairedProof: 'sorry',
        passesApplied: [],
        rateLimited: true,
        retryAfterSeconds: 15,
        error: 'rate',
        outcome: { kind: 'unavailable', certificationTier: 'UNAVAILABLE', verified: false, reason: 'feature_disabled' },
      });
      expect((await realFetch(`${base}/api/v1/autocorrect/cloud`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ brokenProof: 'sorry', consentGiven: true }) })).status).toBe(429);
      vi.spyOn(veriphyClient, 'certifyAlgebraicGoal').mockRejectedValueOnce(Object.assign(new Error('no sage'), { code: 'SAGE_UNAVAILABLE' }));
      expect((await realFetch(`${base}/api/v1/autocorrect/certified-cas`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ goal: 'x^2 = 1' }) })).status).toBe(503);

      expect((await realFetch(`${base}/api/v1/lean/execute`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(400);
      expect((await realFetch(`${base}/api/v1/lean/execute`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: 'theorem t : True := trivial' }) })).status).toBe(200);
      expect((await realFetch(`${base}/api/v1/lean/consensus`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kiminaEvidence: {} }),
      })).status).toBe(400);
      const code = 'theorem a : 1 = 1 := rfl';
      const consensusBody = {
        protocolVersion: CANONICAL_VERIFICATION_PROTOCOL,
        requestId: crypto.randomUUID(),
        scope: 'snippet',
        sourceDigest: sha256Hex(code),
        environment: { leanToolchain: 'v4.35.0-rc4' },
        axiomPolicyId: STANDARD_AXIOM_POLICY,
        requireConsensus: true,
      };
      expect((await realFetch(`${base}/api/v1/lean/consensus`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(consensusBody),
      })).status).toBe(200);
      expect((await realFetch(`${base}/api/v1/lean/consensus`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...consensusBody, code: 'theorem b : True := trivial' }),
      })).status).toBe(400);
      expect((await realFetch(`${base}/api/v1/lean/consensus`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...consensusBody, code }),
      })).status).toBe(200);

      expect((await realFetch(`${base}/api/v1/blueprint/missing-ws/generate-stubs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-session-id': 'bp-rate-sess' },
        body: '{}',
      })).status).toBe(404);
      for (let i = 0; i < 4; i++) {
        await realFetch(`${base}/api/v1/blueprint/ws-bp-1/generate-stubs`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-session-id': 'bp-rate-sess' },
          body: '{}',
        });
      }
      expect((await realFetch(`${base}/api/v1/blueprint/ws-bp-1/generate-stubs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-session-id': 'bp-rate-sess' },
        body: '{}',
      })).status).toBe(429);

      expect((await realFetch(`${base}/api/v1/auth/github/device/code`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId: '!' }) })).status).toBe(400);
      expect((await realFetch(`${base}/api/v1/auth/github/device/code`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(400);
      globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ device_code: 'dc', user_code: 'UC-1' }), { status: 200 })) as typeof fetch;
      expect((await realFetch(`${base}/api/v1/auth/github/device/code`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId: 'Iv123456' }) })).status).toBe(200);
      expect((await realFetch(`${base}/api/v1/auth/github/device/token`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId: 'Iv123456', deviceCode: 'dc' }) })).status).toBe(200);

      expect((await realFetch(`${base}/api/v1/translation/fidelity-check`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(400);
      expect((await realFetch(`${base}/api/v1/translation/lp2`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(503);
      vi.spyOn(lp2Adapter, 'isEnabled').mockReturnValue(true);
      expect((await realFetch(`${base}/api/v1/translation/lp2`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(400);
      expect((await realFetch(`${base}/api/v1/translation/lp2`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ direction: 'py2lean', source: 'def f(x): return x' }) })).status).toBe(200);

      featureFlagRegistry.set('ENABLE_CONFIG_MANAGER', false);
      expect((await realFetch(`${base}/api/v1/config/proposals`)).status).toBe(403);
      expect((await realFetch(`${base}/api/v1/config/proposals/p1/apply`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(403);
      expect((await realFetch(`${base}/api/v1/config/proposals/p1/dismiss`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(403);
      featureFlagRegistry.set('ENABLE_CONFIG_MANAGER', true);
      expect((await realFetch(`${base}/api/v1/config/proposals?memoryGb=64&vramGb=24`)).status).toBe(200);
      await realFetch(`${base}/api/v1/config/proposals/unknown/apply`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ userConfirmed: false }) });
      await realFetch(`${base}/api/v1/config/proposals/p1/dismiss`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      expect((await realFetch(`${base}/api/v1/config/audit-log`)).status).toBe(200);

      featureFlagRegistry.set('ENABLE_PAPERPROOF', false);
      expect((await realFetch(`${base}/api/v1/femev/thm1/paperproof`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(503);
      featureFlagRegistry.set('ENABLE_PAPERPROOF', true);
      vi.spyOn(paperproofClient, 'generateProofTree').mockResolvedValueOnce({ nodes: [] } as never);
      expect((await realFetch(`${base}/api/v1/femev/thm1/paperproof`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(200);

      expect((await realFetch(`${base}/api/v1/proof/proposal-loop`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(400);
      vi.spyOn(proposalLoop, 'run').mockResolvedValueOnce({ proved: true, totalCostUsd: 0.01 } as never);
      expect((await realFetch(`${base}/api/v1/proof/proposal-loop`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ declarationId: 'd1', goal: '1=1' }) })).status).toBe(200);
    });
  });

  it('exercises LeanProjectRunner, KiminaClientProxy, server-provenance, hybrid-adjudicator, SessionManager, BlueprintRelay & small bridges', async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'polyglot-gap-svc-'));
    tempPaths.push(tmpDir);

    expect(canonicalizeJsonJcs(null)).toBe('null');
    expect(canonicalizeJsonJcs(true)).toBe('true');
    expect(canonicalizeJsonJcs(-0)).toBe('0');
    expect(() => canonicalizeJsonJcs(Infinity)).toThrow(/CANONICAL_JSON_ERROR/);
    expect(() => canonicalizeJsonJcs(Symbol('x'))).toThrow(/CANONICAL_JSON_ERROR/);
    expect(canonicalizeJsonJcs([1, undefined, 'a'])).toBe('[1,null,"a"]');

    expect(() => resolveServerProvenanceKeyRing({ NODE_ENV: 'production' })).toThrow(/POLYGLOT_PROVENANCE_SECRET/);
    expect(() =>
      resolveServerProvenanceKeyRing({
        NODE_ENV: 'production',
        POLYGLOT_PROVENANCE_SECRET: 'a'.repeat(32),
        POLYGLOT_MULTI_INSTANCE: 'true',
      }),
    ).toThrow(/POLYGLOT_ATOMIC_NONCE_STORE_URL/);

    const kr = resolveServerProvenanceKeyRing({
      POLYGLOT_PROVENANCE_SECRET: 'a'.repeat(32),
      POLYGLOT_PROVENANCE_PREVIOUS_SECRET: 'b'.repeat(32),
      POLYGLOT_PROVENANCE_PREVIOUS_KEY_ID: 'prev-k',
    });
    expect(kr.previous?.keyId).toBe('prev-k');

    const reqId = crypto.randomUUID();
    const srcDigest = sha256Hex('theorem x : True := trivial');
    const subject: ProvenanceSubject = {
      requestId: reqId,
      engine: 'kimina',
      sourceDigest: srcDigest,
      outcome: 'accepted',
      exitCode: 0,
      axiomAudit: { status: 'passed', observedAxioms: ['propext'], allowedAxioms: ['propext'] },
    };
    const now = Date.now();
    const baseProv: ServerExecutionProvenance = {
      schemaVersion: PROVENANCE_SCHEMA_VERSION,
      provenanceId: 'pid-1',
      keyId: 'prev-k',
      issuer: PROVENANCE_ISSUER,
      signature: '00'.repeat(32),
      issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 60_000).toISOString(),
      nonce: '0123456789abcdef',
      engine: 'kimina',
      imageDigest: 'img',
      manifestDigest: srcDigest,
    };
    const payloadStr = buildCanonicalProvenancePayload({ ...subject, imageDigest: 'img', manifestDigest: srcDigest }, baseProv);
    const validSig = crypto.createHmac('sha256', 'b'.repeat(32)).update(payloadStr).digest('hex');
    const signedProv = { ...baseProv, signature: validSig };

    expect(verifyServerExecutionProvenance(subject, signedProv, { nowMs: now, keyRing: kr }).valid).toBe(true);
    expect(verifyServerExecutionProvenance(subject, undefined).valid).toBe(false);
    expect(verifyServerExecutionProvenance(subject, { ...signedProv, keyId: 'unknown' }, { nowMs: now, keyRing: kr }).valid).toBe(false);
    expect(verifyServerExecutionProvenance(subject, { ...signedProv, expiresAt: new Date(now - 10).toISOString() }, { nowMs: now, keyRing: kr }).valid).toBe(false);
    expect(verifyServerExecutionProvenance(subject, { ...signedProv, issuedAt: new Date(now + 120_000).toISOString(), expiresAt: new Date(now + 180_000).toISOString() }, { nowMs: now, keyRing: kr }).valid).toBe(false);
    expect(verifyServerExecutionProvenance(subject, { ...signedProv, signature: 'bad' }, { nowMs: now, keyRing: kr }).valid).toBe(false);

    const replayStore = new SingleInstanceAtomicReplayStore(2);
    const lakeProv = { ...signedProv, provenanceId: 'pid-2', engine: 'lake' as const };
    expect(replayStore.tryConsumePair(signedProv, signedProv, now).ok).toBe(false);
    expect(replayStore.tryConsumePair(signedProv, { ...lakeProv, engine: 'kimina' as const }, now).ok).toBe(false);
    expect(replayStore.tryConsumePair(signedProv, lakeProv, now).ok).toBe(true);
    expect(replayStore.tryConsumePair(signedProv, lakeProv, now).ok).toBe(false);
    replayStore.tryConsumePair({ ...signedProv, provenanceId: 'pid-3', nonce: 'abcdef0123456789' }, { ...lakeProv, provenanceId: 'pid-4', nonce: 'abcdef0123456789' }, now + 500_000);

    expect(() => assertPathContained(tmpDir, '')).toThrow(/PATH_TRAVERSAL_REJECTED/);
    expect(() => assertPathContained(tmpDir, 'bad\0file')).toThrow(/PATH_TRAVERSAL_REJECTED/);
    expect(() => assertPathContained(tmpDir, 'C:\\bad.lean')).toThrow(/PATH_TRAVERSAL_REJECTED/);

    const vReq: VerificationRequestV1 = {
      protocolVersion: CANONICAL_VERIFICATION_PROTOCOL,
      requestId: reqId,
      scope: 'snippet',
      sourceDigest: srcDigest,
      contextDigest: 'ctx-1',
      targetIds: ['t1'],
      environment: { leanToolchain: 'v4.35.0-rc4', manifestDigest: 'man-1', kiminaImageDigest: 'k-img', lakeRunnerImageDigest: 'l-img' },
      axiomPolicyId: STANDARD_AXIOM_POLICY,
      requireConsensus: true,
    };
    const kEv: EngineEvidence = {
      engine: 'kimina',
      contractVersion: CANONICAL_VERIFICATION_PROTOCOL,
      outcome: 'accepted',
      requestId: reqId,
      sourceDigest: srcDigest,
      contextDigest: 'ctx-1',
      manifestDigest: 'man-1',
      imageDigest: 'k-img',
      targetIds: ['t1'],
      toolchain: 'v4.35.0-rc4',
      durationMs: 10,
      exitCode: 0,
      diagnostics: [],
      axiomAudit: { status: 'passed', observedAxioms: ['propext'], allowedAxioms: ['propext', 'Classical.choice', 'Quot.sound'] },
      error: null,
    };
    const lEv: EngineEvidence = { ...kEv, engine: 'lake', imageDigest: 'l-img' };
    expect(evaluateComparability(vReq, kEv, lEv).comparable).toBe(true);
    expect(evaluateComparability(vReq, { ...kEv, toolchain: 'other' }, lEv).comparable).toBe(false);
    expect(evaluateComparability(vReq, { ...kEv, contextDigest: 'other' }, lEv).comparable).toBe(false);
    expect(evaluateComparability(vReq, { ...kEv, targetIds: ['t2'] }, lEv).comparable).toBe(false);
    expect(auditAxioms({ status: 'failed', observedAxioms: [], allowedAxioms: [] }).passed).toBe(false);
    expect(auditAxioms({ status: 'passed', observedAxioms: ['Lean.ofReduceBool'], allowedAxioms: ['propext'] }).passed).toBe(false);
    expect(adjudicateHybridConsensus(vReq, { ...kEv, outcome: 'unavailable' }, lEv).verdict).toBe('unconfirmed');
    expect(adjudicateHybridConsensus(vReq, { ...kEv, outcome: 'inconclusive' }, lEv).verdict).toBe('unconfirmed');
    expect(hybridAdjudicator.adjudicate({ source: 'theorem t : True := trivial' }).verified).toBe(false);
    const simResult = adjudicateHybridConsensus(vReq, { ...kEv, outcome: 'simulated' }, lEv);
    expect(toAdjudicationResultV1(simResult).seal).toBeNull();

    const sessionDir = path.join(tmpDir, 'sessions');
    const runner = new LeanProjectRunner({ mode: ENGINE_MODES.REAL, runnerUrl: 'http://127.0.0.1:9999', authToken: 'tok', timeoutMs: 2000 });
    globalThis.fetch = vi.fn(async (url: RequestInfo | URL) => {
      if (String(url).endsWith('/readyz')) {
        return new Response(JSON.stringify({ status: 'ready', smokeBuildPassed: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ stdout: 'does not depend on any axioms', stderr: '', exitCode: 0, axioms: ['propext'] }), { status: 200 });
    }) as typeof fetch;
    expect(await runner.checkReady()).toBe(true);
    const buildOk = await runner.build(crypto.randomUUID(), [{ path: 'Main.lean', content: 'theorem a : True := trivial' }]);
    const lakeEv = runner.toEngineEvidence(vReq, buildOk);
    expect(lakeEv.outcome).toBe('accepted');

    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ stdout: 'ok', stderr: '' }), { status: 200 })) as typeof fetch;
    await expect(runner.build(crypto.randomUUID(), [{ path: 'Main.lean', content: 'theorem a : True := trivial' }])).rejects.toThrow(LakeProcessExecutionError);
    expect(new ToolchainNotInstalledError('v9', ['v4.35.0-rc4']).statusCode).toBe(409);

    expect(parseObservedAxioms(undefined, [{ severity: 'info', message: 'depends on axioms: [propext, Quot.sound]' }]).observed).toEqual(['propext', 'Quot.sound']);
    expect(parseObservedAxioms(undefined, [{ severity: 'info', message: 'does not depend on any axioms' }]).extracted).toBe(true);
    const kProxy = new KiminaClientProxy({ mode: ENGINE_MODES.REAL, baseUrl: 'http://127.0.0.1:8000', authToken: 'k-tok', timeoutMs: 2000 });
    globalThis.fetch = vi.fn(async () => new Response('', { status: 200 })) as typeof fetch;
    expect(await kProxy.checkReady()).toBe(true);
    globalThis.fetch = vi.fn(async (url: RequestInfo | URL) => {
      if (String(url).endsWith('/api/check')) return new Response('', { status: 404 });
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    }) as typeof fetch;
    const emptyK = await kProxy.verify('theorem a : True := trivial', 2000);
    expect(emptyK.verified).toBe(false);
    expect(kProxy.toEngineEvidence(vReq, { ...emptyK, axioms: ['propext'] }).outcome).toBe('rejected');
    expect(new KiminaTimeoutError(100).name).toBe('KiminaTimeoutError');
    expect(new KiminaCorrelationMismatchError('a', 'b').name).toBe('KiminaCorrelationMismatchError');

    const sm = new SessionManager(sessionDir);
    await sm.init();
    const s1 = crypto.randomUUID();
    const s2 = crypto.randomUUID();
    await sm.createOrTouchSession(s1, true);
    await sm.createOrTouchSession(s2, false);
    sm.updateSessionBytes(s1, 1024, 1);
    expect(sm.getTotalBytesUsed()).toBe(1024);
    expect(await sm.checkQuota(s1, 1024)).toBe(true);
    expect(await sm.checkQuota(s1, 600 * 1024 * 1024)).toBe(false);
    expect(sm.setPinned(s2, true)).toBe(true);
    expect(await sm.cleanupExpiredSessions()).toBe(0);
    await sm.deleteSession('not-a-uuid');
    await sm.deleteSession(s1);
    sm.destroy();

    const relayStore = new WorkspaceStore();
    relayStore.createWorkspace({
      id: 'ws-relay',
      name: 'Relay WS',
      nodes: [{ id: 'n1', name: 'N1', kind: 'theorem', layer: 0, status: 'unproven', signature: 'theorem n1 : True', filePath: 'A.lean', lineRange: { start: 1, end: 1 }, code: 'theorem n1 : True := by rfl', language: 'lean4' }],
      edges: [],
    });
    const relayServer = http.createServer();
    new BlueprintRelay(relayServer, relayStore);
    await new Promise<void>((resolve) => relayServer.listen(0, '127.0.0.1', resolve));
    const port = (relayServer.address() as { port: number }).port;
    const wsClient = new WebSocket(`ws://127.0.0.1:${port}/ws/collaboration`);
    const received: string[] = [];
    await new Promise<void>((resolve) => {
      wsClient.on('open', () => {
        wsClient.send('not-json');
        wsClient.send(JSON.stringify({ type: 'join_workspace', workspaceId: '', payload: {} }));
        wsClient.send(JSON.stringify({ type: 'join_workspace', workspaceId: 'ws-relay', payload: { userId: 'u1', userName: 'Ada', sinceSeq: 1 } }));
        wsClient.send(JSON.stringify({ type: 'cursor_move', workspaceId: 'ws-relay', payload: { activeNodeId: 'n1' } }));
        wsClient.send(JSON.stringify({ type: 'claim_node', workspaceId: 'ws-relay', payload: { nodeId: 'n1' } }));
        wsClient.send(JSON.stringify({ type: 'release_node', workspaceId: 'ws-relay', payload: { nodeId: 'n1' } }));
        wsClient.send(JSON.stringify({ type: 'verify_node', workspaceId: 'ws-relay', payload: { nodeId: 'n1' } }));
        wsClient.send(JSON.stringify({ type: 'chat_message', workspaceId: 'ws-relay', payload: { text: 'hello' } }));
        wsClient.send(JSON.stringify({ type: 'sync_ledger', workspaceId: 'ws-relay', payload: { sinceSeq: 0 } }));
        wsClient.send(JSON.stringify({ type: 'unknown_op', workspaceId: 'ws-relay', payload: {} }));
        setTimeout(resolve, 150);
      });
      wsClient.on('message', (d) => received.push(d.toString()));
    });
    expect(received.some((m) => m.includes('workspace_snapshot'))).toBe(true);
    expect(received.some((m) => m.includes('ledger_sync_result'))).toBe(true);
    wsClient.close();
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    await new Promise<void>((resolve) => relayServer.close(() => resolve()));

    const np = new NumpySpecBridge();
    expect((await np.checkMatrixOperation({ operation: 'matmul', shapeA: [2, 2], shapeB: [2, 2], elementType: 'Float' })).enabled).toBe(false);
    np.setEnabled(true);
    expect((await np.checkMatrixOperation({ operation: 'matmul', shapeA: [2, 3], shapeB: [2, 2], elementType: 'Float' })).dimensionsCompatible).toBe(false);
    expect((await np.checkMatrixOperation({ operation: 'inv', shapeA: [2, 3], elementType: 'Float' })).dimensionsCompatible).toBe(false);
    expect((await np.checkMatrixOperation({ operation: 'matmul', shapeA: [2, 3], shapeB: [3, 4], elementType: 'Rat' })).dimensionsCompatible).toBe(true);

    const pp = new ProvepyBridge();
    expect((await pp.verifyFunction({ pythonSource: 'def f(x): return x', functionName: 'f' })).enabled).toBe(false);
    pp.setEnabled(true);
    expect((await pp.verifyFunction({ pythonSource: 'def f(x): return x', functionName: 'f' })).error).toContain('MISSING_DECORATOR');
    expect((await pp.verifyFunction({ pythonSource: '@provable\ndef f(x): return x', functionName: 'f' })).formalLeanCode).toContain('def f_provable');

    const axleSvc = new AxleRepairService('http://127.0.0.1:9999', 'key-123');
    expect(axleSvc.isConfigured()).toBe(true);
    await expect(axleSvc.repairProofCloud('sorry', false)).rejects.toThrow(/consent/i);
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ repairedProof: 'rfl' }), { status: 200 })) as typeof fetch;
    expect((await axleSvc.repairProofCloud('sorry', true)).ok).toBe(true);
    globalThis.fetch = vi.fn(async () => new Response('', { status: 500 })) as typeof fetch;
    expect((await axleSvc.repairProofCloud('sorry', true)).ok).toBe(true);

    const synErr = parseLeanProjectSyntax([
      { path: 'README.md', content: 'ignored' },
      { path: 'Main.lean', content: '-- comment\n/- block comment ) -/\ndef a := (1 + 2))\n' },
    ]);
    expect(synErr.status).toBe('error');
    const synUnclosed = parseLeanProjectSyntax([{ path: 'Open.lean', content: 'def x := (1 + [2' }]);
    expect(synUnclosed.errors[0]).toContain('unclosed delimiters');
  });
});
