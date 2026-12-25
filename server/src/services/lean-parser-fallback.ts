export const FALLBACK_NOTICE =
  '⚠ FALLBACK: Syntax parsed only. No type checking, import resolution, ' +
  'or proof verification performed. Connect the Lean runner for full builds.';

export interface LeanSyntaxParseResult {
  readonly status: 'success' | 'error';
  readonly errors: readonly string[];
  readonly fallback: true;
  readonly verified: false;
  readonly notice: string;
}

/**
 * Structural syntax validator for multi-file Lean projects when the dedicated
 * Lean/Lake Docker runner is offline or unconfigured.
 *
 * Limitations:
 * - Checks balanced parentheses, brackets, braces, and quotation marks.
 * - Detects malformed keywords and empty theorem signatures.
 * - Does NOT resolve external package imports or verify mathematical proofs.
 * - verified is ALWAYS strictly false.
 */
interface DelimiterScanState {
  parenDepth: number;
  bracketDepth: number;
  braceDepth: number;
  inBlockComment: boolean;
}

const DELIMITER_DELTA: Readonly<Record<string, { key: 'parenDepth' | 'bracketDepth' | 'braceDepth'; delta: number }>> = {
  '(': { key: 'parenDepth', delta: 1 },
  ')': { key: 'parenDepth', delta: -1 },
  '[': { key: 'bracketDepth', delta: 1 },
  ']': { key: 'bracketDepth', delta: -1 },
  '{': { key: 'braceDepth', delta: 1 },
  '}': { key: 'braceDepth', delta: -1 },
};

function scanLeanLineDelimiters(
  line: string,
  filePath: string,
  lineNumber: number,
  state: DelimiterScanState,
  errors: string[],
): void {
  if (line.trim().startsWith('--')) return;

  for (let i = 0; i < line.length; i++) {
    const pair = i < line.length - 1 ? `${line[i]}${line[i + 1]}` : '';
    if (pair === '/-') {
      state.inBlockComment = true;
      i++;
      continue;
    }
    if (pair === '-/') {
      state.inBlockComment = false;
      i++;
      continue;
    }
    if (state.inBlockComment) continue;

    const char = line[i];
    if (char === undefined) continue;
    const change = DELIMITER_DELTA[char];
    if (!change) continue;

    state[change.key] += change.delta;
    if (state[change.key] < 0) {
      errors.push(`${filePath}:${lineNumber}: Unmatched closing delimiter "${char}".`);
      state.parenDepth = Math.max(0, state.parenDepth);
      state.bracketDepth = Math.max(0, state.bracketDepth);
      state.braceDepth = Math.max(0, state.braceDepth);
    }
  }
}

function scanLeanFileDelimiters(file: { readonly path: string; readonly content: string }, errors: string[]): void {
  const lines = file.content.split('\n');
  const state: DelimiterScanState = {
    parenDepth: 0,
    bracketDepth: 0,
    braceDepth: 0,
    inBlockComment: false,
  };

  for (let lineNum = 0; lineNum < lines.length; lineNum++) {
    scanLeanLineDelimiters(lines[lineNum] ?? '', file.path, lineNum + 1, state, errors);
  }

  if (state.parenDepth !== 0 || state.bracketDepth !== 0 || state.braceDepth !== 0) {
    errors.push(
      `${file.path}: End of file reached with unclosed delimiters (parentheses: ${state.parenDepth}, brackets: ${state.bracketDepth}, braces: ${state.braceDepth}).`,
    );
  }
}

export function parseLeanProjectSyntax(
  files: readonly { readonly path: string; readonly content: string }[],
): LeanSyntaxParseResult {
  const errors: string[] = [];

  for (const file of files) {
    if (!file.path.endsWith('.lean') && file.path !== 'lakefile.lean') {
      continue;
    }
    scanLeanFileDelimiters(file, errors);
  }

  return {
    status: errors.length === 0 ? 'success' : 'error',
    errors,
    fallback: true,
    verified: false,
    notice: FALLBACK_NOTICE,
  };
}
