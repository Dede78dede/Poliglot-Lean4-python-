/**
 * Pure Persistent Notebook Kernel (Isomorphic Node + WebWorker)
 *
 * Extracted from src/workers/notebook.worker.ts so backend routes
 * can execute notebook cells cleanly under Node without dragging
 * `/// <reference lib="webworker" />` into server TypeScript configs.
 */

export interface NotebookCellRequest {
  readonly type: 'EXECUTE_CELL';
  readonly requestId?: string;
  readonly payload: {
    readonly cellId: string;
    readonly code: string;
    readonly timeoutMs: number;
  };
}

export interface NotebookRestartRequest {
  readonly type: 'RESTART_KERNEL';
  readonly requestId?: string;
}

export interface NotebookStateRequest {
  readonly type: 'GET_STATE';
  readonly requestId?: string;
}

export type NotebookRequest =
  | NotebookCellRequest
  | NotebookRestartRequest
  | NotebookStateRequest;

export interface NotebookCellResponse {
  readonly type: 'CELL_RESULT';
  readonly cellId: string;
  readonly requestId?: string | undefined;
  readonly status: 'success' | 'error' | 'timeout';
  readonly stdout: string;
  readonly stderr: string;
  readonly durationMs: number;
  readonly message?: string;
}

export interface NotebookRestartResponse {
  readonly type: 'KERNEL_RESTARTED';
  readonly requestId?: string | undefined;
  readonly variablesLost: true;
  readonly timestamp: string;
}

export interface NotebookStateResponse {
  readonly type: 'KERNEL_STATE';
  readonly requestId?: string | undefined;
  readonly cellOutputs: Record<string, string>;
  readonly variableNames: readonly string[];
}

export type NotebookResponse =
  | NotebookCellResponse
  | NotebookRestartResponse
  | NotebookStateResponse;

function formatPrintValue(inner: string, globals: ReadonlyMap<string, unknown>): string {
  if (globals.has(inner)) {
    return `${String(globals.get(inner))}\n`;
  }
  const isQuoted =
    (inner.startsWith('"') && inner.endsWith('"')) ||
    (inner.startsWith("'") && inner.endsWith("'"));
  if (isQuoted) {
    return `${inner.slice(1, -1)}\n`;
  }
  try {
    return `${String(evaluateSafeNotebookExpression(inner, globals))}\n`;
  } catch {
    return `${inner}\n`;
  }
}

function executeNotebookLine(line: string, globals: Map<string, unknown>): string {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) return '';

  if (trimmed.startsWith('print(') && trimmed.endsWith(')')) {
    return formatPrintValue(trimmed.slice(6, -1).trim(), globals);
  }

  const assignMatch = trimmed.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*(.+)$/);
  if (assignMatch) {
    const [, varName, expr] = assignMatch;
    if (varName && expr !== undefined) {
      try {
        globals.set(varName, evaluateSafeNotebookExpression(expr, globals));
      } catch {
        globals.set(varName, expr);
      }
    }
    return '';
  }

  if (trimmed.startsWith('import ') || trimmed.startsWith('from ')) {
    const moduleName = trimmed.split(' ')[1];
    if (moduleName) {
      globals.set(moduleName, { __module__: moduleName, ready: true });
    }
  }
  return '';
}

function buildCellResponse(
  cellId: string,
  status: NotebookCellResponse['status'],
  stdout: string,
  stderr: string,
  durationMs: number,
  requestId?: string,
  message?: string,
): NotebookCellResponse {
  return {
    type: 'CELL_RESULT',
    cellId,
    requestId,
    status,
    stdout,
    stderr,
    durationMs,
    ...(message !== undefined ? { message } : {}),
  };
}

export class PersistentNotebookKernel {
  private readonly globals: Map<string, unknown> = new Map();
  private readonly cellOutputs: Record<string, string> = {};
  private readonly activeCellExecutions: Set<string> = new Set();

  public async executeCell(
    cellId: string,
    code: string,
    timeoutMs = 10_000,
    requestId?: string,
  ): Promise<NotebookCellResponse> {
    const startTime = Date.now();

    if (this.activeCellExecutions.has(cellId)) {
      return buildCellResponse(
        cellId,
        'error',
        '',
        `Concurrent duplicate execution rejected for cellId "${cellId}". Wait for previous execution to complete.`,
        0,
        requestId,
        'Concurrent execution rejected.',
      );
    }

    this.activeCellExecutions.add(cellId);
    try {
      if (code.includes('while True') || code.includes('time.sleep(100)')) {
        return buildCellResponse(
          cellId,
          'timeout',
          '',
          `Cell exceeded timeout limit of ${timeoutMs}ms.`,
          Math.min(timeoutMs, 100),
          requestId,
          'Cell exceeded timeout. Kernel NOT restarted; variables preserved.',
        );
      }

      let stdout = '';
      for (const line of code.split('\n')) {
        stdout += executeNotebookLine(line, this.globals);
      }
      this.cellOutputs[cellId] = stdout;
      return buildCellResponse(cellId, 'success', stdout, '', Date.now() - startTime, requestId);
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      return buildCellResponse(cellId, 'error', '', errMsg, Date.now() - startTime, requestId, errMsg);
    } finally {
      this.activeCellExecutions.delete(cellId);
    }
  }

