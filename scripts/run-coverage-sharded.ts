/**
 * Sharded V8 Coverage Runner & Global Merger
 *
 * Executes all Vitest suites configured in vitest.config.ts sequentially across
 * bounded-heap shards (NODE_OPTIONS=--max-old-space-size=1536) to stay safely
 * within 4 GB RAM / 0 swap limits, merges all V8/Istanbul coverage-final.json
 * maps across the entire source universe (src/** + server/**), writes unified
 * coverage/coverage-summary.json & coverage/coverage-final.json reports, and
 * enforces global >= 90% thresholds on lines, branches, functions, and statements.
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

interface MetricSummary {
  total: number;
  covered: number;
  skipped: number;
  pct: number;
}

interface CoverageSummaryData {
  lines: MetricSummary;
  statements: MetricSummary;
  functions: MetricSummary;
  branches: MetricSummary;
}

interface IstanbulFileCoverage {
  toSummary: () => { toJSON: () => CoverageSummaryData };
}

interface IstanbulCoverageMap {
  merge: (other: Record<string, unknown>) => void;
  files: () => string[];
  fileCoverageFor: (filename: string) => IstanbulFileCoverage;
  getCoverageSummary: () => { toJSON: () => CoverageSummaryData };
  toJSON: () => Record<string, unknown>;
}

const THRESHOLDS = {
  lines: 90,
  branches: 90,
  functions: 90,
  statements: 90,
} as const;

const CRITICAL_SECURITY_MODULES = [
  'shared/utils/safe-regexp.ts',
  'shared/security/mcp-origin.ts',
  'server/src/middleware/auth.ts',
  'server/src/middleware/error-classifiers.ts',
  'server/src/middleware/error-handler.ts',
  'server/src/middleware/ownership.ts',
  'server/src/middleware/rate-limit.ts',
  'server/src/middleware/security-headers.ts',
  'server/src/middleware/validate-request.ts',
  'server/src/services/verification/hybrid-adjudicator.ts',
  'server/src/services/verification/adjudicator-comparability.ts',
  'server/src/services/verification/server-provenance.ts',
] as const;

const SECURITY_METRICS = ['lines', 'branches', 'functions', 'statements'] as const;

function collectTestFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTestFiles(full));
    } else if (entry.isFile() && /\.test\.(?:ts|tsx)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

function discoverVitestFiles(rootDir: string): string[] {
  const rel = (abs: string) => path.relative(rootDir, abs).split(path.sep).join('/');
  const candidates = [
    ...collectTestFiles(path.join(rootDir, 'tests/unit')).map(rel),
    ...collectTestFiles(path.join(rootDir, 'tests/integration')).map(rel),
    ...collectTestFiles(path.join(rootDir, 'tests/e2e')).map(rel),
    ...collectTestFiles(path.join(rootDir, 'tests/property')).map(rel),
    'tests/when-operators.test.ts',
    'tests/phase-14/suite-177-testing-discipline.test.ts',
    'tests/phase-10.5/femev-soundness.test.ts',
    ...collectTestFiles(path.join(rootDir, 'tests/phase-15')).map(rel),
  ].filter((f) => fs.existsSync(path.join(rootDir, f)));

  return Array.from(new Set(candidates)).sort();
}

function buildShards(allFiles: string[]): Array<{ name: string; files: string[]; maxOldSpaceMb: number }> {
  const assigned = new Set<string>();
  const take = (predicate: (f: string) => boolean): string[] => {
    const matched = allFiles.filter((f) => !assigned.has(f) && predicate(f));
    for (const f of matched) assigned.add(f);
    return matched;
  };

  const rawBuckets: Array<{ name: string; files: string[]; maxOldSpaceMb: number }> = [
    {
      name: 'shard-01-backend',
      files: take((f) => f.includes('/backend-')),
      maxOldSpaceMb: 1280,
    },
    {
      name: 'shard-02-services-core',
      files: take(
        (f) =>
          f.startsWith('tests/unit/src-services-') && !f.includes('wave4-gap-closure'),
      ),
      maxOldSpaceMb: 1280,
    },
    {
      name: 'shard-03-services-wave4',
      files: take((f) => f === 'tests/unit/src-services-wave4-gap-closure.test.ts'),
      maxOldSpaceMb: 1280,
    },
    {
      name: 'shard-04-suites-early',
      files: take((f) => f.includes('suites-69-') || f.includes('suites-106-')),
      maxOldSpaceMb: 1280,
    },
    {
      name: 'shard-05-suites-later',
      files: take((f) => f.includes('suites-134-') || f.includes('suites-173-')),
      maxOldSpaceMb: 1280,
    },
    {
      name: 'shard-06-property-and-discipline',
      files: take(
        (f) =>
          f.startsWith('tests/property/') ||
          f === 'tests/when-operators.test.ts' ||
          f.includes('suite-177-') ||
          f === 'tests/phase-10.5/femev-soundness.test.ts',
      ),
      maxOldSpaceMb: 1280,
    },
    {
      name: 'shard-06b-phase15',
      files: take((f) => f.startsWith('tests/phase-15/')),
      maxOldSpaceMb: 1280,
    },
  ];

  // Frontend & UI E2E jsdom suites split into small pairs so RSS stays safely under 1.5 GB
  const frontendFiles = take(
    (f) => f.startsWith('tests/integration/frontend-') || (f.startsWith('tests/e2e/') && f.endsWith('.tsx'))
  );
  for (let i = 0; i < frontendFiles.length; i += 2) {
    rawBuckets.push({
      name: `shard-07-frontend-${Math.floor(i / 2) + 1}`,
      files: frontendFiles.slice(i, i + 2),
      maxOldSpaceMb: 1536,
    });
  }

  // Catch-all for any newly added test file matching vitest.config.ts include globs
  const leftovers = take(() => true);
  if (leftovers.length > 0) {
    for (let i = 0; i < leftovers.length; i += 2) {
      rawBuckets.push({
        name: `shard-08-extra-${Math.floor(i / 2) + 1}`,
        files: leftovers.slice(i, i + 2),
        maxOldSpaceMb: 1280,
      });
    }
  }

  return rawBuckets.filter((b) => b.files.length > 0);
}

function parseCliOptions(argv: string[]) {
  let planOnly = false;
  let mergeOnly = false;
  let resume = false;
  let keepShards = false;
  let fromIdx: number | null = null;
  let toIdx: number | null = null;

  for (const arg of argv) {
    if (arg === '--plan') planOnly = true;
    else if (arg === '--merge-only') mergeOnly = true;
    else if (arg === '--resume') resume = true;
    else if (arg === '--keep-shards') keepShards = true;
    else if (arg.startsWith('--from=')) fromIdx = Math.max(1, Number(arg.slice('--from='.length)) || 1);
    else if (arg.startsWith('--to=')) toIdx = Math.max(1, Number(arg.slice('--to='.length)) || 1);
  }

  const isPartial = fromIdx !== null || toIdx !== null;
  return {
    planOnly,
    mergeOnly,
    resume: resume || isPartial,
    keepShards: keepShards || isPartial || mergeOnly,
    skipMerge: isPartial && !mergeOnly,
    fromIdx,
    toIdx,
  };
}

function main(): void {
  const opts = parseCliOptions(process.argv.slice(2));
  const rootDir = process.cwd();
  const shardBaseDir = path.join(rootDir, '.coverage-shards');
  const outCoverageDir = path.join(rootDir, 'coverage');

  const allFiles = discoverVitestFiles(rootDir);
  if (allFiles.length === 0) {
    console.error('❌ No Vitest test files discovered.');
    process.exitCode = 1;
    return;
  }

  const shards = buildShards(allFiles);

  if (opts.planOnly) {
    console.log(`Shard Plan: ${shards.length} shards covering ${allFiles.length} test files`);
    shards.forEach((s, i) => {
      console.log(`  [${i + 1}/${shards.length}] ${s.name} (heap=${s.maxOldSpaceMb}MB, files=${s.files.length}): ${s.files.join(', ')}`);
    });
    return;
  }

  if (!opts.resume && !opts.mergeOnly) {
    fs.rmSync(shardBaseDir, { recursive: true, force: true });
  }
  fs.mkdirSync(shardBaseDir, { recursive: true });
  fs.mkdirSync(outCoverageDir, { recursive: true });

  const startIndex = (opts.fromIdx ?? 1) - 1;
  const endIndex = Math.min(shards.length, opts.toIdx ?? shards.length) - 1;

  if (!opts.mergeOnly) {
    console.log(
      `Running V8 sharded coverage shards [${startIndex + 1}..${endIndex + 1}] of ${shards.length} (${allFiles.length} total test files)...`,
    );
  }

  const vitestBin = path.join(rootDir, 'node_modules/.bin/vitest');

  try {
    if (!opts.mergeOnly) {
      for (let idx = startIndex; idx <= endIndex; idx++) {
        const shard = shards[idx];
        if (!shard) continue;
        const shardDir = path.join(shardBaseDir, shard.name);
        const jsonPath = path.join(shardDir, 'coverage-final.json');

        if (opts.resume && fs.existsSync(jsonPath)) {
          console.log(`\n[${idx + 1}/${shards.length}] ${shard.name} -> CACHED (skipping)`);
          continue;
        }

        console.log(
          `\n[${idx + 1}/${shards.length}] ${shard.name} (${shard.files.length} file(s), heap=${shard.maxOldSpaceMb}MB): ${shard.files.join(', ')}`,
        );

        execFileSync(
          vitestBin,
          [
            'run',
            ...shard.files,
            '--coverage',
            '--coverage.reporter=json',
            `--coverage.reportsDirectory=${shardDir}`,
            '--coverage.thresholds.lines=0',
            '--coverage.thresholds.branches=0',
            '--coverage.thresholds.functions=0',
            '--coverage.thresholds.statements=0',
            '--bail=1',
          ],
          {
            cwd: rootDir,
            stdio: 'inherit',
            env: {
              ...process.env,
              NODE_OPTIONS: `--max-old-space-size=${shard.maxOldSpaceMb}`,
            },
          },
        );

        if (!fs.existsSync(jsonPath)) {
          throw new Error(`Missing coverage output for ${shard.name}: ${jsonPath}`);
        }
      }
    }

    if (opts.skipMerge) {
      console.log(`\n✓ Partial shards [${startIndex + 1}..${endIndex + 1}] completed and cached in .coverage-shards.`);
      return;
    }

    const shardReports: string[] = [];
    for (const shard of shards) {
      const jsonPath = path.join(shardBaseDir, shard.name, 'coverage-final.json');
      if (!fs.existsSync(jsonPath)) {
        throw new Error(`Missing shard coverage report for merge: ${jsonPath}`);
      }
      shardReports.push(jsonPath);
    }

    const istanbul = require('@vitest/istanbul-lib-coverage') as {
      createCoverageMap: (obj?: Record<string, unknown>) => IstanbulCoverageMap;
    };

    const mergedMap = istanbul.createCoverageMap({});
    for (const reportPath of shardReports) {
      const raw = JSON.parse(fs.readFileSync(reportPath, 'utf-8')) as Record<string, unknown>;
      mergedMap.merge(raw);
    }

    const total = mergedMap.getCoverageSummary().toJSON();
    const summaryOutput: Record<string, CoverageSummaryData> = { total };
    const lowFiles: Array<{ file: string; lines: number; branches: number; functions: number; statements: number }> = [];

    for (const absFile of mergedMap.files().sort()) {
      const relFile = path.relative(rootDir, absFile).split(path.sep).join('/');
      const summary = mergedMap.fileCoverageFor(absFile).toSummary().toJSON();
      summaryOutput[absFile] = summary;
      if (
        summary.lines.pct < 90 ||
        summary.branches.pct < 90 ||
        summary.functions.pct < 90 ||
        summary.statements.pct < 90
      ) {
        lowFiles.push({
          file: relFile,
          lines: summary.lines.pct,
          branches: summary.branches.pct,
          functions: summary.functions.pct,
          statements: summary.statements.pct,
        });
      }
    }

    fs.writeFileSync(
      path.join(outCoverageDir, 'coverage-final.json'),
      JSON.stringify(mergedMap.toJSON()),
      'utf-8',
    );
    fs.writeFileSync(
      path.join(outCoverageDir, 'coverage-summary.json'),
      JSON.stringify(summaryOutput, null, 2),
      'utf-8',
    );

    console.log('\n======================================================');
    console.log(`Merged Global V8 Coverage (${mergedMap.files().length} source files):`);
    console.log(`  Statements : ${total.statements.pct}% (${total.statements.covered}/${total.statements.total})`);
    console.log(`  Branches   : ${total.branches.pct}% (${total.branches.covered}/${total.branches.total})`);
    console.log(`  Functions  : ${total.functions.pct}% (${total.functions.covered}/${total.functions.total})`);
    console.log(`  Lines      : ${total.lines.pct}% (${total.lines.covered}/${total.lines.total})`);
    console.log('======================================================');

    if (lowFiles.length > 0) {
      lowFiles.sort((a, b) => a.lines - b.lines || a.branches - b.branches);
      console.log(`\nLowest coverage files (${lowFiles.length} below 90% on at least one metric, showing top 25):`);
      for (const item of lowFiles.slice(0, 25)) {
        console.log(
          `  - ${item.file}: lines=${item.lines}% stmts=${item.statements}% fn=${item.functions}% br=${item.branches}%`,
        );
      }
    }

    const failures: string[] = [];
    for (const metric of SECURITY_METRICS) {
      if (total[metric].pct < THRESHOLDS[metric]) {
        failures.push(`global ${metric} ${total[metric].pct}% < ${THRESHOLDS[metric]}%`);
      }
    }

    const summaryByRel = new Map<string, CoverageSummaryData>();
    for (const [absFile, fileSummary] of Object.entries(summaryOutput)) {
      if (absFile === 'total') continue;
      const relFile = path.relative(rootDir, absFile).split(path.sep).join('/');
      summaryByRel.set(relFile, fileSummary);
    }

    const securityFailures: string[] = [];
    console.log(`\nCritical Security Modules Gate (>= 90% per file across ${CRITICAL_SECURITY_MODULES.length} modules):`);
    for (const modulePath of CRITICAL_SECURITY_MODULES) {
      const modSummary = summaryByRel.get(modulePath);
      if (!modSummary) {
        securityFailures.push(`${modulePath}: missing from merged coverage report`);
        console.log(`  - FAIL ${modulePath}: MISSING`);
        continue;
      }
      const modGaps: string[] = [];
      for (const metric of SECURITY_METRICS) {
        if (modSummary[metric].pct < THRESHOLDS[metric]) {
          modGaps.push(`${metric}=${modSummary[metric].pct}% < ${THRESHOLDS[metric]}%`);
        }
      }
      if (modGaps.length > 0) {
        securityFailures.push(`${modulePath}: ${modGaps.join(', ')}`);
        console.log(
          `  - FAIL ${modulePath}: lines=${modSummary.lines.pct}% stmts=${modSummary.statements.pct}% fn=${modSummary.functions.pct}% br=${modSummary.branches.pct}%`,
        );
      } else {
        console.log(
          `  - PASS ${modulePath}: lines=${modSummary.lines.pct}% stmts=${modSummary.statements.pct}% fn=${modSummary.functions.pct}% br=${modSummary.branches.pct}%`,
        );
      }
    }

    if (failures.length > 0 || securityFailures.length > 0) {
      if (failures.length > 0) {
        console.error(`\n❌ Global coverage thresholds failed: ${failures.join(', ')}`);
      }
      if (securityFailures.length > 0) {
        console.error(`\n❌ Critical security module thresholds failed (${securityFailures.length}):`);
        for (const err of securityFailures) {
          console.error(`   • ${err}`);
        }
      }
      process.exitCode = 1;
      return;
    }

    console.log('\n✓ All global and critical security module V8 coverage thresholds (>= 90%) PASSED.');
  } finally {
    if (!opts.keepShards) {
      fs.rmSync(shardBaseDir, { recursive: true, force: true });
    }
  }
}

main();
