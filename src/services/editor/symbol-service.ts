/**
 * Document Symbol Extraction Service (Sprint 11.0.1, Advanced Editing & Outline)
 *
 * Lightweight, zero-dependency symbol parser for Python and Lean 4.
 * Powers Editor Breadcrumbs and OutlinePanel.
 */

export type SymbolKind =
  | 'class'
  | 'function'
  | 'method'
  | 'theorem'
  | 'lemma'
  | 'definition'
  | 'inductive'
  | 'structure'
  | 'axiom'
  | 'instance'
  | 'import';

export interface DocumentSymbol {
  readonly name: string;
  readonly kind: SymbolKind;
  readonly line: number;
  readonly column: number;
  readonly signature?: string;
  readonly children?: readonly DocumentSymbol[];
}

const LEAN_KIND_MAP: Readonly<Record<string, SymbolKind>> = {
  theorem: 'theorem',
  lemma: 'lemma',
  inductive: 'inductive',
  structure: 'structure',
  axiom: 'axiom',
  instance: 'instance',
  def: 'definition',
};

function extractPythonSymbols(lines: readonly string[]): DocumentSymbol[] {
  const symbols: DocumentSymbol[] = [];
  const classRegex = /^\s*class\s+([a-zA-Z_][a-zA-Z0-9_]*)(?:\s*\((.*?)\))?:/;
  const funcRegex = /^\s*(?:async\s+)?def\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\((.*?)\)/;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line === undefined) continue;
    const classMatch = classRegex.exec(line);
    if (classMatch?.[1]) {
      symbols.push({
        name: classMatch[1],
        kind: 'class',
        line: i + 1,
        column: line.indexOf('class') + 1,
        signature: classMatch[2] ? `(${classMatch[2]})` : undefined,
      });
      continue;
    }

    const funcMatch = funcRegex.exec(line);
    if (funcMatch?.[1]) {
      const isIndented = /^\s{4,}|\t/.test(line);
      symbols.push({
        name: funcMatch[1],
        kind: isIndented ? 'method' : 'function',
        line: i + 1,
        column: (funcMatch.index || 0) + 1,
        signature: `(${funcMatch[2] ?? ''})`,
      });
    }
  }
  return symbols;
}

function extractLeanSymbols(lines: readonly string[]): DocumentSymbol[] {
  const symbols: DocumentSymbol[] = [];
  const leanRegex =
    /^\s*(theorem|lemma|def|inductive|structure|axiom|instance)\s+([a-zA-Z0-9_'.]+)/;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line === undefined) continue;
    const match = leanRegex.exec(line);
    if (match?.[1] && match[2]) {
      symbols.push({
        name: match[2],
        kind: LEAN_KIND_MAP[match[1]] ?? 'definition',
        line: i + 1,
        column: (match.index || 0) + 1,
        signature: line.trim(),
      });
    }
  }
  return symbols;
}

export function extractSymbolsFromCode(
  code: string,
  language: 'python' | 'lean4',
): readonly DocumentSymbol[] {
  if (!code || typeof code !== 'string') return [];
  const lines = code.split('\n');
  const symbols = language === 'python' ? extractPythonSymbols(lines) : extractLeanSymbols(lines);
  return Object.freeze(symbols);
}

export function findEnclosingSymbol(
  symbols: readonly DocumentSymbol[],
  lineNumber: number,
): DocumentSymbol | null {
  if (symbols.length === 0) return null;
  let candidate: DocumentSymbol | null = null;
  for (const sym of symbols) {
    if (sym.line <= lineNumber) {
      if (!candidate || sym.line > candidate.line) {
        candidate = sym;
      }
    }
  }
  return candidate;
}
