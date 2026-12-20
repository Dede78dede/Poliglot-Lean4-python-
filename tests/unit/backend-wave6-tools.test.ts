import { describe, it, expect, vi, afterEach } from 'vitest';

const { execFileMock } = vi.hoisted(() => ({
  execFileMock: vi.fn(),
}));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    default: { ...actual, execFile: execFileMock },
    execFile: execFileMock,
  };
});

import { fixPythonCode } from '../../server/src/services/autocorrect/ruff-fixer';

describe('Backend Wave 6 Tools (ruff-fixer native execFile & fallback)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    execFileMock.mockReset();
  });

  it('exercises native ruff CLI success branch with allowUnsafe and deduplicated rule codes', async () => {
    execFileMock.mockImplementation((_bin: string, _args: string[], _opts: unknown, cb: (err: Error | null, res: { stdout: string; stderr: string }) => void) => {
      cb(null, {
        stdout: 'Fixed F401 unused import and E501 line too long\nRepeat F401',
        stderr: 'Warning W291 trailing whitespace',
      });
    });

    const result = await fixPythonCode('import os\nx = 1\n', { allowUnsafe: true });
    expect(result.engine).toBe('native-ruff');
    expect(result.unsafeApplied).toBe(true);
    expect(result.appliedRules).toEqual(['F401', 'E501', 'W291']);
    expect(result.correctedCode).toBe('import os\nx = 1\n');
    expect(execFileMock.mock.calls[0]?.[0]).toBe('ruff');
    expect(execFileMock.mock.calls[0]?.[1]).toContain('--unsafe-fixes');
  });

  it('exercises native ruff CLI success branch with allowUnsafe=false and no rule matches', async () => {
    execFileMock.mockImplementation((_bin: string, _args: string[], _opts: unknown, cb: (err: Error | null, res: { stdout: string; stderr: string }) => void) => {
      cb(null, { stdout: 'All checks passed!', stderr: '' });
    });

    const result = await fixPythonCode('x = 1\n');
    expect(result.engine).toBe('native-ruff');
    expect(result.unsafeApplied).toBe(false);
    expect(result.appliedRules).toEqual([]);
  });

  it('falls back to deterministic engine when native ruff execFile fails', async () => {
    execFileMock.mockImplementation((_bin: string, _args: string[], _opts: unknown, cb: (err: Error | null) => void) => {
      cb(new Error('ruff not found'));
    });

    const result = await fixPythonCode('x = 1   \n', { allowUnsafe: true });
    expect(result.engine).toBe('deterministic-fallback');
  });
});
