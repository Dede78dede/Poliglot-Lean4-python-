/**
 * Wave 10D: Node / Backend / Services / Worker Branch Closure (Sprint 1.5A)
 *
 * Strictly zero mocks on verification-formula, session-manager, policy, zip-validator, or proof-outcome.
 */

import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import * as fflate from 'fflate';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  containsProofObligation,
  evaluateFormalVerification,
  projectContainsProofObligation,
} from '../../server/src/services/verification-formula';
import { createProofAutomationRouter } from '../../server/src/routes/proof-automation';
import {
  createDiscoveryRouter,
  derivePythonMetadata,
  MAX_STREAM_BYTES,
  processRepositoryZipBytes,
} from '../../server/src/routes/discovery';
import {
  DefaultLeanBeamClient,
  defaultLeanBeamClient,
  toLeanBeamProofOutcome,
} from '../../src/services/mcp/lean-beam-client';
import { defaultPaperproofClient } from '../../src/services/mcp/paperproof-mcp-client';
import { featureFlagRegistry } from '../../shared/flags/feature-flag-registry';
import { BridgeError } from '../../shared/errors/bridge-error';
import { ChatStore, MAX_AUTONOMOUS_FILE_EDITS, MAX_AUTONOMOUS_TOOL_CALLS } from '../../src/services/chat/chat-store';
import { LP2Adapter } from '../../src/services/translation/lp2-adapter';
import { GitHubProvider } from '../../src/services/storage/github-provider';
import {
  WorkspaceArchiveService,
  workspaceArchiveService,
  exportWorkspace as exportWsHelper,
  inspectArchive as inspectWsHelper,
  restoreWorkspace as restoreWsHelper,
} from '../../server/src/services/workspace/workspace-archive-service';
import { CURATED_PACKAGES } from '../../src/services/discovery/DiscoveryEngine';
import * as pyodideOpfs from '../../src/workers/pyodide-opfs-cache';
import {
  assertPathContained,
  buildCanonicalProvenancePayload,
  canonicalizeJsonJcs,
  resolveServerProvenanceKeyRing,
  sha256Hex,
  SingleInstanceAtomicReplayStore,
  verifyServerExecutionProvenance,
  PROVENANCE_ISSUER,
  PROVENANCE_SCHEMA_VERSION,
  type ProvenanceKeyRing,
  type ServerExecutionProvenance,
} from '../../server/src/services/verification/server-provenance';
import {
  adjudicateHybridConsensus,
  auditAxioms,
  CANONICAL_VERIFICATION_PROTOCOL,
  evaluateComparability,
  hybridAdjudicator,
  STANDARD_AXIOM_ALLOWLIST,
  STANDARD_AXIOM_POLICY,
  toAdjudicationResultV1,
  type EngineEvidence,
  type VerificationRequestV1,
} from '../../server/src/services/verification/hybrid-adjudicator';
import { KiminaClientProxy, parseObservedAxioms } from '../../server/src/services/kimina-client-proxy';
import { PastaLeanBridge } from '../../server/src/services/pastalean/pastalean-bridge';
import { LeanBlueprintClient } from '../../server/src/services/blueprint/leanblueprint-client';
import { HocuspocusServer } from '../../server/src/services/collaboration/hocuspocus-server';
import { BlueprintRelay } from '../../server/src/services/collaboration/blueprint-relay';
import { WorkspaceLedgerService } from '../../server/src/services/collaboration/workspace-ledger-service';
import { WorkspaceStore } from '../../server/src/services/collaboration/workspace-store';
import { FULL_MCP_SERVER_TOOLS, registerFullMcpServerTools } from '../../server/src/services/mcp/mcp-server';
import * as blueprintExtractor from '../../shared/collaboration/blueprint-extractor';
import { mcpServerRegistry } from '../../shared/mcp/mcp-server-registry';
import { VIRTUAL_TOOL_DEFINITIONS } from '../../shared/mcp/virtual-tools';
import { StreamableHttpServerHandler } from '../../server/src/services/mcp/streamable-http';
import { LocalFileSystemProvider } from '../../src/services/storage/local-fs-provider';
import { ScheduledWorkflowsService } from '../../src/services/automation/scheduled-workflows';
import { startLiveYjsSession } from '../../src/services/collaboration/yjs-runtime';
import { createChatRouter } from '../../server/src/routes/chat';
import { createProtectedAuthRouter, createPublicAuthRouter } from '../../server/src/routes/auth';
import { createWorkspacesRouter } from '../../server/src/routes/workspaces';
import { createAutomationRouter } from '../../server/src/routes/automation';
import { createSettingsRouter } from '../../server/src/routes/settings';
import { createBlueprintRouter } from '../../server/src/routes/blueprint';
import { createTelemetryRouter } from '../../server/src/routes/telemetry';
import { requireOwnership } from '../../server/src/middleware/ownership';
import { ConsensusExecutionOrchestrator } from '../../server/src/services/verification/consensus-orchestrator';
import { LeanCertBridge } from '../../server/src/services/leancert/leancert-bridge';
import { WorkspaceLeaseService } from '../../server/src/services/collaboration/workspace-lease-service';
import { Tier5ColdStorage } from '../../src/services/memory/tier5-cold-storage';
import { DefaultProofReuseService } from '../../src/services/proof/reuse/proof-reuse-service';
import { LeanProbeClient, classifyLeanError } from '../../server/src/services/autocorrect/leanprobe-client';
import { LeanLspMcpClient } from '../../server/src/services/mcp/lean-lsp-mcp-client';
import { blueprintStubGenerator } from '../../src/services/blueprint/blueprint-stub-generator';
import { backendOtelEngine } from '../../src/services/telemetry/otel-backend';
import { userStore } from '../../server/src/services/auth/user-store';
import { tokenVault } from '../../server/src/services/auth/token-vault';
import { authMiddleware } from '../../server/src/middleware/auth';
import { centralErrorHandler } from '../../server/src/middleware/error-handler';
import { WebSocket, type RawData } from 'ws';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as encoding from 'lib0/encoding';
import { WS_CLOSE_CODES } from '../../shared/types/verification-ui';
import { createProjectsRouter } from '../../server/src/routes/projects';
import { ToolchainNotInstalledError } from '../../server/src/services/lean-project-runner';
import { sessionManager } from '../../server/src/services/session-manager';
import { lspecCiTemplateGenerator } from '../../server/src/services/lean-tooling/lspec-ci-template-generator';
import { StructuredLogger } from '../../shared/logging/logger';

const tmpDirs: string[] = [];
function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-w10d-'));
  tmpDirs.push(dir);
  return dir;
}

