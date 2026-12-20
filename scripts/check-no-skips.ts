/**
 * Zero-Skip Discipline Gate
 *
 * Scans TypeScript/TSX/Python test suites under tests/ and fails non-zero
 * if any skipped, todo, or focused (.only / xit / skipTest) tests exist.
 */

import fs from 'node:fs';
import path from 'node:path';

interface SkipViolation {
  file: string;
  line: number;
  pattern: string;
  snippet: string;
}

const FORBIDDEN_PATTERNS: Array<{ name: string; regex: RegExp }> = [
  { name: 'vitest/jest .skip(', regex: /\b(?:describe|it|test|suite|context)\.skip\s*\(/ },
  { name: 'vitest/jest .todo(', regex: /\b(?:describe|it|test|suite|context)\.todo\s*\(/ },
  { name: 'vitest/jest .only(', regex: /\b(?:describe|it|test|suite|context)\.only\s*\(/ },
  { name: 'legacy xit/xdescribe/xtest', regex: /\b(?:xit|xdescribe|xtest)\s*\(/ },
  { name: 'unittest skipTest(', regex: /\.skipTest\s*\(/ },
  { name: 'pytest.mark.skip', regex: /@pytest\.mark\.skip(?:if)?\b/ },
  { name: 'unittest.skip', regex: /@unittest\.skip(?:If|Unless)?\b/ },
];

const COMMENT_FORBIDDEN_PATTERNS: Array<{ name: string; regex: RegExp }> = [
  { name: 'v8 ignore directive', regex: /\bv8\s+ignore\b/i },
  { name: 'c8 ignore directive', regex: /\bc8\s+ignore\b/i },
  { name: 'istanbul ignore directive', regex: /\bistanbul\s+ignore\b/i },
];

function collectTestFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '__pycache__' || entry.name === 'dist') {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectTestFiles(full));
    } else if (
      entry.isFile() &&
      (/\.(?:test|spec)\.(?:ts|tsx|js|jsx|mjs|cjs)$/.test(entry.name) ||
        /^test_.*\.py$/.test(entry.name))
    ) {
      files.push(full);
    }
  }
  return files;
}

function collectSourceFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'archive') {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectSourceFiles(full));
    } else if (entry.isFile() && /\.(?:ts|tsx|js|jsx|mjs)$/.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

function scanForSkips(rootDir: string): SkipViolation[] {
  const testFiles = [
    ...collectTestFiles(path.join(rootDir, 'tests')),
    ...collectTestFiles(path.join(rootDir, 'e2e')),
    path.join(rootDir, 'scripts/verify-python-contracts.py'),
  ].filter((f) => fs.existsSync(f));

  const violations: SkipViolation[] = [];
  for (const file of testFiles) {
    const rel = path.relative(rootDir, file);
    const lines = fs.readFileSync(file, 'utf-8').split(/\r?\n/);
    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx] ?? '';
      const trimmed = line.trim();
      for (const pat of COMMENT_FORBIDDEN_PATTERNS) {
        if (pat.regex.test(line)) {
          violations.push({
            file: rel,
            line: idx + 1,
            pattern: pat.name,
            snippet: trimmed.slice(0, 120),
          });
        }
      }
      if (trimmed.startsWith('//') || trimmed.startsWith('#') || trimmed.startsWith('*')) {
        continue;
      }
      for (const pat of FORBIDDEN_PATTERNS) {
        if (pat.regex.test(line)) {
          violations.push({
            file: rel,
            line: idx + 1,
            pattern: pat.name,
            snippet: trimmed.slice(0, 120),
          });
        }
      }
    }
  }

  // Also ensure zero coverage-ignore directives exist inside production source directories
  const sourceFiles = [
    ...collectSourceFiles(path.join(rootDir, 'src')),
    ...collectSourceFiles(path.join(rootDir, 'server')),
    ...collectSourceFiles(path.join(rootDir, 'shared')),
  ];
  for (const file of sourceFiles) {
    const rel = path.relative(rootDir, file);
    const lines = fs.readFileSync(file, 'utf-8').split(/\r?\n/);
    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx] ?? '';
      for (const pat of COMMENT_FORBIDDEN_PATTERNS) {
        if (pat.regex.test(line)) {
          violations.push({
            file: rel,
            line: idx + 1,
            pattern: pat.name,
            snippet: line.trim().slice(0, 120),
          });
        }
      }
    }
  }

  return violations;
}

function main(): void {
  const rootDir = process.cwd();
  const violations = scanForSkips(rootDir);
  if (violations.length > 0) {
    console.error(`❌ Zero-skip / coverage-integrity policy violated (${violations.length} finding(s)):`);
    for (const v of violations) {
      console.error(`  - ${v.file}:${v.line} [${v.pattern}] ${v.snippet}`);
    }
    process.exit(1);
  }
  console.log('✓ Zero-skip & coverage-integrity policy passed: 0 skipped/todo/focused tests or coverage-ignore directives (tests/, e2e/, src/, server/, shared/).');
}

main();