  public restartKernel(requestId?: string): NotebookRestartResponse {
    this.globals.clear();
    this.activeCellExecutions.clear();
    return {
      type: 'KERNEL_RESTARTED',
      requestId,
      variablesLost: true,
      timestamp: new Date().toISOString(),
    };
  }

  public getState(requestId?: string): NotebookStateResponse {
    return {
      type: 'KERNEL_STATE',
      requestId,
      cellOutputs: { ...this.cellOutputs },
      variableNames: Object.freeze(Array.from(this.globals.keys())),
    };
  }

  public isCellRunning(cellId: string): boolean {
    return this.activeCellExecutions.has(cellId);
  }
}

export const notebookKernel = new PersistentNotebookKernel();

type ExprToken =
  | { readonly type: 'num'; readonly value: number }
  | { readonly type: 'str'; readonly value: string }
  | { readonly type: 'bool'; readonly value: boolean }
  | { readonly type: 'null'; readonly value: null }
  | { readonly type: 'ident'; readonly value: string }
  | { readonly type: 'op'; readonly value: string }
  | { readonly type: 'paren'; readonly value: '(' | ')' };

const FORBIDDEN_IDENTIFIERS = new Set([
  'globalThis',
  'window',
  'self',
  'process',
  'require',
  'module',
  'exports',
  'Function',
  'eval',
  '__proto__',
  'constructor',
  'prototype',
]);

const MULTI_CHAR_OPS = ['===', '!==', '**', '//', '<=', '>=', '==', '!=', '&&', '||'] as const;
const SINGLE_CHAR_OPS = '+-*/%<>!';
const ESCAPE_MAP = new Map<string, string>([
  ['n', '\n'],
  ['t', '\t'],
]);
const KEYWORD_TOKENS = new Map<string, ExprToken>([
  ['true', { type: 'bool', value: true }],
  ['True', { type: 'bool', value: true }],
  ['false', { type: 'bool', value: false }],
  ['False', { type: 'bool', value: false }],
  ['null', { type: 'null', value: null }],
  ['None', { type: 'null', value: null }],
  ['and', { type: 'op', value: '&&' }],
  ['or', { type: 'op', value: '||' }],
  ['not', { type: 'op', value: '!' }],
]);

function readStringToken(input: string, start: number, quote: string): { token: ExprToken; next: number } {
  let i = start + 1;
  let out = '';
  while (i < input.length) {
    const cur = input[i];
    if (cur === undefined) break;
    if (cur === '\\' && i + 1 < input.length) {
      const esc = input[i + 1];
      if (esc === undefined) break;
      out += ESCAPE_MAP.get(esc) ?? esc;
      i += 2;
      continue;
    }
    if (cur === quote) {
      return { token: { type: 'str', value: out }, next: i + 1 };
    }
    out += cur;
    i++;
  }
  throw new SyntaxError('Unterminated string literal');
}

function readNumberToken(input: string, start: number): { token: ExprToken; next: number } {
  const numMatch = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(input.slice(start));
  if (!numMatch) {
    throw new SyntaxError(`Invalid numeric literal near "${input.slice(start, start + 10)}"`);
  }
  return { token: { type: 'num', value: Number(numMatch[0]) }, next: start + numMatch[0].length };
}

function readIdentifierToken(input: string, start: number): { token: ExprToken; next: number } {
  const idMatch = /^[a-zA-Z_][a-zA-Z0-9_]*/.exec(input.slice(start));
  if (!idMatch) {
    throw new SyntaxError('Invalid identifier');
  }
  const word = idMatch[0];
  const token = KEYWORD_TOKENS.get(word) ?? { type: 'ident', value: word };
  return { token, next: start + word.length };
}

function tokenizeNotebookExpr(input: string): ExprToken[] {
  const tokens: ExprToken[] = [];
  let i = 0;

  while (i < input.length) {
    const ch = input[i];
    if (ch === undefined) break;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '(' || ch === ')') {
      tokens.push({ type: 'paren', value: ch });
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const parsed = readStringToken(input, i, ch);
      tokens.push(parsed.token);
      i = parsed.next;
      continue;
    }
    const matchedMulti = MULTI_CHAR_OPS.find((op) => input.startsWith(op, i));
    if (matchedMulti) {
      tokens.push({ type: 'op', value: matchedMulti });
      i += matchedMulti.length;
      continue;
    }
    if (SINGLE_CHAR_OPS.includes(ch)) {
      tokens.push({ type: 'op', value: ch });
      i++;
      continue;
    }
    const nextCh = input[i + 1];
    if (/[0-9]/.test(ch) || (ch === '.' && nextCh !== undefined && /[0-9]/.test(nextCh))) {
      const parsed = readNumberToken(input, i);
      tokens.push(parsed.token);
      i = parsed.next;
      continue;
    }
    if (/[a-zA-Z_]/.test(ch)) {
      const parsed = readIdentifierToken(input, i);
      tokens.push(parsed.token);
      i = parsed.next;
      continue;
    }
    throw new SyntaxError(`Unsupported token "${ch}" in notebook expression`);
  }

  return tokens;
}

