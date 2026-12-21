// @vitest-environment jsdom
/**
 * Sprint 4 Consensus UI Wiring Tests
 *
 * Covers:
 * 1. `executeLeanConsensus`: positive Tier-5 seal, HTTP 422 preflight block,
 *    `confirmed_invalid` rejection, `unconfirmed`, tampered/partial server
 *    response downgrade, invalid schema, HTTP 408 timeout, network abort/failure.
 * 2. `multiKernelVerifier.verifyViaServerConsensus` & `verifyMultiKernel({ serverConsensus: true })`.
 * 3. `ExecutionStatusPane` & `OutputPane` distinct epistemic badges/banners for all Lean levels.
 */

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { executeLeanConsensus } from '../../src/services/lean-executor';
import { multiKernelVerifier } from '../../src/services/verification/multi-kernel-verifier';
import { ExecutionStatusPane } from '../../src/components/shell/ExecutionStatusPane';
import { OutputPane } from '../../src/components/OutputPane';
import { ExecutionError, type ExecutionResult, type ExecutionState } from '../../src/types/execution';
import { sha256HexSync } from '../../shared/crypto/sha256';
import * as apiClient from '../../src/services/auth/api-client';
import type { UsePyodideReturn } from '../../src/hooks/usePyodide';

const SAMPLE_CODE = 'theorem sprint4_ok : True := by trivial';

function makePyodideStub(): UsePyodideReturn {
  return {
    status: 'ready',
    execute: vi.fn(),
    resetWorker: vi.fn(),
    canInterruptCooperatively: false,
    verifiedSha256: true,
    cacheSource: 'opfs',
  } as unknown as UsePyodideReturn;
}

