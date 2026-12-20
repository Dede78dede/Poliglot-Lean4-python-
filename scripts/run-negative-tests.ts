/**
 * Negative Compile-Test CLI Gate
 *
 * Verifies that `tests/negative/tsc-fails.test.ts` MUST fail strict TypeScript
 * checking with the expected intentional type diagnostics (non-zero exit code).
 */

import { spawnSync } from 'node:child_process';
import path from 'node:path';

const REQUIRED_ERRORS = [
  'TS7006', // implicit any parameter
  'TS18047', // possible null dereference
  'TS2322', // strict string-to-number mismatch
] as const;

function main(): void {
  const rootDir = process.cwd();
  const tscBin = path.join(rootDir, 'node_modules/.bin/tsc');
  const targetFile = path.join(rootDir, 'tests/negative/tsc-fails.test.ts');

  const res = spawnSync(
    tscBin,
    [
      '--ignoreConfig',
      '--noEmit',
      '--strict',
      '--target',
      'ES2022',
      '--module',
      'ESNext',
      '--moduleResolution',
      'bundler',
      '--skipLibCheck',
      targetFile,
    ],
    {
      cwd: rootDir,
      encoding: 'utf-8',
    },
  );

  const combined = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;
  if (res.status === 0) {
    console.error('❌ Negative compile gate FAILED: tsc unexpectedly exited 0 on tests/negative/tsc-fails.test.ts');
    process.exit(1);
  }

  const missingCodes = REQUIRED_ERRORS.filter((code) => !combined.includes(code));
  if (missingCodes.length > 0) {
    console.error(
      `❌ Negative compile gate FAILED: missing expected error code(s) [${missingCodes.join(', ')}]. Output:\n${combined}`,
    );
    process.exit(1);
  }

  const errorCount = (combined.match(/error TS\d+:/g) ?? []).length;
  console.log(
    `✓ Negative compile gate passed: tests/negative/tsc-fails.test.ts failed as expected (exit=${res.status}, diagnostics=${errorCount}).`,
  );
}

main();