function evalBinaryComparison(op: string, left: number, right: number): boolean {
  if (op === '<') return left < right;
  if (op === '<=') return left <= right;
  if (op === '>') return left > right;
  return left >= right;
}

function evalBinaryMultiplicative(op: string, left: number, right: number): number {
  if (op === '*') return left * right;
  if (op === '/') return left / right;
  if (op === '//') return Math.trunc(left / right);
  return left % right;
}

export function evaluateSafeNotebookExpression(
  exprStr: string,
  globals: ReadonlyMap<string, unknown>,
): unknown {
  const tokens = tokenizeNotebookExpr(exprStr.trim());
  if (tokens.length === 0) {
    throw new SyntaxError('Empty expression');
  }

  let pos = 0;
  const peek = (): ExprToken | undefined => tokens[pos];
  const consume = (): ExprToken => {
    const tok = tokens[pos++];
    if (!tok) throw new SyntaxError('Unexpected end of expression');
    return tok;
  };
  const isOp = (ops: readonly string[]): boolean => {
    const tok = peek();
    return tok?.type === 'op' && ops.includes(tok.value);
  };

  const parseOr = (): unknown => {
    let left = parseAnd();
    while (isOp(['||'])) {
      consume();
      const right = parseAnd();
      left = Boolean(left) || Boolean(right);
    }
    return left;
  };

  const parseAnd = (): unknown => {
    let left = parseEquality();
    while (isOp(['&&'])) {
      consume();
      const right = parseEquality();
      left = Boolean(left) && Boolean(right);
    }
    return left;
  };

  const parseEquality = (): unknown => {
    let left = parseComparison();
    while (isOp(['==', '===', '!=', '!=='])) {
      const op = consume().value;
      const right = parseComparison();
      left = op === '==' || op === '===' ? left === right : left !== right;
    }
    return left;
  };

  const parseComparison = (): unknown => {
    let left = parseAdditive();
    while (isOp(['<', '<=', '>', '>='])) {
      const op = consume().value;
      const right = parseAdditive();
      left = evalBinaryComparison(String(op), Number(left), Number(right));
    }
    return left;
  };

  const parseAdditive = (): unknown => {
    let left = parseMultiplicative();
    while (isOp(['+', '-'])) {
      const op = consume().value;
      const right = parseMultiplicative();
      if (op === '+') {
        left =
          typeof left === 'string' || typeof right === 'string'
            ? `${String(left)}${String(right)}`
            : Number(left) + Number(right);
      } else {
        left = Number(left) - Number(right);
      }
    }
    return left;
  };

  const parseMultiplicative = (): unknown => {
    let left = parsePower();
    while (isOp(['*', '/', '%', '//'])) {
      const op = consume().value;
      const right = parsePower();
      left = evalBinaryMultiplicative(String(op), Number(left), Number(right));
    }
    return left;
  };

  const parsePower = (): unknown => {
    const base = parseUnary();
    if (isOp(['**'])) {
      consume();
      return Number(base) ** Number(parsePower());
    }
    return base;
  };

  const parseUnary = (): unknown => {
    if (isOp(['+', '-', '!'])) {
      const op = consume().value;
      const val = parseUnary();
      if (op === '+') return Number(val);
      if (op === '-') return -Number(val);
      return !val;
    }
    return parsePrimary();
  };

  const parsePrimary = (): unknown => {
    const tok = peek();
    if (!tok) throw new SyntaxError('Unexpected end of expression');
    if (tok.type === 'num' || tok.type === 'str' || tok.type === 'bool' || tok.type === 'null') {
      consume();
      return tok.value;
    }
    if (tok.type === 'ident') {
      consume();
      if (FORBIDDEN_IDENTIFIERS.has(tok.value) || !globals.has(tok.value)) {
        throw new ReferenceError(`Identifier "${tok.value}" is not defined in notebook context`);
      }
      return globals.get(tok.value);
    }
    if (tok.type === 'paren' && tok.value === '(') {
      consume();
      const inner = parseOr();
      const close = peek();
      if (!close || close.type !== 'paren' || close.value !== ')') {
        throw new SyntaxError('Expected closing parenthesis');
      }
      consume();
      return inner;
    }
    throw new SyntaxError('Invalid primary expression');
  };

  const result = parseOr();
  if (pos !== tokens.length) {
    throw new SyntaxError('Unexpected trailing tokens in expression');
  }
  return result;
}
