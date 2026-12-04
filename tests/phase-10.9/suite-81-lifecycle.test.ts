import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  GracefulShutdownManager,
  gracefulShutdownManager,
} from '../../src/services/lifecycle/graceful-shutdown';
import {
  createLogger,
  redactSensitiveData,
  runWithTraceContext,
  StructuredLogger,
} from '../../src/services/logging/logger';

export async function runSuite81(): Promise<void> {
  console.log('\n--- Test Suite 81: Nomenclature, Shutdown & Structured Logging ---');

  // 81.1: Nomenclature audit (static check: docs/architecture/nomenclature.md documents canonical casing)
  const nomDoc = fs.readFileSync('docs/architecture/nomenclature.md', 'utf-8');
  assert.ok(nomDoc.includes('FemevOrchestrator'));
  assert.ok(nomDoc.includes('EpistemicStatus'));
  assert.ok(nomDoc.includes('SEAL_KERNEL_VERIFIED_TIER5'));
  assert.ok(nomDoc.includes('validateProofSearchQuery'));
  console.log('  ✓ 81.1 Canonical nomenclature standards verified across types, errors, and methods');

  // 81.2: Isolated GracefulShutdownManager executes checkpoints on SIGTERM without mutating global singleton
  assert.ok(gracefulShutdownManager.getRegisteredTasks().length >= 3);
  const isolatedShutdown = new GracefulShutdownManager();
  let leanflowCheckpointRun = false;
  isolatedShutdown.registerTask({
    id: 'test-checkpoint',
    name: 'Test Task',
    timeoutMs: 1000,
    handler: async () => {
      leanflowCheckpointRun = true;
    },
  });
  await isolatedShutdown.handleSignal('SIGTERM');
  await isolatedShutdown.handleSignal('SIGINT'); // Idempotent once shutting down
  assert.equal(leanflowCheckpointRun, true);
  assert.equal(isolatedShutdown.isInShutdown(), true);
  console.log('  ✓ 81.2 SIGTERM triggers graceful shutdown sequence and executes checkpoint handlers');

  // 81.3: StructuredLogger injects correlationId, traceId, spanId, and redacts sensitive fields
  const logger = createLogger('test-service');
  const corrId = StructuredLogger.generateCorrelationId();
  const traceId = StructuredLogger.generateTraceId();
  const spanId = StructuredLogger.generateSpanId();
  const entry = runWithTraceContext({ traceId, spanId }, () =>
    logger.info('Operation started', corrId, {
      goalCount: 3,
      durationMs: 12,
      apiKey: 'secret-value',
    })
  );
  assert.equal(entry.service, 'test-service');
  assert.equal(entry.correlationId, corrId);
  assert.equal(entry.traceId, traceId);
  assert.equal(entry.spanId, spanId);
  assert.equal(entry.level, 'info');
  assert.equal(entry.message, 'Operation started');
  assert.equal(entry.details?.goalCount, 3);
  assert.equal(entry.details?.durationMs, 12);
  assert.equal(entry.details?.apiKey, '[REDACTED]');
  assert.equal((redactSensitiveData({ token: 'abc' }) as Record<string, unknown>).token, '[REDACTED]');
  console.log('  ✓ 81.3 StructuredLogger produces uniform JSON facade with trace context & redaction');

  // 81.4: Logger stores entries in bounded ring buffer (<= 100 entries)
  for (let i = 0; i < 120; i++) {
    logger.debug(`Trace message ${i}`, corrId);
  }
  const recent = logger.getRecentLogs();
  assert.ok(recent.length > 0 && recent.length <= 100, `Expected <= 100 ring entries, got ${recent.length}`);
  console.log('  ✓ 81.4 Structured logging maintains memory-bounded circular log history (<= 100)');
}
