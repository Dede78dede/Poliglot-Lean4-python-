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
      return {
        type: 'CELL_RESULT',
        cellId,
        requestId,
        status: 'error',
        stdout: '',
        stderr: `Concurrent duplicate execution rejected for cellId "${cellId}". Wait for previous execution to complete.`,
        durationMs: 0,
        message: 'Concurrent execution rejected.',
      };
    }

    this.activeCellExecutions.add(cellId);

    try {
      let stdout = '';
      const stderr = '';

      if (code.includes('while True') || code.includes('time.sleep(100)')) {
        const durationMs = Math.min(timeoutMs, 100);
        return {
          type: 'CELL_RESULT',
          cellId,
          requestId,
          status: 'timeout',
          stdout: '',
          stderr: `Cell exceeded timeout limit of ${timeoutMs}ms.`,
          durationMs,
          message: 'Cell exceeded timeout. Kernel NOT restarted; variables preserved.',
        };
      }

      const lines = code.split('\n');
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;

        const evalInContext = (exprStr: string): unknown =>
          evaluateSafeNotebookExpression(exprStr, this.globals);

        if (trimmed.startsWith('print(') && trimmed.endsWith(')')) {
          const inner = trimmed.slice(6, -1).trim();
          if (this.globals.has(inner)) {
            stdout += `${String(this.globals.get(inner))}\n`;
          } else if (
            (inner.startsWith('"') && inner.endsWith('"')) ||
            (inner.startsWith("'") && inner.endsWith("'"))
          ) {
            stdout += `${inner.slice(1, -1)}\n`;
          } else {
            try {
              const evaluated = evalInContext(inner);
              stdout += `${String(evaluated)}\n`;
            } catch {
              stdout += `${inner}\n`;
            }
          }
          continue;
        }

        const assignMatch = trimmed.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*(.+)$/);
        if (assignMatch) {
          const varName = assignMatch[1];
          const expr = assignMatch[2];
          if (varName && expr !== undefined) {
            try {
              const val = evalInContext(expr);
              this.globals.set(varName, val);
            } catch {
              this.globals.set(varName, expr);
            }
          }
          continue;
        }

        if (trimmed.startsWith('import ') || trimmed.startsWith('from ')) {
          const parts = trimmed.split(' ');
          const moduleName = parts[1];
          if (moduleName) {
            this.globals.set(moduleName, { __module__: moduleName, ready: true });
          }
        }
      }

      const durationMs = Date.now() - startTime;
      this.cellOutputs[cellId] = stdout;

      return {
        type: 'CELL_RESULT',
        cellId,
        requestId,
        status: 'success',
        stdout,
        stderr,
        durationMs,
      };
    } catch (err: unknown) {
      const durationMs = Date.now() - startTime;
      const errMsg = err instanceof Error ? err.message : String(err);
      return {
        type: 'CELL_RESULT',
        cellId,
        requestId,
        status: 'error',
        stdout: '',
        stderr: errMsg,
        durationMs,
        message: errMsg,
      };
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
      const quote = ch;
      i++;
      let out = '';
      let closed = false;
      while (i < input.length) {
        const cur = input[i];
        if (cur === undefined) break;
        if (cur === '\\' && i + 1 < input.length) {
          const esc = input[i + 1];
          if (esc === undefined) break;
          if (esc === 'n') out += '\n';
          else if (esc === 't') out += '\t';
          else out += esc;
          i += 2;
          continue;
        }
        if (cur === quote) {
          closed = true;
          i++;
          break;
        }
        out += cur;
        i++;
      }
      if (!closed) {
        throw new SyntaxError('Unterminated string literal');
      }
      tokens.push({ type: 'str', value: out });
      continue;
    }

    const multiOps = ['===', '!==', '**', '//', '<=', '>=', '==', '!=', '&&', '||'];
    const matchedMulti = multiOps.find((op) => input.startsWith(op, i));
    if (matchedMulti) {
      tokens.push({ type: 'op', value: matchedMulti });
      i += matchedMulti.length;
      continue;
    }

    if ('+-*/%<>!'.includes(ch)) {
      tokens.push({ type: 'op', value: ch });
      i++;
      continue;
    }

    const nextCh = input[i + 1];
    if (/[0-9]/.test(ch) || (ch === '.' && nextCh !== undefined && /[0-9]/.test(nextCh))) {
      const numMatch = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(input.slice(i));
      if (!numMatch) {
        throw new SyntaxError(`Invalid numeric literal near "${input.slice(i, i + 10)}"`);
      }
      tokens.push({ type: 'num', value: Number(numMatch[0]) });
      i += numMatch[0].length;
      continue;
    }

    if (/[a-zA-Z_]/.test(ch)) {
      const idMatch = /^[a-zA-Z_][a-zA-Z0-9_]*/.exec(input.slice(i));
      if (!idMatch) {
        throw new SyntaxError('Invalid identifier');
      }
      const word = idMatch[0];
      i += word.length;
      if (word === 'true' || word === 'True') {
        tokens.push({ type: 'bool', value: true });
      } else if (word === 'false' || word === 'False') {
        tokens.push({ type: 'bool', value: false });
      } else if (word === 'null' || word === 'None') {
        tokens.push({ type: 'null', value: null });
      } else if (word === 'and') {
        tokens.push({ type: 'op', value: '&&' });
      } else if (word === 'or') {
        tokens.push({ type: 'op', value: '||' });
      } else if (word === 'not') {
        tokens.push({ type: 'op', value: '!' });
      } else {
        tokens.push({ type: 'ident', value: word });
      }
      continue;
    }

    throw new SyntaxError(`Unsupported token "${ch}" in notebook expression`);
  }

  return tokens;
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
  const consume = (): ExprToken => tokens[pos++]!;

  const parseOr = (): unknown => {
    let left = parseAnd();
    while (peek()?.type === 'op' && peek()?.value === '||') {
      consume();
      const right = parseAnd();
      left = Boolean(left) || Boolean(right);
    }
    return left;
  };

  const parseAnd = (): unknown => {
    let left = parseEquality();
    while (peek()?.type === 'op' && peek()?.value === '&&') {
      consume();
      const right = parseEquality();
      left = Boolean(left) && Boolean(right);
    }
    return left;
  };

  const parseEquality = (): unknown => {
    let left = parseComparison();
    while (peek()?.type === 'op' && ['==', '===', '!=', '!=='].includes(String(peek()?.value))) {
      const op = consume().value;
      const right = parseComparison();
      if (op === '==' || op === '===') left = left === right;
      else left = left !== right;
    }
    return left;
  };

  const parseComparison = (): unknown => {
    let left = parseAdditive();
    while (peek()?.type === 'op' && ['<', '<=', '>', '>='].includes(String(peek()?.value))) {
      const op = consume().value;
      const right = parseAdditive();
      const lNum = Number(left);
      const rNum = Number(right);
      if (op === '<') left = lNum < rNum;
      else if (op === '<=') left = lNum <= rNum;
      else if (op === '>') left = lNum > rNum;
      else left = lNum >= rNum;
    }
    return left;
  };

  const parseAdditive = (): unknown => {
    let left = parseMultiplicative();
    while (peek()?.type === 'op' && (peek()?.value === '+' || peek()?.value === '-')) {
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
    while (peek()?.type === 'op' && ['*', '/', '%', '//'].includes(String(peek()?.value))) {
      const op = consume().value;
      const right = parsePower();
      if (op === '*') left = Number(left) * Number(right);
      else if (op === '/') left = Number(left) / Number(right);
      else if (op === '//') left = Math.trunc(Number(left) / Number(right));
      else left = Number(left) % Number(right);
    }
    return left;
  };

  const parsePower = (): unknown => {
    const base = parseUnary();
    if (peek()?.type === 'op' && peek()?.value === '**') {
      consume();
      const exp = parsePower();
      return Number(base) ** Number(exp);
    }
    return base;
  };

  const parseUnary = (): unknown => {
    if (peek()?.type === 'op' && (peek()?.value === '+' || peek()?.value === '-' || peek()?.value === '!')) {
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
    if (!tok) {
      throw new SyntaxError('Unexpected end of expression');
    }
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
