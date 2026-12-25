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
interface LexerCursor {
  readonly source: string;
  readonly filePath: string;
  readonly len: number;
  readonly issues: PreflightIssue[];
  state: LeanLexicalState;
  blockCommentDepth: number;
  line: number;
  column: number;
  index: number;
}

function advanceCursor(cursor: LexerCursor, count = 1): void {
  for (let k = 0; k < count && cursor.index < cursor.len; k++) {
    if (cursor.source[cursor.index] === '\n') {
      cursor.line++;
      cursor.column = 1;
    } else {
      cursor.column++;
    }
    cursor.index++;
  }
}

function stepLineComment(cursor: LexerCursor, ch: string): void {
  if (ch === '\n') {
    cursor.state = 'normal';
  }
  advanceCursor(cursor, 1);
}

function stepBlockComment(cursor: LexerCursor, ch: string, next: string): void {
  if (ch === '/' && next === '-') {
    cursor.blockCommentDepth++;
    advanceCursor(cursor, 2);
    return;
  }
  if (ch === '-' && next === '/') {
    cursor.blockCommentDepth--;
    advanceCursor(cursor, 2);
    if (cursor.blockCommentDepth <= 0) {
      cursor.blockCommentDepth = 0;
      cursor.state = 'normal';
    }
    return;
  }
  advanceCursor(cursor, 1);
}

function stepStringLiteral(cursor: LexerCursor, ch: string): void {
  if (ch === '\\') {
    // Consume backslash and escaped char (if present on same/next pos)
    advanceCursor(cursor, cursor.index + 1 < cursor.len ? 2 : 1);
    return;
  }
  if (ch === '"') {
    cursor.state = 'normal';
  }
  advanceCursor(cursor, 1);
}

function stepNormalState(cursor: LexerCursor, ch: string, next: string): void {
  if (ch === '-' && next === '-') {
    cursor.state = 'line_comment';
    advanceCursor(cursor, 2);
    return;
  }
  if (ch === '/' && next === '-') {
    cursor.state = 'block_comment';
    cursor.blockCommentDepth = 1;
    advanceCursor(cursor, 2);
    return;
  }
  if (ch === '"') {
    cursor.state = 'string_literal';
    advanceCursor(cursor, 1);
    return;
  }
  if (isIdentChar(ch)) {
    const tokenLine = cursor.line;
    const tokenCol = cursor.column;
    let token = '';
    while (cursor.index < cursor.len) {
      const cur = cursor.source[cursor.index];
      if (cur === undefined || !isIdentChar(cur)) break;
      token += cur;
      advanceCursor(cursor, 1);
    }
    if (UNPROVEN_TOKENS.has(token)) {
      cursor.issues.push({
        path: cursor.filePath,
        line: tokenLine,
        column: tokenCol,
        token: token as UnprovenToken,
      });
    }
    return;
  }
  advanceCursor(cursor, 1);
}

export function scanLeanSnippetPreflight(
  source: string,
  filePath = 'Main.lean',
): LeanPreflightResult {
  const cursor: LexerCursor = {
    source,
    filePath,
    len: source.length,
    issues: [],
    state: 'normal',
    blockCommentDepth: 0,
    line: 1,
    column: 1,
    index: 0,
  };

  while (cursor.index < cursor.len) {
    const ch = source[cursor.index] ?? '';
    const next = cursor.index + 1 < cursor.len ? (source[cursor.index + 1] ?? '') : '';

    switch (cursor.state) {
      case 'line_comment':
        stepLineComment(cursor, ch);
        break;
      case 'block_comment':
        stepBlockComment(cursor, ch, next);
        break;
      case 'string_literal':
        stepStringLiteral(cursor, ch);
        break;
      case 'normal':
        stepNormalState(cursor, ch, next);
        break;
    }
  }

  return {
    ok: cursor.issues.length === 0,
    issues: cursor.issues,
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