function makeConsensusPayload(overrides: Record<string, unknown> = {}) {
  return {
    protocolVersion: 'polyglot.verification.v1',
    requestId: 'req-s4-1',
    verdict: 'confirmed_valid',
    verified: true,
    seal: 'SEAL_KERNEL_VERIFIED_TIER5',
    axiomPolicyCompliance: true,
    enginesConsulted: ['kimina', 'lake_runner'],
    consensusAchieved: true,
    reason: 'Both independent engines confirmed proof with allowed axioms.',
    diagnostics: [],
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Sprint 4 executeLeanConsensus', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('sends canonical sourceDigest and certifies only when every server adjudication field agrees', async () => {
    const fetchSpy = vi
      .spyOn(apiClient, 'authorizedFetch')
      .mockResolvedValueOnce(jsonResponse(makeConsensusPayload()));

    const res = await executeLeanConsensus({
      language: 'lean4',
      code: SAMPLE_CODE,
      timeoutMs: 12_000,
      toolchain: 'v4.35.0-rc4',
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [, init] = fetchSpy.mock.calls[0]!;
    const sentBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    expect(sentBody.protocolVersion).toBe('polyglot.verification.v1');
    expect(sentBody.sourceDigest).toBe(sha256HexSync(SAMPLE_CODE));
    expect(sentBody.requireConsensus).toBe(true);
    expect(sentBody.kiminaEvidence).toBeUndefined();
    expect(sentBody.lakeEvidence).toBeUndefined();
    expect((sentBody.environment as { leanToolchain: string }).leanToolchain).toBe('v4.35.0-rc4');

    expect(res.executionLevel).toBe('consensus_certified');
    expect(res.verified).toBe(true);
    expect(res.certification).toBe('SEAL_KERNEL_VERIFIED_TIER5');
    expect(res.status).toBe('success');
    expect(res.success).toBe(true);
    expect(res.enginesConsulted).toEqual(['kimina', 'lake_runner']);
  });

  it('maps HTTP 422 preflight rejection to preflight_blocked without certifying', async () => {
    vi.spyOn(apiClient, 'authorizedFetch').mockResolvedValueOnce(
      jsonResponse({ title: 'Preflight Rejected', detail: 'Forbidden sorry token detected.' }, 422),
    );

    const res = await executeLeanConsensus({
      language: 'lean4',
      code: 'theorem t : False := by sorry',
      timeoutMs: 10_000,
    });

    expect(res.executionLevel).toBe('preflight_blocked');
    expect(res.verified).toBe(false);
    expect(res.certification).toBeNull();
    expect(res.status).toBe('error');
    expect(res.enginesConsulted).toEqual([]);
    expect(res.stderr).toContain('Forbidden sorry token detected.');
  });

  it('maps confirmed_invalid to consensus_rejected', async () => {
    vi.spyOn(apiClient, 'authorizedFetch').mockResolvedValueOnce(
      jsonResponse(
        makeConsensusPayload({
          verdict: 'confirmed_invalid',
          verified: false,
          seal: null,
          axiomPolicyCompliance: false,
          consensusAchieved: false,
          reason: 'Forbidden axiom Lean.ofReduceBool used.',
          diagnostics: [{ message: 'Axiom violation on line 2' }],
        }),
      ),
    );

    const res = await executeLeanConsensus({
      language: 'lean4',
      code: SAMPLE_CODE,
      timeoutMs: 10_000,
    });

    expect(res.executionLevel).toBe('consensus_rejected');
    expect(res.verified).toBe(false);
    expect(res.certification).toBeNull();
    expect(res.exitCode).toBe(1);
    expect(res.stderr).toContain('Axiom violation on line 2');
  });

  it('maps unconfirmed to consensus_unconfirmed and downgrades tampered/partial server responses', async () => {
    const cases = [
      makeConsensusPayload({
        verdict: 'unconfirmed',
        verified: false,
        seal: null,
        consensusAchieved: false,
        axiomPolicyCompliance: false,
        enginesConsulted: [],
        reason: 'Engines unavailable',
      }),
      // Tampered: verified=true but missing Tier-5 seal
      makeConsensusPayload({ seal: null }),
      // Tampered: verified=true + seal but consensusAchieved=false
      makeConsensusPayload({ consensusAchieved: false }),
      // Tampered: verified=true + seal but axiomPolicyCompliance=false
      makeConsensusPayload({ axiomPolicyCompliance: false }),
    ];

    for (const payload of cases) {
      vi.spyOn(apiClient, 'authorizedFetch').mockResolvedValueOnce(jsonResponse(payload));
      const res = await executeLeanConsensus({
        language: 'lean4',
        code: SAMPLE_CODE,
        timeoutMs: 10_000,
      });
      expect(res.executionLevel).toBe('consensus_unconfirmed');
      expect(res.verified).toBe(false);
      expect(res.certification).toBeNull();
      expect(res.success).toBe(false);
    }
  });

  it('throws ExecutionError on invalid schema, HTTP 408 timeout, and network failures', async () => {
    vi.spyOn(apiClient, 'authorizedFetch').mockResolvedValueOnce(jsonResponse({ unexpected: true }));
    await expect(
      executeLeanConsensus({ language: 'lean4', code: SAMPLE_CODE, timeoutMs: 5_000 }),
    ).rejects.toMatchObject({ code: 'LEAN_EXECUTION_FAILED' });

    vi.spyOn(apiClient, 'authorizedFetch').mockResolvedValueOnce(
      jsonResponse({ detail: 'Timed out' }, 408),
    );
    await expect(
      executeLeanConsensus({ language: 'lean4', code: SAMPLE_CODE, timeoutMs: 5_000 }),
    ).rejects.toMatchObject({ code: 'LEAN_TIMEOUT' });

    const abortErr = new Error('aborted');
    abortErr.name = 'AbortError';
    vi.spyOn(apiClient, 'authorizedFetch').mockRejectedValueOnce(abortErr);
    await expect(
      executeLeanConsensus({ language: 'lean4', code: SAMPLE_CODE, timeoutMs: 5_000 }),
    ).rejects.toMatchObject({ code: 'LEAN_TIMEOUT' });

    vi.spyOn(apiClient, 'authorizedFetch').mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(
      executeLeanConsensus({ language: 'lean4', code: SAMPLE_CODE, timeoutMs: 5_000 }),
    ).rejects.toMatchObject({ code: 'LEAN_BACKEND_UNREACHABLE' });
  });
});

describe('Sprint 4 MultiKernelVerifier server consensus delegation', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('delegates to server consensus without minting local certificates', async () => {
    vi.spyOn(apiClient, 'authorizedFetch').mockResolvedValueOnce(
      jsonResponse(makeConsensusPayload()),
    );

    const okRes = await multiKernelVerifier.verifyMultiKernel({
      code: SAMPLE_CODE,
      toolchain: 'v4.35.0',
      serverConsensus: true,
    });
    expect(okRes.verified).toBe(true);
    expect(okRes.multiKernelStatus).toBe('consensus');
    expect(okRes.paranoidCheckPassed).toBe(true);
    expect(okRes.certificate).toBeUndefined();

    // Rejected -> disagreement
    vi.spyOn(apiClient, 'authorizedFetch').mockResolvedValueOnce(
      jsonResponse({ detail: 'sorry forbidden' }, 422),
    );
    const blockedRes = await multiKernelVerifier.verifyViaServerConsensus({
      code: 'theorem t : False := by sorry',
      toolchain: 'v4.35.0',
    });
    expect(blockedRes.verified).toBe(false);
    expect(blockedRes.multiKernelStatus).toBe('disagreement');

    // Network failure -> unavailable
    vi.spyOn(apiClient, 'authorizedFetch').mockRejectedValueOnce(new Error('offline'));
    const offlineRes = await multiKernelVerifier.verifyViaServerConsensus({
      code: SAMPLE_CODE,
      toolchain: 'v4.35.0',
    });
    expect(offlineRes.verified).toBe(false);
    expect(offlineRes.multiKernelStatus).toBe('unavailable');
    expect(offlineRes.error).toContain('offline');

    // Sandbox violation still throws fail-closed
    await expect(
      multiKernelVerifier.verifyViaServerConsensus({
        code: SAMPLE_CODE,
        useSandbox: false,
      }),
    ).rejects.toThrow(/SANDBOX_POLICY_VIOLATION/);
  });
});

