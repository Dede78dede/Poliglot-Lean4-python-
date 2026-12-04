import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  ERROR_REGISTRY,
  type ErrorCode,
  createProblemDetails,
} from '../../src/services/errors/error-registry';
import { BridgeError } from '../../src/services/errors/bridge-error';

export async function runSuite75(): Promise<void> {
  console.log('\n--- Test Suite 75: Unified Error Taxonomy (RFC 9457) ---');

  // 75.1: Registry contains >= 30 definitions (currently 83 typed RFC 9457 definitions)
  const codes = Object.keys(ERROR_REGISTRY) as ErrorCode[];
  assert.ok(codes.length >= 30, `Error registry must contain at least 30 error definitions, got ${codes.length}`);
  assert.ok(codes.includes('PROJECT_NOT_KERNEL_VERIFIED'));
  assert.ok(codes.includes('LEANCERT_UNAVAILABLE'));
  assert.ok(codes.includes('FEATURE_FLAG_UNKNOWN'));
  assert.ok(codes.includes('INDEXEDDB_MIGRATION_FAILED'));
  assert.ok(codes.includes('CORRELATION_ID_MISSING'));
  assert.ok(codes.includes('CONTRACT_PARITY_MISMATCH'));
  console.log(`  ✓ 75.1 Registry contains ${codes.length} typed RFC 9457 error definitions (>= 30)`);

  // 75.2: BridgeError produces valid RFC 9457 ProblemDetails
  const correlationId = 'test-corr-1234-abcd';
  const err = new BridgeError('LEANCERT_UNAVAILABLE', correlationId, { port: 8085 });
  const problem = err.toProblemDetails();
  assert.equal(problem.type, 'https://polyglot.dev/errors/leancert-unavailable');
  assert.equal(problem.title, 'LEANCERT_UNAVAILABLE');
  assert.equal(problem.status, 503);
  assert.equal(problem.correlationId, correlationId);
  assert.equal(problem.retryable, true);
  assert.equal(problem.category, 'container');
  assert.equal((problem as Record<string, unknown>).port, 8085);
  const directProblem = createProblemDetails(ERROR_REGISTRY.CONTRACT_PARITY_MISMATCH, correlationId);
  assert.equal(directProblem.status, 500);
  console.log('  ✓ 75.2 BridgeError and createProblemDetails produce RFC 9457 compliant ProblemDetails');

  // 75.3: Every error definition has valid URI, HTTP status (200..599), and user message
  for (const [code, def] of Object.entries(ERROR_REGISTRY)) {
    assert.equal(def.code, code);
    assert.ok(def.problemType.startsWith('https://polyglot.dev/errors/'));
    assert.ok(def.httpStatus >= 200 && def.httpStatus <= 599, `Unexpected status ${def.httpStatus} for ${code}`);
    assert.ok(def.userMessage.length >= 10, `Short userMessage for ${code}`);
  }
  console.log(`  ✓ 75.3 All ${codes.length} error definitions validated for URI and status invariants`);

  // 75.4: docs/reference/error-codes.md matches the registry 100%
  const errorDoc = fs.readFileSync('docs/reference/error-codes.md', 'utf-8');
  for (const code of codes) {
    assert.ok(errorDoc.includes(`\`${code}\``), `docs/reference/error-codes.md must document ${code}`);
  }
  console.log(`  ✓ 75.4 docs/reference/error-codes.md is verified against all ${codes.length} ERROR_REGISTRY entries`);

  // 75.5: Backward compatibility: core policy & bridge error behaviors remain stable
  assert.equal(ERROR_REGISTRY.PROJECT_NOT_KERNEL_VERIFIED.httpStatus, 412);
  assert.equal(ERROR_REGISTRY.PROJECT_NOT_KERNEL_VERIFIED.retryable, false);
  assert.equal(ERROR_REGISTRY.LUNGO_UNAVAILABLE.httpStatus, 503);
  assert.equal(ERROR_REGISTRY.LUNGO_UNAVAILABLE.retryable, true);
  assert.equal(ERROR_REGISTRY.RATE_LIMIT_EXCEEDED.httpStatus, 429);
  assert.equal(ERROR_REGISTRY.FEATURE_DISABLED.httpStatus, 503);
  console.log('  ✓ 75.5 Backward compatibility preserved across core RFC 9457 error behaviors');
}
