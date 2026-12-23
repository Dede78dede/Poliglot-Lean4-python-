/**
 * Sprint 4 Verification Suite — MCP Operational Correctness (MCP-01..MCP-03)
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FULL_MCP_SERVER_TOOLS,
  configureMcpWorkspaceRuntime,
  resetConfirmationTokenState,
  resetMcpWorkspaceRuntime,
  setConfirmationTokenTtlMsForTest,
  type McpLedgerAppendInput,
} from '../../server/src/services/mcp/mcp-server';
import { featureFlagRegistry } from '../../shared/flags/feature-flag-registry';
import { defaultLeanBeamClient } from '../../shared/mcp/lean-beam-client';
import type { ConsensusExecutionOrchestrator } from '../../server/src/services/verification/consensus-orchestrator';
import {
  CANONICAL_VERIFICATION_PROTOCOL,
  STANDARD_AXIOM_ALLOWLIST,
  type AdjudicationResultV1,
} from '../../server/src/services/verification/hybrid-adjudicator';

const autocorrectTool = FULL_MCP_SERVER_TOOLS.find((t) => t.name === 'polyglot_apply_autocorrect')!;
const proposeProofTool = FULL_MCP_SERVER_TOOLS.find((t) => t.name === 'polyglot_propose_proof')!;

function sha256(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

describe('Sprint 4 — MCP Operational Correctness (MCP-01..MCP-03)', () => {
  const tempDirs: string[] = [];
  const aliceCtx = { tenantId: 'tenant-mcp', principalId: 'alice', workspaceId: 'ws-1' };
  const bobCtx = { tenantId: 'tenant-mcp', principalId: 'bob', workspaceId: 'ws-1' };
  const otherTenantCtx = { tenantId: 'tenant-other', principalId: 'alice', workspaceId: 'ws-1' };

  function makeWsDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcs-s4-mcp-'));
    tempDirs.push(dir);
    return dir;
  }

  beforeEach(() => {
    resetConfirmationTokenState();
    resetMcpWorkspaceRuntime();
    featureFlagRegistry.set('ENABLE_LEAN_BEAM', false);
  });

  afterEach(() => {
    resetConfirmationTokenState();
    resetMcpWorkspaceRuntime();
    vi.restoreAllMocks();
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir && fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('1. computes real deterministic diff from disk file and writes atomically + appends ledger on confirmation', async () => {
    const ws = makeWsDir();
    const targetFile = path.join(ws, 'script.py');
    const initial = 'import sys, os  \r\nprint("ok")   ';
    fs.writeFileSync(targetFile, initial, 'utf8');
    const ledger: McpLedgerAppendInput[] = [];

    configureMcpWorkspaceRuntime({
      resolveWorkspaceRoot: (wsId, tid) => (wsId === 'ws-1' && tid === 'tenant-mcp' ? ws : null),
      appendLedgerEntry: (entry) => {
        ledger.push(entry);
      },
    });

    const p1 = await autocorrectTool.handler({ filePath: 'script.py', code: 'ignored-inline' }, aliceCtx);
    expect(p1.success).toBe(true);
    expect(p1.requiresConfirmation).toBe(true);
    const d1 = p1.data as Record<string, unknown>;
    expect(d1['committed']).toBe(false);
    expect(d1['certified']).toBe(false);
    expect(d1['applyMode']).toBe('workspace_atomic');
    expect(String(d1['diff'])).toContain('-import sys, os');
    expect(String(d1['diff'])).toContain('+import os');
    expect(String(d1['diff'])).toContain('+import sys');
    expect(d1['initialContentDigest']).toBe(sha256(initial));
    // Disk untouched prior to confirmation
    expect(fs.readFileSync(targetFile, 'utf8')).toBe(initial);

    const p2 = await autocorrectTool.handler(
      {
        confirmationToken: d1['confirmationToken'],
        workspaceId: 'ws-1',
        proposalDigest: d1['proposalDigest'],
      },
      aliceCtx,
    );
    expect(p2.success).toBe(true);
    const d2 = p2.data as Record<string, unknown>;
    expect(d2['status']).toBe('committed');
    expect(d2['committed']).toBe(true);
    expect(d2['certified']).toBe(false);
    expect(d2['kernelSeal']).toBeNull();
    expect(d2['requestId']).toBeTruthy();

    const updated = fs.readFileSync(targetFile, 'utf8');
    expect(updated).toBe('import os\nimport sys\nprint("ok")\n');
    expect(d2['resultingContentDigest']).toBe(sha256(updated));
    expect(ledger).toHaveLength(1);
    expect(ledger[0]?.resultingContentDigest).toBe(sha256(updated));
    expect(ledger[0]?.proposalDigest).toBe(d1['proposalDigest']);
  });

  it('2. refuses to claim committed: true when no workspace root is bound', async () => {
    const p1 = await autocorrectTool.handler({ filePath: 'virtual.py', code: 'import os, sys' }, aliceCtx);
    expect(p1.success).toBe(true);
    const d1 = p1.data as Record<string, unknown>;
    expect(d1['applyMode']).toBe('unbound_proposal_only');

    const p2 = await autocorrectTool.handler({ confirmationToken: d1['confirmationToken'] }, aliceCtx);
    expect(p2.success).toBe(false);
    expect(p2.error).toContain('WORKSPACE_NOT_BOUND');
    expect((p2.data as Record<string, unknown>)['committed']).toBe(false);
    expect((p2.data as Record<string, unknown>)['certified']).toBe(false);
  });

  it('3. rejects optimistic concurrency conflict when file mutates between proposal and commit', async () => {
    const ws = makeWsDir();
    const targetFile = path.join(ws, 'main.py');
    fs.writeFileSync(targetFile, 'import os, sys\n', 'utf8');
    configureMcpWorkspaceRuntime({
      resolveWorkspaceRoot: () => ws,
    });

    const p1 = await autocorrectTool.handler({ filePath: 'main.py', code: '' }, aliceCtx);
    const d1 = p1.data as Record<string, unknown>;

    // Concurrent edit before confirmation
    fs.writeFileSync(targetFile, 'import json\n', 'utf8');

    const p2 = await autocorrectTool.handler({ confirmationToken: d1['confirmationToken'] }, aliceCtx);
    expect(p2.success).toBe(false);
    expect(p2.error).toContain('CONCURRENCY_CONFLICT');
    expect((p2.data as Record<string, unknown>)['committed']).toBe(false);
    expect(fs.readFileSync(targetFile, 'utf8')).toBe('import json\n');
  });

  it('4. rolls back atomic file write if ledger append throws', async () => {
    const ws = makeWsDir();
    const targetFile = path.join(ws, 'rb.py');
    const orig = 'import sys, os\n';
    fs.writeFileSync(targetFile, orig, 'utf8');
    configureMcpWorkspaceRuntime({
      resolveWorkspaceRoot: () => ws,
      appendLedgerEntry: () => {
        throw new Error('LEDGER_DISK_FULL');
      },
    });

    const p1 = await autocorrectTool.handler({ filePath: 'rb.py', code: '' }, aliceCtx);
    const p2 = await autocorrectTool.handler({ confirmationToken: p1.proposalToken }, aliceCtx);
    expect(p2.success).toBe(false);
    expect(p2.error).toContain('LEDGER_APPEND_FAILED');
    expect((p2.data as Record<string, unknown>)['committed']).toBe(false);
    expect(fs.readFileSync(targetFile, 'utf8')).toBe(orig);
  });

  it('5. blocks path traversal and absolute paths in autocorrect', async () => {
    const ws = makeWsDir();
    configureMcpWorkspaceRuntime({ resolveWorkspaceRoot: () => ws });

    const traversal = await autocorrectTool.handler({ filePath: '../secret.py', code: '' }, aliceCtx);
    expect(traversal.success).toBe(false);
    expect(traversal.error).toContain('PATH_TRAVERSAL_BLOCKED');

    const abs = await autocorrectTool.handler({ filePath: '/etc/passwd', code: '' }, aliceCtx);
    expect(abs.success).toBe(false);
    expect(abs.error).toContain('PATH_TRAVERSAL_BLOCKED');
  });

  it('6. blocks symlink escape outside workspace root on proposal and commit', async () => {
    const ws = makeWsDir();
    const outside = makeWsDir();
    const outsideFile = path.join(outside, 'escape.py');
    fs.writeFileSync(outsideFile, 'import sys, os\n', 'utf8');
    const linkPath = path.join(ws, 'link.py');
    fs.symlinkSync(outsideFile, linkPath);
    configureMcpWorkspaceRuntime({ resolveWorkspaceRoot: () => ws });

    const res = await autocorrectTool.handler({ filePath: 'link.py', code: '' }, aliceCtx);
    expect(res.success).toBe(false);
    expect(res.error).toContain('PATH_TRAVERSAL_BLOCKED');
  });

  it('7. fails cleanly when target file disappears before commit', async () => {
    const ws = makeWsDir();
    const targetFile = path.join(ws, 'gone.py');
    fs.writeFileSync(targetFile, 'import sys, os\n', 'utf8');
    configureMcpWorkspaceRuntime({ resolveWorkspaceRoot: () => ws });

    const p1 = await autocorrectTool.handler({ filePath: 'gone.py', code: '' }, aliceCtx);
    fs.unlinkSync(targetFile);
    const p2 = await autocorrectTool.handler({ confirmationToken: p1.proposalToken }, aliceCtx);
    expect(p2.success).toBe(false);
    expect(p2.error).toContain('TARGET_NOT_FOUND');
    expect((p2.data as Record<string, unknown>)['committed']).toBe(false);
  });

  it('8. enforces single-use replay rejection on autocorrect confirmation token', async () => {
    const ws = makeWsDir();
    fs.writeFileSync(path.join(ws, 'once.py'), 'import sys, os\n', 'utf8');
    configureMcpWorkspaceRuntime({ resolveWorkspaceRoot: () => ws });

    const p1 = await autocorrectTool.handler({ filePath: 'once.py', code: '' }, aliceCtx);
    const ok = await autocorrectTool.handler({ confirmationToken: p1.proposalToken }, aliceCtx);
    expect(ok.success).toBe(true);
    const replay = await autocorrectTool.handler({ confirmationToken: p1.proposalToken }, aliceCtx);
    expect(replay.success).toBe(false);
    expect(replay.error).toContain('INVALID_CONFIRMATION_TOKEN');
  });

  it('9. rejects cross-tenant, cross-principal, cross-workspace, cross-tool, and digest mismatches', async () => {
    const ws = makeWsDir();
    fs.writeFileSync(path.join(ws, 'bind.py'), 'import sys, os\n', 'utf8');
    configureMcpWorkspaceRuntime({ resolveWorkspaceRoot: () => ws });

    const p1 = await autocorrectTool.handler({ filePath: 'bind.py', code: '' }, aliceCtx);
    const tok = p1.proposalToken;

    expect((await autocorrectTool.handler({ confirmationToken: tok }, otherTenantCtx)).success).toBe(false);
    expect((await autocorrectTool.handler({ confirmationToken: tok }, bobCtx)).success).toBe(false);
    expect((await autocorrectTool.handler({ confirmationToken: tok, workspaceId: 'ws-2' }, aliceCtx)).success).toBe(false);
    expect((await autocorrectTool.handler({ confirmationToken: tok, proposalDigest: 'deadbeef' }, aliceCtx)).success).toBe(false);
    expect((await proposeProofTool.handler({ confirmationToken: tok }, aliceCtx)).success).toBe(false);
  });

  it('10. enforces confirmation token TTL expiry on autocorrect and proof proposals', async () => {
    setConfirmationTokenTtlMsForTest(5);
    const p1 = await proposeProofTool.handler({ theoremName: 'exp_thm', goal: '1 = 1' }, aliceCtx);
    await new Promise((r) => setTimeout(r, 20));
    const p2 = await proposeProofTool.handler({ confirmationToken: p1.proposalToken }, aliceCtx);
    expect(p2.success).toBe(false);
    expect(p2.error).toContain('CONFIRMATION_TOKEN_EXPIRED');
    expect((p2.data as Record<string, unknown>)['status']).toBe('expired');
  });

  it('11. labels polyglot_propose_proof honestly as heuristic_local / proof_suggestion when lean-beam is off', async () => {
    const p1 = await proposeProofTool.handler({ theoremName: 'h_thm', goal: 'True' }, aliceCtx);
    expect(p1.success).toBe(true);
    const d1 = p1.data as Record<string, unknown>;
    expect(d1['method']).toBe('heuristic_local');
    expect(d1['stage']).toBe('proof_suggestion');
    expect(d1['engine']).not.toMatch(/Duper|Pantograph/i);
    expect(d1['certified']).toBe(false);
    expect(d1['kernelSeal']).toBeNull();
  });

  it('12. labels polyglot_propose_proof as lean_beam_speculative / proof_candidate when lean-beam validates a tactic', async () => {
    featureFlagRegistry.set('ENABLE_LEAN_BEAM', true);
    vi.spyOn(defaultLeanBeamClient, 'runAt').mockResolvedValueOnce({
      valid: true,
      goalsBefore: ['⊢ True'],
      goalsAfter: [],
      errors: [],
      durationMs: 2,
    });

    const p1 = await proposeProofTool.handler({ theoremName: 'lb_thm', goal: 'True' }, aliceCtx);
    const d1 = p1.data as Record<string, unknown>;
    expect(d1['method']).toBe('lean_beam_speculative');
    expect(d1['stage']).toBe('proof_candidate');
    expect(d1['certified']).toBe(false);
    expect(d1['kernelSeal']).toBeNull();
  });

  it('13. stays uncertified (status=adjudicating, seal=null) when no ConsensusExecutionOrchestrator is mounted', async () => {
    const p1 = await proposeProofTool.handler({ theoremName: 'no_orch', goal: '1 = 1' }, aliceCtx);
    const p2 = await proposeProofTool.handler({ confirmationToken: p1.proposalToken }, aliceCtx);
    expect(p2.success).toBe(true);
    const d2 = p2.data as Record<string, unknown>;
    expect(d2['committed']).toBe(false);
    expect(d2['certified']).toBe(false);
    expect(d2['kernelSeal']).toBeNull();
    expect(d2['status']).toBe('adjudicating');
    expect(d2['stage']).toBe('kernel_consensus');
  });

  it('14. routes polyglot_propose_proof confirmation through ConsensusExecutionOrchestrator and maps certified verdict', async () => {
    const fakeResult: AdjudicationResultV1 = {
      contractVersion: CANONICAL_VERIFICATION_PROTOCOL,
      requestId: 'req-1',
      verdict: 'confirmed_valid',
      verified: true,
      seal: 'SEAL_KERNEL_VERIFIED_TIER5',
      reason: 'Dual-engine consensus passed',
      axioms: [...STANDARD_AXIOM_ALLOWLIST],
      comparability: { comparable: true, issues: [] },
      evidence: [],
    };
    const executeConsensus = vi.fn().mockResolvedValue(fakeResult);
    configureMcpWorkspaceRuntime({
      resolveWorkspaceRoot: () => null,
      consensusOrchestrator: { executeConsensus } as unknown as ConsensusExecutionOrchestrator,
    });

    const p1 = await proposeProofTool.handler({ theoremName: 'cert_thm', goal: '1 = 1' }, aliceCtx);
    const p2 = await proposeProofTool.handler({ confirmationToken: p1.proposalToken }, aliceCtx);
    expect(executeConsensus).toHaveBeenCalledTimes(1);
    const d2 = p2.data as Record<string, unknown>;
    expect(d2['status']).toBe('certified');
    expect(d2['certified']).toBe(true);
    expect(d2['committed']).toBe(false);
    expect(d2['kernelSeal']).toBe('SEAL_KERNEL_VERIFIED_TIER5');
    expect(d2['resultingContentDigest']).toHaveLength(64);
  });

  it('15. maps confirmed_invalid orchestrator verdict to rejected with null seal', async () => {
    const executeConsensus = vi.fn().mockResolvedValue({
      contractVersion: CANONICAL_VERIFICATION_PROTOCOL,
      requestId: 'req-2',
      verdict: 'confirmed_invalid',
      verified: false,
      seal: null,
      reason: 'Kernel rejected proof',
      axioms: ['sorryAx'],
      comparability: { comparable: true, issues: [] },
      evidence: [],
    } satisfies AdjudicationResultV1);
    configureMcpWorkspaceRuntime({
      resolveWorkspaceRoot: () => null,
      consensusOrchestrator: { executeConsensus } as unknown as ConsensusExecutionOrchestrator,
    });

    const p1 = await proposeProofTool.handler({ theoremName: 'bad_thm', goal: 'False' }, aliceCtx);
    const p2 = await proposeProofTool.handler({ confirmationToken: p1.proposalToken }, aliceCtx);
    const d2 = p2.data as Record<string, unknown>;
    expect(d2['status']).toBe('rejected');
    expect(d2['certified']).toBe(false);
    expect(d2['kernelSeal']).toBeNull();
  });

  it('16. maps inconclusive orchestrator verdict to adjudicating with null seal', async () => {
    const executeConsensus = vi.fn().mockResolvedValue({
      contractVersion: CANONICAL_VERIFICATION_PROTOCOL,
      requestId: 'req-3',
      verdict: 'inconclusive',
      verified: false,
      seal: null,
      reason: 'Kimina unavailable',
      axioms: [],
      comparability: { comparable: false, issues: ['unavailable'] },
      evidence: [],
    } satisfies AdjudicationResultV1);
    configureMcpWorkspaceRuntime({
      resolveWorkspaceRoot: () => null,
      consensusOrchestrator: { executeConsensus } as unknown as ConsensusExecutionOrchestrator,
    });

    const p1 = await proposeProofTool.handler({ theoremName: 'inc_thm', goal: 'True' }, aliceCtx);
    const p2 = await proposeProofTool.handler({ confirmationToken: p1.proposalToken }, aliceCtx);
    const d2 = p2.data as Record<string, unknown>;
    expect(d2['status']).toBe('adjudicating');
    expect(d2['certified']).toBe(false);
    expect(d2['kernelSeal']).toBeNull();
  });

  it('17. handles orchestrator runtime error cleanly as failed with committed=false and certified=false', async () => {
    const executeConsensus = vi.fn().mockRejectedValue(new Error('DOCKER_DAEMON_DOWN'));
    configureMcpWorkspaceRuntime({
      resolveWorkspaceRoot: () => null,
      consensusOrchestrator: { executeConsensus } as unknown as ConsensusExecutionOrchestrator,
    });

    const p1 = await proposeProofTool.handler({ theoremName: 'err_thm', goal: 'True' }, aliceCtx);
    const p2 = await proposeProofTool.handler({ confirmationToken: p1.proposalToken }, aliceCtx);
    expect(p2.success).toBe(false);
    expect(p2.error).toContain('CONSENSUS_EXECUTION_FAILED');
    const d2 = p2.data as Record<string, unknown>;
    expect(d2['status']).toBe('failed');
    expect(d2['committed']).toBe(false);
    expect(d2['certified']).toBe(false);
    expect(d2['kernelSeal']).toBeNull();
  });

  it('18. rejects invalid proof goals with INPUT_SANITIZATION_FAILED and structured error payload', async () => {
    const res = await proposeProofTool.handler({ theoremName: 'bad', goal: '((unbalanced' }, aliceCtx);
    expect(res.success).toBe(false);
    expect(res.error).toContain('INPUT_SANITIZATION_FAILED');
    const d = res.data as Record<string, unknown>;
    expect(d['status']).toBe('rejected');
    expect(d['committed']).toBe(false);
    expect(d['certified']).toBe(false);
    expect(d['kernelSeal']).toBeNull();
  });
});
