/**
 * Targeted Differential Mutation Testing Runner (Sprint 5 S5.1 step 16 / .github/workflows/mutation.yml)
 *
 * Executes real source-level mutations in an isolated temporary directory copy in `os.tmpdir()`
 * (symlinked to repo `node_modules`) so the working repository is NEVER modified or dirtied.
 * Runs targeted Vitest assertions against each mutant and measures real mutation kill rate.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export interface MutantSpec {
  readonly id: string;
  readonly file: string;
  readonly description: string;
  readonly find: string;
  readonly replace: string;
  readonly testFile: string;
}

export interface MutantOutcome {
  readonly id: string;
  readonly file: string;
  readonly description: string;
  readonly testFile: string;
  readonly status: 'killed' | 'survived' | 'error';
  readonly durationMs: number;
}

export interface MutationRunSummary {
  readonly timestamp: string;
  readonly totalMutants: number;
  readonly killed: number;
  readonly survived: number;
  readonly errors: number;
  readonly mutationScorePct: number;
  readonly baselinePassed: boolean;
  readonly outcomes: readonly MutantOutcome[];
}

export const CRITICAL_MUTATION_SUITE: readonly MutantSpec[] = [
  {
    id: 'MUT-HASH-01',
    file: 'shared/crypto/sha256.ts',
    description: 'Flip initial SHA-256 H0 constant to detect digest corruption',
    find: '0x6a09e667',
    replace: '0x6a09e668',
    testFile: 'tests/unit/sprint5-release-gate.test.ts',
  },
  {
    id: 'MUT-HASH-02',
    file: 'shared/crypto/sha256.ts',
    description: 'Corrupt sha256- digest return value in computeContentHash',
    find: 'return `sha256-${sha256HexSync(text)}`;',
    replace: 'return `sha256-${sha256HexSync(text).slice(0, 63)}0`;',
    testFile: 'tests/unit/sprint5-release-gate.test.ts',
  },
  {
    id: 'MUT-PREFLIGHT-01',
    file: 'shared/verification/lean-lexical-preflight.ts',
    description: 'Disable preflight rejection on sorry/admit markers',
    find: 'ok: issues.length === 0,',
    replace: 'ok: true,',
    testFile: 'tests/unit/sprint5-release-gate.test.ts',
  },
  {
    id: 'MUT-PREFLIGHT-02',
    file: 'shared/verification/lean-lexical-preflight.ts',
    description: 'Break nested block comment delimiter depth decrement',
    find: 'blockCommentDepth--;',
    replace: 'blockCommentDepth++;',
    testFile: 'tests/unit/sprint5-release-gate.test.ts',
  },
  {
    id: 'MUT-FORMULA-01',
    file: 'server/src/services/verification-formula.ts',
    description: 'Disable simulated rejection in evaluateFormalVerification',
    find: '  if (simulated) {',
    replace: '  if (false && simulated) {',
    testFile: 'tests/unit/sprint5-release-gate.test.ts',
  },
  {
    id: 'MUT-FORMULA-02',
    file: 'server/src/services/verification-formula.ts',
    description: 'Disable hasSorry rejection in evaluateFormalVerification',
    find: '  if (hasSorry) {',
    replace: '  if (false && hasSorry) {',
    testFile: 'tests/unit/sprint5-release-gate.test.ts',
  },
  {
    id: 'MUT-ROLES-01',
    file: 'shared/auth/roles.ts',
    description: 'Mutate hasRole to always permit regardless of allowedRoles',
    find: 'return allowedRoles.includes(userRole);',
    replace: 'return true;',
    testFile: 'tests/unit/sprint5-release-gate.test.ts',
  },
  {
    id: 'MUT-GATE-01',
    file: 'shared/release/release-gate-validator.ts',
    description: 'Fail to reject passed status when executed=false (NEG-024)',
    find: "if (rec.status === 'passed' && !rec.executed)",
    replace: 'if (false && rec.status === "passed" && !rec.executed)',
    testFile: 'tests/unit/sprint5-release-gate.test.ts',
  },
  {
    id: 'MUT-GATE-02',
    file: 'shared/release/release-gate-validator.ts',
    description: 'Disable immutable commitSha check on G0 gate',
    find: "if (rec.status === 'passed' && rec.gateId === 'G0' && !isValidCommitSha(input.report.commitSha))",
    replace: 'if (false && rec.status === "passed" && rec.gateId === "G0" && !isValidCommitSha(input.report.commitSha))',
    testFile: 'tests/unit/sprint5-release-gate.test.ts',
  },
  {
    id: 'MUT-GATE-03',
    file: 'shared/release/release-gate-validator.ts',
    description: 'Allow 2.3.0-ga promotion even when blockingGates is non-empty',
    find: 'blockingGates.length === 0;',
    replace: 'true;',
    testFile: 'tests/unit/sprint5-release-gate.test.ts',
  },
  {
    id: 'MUT-REGEX-01',
    file: 'shared/utils/safe-regexp.ts',
    description: 'Disable ReDoS nested-quantifier guard in safeCompileRegExp',
    find: 'if (hasUnsafeRegexQuantifiers(pattern)) {',
    replace: 'if (false && hasUnsafeRegexQuantifiers(pattern)) {',
    testFile: 'tests/unit/safe-regexp.test.ts',
  },
  {
    id: 'MUT-REGEX-02',
    file: 'shared/utils/safe-regexp.ts',
    description: 'Disable max pattern length enforcement in safeCompileRegExp',
    find: 'if (pattern.length > maxLength) {',
    replace: 'if (false && pattern.length > maxLength) {',
    testFile: 'tests/unit/safe-regexp.test.ts',
  },
  {
    id: 'MUT-CONTRACTS-01',
    file: 'server/src/routes/contracts.ts',
    description: 'Ignore unsafe/invalid pattern errors during JSON Schema validation',
    find: 'if (!compiled.ok) {',
    replace: 'if (false && !compiled.ok) {',
    testFile: 'tests/unit/safe-regexp.test.ts',
  },
  {
    id: 'MUT-RATELIMIT-01',
    file: 'shared/mcp/mcp-rate-limiter.ts',
    description: 'Disable McpRateLimiter request quota enforcement',
    find: 'if (this.timestamps.length >= this.maxRequests && oldest !== undefined) {',
    replace: 'if (false && this.timestamps.length >= this.maxRequests && oldest !== undefined) {',
    testFile: 'tests/integration/msw-chaos-resilience.test.ts',
  },
  {
    id: 'MUT-ORIGIN-01',
    file: 'shared/security/mcp-origin.ts',
    description: 'Allow null Origin header in isAllowedOrigin (CSWSH bypass)',
    find: "if (!trimmed || trimmed === 'null') {",
    replace: "if (false && (!trimmed || trimmed === 'null')) {",
    testFile: 'tests/integration/msw-chaos-resilience.test.ts',
  },
  {
    id: 'MUT-ZIP-01',
    file: 'shared/archive/zip-validator.ts',
    description: 'Disable path traversal detection in validateZipEntries',
    find: "if (rawPath.includes('..') || rawPath.startsWith('/') || rawPath.startsWith('\\\\')) {",
    replace: "if (false && (rawPath.includes('..') || rawPath.startsWith('/') || rawPath.startsWith('\\\\'))) {",
    testFile: 'tests/integration/msw-chaos-resilience.test.ts',
  },
  {
    id: 'MUT-BOLA-01',
    file: 'server/src/middleware/ownership.ts',
    description: 'Disable actor !== ownerId check in requireOwnership middleware',
    find: "if (ownerId !== actorId && actorId !== 'ci-test-bypass') {",
    replace: "if (false && ownerId !== actorId && actorId !== 'ci-test-bypass') {",
    testFile: 'tests/integration/msw-chaos-resilience.test.ts',
  },
];

function copyDirTree(src: string, dest: string): void {
  fs.cpSync(src, dest, { recursive: true });
}

function setupIsolatedSandbox(rootDir: string): string {
  const sandboxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-mutation-'));

  for (const dir of ['shared', 'server', 'src', 'tests']) {
    const srcPath = path.join(rootDir, dir);
    if (fs.existsSync(srcPath)) {
      copyDirTree(srcPath, path.join(sandboxDir, dir));
    }
  }

  for (const file of ['package.json', 'tsconfig.json', 'vitest.config.ts']) {
    const srcPath = path.join(rootDir, file);
    if (fs.existsSync(srcPath)) {
      fs.copyFileSync(srcPath, path.join(sandboxDir, file));
    }
  }

  const nmSrc = path.join(rootDir, 'node_modules');
  const nmDest = path.join(sandboxDir, 'node_modules');
  fs.symlinkSync(nmSrc, nmDest, 'dir');

  return sandboxDir;
}

function runVitestTarget(sandboxDir: string, testFile: string): { ok: boolean; detail?: string } {
  const vitestBin = path.join(sandboxDir, 'node_modules/.bin/vitest');
  try {
    execFileSync(vitestBin, ['run', testFile, '--no-coverage', '--reporter=dot'], {
      cwd: sandboxDir,
      stdio: 'pipe',
      timeout: 30000,
    });
    return { ok: true };
  } catch (err) {
    const e = err as { stderr?: Buffer; stdout?: Buffer; message?: string };
    const detail = `${e.stderr?.toString('utf8') ?? ''}\n${e.stdout?.toString('utf8') ?? ''}\n${e.message ?? ''}`.trim();
    return { ok: false, detail };
  }
}

export function runTargetedMutations(
  rootDir = process.cwd(),
  mutants: readonly MutantSpec[] = CRITICAL_MUTATION_SUITE,
): MutationRunSummary {
  const sandboxDir = setupIsolatedSandbox(rootDir);
  const outcomes: MutantOutcome[] = [];

  try {
    const uniqueTestFiles = Array.from(new Set(mutants.map((m) => m.testFile)));
    let baselinePassed = true;
    for (const tf of uniqueTestFiles) {
      const baseRes = runVitestTarget(sandboxDir, tf);
      if (!baseRes.ok) {
        baselinePassed = false;
        throw new Error(`Mutation baseline test run failed on ${tf}: ${baseRes.detail?.slice(0, 600)}`);
      }
    }

    for (const mutant of mutants) {
      const targetPath = path.join(sandboxDir, mutant.file);
      const originalContent = fs.readFileSync(targetPath, 'utf-8');
      const t0 = Date.now();

      if (!originalContent.includes(mutant.find)) {
        outcomes.push({
          id: mutant.id,
          file: mutant.file,
          description: `${mutant.description} (pattern not found)`,
          testFile: mutant.testFile,
          status: 'error',
          durationMs: Date.now() - t0,
        });
        continue;
      }

      const mutatedContent = originalContent.replace(mutant.find, mutant.replace);
      try {
        fs.writeFileSync(targetPath, mutatedContent, 'utf-8');
        const testsStillPass = runVitestTarget(sandboxDir, mutant.testFile).ok;
        outcomes.push({
          id: mutant.id,
          file: mutant.file,
          description: mutant.description,
          testFile: mutant.testFile,
          status: testsStillPass ? 'survived' : 'killed',
          durationMs: Date.now() - t0,
        });
      } finally {
        fs.writeFileSync(targetPath, originalContent, 'utf-8');
      }
    }

    const killed = outcomes.filter((o) => o.status === 'killed').length;
    const survived = outcomes.filter((o) => o.status === 'survived').length;
    const errors = outcomes.filter((o) => o.status === 'error').length;
    const scoredTotal = killed + survived;
    const mutationScorePct = scoredTotal > 0 ? Number(((killed / scoredTotal) * 100).toFixed(2)) : 0;

    return {
      timestamp: new Date().toISOString(),
      totalMutants: outcomes.length,
      killed,
      survived,
      errors,
      mutationScorePct,
      baselinePassed,
      outcomes,
    };
  } finally {
    fs.rmSync(sandboxDir, { recursive: true, force: true });
  }
}

if (process.argv[1]?.endsWith('run-mutation-tests.ts')) {
  console.log('--- Running Isolated Differential Mutation Suite ---');
  const summary = runTargetedMutations();
  for (const out of summary.outcomes) {
    const badge = out.status === 'killed' ? '✔ KILLED' : out.status === 'survived' ? '❌ SURVIVED' : '⚠ ERROR';
    console.log(`  [${badge}] ${out.id} (${out.file}): ${out.description} [${out.durationMs}ms]`);
  }
  console.log(
    `\nMutation Summary: ${summary.killed}/${summary.totalMutants} killed (${summary.mutationScorePct}%), survived=${summary.survived}, errors=${summary.errors}`,
  );
  if (summary.survived > 0 || summary.errors > 0 || !summary.baselinePassed) {
    process.exit(1);
  }
  process.exit(0);
}
