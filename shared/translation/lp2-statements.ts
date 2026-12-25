/**
 * LP2 Type Mapping and Statement Lowering Helpers
 *
 * Extracted from shared/translation/lp2-adapter.ts to keep statement parsing,
 * unsupported-construct detection, and header parsing modular and declarative.
 */

import {
  ExpressionParser,
  emitExprToLean,
  emitExprToPython,
  tokenizeExpression,
} from './lp2-expression';

export interface LP2Diagnostic {
  readonly severity: 'warning' | 'unsupported';
  readonly code: string;
  readonly message: string;
  readonly line?: number;
}

export interface PyBlockLine {
  lineNum: number;
  indent: number;
  text: string;
}

interface UnsupportedPyRule {
  readonly test: (stmt: string) => boolean;
  readonly tag: string;
  readonly code: string;
  readonly message: string;
  readonly commentPrefix?: string;
  readonly skipLine: boolean;
}

const PY_TO_LEAN_TYPES = new Map<string, string>([
  ['int', 'Int'],
  ['bool', 'Bool'],
  ['str', 'String'],
  ['float', 'Float'],
  ['None', 'Unit'],
]);

const LEAN_TO_PY_TYPES = new Map<string, string>([
  ['Int', 'int'],
  ['Nat', 'int'],
  ['Bool', 'bool'],
  ['String', 'str'],
  ['Float', 'float'],
  ['Unit', 'None'],
]);

