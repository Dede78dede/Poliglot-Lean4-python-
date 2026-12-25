/**
 * LP2 Expression AST, Tokenizer, Recursive-Descent Parser, and Emitters
 *
 * Extracted from shared/translation/lp2-adapter.ts to keep expression parsing
 * and emission cohesive and low-complexity.
 */

export type ExprNode =
  | { kind: 'num'; value: string }
  | { kind: 'bool'; value: boolean }
  | { kind: 'str'; value: string }
  | { kind: 'ident'; name: string }
  | { kind: 'unary'; op: '-' | '!'; operand: ExprNode }
  | { kind: 'binary'; op: string; left: ExprNode; right: ExprNode }
  | { kind: 'call'; callee: string; args: ExprNode[] }
  | { kind: 'if_expr'; cond: ExprNode; thenBranch: ExprNode; elseBranch: ExprNode };

export interface Token {
  type: 'ident' | 'number' | 'string' | 'op' | 'punct';
  value: string;
}

const TWO_CHAR_OPS = new Set(['==', '!=', '<=', '>=', '&&', '||', '//']);
const PYTHON_WORD_OPS = new Set(['and', 'or', 'not']);
const SINGLE_CHAR_OP_MAP = new Map<string, string>([
  ['≤', '<='],
  ['≥', '>='],
  ['≠', '!='],
]);

function readStringLiteral(input: string, start: number, quote: string): number {
  let j = start + 1;
  while (j < input.length && input[j] !== quote) {
    if (input[j] === '\\') j++;
    j++;
  }
  return j + 1;
}

function readWhile(input: string, start: number, pattern: RegExp): number {
  let j = start;
  while (j < input.length && pattern.test(input[j] ?? '')) j++;
  return j;
}

