import { compileEscapedWordRegExp } from '../utils/safe-regexp';

export function applyW293StripBlankLines(code: string, appliedRules: Set<string>): string {
  const stripped = code.replace(/^[ \t]+$/gm, '');
  if (stripped !== code) {
    appliedRules.add('W293');
  }
  return stripped;
}

export function applyE701SplitInlineIf(code: string, appliedRules: Set<string>): string {
  const fixedLines: string[] = [];
  let triggered = false;

  for (const line of code.split('\n')) {
    const trimmed = line.trim();
    const ifMatch = line.match(/^(\s*)(if\s+[^:]+:)\s+([a-zA-Z0-9_].+)$/);
    if (ifMatch && !trimmed.startsWith('#') && !trimmed.endsWith('\\')) {
      const indent = ifMatch[1] ?? '';
      const cond = ifMatch[2] ?? '';
      const stmt = ifMatch[3] ?? '';
      fixedLines.push(`${indent}${cond}`);
      fixedLines.push(`${indent}    ${stmt}`);
      triggered = true;
    } else {
      fixedLines.push(line);
    }
  }

  if (!triggered) return code;
  appliedRules.add('E701');
  return fixedLines.join('\n');
}

export function applyTypingModernization(code: string, appliedRules: Set<string>): string {
  const modernized = code
    .replace(/\btyping\.List\[/g, 'list[')
    .replace(/\btyping\.Dict\[/g, 'dict[')
    .replace(/\btyping\.Set\[/g, 'set[')
    .replace(/\btyping\.Tuple\[/g, 'tuple[')
    .replace(/\bList\[([a-zA-Z0-9_]+)\]/g, 'list[$1]')
    .replace(/\bDict\[([a-zA-Z0-9_]+),\s*([a-zA-Z0-9_]+)\]/g, 'dict[$1, $2]')
    .replace(/\bUnion\[([a-zA-Z0-9_]+),\s*([a-zA-Z0-9_]+)\]/g, '$1 | $2');

  if (modernized !== code) {
    appliedRules.add('UP006');
    appliedRules.add('UP007');
  }
  return modernized;
}

function parseImportedNames(rawList: string): string[] {
  return rawList
    .split(',')
    .map((n) => n.trim().split(/\s+as\s+/).pop()?.trim())
    .filter((n): n is string => Boolean(n));
}

function collectImportLines(lines: readonly string[]): { importedNames: string[]; rawIndex: number }[] {
  const importLines: { importedNames: string[]; rawIndex: number }[] = [];
  lines.forEach((line, idx) => {
    const trimmed = line.trim();
    if (trimmed.startsWith('#')) return;
    const fromMatch = trimmed.match(/^from\s+([a-zA-Z0-9_.]+)\s+import\s+(.+)$/);
    if (fromMatch && fromMatch[2]) {
      importLines.push({ importedNames: parseImportedNames(fromMatch[2]), rawIndex: idx });
      return;
    }
    const directMatch = trimmed.match(/^import\s+(.+)$/);
    if (directMatch && directMatch[1]) {
      importLines.push({ importedNames: parseImportedNames(directMatch[1]), rawIndex: idx });
    }
  });
  return importLines;
}

function isUnusedImportLine(
  importedNames: readonly string[],
  nonImportCode: string
): boolean {
  return (
    importedNames.length > 0 &&
    importedNames.every((name) => {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return false;
      const usageRegex = compileEscapedWordRegExp(name);
      return usageRegex.ok ? !usageRegex.regex.test(nonImportCode) : false;
    })
  );
}

export function applyF401RemoveUnusedImports(code: string, appliedRules: Set<string>): string {
  const lines = code.split('\n');
  const importLines = collectImportLines(lines);
  const linesToRemove = new Set<number>();

  for (const item of importLines) {
    const nonImportCode = lines.filter((_, idx) => idx !== item.rawIndex).join('\n');
    if (isUnusedImportLine(item.importedNames, nonImportCode)) {
      linesToRemove.add(item.rawIndex);
    }
  }

  if (linesToRemove.size === 0) return code;
  appliedRules.add('F401');
  return lines.filter((_, idx) => !linesToRemove.has(idx)).join('\n');
}

export function applyI001SortImports(code: string, appliedRules: Set<string>): string {
  const topImports: string[] = [];
  const otherLines: string[] = [];
  let inHeader = true;

  for (const line of code.split('\n')) {
    const trimmed = line.trim();
    if (inHeader && (trimmed.startsWith('import ') || trimmed.startsWith('from '))) {
      topImports.push(line);
    } else if (inHeader && trimmed === '') {
      // Skip blank header lines while collecting sortable top-level imports
    } else {
      inHeader = false;
      otherLines.push(line);
    }
  }

  if (topImports.length <= 1) return code;
  const sorted = [...topImports].sort((a, b) => a.localeCompare(b));
  if (sorted.join('\n') === topImports.join('\n')) return code;
  appliedRules.add('I001');
  return [...sorted, '', ...otherLines].join('\n');
}

export function applyB006UnsafeMutableDefault(
  code: string,
  allowUnsafe: boolean | undefined,
  appliedRules: Set<string>
): { code: string; unsafeApplied: boolean } {
  if (!allowUnsafe) return { code, unsafeApplied: false };
  const fixed = code.replace(
    /def\s+([a-zA-Z0-9_]+)\s*\(([^)]*?)([a-zA-Z0-9_]+)\s*=\s*\[\]([^)]*?)\):/g,
    'def $1($2$3=None$4):  # Unsafe fix: mutable default converted to None'
  );
  if (fixed === code) return { code, unsafeApplied: false };
  appliedRules.add('B006');
  return { code: fixed, unsafeApplied: true };
}

export function applyW292TrailingNewline(code: string, appliedRules: Set<string>): string {
  if (code.endsWith('\n')) return code;
  appliedRules.add('W292');
  return `${code}\n`;
}