describe('Sprint 4 ExecutionStatusPane & OutputPane epistemic badges', () => {
  afterEach(() => {
    cleanup();
  });

  const levelCases: Array<{
    name: string;
    result: ExecutionResult;
    statusText: RegExp;
    outputText: RegExp | null;
    forbidCertifiedBanner: boolean;
  }> = [
    {
      name: 'consensus_certified with Tier-5 seal',
      result: {
        status: 'success',
        stdout: 'ok',
        stderr: '',
        exitCode: 0,
        durationMs: 10,
        simulated: false,
        verified: true,
        executionLevel: 'consensus_certified',
        certification: 'SEAL_KERNEL_VERIFIED_TIER5',
      },
      statusText: /CONSENSUS CERTIFIED \(TIER-5\)/i,
      outputText: /CONSENSUS CERTIFIED \(TIER-5\)/i,
      forbidCertifiedBanner: false,
    },
    {
      name: 'consensus_certified missing seal never displays certified badge',
      result: {
        status: 'success',
        stdout: 'ok',
        stderr: '',
        exitCode: 0,
        durationMs: 10,
        simulated: false,
        verified: true,
        executionLevel: 'consensus_certified',
        certification: null,
      },
      statusText: /KIMINA PASSED \(SINGLE ENGINE/i,
      outputText: null,
      forbidCertifiedBanner: true,
    },
    {
      name: 'preflight_blocked',
      result: {
        status: 'error',
        stdout: '',
        stderr: 'sorry found',
        exitCode: 1,
        durationMs: 2,
        simulated: false,
        verified: false,
        executionLevel: 'preflight_blocked',
        certification: null,
      },
      statusText: /PREFLIGHT BLOCKED/i,
      outputText: /PREFLIGHT BLOCKED/i,
      forbidCertifiedBanner: true,
    },
    {
      name: 'consensus_rejected',
      result: {
        status: 'error',
        stdout: '',
        stderr: 'axiom violation',
        exitCode: 1,
        durationMs: 15,
        simulated: false,
        verified: false,
        executionLevel: 'consensus_rejected',
        certification: null,
      },
      statusText: /CONSENSUS REJECTED/i,
      outputText: /CONSENSUS REJECTED/i,
      forbidCertifiedBanner: true,
    },
    {
      name: 'consensus_unconfirmed',
      result: {
        status: 'error',
        stdout: '',
        stderr: 'engines offline',
        exitCode: 0,
        durationMs: 5,
        simulated: false,
        verified: false,
        executionLevel: 'consensus_unconfirmed',
        certification: null,
      },
      statusText: /CONSENSUS UNCONFIRMED/i,
      outputText: /CONSENSUS UNCONFIRMED/i,
      forbidCertifiedBanner: true,
    },
    {
      name: 'single_engine_non_certifying',
      result: {
        status: 'success',
        stdout: 'single engine ok',
        stderr: '',
        exitCode: 0,
        durationMs: 7,
        simulated: false,
        verified: false,
        executionLevel: 'single_engine_non_certifying',
        certification: null,
      },
      statusText: /KIMINA PASSED \(SINGLE ENGINE/i,
      outputText: null,
      forbidCertifiedBanner: true,
    },
  ];

  for (const tc of levelCases) {
    it(`renders distinct non-misleading UI for ${tc.name}`, () => {
      const state: ExecutionState = {
        kind: 'completed',
        language: 'lean4',
        result: tc.result,
      };
      const statusView = render(
        <ExecutionStatusPane
          currentLanguage="lean4"
          executionState={state}
          pyodide={makePyodideStub()}
          isCancellingPython={false}
          onCancelPython={vi.fn()}
          onOpenAuthModal={vi.fn()}
        />,
      );
      expect(screen.getByText(tc.statusText)).toBeTruthy();
      statusView.unmount();

      const outputView = render(<OutputPane executionState={state} onClear={vi.fn()} />);
      if (tc.outputText) {
        expect(screen.getByText(tc.outputText)).toBeTruthy();
      }
      if (tc.forbidCertifiedBanner) {
        expect(screen.queryByText(/CONSENSUS CERTIFIED \(TIER-5\)/i)).toBeNull();
      }
      outputView.unmount();
    });
  }

  it('keeps unused ExecutionError import covered for runtime typing check', () => {
    const err = new ExecutionError('LEAN_EXECUTION_FAILED', 'boom');
    expect(err.code).toBe('LEAN_EXECUTION_FAILED');
  });
});
