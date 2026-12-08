import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  DefaultFeatureFlagRegistry,
  featureFlagRegistry,
  FEATURE_FLAGS,
  type FeatureFlagName,
} from '../../src/services/flags/feature-flag-registry';

export async function runSuite74(): Promise<void> {
  console.log('\n--- Test Suite 74: Unified Feature Flag Registry ---');

  // 74.1: Registry loads >= 26 typed flags (currently 62: 61 ENABLE_* + 1 PIPELINE_STRICT_GOALS)
  const allFlags = featureFlagRegistry.list();
  assert.ok(allFlags.length >= 26, `Registry must contain at least 26 flags, got ${allFlags.length}`);
  const enableFlags = allFlags.filter((f) => f.name.startsWith('ENABLE_'));
  assert.ok(enableFlags.length >= 25, 'Must contain at least 25 ENABLE_* flags');
  const policyFlags = allFlags.filter((f) => f.category === 'policy');
  assert.equal(policyFlags.length, 1, 'Must contain 1 policy flag');
  assert.equal(policyFlags[0]!.name, 'PIPELINE_STRICT_GOALS');
  console.log(`  ✓ 74.1 Registry loads ${allFlags.length} flags (${enableFlags.length} ENABLE_* + 1 PIPELINE_STRICT_GOALS)`);

  // 74.2: Fail-closed behavior for unknown flags and complete governance metadata
  const unknownFlag = 'ENABLE_NONEXISTENT_TEST_FLAG' as unknown as FeatureFlagName;
  assert.equal(featureFlagRegistry.isEnabled(unknownFlag), false);
  for (const item of allFlags) {
    assert.ok(item.owner.length > 0, `Flag ${item.name} must declare owner`);
    assert.ok(item.phase.length > 0, `Flag ${item.name} must declare phase`);
    assert.ok(item.description.length > 0, `Flag ${item.name} must declare description`);
    assert.ok(Date.parse(item.expiresAt) > Date.now(), `Flag ${item.name} must not be expired`);
  }
  console.log('  ✓ 74.2 Unknown flags fail closed (false) and all flags carry valid governance metadata');

  // 74.3: Isolated registry instances preserve code defaults and emit ExternalStoreBase snapshots
  const isolatedRegistry = new DefaultFeatureFlagRegistry();
  const snapBefore = isolatedRegistry.getSnapshot();
  assert.equal(isolatedRegistry.isEnabled('ENABLE_LEANCERT'), FEATURE_FLAGS.ENABLE_LEANCERT.default);
  let notifications = 0;
  const unsub = isolatedRegistry.subscribe(() => {
    notifications++;
  });
  isolatedRegistry.set('ENABLE_LEANCERT', true);
  const snapAfter = isolatedRegistry.getSnapshot();
  assert.equal(isolatedRegistry.isEnabled('ENABLE_LEANCERT'), true);
  assert.notEqual(snapBefore, snapAfter);
  assert.equal(notifications, 1);
  unsub();
  isolatedRegistry.destroy();
  console.log('  ✓ 74.3 FeatureFlagRegistry emits immutable ExternalStoreBase snapshots cleanly');

  // 74.4: Flag overrides toggle and reset back to registry defaults cleanly
  const prevPastalean = featureFlagRegistry.isEnabled('ENABLE_PASTALEAN');
  try {
    featureFlagRegistry.set('ENABLE_PASTALEAN', true);
    assert.equal(featureFlagRegistry.isEnabled('ENABLE_PASTALEAN'), true);
    featureFlagRegistry.reset('ENABLE_PASTALEAN');
    assert.equal(featureFlagRegistry.isEnabled('ENABLE_PASTALEAN'), FEATURE_FLAGS.ENABLE_PASTALEAN.default);
  } finally {
    featureFlagRegistry.set('ENABLE_PASTALEAN', prevPastalean);
  }
  console.log('  ✓ 74.4 Flag overrides toggle and reset cleanly to registry defaults');

  // 74.5: .env.example is synchronized with FEATURE_FLAGS as single source of truth
  const envExample = fs.readFileSync('.env.example', 'utf-8');
  for (const flag of Object.keys(FEATURE_FLAGS)) {
    assert.ok(envExample.includes(`${flag}=`), `.env.example must contain flag ${flag}=`);
  }
  console.log(`  ✓ 74.5 .env.example contains all ${allFlags.length} flags as single source of truth`);
}
