import assert from 'node:assert/strict';
import fs from 'node:fs';
import { FEATURE_FLAGS } from '../../src/services/flags/feature-flag-registry';

export async function runSuite82(): Promise<void> {
  console.log('\n--- Test Suite 82: Bundle Budget Gate & Env Regeneration ---');

  // 82.1: Historical baseline cap formula & current ADR-017 bundle telemetry report
  const baseline = JSON.parse(fs.readFileSync('reports/phase-10.9-baseline.json', 'utf-8')).bundleSizes;
  const mainCap = baseline.mainChunkKb * 1.10;
  const totalCap = baseline.totalGzippedKb * 1.05;
  assert.ok(mainCap > baseline.mainChunkKb);
  assert.ok(totalCap > baseline.totalGzippedKb);

  const simulatedGoodBuild = baseline.mainChunkKb * 1.02;
  const simulatedBadBuild = baseline.mainChunkKb * 1.15;
  assert.equal(simulatedGoodBuild <= mainCap, true);
  assert.equal(simulatedBadBuild <= mainCap, false);

  const post15 = JSON.parse(fs.readFileSync('reports/bundle-post-15.json', 'utf-8')) as {
    status: string;
    measured: { mainEntryGzipKb: number; accountingDiscrepancyKb: number };
    budgetLimits: { mainBundleGzipMaxKb: number; maxAccountingDiscrepancyKb: number };
  };
  assert.equal(post15.status, 'PASS');
  assert.ok(post15.measured.mainEntryGzipKb <= post15.budgetLimits.mainBundleGzipMaxKb);
  assert.ok(post15.measured.accountingDiscrepancyKb <= post15.budgetLimits.maxAccountingDiscrepancyKb);
  console.log('  ✓ 82.1 Bundle budget formula and reports/bundle-post-15.json O3 accounting verified PASS');

  // 82.2: .github/workflows/ci.yml incorporates Bundle Budget Gate step via bundle:measure
  const ciWorkflow = fs.readFileSync('.github/workflows/ci.yml', 'utf-8');
  assert.ok(ciWorkflow.includes('Bundle Budget Gate (ADR-017)'));
  assert.ok(ciWorkflow.includes('npm run bundle:measure'));
  console.log('  ✓ 82.2 .github/workflows/ci.yml includes automated bundle:measure gate');

  // 82.3: .env.example contains all FEATURE_FLAGS and core runtime configuration
  const envExample = fs.readFileSync('.env.example', 'utf-8');
  for (const flagName of Object.keys(FEATURE_FLAGS)) {
    assert.ok(envExample.includes(`${flagName}=`), `.env.example missing ${flagName}`);
  }
  assert.ok(envExample.includes('ENABLE_FEMEV='));
  assert.ok(envExample.includes('ENABLE_PASTALEAN='));
  assert.ok(envExample.includes('ENABLE_LUNGO='));
  assert.ok(envExample.includes('ENABLE_LEANFLOW='));
  assert.ok(envExample.includes('ENABLE_LEANCERT='));
  assert.ok(envExample.includes('PIPELINE_STRICT_GOALS='));
  console.log(`  ✓ 82.3 .env.example verified synchronized with all ${Object.keys(FEATURE_FLAGS).length} flags`);
}
