/**
 * Test Suite 149: Unified ResultEnvelope<T> Across All Bridges (Phase 13, Sprint 13.1)
 *
 * Validates:
 * 149.1: ResultEnvelope<T> narrows correctly on ok === true
 * 149.2: withEnvelope() returns ok: true on success and ok: false on BridgeError
 * 149.3: Every bridge returns ResultEnvelope<T> (static check: 18 bridges)
 * 149.4: unwrapEnvelope() throws the original BridgeError on ok: false
 * 149.5: HTTP boundary: ok: false -> error.httpStatus; ok: true -> 200
 * 149.6: Zod rejects malformed envelopes; correlationId is always present
 */

import assert from 'node:assert/strict';
import {
  type ResultEnvelope,
  createSuccessEnvelope,
  createErrorEnvelope,
  unwrapEnvelope,
} from '../../shared/contracts/result-envelope';
import { withEnvelope } from '../../shared/contracts/with-envelope';
import { BridgeError } from '../../shared/errors/bridge-error';
import {
  bridgeAdapters,
  MIGRATED_BRIDGES,
} from '../../server/src/services/contracts/bridge-envelope-registry';
import {
  createResultEnvelopeSchema,
  SerializedBridgeErrorSchema,
} from '../../src/types/contracts';
import { z } from 'zod';