const UNSUPPORTED_PY_RULES: readonly UnsupportedPyRule[] = [
  {
    test: (stmt) => /^while\b/.test(stmt),
    tag: 'while_loop',
    code: 'LP2_UNSUPPORTED_WHILE',
    message: 'while loops cannot be lowered automatically to structurally terminating Lean 4 recursion.',
    commentPrefix: '-- @lp2_unsupported',
    skipLine: true,
  },
  {
    test: (stmt) => /^for\b/.test(stmt),
    tag: 'for_loop',
    code: 'LP2_UNSUPPORTED_FOR',
    message: 'Imperative for-loops require manual functional fold/List.map rewrite in Lean 4.',
    commentPrefix: '-- @lp2_unsupported',
    skipLine: true,
  },
  {
    test: (stmt) => /^class\b/.test(stmt),
    tag: 'class_definition',
    code: 'LP2_UNSUPPORTED_CLASS',
    message: 'Python classes are outside the pure functional LP2 subset; use Lean structure instead.',
    commentPrefix: '-- @lp2_unsupported',
    skipLine: true,
  },
  {
    test: (stmt) => /\byield\b/.test(stmt),
    tag: 'generator_yield',
    code: 'LP2_UNSUPPORTED_GENERATOR',
    message: 'Generators (yield) require @no_transpile and are unsupported in pure LP2.',
    commentPrefix: '-- @lp2_unsupported',
    skipLine: true,
  },
  {
    test: (stmt) =>
      /\.(append|extend|pop|insert|remove)\s*\(/.test(stmt) ||
      /^[a-zA-Z_][a-zA-Z0-9_]*\[[^\]]+\]\s*=/.test(stmt),
    tag: 'in_place_mutation',
    code: 'LP2_UNSUPPORTED_LIST_MUTATION',
    message: 'In-place collection mutation violates Lean 4 immutable semantics.',
    commentPrefix: '-- @lp2_unsupported_mutation',
    skipLine: true,
  },
  {
    test: (stmt) => /\[.+\bfor\b.+\bin\b.+\]/.test(stmt),
    tag: 'comprehension',
    code: 'LP2_UNSUPPORTED_COMPREHENSION',
    message: 'Comprehensions require @no_transpile in pure LP2 subset.',
    commentPrefix: '-- @lp2_unsupported',
    skipLine: true,
  },
  {
    test: (stmt) => /\bf(['"])/.test(stmt),
    tag: 'f_string',
    code: 'LP2_UNSUPPORTED_FSTRING',
    message: 'f-strings require @no_transpile in pure LP2 subset.',
    skipLine: false,
  },
];

export function mapPyTypeToLean(pyType: string | undefined): string {
  if (!pyType) return 'Int';
  const trimmed = pyType.trim();
  const direct = PY_TO_LEAN_TYPES.get(trimmed);
  if (direct) return direct;
  const listMatch = /^list\[(.+)\]$/i.exec(trimmed);
  if (listMatch) return `List ${mapPyTypeToLean(listMatch[1])}`;
  return trimmed;
}

export function mapLeanTypeToPy(leanType: string | undefined): string {
  if (!leanType) return 'int';
  const trimmed = leanType.trim();
  const direct = LEAN_TO_PY_TYPES.get(trimmed);
  if (direct) return direct;
  const listMatch = /^List\s+(.+)$/.exec(trimmed);
  if (listMatch) return `list[${mapLeanTypeToPy(listMatch[1])}]`;
  return trimmed;
}

export function parsePyExprToLean(raw: string): string {
  const ast = new ExpressionParser(tokenizeExpression(raw, 'python'), 'python').parse();
  return emitExprToLean(ast);
}

export function parseLeanExprToPy(raw: string): string {
  const ast = new ExpressionParser(tokenizeExpression(raw, 'lean'), 'lean').parse();
  return emitExprToPython(ast);
}

export function collectPyBlockLines(
  pythonCode: string,
  diagnostics: LP2Diagnostic[],
  unsupportedConstructs: string[]
): PyBlockLine[] {
  const rawLines = pythonCode.split('\n');
  const blockLines: PyBlockLine[] = [];

  for (let idx = 0; idx < rawLines.length; idx++) {
    const raw = rawLines[idx] ?? '';
    const trimmed = raw.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) continue;
    if (trimmed.startsWith('import ') || trimmed.startsWith('from ')) {
      unsupportedConstructs.push('dynamic_import');
      diagnostics.push({
        severity: 'unsupported',
        code: 'LP2_UNSUPPORTED_IMPORT',
        message: 'Dynamic Python module imports are omitted in standalone Lean 4 definitions.',
        line: idx + 1,
      });
      continue;
    }
    blockLines.push({ lineNum: idx + 1, indent: raw.search(/\S|$/), text: trimmed });
  }

  return blockLines;
}

export function parsePyDefSignature(
  cur: PyBlockLine,
  match: RegExpExecArray,
  diagnostics: LP2Diagnostic[]
): { signature: string; inlineBody: string | undefined } {
  const fnName = match[1] ?? 'fn';
  const paramsRaw = (match[2] ?? '').trim();
  const retTypeRaw = match[3]?.trim();
  const inlineBody = match[4]?.trim();
  const paramParts: string[] = [];

  if (paramsRaw.length > 0) {
    for (const p of paramsRaw.split(',')) {
      const pTrim = p.trim();
      if (!pTrim) continue;
      const pMatch = /^([a-zA-Z_][a-zA-Z0-9_]*)(?:\s*:\s*(.+))?$/.exec(pTrim);
      if (!pMatch) continue;
      const pName = pMatch[1] ?? 'x';
      if (!pMatch[2]) {
        diagnostics.push({
          severity: 'warning',
          code: 'LP2_INFERRED_PARAM_TYPE',
          message: `Parameter '${pName}' had no Python type annotation; defaulted to Int.`,
          line: cur.lineNum,
        });
      }
      paramParts.push(`(${pName} : ${mapPyTypeToLean(pMatch[2])})`);
    }
  }

  const returnLeanType = mapPyTypeToLean(retTypeRaw);
  const signature = `def ${fnName}${paramParts.length > 0 ? ' ' + paramParts.join(' ') : ''} : ${returnLeanType} :=`;
  return { signature, inlineBody: inlineBody || undefined };
}

function recordUnsupportedPyRules(
  cur: PyBlockLine,
  pad: string,
  diagnostics: LP2Diagnostic[],
  unsupported: string[],
  out: string[]
): boolean {
  for (const rule of UNSUPPORTED_PY_RULES) {
    if (!rule.test(cur.text)) continue;
    unsupported.push(rule.tag);
    diagnostics.push({
      severity: 'unsupported',
      code: rule.code,
      message: rule.message,
      line: cur.lineNum,
    });
    if (rule.skipLine) {
      out.push(`${pad}${rule.commentPrefix ?? '-- @lp2_unsupported'} line ${cur.lineNum}: ${cur.text}`);
      return true;
    }
  }
  return false;
}

function emitPyIfBlock(
  lines: PyBlockLine[],
  startIdx: number,
  cur: PyBlockLine,
  targetIndent: number,
  diagnostics: LP2Diagnostic[],
  unsupported: string[],
  out: string[]
): number {
  const pad = ' '.repeat(targetIndent);
  const condRaw = cur.text.slice(3, -1).trim();
  const condStr = parsePyExprToLean(condRaw);
  const thenOut: string[] = [];
  let i = parsePyStatementsToLean(lines, startIdx + 1, cur.indent + 1, targetIndent + 2, diagnostics, unsupported, thenOut);

  const elseOut: string[] = [];
  const nextAfterThen = lines[i];
  if (nextAfterThen && nextAfterThen.indent === cur.indent && nextAfterThen.text.startsWith('elif ')) {
    const elifPseudo: PyBlockLine[] = [
      { ...nextAfterThen, text: `if ${nextAfterThen.text.slice(5)}` },
      ...lines.slice(i + 1),
    ];
    i += parsePyStatementsToLean(elifPseudo, 0, cur.indent, targetIndent + 2, diagnostics, unsupported, elseOut);
  } else if (nextAfterThen && nextAfterThen.indent === cur.indent && nextAfterThen.text === 'else:') {
    i = parsePyStatementsToLean(lines, i + 1, cur.indent + 1, targetIndent + 2, diagnostics, unsupported, elseOut);
  }

  const firstThen = thenOut[0];
  const firstElse = elseOut[0];
  if (thenOut.length === 1 && elseOut.length === 1 && firstThen !== undefined && firstElse !== undefined) {
    out.push(`${pad}if ${condStr} then ${firstThen.trim()} else ${firstElse.trim()}`);
    return i;
  }

  out.push(`${pad}if ${condStr} then`, ...thenOut);
  if (elseOut.length > 0) {
    out.push(`${pad}else`, ...elseOut);
  } else {
    out.push(`${pad}else ()`);
  }
  return i;
}

export function parsePyStatementsToLean(
  lines: PyBlockLine[],
  startIdx: number,
  baseIndent: number,
  targetIndent: number,
  diagnostics: LP2Diagnostic[],
  unsupported: string[],
  out: string[]
): number {
  let i = startIdx;
  const pad = ' '.repeat(targetIndent);

  while (i < lines.length) {
    const cur = lines[i];
    if (!cur || cur.indent < baseIndent) break;

    if (recordUnsupportedPyRules(cur, pad, diagnostics, unsupported, out)) {
      i++;
      continue;
    }

    const stmt = cur.text;
    if (stmt.startsWith('if ') && stmt.endsWith(':')) {
      i = emitPyIfBlock(lines, i, cur, targetIndent, diagnostics, unsupported, out);
      continue;
    }

    if (stmt.startsWith('return ')) {
      out.push(`${pad}${parsePyExprToLean(stmt.slice('return '.length).trim())}`);
      i++;
      continue;
    }

    if (stmt === 'return') {
      out.push(`${pad}()`);
      i++;
      continue;
    }

    const assignMatch = /^([a-zA-Z_][a-zA-Z0-9_]*)(?:\s*:\s*([^=]+))?\s*=\s*(.+)$/.exec(stmt);
    if (assignMatch) {
      const varName = assignMatch[1] ?? '_';
      const annType = assignMatch[2] ? ` : ${mapPyTypeToLean(assignMatch[2])}` : '';
      out.push(`${pad}let ${varName}${annType} := ${parsePyExprToLean(assignMatch[3] ?? '')}`);
      i++;
      continue;
    }

    diagnostics.push({
      severity: 'warning',
      code: 'LP2_PASSTHROUGH_LINE',
      message: `Unrecognized statement lowered as comment/expression: ${stmt}`,
      line: cur.lineNum,
    });
    out.push(`${pad}${parsePyExprToLean(stmt)}`);
    i++;
  }

  return i;
}

export function lowerLeanDefHeader(match: RegExpExecArray): {
  header: string;
  inlineBody: string;
} {
  const fnName = match[1] ?? 'fn';
  const paramsChunk = (match[2] ?? '').trim();
  const retType = mapLeanTypeToPy(match[3]);
  const inlineBody = (match[4] ?? '').trim();

  const pyParams: string[] = [];
  const paramRegex = /\(\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*:\s*([^)]+)\)/g;
  let pm: RegExpExecArray | null;
  while ((pm = paramRegex.exec(paramsChunk)) !== null) {
    pyParams.push(`${pm[1] ?? 'x'}: ${mapLeanTypeToPy(pm[2])}`);
  }

  return { header: `def ${fnName}(${pyParams.join(', ')}) -> ${retType}:`, inlineBody };
}

export function flushLeanBodyToPython(bodyBuffer: string[], pyLines: string[]): void {
  for (let bIdx = 0; bIdx < bodyBuffer.length; bIdx++) {
    const line = (bodyBuffer[bIdx] ?? '').trim();
    if (!line) continue;
    if (line.startsWith('let ')) {
      const letMatch = /^let\s+([a-zA-Z_][a-zA-Z0-9_]*)(?:\s*:\s*([^:=]+))?\s*:=\s*(.+)$/.exec(line);
      if (letMatch) {
        const varName = letMatch[1] ?? '_';
        const pyType = letMatch[2] ? `: ${mapLeanTypeToPy(letMatch[2])}` : '';
        pyLines.push(`    ${varName}${pyType} = ${parseLeanExprToPy(letMatch[3] ?? '')}`);
        continue;
      }
    }
    const isLast = bIdx === bodyBuffer.length - 1;
    pyLines.push(`    ${isLast ? 'return ' : ''}${parseLeanExprToPy(line)}`);
  }
}
