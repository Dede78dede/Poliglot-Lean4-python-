/**
 * Deterministic Lean 4 Lexical Preflight Scanner (`shared/verification/lean-lexical-preflight.ts`)
 *
 * State-machine lexer handling:
 * - `normal` code
 * - `line_comment` (`-- ... \n`)
 * - nested `block_comment` (`/- ... -/`, arbitrary nesting depth)
 * - `string_literal` (`"..."` with `\"` and `\\` escapes)
 *
 * Detects whole-token `sorry` and `admit` with exact 1-based `{ path, line, column, token }`.
 * Prevents both bypasses (never confuses code with comments) and false positives
 * (ignores occurrences in comments, strings, or compound identifiers like `my_sorry`).
 */

export type LeanLexicalState =
  | 'normal'
  | 'line_comment'
  | 'block_comment'
  | 'string_literal';

export type UnprovenToken = 'sorry' | 'admit';

export interface PreflightIssue {
  readonly path: string;
  readonly line: number;
  readonly column: number;
  readonly token: UnprovenToken;
}

export interface LeanPreflightResult {
  readonly ok: boolean;
  readonly issues: readonly PreflightIssue[];
}

export interface LeanPreflightFile {
  readonly path: string;
  readonly content: string;
}

const UNPROVEN_TOKENS = new Set<string>(['sorry', 'admit']);

function isIdentChar(ch: string): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  // ASCII letters, digits, _, ', . (Wait: dot separates namespaces; in Lean `sorry` is a standalone token,
  // whereas `my_sorry` or `sorry1` or `sorry'` is an identifier).
  if (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    code === 95 || // _
    code === 39 // '
  ) {
    return true;
  }
  // Treat non-ASCII Unicode identifier letters (e.g. Greek, subscripts) as identifier characters
  return code > 127 && !/\s/.test(ch);
}

/**
 * Scans a single Lean 4 snippet or file for unproven `sorry` / `admit` tokens
 * outside comments and string literals.
 */
export function scanLeanSnippetPreflight(
  source: string,
  filePath = 'Main.lean',
): LeanPreflightResult {
  const issues: PreflightIssue[] = [];
  let state: LeanLexicalState = 'normal';
  let blockCommentDepth = 0;

  let line = 1;
  let column = 1;
  const len = source.length;
  let i = 0;

  const advance = (count = 1): void => {
    for (let k = 0; k < count && i < len; k++) {
      if (source[i] === '\n') {
        line++;
        column = 1;
      } else {
        column++;
      }
      i++;
    }
  };

  while (i < len) {
    const ch = source[i] ?? '';
    const next = i + 1 < len ? source[i + 1] : '';

    if (state === 'line_comment') {
      if (ch === '\n') {
        state = 'normal';
      }
      advance(1);
      continue;
    }

    if (state === 'block_comment') {
      if (ch === '/' && next === '-') {
        blockCommentDepth++;
        advance(2);
        continue;
      }
      if (ch === '-' && next === '/') {
        blockCommentDepth--;
        advance(2);
        if (blockCommentDepth <= 0) {
          blockCommentDepth = 0;
          state = 'normal';
        }
        continue;
      }
      advance(1);
      continue;
    }

    if (state === 'string_literal') {
      if (ch === '\\') {
        // Consume backslash and escaped char (if present on same/next pos)
        advance(i + 1 < len ? 2 : 1);
        continue;
      }
      if (ch === '"') {
        state = 'normal';
      }
      advance(1);
      continue;
    }

    // state === 'normal'
    if (ch === '-' && next === '-') {
      state = 'line_comment';
      advance(2);
      continue;
    }

    if (ch === '/' && next === '-') {
      state = 'block_comment';
      blockCommentDepth = 1;
      advance(2);
      continue;
    }

    if (ch === '"') {
      state = 'string_literal';
      advance(1);
      continue;
    }

    if (isIdentChar(ch)) {
      const tokenLine = line;
      const tokenCol = column;
      let token = '';
      while (i < len) {
        const cur = source[i];
        if (cur === undefined || !isIdentChar(cur)) break;
        token += cur;
        advance(1);
      }
      if (UNPROVEN_TOKENS.has(token)) {
        issues.push({
          path: filePath,
          line: tokenLine,
          column: tokenCol,
          token: token as UnprovenToken,
        });
      }
      continue;
    }

    advance(1);
  }

  return {
    ok: issues.length === 0,
    issues,
  };
}

/**
 * Scans all `.lean` files in a project payload, skipping `lakefile.lean`.
 */
export function scanLeanProjectPreflight(
  files: readonly LeanPreflightFile[],
): LeanPreflightResult {
  const allIssues: PreflightIssue[] = [];

  for (const file of files) {
    const normalizedPath = file.path.replace(/\\/g, '/');
    const baseName = normalizedPath.split('/').pop()?.toLowerCase() ?? '';

    if (baseName === 'lakefile.lean') {
      continue;
    }
    if (!normalizedPath.endsWith('.lean')) {
      continue;
    }

    const res = scanLeanSnippetPreflight(file.content, file.path);
    if (!res.ok) {
      allIssues.push(...res.issues);
    }
  }

  return {
    ok: allIssues.length === 0,
    issues: allIssues,
  };
}
