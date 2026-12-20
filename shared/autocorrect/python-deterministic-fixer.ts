import { compileEscapedWordRegExp } from '../utils/safe-regexp';

export interface DeterministicFixOptions {
  readonly allowUnsafe?: boolean;
  readonly rules?: readonly string[];
}

export interface DeterministicFixResult {
  readonly correctedCode: string;
  readonly appliedRules: readonly string[];
  readonly unsafeApplied: boolean;
}

/**
 * Deterministic Python Rule Engine (Canonical Shared Layer, L1 Fallback when native Ruff binary is absent)
 * Pure TypeScript, zero Node.js dependencies — runs seamlessly in browser and server.
 */
export function runDeterministicPythonFixer(
  code: string,
  options: DeterministicFixOptions = {},
): DeterministicFixResult {
  const appliedRules = new Set<string>();
  let current = code;

  // 1. Rule W293: Blank lines containing whitespace
  const strippedBlankLines = current.replace(/^[ \t]+$/gm, '');
  if (strippedBlankLines !== current) {
    current = strippedBlankLines;
    appliedRules.add('W293');
  }

  // 2. Rule E701: Multiple statements on one line: e.g. "if x: return y"
  const lines = current.split('\n');
  const fixedLines: string[] = [];
  let e701Triggered = false;

  for (const line of lines) {
    const trimmed = line.trim();
    const ifMatch = line.match(/^(\s*)(if\s+[^:]+:)\s+([a-zA-Z0-9_].+)$/);
    if (ifMatch && !trimmed.startsWith('#') && !trimmed.endsWith('\\')) {
      const indent = ifMatch[1] ?? '';
      const cond = ifMatch[2] ?? '';
      const stmt = ifMatch[3] ?? '';
      fixedLines.push(`${indent}${cond}`);
      fixedLines.push(`${indent}    ${stmt}`);
      e701Triggered = true;
    } else {
      fixedLines.push(line);
    }
  }

  if (e701Triggered) {
    current = fixedLines.join('\n');
    appliedRules.add('E701');
  }

  // 3. Rule UP006 / UP007: Modernize typing annotations (PEP 585 / PEP 604)
  const modernizedTypes = current
    .replace(/\btyping\.List\[/g, 'list[')
    .replace(/\btyping\.Dict\[/g, 'dict[')
    .replace(/\btyping\.Set\[/g, 'set[')
    .replace(/\btyping\.Tuple\[/g, 'tuple[')
    .replace(/\bList\[([a-zA-Z0-9_]+)\]/g, 'list[$1]')
    .replace(/\bDict\[([a-zA-Z0-9_]+),\s*([a-zA-Z0-9_]+)\]/g, 'dict[$1, $2]')
    .replace(/\bUnion\[([a-zA-Z0-9_]+),\s*([a-zA-Z0-9_]+)\]/g, '$1 | $2');

  if (modernizedTypes !== current) {
    current = modernizedTypes;
    appliedRules.add('UP006');
    appliedRules.add('UP007');
  }

  // 4. Rule F401: Detect and remove unused imports
  const importLines: { line: string; importedNames: string[]; rawIndex: number }[] = [];
  const linesAfterTypeFix = current.split('\n');

  linesAfterTypeFix.forEach((line, idx) => {
    const trimmed = line.trim();
    if (trimmed.startsWith('#')) return;

    const fromMatch = trimmed.match(/^from\s+([a-zA-Z0-9_.]+)\s+import\s+(.+)$/);
    if (fromMatch && fromMatch[2]) {
      const names = fromMatch[2]
        .split(',')
        .map((n) => n.trim().split(/\s+as\s+/).pop()?.trim())
        .filter((n): n is string => Boolean(n));
      importLines.push({ line, importedNames: names, rawIndex: idx });
      return;
    }

    const directMatch = trimmed.match(/^import\s+(.+)$/);
    if (directMatch && directMatch[1]) {
      const names = directMatch[1]
        .split(',')
        .map((n) => n.trim().split(/\s+as\s+/).pop()?.trim())
        .filter((n): n is string => Boolean(n));
      importLines.push({ line, importedNames: names, rawIndex: idx });
    }
  });

  const linesToRemove = new Set<number>();
  for (const item of importLines) {
    const nonImportCode = linesAfterTypeFix
      .filter((_, idx) => idx !== item.rawIndex)
      .join('\n');

    const allUnused =
      item.importedNames.length > 0 &&
      item.importedNames.every((name) => {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
          return false;
        }
        const usageRegex = compileEscapedWordRegExp(name);
        return usageRegex.ok ? !usageRegex.regex.test(nonImportCode) : false;
      });

    if (allUnused) {
      linesToRemove.add(item.rawIndex);
    }
  }

  if (linesToRemove.size > 0) {
    current = linesAfterTypeFix.filter((_, idx) => !linesToRemove.has(idx)).join('\n');
    appliedRules.add('F401');
  }

  // 5. Rule I001: Import sorting (safe)
  const reSplit = current.split('\n');
  const topImports: string[] = [];
  const otherLines: string[] = [];
  let inHeader = true;

  for (const l of reSplit) {
    const t = l.trim();
    if (inHeader && (t.startsWith('import ') || t.startsWith('from '))) {
      topImports.push(l);
    } else if (inHeader && t === '') {
      // blank line in header
    } else {
      inHeader = false;
      otherLines.push(l);
    }
  }

  if (topImports.length > 1) {
    const sorted = [...topImports].sort((a, b) => a.localeCompare(b));
    if (sorted.join('\n') !== topImports.join('\n')) {
      current = [...sorted, '', ...otherLines].join('\n');
      appliedRules.add('I001');
    }
  }

  // 6. Unsafe Fixes (Only applied if allowUnsafe is explicitly true)
  let unsafeApplied = false;
  if (options.allowUnsafe) {
    const mutableDefaultFix = current.replace(
      /def\s+([a-zA-Z0-9_]+)\s*\(([^)]*?)([a-zA-Z0-9_]+)\s*=\s*\[\]([^)]*?)\):/g,
      'def $1($2$3=None$4):  # Unsafe fix: mutable default converted to None',
    );
    if (mutableDefaultFix !== current) {
      current = mutableDefaultFix;
      appliedRules.add('B006');
      unsafeApplied = true;
    }
  }

  // 7. Rule W292: Ensure trailing newline
  if (!current.endsWith('\n')) {
    current += '\n';
    appliedRules.add('W292');
  }

  return {
    correctedCode: current,
    appliedRules: Array.from(appliedRules),
    unsafeApplied,
  };
}