export async function runSuite149(): Promise<void> {
  console.log('\n[Suite 149] Unified ResultEnvelope<T> Tests:');

  // 149.1: Type narrowing on ok === true
  const successEnvelope: ResultEnvelope<number> = createSuccessEnvelope(42, 'corr-test-1');
  if (successEnvelope.ok) {
    // TypeScript compiles this because ok: true narrows value to number
    const val: number = successEnvelope.value;
    assert.equal(val, 42);
  } else {
    assert.fail('Expected successEnvelope.ok to be true');
  }

  const errorEnvelope: ResultEnvelope<number> = createErrorEnvelope(
    new BridgeError('BUDGET_EXHAUSTED', 'corr-test-2'),
    'corr-test-2'
  );
  if (!errorEnvelope.ok) {
    assert.equal(errorEnvelope.error.code, 'BUDGET_EXHAUSTED');
    assert.equal(errorEnvelope.error.httpStatus, 429);
  } else {
    assert.fail('Expected errorEnvelope.ok to be false');
  }
  console.log('  ✓ 149.1 ResultEnvelope<T> narrows correctly on ok === true');

  // 149.2: withEnvelope() returns ok: true on success and ok: false on BridgeError
  const okWrapped = await withEnvelope(async () => 'computation_result', 'corr-wrap-ok');
  assert.equal(okWrapped.ok, true);
  if (okWrapped.ok) {
    assert.equal(okWrapped.value, 'computation_result');
    assert.equal(okWrapped.correlationId, 'corr-wrap-ok');
  }

  const failWrapped = await withEnvelope(async () => {
    throw new BridgeError('DOCGEN_UNAVAILABLE', 'corr-wrap-fail', { target: 'v4.35.0' });
  }, 'corr-wrap-fail');
  assert.equal(failWrapped.ok, false);
  if (!failWrapped.ok) {
    assert.equal(failWrapped.error.code, 'DOCGEN_UNAVAILABLE');
    assert.equal(failWrapped.error.httpStatus, 503);
    assert.equal(failWrapped.correlationId, 'corr-wrap-fail');
  }
  console.log('  ✓ 149.2 withEnvelope() returns ok: true on success and ok: false on BridgeError');

  // 149.3: 12 active bridges in static registry + runtime adapters
  assert.equal(MIGRATED_BRIDGES.length, 12);
  assert.equal(Object.keys(bridgeAdapters).length, 12);
  assert.ok(MIGRATED_BRIDGES.includes('PastaLeanBridge'));
  assert.ok(MIGRATED_BRIDGES.includes('LeanCertBridge'));
  assert.ok(MIGRATED_BRIDGES.includes('ProofReuseService'));
  assert.ok(MIGRATED_BRIDGES.includes('ProposalLoop'));
  assert.ok(MIGRATED_BRIDGES.includes('TranslationFidelityGate'));
  assert.ok(MIGRATED_BRIDGES.includes('TreeThinkProvider'));

  const envelopes = await Promise.all([
    bridgeAdapters.pastaLean.translate({ pythonCode: 'def f(x): return x', target: 'command' }, 'c-1'),
    bridgeAdapters.leanCert.verifyNumeric({ claim: 'sin(x) < 1 for all x in [0, 2]', method: 'interval' }, 'c-2'),
    bridgeAdapters.provepy.verifyFunction({ functionName: 'id', pythonSource: 'def id(x: int) -> int: return x' }, 'c-3'),
    bridgeAdapters.span.extractEnvironments('\\begin{theorem}a\\end{theorem}', 'c-4'),
    bridgeAdapters.leanBlueprint.exportToLatexBlueprint([], [], 'c-5'),
    bridgeAdapters.leanArchitect.extractBlueprintFromLean('theorem a : True := trivial', 'Main.lean', 'c-6'),
    bridgeAdapters.proofReuse.search({ goal: 'True', leanToolchain: 'v4.35.0' }, 'c-7'),
    bridgeAdapters.proposalLoop.run('thm_1', 'True', undefined, 'c-8'),
    bridgeAdapters.translationFidelity.check({
      direction: 'py2lean',
      source: 'def id_fn(x: int) -> int:\n    return x',
      target: 'def id_fn (x : Int) : Int :=\n  x',
    }, 'c-9'),
    bridgeAdapters.lp2.pyToLean('def id_fn(x: int) -> int:\n  return x', 'c-10'),
    bridgeAdapters.mathesis.formalize({ naturalLanguagePrompt: 'x + 0 = x' }, 'c-11'),
    bridgeAdapters.treeThink.treeSearch({ declarationName: 't', goal: 'True' }, 'c-12'),
  ]);

  assert.equal(envelopes.length, 12);
  envelopes.forEach((env, idx) => {
    assert.equal(typeof env.ok, 'boolean');
    assert.equal(env.correlationId, `c-${idx + 1}`);
    assert.ok(env.timestamp.length > 0);
  });
  const fidelityEnv = envelopes[8]!;
  assert.equal(fidelityEnv.ok, true);
  if (fidelityEnv.ok) {
    assert.equal(fidelityEnv.value.passed, true);
  }
  console.log('  ✓ 149.3 Every bridge returns ResultEnvelope<T> (12/12 active bridges verified)');

  // 149.4: unwrapEnvelope() throws original BridgeError on ok: false
  assert.throws(
    () => {
      unwrapEnvelope(failWrapped);
    },
    (err: unknown) => {
      if (err instanceof BridgeError) {
        return err.code === 'DOCGEN_UNAVAILABLE' && err.httpStatus === 503;
      }
      return false;
    }
  );
  const unwrappedVal = unwrapEnvelope(okWrapped);
  assert.equal(unwrappedVal, 'computation_result');
  console.log('  ✓ 149.4 unwrapEnvelope() throws the original BridgeError on ok: false');

  // 149.5: HTTP boundary mapping
  function simulateHttpResponse<T>(envelope: ResultEnvelope<T>) {
    if (envelope.ok) {
      return { status: 200, body: envelope };
    }
    return { status: envelope.error.httpStatus, body: envelope };
  }

  const httpOk = simulateHttpResponse(okWrapped);
  assert.equal(httpOk.status, 200);

  const httpFail = simulateHttpResponse(failWrapped);
  assert.equal(httpFail.status, 503);
  console.log('  ✓ 149.5 HTTP boundary maps ok: false -> error.httpStatus (503) and ok: true -> 200');

  // 149.6: Zod validation rejects malformed envelopes and requires correlationId
  const StringEnvelopeSchema = createResultEnvelopeSchema(z.string());

  const validParsed = StringEnvelopeSchema.safeParse(okWrapped);
  assert.equal(validParsed.success, true);

  const malformed = {
    ok: true,
    // Missing value, correlationId, timestamp
  };
  const malformedParsed = StringEnvelopeSchema.safeParse(malformed);
  assert.equal(malformedParsed.success, false);

  const missingCorrelation = {
    ok: false,
    error: {
      code: 'UNKNOWN',
      problemType: 'uri',
      httpStatus: 500,
      message: 'error',
      details: {},
    },
    // Missing correlationId and timestamp
  };
  assert.equal(StringEnvelopeSchema.safeParse(missingCorrelation).success, false);
  console.log('  ✓ 149.6 Zod schema validates ResultEnvelope and rejects malformed payloads');
}