export function tokenizeExpression(input: string, mode: 'python' | 'lean'): Token[] {
  const tokens: Token[] = [];
  let i = 0;

  while (i < input.length) {
    const ch = input[i] ?? '';
    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    const two = input.slice(i, i + 2);
    if (TWO_CHAR_OPS.has(two)) {
      tokens.push({ type: 'op', value: two });
      i += 2;
      continue;
    }

    if ('+-*/%<>=!≤≥≠'.includes(ch)) {
      tokens.push({ type: 'op', value: SINGLE_CHAR_OP_MAP.get(ch) ?? ch });
      i++;
      continue;
    }

    if ('(),:[]'.includes(ch)) {
      tokens.push({ type: 'punct', value: ch });
      i++;
      continue;
    }

    if (ch === '"' || ch === "'") {
      const end = readStringLiteral(input, i, ch);
      tokens.push({ type: 'string', value: input.slice(i, end) });
      i = end;
      continue;
    }

    if (/[0-9]/.test(ch)) {
      const end = readWhile(input, i, /[0-9.]/);
      tokens.push({ type: 'number', value: input.slice(i, end) });
      i = end;
      continue;
    }

    if (/[a-zA-Z_]/.test(ch)) {
      const end = readWhile(input, i, /[a-zA-Z0-9_']/);
      const word = input.slice(i, end);
      const isPyWordOp = mode === 'python' && PYTHON_WORD_OPS.has(word);
      tokens.push({ type: isPyWordOp ? 'op' : 'ident', value: word });
      i = end;
      continue;
    }

    tokens.push({ type: 'punct', value: ch });
    i++;
  }

  return tokens;
}

export class ExpressionParser {
  private pos = 0;

  constructor(
    private readonly tokens: Token[],
    private readonly mode: 'python' | 'lean'
  ) {}

  private peek(offset = 0): Token | undefined {
    return this.tokens[this.pos + offset];
  }

  private consume(): Token | undefined {
    return this.tokens[this.pos++];
  }

  private isIdent(value: string): boolean {
    const tok = this.peek();
    return tok?.type === 'ident' && tok.value === value;
  }

  private isPunct(value: string): boolean {
    const tok = this.peek();
    return tok?.type === 'punct' && tok.value === value;
  }

  public parse(): ExprNode {
    if (this.tokens.length === 0) {
      return { kind: 'ident', name: this.mode === 'python' ? '()' : 'None' };
    }
    return this.parseConditional();
  }

  private parseLeanIfExpr(): ExprNode {
    this.consume(); // if
    const condTokens = this.collectUntilIdent('then');
    if (this.peek()?.value === 'then') this.consume();

    const thenTokens = this.collectLeanThenBranch();
    if (this.peek()?.value === 'else') this.consume();

    const elseTokens: Token[] = [];
    let restTok = this.consume();
    while (restTok) {
      elseTokens.push(restTok);
      restTok = this.consume();
    }

    return {
      kind: 'if_expr',
      cond: new ExpressionParser(condTokens, this.mode).parse(),
      thenBranch: new ExpressionParser(thenTokens, this.mode).parse(),
      elseBranch: new ExpressionParser(elseTokens, this.mode).parse(),
    };
  }

  private collectUntilIdent(target: string): Token[] {
    const out: Token[] = [];
    while (this.peek() && !this.isIdent(target)) {
      const consumed = this.consume();
      if (consumed) out.push(consumed);
    }
    return out;
  }

  private collectLeanThenBranch(): Token[] {
    const out: Token[] = [];
    let depth = 0;
    let tok = this.peek();
    while (tok) {
      if (tok.type === 'ident' && tok.value === 'if') depth++;
      if (tok.type === 'ident' && tok.value === 'else') {
        if (depth === 0) break;
        depth--;
      }
      const consumed = this.consume();
      if (consumed) out.push(consumed);
      tok = this.peek();
    }
    return out;
  }

  private parseConditional(): ExprNode {
    if (this.mode === 'lean' && this.isIdent('if')) {
      return this.parseLeanIfExpr();
    }

    const expr = this.parseOr();
    if (this.mode === 'python' && this.isIdent('if')) {
      this.consume();
      const cond = this.parseOr();
      if (this.isIdent('else')) {
        this.consume();
        return { kind: 'if_expr', cond, thenBranch: expr, elseBranch: this.parseConditional() };
      }
    }
    return expr;
  }

  private parseBinaryChain(
    parseOperand: () => ExprNode,
    operators: readonly string[],
    normalize?: (op: string) => string
  ): ExprNode {
    let left = parseOperand();
    let tok = this.peek();
    while (tok?.type === 'op' && operators.includes(tok.value)) {
      const opTok = this.consume();
      if (!opTok) break;
      const op = normalize ? normalize(opTok.value) : opTok.value;
      left = { kind: 'binary', op, left, right: parseOperand() };
      tok = this.peek();
    }
    return left;
  }

  private parseOr(): ExprNode {
    return this.parseBinaryChain(() => this.parseAnd(), ['or', '||'], () => 'or');
  }

  private parseAnd(): ExprNode {
    return this.parseBinaryChain(() => this.parseEq(), ['and', '&&'], () => 'and');
  }

  private parseEq(): ExprNode {
    return this.parseBinaryChain(() => this.parseCmp(), ['==', '!=', '='], (op) =>
      op === '=' ? '==' : op
    );
  }

  private parseCmp(): ExprNode {
    return this.parseBinaryChain(() => this.parseAdd(), ['<', '<=', '>', '>=']);
  }

  private parseAdd(): ExprNode {
    return this.parseBinaryChain(() => this.parseMul(), ['+', '-']);
  }

  private parseMul(): ExprNode {
    return this.parseBinaryChain(() => this.parseUnary(), ['*', '/', '//', '%'], (op) =>
      op === '//' ? '/' : op
    );
  }

  private parseUnary(): ExprNode {
    const t = this.peek();
    if (t?.type === 'op' && (t.value === '-' || t.value === '!' || t.value === 'not')) {
      this.consume();
      return { kind: 'unary', op: t.value === '-' ? '-' : '!', operand: this.parseUnary() };
    }
    return this.parsePrimary();
  }

  private parseParenPrimary(): ExprNode {
    const inner = this.parseConditional();
    const afterInner = this.peek();
    if (this.mode === 'lean' && inner.kind === 'ident' && afterInner && afterInner.value !== ')') {
      const args: ExprNode[] = [];
      while (this.peek() && !this.isPunct(')')) {
        args.push(this.parsePrimary());
      }
      if (this.isPunct(')')) this.consume();
      return { kind: 'call', callee: inner.name, args };
    }
    if (this.isPunct(')')) this.consume();
    return inner;
  }

  private parseIdentPrimary(name: string): ExprNode {
    if (name === 'True' || name === 'true') return { kind: 'bool', value: true };
    if (name === 'False' || name === 'false') return { kind: 'bool', value: false };
    if (this.mode === 'python' && this.isPunct('(')) {
      this.consume();
      const args: ExprNode[] = [];
      while (this.peek() && !this.isPunct(')')) {
        args.push(this.parseConditional());
        if (this.isPunct(',')) this.consume();
      }
      if (this.isPunct(')')) this.consume();
      return { kind: 'call', callee: name, args };
    }
    return { kind: 'ident', name };
  }

  private parsePrimary(): ExprNode {
    const t = this.consume();
    if (!t) return { kind: 'ident', name: '_' };
    if (t.type === 'punct' && t.value === '(') return this.parseParenPrimary();
    if (t.type === 'number') return { kind: 'num', value: t.value };
    if (t.type === 'string') return { kind: 'str', value: t.value };
    if (t.type === 'ident') return this.parseIdentPrimary(t.value);
    return { kind: 'ident', name: t.value };
  }
}

export function emitExprToLean(node: ExprNode): string {
  switch (node.kind) {
    case 'num':
    case 'str':
      return node.value;
    case 'bool':
      return node.value ? 'true' : 'false';
    case 'ident':
      return node.name;
    case 'unary': {
      const inner = emitExprToLean(node.operand);
      return node.op === '-' ? `-${inner}` : `!${inner}`;
    }
    case 'binary': {
      const op = node.op === 'and' ? '&&' : node.op === 'or' ? '||' : node.op;
      return `${emitExprToLean(node.left)} ${op} ${emitExprToLean(node.right)}`;
    }
    case 'call':
      return node.args.length === 0
        ? node.callee
        : `(${node.callee} ${node.args.map(emitExprToLean).join(' ')})`;
    case 'if_expr':
      return `if ${emitExprToLean(node.cond)} then ${emitExprToLean(node.thenBranch)} else ${emitExprToLean(node.elseBranch)}`;
  }
}

export function emitExprToPython(node: ExprNode): string {
  switch (node.kind) {
    case 'num':
    case 'str':
      return node.value;
    case 'bool':
      return node.value ? 'True' : 'False';
    case 'ident':
      return node.name;
    case 'unary': {
      const inner = emitExprToPython(node.operand);
      return node.op === '-' ? `-${inner}` : `not ${inner}`;
    }
    case 'binary': {
      const op = node.op === '&&' ? 'and' : node.op === '||' ? 'or' : node.op;
      return `${emitExprToPython(node.left)} ${op} ${emitExprToPython(node.right)}`;
    }
    case 'call':
      return `${node.callee}(${node.args.map(emitExprToPython).join(', ')})`;
    case 'if_expr':
      return `${emitExprToPython(node.thenBranch)} if ${emitExprToPython(node.cond)} else ${emitExprToPython(node.elseBranch)}`;
  }
}
