/**
 * Multilayer Engineering Audit & Ratchet Gate CLI (L1–L7)
 *
 * Scans TS/TSX/server/shared via real TypeScript Compiler AST (`typescript-6`),
 * compiled client/server artifacts (`dist/`, `dist-server/`), Python PEP/Ruff/Mypy
 * tooling (with explicit SKIPPED-ENV reporting when optional binaries are absent),
 * architecture/business separation, tests/contracts/coverage, and security governance.
 *
 * Usage:
 *   tsx scripts/audit-multilayer.ts [--mode=fast|full] [--layer=L1..L7]
 *                                   [--update-baseline] [--ci-strict] [--no-reports]
 *
 * Exit codes:
 *   0 — All blocking checks pass with zero ratchet regressions
 *   1 — Blocking violation or ratchet regression detected
 *   2 — Invalid CLI argument or missing required configuration/artifact
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import ts from 'typescript-6';

type LayerId = 'L1' | 'L2' | 'L3' | 'L4' | 'L5' | 'L6' | 'L7';
type LayerStatus = 'PASS' | 'WARN' | 'FAIL' | 'SKIPPED-ENV';
type Severity = 'critical' | 'high' | 'medium' | 'advisory';

interface AuditFinding {
  readonly rule: string;
  readonly layer: LayerId;
  readonly area: 'client' | 'server' | 'shared' | 'python' | 'dist' | 'scripts' | 'tests' | 'config';
  readonly severity: Severity;
  readonly file?: string;
  readonly line?: number;
  readonly metric?: number;
  readonly threshold?: number;
  readonly message: string;
}

interface LayerSummary {
  readonly id: LayerId;
  readonly name: string;
  readonly status: LayerStatus;
  readonly durationMs: number;
  readonly counts: Readonly<Record<Severity, number>>;
  readonly notes: readonly string[];
  readonly metrics: Readonly<Record<string, number | string | boolean>>;
}

interface HotspotEntry {
  readonly file: string;
  readonly layer: 'client' | 'server' | 'shared';
  readonly lines: number;
  readonly maxFnLines: number;
  readonly maxCC: number;
  readonly casts: number;
  readonly nonNull: number;
  readonly emptyCatch: number;
  readonly riskScore: number;
}

interface AuditSnapshot {
  readonly generatedAt: string;
  readonly mode: 'fast' | 'full';
  readonly overallStatus: 'PASS' | 'WARN' | 'FAIL';
  readonly metrics: Readonly<Record<string, number>>;
  readonly layers: readonly LayerSummary[];
  readonly topHotspots: readonly HotspotEntry[];
  readonly findingsCount: Readonly<Record<Severity, number>>;
}

interface AuditBaseline {
  readonly capturedAt: string;
  readonly metrics: Readonly<Record<string, number>>;
}

const ROOT = process.cwd();
const REPORTS_DIR = path.join(ROOT, 'reports');
const BASELINE_PATH = path.join(REPORTS_DIR, 'audit-multilayer-baseline.json');
const LATEST_JSON_PATH = path.join(REPORTS_DIR, 'audit-multilayer-latest.json');
const SCORECARD_MD_PATH = path.join(REPORTS_DIR, 'audit-multilayer-scorecard.md');

const EXCLUDED_DIRS = new Set([
  'node_modules',
  'dist',
  'dist-server',
  '.git',
  '__pycache__',
  'archive',
  'coverage',
  '.coverage-shards',
  'reports',
  'data',
  '.collab',
  '.collab-workspace',
]);

const CC_NODE_KINDS = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.IfStatement,
  ts.SyntaxKind.ForStatement,
  ts.SyntaxKind.ForInStatement,
  ts.SyntaxKind.ForOfStatement,
  ts.SyntaxKind.WhileStatement,
  ts.SyntaxKind.DoStatement,
  ts.SyntaxKind.CaseClause,
  ts.SyntaxKind.CatchClause,
  ts.SyntaxKind.ConditionalExpression,
]);

const THRESHOLDS = {
  fileWarn: 400,
  fileHigh: 650,
  fnWarn: 80,
  fnHigh: 150,
  ccWarn: 15,
  ccHigh: 25,
  paramsWarn: 5,
  paramsHigh: 7,
  o1MaxChunkWarnKb: 95,
  o1MaxChunkMaxKb: 100,
  o2InitLoadWarnKb: 215,
  o2InitLoadMaxKb: 220,
  coverageMin: 90,
} as const;

const RATCHET_METRICS = [
  'anyNodes',
  'tsIgnoreCount',
  'consoleCalls',
  'emptyCatchBlocks',
  'emptyCatchUndocumented',
  'asUnknownAs',
  'nonNullAssertions',
  'unjustifiedEslintDisable',
  'fnsOver150',
  'fnsCcOver25',
  'filesOver650',
  'crossLayerImports',
  'unsafeDynamicRegExp',
] as const;

function parseArgs(argv: readonly string[]): {
  mode: 'fast' | 'full';
  layerFilter: LayerId | null;
  updateBaseline: boolean;
  ciStrict: boolean;
  noReports: boolean;
} {
  let mode: 'fast' | 'full' = 'full';
  let layerFilter: LayerId | null = null;
  let updateBaseline = false;
  let ciStrict = false;
  let noReports = false;

  for (const arg of argv) {
    if (arg === '--mode=fast') mode = 'fast';
    else if (arg === '--mode=full') mode = 'full';
    else if (arg.startsWith('--layer=')) {
      const val = arg.slice('--layer='.length).toUpperCase();
      if (!['L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'L7'].includes(val)) {
        throw new Error(`Invalid --layer value "${val}". Expected L1..L7.`);
      }
      layerFilter = val as LayerId;
    } else if (arg === '--update-baseline') updateBaseline = true;
    else if (arg === '--ci-strict') ciStrict = true;
    else if (arg === '--no-reports') noReports = true;
    else throw new Error(`Unknown CLI argument "${arg}".`);
  }

  return { mode, layerFilter, updateBaseline, ciStrict, noReports };
}

function walkFiles(dir: string, exts: readonly string[], out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (EXCLUDED_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, exts, out);
    } else if (entry.isFile() && exts.some((ext) => entry.name.endsWith(ext)) && !entry.name.endsWith('.d.ts')) {
      out.push(path.relative(ROOT, full).replace(/\\/g, '/'));
    }
  }
  return out;
}

function emptyCounts(): Record<Severity, number> {
  return { critical: 0, high: 0, medium: 0, advisory: 0 };
}

function tallyCounts(findings: readonly AuditFinding[], layer: LayerId): Record<Severity, number> {
  const counts = emptyCounts();
  for (const f of findings) {
    if (f.layer === layer) counts[f.severity] += 1;
  }
  return counts;
}

function statusFromCounts(counts: Record<Severity, number>, ciStrict: boolean): LayerStatus {
  if (counts.critical > 0 || counts.high > 0) return 'FAIL';
  if (ciStrict && counts.medium > 0) return 'FAIL';
  if (counts.medium > 0 || counts.advisory > 0) return 'WARN';
  return 'PASS';
}

function countCyclomaticComplexity(fnNode: ts.Node): number {
  let cc = 1;
  const walkFn = (node: ts.Node): void => {
    if (node !== fnNode && ts.isFunctionLike(node)) return;
    if (CC_NODE_KINDS.has(node.kind)) cc += 1;
    if (
      ts.isBinaryExpression(node) &&
      (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
        node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
        node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
    ) {
      cc += 1;
    }
    ts.forEachChild(node, walkFn);
  };
  ts.forEachChild(fnNode, walkFn);
  return cc;
}

function runCommand(cmd: string, args: readonly string[], timeoutMs = 45_000): {
  ok: boolean;
  status: number | null;
  stdout: string;
  stderr: string;
  missingBinary: boolean;
} {
  const res = spawnSync(cmd, args, {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 8 * 1024 * 1024,
  });
  const missingBinary = res.error !== undefined && (res.error as NodeJS.ErrnoException).code === 'ENOENT';
  return {
    ok: res.status === 0 && !res.error,
    status: res.status,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
    missingBinary,
  };
}

function analyzeTsCodebase(findings: AuditFinding[]): {
  l1Metrics: Record<string, number>;
  l2Metrics: Record<string, number>;
  hotspots: HotspotEntry[];
  fatRoutes: Array<{ file: string; lines: number }>;
  fatHooks: Array<{ file: string; lines: number }>;
  l1DurationMs: number;
  l2DurationMs: number;
} {
  const t0 = Date.now();
  const files = [
    ...walkFiles(path.join(ROOT, 'src'), ['.ts', '.tsx']),
    ...walkFiles(path.join(ROOT, 'server/src'), ['.ts', '.tsx']),
    ...walkFiles(path.join(ROOT, 'shared'), ['.ts', '.tsx']),
    'server.ts',
  ].filter((f) => fs.existsSync(path.join(ROOT, f)));

  let totalLoc = 0;
  let totalFns = 0;
  let filesOver400 = 0;
  let filesOver650 = 0;
  let fnsOver80 = 0;
  let fnsOver150 = 0;
  let fnsCcOver15 = 0;
  let fnsCcOver25 = 0;
  let fnsParamsOver5 = 0;
  let fnsParamsOver7 = 0;
  let emptyCatchBlocks = 0;
  let emptyCatchUndocumented = 0;

  let anyNodes = 0;
  let asUnknownAs = 0;
  let nonNullAssertions = 0;
  let tsIgnoreCount = 0;
  let eslintDisableTotal = 0;
  let unjustifiedEslintDisable = 0;
  let consoleCalls = 0;
  let unsafeDynamicRegExp = 0;
  let asyncUseEffectNoCleanup = 0;
  let emptyCatchCleanup = 0;
  let emptyCatchExpected = 0;
  let emptyCatchSwallowed = 0;

  const hotspots: HotspotEntry[] = [];
  const fatRoutes: Array<{ file: string; lines: number }> = [];
  const fatHooks: Array<{ file: string; lines: number }> = [];

  for (const rel of files) {
    const abs = path.join(ROOT, rel);
    const txt = fs.readFileSync(abs, 'utf8');
    const lines = txt.split(/\r?\n/);
    totalLoc += lines.length;

    const area: 'client' | 'server' | 'shared' = rel.startsWith('server')
      ? 'server'
      : rel.startsWith('shared')
        ? 'shared'
        : 'client';

    if (
      rel.startsWith('server/src/routes/') &&
      !rel.startsWith('server/src/routes/helpers/') &&
      lines.length > 400 &&
      !rel.endsWith('route-manifest.ts')
    ) {
      fatRoutes.push({ file: rel, lines: lines.length });
    }
    if (rel.startsWith('src/hooks/') && lines.length > 350) {
      fatHooks.push({ file: rel, lines: lines.length });
    }

    if (lines.length > THRESHOLDS.fileWarn) filesOver400 += 1;
    if (lines.length > THRESHOLDS.fileHigh) {
      filesOver650 += 1;
      findings.push({
        rule: 'file-size-high',
        layer: 'L1',
        area,
        severity: 'medium',
        file: rel,
        metric: lines.length,
        threshold: THRESHOLDS.fileHigh,
        message: `File has ${lines.length} lines (> ${THRESHOLDS.fileHigh}); candidate for decomposition.`,
      });
    }

    lines.forEach((lineText, idx) => {
      if (/@ts-(ignore|expect-error|nocheck)/.test(lineText)) {
        tsIgnoreCount += 1;
        findings.push({
          rule: 'no-ts-suppression',
          layer: 'L2',
          area,
          severity: 'high',
          file: rel,
          line: idx + 1,
          message: 'TypeScript suppression directive found.',
        });
      }
      if (lineText.includes('eslint-disable')) {
        eslintDisableTotal += 1;
        const hasJustification = lineText.includes('--');
        if (!hasJustification) {
          unjustifiedEslintDisable += 1;
          findings.push({
            rule: 'unjustified-eslint-disable',
            layer: 'L2',
            area,
            severity: 'high',
            file: rel,
            line: idx + 1,
            message: 'eslint-disable directive missing "-- reason" justification.',
          });
        } else {
          findings.push({
            rule: 'eslint-disable-advisory',
            layer: 'L2',
            area,
            severity: 'advisory',
            file: rel,
            line: idx + 1,
            message: 'Documented eslint-disable exception present.',
          });
        }
      }
    });

    const sf = ts.createSourceFile(
      rel,
      txt,
      ts.ScriptTarget.Latest,
      true,
      rel.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );

    let fileMaxFnLines = 0;
    let fileMaxCC = 0;
    let fileCasts = 0;
    let fileNonNull = 0;
    let fileEmptyCatch = 0;

    const visit = (node: ts.Node): void => {
      if (
        (ts.isFunctionDeclaration(node) ||
          ts.isMethodDeclaration(node) ||
          ts.isArrowFunction(node) ||
          ts.isFunctionExpression(node)) &&
        node.body
      ) {
        totalFns += 1;
        const startLine = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line;
        const endLine = sf.getLineAndCharacterOfPosition(node.getEnd()).line;
        const fnLines = endLine - startLine + 1;
        const cc = countCyclomaticComplexity(node);
        const paramCount = node.parameters.length;

        if (fnLines > fileMaxFnLines) fileMaxFnLines = fnLines;
        if (cc > fileMaxCC) fileMaxCC = cc;

        if (fnLines > THRESHOLDS.fnWarn) fnsOver80 += 1;
        if (fnLines > THRESHOLDS.fnHigh) {
          fnsOver150 += 1;
          findings.push({
            rule: 'function-length-high',
            layer: 'L1',
            area,
            severity: 'medium',
            file: rel,
            line: startLine + 1,
            metric: fnLines,
            threshold: THRESHOLDS.fnHigh,
            message: `Function spans ${fnLines} lines (> ${THRESHOLDS.fnHigh}).`,
          });
        }

        if (cc > THRESHOLDS.ccWarn) fnsCcOver15 += 1;
        if (cc > THRESHOLDS.ccHigh) {
          fnsCcOver25 += 1;
          findings.push({
            rule: 'cyclomatic-complexity-high',
            layer: 'L1',
            area,
            severity: 'medium',
            file: rel,
            line: startLine + 1,
            metric: cc,
            threshold: THRESHOLDS.ccHigh,
            message: `Function cyclomatic complexity is ${cc} (> ${THRESHOLDS.ccHigh}).`,
          });
        }

        if (paramCount > THRESHOLDS.paramsWarn) fnsParamsOver5 += 1;
        if (paramCount > THRESHOLDS.paramsHigh) {
          fnsParamsOver7 += 1;
          findings.push({
            rule: 'function-params-high',
            layer: 'L1',
            area,
            severity: 'advisory',
            file: rel,
            line: startLine + 1,
            metric: paramCount,
            threshold: THRESHOLDS.paramsHigh,
            message: `Function has ${paramCount} parameters (> ${THRESHOLDS.paramsHigh}); prefer options object.`,
          });
        }
      }

      if (ts.isCatchClause(node) && node.block.statements.length === 0) {
        emptyCatchBlocks += 1;
        fileEmptyCatch += 1;
        const blockText = txt.slice(node.block.getStart(sf), node.block.getEnd());
        const hasComment = blockText.includes('//') || blockText.includes('/*');
        const lineNum = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
        if (!hasComment) {
          emptyCatchUndocumented += 1;
          findings.push({
            rule: 'empty-catch-undocumented',
            layer: 'L1',
            area,
            severity: 'high',
            file: rel,
            line: lineNum,
            message: 'Empty catch block without explanatory comment or recovery logic.',
          });
        } else {
          const lowerComment = blockText.toLowerCase();
          if (/(cleanup|close|destroy|dispose|terminate|revoke|remove|release|unmount|delete|stop|clear)/.test(lowerComment)) {
            emptyCatchCleanup += 1;
          } else if (/(fallback|optional|ignore|unsupported|not available|unavailable|missing|absent|default|best-effort|best effort|non-fatal|no-op|noop|already|probe|safari|private|quota|storage|corrupt|invalid|malformed|suppress|silent|graceful)/.test(lowerComment)) {
            emptyCatchExpected += 1;
          } else {
            emptyCatchSwallowed += 1;
          }
          findings.push({
            rule: 'empty-catch-commented',
            layer: 'L1',
            area,
            severity: 'advisory',
            file: rel,
            line: lineNum,
            message: 'Silent catch block relies on comment only; consider structured debug log or typed fallback.',
          });
        }
      }

      // Sprint 1 Logical AST Check: raw new RegExp(...) outside shared/utils/safe-regexp.ts
      if (
        rel !== 'shared/utils/safe-regexp.ts' &&
        ts.isNewExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'RegExp'
      ) {
        unsafeDynamicRegExp += 1;
        findings.push({
          rule: 'unsafe-dynamic-regexp',
          layer: 'L2',
          area,
          severity: 'high',
          file: rel,
          line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
          message: 'Direct "new RegExp(...)" detected; route dynamic patterns through shared/utils/safe-regexp.ts.',
        });
      }

      // Sprint 1 Logical AST Check: useEffect with async/fetch lacking cancellation guard
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'useEffect' &&
        node.arguments.length >= 1
      ) {
        const effectCb = node.arguments[0];
        if (effectCb && (ts.isArrowFunction(effectCb) || ts.isFunctionExpression(effectCb))) {
          const cbText = effectCb.getText(sf);
          const usesAsyncIo = /\bfetch\s*\(|\basync\s*\(/.test(cbText);
          const hasCancelGuard = /(AbortController|cancelled|canceled|aborted|isMounted|disposed|active\s*=\s*false|ignore\s*=\s*true)/.test(cbText);
          if (usesAsyncIo && !hasCancelGuard) {
            asyncUseEffectNoCleanup += 1;
            findings.push({
              rule: 'async-effect-no-cancellation',
              layer: 'L1',
              area,
              severity: 'advisory',
              file: rel,
              line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
              message: 'useEffect performs async I/O without an apparent AbortController or cancellation guard.',
            });
          }
        }
      }

      if (node.kind === ts.SyntaxKind.AnyKeyword) {
        anyNodes += 1;
        const lineNum = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
        findings.push({
          rule: 'no-explicit-any',
          layer: 'L2',
          area,
          severity: 'high',
          file: rel,
          line: lineNum,
          message: 'Explicit "any" type keyword detected.',
        });
      }

      if (
        ts.isAsExpression(node) &&
        ts.isAsExpression(node.expression) &&
        node.expression.type.kind === ts.SyntaxKind.UnknownKeyword
      ) {
        asUnknownAs += 1;
        fileCasts += 1;
        findings.push({
          rule: 'double-cast-unknown',
          layer: 'L2',
          area,
          severity: 'medium',
          file: rel,
          line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
          message: 'Double-cast "as unknown as" bypasses strict typing; prefer type guard or schema parser.',
        });
      }

      if (ts.isNonNullExpression(node)) {
        nonNullAssertions += 1;
        fileNonNull += 1;
        findings.push({
          rule: 'non-null-assertion',
          layer: 'L2',
          area,
          severity: 'advisory',
          file: rel,
          line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
          message: 'Non-null assertion "!" bypasses undefined safety check.',
        });
      }

      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        ts.isIdentifier(node.expression.expression) &&
        node.expression.expression.text === 'console' &&
        ['log', 'warn', 'error', 'info', 'debug'].includes(node.expression.name.text)
      ) {
        consoleCalls += 1;
        findings.push({
          rule: 'no-console-prod',
          layer: 'L2',
          area,
          severity: 'high',
          file: rel,
          line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
          message: `Direct console.${node.expression.name.text}() in production code.`,
        });
      }

      ts.forEachChild(node, visit);
    };

    visit(sf);

    const riskScore =
      Math.round((fileMaxCC * 2 + fileMaxFnLines * 0.15 + fileCasts * 12 + fileNonNull * 4 + fileEmptyCatch * 8) * 10) / 10;
    if (riskScore >= 40) {
      hotspots.push({
        file: rel,
        layer: area,
        lines: lines.length,
        maxFnLines: fileMaxFnLines,
        maxCC: fileMaxCC,
        casts: fileCasts,
        nonNull: fileNonNull,
        emptyCatch: fileEmptyCatch,
        riskScore,
      });
    }
  }

  // Check tsconfig strictness parity
  const tsconfigFiles = ['tsconfig.json', 'tsconfig.app.json', 'tsconfig.server.json'];
  let tsconfigParityGaps = 0;
  for (const tf of tsconfigFiles) {
    const abs = path.join(ROOT, tf);
    if (!fs.existsSync(abs)) continue;
    const cfg = JSON.parse(fs.readFileSync(abs, 'utf8')) as { compilerOptions?: Record<string, unknown> };
    const opts = cfg.compilerOptions ?? {};
    if (opts.strict !== true) {
      tsconfigParityGaps += 1;
      findings.push({
        rule: 'tsconfig-strict-missing',
        layer: 'L2',
        area: 'config',
        severity: 'high',
        file: tf,
        message: `${tf} is missing "strict": true.`,
      });
    }
    if (opts.exactOptionalPropertyTypes !== true) {
      tsconfigParityGaps += 1;
      findings.push({
        rule: 'tsconfig-exact-optional-gap',
        layer: 'L2',
        area: 'config',
        severity: 'advisory',
        file: tf,
        message: `${tf} does not yet enable "exactOptionalPropertyTypes": true.`,
      });
    }
    if (opts.noUncheckedIndexedAccess !== true) {
      tsconfigParityGaps += 1;
      findings.push({
        rule: 'tsconfig-unchecked-index-gap',
        layer: 'L2',
        area: 'config',
        severity: 'advisory',
        file: tf,
        message: `${tf} does not yet enable "noUncheckedIndexedAccess": true.`,
      });
    }
  }

  hotspots.sort((a, b) => b.riskScore - a.riskScore);
  fatRoutes.sort((a, b) => b.lines - a.lines);
  fatHooks.sort((a, b) => b.lines - a.lines);

  const elapsed = Date.now() - t0;
  return {
    l1Metrics: {
      tsFiles: files.length,
      totalLoc,
      totalFns,
      filesOver400,
      filesOver650,
      fnsOver80,
      fnsOver150,
      fnsCcOver15,
      fnsCcOver25,
      fnsParamsOver5,
      fnsParamsOver7,
      emptyCatchBlocks,
      emptyCatchUndocumented,
      emptyCatchCleanup,
      emptyCatchExpected,
      emptyCatchSwallowed,
      asyncUseEffectNoCleanup,
    },
    l2Metrics: {
      anyNodes,
      asUnknownAs,
      nonNullAssertions,
      tsIgnoreCount,
      eslintDisableTotal,
      unjustifiedEslintDisable,
      consoleCalls,
      unsafeDynamicRegExp,
      tsconfigParityGaps,
    },
    hotspots: hotspots.slice(0, 15),
    fatRoutes,
    fatHooks,
    l1DurationMs: Math.round(elapsed * 0.6),
    l2DurationMs: Math.round(elapsed * 0.4),
  };
}

function runLayer3Architecture(
  findings: AuditFinding[],
  fatRoutes: Array<{ file: string; lines: number }>,
  fatHooks: Array<{ file: string; lines: number }>,
): LayerSummary {
  const t0 = Date.now();
  const notes: string[] = [];
  const archRes = runCommand('npm', ['run', 'arch:check']);
  if (!archRes.ok) {
    findings.push({
      rule: 'arch-check-failed',
      layer: 'L3',
      area: 'config',
      severity: 'critical',
      message: 'arch:check reported dependency or boundary violations.',
    });
  } else {
    notes.push('Zero dependency-cruiser or layer-boundary violations.');
  }

  // Exact cross-layer import check
  let crossLayerImports = 0;
  const checkGroups: Array<{ dir: string; pattern: RegExp; label: string }> = [
    { dir: 'server', pattern: /(\.\.\/)+src\//g, label: 'server -> src' },
    { dir: 'src', pattern: /(\.\.\/)+server\//g, label: 'src -> server' },
    { dir: 'shared', pattern: /(\.\.\/)+(src|server)\//g, label: 'shared -> src|server' },
  ];
  for (const grp of checkGroups) {
    for (const rel of walkFiles(path.join(ROOT, grp.dir), ['.ts', '.tsx'])) {
      const txt = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      const matches = txt.match(grp.pattern);
      if (matches && matches.length > 0) {
        crossLayerImports += matches.length;
        findings.push({
          rule: 'cross-layer-import',
          layer: 'L3',
          area: grp.dir === 'server' ? 'server' : grp.dir === 'shared' ? 'shared' : 'client',
          severity: 'critical',
          file: rel,
          metric: matches.length,
          message: `Forbidden cross-layer import (${grp.label}).`,
        });
      }
    }
  }

  for (const r of fatRoutes) {
    findings.push({
      rule: 'fat-express-route',
      layer: 'L3',
      area: 'server',
      severity: 'advisory',
      file: r.file,
      metric: r.lines,
      threshold: 400,
      message: `Express route module is ${r.lines} lines; extract service/validation helpers.`,
    });
  }
  for (const h of fatHooks) {
    findings.push({
      rule: 'fat-react-hook',
      layer: 'L3',
      area: 'client',
      severity: 'advisory',
      file: h.file,
      metric: h.lines,
      threshold: 350,
      message: `React hook is ${h.lines} lines; extract pure helpers or sub-hooks.`,
    });
  }

  const counts = tallyCounts(findings, 'L3');
  return {
    id: 'L3',
    name: 'Architecture & Business Separation',
    status: statusFromCounts(counts, false),
    durationMs: Date.now() - t0,
    counts,
    notes: [...notes, `Cross-layer imports: ${crossLayerImports}; fat routes: ${fatRoutes.length}; fat hooks: ${fatHooks.length}.`],
    metrics: {
      crossLayerImports,
      fatRoutesCount: fatRoutes.length,
      fatHooksCount: fatHooks.length,
    },
  };
}

function runLayer4Compiled(findings: AuditFinding[]): LayerSummary {
  const t0 = Date.now();
  const notes: string[] = [];
  const distAssetsDir = path.join(ROOT, 'dist/assets');
  const distIndexHtml = path.join(ROOT, 'dist/index.html');
  const distServerDir = path.join(ROOT, 'dist-server');

  let maxChunkGzipKb = 0;
  let initLoadGzipKb = 0;
  let totalJsGzipKb = 0;
  let clientBundleLeaks = 0;
  let chunkCount = 0;

  if (!fs.existsSync(distAssetsDir) || !fs.existsSync(distIndexHtml)) {
    findings.push({
      rule: 'dist-missing',
      layer: 'L4',
      area: 'dist',
      severity: 'high',
      message: 'Compiled client bundle (dist/assets or dist/index.html) missing. Run npm run build.',
    });
  } else {
    const assetFiles = fs.readdirSync(distAssetsDir).filter((f) => f.endsWith('.js'));
    chunkCount = assetFiles.length;
    const gzipMap = new Map<string, number>();

    for (const file of assetFiles) {
      const buf = fs.readFileSync(path.join(distAssetsDir, file));
      const gzKb = Math.round((zlib.gzipSync(buf).byteLength / 1024) * 100) / 100;
      gzipMap.set(file, gzKb);
      totalJsGzipKb += gzKb;
      if (gzKb > maxChunkGzipKb) maxChunkGzipKb = gzKb;

      const text = buf.toString('utf8');
      if (text.includes('GEMINI_API_KEY') && !text.includes('VITE_')) {
        // Ignore literal UI label strings referencing config key names unless assigned; flag suspicious direct process.env lookup
        if (/process\.env\.GEMINI_API_KEY/.test(text)) {
          clientBundleLeaks += 1;
          findings.push({
            rule: 'dist-server-secret-leak',
            layer: 'L4',
            area: 'dist',
            severity: 'critical',
            file: `dist/assets/${file}`,
            message: 'Direct process.env.GEMINI_API_KEY reference leaked into client bundle.',
          });
        }
      }
      if (/from\s*["']express["']|require\(["']express["']\)/.test(text)) {
        clientBundleLeaks += 1;
        findings.push({
          rule: 'dist-express-leak',
          layer: 'L4',
          area: 'dist',
          severity: 'critical',
          file: `dist/assets/${file}`,
          message: 'Express runtime reference leaked into compiled client bundle.',
        });
      }
    }

    totalJsGzipKb = Math.round(totalJsGzipKb * 100) / 100;

    const indexHtml = fs.readFileSync(distIndexHtml, 'utf8');
    const referencedScripts = new Set<string>();
    for (const match of indexHtml.matchAll(/(?:src|href)=["']\/?assets\/([^"']+\.js)["']/g)) {
      if (match[1]) referencedScripts.add(match[1]);
    }
    for (const script of referencedScripts) {
      initLoadGzipKb += gzipMap.get(script) ?? 0;
    }
    initLoadGzipKb = Math.round(initLoadGzipKb * 100) / 100;

    if (maxChunkGzipKb > THRESHOLDS.o1MaxChunkMaxKb) {
      findings.push({
        rule: 'bundle-o1-max-chunk',
        layer: 'L4',
        area: 'dist',
        severity: 'advisory',
        metric: maxChunkGzipKb,
        threshold: THRESHOLDS.o1MaxChunkMaxKb,
        message: `O1 Max Chunk gzip is ${maxChunkGzipKb} KB (advisory <= ${THRESHOLDS.o1MaxChunkMaxKb} KB).`,
      });
    }
    if (initLoadGzipKb > THRESHOLDS.o2InitLoadMaxKb) {
      findings.push({
        rule: 'bundle-o2-init-load',
        layer: 'L4',
        area: 'dist',
        severity: 'advisory',
        metric: initLoadGzipKb,
        threshold: THRESHOLDS.o2InitLoadMaxKb,
        message: `O2 Initial Load gzip is ${initLoadGzipKb} KB (advisory <= ${THRESHOLDS.o2InitLoadMaxKb} KB).`,
      });
    }

    notes.push(`Client dist/: ${chunkCount} JS chunks, O1=${maxChunkGzipKb}KB, O2=${initLoadGzipKb}KB, total=${totalJsGzipKb}KB gzip.`);
  }

  const serverCompiled = fs.existsSync(distServerDir) && fs.readdirSync(distServerDir).length > 0;
  if (!serverCompiled) {
    findings.push({
      rule: 'dist-server-missing',
      layer: 'L4',
      area: 'dist',
      severity: 'advisory',
      message: 'Compiled server artifact (dist-server/) not built yet. Run npm run build:server.',
    });
  } else {
    notes.push('Server dist-server/ artifact verified.');
  }

  const counts = tallyCounts(findings, 'L4');
  return {
    id: 'L4',
    name: 'Compiled Artifacts (Client + Server)',
    status: statusFromCounts(counts, false),
    durationMs: Date.now() - t0,
    counts,
    notes,
    metrics: {
      chunkCount,
      maxChunkGzipKb,
      initLoadGzipKb,
      totalJsGzipKb,
      clientBundleLeaks,
      serverCompiled,
    },
  };
}

function runLayer5Python(findings: AuditFinding[]): LayerSummary {
  const t0 = Date.now();
  const notes: string[] = [];
  const pepRes = runCommand('python3', ['scripts/check-python-pep.py']);
  let pepErrors = 0;
  if (pepRes.missingBinary) {
    return {
      id: 'L5',
      name: 'Python PEP, Ruff & Mypy',
      status: 'SKIPPED-ENV',
      durationMs: Date.now() - t0,
      counts: emptyCounts(),
      notes: ['python3 binary unavailable in current runtime.'],
      metrics: { pythonAvailable: false, ruffAvailable: false, mypyAvailable: false, pytestAvailable: false },
    };
  }
  if (!pepRes.ok) {
    pepErrors = 1;
    findings.push({
      rule: 'python-pep-failed',
      layer: 'L5',
      area: 'python',
      severity: 'high',
      message: `check-python-pep.py failed: ${(pepRes.stdout + pepRes.stderr).trim().slice(0, 200)}`,
    });
  } else {
    notes.push(pepRes.stdout.trim() || 'PEP AST check passed.');
  }

  const missingTools: string[] = [];
  const checkOptional = (bin: string, args: readonly string[], label: string): boolean => {
    const r = runCommand(bin, args);
    if (r.missingBinary) {
      missingTools.push(bin);
      return false;
    }
    if (!r.ok) {
      findings.push({
        rule: `python-${bin}-failed`,
        layer: 'L5',
        area: 'python',
        severity: 'high',
        message: `${label} reported issues.`,
      });
    } else {
      notes.push(`${label} passed.`);
    }
    return true;
  };

  const ruffAvailable = checkOptional('ruff', ['check', '.'], 'Ruff extended lint');
  const mypyAvailable = checkOptional(
    'mypy',
    ['schemas/', 'server/src/services/leancert/', 'scripts/verify-python-contracts.py', 'tests/phase-14/python/'],
    'Mypy strict',
  );
  const pytestAvailable = checkOptional('pytest', ['-q'], 'Pytest suite');

  if (missingTools.length > 0) {
    notes.push(`SKIPPED-ENV optional tools not installed: ${missingTools.join(', ')}.`);
  }

  const counts = tallyCounts(findings, 'L5');
  const status: LayerStatus =
    counts.high > 0 || counts.critical > 0
      ? 'FAIL'
      : missingTools.length > 0
        ? 'SKIPPED-ENV'
        : 'PASS';

  return {
    id: 'L5',
    name: 'Python PEP, Ruff & Mypy',
    status,
    durationMs: Date.now() - t0,
    counts,
    notes,
    metrics: {
      pepErrors,
      pythonAvailable: true,
      ruffAvailable,
      mypyAvailable,
      pytestAvailable,
    },
  };
}

function runLayer6TestsAndContracts(findings: AuditFinding[]): LayerSummary {
  const t0 = Date.now();
  const notes: string[] = [];

  const noSkips = runCommand('npm', ['run', 'check:no-skips']);
  if (!noSkips.ok) {
    findings.push({
      rule: 'zero-skip-policy',
      layer: 'L6',
      area: 'tests',
      severity: 'high',
      message: 'Skipped, todo, or focused tests detected.',
    });
  } else {
    notes.push('Zero-skip policy passed.');
  }

  const contracts = runCommand('npm', ['run', 'contracts:check']);
  if (!contracts.ok) {
    findings.push({
      rule: 'contracts-parity',
      layer: 'L6',
      area: 'tests',
      severity: 'critical',
      message: 'Zod / Pydantic v2 / OpenAPI 3.1 contract parity failed.',
    });
  } else {
    notes.push('Contract parity (Zod <-> Pydantic <-> OpenAPI) passed.');
  }

  const testFiles = walkFiles(path.join(ROOT, 'tests'), ['.test.ts', '.test.tsx', '.spec.ts']);
  const scriptFiles = walkFiles(path.join(ROOT, 'scripts'), ['.ts', '.mjs', '.js', '.py']);
  notes.push(`Inventory: ${testFiles.length} test files, ${scriptFiles.length} automation scripts.`);

  let coverageLine = -1;
  const covSummaryPath = path.join(ROOT, 'coverage/coverage-summary.json');
  if (fs.existsSync(covSummaryPath)) {
    const cov = JSON.parse(fs.readFileSync(covSummaryPath, 'utf8')) as {
      total?: {
        statements?: { pct?: number };
        branches?: { pct?: number };
        functions?: { pct?: number };
        lines?: { pct?: number };
      };
    };
    const total = cov.total;
    if (total) {
      const vals = [
        ['statements', total.statements?.pct ?? 0],
        ['branches', total.branches?.pct ?? 0],
        ['functions', total.functions?.pct ?? 0],
        ['lines', total.lines?.pct ?? 0],
      ] as const;
      coverageLine = vals[3][1];
      for (const [k, pct] of vals) {
        if (pct < THRESHOLDS.coverageMin) {
          findings.push({
            rule: `coverage-${k}-below-min`,
            layer: 'L6',
            area: 'tests',
            severity: 'high',
            metric: pct,
            threshold: THRESHOLDS.coverageMin,
            message: `Coverage ${k} is ${pct}% (< ${THRESHOLDS.coverageMin}%).`,
          });
        }
      }
      notes.push(`Coverage snapshot: stmts=${vals[0][1]}% branch=${vals[1][1]}% fn=${vals[2][1]}% lines=${vals[3][1]}%.`);
    }
  } else {
    notes.push('No live coverage-summary.json found (run npm run test:coverage to refresh).');
  }

  const counts = tallyCounts(findings, 'L6');
  return {
    id: 'L6',
    name: 'Tests, Contracts & Scripts',
    status: statusFromCounts(counts, false),
    durationMs: Date.now() - t0,
    counts,
    notes,
    metrics: {
      testFilesCount: testFiles.length,
      scriptFilesCount: scriptFiles.length,
      coverageLinesPct: coverageLine,
    },
  };
}

function runLayer7Governance(findings: AuditFinding[]): LayerSummary {
  const t0 = Date.now();
  const notes: string[] = [];
  const checks: Array<{ cmd: string; rule: string; label: string }> = [
    { cmd: 'scan:secrets', rule: 'secret-scan', label: 'Secret scan' },
    { cmd: 'check-flag-expiry', rule: 'flag-expiry', label: 'Feature flag expiry' },
    { cmd: 'check:version', rule: 'version-consistency', label: 'Version consistency' },
    { cmd: 'arch:check-epistemic-authority', rule: 'epistemic-authority', label: 'AST Epistemic authority' },
  ];

  for (const c of checks) {
    const res = runCommand('npm', ['run', c.cmd]);
    if (!res.ok) {
      findings.push({
        rule: c.rule,
        layer: 'L7',
        area: 'config',
        severity: 'critical',
        message: `${c.label} failed.`,
      });
    } else {
      notes.push(`${c.label} passed.`);
    }
  }

  const counts = tallyCounts(findings, 'L7');
  return {
    id: 'L7',
    name: 'Governance, Security & Authority',
    status: statusFromCounts(counts, false),
    durationMs: Date.now() - t0,
    counts,
    notes,
    metrics: {
      checksExecuted: checks.length,
    },
  };
}

function formatScorecardMarkdown(
  snapshot: AuditSnapshot,
  deltas: Readonly<Record<string, number>> | null,
  regressions: readonly string[],
): string {
  const lines: string[] = [
    '# Multilayer Audit Scorecard',
    '',
    `- **Generated**: ${snapshot.generatedAt}`,
    `- **Mode**: \`${snapshot.mode}\``,
    `- **Overall Status**: **${snapshot.overallStatus}**`,
    `- **Findings**: critical=${snapshot.findingsCount.critical}, high=${snapshot.findingsCount.high}, medium=${snapshot.findingsCount.medium}, advisory=${snapshot.findingsCount.advisory}`,
    '',
    '## Layer Summary',
    '',
    '| Layer | Status | Time | Critical | High | Medium | Advisory | Key Notes |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |',
  ];

  for (const layer of snapshot.layers) {
    lines.push(
      `| ${layer.id} ${layer.name} | **${layer.status}** | ${layer.durationMs}ms | ${layer.counts.critical} | ${layer.counts.high} | ${layer.counts.medium} | ${layer.counts.advisory} | ${layer.notes.join(' ')} |`,
    );
  }

  lines.push('', '## Core Metrics & Ratchet Deltas', '', '| Metric | Current | Delta vs Baseline |', '| --- | ---: | ---: |');
  for (const [k, v] of Object.entries(snapshot.metrics)) {
    const delta = deltas && k in deltas ? deltas[k]! : 0;
    const deltaStr = deltas ? (delta > 0 ? `+${delta}` : `${delta}`) : 'n/a (baseline)';
    lines.push(`| \`${k}\` | ${v} | ${deltaStr} |`);
  }

  if (regressions.length > 0) {
    lines.push('', '## Ratchet Regressions', '');
    for (const r of regressions) lines.push(`- ${r}`);
  }

  lines.push('', '## Top 10 Risk Hotspots', '', '| File | Layer | LOC | Max Fn | Max CC | Double Casts | `!` | Empty Catch | Risk |', '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const h of snapshot.topHotspots.slice(0, 10)) {
    lines.push(
      `| \`${h.file}\` | ${h.layer} | ${h.lines} | ${h.maxFnLines} | ${h.maxCC} | ${h.casts} | ${h.nonNull} | ${h.emptyCatch} | ${h.riskScore} |`,
    );
  }

  lines.push('');
  return lines.join('\n');
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const shouldRun = (id: LayerId): boolean => args.layerFilter === null || args.layerFilter === id;

  const findings: AuditFinding[] = [];
  const layers: LayerSummary[] = [];
  const metrics: Record<string, number> = {};
  let hotspots: HotspotEntry[] = [];
  let fatRoutes: Array<{ file: string; lines: number }> = [];
  let fatHooks: Array<{ file: string; lines: number }> = [];

  if (shouldRun('L1') || shouldRun('L2') || shouldRun('L3')) {
    const tsAnalysis = analyzeTsCodebase(findings);
    Object.assign(metrics, tsAnalysis.l1Metrics, tsAnalysis.l2Metrics);
    hotspots = tsAnalysis.hotspots;
    fatRoutes = tsAnalysis.fatRoutes;
    fatHooks = tsAnalysis.fatHooks;

    if (shouldRun('L1')) {
      const c = tallyCounts(findings, 'L1');
      layers.push({
        id: 'L1',
        name: 'TS/TSX AST Structure & Complexity',
        status: statusFromCounts(c, args.ciStrict),
        durationMs: tsAnalysis.l1DurationMs,
        counts: c,
        notes: [
          `${tsAnalysis.l1Metrics.tsFiles} files (${tsAnalysis.l1Metrics.totalLoc} LOC), ${tsAnalysis.l1Metrics.totalFns} fns.`,
          `>80L=${tsAnalysis.l1Metrics.fnsOver80}, >150L=${tsAnalysis.l1Metrics.fnsOver150}, CC>15=${tsAnalysis.l1Metrics.fnsCcOver15}, CC>25=${tsAnalysis.l1Metrics.fnsCcOver25}, emptyCatch=${tsAnalysis.l1Metrics.emptyCatchBlocks} (cleanup=${tsAnalysis.l1Metrics.emptyCatchCleanup}, expected=${tsAnalysis.l1Metrics.emptyCatchExpected}, other=${tsAnalysis.l1Metrics.emptyCatchSwallowed}), asyncEffectNoCancel=${tsAnalysis.l1Metrics.asyncUseEffectNoCleanup}.`,
        ],
        metrics: tsAnalysis.l1Metrics,
      });
    }

    if (shouldRun('L2')) {
      const c = tallyCounts(findings, 'L2');
      layers.push({
        id: 'L2',
        name: 'Strict Typing & Cast Discipline',
        status: statusFromCounts(c, args.ciStrict),
        durationMs: tsAnalysis.l2DurationMs,
        counts: c,
        notes: [
          `any=${tsAnalysis.l2Metrics.anyNodes}, asUnknownAs=${tsAnalysis.l2Metrics.asUnknownAs}, nonNull=${tsAnalysis.l2Metrics.nonNullAssertions}, tsIgnore=${tsAnalysis.l2Metrics.tsIgnoreCount}, eslintDisable=${tsAnalysis.l2Metrics.eslintDisableTotal} (${tsAnalysis.l2Metrics.unjustifiedEslintDisable} unjustified), console=${tsAnalysis.l2Metrics.consoleCalls}, rawRegExp=${tsAnalysis.l2Metrics.unsafeDynamicRegExp}.`,
        ],
        metrics: tsAnalysis.l2Metrics,
      });
    }
  }

  if (shouldRun('L3')) {
    const l3 = runLayer3Architecture(findings, fatRoutes, fatHooks);
    layers.push(l3);
    metrics.crossLayerImports = Number(l3.metrics.crossLayerImports ?? 0);
  }

  if (shouldRun('L4') && (args.mode === 'full' || args.layerFilter === 'L4')) {
    const l4 = runLayer4Compiled(findings);
    layers.push(l4);
    metrics.maxChunkGzipKb = Number(l4.metrics.maxChunkGzipKb ?? 0);
    metrics.initLoadGzipKb = Number(l4.metrics.initLoadGzipKb ?? 0);
    metrics.clientBundleLeaks = Number(l4.metrics.clientBundleLeaks ?? 0);
  }

  if (shouldRun('L5') && (args.mode === 'full' || args.layerFilter === 'L5')) {
    layers.push(runLayer5Python(findings));
  }

  if (shouldRun('L6') && (args.mode === 'full' || args.layerFilter === 'L6')) {
    layers.push(runLayer6TestsAndContracts(findings));
  }

  if (shouldRun('L7')) {
    layers.push(runLayer7Governance(findings));
  }

  const findingsCount = emptyCounts();
  for (const f of findings) findingsCount[f.severity] += 1;

  // Ratchet comparison against baseline (only on full run with no single-layer filter)
  let deltas: Record<string, number> | null = null;
  const regressions: string[] = [];
  if (args.layerFilter === null && fs.existsSync(BASELINE_PATH) && !args.updateBaseline) {
    const baseline = JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8')) as AuditBaseline;
    deltas = {};
    for (const [k, v] of Object.entries(metrics)) {
      const prev = baseline.metrics[k];
      if (typeof prev === 'number') {
        deltas[k] = Math.round((v - prev) * 100) / 100;
      }
    }
    for (const key of RATCHET_METRICS) {
      const delta = deltas[key];
      if (delta !== undefined && delta > 0) {
        regressions.push(`Metric "${key}" regressed by +${delta} (${baseline.metrics[key]} -> ${metrics[key]}).`);
      }
    }
  }

  const hasFailLayer = layers.some((l) => l.status === 'FAIL');
  const overallStatus: 'PASS' | 'WARN' | 'FAIL' =
    hasFailLayer || regressions.length > 0
      ? 'FAIL'
      : layers.some((l) => l.status === 'WARN')
        ? 'WARN'
        : 'PASS';

  const snapshot: AuditSnapshot = {
    generatedAt: new Date().toISOString(),
    mode: args.mode,
    overallStatus,
    metrics,
    layers,
    topHotspots: hotspots.slice(0, 10),
    findingsCount,
  };

  if (!args.noReports) {
    fs.mkdirSync(REPORTS_DIR, { recursive: true });
    fs.writeFileSync(LATEST_JSON_PATH, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
    fs.writeFileSync(SCORECARD_MD_PATH, formatScorecardMarkdown(snapshot, deltas, regressions), 'utf8');
    if (args.updateBaseline || (!fs.existsSync(BASELINE_PATH) && args.mode === 'full' && args.layerFilter === null)) {
      const baseline: AuditBaseline = {
        capturedAt: snapshot.generatedAt,
        metrics,
      };
      fs.writeFileSync(BASELINE_PATH, `${JSON.stringify(baseline, null, 2)}\n`, 'utf8');
    }
  }

  console.log(`\n=== Multilayer Audit (${args.mode}) — ${overallStatus} ===`);
  for (const layer of layers) {
    console.log(
      `[${layer.status.padEnd(11)}] ${layer.id} ${layer.name.padEnd(36)} (${layer.durationMs}ms) C:${layer.counts.critical} H:${layer.counts.high} M:${layer.counts.medium} A:${layer.counts.advisory}`,
    );
  }
  console.log(
    `Totals: critical=${findingsCount.critical} high=${findingsCount.high} medium=${findingsCount.medium} advisory=${findingsCount.advisory}`,
  );
  if (regressions.length > 0) {
    console.error('\nRatchet regressions:');
    for (const r of regressions) console.error(`  - ${r}`);
  }
  if (!args.noReports) {
    console.log(`Scorecard written to: reports/audit-multilayer-scorecard.md`);
  }

  if (overallStatus === 'FAIL') {
    process.exit(1);
  }
  process.exit(0);
}

try {
  main();
} catch (err: unknown) {
  console.error(`Audit CLI error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(2);
}