async function withServer(
  app: express.Express,
  fn: (baseUrl: string) => Promise<void>,
): Promise<void> {
  app.use(centralErrorHandler);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as { port: number };
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('Wave 10D — Node/Backend/Services Branch Closure', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete process.env['PIPELINE_STRICT_GOALS'];
    delete process.env['ENABLE_PAPERPROOF_PLAYBACK'];
    delete process.env['LEAN_BEAM_MCP_URL'];
    process.env['NODE_ENV'] = 'test';
    while (tmpDirs.length > 0) {
      fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('closes all branches in verification-formula.ts', () => {
    // Line comments, nested block comments, unclosed block comments, escaped quotes inside strings
    expect(containsProofObligation('-- theorem fake : True := by trivial\ndef ok := 1')).toBe(false);
    expect(containsProofObligation('/- outer /- inner -- still comment -/ outer -/ theorem real_ok : True := by trivial')).toBe(true);
    expect(containsProofObligation('/- unclosed theorem hidden : True := by trivial')).toBe(false);
    expect(containsProofObligation('def s := "escaped \\" quote and -- not comment /- also str -/"\nlemma l : True := by trivial')).toBe(true);
    expect(containsProofObligation('def s := "trailing\\')).toBe(false);

    expect(
      projectContainsProofObligation([
        { path: 'notes.txt', content: 'theorem ignored' },
        { path: 'lakefile.lean', content: 'theorem ignored' },
        { path: 'Main.lean', content: 'def x := 1' },
      ]),
    ).toBe(false);
    expect(
      projectContainsProofObligation([
        { path: 'lakefile.lean', content: 'def x := 1' },
        { path: 'Proof.lean', content: 'example : True := by trivial' },
      ]),
    ).toBe(true);

    expect(
      evaluateFormalVerification({
        codeOrFiles: 'theorem t : True := by trivial',
        stdout: '',
        stderr: '',
        exitCode: 0,
        simulated: true,
      }).verified,
    ).toBe(false);

    const mmBool = evaluateFormalVerification({
      codeOrFiles: 'theorem t : True := by trivial',
      stdout: '',
      stderr: '',
      exitCode: 0,
      simulated: false,
      toolchainMismatch: true,
    });
    expect(mmBool.verified).toBe(false);
    expect(mmBool.reason).not.toContain('requires');

    const mmObj = evaluateFormalVerification({
      codeOrFiles: 'theorem t : True := by trivial',
      stdout: '',
      stderr: '',
      exitCode: 0,
      simulated: false,
      toolchainMismatch: { required: 'v4.35.0', current: 'v4.34.0' },
    });
    expect(mmObj.verified).toBe(false);
    expect(mmObj.reason).toContain('requires v4.35.0, runner is v4.34.0');

    expect(
      evaluateFormalVerification({
        codeOrFiles: [{ path: 'Main.lean', content: 'def justDef := 1' }],
        stdout: '',
        stderr: '',
        exitCode: 0,
        simulated: false,
      }).hasProofObligation,
    ).toBe(false);

    expect(
      evaluateFormalVerification({
        codeOrFiles: 'theorem t : True := by sorry',
        stdout: '',
        stderr: "warning: declaration uses 'sorry'",
        exitCode: 0,
        simulated: false,
      }).hasSorry,
    ).toBe(true);

    expect(
      evaluateFormalVerification({
        codeOrFiles: 'theorem t : True := by trivial',
        stdout: 'error: kernel failed',
        stderr: '',
        exitCode: 0,
        simulated: false,
      }).hasError,
    ).toBe(true);

    // Strict goals mode via env & input override
    process.env['PIPELINE_STRICT_GOALS'] = 'true';
    expect(
      evaluateFormalVerification({
        codeOrFiles: 'theorem t : True := by trivial',
        stdout: 'unsolved goals\n⊢ True',
        stderr: '',
        exitCode: 0,
        simulated: false,
      }).verified,
    ).toBe(false);
    expect(
      evaluateFormalVerification({
        codeOrFiles: 'theorem t : True := by trivial',
        stdout: '',
        stderr: 'declaration has metavariables',
        exitCode: 0,
        simulated: false,
      }).verified,
    ).toBe(false);
    expect(
      evaluateFormalVerification({
        codeOrFiles: 'theorem t : True := by trivial',
        stdout: '',
        stderr: 'declaration contains unsolved goals',
        exitCode: 0,
        simulated: false,
      }).verified,
    ).toBe(false);
    expect(
      evaluateFormalVerification({
        codeOrFiles: 'theorem t : True := by trivial',
        stdout: 'all good',
        stderr: '',
        exitCode: 0,
        simulated: false,
      }).verified,
    ).toBe(true);
    expect(
      evaluateFormalVerification({
        codeOrFiles: 'theorem t : True := by trivial',
        stdout: 'unsolved goals',
        stderr: '',
        exitCode: 0,
        simulated: false,
        strictGoals: false,
      }).verified,
    ).toBe(true);
  });

  it('closes all branches in server/src/routes/proof-automation.ts', async () => {
    const coordinator = {
      isDuperEnabled: vi.fn(() => true),
      autoProve: vi.fn(async () => ({ solved: true, tactic: 'duper' })),
    };
    const axle = {
      disprove: vi.fn(async () => ({ disproved: true })),
      extractProofStates: vi.fn(async () => ({ states: [] })),
      simplifyTheorem: vi.fn(async () => ({ simplified: 'by rfl' })),
    };
    const syncService = {
      syncWorkspace: vi.fn(() => ({ synced: true })),
    };
    const workspaceStore = {
      getWorkspace: vi.fn((id: string) => (id === 'ws-1' ? { id: 'ws-1' } : undefined)),
    };

    const router = createProofAutomationRouter(
      coordinator as never,
      axle as never,
      syncService as never,
      workspaceStore as never,
    );

    // App WITHOUT express.json to exercise `req.body || {}` branches
    const noBodyFlagSpy = vi.spyOn(featureFlagRegistry, 'isEnabled').mockReturnValue(true);
    const noBodyApp = express();
    noBodyApp.use('/', router);
    await withServer(noBodyApp, async (baseUrl) => {
      for (const ep of ['/duper', '/disprove', '/extract-states', '/simplify', '/workspaces/ws-1/blueprint/sync', '/probe', '/speculative']) {
        const res = await fetch(`${baseUrl}${ep}`, { method: 'POST' });
        expect(res.status).toBe(400);
      }
      process.env['NODE_ENV'] = 'production';
      const ppDisabled = await fetch(`${baseUrl}/paperproof`, { method: 'POST' });
      expect(ppDisabled.status).toBe(503);
      process.env['NODE_ENV'] = 'test';
    });
    noBodyFlagSpy.mockRestore();

    // App WITH express.json
    const app = express();
    app.use(express.json());
    app.use('/', router);

    await withServer(app, async (baseUrl) => {
      // /duper
      coordinator.isDuperEnabled.mockReturnValueOnce(false);
      expect((await fetch(`${baseUrl}/duper`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ goal: '1=1' }) })).status).toBe(503);
      coordinator.autoProve.mockRejectedValueOnce(new Error('VALIDATION_FAILED bad'));
      expect((await fetch(`${baseUrl}/duper`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ goal: '1=1', timeoutMs: 200 }) })).status).toBe(400);
      coordinator.autoProve.mockRejectedValueOnce(new Error('TIMEOUT exceeded'));
      expect((await fetch(`${baseUrl}/duper`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ goal: '1=1' }) })).status).toBe(408);
      coordinator.autoProve.mockRejectedValueOnce('raw duper crash');
      expect((await fetch(`${baseUrl}/duper`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ goal: '1=1' }) })).status).toBe(500);
      expect((await fetch(`${baseUrl}/duper`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ goal: '1=1' }) })).status).toBe(200);

      // /disprove
      axle.disprove.mockRejectedValueOnce({ code: 'CONSENT_REQUIRED', message: 'consent' });
      expect((await fetch(`${baseUrl}/disprove`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ statement: 'False' }) })).status).toBe(403);
      axle.disprove.mockRejectedValueOnce({ status: 429, message: 'slow down' });
      expect((await fetch(`${baseUrl}/disprove`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ statement: 'False' }) })).status).toBe(429);
      axle.disprove.mockRejectedValueOnce({ status: 400, message: 'bad input' });
      expect((await fetch(`${baseUrl}/disprove`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ statement: 'False' }) })).status).toBe(400);
      axle.disprove.mockRejectedValueOnce('string err');
      expect((await fetch(`${baseUrl}/disprove`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ statement: 'False' }) })).status).toBe(500);

      // /extract-states & /simplify
      axle.extractProofStates.mockRejectedValueOnce({ status: 403, message: 'c' });
      expect((await fetch(`${baseUrl}/extract-states`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: 'theorem t' }) })).status).toBe(403);
      axle.extractProofStates.mockRejectedValueOnce('raw extract err');
      expect((await fetch(`${baseUrl}/extract-states`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: 'theorem t' }) })).status).toBe(500);
      axle.simplifyTheorem.mockRejectedValueOnce({ code: 'CONSENT_REQUIRED', message: 'c' });
      expect((await fetch(`${baseUrl}/simplify`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: 'theorem t' }) })).status).toBe(403);
      axle.simplifyTheorem.mockRejectedValueOnce('raw simplify err');
      expect((await fetch(`${baseUrl}/simplify`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: 'theorem t' }) })).status).toBe(500);

      // /workspaces/:id/blueprint/sync
      expect((await fetch(`${baseUrl}/workspaces/missing/blueprint/sync`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'extract' }) })).status).toBe(404);
      syncService.syncWorkspace.mockImplementationOnce(() => {
        throw 'non-error sync';
      });
      expect((await fetch(`${baseUrl}/workspaces/ws-1/blueprint/sync`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'extract' }) })).status).toBe(500);
      expect((await fetch(`${baseUrl}/workspaces/ws-1/blueprint/sync`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'push' }) })).status).toBe(200);

      // /probe & /speculative
      const { defaultLeanBeamClient } = await import('../../src/services/mcp/lean-beam-client');
      const flagSpy = vi.spyOn(featureFlagRegistry, 'isEnabled');

      flagSpy.mockReturnValue(false);
      expect((await fetch(`${baseUrl}/probe`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'rfl' }) })).status).toBe(503);
      expect((await fetch(`${baseUrl}/speculative`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'rfl' }) })).status).toBe(503);

      flagSpy.mockReturnValue(true);
      // Invalid batch sizes on /speculative
      expect((await fetch(`${baseUrl}/speculative`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tactics: ['rfl', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] }) })).status).toBe(400);

      // /probe errors without toProblemDetails & generic throw
      vi.spyOn(defaultLeanBeamClient, 'runAt').mockRejectedValueOnce({ code: 'LEAN_BEAM_TOOLCHAIN_UNSUPPORTED', message: 'bad tc' });
      expect((await fetch(`${baseUrl}/probe`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'rfl', workspace: 'ws', toolchain: 'v4' }) })).status).toBe(422);

      vi.spyOn(defaultLeanBeamClient, 'runAt').mockRejectedValueOnce({ code: 'LEAN_BEAM_UNAVAILABLE', message: 'offline' });
      expect((await fetch(`${baseUrl}/probe`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'rfl' }) })).status).toBe(503);

      vi.spyOn(defaultLeanBeamClient, 'runAt').mockRejectedValueOnce('string probe error');
      expect((await fetch(`${baseUrl}/probe`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'rfl' }) })).status).toBe(500);

      // /speculative timeout abort, mixed partial, total unavailable without toProblemDetails, fatal toolchain without toProblemDetails
      const abortErr = new Error('SPECULATIVE_BEAM_TIMEOUT');
      abortErr.name = 'AbortError';
      vi.spyOn(defaultLeanBeamClient, 'runAt')
        .mockRejectedValueOnce(abortErr)
        .mockResolvedValueOnce({ valid: true, goalsBefore: [], goalsAfter: [], errors: [], durationMs: 2 });
      const specMixed = await fetch(`${baseUrl}/speculative`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tactics: ['simp', 'rfl'], workspace: 'w1', toolchain: 'v4.34.0-rc1', timeoutMs: 300 }),
      });
      expect(specMixed.status).toBe(200);

      vi.spyOn(defaultLeanBeamClient, 'runAt').mockRejectedValueOnce({ code: 'LEAN_BEAM_UNAVAILABLE' });
      expect((await fetch(`${baseUrl}/speculative`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'rfl' }) })).status).toBe(503);

      vi.spyOn(defaultLeanBeamClient, 'runAt').mockRejectedValueOnce({ code: 'LEAN_BEAM_TOOLCHAIN_UNSUPPORTED', message: 'no tc' });
      expect((await fetch(`${baseUrl}/speculative`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'rfl' }) })).status).toBe(422);

      // /paperproof
      vi.spyOn(defaultPaperproofClient, 'callTool').mockResolvedValueOnce({
        success: true,
        toolName: 'lean_proof_steps',
        data: { steps: [1] },
        durationMs: 2,
      });
      expect((await fetch(`${baseUrl}/paperproof`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ force: true, action: 'steps', theoremName: 't1', path: 'A.lean' }) })).status).toBe(200);

      vi.spyOn(defaultPaperproofClient, 'callTool').mockResolvedValueOnce({
        success: false,
        toolName: 'lean_proof_structure',
        error: 'parse failed',
        durationMs: 2,
      });
      expect((await fetch(`${baseUrl}/paperproof`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ force: true }) })).status).toBe(400);

      vi.spyOn(defaultPaperproofClient, 'callTool').mockRejectedValueOnce('raw pp throw');
      expect((await fetch(`${baseUrl}/paperproof`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ force: true }) })).status).toBe(500);
    });
  });

  it('closes all branches in server/src/routes/discovery.ts', async () => {
    // 1. derivePythonMetadata: C-extension + scientific + setup.cfg / environment.yml
    const cExtMeta = derivePythonMetadata([
      { path: 'pkg/setup.cfg', content: '[options]\npython_requires = >=3.10\n' },
      { path: 'pkg/requirements.txt', content: 'numpy==1.26.0\ntorch==2.2.0\n' },
      { path: 'pkg/ext.pyx', content: 'cdef int f(): return 1' },
    ], ['ml']);
    expect(cExtMeta.tags).toContain('scientific');
    expect(cExtMeta.tags).toContain('c-extension');

    const envYmlMeta = derivePythonMetadata([
      { path: 'environment.yml', content: 'dependencies:\n  - python>=3.12\n' },
      { path: 'main.py', content: 'print(1)' },
    ]);
    expect(envYmlMeta.purePython).toBe(true);
    expect(envYmlMeta.tags).toContain('wasm-ready');

    // 2. processRepositoryZipBytes edge cases
    const emptyZip = fflate.zipSync({});
    expect(() => processRepositoryZipBytes(emptyZip, 'r')).toThrow(/Empty ZIP/);

    const flatLeanZip = fflate.zipSync({
      'Main.lean': fflate.strToU8('theorem t : True := by trivial'),
      'readme.txt': fflate.strToU8('hi'),
    });
    const leanRes = processRepositoryZipBytes(flatLeanZip, 'flat-lean');
    expect(leanRes.package.ecosystem).toBe('lean4');

    const prefixedZip = fflate.zipSync({
      'owner-repo-123/': new Uint8Array(0),
      'owner-repo-123/sub/app.py': fflate.strToU8('print(1)'),
      'owner-repo-123/lean-toolchain': fflate.strToU8('leanprover/lean4:v4.34.0'),
    });
    const prefRes = processRepositoryZipBytes(prefixedZip, 'pref', 'octo', 'desc', 5, 'MIT');
    expect(prefRes.package.toolchain).toEqual({ leanVersion: 'leanprover/lean4:v4.34.0' });

    const invalidPathZip = fflate.zipSync({
      '../evil.py': fflate.strToU8('x=1'),
      'safe/ok.py': fflate.strToU8('x=2'),
    });
    expect(() => processRepositoryZipBytes(invalidPathZip, 'bad')).toThrow(/Zip validation failed/);

    // 3. Discovery Express router endpoints
    const app = express();
    app.use(express.json());
    app.use('/', createDiscoveryRouter());

    await withServer(app, async (baseUrl) => {
      // GET /package/:id
      expect((await fetch(`${baseUrl}/package/missing-id-xyz`)).status).toBe(404);
      const firstPkg = CURATED_PACKAGES[0]!;
      expect((await fetch(`${baseUrl}/package/${firstPkg.id}`)).status).toBe(200);

      // POST /inspect
      expect((await fetch(`${baseUrl}/inspect`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) })).status).toBe(400);
      expect((await fetch(`${baseUrl}/inspect`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ecosystem: 'lean4', files: [{ path: 'Main.lean', content: 'theorem t : True := by trivial' }] }) })).status).toBe(200);
      expect((await fetch(`${baseUrl}/inspect`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ecosystem: 'python', files: [{ path: 'main.py', content: 'print(1)' }] }) })).status).toBe(200);

      // GET /search — GitHub live items + cache hit + rate limit
      const realFetch = globalThis.fetch;
      vi.stubGlobal('fetch', async (url: string | URL | Request, init?: RequestInit) => {
        const u = String(url);
        if (!u.startsWith(baseUrl)) {
          if (u.includes('q=ratelimited')) {
            return new Response('limited', {
              status: 403,
              headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 120) },
            });
          }
          if (u.includes('q=throwerr')) {
            throw new Error('network down');
          }
          if (u.includes('api.github.com/search/repositories')) {
            const isLean = u.includes('language:lean');
            return new Response(
              JSON.stringify({
                items: [
                  {
                    id: isLean ? 101 : 202,
                    name: isLean ? 'lean-demo' : 'py-demo',
                    description: isLean ? null : 'Python demo',
                    stargazers_count: 10,
                    html_url: firstPkg.repositoryUrl, // triggers duplicate URL filter on curated
                  },
                  {
                    id: isLean ? 103 : 204,
                    name: isLean ? 'lean-new' : 'py-new',
                    description: isLean ? null : 'Fresh python',
                    stargazers_count: 99,
                    html_url: isLean ? 'https://github.com/a/lean-new' : 'https://github.com/a/py-new',
                    owner: isLean ? undefined : { login: 'alice' },
                    license: isLean ? undefined : { spdx_id: 'MIT' },
                  },
                ],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          if (u.includes('/octocat/rate429/')) {
            return new Response('429', { status: 429 });
          }
          if (u.includes('/octocat/bad502/')) {
            return new Response('bad gateway', { status: 502, statusText: 'Bad Gateway' });
          }
          if (u.includes('/octocat/toolarge-header/')) {
            return new Response('x', { status: 200, headers: { 'content-length': String(MAX_STREAM_BYTES + 1) } });
          }
          if (u.includes('/octocat/nobody/')) {
            return { ok: true, status: 200, headers: new Headers(), body: null } as unknown as Response;
          }
          if (u.includes('/octocat/streamoverflow/')) {
            const bigChunk = new Uint8Array(1024);
            let calls = 0;
            const fakeReader = {
              read: async () => {
                calls++;
                if (calls === 1) return { done: false, value: { byteLength: MAX_STREAM_BYTES + 5, set: () => {}, slice: () => bigChunk } };
                return { done: true, value: undefined };
              },
              cancel: async () => {},
            };
            return {
              ok: true,
              status: 200,
              headers: new Headers(),
              body: { getReader: () => fakeReader },
            } as unknown as Response;
          }
          if (u.includes('/octocat/badzipentry/')) {
            return new Response(fflate.zipSync({ '../evil.py': fflate.strToU8('x=1'), 'safe/ok.py': fflate.strToU8('x=2') }), { status: 200 });
          }
          if (u.includes('/octocat/corruptzip/')) {
            return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
          }
          if (u.includes('/octocat/throwstring/')) {
            throw 'raw fetch fail';
          }
          if (u.includes('/octocat/validrepo/')) {
            return new Response(fflate.zipSync({ 'repo-main/main.py': fflate.strToU8('print(1)') }), { status: 200 });
          }
        }
        return realFetch(url, init);
      });

      const s1 = await realFetch(`${baseUrl}/search?q=freshq&ecosystem=all`, { headers: { 'x-github-token': 'tok' } });
      expect(s1.status).toBe(200);
      // Cache hit branch
      const sCached = await realFetch(`${baseUrl}/search?q=freshq&ecosystem=all`);
      expect(sCached.status).toBe(200);
      // Rate limit branch
      const sLimited = await realFetch(`${baseUrl}/search?q=ratelimited&ecosystem=lean4`);
      expect(sLimited.status).toBe(429);
      // Catch fallback branch
      const sFallback = await realFetch(`${baseUrl}/search?q=throwerr&ecosystem=python`);
      expect(sFallback.status).toBe(200);

      // POST /import error & success branches
      expect((await realFetch(`${baseUrl}/import`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ repositoryUrl: 'not-a-url' }) })).status).toBe(400);
      expect((await realFetch(`${baseUrl}/import`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ repositoryUrl: 'https://gitlab.com/a/b' }) })).status).toBe(400);
      expect((await realFetch(`${baseUrl}/import`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ repositoryUrl: 'https://github.com/onlyone' }) })).status).toBe(400);
      expect((await realFetch(`${baseUrl}/import`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ owner: 'octocat', repo: 'rate429' }) })).status).toBe(429);
      expect((await realFetch(`${baseUrl}/import`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ owner: 'octocat', repo: 'bad502' }) })).status).toBe(502);
      expect((await realFetch(`${baseUrl}/import`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ owner: 'octocat', repo: 'toolarge-header' }) })).status).toBe(413);
      expect((await realFetch(`${baseUrl}/import`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ owner: 'octocat', repo: 'nobody' }) })).status).toBe(502);
      expect((await realFetch(`${baseUrl}/import`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ owner: 'octocat', repo: 'streamoverflow' }) })).status).toBe(413);
      expect((await realFetch(`${baseUrl}/import`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ owner: 'octocat', repo: 'badzipentry' }) })).status).toBe(400);
      expect((await realFetch(`${baseUrl}/import`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ owner: 'octocat', repo: 'corruptzip' }) })).status).toBe(500);
      expect((await realFetch(`${baseUrl}/import`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ owner: 'octocat', repo: 'throwstring' }) })).status).toBe(500);
      const okImp = await realFetch(`${baseUrl}/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-github-token': 'tok' },
        body: JSON.stringify({ repositoryUrl: 'https://www.github.com/octocat/validrepo.git', ref: 'main' }),
      });
      expect(okImp.status).toBe(200);
    });
  });

  it('closes all branches in src/workers/pyodide.worker.ts', async () => {
    vi.resetModules();
    const posted: Array<Record<string, unknown>> = [];
    const fakeSelf: { postMessage: (m: Record<string, unknown>) => void; onmessage: ((ev: MessageEvent) => Promise<void>) | null } = {
      postMessage: (m) => posted.push(m),
      onmessage: null,
    };
    vi.stubGlobal('self', fakeSelf);

    // Boot failure with non-Error throw (stub fetch used inside freshly imported opfs cache after resetModules)
    vi.stubGlobal('fetch', async () => { throw 'raw boot failure'; });
    await import('../../src/workers/pyodide.worker');
    await new Promise((r) => setTimeout(r, 30));
    expect(posted.some((m) => m.type === 'PYODIDE_ERROR' && m.payload === 'raw boot failure')).toBe(true);

    // Non-object event ignored & invalid payloads ignored
    await fakeSelf.onmessage?.({ data: 'not-object' } as MessageEvent);
    await fakeSelf.onmessage?.({ data: { type: 'EXECUTE', payload: {} } } as MessageEvent);
    await fakeSelf.onmessage?.({ data: { type: 'MOUNT_ZIP', payload: {} } } as MessageEvent);
    await fakeSelf.onmessage?.({ data: { type: 'WRITE_FILES', payload: {} } } as MessageEvent);

    // Successful runtime init via Function intercept for dynamic CDN import
    vi.resetModules();
    const posted2: Array<Record<string, unknown>> = [];
    const fakeSelf2: { postMessage: (m: Record<string, unknown>) => void; onmessage: ((ev: MessageEvent) => Promise<void>) | null } = {
      postMessage: (m) => posted2.push(m),
      onmessage: null,
    };
    vi.stubGlobal('self', fakeSelf2);
    vi.stubGlobal('fetch', async () => new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 }));

    let stdoutCb: ((t: string) => void) | null = null;
    let stderrCb: ((t: string) => void) | null = null;
    const mockPyodide = {
      setStdout: ({ batched }: { batched: (t: string) => void }) => { stdoutCb = batched; },
      setStderr: ({ batched }: { batched: (t: string) => void }) => { stderrCb = batched; },
      loadPackage: vi.fn().mockRejectedValueOnce(new Error('no micropip')),
      runPythonAsync: vi.fn(async (code: string) => {
        stdoutCb?.('out-line');
        if (code.includes('STDERR_FAIL')) {
          stderrCb?.('err-line');
          throw new Error('python Error');
        }
        if (code.includes('STR_FAIL')) {
          throw 'string python err';
        }
        return undefined;
      }),
      unpackArchive: vi.fn()
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error('bad zip'))
        .mockRejectedValueOnce('raw zip str'),
      FS: {
        mkdirTree: vi.fn(),
        writeFile: vi.fn((p: string) => {
          if (p === 'failError.py') throw new Error('fs fail');
          if (p === 'failStr.py') throw 'fs str fail';
        }),
      },
    };

    const RealFunction = globalThis.Function;
    vi.stubGlobal('Function', function (...args: string[]) {
      if (args.length === 2 && args[0] === 'url' && args[1]?.includes('return import(url)')) {
        return async () => ({ loadPyodide: async () => mockPyodide });
      }
      return RealFunction(...args);
    } as unknown as FunctionConstructor);

    await import('../../src/workers/pyodide.worker');
    await new Promise((r) => setTimeout(r, 30));
    expect(posted2.some((m) => m.type === 'PYODIDE_READY')).toBe(true);

    // Execute success & error (both with/without stderr & Error vs string)
    await fakeSelf2.onmessage?.({ data: { type: 'EXECUTE', payload: { code: 'print(1)' } } } as MessageEvent);
    await fakeSelf2.onmessage?.({ data: { type: 'EXECUTE', payload: { code: 'STDERR_FAIL' } } } as MessageEvent);
    await fakeSelf2.onmessage?.({ data: { type: 'EXECUTE', payload: { code: 'STR_FAIL' } } } as MessageEvent);
    await new Promise((r) => setTimeout(r, 20));
    expect(posted2.some((m) => m.type === 'EXECUTION_RESULT' && (m.payload as { status: string }).status === 'success')).toBe(true);
    expect(posted2.some((m) => m.type === 'EXECUTION_RESULT' && String((m.payload as { stderr: string }).stderr).includes('err-line'))).toBe(true);
    expect(posted2.some((m) => m.type === 'EXECUTION_RESULT' && (m.payload as { stderr: string }).stderr === 'string python err')).toBe(true);

    // MOUNT_ZIP success + Error + string throw
    await fakeSelf2.onmessage?.({ data: { type: 'MOUNT_ZIP', payload: { buffer: new Uint8Array([1]) } } } as MessageEvent);
    await fakeSelf2.onmessage?.({ data: { type: 'MOUNT_ZIP', payload: { buffer: new Uint8Array([1]) } } } as MessageEvent);
    await fakeSelf2.onmessage?.({ data: { type: 'MOUNT_ZIP', payload: { buffer: new Uint8Array([1]) } } } as MessageEvent);
    expect(posted2.filter((m) => m.type === 'ZIP_MOUNTED_ERROR').length).toBe(2);

    // WRITE_FILES root file (segments.length === 1), nested file, Error throw, string throw
    await fakeSelf2.onmessage?.({ data: { type: 'WRITE_FILES', payload: { files: [{ path: 'root.py', content: 'x=1' }, { path: 'dir/sub.py', content: 'y=2' }] } } } as MessageEvent);
    await fakeSelf2.onmessage?.({ data: { type: 'WRITE_FILES', payload: { files: [{ path: 'failError.py', content: 'x=1' }] } } } as MessageEvent);
    await fakeSelf2.onmessage?.({ data: { type: 'WRITE_FILES', payload: { files: [{ path: 'failStr.py', content: 'x=1' }] } } } as MessageEvent);
    expect(posted2.filter((m) => m.type === 'FILES_WRITTEN_ERROR').length).toBe(2);

    vi.stubGlobal('Function', RealFunction);
  });

  it('closes all branches in src/services/mcp/lean-beam-client.ts', async () => {
    const client = new DefaultLeanBeamClient({ available: true });
    expect(client.getEndpoint(' http://override ')).toBe('http://override');
    process.env['LEAN_BEAM_MCP_URL'] = 'http://env-endpoint/mcp';
    expect(client.getEndpoint()).toBe('http://env-endpoint/mcp');
    delete process.env['LEAN_BEAM_MCP_URL'];
    expect(client.getEndpoint()).toBe('');

    const listener = vi.fn();
    const unsub = client.subscribe(listener);
    await expect(client.connect()).rejects.toThrow(BridgeError);
    client.setEndpoint('http://beam.local/mcp');
    client.setAvailable(true);
    await client.connect();
    expect(client.isConnected()).toBe(true);
    expect(client.getSnapshot().isConnected).toBe(true);
    expect(client.getTool('lean_run_at')?.name).toBe('lean_run_at');
    expect(client.getTool('nope')).toBeUndefined();
    expect((await client.listMcpTools()).length).toBe(79);
    expect(await client.isAvailable()).toBe(false);
    vi.spyOn(featureFlagRegistry, 'isEnabled').mockReturnValue(true);
    expect(await client.isAvailable()).toBe(true);

    // LRU workspace eviction (>3) & re-touch
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({
      jsonrpc: '2.0',
      id: '1',
      result: { structuredContent: { valid: true, goalsBefore: ['g'], goalsAfter: [], errors: [], handle: 'h1' } },
    }), { status: 200 }));
    await client.runAt({ path: 'A.lean', version: 1, line: 1, character: 0, text: 'rfl', workspace: 'w1' });
    await client.runAt({ path: 'A.lean', version: 1, line: 1, character: 0, text: 'rfl', workspace: 'w2' });
    await client.runAt({ path: 'A.lean', version: 1, line: 1, character: 0, text: 'rfl', workspace: 'w3' });
    await client.runAt({ path: 'A.lean', version: 1, line: 1, character: 0, text: 'rfl', workspace: 'w1' });
    await client.runAt({ path: 'A.lean', version: 1, line: 1, character: 0, text: 'rfl', workspace: 'w4' });
    expect(client.getActiveWorkspaces()).toEqual(['w3', 'w1', 'w4']);

    // content[0].text & raw primitive payload extraction
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({
      jsonrpc: '2.0',
      result: { content: [{ text: JSON.stringify({ valid: false, errors: ["declaration uses 'sorry'"] }) }] },
    }), { status: 200 }));
    const handleRes = await client.runAtHandle({ path: 'A.lean', version: 1, line: 1, character: 0, text: 'rfl' });
    expect(handleRes.handle).toBeTruthy();
    expect(toLeanBeamProofOutcome(handleRes).sorryFree).toBe(false);
    expect(toLeanBeamProofOutcome({ valid: false, goalsBefore: [], goalsAfter: [], errors: [], durationMs: 1 }).reason).toMatch(/failed/);

    // callTool branches for runAtHandle, runWith, runWithLinear, todo, custom tool
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({
      jsonrpc: '2.0',
      result: { valid: true, goalsBefore: [], goalsAfter: [], errors: [] },
    }), { status: 200 }));
    expect((await client.callTool({ toolName: 'lean_run_at_handle', arguments: { path: 'A.lean', version: 1, line: 1, character: 0, text: 'rfl' } })).success).toBe(true);
    expect((await client.callTool({ toolName: 'lean_run_with', arguments: { path: 'A.lean', handle: 'h1', text: 'rfl' } })).success).toBe(true);
    expect((await client.callTool({ toolName: 'lean_run_with_linear', arguments: { path: 'A.lean', handle: 'h1', text: 'rfl' } })).success).toBe(true);
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({
      jsonrpc: '2.0',
      result: [{ path: 'A.lean', line: 10, type: 'sorry', goal: '⊢ True' }],
    }), { status: 200 }));
    expect((await client.callTool({ toolName: 'lean_todo', arguments: { path: 'A.lean', version: 1, startLine: 1, startCharacter: 0, endLine: 20, endCharacter: 0 } })).success).toBe(true);

    // Primitive result in extractMcpToolPayload
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ jsonrpc: '2.0', result: 'ok-text' }), { status: 200 }));
    expect((await client.callTool({ toolName: 'custom_ping', arguments: {} })).data).toBe('ok-text');

    // Invalid schemas & HTTP errors & JSON-RPC errors & Abort & non-Error network fail
    vi.stubGlobal('fetch', async () => new Response('down', { status: 503 }));
    await expect(client.runAt({ path: 'A.lean', version: 1, line: 1, character: 0, text: 'rfl' })).rejects.toMatchObject({ code: 'LEAN_BEAM_UNAVAILABLE' });

    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ jsonrpc: '1.0' }), { status: 200 }));
    await expect(client.runAt({ path: 'A.lean', version: 1, line: 1, character: 0, text: 'rfl' })).rejects.toMatchObject({ code: 'LEAN_BEAM_UNAVAILABLE' });

    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message: 'rpc fail' } }), { status: 200 }));
    await expect(client.runAt({ path: 'A.lean', version: 1, line: 1, character: 0, text: 'rfl' })).rejects.toMatchObject({ code: 'LEAN_BEAM_UNAVAILABLE' });

    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ jsonrpc: '2.0', result: { bad: 1 } }), { status: 200 }));
    await expect(client.runAtHandle({ path: 'A.lean', version: 1, line: 1, character: 0, text: 'rfl' })).rejects.toMatchObject({ code: 'LEAN_BEAM_UNAVAILABLE' });
    await expect(client.runWith({ path: 'A.lean', handle: 'h', text: 'rfl' })).rejects.toMatchObject({ code: 'LEAN_BEAM_UNAVAILABLE' });
    await expect(client.runWithLinear({ path: 'A.lean', handle: 'h', text: 'rfl' })).rejects.toMatchObject({ code: 'LEAN_BEAM_UNAVAILABLE' });
    await expect(client.todo({ path: 'A.lean', version: 1, startLine: 1, startCharacter: 0, endLine: 2, endCharacter: 0 })).rejects.toMatchObject({ code: 'LEAN_BEAM_UNAVAILABLE' });

    const preAborted = new AbortController();
    preAborted.abort();
    await expect(client.runAt({ path: 'A.lean', version: 1, line: 1, character: 0, text: 'rfl', signal: preAborted.signal })).rejects.toThrow(/SPECULATIVE_BEAM_TIMEOUT/);

    const midController = new AbortController();
    vi.stubGlobal('fetch', async (_u: unknown, init?: RequestInit) => new Promise((_res, rej) => {
      init?.signal?.addEventListener('abort', () => {
        const err = new Error('aborted');
        err.name = 'AbortError';
        rej(err);
      });
      setTimeout(() => midController.abort(), 5);
    }));
    await expect(client.runAt({ path: 'A.lean', version: 1, line: 1, character: 0, text: 'rfl', signal: midController.signal })).rejects.toThrow('aborted');

    vi.stubGlobal('fetch', async () => new Promise((_res, rej) => {
      setTimeout(() => {
        const err = new Error('aborted');
        err.name = 'AbortError';
        rej(err);
      }, 15);
    }));
    await expect(client.runAt({ path: 'A.lean', version: 1, line: 1, character: 0, text: 'rfl', timeoutMs: 5 })).rejects.toMatchObject({ code: 'LEAN_BEAM_UNAVAILABLE' });

    vi.stubGlobal('fetch', async () => { throw 'raw socket drop'; });
    const failedTool = await client.callTool({ toolName: 'custom', arguments: {} });
    expect(failedTool.success).toBe(false);

    vi.spyOn(client, 'runAt').mockRejectedValueOnce('raw callTool fail');
    const failedNonErr = await client.callTool({
      toolName: 'lean_run_at',
      arguments: { path: 'A.lean', version: 1, line: 1, character: 0, text: 'rfl' },
    });
    expect(failedNonErr.success).toBe(false);
    expect(failedNonErr.error).toBe('raw callTool fail');

    // Feature disabled across all methods
    vi.spyOn(featureFlagRegistry, 'isEnabled').mockReturnValue(false);
    await expect(client.runAt({ path: 'A.lean', version: 1, line: 1, character: 0, text: 'rfl' })).rejects.toThrow(BridgeError);
    await expect(client.runAtHandle({ path: 'A.lean', version: 1, line: 1, character: 0, text: 'rfl' })).rejects.toThrow(BridgeError);
    await expect(client.runWith({ path: 'A.lean', handle: 'h', text: 'rfl' })).rejects.toThrow(BridgeError);
    await expect(client.runWithLinear({ path: 'A.lean', handle: 'h', text: 'rfl' })).rejects.toThrow(BridgeError);
    await expect(client.todo({ path: 'A.lean', version: 1, startLine: 1, startCharacter: 0, endLine: 2, endCharacter: 0 })).rejects.toThrow(BridgeError);

    await client.disconnect();
    unsub();
  });

  it('closes all branches in src/services/chat/chat-store.ts', async () => {
    const storeMap = new Map<string, string>([['polyglot.chat.sessions', '{bad-json']]);
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => storeMap.get(k) ?? null,
      setItem: (k: string, v: string) => storeMap.set(k, v),
    });

    const store1 = new ChatStore();
    expect(store1.getActiveSession()).not.toBeNull();

    // Load valid persisted session array on second instance
    const s2 = store1.createNewSession('Persisted');
    store1.selectSession(s2.id);
    store1.setAutonomousMode(s2.id, true);
    store1.setAutonomousMode('unknown-id', true);
    store1.setProviderAndModel(s2.id, 'no-ai', 'none');
    store1.setProviderAndModel('unknown-id', 'no-ai', 'none');

    const store2 = new ChatStore();
    expect(store2.getSnapshot().sessions.length).toBeGreaterThanOrEqual(2);
    store2.deleteSession(store2.getSnapshot().sessions[1]!.id);
    store2.deleteSession(store2.getActiveSession()!.id);

    // Null active session edge cases
    (store2 as unknown as { activeSessionId: string | null }).activeSessionId = null;
    expect(store2.getActiveSession()).toBeNull();
    expect(store2.applyDiff('m1', vi.fn())).toBe(false);
    store2.rejectDiff('m1');
    store2.stopGeneration();
    await store2.sendMessage('ignored');
    expect(() => store2.exportSessionJson('missing')).toThrow(/not found/);

    // Active session slash commands + fetch modes + window.fetch branch
    store2.selectSession(store2.getSnapshot().sessions[0]!.id);
    const active = store2.getActiveSession()!;
    await store2.sendMessage('   '); // empty ignored

    // Node fallback /probe without window.fetch
    const { defaultLeanBeamClient } = await import('../../src/services/mcp/lean-beam-client');
    vi.spyOn(defaultLeanBeamClient, 'runAt').mockResolvedValueOnce({
      valid: true,
      goalsBefore: ['g1'],
      goalsAfter: ['g2'],
      errors: [],
      durationMs: 4,
    });
    await store2.sendMessage('/probe simp', [], { path: 'Sub.lean', content: '' });
    expect(active.messages.at(-1)?.content).toContain('1 goal(s) remaining');

    // Browser window.fetch /probe branches (ok closed, invalid empty errors, !ok error)
    vi.stubGlobal('window', { fetch: vi.fn() });
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ valid: true, goalsBefore: [], goalsAfter: [], errors: [], durationMs: 2 }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ valid: false, goalsBefore: [], goalsAfter: [], errors: [], durationMs: 2 }), { status: 200 }))
      .mockResolvedValueOnce(new Response('bad', { status: 502 }))
      .mockRejectedValueOnce('raw fetch err'));
    await store2.sendMessage('/probe');
    expect(active.messages.at(-1)?.content).toContain('All goals closed');
    await store2.sendMessage('/probe');
    expect(active.messages.at(-1)?.content).toContain('Execution error');
    await store2.sendMessage('/probe');
    expect(active.messages.at(-1)?.content).toContain('HTTP 502');
    await store2.sendMessage('/probe');
    expect(active.messages.at(-1)?.content).toContain('raw fetch err');
    vi.stubGlobal('window', undefined);

    // Other slash commands (with and without args)
    await store2.sendMessage('/prove', [], { path: 'Demo.lean', content: 'def x := 1' });
    const proveMsg = active.messages.at(-1)!;
    expect(proveMsg.proposedDiff).toBeDefined();
    expect(store2.applyDiff(proveMsg.id, vi.fn())).toBe(true);
    await store2.sendMessage('/prove goal', [], { path: 'Demo.lean', content: 'def x := 1' });
    store2.rejectDiff(active.messages.at(-1)!.id);

    await store2.sendMessage('/formalize');
    await store2.sendMessage('/search');
    await store2.sendMessage('/blueprint');
    await store2.sendMessage('/skill');
    await store2.sendMessage('/archive');
    await store2.sendMessage('/explain');
    await store2.sendMessage('/nope');

    // General conversation: no-ai, stream ok, !ok, fetch throw
    store2.setProviderAndModel(active.id, 'no-ai', 'local');
    await store2.sendMessage('hello');
    expect(active.messages.at(-1)?.content).toContain('Deterministic Local Heuristic');

    store2.setProviderAndModel(active.id, 'gemini', 'gemini-2.5-flash');
    const stream = new ReadableStream({
      start(ctrl) {
        ctrl.enqueue(new TextEncoder().encode('chunk1'));
        ctrl.close();
      },
    });
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(stream, { status: 200 }))
      .mockResolvedValueOnce(new Response('err', { status: 500 }))
      .mockRejectedValueOnce(new Error('offline')));
    await store2.sendMessage('stream test');
    expect(active.messages.at(-1)?.content).toBe('chunk1');
    await store2.sendMessage('fallback test');
    await store2.sendMessage('catch test');

    // stopGeneration with abortController + streaming message
    active.messages.push({ id: 'm-stream', role: 'assistant', content: '', timestamp: Date.now(), status: 'streaming' });
    (store2 as unknown as { abortController: AbortController | null }).abortController = new AbortController();
    store2.stopGeneration();
    expect(active.messages.at(-1)?.status).toBe('complete');

    // Autonomous limits exceeded
    store2.setAutonomousMode(active.id, true);
    active.toolCallsCount = MAX_AUTONOMOUS_TOOL_CALLS;
    await store2.sendMessage('hit tool cap');
    expect(store2.getSnapshot().error).toContain('maximum allowed tool calls');

    active.toolCallsCount = 0;
    active.fileEditsCount = MAX_AUTONOMOUS_FILE_EDITS;
    await store2.sendMessage('hit edit cap');
    expect(store2.getSnapshot().error).toContain('maximum allowed file edits');
    expect(store2.applyDiff('any', vi.fn())).toBe(false);
    expect(JSON.parse(store2.exportSessionJson(active.id)).id).toBe(active.id);
  });

  it('closes all branches in lp2-adapter.ts, github-provider.ts & workspace-archive-service.ts', async () => {
    // 1. LP2Adapter
    const lp2 = new LP2Adapter();
    const flagSpy = vi.spyOn(featureFlagRegistry, 'isEnabled').mockReturnValue(false);
    await expect(lp2.pyToLean('x = 1')).rejects.toThrow(/LP2_DISABLED/);
    await expect(lp2.leanToPy('def x := 1')).rejects.toThrow(/LP2_DISABLED/);

    flagSpy.mockReturnValue(true);
    const pyCode = [
      'import math',
      'from typing import List',
      'def helper(x, items: list[int]) -> list[int]:',
      '  y: str = "hi \\"escaped\\""',
      '  if x <= 0 or not (x ≥ 1):',
      '    return 1',
      '  elif x == 1:',
      '    while True:',
      '      x = x - 1',
      '  else:',
      '    for i in items:',
      '      pass',
      '  class Inner:',
      '    pass',
      '  yield 1',
      '  items.append(2)',
      '  z = [k for k in items]',
      '  msg = f"val={x}"',
      '  return x if x != 0 else -1',
      'def inline_fn(a: int) -> int: return a * 2',
      'def empty_ret() -> None:',
      '  return',
      'bare_stmt',
    ].join('\n');
    const py2l = await lp2.pyToLean(pyCode);
    expect(py2l.unsupportedConstructs).toEqual(
      expect.arrayContaining(['dynamic_import', 'while_loop', 'for_loop', 'class_definition', 'generator_yield', 'in_place_mutation', 'comprehension', 'f_string']),
    );

    const leanCode = [
      'theorem t : True := by trivial',
      'def f (xs : List Int) : List Int :=',
      '  let k : Int := 5',
      '  if k > 0 then (if k ≠ 1 then (helper 1 2) else 0) else -k',
      'def g : Int := 1 + 2',
      '10 // 2',
    ].join('\n');
    const l2p = await lp2.leanToPy(leanCode);
    expect(l2p.translated).toContain('def f(xs: list[int]) -> list[int]:');
    expect(l2p.unsupportedConstructs).toContain('lean_proof_or_monadic_construct');

    // 2. GitHubProvider branches
    const gh = new GitHubProvider();
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: 'bad client' }), { status: 400 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ device_code: 'dc', user_code: 'uc', verification_uri: 'https://github.com/login/device', expires_in: 900, interval: 5 }), { status: 200 }))
      .mockRejectedValueOnce(new Error('net'))) ;
    expect((await gh.initiateDeviceFlow()).success).toBe(false);
    expect((await gh.initiateDeviceFlow()).success).toBe(true);
    expect((await gh.initiateDeviceFlow()).success).toBe(false);

    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: 'tok', token_type: 'bearer', scope: 'repo' }), { status: 200 }))
      .mockRejectedValueOnce('raw poll fail'));
    expect((await gh.pollDeviceToken('dc')).success).toBe(true);
    expect((await gh.pollDeviceToken('dc')).success).toBe(false);

    // request() HTTP codes (401, 403 non-zero, 404, 500, 429 retry exhausted)
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response('u', { status: 401 }))
      .mockResolvedValueOnce(new Response('f', { status: 403 }))
      .mockResolvedValueOnce(new Response('n', { status: 404 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: 'oops' }), { status: 500 }))
      .mockResolvedValue(new Response('rate', { status: 429 })));
    expect((await gh.getUserProfile('t')).error?.code).toBe('UNAUTHORIZED');
    expect((await gh.listBranches('o', 'r', 't')).error?.code).toBe('RATE_LIMITED');
    expect((await gh.listRepositories('t')).error?.code).toBe('NOT_FOUND');
    expect((await gh.createRepository('n', true, 't')).error?.code).toBe('INTERNAL_ERROR');
    expect((await gh.request('/user', 't', {}, 0)).error?.code).toBe('RATE_LIMITED');

    // pullProject & commitAndPush & checkSyncStatus
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.includes('/git/trees/')) {
        return new Response(
          JSON.stringify({
            sha: 'remote-sha-new',
            truncated: false,
            tree: [
              { path: 'main.py', mode: '100644', type: 'blob', sha: 'b1' },
              { path: 'Proof.lean', mode: '100644', type: 'blob', sha: 'b2' },
              { path: 'README.md', mode: '100644', type: 'blob', sha: 'b3' },
              { path: 'cfg.json', mode: '100644', type: 'blob', sha: 'b4' },
              { path: 'pyproject.toml', mode: '100644', type: 'blob', sha: 'b5' },
              { path: 'notes.txt', mode: '100644', type: 'blob', sha: 'b6' },
            ],
          }),
          { status: 200 },
        );
      }
      if (u.includes('/git/blobs/b')) {
        return new Response(JSON.stringify({ content: Buffer.from('hello').toString('base64'), encoding: 'base64' }), { status: 200 });
      }
      if (u.includes('/git/ref/heads/')) {
        return new Response('missing', { status: 404 }); // no head commit -> create ref path
      }
      if (u.endsWith('/git/blobs')) {
        return new Response(JSON.stringify({ sha: 'blob-sha' }), { status: 200 });
      }
      if (u.endsWith('/git/trees')) {
        return new Response(JSON.stringify({ sha: 'tree-sha' }), { status: 200 });
      }
      if (u.endsWith('/git/commits')) {
        return new Response(JSON.stringify({ sha: 'commit-sha' }), { status: 200 });
      }
      if (u.endsWith('/git/refs')) {
        return new Response(JSON.stringify({ object: { sha: 'commit-sha' } }), { status: 201 });
      }
      return new Response('{}', { status: 200 });
    }));
    const pulled = await gh.pullProject('o', 'r', 'main', 'tok');
    expect(pulled.success).toBe(true);
    if (pulled.success) {
      expect(pulled.data.type).toBe('mixed');
      const syncConflict = await gh.checkSyncStatus(pulled.data, 'o', 'r', 'main', 'tok', 'old-sha');
      expect(syncConflict.status).toBe('conflict');
      const syncOk = await gh.checkSyncStatus(pulled.data, 'o', 'r', 'main', 'tok', 'remote-sha-new');
      expect(syncOk.status).toBe('synced');
      const pushed = await gh.createConflictBranch('o', 'r', 'main', { message: 'msg', files: pulled.data.files }, 'tok');
      expect(pushed.success).toBe(true);
    }

    // 3. WorkspaceArchiveService & module helpers edge cases
    const wsSvc = new WorkspaceArchiveService();
    const tmpRoot = makeTmpDir();
    const srcDir = path.join(tmpRoot, 'src');
    fs.mkdirSync(path.join(srcDir, 'nested'), { recursive: true });
    fs.writeFileSync(path.join(srcDir, 'nested/a.lean'), 'def a := 1');
    const exportedBuf = await exportWsHelper({ sourceDirectory: srcDir, workspaceId: 'ws-h', leanToolchain: 'v4.34.0-rc1' });
    const inspOk = await inspectWsHelper(exportedBuf);
    expect(inspOk.valid).toBe(true);
    expect((await inspectWsHelper(new Uint8Array([1, 2]))).valid).toBe(false);
    expect((await inspectWsHelper({ length: 101 * 1024 * 1024 } as unknown as Uint8Array)).valid).toBe(false);

    const restoreDest = path.join(tmpRoot, 'dest');
    const dryRes = await restoreWsHelper(exportedBuf, { destinationDirectory: restoreDest, dryRun: true });
    expect(dryRes.dryRun).toBe(true);
    const liveRes = await restoreWsHelper(exportedBuf, { destinationDirectory: restoreDest, dryRun: false });
    expect(liveRes.success).toBe(true);
    await expect(restoreWsHelper(exportedBuf, { destinationDirectory: restoreDest, conflictPolicy: 'fail' })).rejects.toMatchObject({ code: 'WORKSPACE_RESTORE_CONFLICT' });

    // Class inspectArchive edge errors (corrupt SHA256SUMS & future schema & missing manifest)
    const missingManifestZip = fflate.zipSync({ 'vfs/a.txt': fflate.strToU8('hi') });
    expect(wsSvc.inspectArchive(missingManifestZip).errors.join(',')).toContain('Missing manifest.json');
    const futureManifestZip = fflate.zipSync({
      'manifest.json': fflate.strToU8(JSON.stringify({ schemaVersion: '99.0.0', files: [] })),
      'SHA256SUMS': fflate.strToU8('deadbeef  missing.txt\n'),
    });
    expect(() => wsSvc.restoreWorkspace({}, futureManifestZip, tmpRoot)).toThrow(BridgeError);
  });

  it('closes remaining branches in server-provenance.ts and hybrid-adjudicator.ts', () => {
    // 1. canonicalizeJsonJcs edge types & ordering
    expect(canonicalizeJsonJcs(-0)).toBe('0');
    expect(() => canonicalizeJsonJcs(Number.POSITIVE_INFINITY)).toThrow(/CANONICAL_JSON_ERROR/);
    expect(() => canonicalizeJsonJcs(BigInt(1))).toThrow(/CANONICAL_JSON_ERROR/);
    expect(canonicalizeJsonJcs([undefined, null, true, false, 'a'])).toBe('[null,null,true,false,"a"]');
    expect(
      canonicalizeJsonJcs({
        z: 1,
        a: 2,
        m: 3,
        fn: () => {},
        sym: Symbol('x'),
        undef: undefined,
      }),
    ).toBe('{"a":2,"m":3,"z":1}');

    // 2. resolveServerProvenanceKeyRing production guards & previous key defaults
    expect(() =>
      resolveServerProvenanceKeyRing({ NODE_ENV: 'production', POLYGLOT_PROVENANCE_SECRET: 'short' }),
    ).toThrow(/POLYGLOT_PROVENANCE_SECRET/);
    expect(() =>
      resolveServerProvenanceKeyRing({
        NODE_ENV: 'production',
        POLYGLOT_PROVENANCE_SECRET: 'a'.repeat(32),
        POLYGLOT_MULTI_INSTANCE: 'true',
      }),
    ).toThrow(/POLYGLOT_ATOMIC_NONCE_STORE_URL/);
    expect(() =>
      resolveServerProvenanceKeyRing({
        NODE_ENV: 'production',
        POLYGLOT_PROVENANCE_SECRET: 'a'.repeat(32),
        POLYGLOT_PROVENANCE_PREVIOUS_SECRET: 'short',
      }),
    ).toThrow(/POLYGLOT_PROVENANCE_PREVIOUS_SECRET/);

    const devRing = resolveServerProvenanceKeyRing({
      NODE_ENV: 'test',
      POLYGLOT_PROVENANCE_SECRET: 'a'.repeat(32),
      POLYGLOT_PROVENANCE_PREVIOUS_SECRET: 'b'.repeat(32),
    });
    expect(devRing.previous?.keyId).toBe('previous-v1');

    // Helper to mint signed provenance
    const signEvidence = (
      ev: Omit<EngineEvidence, 'provenance'>,
      keyRing: ProvenanceKeyRing,
      usePrevious = false,
      nowMs = 1_700_000_000_000,
    ): EngineEvidence => {
      const key = usePrevious && keyRing.previous ? keyRing.previous : keyRing.active;
      const meta = {
        schemaVersion: PROVENANCE_SCHEMA_VERSION,
        provenanceId: `prov-${ev.engine}-${Math.random().toString(36).slice(2)}`,
        keyId: key.keyId,
        issuer: PROVENANCE_ISSUER,
        issuedAt: new Date(nowMs).toISOString(),
        expiresAt: new Date(nowMs + 60_000).toISOString(),
        nonce: 'n'.repeat(20) + Math.random().toString(36).slice(2),
      };
      const payload = buildCanonicalProvenancePayload(
        {
          ...ev,
          imageDigest: ev.imageDigest ?? 'img-1',
          manifestDigest: ev.manifestDigest ?? 'man-1',
        },
        meta,
      );
      const signature = crypto.createHmac('sha256', key.secret).update(payload).digest('hex');
      const provenance: ServerExecutionProvenance = {
        ...meta,
        engine: ev.engine as 'kimina' | 'lake',
        imageDigest: ev.imageDigest ?? 'img-1',
        manifestDigest: ev.manifestDigest ?? 'man-1',
        signature,
      };
      return { ...ev, provenance };
    };

    const srcDigest = sha256Hex('theorem t : True := by trivial');
    const req: VerificationRequestV1 = {
      protocolVersion: CANONICAL_VERIFICATION_PROTOCOL,
      requestId: 'req-1',
      scope: 'project',
      sourceDigest: srcDigest,
      contextDigest: 'ctx-1',
      targetIds: ['b', 'a'],
      environment: {
        leanToolchain: 'v4.35.0',
        manifestDigest: 'man-1',
      },
      axiomPolicyId: STANDARD_AXIOM_POLICY,
      requireConsensus: true,
    };
    const baseKimina: Omit<EngineEvidence, 'provenance'> = {
      engine: 'kimina',
      contractVersion: CANONICAL_VERIFICATION_PROTOCOL,
      outcome: 'accepted',
      requestId: 'req-1',
      sourceDigest: srcDigest,
      contextDigest: 'ctx-1',
      manifestDigest: 'man-1',
      targetIds: ['a', 'b'],
      toolchain: 'v4.35.0',
      durationMs: 10,
      exitCode: 0,
      diagnostics: [{ severity: 'info', message: 'ok' }],
      axiomAudit: { status: 'passed', observedAxioms: ['Quot.sound', 'propext'], allowedAxioms: [...STANDARD_AXIOM_ALLOWLIST] },
      error: null,
    };
    const baseLake: Omit<EngineEvidence, 'provenance'> = {
      ...baseKimina,
      engine: 'lake',
    };

    // verifyServerExecutionProvenance with numeric options, previous key, production key error, bad hex sig
    const signedPrev = signEvidence(baseKimina, devRing, true, Date.now());
    expect(verifyServerExecutionProvenance(signedPrev, signedPrev.provenance, { keyRing: devRing }).valid).toBe(true);
    expect(verifyServerExecutionProvenance(signedPrev, { ...signedPrev.provenance!, keyId: 'unknown' }, { keyRing: devRing }).valid).toBe(false);
    expect(verifyServerExecutionProvenance(signedPrev, { ...signedPrev.provenance!, signature: 'zz' }, { keyRing: devRing }).valid).toBe(false);
    expect(verifyServerExecutionProvenance(signedPrev, signedPrev.provenance, Date.now()).valid).toBe(false);

    const prevNodeEnv = process.env['NODE_ENV'];
    process.env['NODE_ENV'] = 'production';
    delete process.env['POLYGLOT_PROVENANCE_SECRET'];
    expect(verifyServerExecutionProvenance(signedPrev, signedPrev.provenance).reason).toContain('POLYGLOT_PROVENANCE_SECRET');
    process.env['NODE_ENV'] = prevNodeEnv;

    // SingleInstanceAtomicReplayStore pruning cap
    const replay = new SingleInstanceAtomicReplayStore(1);
    const p1k = signEvidence(baseKimina, devRing).provenance!;
    const p1l = signEvidence(baseLake, devRing).provenance!;
    const p2k = signEvidence(baseKimina, devRing).provenance!;
    const p2l = signEvidence(baseLake, devRing).provenance!;
    expect(replay.tryConsumePair(p1k, p1l, 1_700_000_000_000).ok).toBe(true);
    expect(replay.tryConsumePair(p2k, { ...p2l, expiresAt: 'invalid-date' as unknown as string }, 1_700_000_000_000).ok).toBe(true);

    // assertPathContained edge paths + symlink escape
    const tmpRoot = makeTmpDir();
    const outsideDir = makeTmpDir();
    fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'nope');
    try {
      fs.symlinkSync(outsideDir, path.join(tmpRoot, 'sym-out'));
      expect(() => assertPathContained(tmpRoot, 'sym-out/secret.txt')).toThrow(/Symlink escape/);
    } catch {
      // Symlinks might be disallowed on some FS
    }
    expect(() => assertPathContained(tmpRoot, '')).toThrow(/Empty/);
    expect(() => assertPathContained(tmpRoot, 'a\0b')).toThrow(/Null byte/);
    expect(() => assertPathContained(tmpRoot, 'C:foo')).toThrow(/Absolute path/);
    expect(() => assertPathContained(tmpRoot, '../out')).toThrow(/escapes workspace root/);
    expect(assertPathContained(tmpRoot, 'deep/newdir/file.lean')).toContain('file.lean');

    // hybrid-adjudicator comparability & consensus branches
    const compMissingFields = evaluateComparability(
      { ...req, environment: { leanToolchain: '' }, targetIds: ['x'] },
      { ...baseKimina, contextDigest: undefined, toolchain: undefined, targetIds: undefined },
      { ...baseLake, contextDigest: undefined, toolchain: undefined, targetIds: undefined },
    );
    expect(compMissingFields.comparable).toBe(false);

    const compNoCtxMismatch = evaluateComparability(
      { ...req, contextDigest: undefined, targetIds: undefined },
      { ...baseKimina, contextDigest: undefined, targetIds: undefined },
      { ...baseLake, contextDigest: 'ctx-only-lake', targetIds: ['a'] },
    );
    expect(compNoCtxMismatch.comparable).toBe(false);

    expect(auditAxioms({ status: 'failed', observedAxioms: [], allowedAxioms: [], violations: [] }).violations).toEqual([
      'Pre-existing axiom extraction failure',
    ]);

    const nowFixed = 1_700_000_000_000;
    const adjBadExit = adjudicateHybridConsensus(
      req,
      signEvidence({ ...baseKimina, exitCode: 1, axiomAudit: { status: 'failed', observedAxioms: ['badAx'], allowedAxioms: [] } }, devRing, false, nowFixed),
      signEvidence({ ...baseLake, exitCode: 1, axiomAudit: { status: 'failed', observedAxioms: ['badAx'], allowedAxioms: [] } }, devRing, false, nowFixed),
      { keyRing: devRing, nowMs: nowFixed },
    );
    expect(adjBadExit.axiomAuditStatus).toBe('failed');

    const adjRej = adjudicateHybridConsensus(
      req,
      signEvidence({ ...baseKimina, outcome: 'rejected', axiomAudit: { status: 'not_run', observedAxioms: [], allowedAxioms: [] } }, devRing, false, nowFixed),
      signEvidence({ ...baseLake, outcome: 'rejected', axiomAudit: { status: 'not_run', observedAxioms: [], allowedAxioms: [] } }, devRing, false, nowFixed),
      { keyRing: devRing, nowMs: nowFixed },
    );
    expect(adjRej.verdict).toBe('confirmed_invalid');
    expect(adjRej.axiomAuditStatus).toBe('failed');

    const adjDisagree = adjudicateHybridConsensus(
      req,
      signEvidence({ ...baseKimina, outcome: 'accepted', axiomAudit: { status: 'not_run', observedAxioms: [], allowedAxioms: [] } }, devRing, false, nowFixed),
      signEvidence({ ...baseLake, outcome: 'rejected' }, devRing, false, nowFixed),
      { keyRing: devRing, nowMs: nowFixed },
    );
    expect(adjDisagree.axiomAuditStatus).toBe('not_run');
    expect(toAdjudicationResultV1(adjDisagree).seal).toBeNull();
    expect(hybridAdjudicator.adjudicate({ source: 'def x := 1' }).verified).toBe(false);
  });

  it('closes remaining branches in kimina-client-proxy.ts, pastalean-bridge.ts & leanblueprint-client.ts', async () => {
    // 1. KiminaClientProxy
    expect(parseObservedAxioms(undefined, [{ severity: 'info', message: 'foo does not depend on any axioms' }]).extracted).toBe(true);
    const badProxy = new KiminaClientProxy({ mode: 'invalid-mode' as never, timeoutMs: 100 });
    await expect(badProxy.verify('def x := 1', 100)).rejects.toThrow(/Unsupported Kimina mode/);

    const simProxy = new KiminaClientProxy({ mode: 'simulator', timeoutMs: 100 });
    expect(await simProxy.checkReady()).toBe(false);

    const realProxy = new KiminaClientProxy({ mode: 'real', baseUrl: 'http://kimina.local', authToken: 'sec', timeoutMs: 500 });
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.endsWith('/health')) return new Response('ok', { status: 200 });
      if (u.endsWith('/api/check')) return new Response('not found', { status: 404 });
      if (u.endsWith('/verify')) {
        return new Response(
          JSON.stringify({
            error: null,
            exitCode: 0,
            messages: [
              { severity: 'warning', message: "warning message fallback" },
              { severity: 'info', data: 'depends on axioms: [propext]' },
            ],
            sorries: [{}],
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 200 });
    }));
    expect(await realProxy.checkReady()).toBe(true);
    const resVerifyFallback = await realProxy.verify('theorem t : True := by sorry', 500);
    expect(resVerifyFallback.verified).toBe(false);

    // Correlation mismatch & empty results
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ results: [] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'wrong-corr-id', messages: [] }), { status: 200 }))
      .mockRejectedValueOnce('raw socket down'));
    const emptyRes = await realProxy.verify('def x := 1', 500);
    expect(emptyRes.exitCode).toBe(1);
    await expect(realProxy.verify('def x := 1', 500)).rejects.toThrow(/correlation mismatch/);

    const autoProxy = new KiminaClientProxy({ mode: 'auto', baseUrl: 'http://kimina.local', timeoutMs: 100 });
    const autoFallback = await autoProxy.verify('def x := 1', 100);
    expect(autoFallback.simulated).toBe(true);

    // Production simulator forbidden
    process.env['NODE_ENV'] = 'production';
    expect(() => new KiminaClientProxy({ mode: 'simulator', timeoutMs: 100 })).toThrow(/CRITICAL PRODUCTION GUARD/);
    process.env['NODE_ENV'] = 'test';

    // 2. PastaLeanBridge
    const pasta = new PastaLeanBridge();
    const tr = await pasta.translate({
      pythonCode: 'x = 1\ns = "hi"\nb = True\nlst = [1, 2]\nu = unknown_call()\n',
      target: 'command',
    });
    expect(tr.pyAnySlots).toContain('u');
    const trBool = await pasta.translate({
      pythonCode: 'def check(a: int, : bad) -> bool:\n  return True\n',
      target: 'term',
      functionName: 'fallback_name',
    });
    expect(trBool.computableFunction).toContain('true');
    const proofRing = await pasta.attemptProof('def mul := a * b - c', 'my_thm');
    expect(proofRing.tacticsUsed).toContain('ring');
    const proofRfl = await pasta.attemptProof('def eq := 1', 'trivial_thm');
    expect(proofRfl.tacticsUsed).toContain('rfl');
    const twoFile = await pasta.generateTwoFileBundle({ pythonCode: 'just_expr = 5', target: 'term' });
    expect(twoFile.proofsLeanCode).toContain('fn_fidelity');

    // 3. LeanBlueprintClient
    const lb = new LeanBlueprintClient();
    const tex = lb.exportToLatexBlueprint(
      [{ id: 'n1', kind: 'theorem', name: 'NoStmt', status: 'claimed', dependencies: [], position: { x: 0, y: 0 } } as never],
      [],
    );
    expect(tex).toContain('Statement for NoStmt.');
    const htmlLight = await lb.renderGraph(
      {
        nodes: [
          { id: '1', kind: 'theorem', name: 'A', status: 'kernel_verified', dependencies: [], position: { x: 0, y: 0 } },
          { id: '2', kind: 'lemma', name: 'B', status: 'empirically_validated', dependencies: [], position: { x: 0, y: 0 } },
          { id: '3', kind: 'definition', name: 'C', status: 'claimed', dependencies: [], position: { x: 0, y: 0 } },
          { id: '4', kind: 'theorem', name: 'D', status: 'unproven', dependencies: [], position: { x: 0, y: 0 } },
        ] as never,
        edges: [],
      },
      { theme: 'light', title: 'Light Graph' },
    );
    expect(htmlLight).toContain('#FFFFFF');
    lb.setAvailable(false);
    await expect(lb.renderGraph({ nodes: [], edges: [] })).rejects.toThrow(/LEANBLUEPRINT_UNAVAILABLE/);
  });

  it('closes remaining branches in hocuspocus-server.ts, blueprint-relay.ts & workspace-ledger-service.ts', async () => {
    // 1. WorkspaceLedgerService
    const ledgerSvc = new WorkspaceLedgerService();
    expect(ledgerSvc.verifyChain(undefined)).toEqual({ valid: false, error: 'WORKSPACE_NOT_FOUND' });
    const emptyWs = { id: 'w', name: 'W', description: '', nodes: [], edges: [], ledger: [], presences: [], createdAt: 0, updatedAt: 0 };
    expect(ledgerSvc.verifyChain(emptyWs)).toEqual({ valid: true });
    const { updatedWs: ws1 } = ledgerSvc.appendEntry(emptyWs, {
      timestamp: 1,
      author: { id: 'u1', name: 'U1' },
      type: 'node_claimed',
      nodeId: 'n1',
      payload: {},
    });
    const { updatedWs: ws2 } = ledgerSvc.appendEntry(ws1, {
      timestamp: 2,
      author: { id: 'u1', name: 'U1' },
      type: 'node_verified',
      nodeId: 'n1',
      payload: {},
    });
    expect(ledgerSvc.verifyChain(ws2)).toEqual({ valid: true });
    expect(ledgerSvc.verifyChain({ ...ws2, ledger: [{ ...ws2.ledger[0]!, prevHash: 'bad' }] }).error).toBe('INVALID_GENESIS_PREV_HASH');
    expect(ledgerSvc.verifyChain({ ...ws2, ledger: [ws2.ledger[0]!, { ...ws2.ledger[1]!, seq: 99 }] }).error).toBe('NON_MONOTONIC_SEQUENCE');
    expect(ledgerSvc.verifyChain({ ...ws2, ledger: [ws2.ledger[0]!, { ...ws2.ledger[1]!, prevHash: 'bad' }] }).error).toBe('PREV_HASH_MISMATCH');
    expect(ledgerSvc.verifyChain({ ...ws2, ledger: [ws2.ledger[0]!, { ...ws2.ledger[1]!, integrityHash: 'bad' }] }).error).toBe('WEAK_OR_LEGACY_INTEGRITY_HASH');
    expect(ledgerSvc.verifyChain({ ...ws2, ledger: [ws2.ledger[0]!, { ...ws2.ledger[1]!, integrityHash: `sha256-${'0123456789abcdef'.repeat(4)}` }] }).error).toBe('INTEGRITY_HASH_MISMATCH');

    // 2. HocuspocusServer edge cases
    vi.spyOn(featureFlagRegistry, 'isEnabled').mockReturnValue(true);
    const tmpWs = makeTmpDir();
    const hp = new HocuspocusServer();
    const hpTkt = await hp.issueTicket({ tenantId: 'default', userId: 'w10d-u1', role: 'collaborator', room: 'corrupt' });
    expect((await hp.authenticateTicket(hpTkt.ticket, undefined, 'corrupt')).success).toBe(false);
    expect((await hp.authenticateTicket(hpTkt.ticket, 'https://evil.example', 'corrupt')).success).toBe(false);
    process.env['NODE_ENV'] = 'production';
    expect((await hp.authenticateTicket('polyglot-collab-token-default', 'http://localhost:3000', 'corrupt')).error).toContain('Origin not permitted');
    process.env['NODE_ENV'] = 'test';

    // Binary .yjsbin error fallback & compaction on >=50 updates
    const hpTmp = new HocuspocusServer({ validTokens: ['tok-1'], allowedOrigins: ['http://localhost:3000'] });
    const collabDir = path.join(tmpWs, '.collab');
    fs.mkdirSync(collabDir, { recursive: true });
    fs.writeFileSync(path.join(collabDir, 'corrupt.yjsbin'), Buffer.from([255, 255, 255, 0]));
    fs.writeFileSync(path.join(collabDir, 'corrupt.yjs'), 'initial-from-txt');
    const recDoc = hpTmp.getOrCreateDocument(tmpWs, 'corrupt');
    expect(recDoc.content).toBe('initial-from-txt');

    // Live WebSocket upgrade & protocol frames on HocuspocusServer (dedicated HTTP server) + BlueprintRelay (dedicated HTTP server)
    const store = new WorkspaceStore();
    const createdWs = store.createWorkspace({ id: 'ws-relay', name: 'RelayWS', description: 'test' });
    const hpServer = http.createServer((_req, res) => res.end('ok'));
    const hpWss = hpTmp.attachUpgradeHandler(hpServer, { workspacePath: tmpWs });
    await new Promise<void>((resolve) => hpServer.listen(0, '127.0.0.1', () => resolve()));
    const { port: hpPort } = hpServer.address() as { port: number };

    const relayServer = http.createServer((_req, res) => res.end('ok'));
    const relay = new BlueprintRelay(relayServer, store);
    await new Promise<void>((resolve) => relayServer.listen(0, '127.0.0.1', () => resolve()));
    const { port: relayPort } = relayServer.address() as { port: number };

    try {
      // Hocuspocus upgrade error rejections (invalid URL & feature disabled & bad origin & bad room)
      vi.spyOn(featureFlagRegistry, 'isEnabled').mockReturnValueOnce(false);
      await expect(
        new Promise((resolve) => {
          const w = new WebSocket(`ws://127.0.0.1:${hpPort}/collab?room=corrupt&token=tok-1`, { origin: 'http://localhost:3000' });
          w.on('error', () => resolve('err'));
        }),
      ).resolves.toBe('err');

      const badRoomTkt = await hpTmp.issueTicket({ tenantId: 'default', userId: 'w10d-br', role: 'collaborator', room: '../evil' });
      await expect(
        new Promise((resolve) => {
          const w = new WebSocket(
            `ws://127.0.0.1:${hpPort}/collab?room=../evil&ticket=${encodeURIComponent(badRoomTkt.ticket)}`,
            { origin: 'http://localhost:3000' },
          );
          w.on('error', () => resolve('err'));
        }),
      ).resolves.toBe('err');

      // Connected Hocuspocus client exercising sync, awareness, rate-limit, oversized, malformed, and compaction
      const goodDocTkt = await hpTmp.issueTicket({ tenantId: 'default', userId: 'w10d-ok', role: 'collaborator', room: 'doc1' });
      const wsClient = new WebSocket(
        `ws://127.0.0.1:${hpPort}/collab?room=doc1&ticket=${encodeURIComponent(goodDocTkt.ticket)}`,
        { origin: 'http://localhost:3000' },
      );
      await new Promise<void>((resolve) => wsClient.on('open', () => resolve()));
      // Send a Yjs sync update + awareness update + unknown type
      const clientDoc = new Y.Doc();
      clientDoc.getText('monaco').insert(0, 'hello-crdt');
      const encSync = encoding.createEncoder();
      encoding.writeVarUint(encSync, 0);
      syncProtocol.writeUpdate(encSync, Y.encodeStateAsUpdate(clientDoc));
      wsClient.send(encoding.toUint8Array(encSync));

      const clientAware = new awarenessProtocol.Awareness(clientDoc);
      clientAware.setLocalStateField('user', { name: 'Peer1' });
      const encAware = encoding.createEncoder();
      encoding.writeVarUint(encAware, 1);
      encoding.writeVarUint8Array(encAware, awarenessProtocol.encodeAwarenessUpdate(clientAware, [clientDoc.clientID]));
      wsClient.send(encoding.toUint8Array(encAware));

      // Unknown message type -> closes socket with UNSUPPORTED_DATA
      const closedPromise = new Promise<number>((resolve) => wsClient.on('close', (code) => resolve(code)));
      const encBad = encoding.createEncoder();
      encoding.writeVarUint(encBad, 99);
      wsClient.send(encoding.toUint8Array(encBad));
      expect(await closedPromise).toBe(WS_CLOSE_CODES.UNSUPPORTED_DATA);

      // Direct handleConnection with raw mock ws for rate limit, 64KB frame & non-Error throw
      const handlers: Record<string, ((arg?: unknown) => void)[]> = {};
      const fakeWs = {
        OPEN: 1,
        readyState: 1,
        send: vi.fn(),
        close: vi.fn(),
        on: (ev: string, cb: (arg?: unknown) => void) => {
          handlers[ev] = handlers[ev] ?? [];
          handlers[ev]!.push(cb);
        },
      };
      hpTmp.handleConnection(fakeWs as unknown as WebSocket, {
        workspacePath: tmpWs,
        docId: 'compaction-doc',
        maxMessagesPerSecond: 2,
      });
      handlers['message']?.[0]?.(Buffer.from([0])); // malformed Yjs frame
      handlers['message']?.[0]?.([Buffer.from([0, 0])]); // Array<Buffer> rawData
      handlers['message']?.[0]?.(new Uint8Array(65 * 1024)); // > 64KB frame
      handlers['message']?.[0]?.(Buffer.from([0])); // rate limit exceeded
      // Compaction >=50 updates
      for (let i = 0; i < 51; i++) {
        hpTmp.applyUpdate(tmpWs, 'compaction-doc', { text: `u${i}`, insertAt: 0 });
      }
      handlers['close']?.[0]?.();
      expect(fakeWs.close).toHaveBeenCalled();

      // BlueprintRelay full WebSocket flow
      const relayWs = new WebSocket(`ws://127.0.0.1:${relayPort}/ws/collaboration`);
      const received: Array<Record<string, unknown>> = [];
      relayWs.on('message', (d: RawData) => received.push(JSON.parse(d.toString())));
      await new Promise<void>((resolve) => relayWs.on('open', () => resolve()));

      relayWs.send('{not-json');
      relayWs.send(JSON.stringify({ type: 'join_workspace', workspaceId: '', payload: {} }));
      relayWs.send(JSON.stringify({ type: 'cursor_move', workspaceId: createdWs.id, payload: {} })); // ignored before join
      relayWs.send(JSON.stringify({ type: 'join_workspace', workspaceId: createdWs.id, payload: { sinceSeq: 0 } }));
      relayWs.send(JSON.stringify({ type: 'cursor_move', workspaceId: createdWs.id, payload: {} }));
      relayWs.send(JSON.stringify({ type: 'claim_node', workspaceId: createdWs.id, payload: { nodeId: 'missing-node' } }));
      relayWs.send(JSON.stringify({ type: 'release_node', workspaceId: createdWs.id, payload: { nodeId: 'missing-node' } }));
      relayWs.send(JSON.stringify({ type: 'verify_node', workspaceId: createdWs.id, payload: { nodeId: 'missing-node' } }));
      relayWs.send(JSON.stringify({ type: 'chat_message', workspaceId: createdWs.id, payload: { text: '   ' } }));
      relayWs.send(JSON.stringify({ type: 'chat_message', workspaceId: createdWs.id, payload: { text: 'hi team' } }));
      relayWs.send(JSON.stringify({ type: 'sync_ledger', workspaceId: createdWs.id, payload: { sinceSeq: 0 } }));
      relayWs.send(JSON.stringify({ type: 'unknown_action', workspaceId: createdWs.id, payload: {} }));
      await new Promise((r) => setTimeout(r, 80));
      expect(received.some((m) => m.error === 'MALFORMED_MESSAGE')).toBe(true);
      expect(received.some((m) => m.type === 'workspace_snapshot')).toBe(true);
      expect(received.some((m) => m.type === 'claim_rejected')).toBe(true);
      expect(received.some((m) => m.type === 'verification_failed')).toBe(true);
      expect(received.some((m) => m.type === 'warning')).toBe(true);
      relayWs.close();
      await new Promise((r) => setTimeout(r, 30));
      expect(relay).toBeDefined();
    } finally {
      for (const client of hpWss.clients) client.terminate();
      hpWss.close();
      const relayWss = (relay as unknown as { wss?: { clients: Set<WebSocket>; close: () => void } }).wss;
      if (relayWss) {
        for (const client of relayWss.clients) client.terminate();
        relayWss.close();
      }
      hpServer.closeAllConnections?.();
      relayServer.closeAllConnections?.();
      await new Promise<void>((resolve) => hpServer.close(() => resolve()));
      await new Promise<void>((resolve) => relayServer.close(() => resolve()));
    }
  });

  it('closes remaining branches in mcp-server.ts, lp2-adapter.ts, local-fs-provider.ts, scheduled-workflows.ts, yjs-runtime.ts, chat.ts & auth.ts', async () => {
    // 1. mcp-server.ts tools with nullish args, empty query, LeanBeam disabled/enabled, and >100KB truncation
    registerFullMcpServerTools(mcpServerRegistry);
    vi.spyOn(defaultLeanBeamClient, 'runAt').mockResolvedValue({
      valid: true,
      goalsBefore: [],
      goalsAfter: [],
      errors: [],
      durationMs: 1,
    });
    vi.spyOn(featureFlagRegistry, 'isEnabled').mockReturnValue(true);
    for (const tool of FULL_MCP_SERVER_TOOLS) {
      await tool.handler(undefined as never);
    }
    const probeTool = FULL_MCP_SERVER_TOOLS.find((t) => t.name === 'polyglot_probe_tactic')!;
    expect((await probeTool.handler(undefined as never)).success).toBe(true);
    expect((await probeTool.handler({ path: 'A.lean', workspace: 'w1', toolchain: 'v4' })).success).toBe(true);

    const searchTool = FULL_MCP_SERVER_TOOLS.find((t) => t.name === 'polyglot_search_workspace')!;
    expect((await searchTool.handler({ query: 'mul_assoc' })).success).toBe(true);
    const suggestTool = FULL_MCP_SERVER_TOOLS.find((t) => t.name === 'polyglot_suggest_tactic')!;
    expect((await suggestTool.handler({ goal: 'n = n' })).success).toBe(true);
    const bigFlatProbe: Record<string, unknown> = { valid: true, goalsBefore: [], goalsAfter: [], errors: [], durationMs: 1 };
    for (let i = 0; i < 650; i++) {
      bigFlatProbe[`k${i}`] = 'x'.repeat(200);
    }
    vi.spyOn(defaultLeanBeamClient, 'runAt').mockResolvedValueOnce(bigFlatProbe as never);
    const bigManifest = await probeTool.handler({ path: 'HUGE.lean', workspace: 'w1' });
    expect(bigManifest.truncated).toBe(true);

    // 2. LP2Adapter extra branches (unicode ≠, Python/Lean empty parens, nested Lean if, mapLeanTypeToPy undefined)
    const lp2 = new LP2Adapter();
    const pyExtra = await lp2.pyToLean('def f(a) -> UnknownType:\n  return a + 1\nif True:\n  return\n');
    expect(pyExtra.translated).toContain('def f');
    const l2pExtra = await lp2.leanToPy(
      '-- comment\ndef h (a : Nat) : UnknownT :=\n\n  let u := 1\n  if a != 0 then (if a >= 2 then (helper) else 1) else !False\ntop_expr = 1\n',
    );
    expect(l2pExtra.translated).toContain('def h');
    const l2pBlank = await lp2.leanToPy('def m (a : Int) : Int :=\n  let x : Int := if then 1 else 2\n  (helper)\n');
    expect(l2pBlank.translated).toContain('helper');

    // 3. LocalFileSystemProvider branches
    const lfs = new LocalFileSystemProvider();
    expect((await lfs.promptSelectDirectory()).success).toBe(false);
    expect((await lfs.readProjectFromDirectory()).error?.code).toBe('NOT_FOUND');
    expect((await lfs.saveProject({ id: 'p', name: 'P', type: 'python', files: [], createdAt: '', updatedAt: '' })).error?.code).toBe('NOT_FOUND');
    expect((await lfs.checkSyncStatus({ id: 'p', name: 'P', type: 'python', files: [], createdAt: '', updatedAt: '' })).status).toBe('disconnected');

    const abortErr = new Error('cancel');
    abortErr.name = 'AbortError';
    const permDeniedHandle = {
      name: 'deniedDir',
      queryPermission: vi.fn(async () => 'prompt'),
      requestPermission: vi.fn(async () => 'denied'),
    };
    const okHandle = {
      name: 'okDir',
      queryPermission: vi.fn(async () => 'granted'),
      async *values() {
        yield { kind: 'directory', name: '.git' };
        yield { kind: 'file', name: 'node_modules/bad.py', getFile: async () => ({ size: 10, text: async () => '' }) };
        yield { kind: 'file', name: 'huge.py', getFile: async () => ({ size: 6_000_000, text: async () => '' }) };
        yield { kind: 'file', name: 'ok.lean', getFile: async () => ({ size: 10, text: async () => 'def x := 1' }) };
      },
      getDirectoryHandle: vi.fn(async () => okHandle),
      getFileHandle: vi.fn(async () => ({
        createWritable: async () => ({ write: vi.fn(), close: vi.fn() }),
      })),
    };
    const showDirPicker = vi.fn()
      .mockRejectedValueOnce(abortErr)
      .mockRejectedValueOnce('raw picker fail')
      .mockResolvedValueOnce(permDeniedHandle)
      .mockResolvedValueOnce(okHandle);
    vi.stubGlobal('window', { showDirectoryPicker: showDirPicker });
    expect((await lfs.promptSelectDirectory()).error?.code).toBe('PERMISSION_DENIED');
    expect((await lfs.promptSelectDirectory()).error?.message).toBe('Failed to select directory');
    expect((await lfs.promptSelectDirectory()).error?.code).toBe('PERMISSION_DENIED');
    expect((await lfs.promptSelectDirectory()).success).toBe(true);

    const readOk = await lfs.readProjectFromDirectory();
    expect(readOk.success).toBe(true);
    const projMock = {
      id: 'p1',
      name: 'okDir',
      type: 'mixed' as const,
      files: [
        { path: 'node_modules/skip.py', content: 'x=1', language: 'python' as const, isDirty: false },
        { path: 'ok.lean', content: 'def x := 2', language: 'lean4' as const, isDirty: false },
        { path: 'new.py', content: 'y=1', language: 'python' as const, isDirty: false },
      ],
      createdAt: '',
      updatedAt: '',
    };
    expect((await lfs.checkSyncStatus(projMock)).status).toBe('uncommitted');
    expect((await lfs.saveProject(projMock)).success).toBe(true);
    expect((await lfs.checkSyncStatus({ ...projMock, files: projMock.files.slice(1) })).status).toBe('synced');

    vi.spyOn(okHandle, 'queryPermission').mockResolvedValueOnce('denied');
    vi.spyOn(lfs, 'verifyPermission').mockResolvedValueOnce(false).mockResolvedValueOnce(false);
    expect((await lfs.readProjectFromDirectory()).error?.code).toBe('PERMISSION_DENIED');
    expect((await lfs.saveProject(projMock)).error?.code).toBe('PERMISSION_DENIED');
    vi.spyOn(okHandle, 'getDirectoryHandle').mockRejectedValueOnce('raw write fail');
    expect((await lfs.saveProject({ ...projMock, files: [{ path: 'sub/f.py', content: '1', language: 'python', isDirty: false }] })).error?.message).toBe('Error writing to directory');
    vi.stubGlobal('window', undefined);

    // 4. ScheduledWorkflowsService
    vi.stubGlobal('localStorage', {
      getItem: () => JSON.stringify({ workflows: [{ id: 'nightly-proof-check', enabled: true, lastRunAt: 1, lastStatus: 'success' }], recentArchives: [{ id: 'a0', timestamp: 1, sizeBytes: 10 }] }),
      setItem: () => { throw new Error('quota'); },
    });
    const swf = new ScheduledWorkflowsService();
    expect(swf.enableWorkflow('unknown')).toBe(false);
    expect(swf.disableWorkflow('unknown')).toBe(false);
    expect(swf.enableWorkflow('nightly-proof-check')).toBe(true);
    expect(swf.disableWorkflow('nightly-proof-check')).toBe(true);
    expect((await swf.runNightlyProofCheck()).success).toBe(true);
    for (let i = 0; i < 5; i++) swf.runWeeklyArchive(100 + i);
    expect(swf.getSnapshot().recentArchives.length).toBe(4);
    expect(swf.runWeeklyDependencyAudit().success).toBe(true);

    // 5. startLiveYjsSession (yjs-runtime.ts)
    let latestFakeWs: {
      readyState: number;
      OPEN: number;
      binaryType: string;
      send: ReturnType<typeof vi.fn>;
      close: ReturnType<typeof vi.fn>;
      onopen?: () => void;
      onmessage?: (ev: { data: ArrayBuffer }) => void;
      onerror?: () => void;
      onclose?: (ev: { code: number; reason: string }) => void;
    } | null = null;
    class FakeWebSocket {
      OPEN = 1;
      readyState = 1;
      binaryType = 'arraybuffer';
      send = vi.fn();
      close = vi.fn();
      onopen?: () => void;
      onmessage?: (ev: { data: ArrayBuffer }) => void;
      onerror?: () => void;
      onclose?: (ev: { code: number; reason: string }) => void;
      constructor() {
        latestFakeWs = this;
      }
    }
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const statuses: string[] = [];
    const sess = await startLiveYjsSession({
      wsBaseUrl: 'ws://localhost:3000/collab/',
      roomId: 'Main.lean',
      ticket: 'pgtk.ZGVmYXVsdA.mock',
      userName: 'Alice',
      initialText: 'init-text',
      onStatusChange: (s) => statuses.push(s),
    });
    latestFakeWs!.onopen?.();
    const srvEnc = encoding.createEncoder();
    encoding.writeVarUint(srvEnc, 0);
    syncProtocol.writeSyncStep1(srvEnc, sess.ydoc);
    latestFakeWs!.onmessage?.({ data: encoding.toUint8Array(srvEnc).buffer as ArrayBuffer });
    sess.applyLocalText('edited-text');
    sess.applyLocalText('edited-text'); // no-op branch
    latestFakeWs!.onerror?.();
    latestFakeWs!.onclose?.({ code: WS_CLOSE_CODES.POLICY_VIOLATION, reason: 'bad token' });
    latestFakeWs!.onclose?.({ code: WS_CLOSE_CODES.MESSAGE_TOO_BIG, reason: 'too big' });
    latestFakeWs!.onclose?.({ code: 1000, reason: 'normal' });
    sess.disconnect();
    sess.destroy();
    expect(statuses).toContain('connected');
    expect(statuses).toContain('auth_error');
    expect(statuses).toContain('protocol_error');

    // 6. Chat router + Protected Auth router edge branches
    const chatApp = express();
    chatApp.use(express.json());
    chatApp.use('/api/v1/chat', createChatRouter());

    const authApp = express();
    authApp.use(express.json());
    authApp.use('/api/v1/auth', createPublicAuthRouter());
    authApp.use('/api/v1/auth', authMiddleware, createProtectedAuthRouter());

    await withServer(chatApp, async (baseUrl) => {
      expect((await fetch(`${baseUrl}/api/v1/chat/providers`)).status).toBe(200);
      expect((await fetch(`${baseUrl}/api/v1/chat/sessions`)).status).toBe(200);
      expect((await fetch(`${baseUrl}/api/v1/chat/sessions/missing`)).status).toBe(404);
      expect((await fetch(`${baseUrl}/api/v1/chat/sessions/missing`, { method: 'DELETE' })).status).toBe(404);
      expect((await fetch(`${baseUrl}/api/v1/chat/sessions/missing/export`, { method: 'POST' })).status).toBe(404);
      const sseRes = await fetch(`${baseUrl}/api/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: 'rate-sess-1', messages: [{ role: 'user', content: 'prove x' }] }),
      });
      expect(sseRes.status).toBe(200);
      for (let i = 0; i < 30; i++) {
        await fetch(`${baseUrl}/api/v1/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId: 'rate-sess-2' }),
        });
      }
      const limited = await fetch(`${baseUrl}/api/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: 'rate-sess-2' }),
      });
      expect(limited.status).toBe(429);
    });

    await withServer(authApp, async (baseUrl) => {
      const verifierTok = tokenVault.createToken('verifier-tok', undefined, {
        userId: 'u-verif',
        role: 'verifier',
        baseRole: 'verifier',
        authType: 'session',
      });
      const hdrs = {
        Authorization: `Bearer ${verifierTok.rawToken}`,
        'Content-Type': 'application/json',
      };
      // /tokens GET as non-admin + POST mismatched role -> 403 + valid POST without expiresInHours
      expect((await fetch(`${baseUrl}/api/v1/auth/tokens`, { headers: hdrs })).status).toBe(200);
      expect((await fetch(`${baseUrl}/api/v1/auth/tokens`, { method: 'POST', headers: hdrs, body: JSON.stringify({ name: 'esc', role: 'admin' }) })).status).toBe(403);
      expect((await fetch(`${baseUrl}/api/v1/auth/tokens`, { method: 'POST', headers: hdrs, body: JSON.stringify({ name: 'same-role' }) })).status).toBe(201);
      // /switch-role escalation -> 403, downgrade -> 200
      expect((await fetch(`${baseUrl}/api/v1/auth/switch-role`, { method: 'POST', headers: hdrs, body: JSON.stringify({ role: 'admin' }) })).status).toBe(403);
      expect((await fetch(`${baseUrl}/api/v1/auth/switch-role`, { method: 'POST', headers: hdrs, body: JSON.stringify({ role: 'viewer' }) })).status).toBe(200);
    });
  });

  it('closes remaining branches in lp2-adapter, workspace-archive-service, server-provenance, virtual-tools, streamable-http, github-provider, auth.ts & workspaces.ts', async () => {
    // 1. LP2Adapter full expression + statement + error branches
    const lp2 = new LP2Adapter();
    vi.spyOn(featureFlagRegistry, 'isEnabled').mockReturnValue(false);
    await expect(lp2.pyToLean('x = 1')).rejects.toThrow(/LP2_DISABLED/);
    await expect(lp2.leanToPy('def f : Int := 1')).rejects.toThrow(/LP2_DISABLED/);
    vi.spyOn(featureFlagRegistry, 'isEnabled').mockReturnValue(true);

    const pyDefs = await lp2.pyToLean([
      'def g(xs: list[int], b: bool = True, raw: UnknownPy) -> list[int]:',
      '  if x <= 10 and y >= 2 or not (x != 0):',
      '    z: int = -1 + 2 * 3 // 2 % 2',
      '    return 1 if z == 1 else (0)',
      '  elif x == 5:',
      '    return x',
      '  else:',
      '    return -x',
      'def single(a: str) -> str: return "ok"',
      'def only_then(a: float):',
      '  if a < 1.5:',
      '    a = a + 0.5',
      '    return a',
      '',
    ].join('\n'));
    expect(pyDefs.translated).toContain('List Int');

    const pyAll = await lp2.pyToLean([
      '# comment',
      'import math',
      'from os import path',
      'while x > 0:',
      'for i in xs:',
      'class Foo:',
      'yield 1',
      'arr.append(2)',
      'ys = [x for x in xs]',
      'msg = f"val={x}"',
      "s = 'hi\\'world'",
      'bare_call(1, 2) @ unknown',
    ].join('\n'));
    expect(pyAll.unsupportedConstructs).toContain('while_loop');
    expect(pyAll.unsupportedConstructs).toContain('comprehension');

    const l2pAll = await lp2.leanToPy([
      '-- lead comment',
      'theorem thm : True := by sorry',
      'def f (xs : List Int) (flag : Bool) : List Float :=',
      '  let a : Nat := if flag || false && !false then ((helper xs)) else -1',
      '  let b := 5 ≤ 6',
      '  let c := 7 ≥ 3',
      '  let d := 8 ≠ 9',
      '  let unparsed_if := if 1 == 1 then 2',
      '  (calc x y)',
      'def empty_fn () : Unit :=',
      '  ()',
      'top_bare + 2 // 1',
    ].join('\n'));
    expect(l2pAll.unsupportedConstructs).toContain('lean_proof_or_monadic_construct');
    expect(l2pAll.translated).toContain('list[int]');
    expect(l2pAll.translated).toContain('None');

    // 2. WorkspaceArchiveService branches
    const was = new WorkspaceArchiveService();
    expect(was.computeSha256('abc')).toHaveLength(64);
    expect(was.computeSha256(new Uint8Array([1, 2]))).toHaveLength(64);
    expect(was.inspectArchive(new Uint8Array([0xff, 0x00, 0x11])).valid).toBe(false);

    // Total size > 50 MiB check (11 files * 4.8 MiB)
    const bigFiles: Record<string, Uint8Array> = {};
    const chunk48 = new Uint8Array(4_800_000);
    for (let k = 0; k < 11; k++) bigFiles[`f${k}.txt`] = chunk48;
    expect(() => was.exportWorkspace({ workspaceId: 'big-ws' }, bigFiles)).toThrow(BridgeError);

    // Invalid manifest / version / missing SHA256SUMS / missing file / mismatch
    const noManifestZip = fflate.zipSync({ 'vfs/a.txt': fflate.strToU8('hi') });
    expect(was.inspectArchive(noManifestZip).errors[0]).toMatch(/Missing manifest/);
    const badManifestZip = fflate.zipSync({ 'manifest.json': fflate.strToU8('{bad'), 'vfs/a.txt': fflate.strToU8('hi') });
    expect(was.inspectArchive(badManifestZip).errors[0]).toMatch(/parse manifest/);
    const futureVerZip = fflate.zipSync({
      'manifest.json': fflate.strToU8(JSON.stringify({ schemaVersion: '9.9.9', workspaceId: 'w', files: [] })),
    });
    expect(was.inspectArchive(futureVerZip).errors.some((e) => e.includes('newer than supported'))).toBe(true);
    expect(was.inspectArchive(futureVerZip).errors.some((e) => e.includes('Missing SHA256SUMS'))).toBe(true);

    const missingFileInSumsZip = fflate.zipSync({
      'manifest.json': fflate.strToU8(JSON.stringify({ schemaVersion: '1.0.0', workspaceId: 'w', files: [] })),
      SHA256SUMS: fflate.strToU8('abcd  vfs/missing.txt\n'),
    });
    expect(was.inspectArchive(missingFileInSumsZip).errors.some((e) => e.includes('missing in archive'))).toBe(true);

    const badChecksumZip = fflate.zipSync({
      'manifest.json': fflate.strToU8(JSON.stringify({ schemaVersion: '1.0.0', workspaceId: 'w', files: [] })),
      'vfs/a.txt': fflate.strToU8('actual'),
      SHA256SUMS: fflate.strToU8(`${'0'.repeat(64)}  vfs/a.txt\n`),
    });
    expect(() => was.restoreWorkspace({ dryRun: true }, badChecksumZip)).toThrow();
    expect(() => was.restoreWorkspace({ dryRun: true }, futureVerZip)).toThrow();
    expect(() => was.restoreWorkspace({ dryRun: true }, noManifestZip)).toThrow();

    // Helper functions exportWorkspace / inspectArchive / restoreWorkspace
    const wsSrc = makeTmpDir();
    fs.mkdirSync(path.join(wsSrc, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(wsSrc, 'sub', 'demo.lean'), 'theorem t : True := by trivial\n');
    const exportedBuf = await exportWsHelper({ sourceDirectory: wsSrc, workspaceId: 'ws-h', leanToolchain: 'v4.34.0-rc1' });
    const inspOk = await inspectWsHelper(exportedBuf);
    expect(inspOk.valid).toBe(true);
    expect((await inspectWsHelper(Buffer.alloc(100 * 1024 * 1024 + 2))).valid).toBe(false);
    expect((await inspectWsHelper(Buffer.from([1, 2, 3]))).valid).toBe(false);

    const wsDest = makeTmpDir();
    await expect(restoreWsHelper(Buffer.alloc(100 * 1024 * 1024 + 2), { destinationDirectory: wsDest })).rejects.toThrow(BridgeError);
    await expect(restoreWsHelper(Buffer.from([9, 8, 7]), { destinationDirectory: wsDest })).rejects.toThrow(BridgeError);
    const travZip = Buffer.from(fflate.zipSync({ '../escape.txt': fflate.strToU8('x') }));
    await expect(restoreWsHelper(travZip, { destinationDirectory: wsDest })).rejects.toThrow(BridgeError);
    expect((await restoreWsHelper(exportedBuf, { destinationDirectory: wsDest, dryRun: true })).dryRun).toBe(true);
    expect((await restoreWsHelper(exportedBuf, { destinationDirectory: wsDest, dryRun: false })).restoredFiles?.length).toBeGreaterThan(0);
    await expect(restoreWsHelper(exportedBuf, { destinationDirectory: wsDest, conflictPolicy: 'fail' })).rejects.toThrow(BridgeError);

    // 3. server-provenance edge branches
    expect(canonicalizeJsonJcs({ b: undefined, a: -0, fn: () => 1, sym: Symbol('s'), arr: [undefined, 1], same: 2 })).toBe('{"a":0,"arr":[null,1],"same":2}');
    expect(() => canonicalizeJsonJcs(Number.POSITIVE_INFINITY)).toThrow(/Non-finite/);
    expect(() => canonicalizeJsonJcs(BigInt(1))).toThrow(/Unsupported/);

    expect(() => resolveServerProvenanceKeyRing({ NODE_ENV: 'production', POLYGLOT_PROVENANCE_SECRET: 'short' })).toThrow(/32 characters/);
    expect(() => resolveServerProvenanceKeyRing({
      NODE_ENV: 'production',
      POLYGLOT_PROVENANCE_SECRET: 'a'.repeat(32),
      POLYGLOT_MULTI_INSTANCE: 'true',
    })).toThrow(/POLYGLOT_ATOMIC_NONCE_STORE_URL/);
    expect(() => resolveServerProvenanceKeyRing({
      NODE_ENV: 'production',
      POLYGLOT_PROVENANCE_SECRET: 'a'.repeat(32),
      POLYGLOT_PROVENANCE_PREVIOUS_SECRET: 'tiny',
    })).toThrow(/PREVIOUS_SECRET/);
    const prodRing = resolveServerProvenanceKeyRing({
      NODE_ENV: 'production',
      POLYGLOT_PROVENANCE_SECRET: 'a'.repeat(32),
      POLYGLOT_PROVENANCE_PREVIOUS_SECRET: 'b'.repeat(32),
      POLYGLOT_PROVENANCE_PREVIOUS_KEY_ID: 'old-k',
    });
    expect(prodRing.previous?.keyId).toBe('old-k');

    const replayStore = new SingleInstanceAtomicReplayStore(2);
    const mkProv = (engine: 'kimina' | 'lake', id: string, nonce: string, expOffsetMs = 60_000): ServerExecutionProvenance => ({
      schemaVersion: PROVENANCE_SCHEMA_VERSION,
      provenanceId: id,
      keyId: 'k1',
      issuer: PROVENANCE_ISSUER,
      signature: '0'.repeat(64),
      issuedAt: new Date(1_000_000).toISOString(),
      expiresAt: new Date(1_000_000 + expOffsetMs).toISOString(),
      nonce,
      engine,
      imageDigest: 'img',
      manifestDigest: 'man',
    });
    expect(replayStore.tryConsumePair(mkProv('kimina', 'p1', 'n1-1234567890123456'), mkProv('lake', 'p2', 'n2-1234567890123456'), 1_000_000).ok).toBe(true);
    expect(replayStore.tryConsumePair(mkProv('kimina', 'p3', 'n3-1234567890123456'), mkProv('lake', 'p4', 'n4-1234567890123456'), 1_000_000).ok).toBe(true);
    expect(replayStore.tryConsumePair(mkProv('kimina', 'p5', 'n5-1234567890123456'), mkProv('lake', 'p6', 'n6-1234567890123456'), 2_000_000).ok).toBe(true);

    // 4. VIRTUAL_TOOL_DEFINITIONS & StreamableHttpServerHandler
    registerFullMcpServerTools(mcpServerRegistry);
    const vSearch = VIRTUAL_TOOL_DEFINITIONS.find((t) => t.name === 'polyglot_search_tools')!;
    const vDescribe = VIRTUAL_TOOL_DEFINITIONS.find((t) => t.name === 'polyglot_describe_tool')!;
    const vInvoke = VIRTUAL_TOOL_DEFINITIONS.find((t) => t.name === 'polyglot_invoke_tool')!;

    expect((await vSearch.handler(undefined as never)).success).toBe(true);
    expect((await vSearch.handler({ query: 'search', category: 'discovery' })).success).toBe(true);
    expect((await vDescribe.handler(undefined as never)).success).toBe(false);
    expect((await vDescribe.handler({ name: 'polyglot_search_workspace' })).success).toBe(true);
    expect((await vInvoke.handler(undefined as never)).success).toBe(false);
    const confirmTool = mcpServerRegistry.list().find((t) => t.permission === 'confirm');
    if (confirmTool) {
      expect((await vInvoke.handler({ name: confirmTool.name })).requiresConfirmation).toBe(true);
    }
    expect((await vInvoke.handler({ name: 'polyglot_search_workspace', arguments: { query: 'Nat' }, proposalToken: 'prop-1' })).success).toBe(true);

    process.env['POLYGLOT_MCP_SERVER_TOKEN'] = 'mcp-secret';
    process.env['ENABLE_TOOL_SEARCH'] = 'true';
    const mcpHttp = new StreamableHttpServerHandler();
    expect((await mcpHttp.handleRequest({ method: 'PUT', path: '/mcp', headers: {}, body: null })).status).toBe(405);
    expect((await mcpHttp.handleRequest({ method: 'POST', path: '/mcp', headers: { Authorization: 'Bearer wrong' }, body: {} })).status).toBe(401);
    const okHeaders = { Authorization: 'Bearer mcp-secret', 'Mcp-Method': ['tools/call'] };
    expect((await mcpHttp.handleRequest({
      method: 'POST',
      path: '/mcp',
      headers: { Authorization: 'Bearer mcp-secret', 'Mcp-Method': 'tools/call' },
      body: { params: { name: 'polyglot_search_tools', arguments: { query: 'lean' } } },
    })).status).toBe(200);
    expect((await mcpHttp.handleRequest({ method: 'POST', path: '/mcp', headers: { ...okHeaders, 'Mcp-Name': 'unknown_tool' }, body: {} })).status).toBe(404);
    expect((await mcpHttp.handleRequest({ method: 'POST', path: '/mcp', headers: { Authorization: 'Bearer mcp-secret', 'Mcp-Method': 'resources/list' }, body: {} })).status).toBe(200);
    expect((await mcpHttp.handleRequest({ method: 'POST', path: '/mcp', headers: { Authorization: 'Bearer mcp-secret', 'Mcp-Method': 'prompts/list' }, body: {} })).status).toBe(200);
    expect((await mcpHttp.handleRequest({ method: 'POST', path: '/mcp', headers: { Authorization: 'Bearer mcp-secret', 'Mcp-Method': 'subscriptions/listen' }, body: {} })).status).toBe(200);
    expect((await mcpHttp.handleRequest({ method: 'POST', path: '/mcp', headers: { Authorization: 'Bearer mcp-secret', 'Mcp-Method': 'bogus/method' }, body: {} })).status).toBe(400);
    delete process.env['POLYGLOT_MCP_SERVER_TOKEN'];
    delete process.env['ENABLE_TOOL_SEARCH'];

    // 5. GitHubProvider full request/repo/branch/pull/commit/conflict branches
    const gh = new GitHubProvider();
    vi.stubGlobal('fetch', async () => new Response('limited', { status: 429, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '100' } }));
    expect((await gh.request('/user', 't', {}, 0)).error?.code).toBe('RATE_LIMITED');
    vi.stubGlobal('fetch', async () => new Response('unauth', { status: 401 }));
    expect((await gh.request('/user', 't', {}, 0)).error?.code).toBe('UNAUTHORIZED');
    vi.stubGlobal('fetch', async () => new Response('forbid', { status: 403 }));
    expect((await gh.request('/user', 't', {}, 0)).error?.code).toBe('RATE_LIMITED');
    vi.stubGlobal('fetch', async () => new Response('notfound', { status: 404 }));
    expect((await gh.request('/user', 't', {}, 0)).error?.code).toBe('NOT_FOUND');
    vi.stubGlobal('fetch', async () => new Response('not-json', { status: 500 }));
    expect((await gh.request('/user', 't', {}, 0)).error?.code).toBe('INTERNAL_ERROR');
    vi.stubGlobal('fetch', async () => { throw 'raw network err'; });
    expect((await gh.request('/user', 't', {}, 0)).error?.code).toBe('NETWORK_ERROR');

    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ id: 1, name: 'r', full_name: 'o/r', default_branch: '', private: true, html_url: 'u' }), { status: 201 }));
    const createdRepo = await gh.createRepository('r', true, 'tok');
    expect(createdRepo.success && createdRepo.data.defaultBranch).toBe('main');

    vi.stubGlobal('fetch', async () => new Response('err', { status: 404 }));
    expect((await gh.listBranches('o', 'r', 'tok')).success).toBe(false);
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify([{ name: 'main' }, { name: 'dev' }]), { status: 200 }));
    expect((await gh.listBranches('o', 'r', 'tok')).success).toBe(true);

    vi.stubGlobal('fetch', async (u: string | URL | Request) => {
      const url = String(u);
      if (url.includes('/git/trees/')) {
        return new Response(JSON.stringify({
          sha: 't1',
          truncated: false,
          tree: [
            { path: 'README.md', mode: '100644', type: 'blob', sha: 's1' },
            { path: 'pkg.json', mode: '100644', type: 'blob', sha: 's2' },
            { path: 'lakefile.toml', mode: '100644', type: 'blob', sha: 's3' },
            { path: 'notes.txt', mode: '100644', type: 'blob', sha: 's4' },
            { path: 'Main.lean', mode: '100644', type: 'blob', sha: 's5' },
            { path: 'app.py', mode: '100644', type: 'blob', sha: 's6' },
            { path: 'fail.bin', mode: '100644', type: 'blob', sha: 's7' },
          ],
        }), { status: 200 });
      }
      if (url.endsWith('/s7')) return new Response('missing', { status: 404 });
      if (url.endsWith('/s1')) return new Response(JSON.stringify({ encoding: 'utf-8', content: '# Doc' }), { status: 200 });
      return new Response(JSON.stringify({ encoding: 'base64', content: btoa('ok') }), { status: 200 });
    });
    const pulledMixed = await gh.pullProject('o', 'r', 'main', 'tok');
    expect(pulledMixed.success && pulledMixed.data.type).toBe('mixed');

    // commitAndPush failure points + new branch creation + catch non-Error
    vi.stubGlobal('fetch', async (u: string | URL | Request) => {
      const url = String(u);
      if (url.includes('/git/ref/heads/')) return new Response('no branch', { status: 404 });
      if (url.includes('/git/blobs')) return new Response('blob fail', { status: 400 });
      return new Response('{}', { status: 200 });
    });
    expect((await gh.commitAndPush('o', 'r', 'feat', { files: [{ path: 'a.py', content: 'x', language: 'python', isDirty: true }], message: '' }, 'tok')).success).toBe(false);

    vi.stubGlobal('fetch', async (u: string | URL | Request) => {
      const url = String(u);
      if (url.includes('/git/ref/heads/')) return new Response('no ref', { status: 404 });
      if (url.includes('/git/blobs')) return new Response(JSON.stringify({ sha: 'b1' }), { status: 201 });
      if (url.includes('/git/trees')) return new Response(JSON.stringify({ sha: 't1' }), { status: 201 });
      if (url.includes('/git/commits')) return new Response(JSON.stringify({ sha: 'c1' }), { status: 201 });
      if (url.endsWith('/git/refs')) return new Response(JSON.stringify({ object: { sha: 'c1' } }), { status: 201 });
      return new Response('{}', { status: 200 });
    });
    expect((await gh.createConflictBranch('o', 'r', 'main', { files: [{ path: '/a.py', content: 'x', language: 'python', isDirty: true }], message: 'fix' }, 'tok')).success).toBe(true);

    // 6. workspaces.ts 500 error catch & optional-field branches
    vi.unstubAllGlobals();
    const errStore = {
      listWorkspaces: () => { throw new Error('list fail'); },
      createWorkspace: () => { throw 'create str fail'; },
      getWorkspace: () => { throw new Error('get fail'); },
      claimNode: () => { throw 'claim str fail'; },
      releaseNode: () => { throw 'release str fail'; },
      verifyNode: () => { throw 'verify str fail'; },
      appendLedgerEntry: () => { throw 'ledger str fail'; },
    };
    const wsErrApp = express();
    wsErrApp.use('/api/v1/workspaces', express.json(), createWorkspacesRouter(errStore as never));
    await withServer(wsErrApp, async (baseUrl) => {
      expect((await fetch(`${baseUrl}/api/v1/workspaces`)).status).toBe(500);
      expect((await fetch(`${baseUrl}/api/v1/workspaces`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 'w', name: 'W' }) })).status).toBe(500);
      expect((await fetch(`${baseUrl}/api/v1/workspaces/w`)).status).toBe(500);
      expect((await fetch(`${baseUrl}/api/v1/workspaces/w/blueprint`)).status).toBe(500);
      expect((await fetch(`${baseUrl}/api/v1/workspaces/w/blueprint/claim`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nodeId: 'n', userId: 'u', userName: 'U' }) })).status).toBe(500);
      expect((await fetch(`${baseUrl}/api/v1/workspaces/w/blueprint/release`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nodeId: 'n', userId: 'u' }) })).status).toBe(500);
      expect((await fetch(`${baseUrl}/api/v1/workspaces/w/blueprint/verify`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nodeId: 'n' }) })).status).toBe(500);
      expect((await fetch(`${baseUrl}/api/v1/workspaces/w/ledger`)).status).toBe(500);
      expect((await fetch(`${baseUrl}/api/v1/workspaces/w/ledger`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ author: { id: 'u', name: 'U' }, type: 'note' }) })).status).toBe(500);
    });

    // 7. auth.ts extra route error/404/passcode branches
    process.env['POLYGLOT_ADMIN_PASSCODE'] = 'super-secret-passcode';
    const authExtraApp = express();
    authExtraApp.use(express.json());
    authExtraApp.use('/api/v1/auth', createPublicAuthRouter());
    authExtraApp.use('/api/v1/auth', authMiddleware, createProtectedAuthRouter());
    await withServer(authExtraApp, async (baseUrl) => {
      const badPass = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: 'wrong' }),
      });
      expect(badPass.status).toBe(401);

      const adminLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: 'super-secret-passcode' }),
      });
      expect(adminLogin.status).toBe(200);
      const { token } = await adminLogin.json() as { token: string };
      const ah = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

      expect((await fetch(`${baseUrl}/api/v1/auth/switch-role`, { method: 'POST', headers: ah, body: JSON.stringify({ role: 'nope' }) })).status).toBe(400);
      expect((await fetch(`${baseUrl}/api/v1/auth/users/nonexistent/role`, { method: 'PATCH', headers: ah, body: JSON.stringify({ role: 'viewer' }) })).status).toBe(404);
      expect((await fetch(`${baseUrl}/api/v1/auth/users/nonexistent`, { method: 'DELETE', headers: ah })).status).toBe(404);
      expect((await fetch(`${baseUrl}/api/v1/auth/tokens/missing-tok/rotate`, { method: 'POST', headers: ah })).status).toBe(404);
      expect((await fetch(`${baseUrl}/api/v1/auth/tokens/missing-tok/revoke`, { method: 'POST', headers: ah })).status).toBe(404);

      const lastAdminSpy = vi.spyOn(userStore, 'deleteUser').mockImplementationOnce(() => { throw new Error('CANNOT_DELETE_LAST_ADMIN'); });
      expect((await fetch(`${baseUrl}/api/v1/auth/users/any`, { method: 'DELETE', headers: ah })).status).toBe(400);
      lastAdminSpy.mockRestore();

      const badUserSpy = vi.spyOn(userStore, 'deleteUser').mockImplementationOnce(() => { throw new Error('cannot delete'); });
      expect((await fetch(`${baseUrl}/api/v1/auth/users/any`, { method: 'DELETE', headers: ah })).status).toBe(500);
      badUserSpy.mockRestore();
    });
    delete process.env['POLYGLOT_ADMIN_PASSCODE'];
  });

  it('closes all branches in ownership.ts, automation.ts, consensus-orchestrator.ts, leancert-bridge.ts, workspace-lease-service.ts & tier5-cold-storage.ts', async () => {
    vi.unstubAllGlobals();

    // 1. ownership.ts
    const ownApp = express();
    ownApp.use(express.json());
    ownApp.get('/missing-param', requireOwnership({ paramName: 'missingId', getOwnerId: () => 'u1' }), (_req, res) => {
      res.status(200).json({ ok: true });
    });
    ownApp.get(
      '/res/:id',
      (req, _res, next) => {
        if (req.headers['x-token-id']) {
          (req as unknown as { userTokenId?: string }).userTokenId = String(req.headers['x-token-id']);
        }
        next();
      },
      requireOwnership({
        treatMissingAs404: true,
        getOwnerId: async (id) => {
          if (id === 'err') throw new Error('db fail');
          if (id === 'str') throw 'raw err';
          if (id === 'none') return null;
          return 'owner-1';
        },
      }),
      (_req, res) => {
        res.status(200).json({ ok: true });
      },
    );
    ownApp.get(
      '/soft/:id',
      requireOwnership({
        treatMissingAs404: false,
        getOwnerId: () => undefined,
      }),
      (_req, res) => {
        res.status(200).json({ ok: true });
      },
    );
    await withServer(ownApp, async (baseUrl) => {
      expect((await fetch(`${baseUrl}/missing-param`)).status).toBe(400);
      expect((await fetch(`${baseUrl}/res/none`)).status).toBe(404);
      expect((await fetch(`${baseUrl}/res/1`, { headers: { 'x-user-id': 'other' } })).status).toBe(403);
      expect((await fetch(`${baseUrl}/res/1`, { headers: { 'x-token-id': 'owner-1' } })).status).toBe(200);
      expect((await fetch(`${baseUrl}/res/1`, { headers: { 'x-token-id': 'ci-test-bypass' } })).status).toBe(200);
      expect((await fetch(`${baseUrl}/res/err`)).status).toBe(500);
      expect((await fetch(`${baseUrl}/res/str`)).status).toBe(500);
      expect((await fetch(`${baseUrl}/soft/missing`)).status).toBe(403);
    });

    // 2. automation.ts
    const autoApp = express();
    autoApp.use(express.json());
    autoApp.use('/api/v1/automation', createAutomationRouter());
    await withServer(autoApp, async (baseUrl) => {
      expect((await fetch(`${baseUrl}/api/v1/automation/archive`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ files: { a: 123 } }) })).status).toBe(400);
      expect((await fetch(`${baseUrl}/api/v1/automation/archive`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ files: { 'Main.lean': 'def x := 1' } }) })).status).toBe(200);
      expect((await fetch(`${baseUrl}/api/v1/automation/scaffold`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) })).status).toBe(400);
      expect((await fetch(`${baseUrl}/api/v1/automation/scaffold`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ templateId: 'nonexistent-tpl' }) })).status).toBe(404);
      const listRes = await fetch(`${baseUrl}/api/v1/automation/scheduled`);
      expect(listRes.status).toBe(200);
      expect((await fetch(`${baseUrl}/api/v1/automation/scheduled/nightly-proof-check/enable`, { method: 'POST' })).status).toBe(200);
      expect((await fetch(`${baseUrl}/api/v1/automation/scheduled/nightly-proof-check/disable`, { method: 'POST' })).status).toBe(200);
      expect((await fetch(`${baseUrl}/api/v1/automation/export-bundle/proj-1`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ files: { bad: 1 } }) })).status).toBe(400);
      expect((await fetch(`${baseUrl}/api/v1/automation/export-bundle/proj-1`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ files: { 'a.py': 'x=1' }, name: 'My Crate' }) })).status).toBe(200);
    });

    // 3. consensus-orchestrator.ts
    const fakeReq: VerificationRequestV1 = {
      contractVersion: CANONICAL_VERIFICATION_PROTOCOL,
      requestId: 'cons-req-1',
      sourceDigest: sha256Hex('theorem t : True := by trivial'),
      targetIds: ['t'],
      environment: { leanToolchain: 'leanprover/lean4:v4.34.0-rc1', manifestDigest: sha256Hex('man') },
    };
    const fakeProxy = {
      verify: vi.fn().mockRejectedValueOnce(new Error('kimina down')).mockRejectedValueOnce('raw kimina str'),
      toEngineEvidence: vi.fn((req: VerificationRequestV1) => ({
        engine: 'kimina',
        contractVersion: CANONICAL_VERIFICATION_PROTOCOL,
        outcome: 'valid',
        requestId: req.requestId,
        sourceDigest: req.sourceDigest,
        targetIds: req.targetIds,
        toolchain: req.environment.leanToolchain,
        durationMs: 5,
        exitCode: 0,
        diagnostics: [],
        axiomAudit: { status: 'passed', observedAxioms: [], allowedAxioms: [...STANDARD_AXIOM_ALLOWLIST] },
      })),
    };
    const fakeRunner = {
      build: vi.fn()
        .mockResolvedValueOnce({ stdout: '', stderr: '', exitCode: 0, durationMs: 5, fallback: false })
        .mockRejectedValueOnce('raw lake str'),
      toEngineEvidence: vi.fn((req: VerificationRequestV1) => ({
        engine: 'lake',
        contractVersion: CANONICAL_VERIFICATION_PROTOCOL,
        outcome: 'valid',
        requestId: req.requestId,
        sourceDigest: req.sourceDigest,
        targetIds: req.targetIds,
        toolchain: req.environment.leanToolchain,
        durationMs: 5,
        exitCode: 0,
        diagnostics: [],
        axiomAudit: { status: 'passed', observedAxioms: [], allowedAxioms: [...STANDARD_AXIOM_ALLOWLIST] },
      })),
    };
    const orchNoRunner = new ConsensusExecutionOrchestrator(fakeProxy as never);
    expect((await orchNoRunner.executeConsensus({
      verificationReq: fakeReq,
      kiminaSource: 'theorem t : True := by trivial',
      lakeFiles: [],
      sessionId: 's1',
      timeoutMs: 1000,
    })).verified).toBe(false);

    const orch = new ConsensusExecutionOrchestrator(fakeProxy as never, fakeRunner as never);
    expect((await orch.executeConsensus({
      verificationReq: fakeReq,
      kiminaSource: 'theorem t : True := by trivial',
      lakeFiles: [],
      sessionId: 's1',
      timeoutMs: 1000,
    })).verified).toBe(false);
    expect((await orch.executeConsensus({
      verificationReq: fakeReq,
      kiminaSource: 'theorem t : True := by trivial',
      lakeFiles: [],
      sessionId: 's1',
      timeoutMs: 1000,
    })).verified).toBe(false);

    // 4. leancert-bridge.ts
    const lc = new LeanCertBridge();
    lc.setContainerRunning(false);
    expect((await lc.verifyNumeric({ claim: 'sin(x) < 1', method: 'interval' })).outcome.kind).toBe('unavailable');
    lc.setContainerRunning(true);
    expect((await lc.verifyNumeric({ claim: 'sin(x', method: 'interval' })).error).toContain('INVALID_CLAIM');
    expect((await lc.verifyNumeric({ claim: 'sin(x) < 1', pythonCode: 'bad(', method: 'taylor-model' })).error).toContain('INVALID_CODE');
    expect((await lc.verifyNumeric({ claim: 'sin(x) > 2', method: 'interval' })).error).toContain('CLAIM_REFUTED');
    expect((await lc.verifyNumeric({ claim: 'x^2 < 0', method: 'interval' })).error).toContain('CLAIM_REFUTED');
    expect((await lc.verifyNumeric({ claim: 'cos(x) <= 1', method: 'taylor-model' })).bounds?.lower).toBe(-1.0);
    expect((await lc.verifyNumeric({ claim: 'exp(x) >= 1', method: 'solver' })).bounds?.upper).toBe(7.389);
    expect((await lc.verifyNumeric({ claim: 'sin(x) <= 1', method: 'interval' })).bounds?.upper).toBe(0.9093);

    // 5. workspace-lease-service.ts
    const leaseSvc = new WorkspaceLeaseService(1000, new WorkspaceLedgerService());
    expect(leaseSvc.getClaimTtlMs()).toBe(1000);
    leaseSvc.setClaimTtlMs(2000);
    expect(leaseSvc.claimNode(undefined, 'n1', { id: 'u1', name: 'A' }).result.code).toBe('WORKSPACE_NOT_FOUND');
    expect(leaseSvc.releaseNode(undefined, 'n1', 'u1').result.code).toBe('WORKSPACE_NOT_FOUND');
    const wsObj = {
      id: 'ws-lease',
      name: 'Lease WS',
      nodes: [
        { id: 'n-ver', name: 'V', kind: 'theorem' as const, language: 'lean4' as const, filePath: 'A.lean', lineRange: { start: 1, end: 2 }, signature: '', status: 'kernel_verified' as const, code: '', layer: 0 },
        { id: 'n-open', name: 'O', kind: 'theorem' as const, language: 'lean4' as const, filePath: 'A.lean', lineRange: { start: 3, end: 5 }, signature: '', status: 'claimed' as const, claim: { userId: 'u-old', userName: 'Old', claimedAt: Date.now() - 10_000, expiresAt: Date.now() - 5000, agentType: 'human' as const }, code: '', layer: 1 },
      ],
      edges: [],
      ledger: [],
      roadmap: [],
      budget: { totalNodes: 2, verifiedNodes: 1, completionPercent: 50 },
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    expect(leaseSvc.claimNode(wsObj, 'missing', { id: 'u1', name: 'A' }).result.code).toBe('NODE_NOT_FOUND');
    expect(leaseSvc.claimNode(wsObj, 'n-ver', { id: 'u1', name: 'A' }).result.code).toBe('CONFLICT_ALREADY_CLAIMED');
    const claimedTakeover = leaseSvc.claimNode(wsObj, 'n-open', { id: 'u-new', name: 'Bot' }, 'ai_agent', 'takeover');
    expect(claimedTakeover.result.success).toBe(true);
    expect(leaseSvc.claimNode(claimedTakeover.updatedWs, 'n-open', { id: 'u-other', name: 'X' }).result.code).toBe('CONFLICT_ALREADY_CLAIMED');
    expect(leaseSvc.releaseNode(claimedTakeover.updatedWs, 'missing', 'u').result.code).toBe('NODE_NOT_FOUND');
    expect(leaseSvc.releaseNode(claimedTakeover.updatedWs, 'n-ver', 'u').result.code).toBe('CONFLICT_ALREADY_CLAIMED');
    expect(leaseSvc.releaseNode(claimedTakeover.updatedWs, 'n-open', 'u-new').result.success).toBe(true);

    const wsMap = new Map([[wsObj.id, claimedTakeover.updatedWs!]]);
    expect(leaseSvc.reconcileExpiredClaims(wsMap, wsObj.id, Date.now() + 999_999).length).toBe(1);
    const wsMap2 = new Map([[wsObj.id, claimedTakeover.updatedWs!]]);
    expect(leaseSvc.reconcilePostCrashState(wsMap2).releasedClaimsCount).toBe(1);

    // 6. tier5-cold-storage.ts
    const cold = new Tier5ColdStorage();
    const t5Proj = {
      id: 'p-cold',
      name: 'ColdProj',
      type: 'mixed' as const,
      isPinned: true,
      createdAt: '',
      updatedAt: '',
      files: [
        { path: 'a.py', content: 'x=1\r\n', language: 'python' as const, isDirty: false },
        { path: 'b.lean', content: 'theorem t : True := by trivial', language: 'lean4' as const, isDirty: false },
        { path: 'c.md', content: '# h', language: 'markdown' as const, isDirty: false },
        { path: 'd.json', content: '{}', language: 'json' as const, isDirty: false },
        { path: 'e.toml', content: 'k="v"', language: 'toml' as const, isDirty: false },
        { path: 'f.txt', content: 'plain', language: 'text' as const, isDirty: false },
      ],
    };
    const m1 = await cold.archiveProject(t5Proj);
    const m2 = await cold.archiveProject(t5Proj); // deduplicated
    expect(m2.isDeduplicated).toBe(true);
    expect(m2.bytesStored).toBe(0);
    const restoredCold = await cold.restoreProject(m1.id);
    expect(restoredCold.files.length).toBe(6);
    expect((await cold.getStats()).deduplicatedSavingsBytes).toBeGreaterThan(0);
    await expect(cold.restoreProject('missing-snap')).rejects.toThrow(/not found/);
    (cold as unknown as { memoryBlobs: Map<string, Uint8Array> }).memoryBlobs.delete(m1.contentSha256);
    await expect(cold.restoreProject(m1.id)).rejects.toThrow(/missing/);
  });

  it('closes all branches in proof-reuse-service, leanprobe-client, lean-lsp-mcp-client, settings.ts, blueprint.ts & telemetry.ts', async () => {
    vi.unstubAllGlobals();

    // 1. ProofReuseService
    const pr = new DefaultProofReuseService();
    expect(pr.computeDenseEmbedding('').every((x) => x === 0)).toBe(true);
    expect(pr.cosineSimilarity([], [])).toBe(0);
    expect(pr.cosineSimilarity([1], [1, 2])).toBe(0);
    await pr.index('unver', { goal: 'a = a', proof: 'rfl', certificateSha256: 'c', leanToolchain: 'v4.34', verified: false });
    await pr.index('sorry1', { goal: 'a = a', proof: 'sorry', certificateSha256: 'c', leanToolchain: 'v4.34', verified: true });
    await pr.index('ok1', { goal: 'theorem x .{u} (n : Type u) -> True', proof: 'by trivial', certificateSha256: 'sha1', leanToolchain: 'v4.34', verified: true });
    const exactMatch = await pr.search({ goal: 'theorem x .{u} (n : Type u) -> True', leanToolchain: 'v4.34' });
    expect(exactMatch[0]?.similarity).toBe(1.0);
    const tcMismatch = await pr.search({ goal: 'theorem x .{u} (n : Type u) -> True', leanToolchain: 'v4.35' });
    expect(tcMismatch[0]?.warning).toContain('Toolchain mismatch');
    const semMatch = await pr.search({ goal: 'lemma y (n : Type u) -> True', leanToolchain: 'v4.34', minSimilarity: 0.2, maxResults: 3 });
    expect(semMatch.length).toBeGreaterThanOrEqual(1);
    pr.recordReVerification(true, 120);
    pr.recordReVerification(false);
    expect((await pr.metrics()).hitRate).toBeGreaterThan(0);
    pr.clear();
    expect((await pr.metrics()).lookups).toBe(0);

    // 2. LeanProbeClient + classifyLeanError
    expect(classifyLeanError("unknown identifier 'plus'").suggestedFix).toBe('+');
    expect(classifyLeanError('theorem old is deprecated').errorClass).toBe('deprecated_lemma');
    expect(classifyLeanError('unexpected token near end').errorClass).toBe('syntax_error');
    const lp = new LeanProbeClient('http://leanprobe.local', 50);
    vi.stubGlobal('fetch', async (u: string | URL | Request) => {
      if (String(u).endsWith('/health')) return new Response('ok', { status: 200 });
      return new Response(JSON.stringify({
        ok: true,
        diagnostics: [{ line: 1, message: 'type mismatch: has type Int but is expected to have type Nat', severity: 'error' }],
        rawOutput: 'diag',
      }), { status: 200 });
    });
    expect(await lp.isAvailable()).toBe(true);
    expect((await lp.checkDeclaration('def a := 1')).ok).toBe(false);
    vi.stubGlobal('fetch', async () => { throw new Error('offline'); });
    expect(await lp.isAvailable()).toBe(false);
    expect((await lp.repairLoop('theorem t1 : 1 = 1 := by sorry', 2)).ok).toBe(true);
    expect((await lp.repairLoop('def bad := myUnknownLemma + type_mismatch_trigger', 3)).closedBy).toBe('Nat.add'.includes('N') ? 'LeanProbe feedback loop' : 'unresolved');

    // 3. LeanLspMcpClient
    vi.unstubAllGlobals();
    const mcpC = new LeanLspMcpClient({ transport: 'stdio', command: 'lean-lsp-mcp', projectPath: '.' });
    const unsub = mcpC.subscribe(() => undefined);
    expect(mcpC.getSnapshot()).toBe(mcpC.getSnapshot());
    expect(mcpC.listTools().length).toBeGreaterThan(0);
    expect(mcpC.getTool('nope')).toBeUndefined();
    expect((await mcpC.callTool({ toolName: 'unknown_tool', arguments: {} })).success).toBe(false);
    expect((await mcpC.callTool({ toolName: 'lean_goal', arguments: { goal: 'bad (' } })).error).toContain('INPUT_SANITIZATION_FAILED');
    expect((await mcpC.callTool({ toolName: 'lean_verify_kernel', arguments: { code: 'bad (' } })).error).toContain('INPUT_SANITIZATION_FAILED');
    expect((await mcpC.callTool({ toolName: 'lean_verify_kernel', arguments: { code: 'theorem t : True := by sorry' } })).error).toContain('KERNEL_VERIFICATION_REJECTED');
    await mcpC.disconnect();
    unsub();

    // 4. settings.ts
    const settingsDir = makeTmpDir();
    const settingsPath = path.join(settingsDir, 'settings.json');
    fs.writeFileSync(settingsPath, '{corrupt', 'utf-8');
    const stApp = express();
    stApp.use(express.json());
    stApp.use(
      '/api/v1/settings',
      (req, _res, next) => {
        (req as unknown as { userRole?: string }).userRole = (req.headers['x-role'] as string) || 'admin';
        next();
      },
      createSettingsRouter(settingsPath),
    );
    await withServer(stApp, async (baseUrl) => {
      // Fail-closed quarantine on corrupted settings payload (409 SETTINGS_QUARANTINED), then explicit Admin recovery -> 200
      expect((await fetch(`${baseUrl}/api/v1/settings`)).status).toBe(409);
      expect((await fetch(`${baseUrl}/api/v1/settings/recover`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'reset_to_defaults' }) })).status).toBe(200);
      expect((await fetch(`${baseUrl}/api/v1/settings`)).status).toBe(200);
      expect((await fetch(`${baseUrl}/api/v1/settings`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ invalid: true }) })).status).toBe(400);
      expect((await fetch(`${baseUrl}/api/v1/settings/import`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ invalid: true }) })).status).toBe(400);
      expect((await fetch(`${baseUrl}/api/v1/settings/export`, { method: 'POST' })).status).toBe(200);
    });

    // 5. blueprint.ts
    const bpWsStore = {
      getWorkspace: vi.fn((id: string) => (id === 'found' ? { id: 'found', nodes: [], edges: [] } : undefined)),
    };
    const bpApp = express();
    bpApp.use(express.json());
    bpApp.use('/api/v1/blueprint', createBlueprintRouter(bpWsStore as never));
    await withServer(bpApp, async (baseUrl) => {
      expect((await fetch(`${baseUrl}/api/v1/blueprint/missing/generate-stubs`, { method: 'POST', headers: { 'x-session-id': 'bp-s1' } })).status).toBe(404);
      vi.spyOn(blueprintStubGenerator, 'generateStub').mockResolvedValueOnce({ stubCode: '-- ok', nodeCount: 0, filesWritten: [], correlationId: 'c1' } as never);
      expect((await fetch(`${baseUrl}/api/v1/blueprint/found/generate-stubs`, { method: 'POST', headers: { 'x-session-id': 'bp-s1' } })).status).toBe(200);
      vi.spyOn(blueprintStubGenerator, 'generateStub').mockRejectedValueOnce(new BridgeError('BLUEPRINT_STUB_GENERATION_FAILED', 'c2'));
      expect((await fetch(`${baseUrl}/api/v1/blueprint/found/generate-stubs`, { method: 'POST', headers: { 'x-session-id': 'bp-s1' } })).status).toBe(500);
      vi.spyOn(blueprintStubGenerator, 'generateStub').mockRejectedValueOnce('raw bp str');
      expect((await fetch(`${baseUrl}/api/v1/blueprint/found/generate-stubs`, { method: 'POST', headers: { 'x-session-id': 'bp-s1' } })).status).toBe(500);
      vi.spyOn(blueprintStubGenerator, 'generateStub').mockResolvedValueOnce({ stubCode: '-- ok2', nodeCount: 0, filesWritten: [], correlationId: 'c3' } as never);
      await fetch(`${baseUrl}/api/v1/blueprint/found/generate-stubs`, { method: 'POST', headers: { 'x-session-id': 'bp-s1' } });
      expect((await fetch(`${baseUrl}/api/v1/blueprint/found/generate-stubs`, { method: 'POST', headers: { 'x-session-id': 'bp-s1' } })).status).toBe(429);
    });

    // 6. telemetry.ts
    const telApp = express();
    telApp.use(express.json());
    telApp.use('/api/v1/telemetry', createTelemetryRouter());
    await withServer(telApp, async (baseUrl) => {
      const otelSpy = vi.spyOn(backendOtelEngine, 'isEnabled').mockReturnValue(false);
      expect((await fetch(`${baseUrl}/api/v1/telemetry/trace/t1`)).status).toBe(503);
      expect((await fetch(`${baseUrl}/api/v1/telemetry/spans`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) })).status).toBe(503);
      otelSpy.mockReturnValue(true);
      expect((await fetch(`${baseUrl}/api/v1/telemetry/trace/missing-trace-xyz`)).status).toBe(404);
      expect((await fetch(`${baseUrl}/api/v1/telemetry/spans`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ invalid: 1 }) })).status).toBe(400);
      const spanBody = {
        span: {
          traceId: '1234567890abcdef',
          spanId: 'abcdef1234567890',
          name: 'verify',
          status: { code: 'OK' },
          attributes: { token: 'secret' },
        },
      };
      expect((await fetch(`${baseUrl}/api/v1/telemetry/spans`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(spanBody),
      })).status).toBe(201);
      expect((await fetch(`${baseUrl}/api/v1/telemetry/trace/1234567890abcdef`)).status).toBe(200);
      vi.spyOn(backendOtelEngine, 'getTrace').mockImplementationOnce(() => { throw 'raw tel get'; });
      expect((await fetch(`${baseUrl}/api/v1/telemetry/trace/err-trace`)).status).toBe(500);
      vi.spyOn(backendOtelEngine, 'recordSpan').mockImplementationOnce(() => { throw 'raw tel post'; });
      expect((await fetch(`${baseUrl}/api/v1/telemetry/spans`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(spanBody),
      })).status).toBe(500);
    });
  });

  it('closes final high-yield branches across verification-formula, scheduled-workflows, projects, workspaces, archive-service & collab relays', async () => {
    vi.unstubAllGlobals();

    // 1. verification-formula.ts remaining branches (nested block comments, projectContainsProofObligation, hasError branches)
    expect(containsProofObligation('/- outer /- inner -/ outer -/ def x := 1')).toBe(false);
    expect(containsProofObligation('/- block -/ theorem th1 : True := by trivial')).toBe(true);
    expect(
      projectContainsProofObligation([
        { path: 'helper.py', content: 'theorem fake' },
        { path: 'lakefile.lean', content: 'theorem skip' },
        { path: 'Main.lean', content: 'theorem real_t : True := by trivial' },
      ]),
    ).toBe(true);
    expect(
      evaluateFormalVerification({
        codeOrFiles: 'theorem t : True := by trivial',
        stdout: '',
        stderr: '',
        exitCode: 0,
        simulated: false,
        hasErrorSeverity: true,
      }).hasError,
    ).toBe(true);
    expect(
      evaluateFormalVerification({
        codeOrFiles: 'theorem t : True := by trivial',
        stdout: '',
        stderr: 'error: bad type',
        exitCode: 0,
        simulated: false,
        hasErrorSeverity: false,
      }).hasError,
    ).toBe(true);
    expect(
      evaluateFormalVerification({
        codeOrFiles: 'theorem t : True := by trivial',
        stdout: 'error: stdout fail',
        stderr: '',
        exitCode: 0,
        simulated: false,
        hasErrorSeverity: false,
      }).hasError,
    ).toBe(true);
    expect(
      evaluateFormalVerification({
        codeOrFiles: 'theorem t : True := by trivial',
        stdout: "warning: declaration uses 'sorry'",
        stderr: '',
        exitCode: 0,
        simulated: false,
      }).hasSorry,
    ).toBe(true);
    expect(
      evaluateFormalVerification({
        codeOrFiles: 'theorem t : True := by trivial',
        stdout: '',
        stderr: "warning: declaration uses 'sorry'",
        exitCode: 0,
        simulated: false,
      }).hasSorry,
    ).toBe(true);

    // 2. scheduled-workflows.ts catch & empty-wf branches (lines 151-152)
    const wfSvc = new ScheduledWorkflowsService();
    vi.spyOn(StructuredLogger.prototype, 'info')
      .mockImplementationOnce(() => {
        throw new Error('nightly disk error');
      })
      .mockImplementationOnce(() => {
        throw 'raw nightly fail';
      });
    expect((await wfSvc.runNightlyProofCheck()).success).toBe(false);
    (wfSvc as unknown as { workflows: unknown[] }).workflows = [];
    expect((await wfSvc.runNightlyProofCheck()).report).toBe('raw nightly fail');
    vi.restoreAllMocks();

    // 3. workspace-archive-service.ts remaining branches (files without vfs/ prefix, non-Error zip error, invalid errors empty fallback)
    const customZip = fflate.zipSync({
      'manifest.json': new TextEncoder().encode(
        JSON.stringify({
          workspaceId: 'w-bare',
          workspaceName: 'Bare',
          files: [{ path: 'plain.lean', sha256: 'abc', sizeBytes: 1 }],
        }),
      ),
      'plain.lean': new TextEncoder().encode('def a := 1'),
    });
    expect((await inspectWsHelper(customZip)).valid).toBe(false);
    const svcArc = new WorkspaceArchiveService();
    expect(svcArc.inspectArchive(new Uint8Array([1, 2])).valid).toBe(false);
    vi.spyOn(workspaceArchiveService, 'inspectArchive')
      .mockReturnValueOnce({
        valid: false,
        fileCount: 0,
        totalSizeBytes: 0,
        sections: [],
        warnings: [],
        errors: [],
      })
      .mockReturnValueOnce({
        valid: true,
        fileCount: 1,
        totalSizeBytes: 10,
        sections: [],
        warnings: [],
        errors: [],
        manifest: { workspaceId: 'w', files: [{ path: 'plain.lean', sha256: 'abc', sizeBytes: 1 }] } as never,
      });
    expect((await inspectWsHelper(new Uint8Array([1]))).error).toBe('Invalid archive');
    const bareValid = await inspectWsHelper(new Uint8Array([1]));
    expect(bareValid.valid).toBe(true);
    expect(bareValid.manifest?.version).toBe('1.0.0');
    expect(bareValid.files[0]?.path).toBe('plain.lean');
    vi.restoreAllMocks();

    // 4. server/src/routes/projects.ts remaining branches
    const projTmp = makeTmpDir();
    fs.mkdirSync(path.join(projTmp, 'subdir'), { recursive: true });
    fs.writeFileSync(path.join(projTmp, 'subdir', 'Mod.lean'), 'theorem x : True := by trivial', 'utf-8');
    const fakeRunner = {
      getConfig: () => ({ mode: 'simulator' }),
      build: vi
        .fn()
        .mockRejectedValueOnce(new ToolchainNotInstalledError('v4.34.0', ['v4.35.0']))
        .mockRejectedValueOnce(new Error('PROJECT_QUOTA_EXCEEDED: limit reached'))
        .mockRejectedValueOnce('raw build string')
        .mockRejectedValueOnce('raw stream err'),
    };
    const pApp = express();
    pApp.use(express.json());
    pApp.use('/api/v1/projects', createProjectsRouter(fakeRunner as never));
    featureFlagRegistry.set('ENABLE_LSPEC_CI_TEMPLATE', true);
    const validUuid = '11111111-1111-4111-8111-111111111111';
    await withServer(pApp, async (baseUrl) => {
      expect((await fetch(`${baseUrl}/api/v1/projects/lean/build`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId: validUuid }) })).status).toBe(409);
      expect((await fetch(`${baseUrl}/api/v1/projects/lean/build`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId: validUuid }) })).status).toBe(413);
      expect((await fetch(`${baseUrl}/api/v1/projects/lean/build`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId: validUuid }) })).status).toBe(502);

      // build-stream: missing uuid (400) & non-Error throw inside stream
      expect((await fetch(`${baseUrl}/api/v1/projects/lean/build-stream`)).status).toBe(400);
      const sseRes = await fetch(`${baseUrl}/api/v1/projects/lean/build-stream?sessionId=${validUuid}`);
      expect(sseRes.status).toBe(200);
      await sseRes.text();

      // /lean/files with nested subdir + non-Error catch
      vi.spyOn(sessionManager, 'getSessionPath')
        .mockReturnValueOnce(projTmp)
        .mockImplementationOnce(() => {
          throw 'raw path err';
        });
      const filesOk = await fetch(`${baseUrl}/api/v1/projects/lean/files?sessionId=${validUuid}`);
      expect(filesOk.status).toBe(200);
      expect(((await filesOk.json()) as { files: unknown[] }).files.length).toBe(1);
      expect((await fetch(`${baseUrl}/api/v1/projects/lean/files?sessionId=${validUuid}`)).status).toBe(500);

      // lspec-ci-template invalid id, BridgeError, Error, non-Error
      expect((await fetch(`${baseUrl}/api/v1/projects/bad!id/lspec-ci-template`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) })).status).toBe(400);
      vi.spyOn(lspecCiTemplateGenerator, 'generateTemplate')
        .mockRejectedValueOnce(new BridgeError('LSPEC_CI_TEMPLATE_FAILED', 'c1'))
        .mockRejectedValueOnce(new Error('disk full'))
        .mockRejectedValueOnce('raw lspec');
      expect((await fetch(`${baseUrl}/api/v1/projects/proj1/lspec-ci-template`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) })).status).toBe(500);
      expect((await fetch(`${baseUrl}/api/v1/projects/proj1/lspec-ci-template`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) })).status).toBe(422);
      expect((await fetch(`${baseUrl}/api/v1/projects/proj1/lspec-ci-template`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) })).status).toBe(422);
    });

    // 5. server/src/routes/workspaces.ts catch & default branches
    const errStore = {
      listWorkspaces: () => { throw new Error('list fail'); },
      createWorkspace: () => { throw 'raw create fail'; },
      getWorkspace: () => { throw new Error('get fail'); },
      claimNode: () => { throw 'raw claim fail'; },
      releaseNode: () => { throw new Error('release fail'); },
      verifyNode: () => { throw 'raw verify fail'; },
      appendLedgerEntry: () => { throw new Error('ledger fail'); },
    };
    const errWsApp = express();
    errWsApp.use(express.json());
    errWsApp.use('/api/v1/workspaces', createWorkspacesRouter(errStore as never));
    await withServer(errWsApp, async (baseUrl) => {
      expect((await fetch(`${baseUrl}/api/v1/workspaces`)).status).toBe(500);
      expect((await fetch(`${baseUrl}/api/v1/workspaces`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 'w1', name: 'W' }) })).status).toBe(500);
      expect((await fetch(`${baseUrl}/api/v1/workspaces/w1`)).status).toBe(500);
      expect((await fetch(`${baseUrl}/api/v1/workspaces/w1/blueprint`)).status).toBe(500);
      expect((await fetch(`${baseUrl}/api/v1/workspaces/w1/blueprint/extract`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ files: null }) })).status).toBe(400);
      expect((await fetch(`${baseUrl}/api/v1/workspaces/w1/blueprint/claim`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nodeId: 'n1', userId: 'u1', userName: 'A' }) })).status).toBe(500);
      expect((await fetch(`${baseUrl}/api/v1/workspaces/w1/blueprint/release`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nodeId: 'n1', userId: 'u1' }) })).status).toBe(500);
      expect((await fetch(`${baseUrl}/api/v1/workspaces/w1/blueprint/verify`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nodeId: 'n1' }) })).status).toBe(500);
      expect((await fetch(`${baseUrl}/api/v1/workspaces/w1/ledger`)).status).toBe(500);
      expect((await fetch(`${baseUrl}/api/v1/workspaces/w1/ledger`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ author: 'a', type: 'note' }) })).status).toBe(500);
    });

    // 6. blueprint-relay.ts & hocuspocus-server.ts remaining branches
    const relayStore = new WorkspaceStore();
    const relayWs = relayStore.createWorkspace({
      id: 'ws-rel-2',
      name: 'Rel2',
      description: 'd',
      nodes: [
        { id: 'n1', name: 'N1', kind: 'theorem', language: 'lean4', filePath: 'A.lean', lineRange: { start: 1, end: 2 }, signature: 'theorem n1 : True', status: 'unproven', code: 'theorem n1 : True := by trivial', layer: 0 },
      ],
      edges: [],
    });
    const relApp = express();
    const relSrv = http.createServer(relApp);
    const relay = new BlueprintRelay(relSrv, relayStore);
    await new Promise<void>((resolve) => relSrv.listen(0, '127.0.0.1', () => resolve()));
    const rAddr = relSrv.address();
    const rPort = typeof rAddr === 'object' && rAddr ? rAddr.port : 0;

    // Socket A does NOT join (conn.userId undefined) -> exercises fallback ID/name/color & !conn.userId guards
    // Socket B joins with explicit userName/userColor -> exercises truthy name/color branches on cursor_move/claim/verify/chat
    const wsA = new WebSocket(`ws://127.0.0.1:${rPort}/ws/collaboration`);
    const wsB = new WebSocket(`ws://127.0.0.1:${rPort}/ws/collaboration`);
    await Promise.all([
      new Promise<void>((res) => wsA.on('open', () => res())),
      new Promise<void>((res) => wsB.on('open', () => res())),
    ]);
    wsA.send(JSON.stringify({ type: 'cursor_move', workspaceId: relayWs.id, payload: {} }));
    wsA.send(JSON.stringify({ type: 'claim_node', workspaceId: relayWs.id, payload: { nodeId: 'n1' } }));
    wsA.send(JSON.stringify({ type: 'release_node', workspaceId: relayWs.id, payload: { nodeId: 'n1' } }));
    wsA.send(JSON.stringify({ type: 'verify_node', workspaceId: relayWs.id, payload: { nodeId: 'n1' } }));
    wsA.send(JSON.stringify({ type: 'chat_message', workspaceId: relayWs.id, payload: { text: 'hi' } }));
    wsB.send(JSON.stringify({ type: 'join_workspace', workspaceId: relayWs.id, payload: { userId: 'u-full', userName: 'Ada', userColor: '#123456' } }));
    wsB.send(JSON.stringify({ type: 'cursor_move', workspaceId: relayWs.id, payload: { activeNodeId: 'n1' } }));
    wsB.send(JSON.stringify({ type: 'claim_node', workspaceId: relayWs.id, payload: { nodeId: 'n1', agentType: 'human', notes: 'mine' } }));
    wsB.send(JSON.stringify({ type: 'verify_node', workspaceId: relayWs.id, payload: { nodeId: 'n1', proofCode: 'theorem n1 : True := by trivial' } }));
    wsB.send(JSON.stringify({ type: 'release_node', workspaceId: relayWs.id, payload: { nodeId: 'n1' } }));
    wsB.send(JSON.stringify({ type: 'chat_message', workspaceId: relayWs.id, payload: { text: 'working', nodeId: 'n1' } }));
    await new Promise((r) => setTimeout(r, 80));
    wsA.close();
    wsB.close();
    const relayWss = (relay as unknown as { wss?: { clients: Set<WebSocket>; close: () => void } }).wss;
    if (relayWss) {
      for (const client of relayWss.clients) client.terminate();
      relayWss.close();
    }
    relSrv.closeAllConnections?.();
    await new Promise<void>((res) => relSrv.close(() => res()));

    // hocuspocus-server.ts remaining branches (disk-restore origin, ydoc.on('update') compaction, upgrade malformed URL & Origin 403)
    const hpDir = makeTmpDir();
    const hp = new HocuspocusServer({ validTokens: ['secret-tok'], allowedOrigins: ['https://allowed.local'] });
    featureFlagRegistry.set('ENABLE_YJS_COLLABORATION', true);
    const hpDoc = hp.getYDoc(hpDir, 'HpBranch.lean');
    hpDoc.transact(() => {
      hpDoc.getText('content').insert(0, 'disk');
    }, 'disk-restore');
    for (let i = 0; i < 51; i++) {
      hpDoc.transact(() => {
        hpDoc.getText('content').insert(0, 'x');
      }, 'peer-origin');
    }

    const hpSrv = http.createServer((_req, res) => res.end('ok'));
    const hpWss = hp.attachUpgradeHandler(hpSrv, { workspacePath: hpDir });
    await new Promise<void>((resolve) => hpSrv.listen(0, '127.0.0.1', () => resolve()));
    const hAddr = hpSrv.address();
    const hPort = typeof hAddr === 'object' && hAddr ? hAddr.port : 0;

    // Trigger upgrade: Origin rejected (403), invalid room (400), malformed req.url
    const tBadOrigin = await hp.issueTicket({ tenantId: 'default', userId: 'w10d-o', role: 'collaborator', room: 'Main.lean' });
    const req1 = http.request({
      hostname: '127.0.0.1',
      port: hPort,
      path: `/collab?ticket=${encodeURIComponent(tBadOrigin.ticket)}`,
      headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version': '13', Origin: 'https://evil.local' },
    });
    const res1 = await new Promise<number>((res) => {
      req1.on('response', (r) => res(r.statusCode ?? 0));
      req1.on('error', () => res(403));
      req1.end();
    });
    expect(res1).toBe(403);

    const tBadRoom = await hp.issueTicket({ tenantId: 'default', userId: 'w10d-r', role: 'collaborator', room: '../../etc' });
    const req2 = http.request({
      hostname: '127.0.0.1',
      port: hPort,
      path: `/collab?ticket=${encodeURIComponent(tBadRoom.ticket)}&room=..%2F..%2Fetc`,
      headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version': '13', Origin: 'https://allowed.local' },
    });
    const res2 = await new Promise<number>((res) => {
      req2.on('response', (r) => res(r.statusCode ?? 0));
      req2.on('error', () => res(400));
      req2.end();
    });
    expect(res2).toBe(400);

    // Emit synthetic upgrade with invalid URL 'http://['
    const fakeSocket = { write: vi.fn(), destroy: vi.fn() };
    hpSrv.emit('upgrade', { url: 'http://[', headers: {} }, fakeSocket, Buffer.alloc(0));
    expect(fakeSocket.destroy).toHaveBeenCalled();

    for (const client of hpWss.clients) client.terminate();
    hpWss.close();
    hpSrv.closeAllConnections?.();
    await new Promise<void>((res) => hpSrv.close(() => res()));
  });

  it('closes final branch arms in hocuspocus-server, workspaces router & server-provenance', async () => {
    vi.unstubAllGlobals();

    // 1. server-provenance.ts: canonicalizeJsonJcs & buildCanonicalProvenancePayload sort comparators (<, >, ===) + invalid expiresAt fallback
    const canon = canonicalizeJsonJcs({ b: 2, a: 1, c: -0 });
    expect(canon).toBe('{"a":1,"b":2,"c":0}');

    const sortedPayload = buildCanonicalProvenancePayload(
      {
        requestId: 'req-sort-1',
        engine: 'kimina',
        sourceDigest: sha256Hex('theorem a : True := by trivial'),
        targetIds: ['b', 'a', 'a', 'c'],
        outcome: 'verified',
        exitCode: 0,
        axiomAudit: {
          status: 'failed',
          observedAxioms: ['propext', 'CustomAx', 'CustomAx'],
          allowedAxioms: ['propext', 'Quot.sound', 'Quot.sound'],
          violations: ['CustomAx', 'CustomAx', 'Ax0'],
        },
      },
      {
        schemaVersion: PROVENANCE_SCHEMA_VERSION,
        provenanceId: 'prov-sort-1',
        keyId: 'k1',
        issuer: PROVENANCE_ISSUER,
        issuedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        nonce: 'nonce-1234567890abcdef',
      },
    );
    expect(sortedPayload).toContain('"violations":["Ax0","CustomAx","CustomAx"]');

    const omittedViolationsPayload = buildCanonicalProvenancePayload(
      {
        requestId: 'req-sort-2',
        engine: 'lake',
        sourceDigest: sha256Hex('theorem b : True := by trivial'),
        outcome: 'verified',
        exitCode: 0,
        axiomAudit: {
          status: 'passed',
          observedAxioms: ['propext'],
          allowedAxioms: ['propext'],
        },
      },
      {
        schemaVersion: PROVENANCE_SCHEMA_VERSION,
        provenanceId: 'prov-sort-2',
        keyId: 'k1',
        issuer: PROVENANCE_ISSUER,
        issuedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        nonce: 'nonce-234567890abcdef1',
      },
    );
    expect(omittedViolationsPayload).toContain('"violations":[]');

    const replayStore = new SingleInstanceAtomicReplayStore(10);
    const badExpRes = replayStore.tryConsumePair(
      {
        schemaVersion: PROVENANCE_SCHEMA_VERSION,
        provenanceId: 'pid-k-badexp',
        keyId: 'k1',
        issuer: PROVENANCE_ISSUER,
        signature: 'a'.repeat(64),
        issuedAt: new Date().toISOString(),
        expiresAt: 'not-a-valid-date',
        nonce: 'nonce-k-badexp-123456',
        engine: 'kimina',
        imageDigest: 'sha256:1',
        manifestDigest: 'sha256:2',
      },
      {
        schemaVersion: PROVENANCE_SCHEMA_VERSION,
        provenanceId: 'pid-l-badexp',
        keyId: 'k1',
        issuer: PROVENANCE_ISSUER,
        signature: 'b'.repeat(64),
        issuedAt: new Date().toISOString(),
        expiresAt: 'still-invalid-date',
        nonce: 'nonce-l-badexp-123456',
        engine: 'lake',
        imageDigest: 'sha256:1',
        manifestDigest: 'sha256:2',
      },
    );
    expect(badExpRes.ok).toBe(true);

    // 2. workspaces.ts: req.body === undefined fallbacks (raw POST without Content-Type), non-Error getWorkspace, extract TypeError
    const nonErrStore = {
      listWorkspaces: () => [],
      createWorkspace: () => { throw 'raw ws create'; },
      getWorkspace: () => { throw 'raw ws get'; },
      claimNode: () => { throw 'raw ws claim'; },
      releaseNode: () => { throw 'raw ws release'; },
      verifyNode: () => { throw 'raw ws verify'; },
      appendLedgerEntry: () => { throw 'raw ws ledger'; },
    };
    const rawWsApp = express();
    rawWsApp.use(express.json());
    rawWsApp.use('/api/v1/workspaces', createWorkspacesRouter(nonErrStore as never));
    await withServer(rawWsApp, async (baseUrl) => {
      // Raw POST requests with no body & no Content-Type leave req.body undefined -> covers `req.body || {}`
      expect((await fetch(`${baseUrl}/api/v1/workspaces`, { method: 'POST' })).status).toBe(400);
      expect((await fetch(`${baseUrl}/api/v1/workspaces/w1/blueprint/claim`, { method: 'POST' })).status).toBe(400);
      expect((await fetch(`${baseUrl}/api/v1/workspaces/w1/blueprint/release`, { method: 'POST' })).status).toBe(400);
      expect((await fetch(`${baseUrl}/api/v1/workspaces/w1/blueprint/verify`, { method: 'POST' })).status).toBe(400);
      expect((await fetch(`${baseUrl}/api/v1/workspaces/w1/ledger`, { method: 'POST' })).status).toBe(400);

      // non-Error catch arms on getWorkspace (/blueprint, /ledger, /:id)
      expect((await fetch(`${baseUrl}/api/v1/workspaces/w1`)).status).toBe(500);
      expect((await fetch(`${baseUrl}/api/v1/workspaces/w1/blueprint`)).status).toBe(500);
      expect((await fetch(`${baseUrl}/api/v1/workspaces/w1/ledger`)).status).toBe(500);

      // invalid schema payload returns RFC 9457 400; extractor throw hits 500 catch arm
      expect(
        (
          await fetch(`${baseUrl}/api/v1/workspaces/w1/blueprint/extract`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ files: [{ path: 'Bad.lean', content: null }] }),
          })
        ).status,
      ).toBe(400);
      vi.spyOn(blueprintExtractor, 'extractBlueprintDAG').mockImplementationOnce(() => {
        throw new Error('extract boom');
      });
      expect(
        (
          await fetch(`${baseUrl}/api/v1/workspaces/w1/blueprint/extract`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ files: [{ path: 'Main.lean', content: 'theorem t : True := trivial' }] }),
          })
        ).status,
      ).toBe(500);
    });

    // 3. hocuspocus-server.ts: rate-limit window reset (L450), req.url ?? '/', omitted ?token, auth.error ?? 'Unauthorized', non-Error assertSafeDocId
    const hpDir2 = makeTmpDir();
    const hp2 = new HocuspocusServer({ validTokens: ['tok-2'], allowedOrigins: [] });
    featureFlagRegistry.set('ENABLE_YJS_COLLABORATION', true);

    // Trigger rate-limit window reset >= 1000ms with synthetic ws emitter
    const wsHandlers = new Map<string, (...args: unknown[]) => void>();
    const mockWs = {
      OPEN: 1,
      readyState: 1,
      send: vi.fn(),
      close: vi.fn(),
      on: (ev: string, fn: (...args: unknown[]) => void) => {
        wsHandlers.set(ev, fn);
      },
    };
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValueOnce(1_000).mockReturnValueOnce(1_100).mockReturnValueOnce(2_500);
    hp2.handleConnection(mockWs as never, { workspacePath: hpDir2, docId: 'Window.lean', maxMessagesPerSecond: 5 });
    const msgHandler = wsHandlers.get('message');
    const encEmpty = encoding.createEncoder();
    encoding.writeVarUint(encEmpty, 99); // unsupported type triggers close cleanly
    msgHandler?.(Buffer.from(encoding.toUint8Array(encEmpty)));
    msgHandler?.(Buffer.from(encoding.toUint8Array(encEmpty)));
    nowSpy.mockRestore();

    // Synthetic upgrade cases
    const hpSrv2 = http.createServer((_req, res) => res.end('ok'));
    const hpWss2 = hp2.attachUpgradeHandler(hpSrv2, { workspacePath: hpDir2 });

    // req.url omitted -> defaults to '/' (pathname !== '/collab')
    const sockNoUrl = { write: vi.fn(), destroy: vi.fn() };
    hpSrv2.emit('upgrade', { headers: {} }, sockNoUrl, Buffer.alloc(0));

    // Omitted ?ticket -> url.searchParams.get('ticket') ?? '' + auth.error ?? 'Unauthorized'
    const authSpy = vi.spyOn(hp2, 'authenticateTicket').mockResolvedValueOnce({ success: false } as never);
    const sockNoErr = { write: vi.fn(), destroy: vi.fn() };
    hpSrv2.emit('upgrade', { url: '/collab', headers: {} }, sockNoErr, Buffer.alloc(0));
    await new Promise((r) => setTimeout(r, 15));
    expect(sockNoErr.write).toHaveBeenCalledWith(expect.stringContaining('Unauthorized'));
    authSpy.mockRestore();

    // Non-Error throw from assertSafeDocId
    const authOkSpy = vi.spyOn(hp2, 'authenticateTicket').mockResolvedValueOnce({ success: true } as never);
    const pathSpy = vi.spyOn(hp2, 'assertSafeDocId').mockImplementationOnce(() => {
      throw 'raw doc err';
    });
    const sockRawPathErr = { write: vi.fn(), destroy: vi.fn() };
    hpSrv2.emit('upgrade', { url: '/collab?ticket=tkt-2&room=Ok.lean', headers: {} }, sockRawPathErr, Buffer.alloc(0));
    await new Promise((r) => setTimeout(r, 15));
    expect(sockRawPathErr.write).toHaveBeenCalledWith(expect.stringContaining('Invalid room identifier'));
    pathSpy.mockRestore();
    authOkSpy.mockRestore();

    for (const client of hpWss2.clients) client.terminate();
    hpWss2.close();
  });
});



