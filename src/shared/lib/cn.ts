import { clsx, type ClassValue } from 'clsx';

const TEXT_SIZE_RE = /^text-(?:xs|sm|base|lg|xl|\d+xl|\[.+\])$/;
const FONT_WEIGHT_RE = /^font-(?:thin|extralight|light|normal|medium|semibold|bold|extrabold|black)$/;
const FONT_FAMILY_RE = /^font-(?:sans|serif|mono)$/;
const GROUP_PREFIXES: readonly [RegExp, string][] = [
  [/^(?:px|pl|pr|ps|pe)-/, 'px'],
  [/^(?:py|pt|pb)-/, 'py'],
  [/^p-/, 'p'],
  [/^(?:mx|ml|mr|ms|me)-/, 'mx'],
  [/^(?:my|mt|mb)-/, 'my'],
  [/^m-/, 'm'],
  [/^gap-/, 'gap'],
  [/^w-/, 'w'],
  [/^h-/, 'h'],
  [/^min-h-/, 'min-h'],
  [/^max-w-/, 'max-w'],
  [/^rounded(?:-\w+)?$/, 'rounded'],
  [/^bg-/, 'bg'],
  [/^border(?:-(?:slate|neutral|zinc|gray|blue|cyan|emerald|amber|rose|red|indigo|violet|purple|white|black|transparent|\d+))?/, 'border'],
];

function getConflictKey(token: string): string | null {
  const lastColon = token.lastIndexOf(':');
  const variant = lastColon >= 0 ? token.slice(0, lastColon + 1) : '';
  const base = lastColon >= 0 ? token.slice(lastColon + 1) : token;

  if (TEXT_SIZE_RE.test(base)) return `${variant}text-size`;
  if (base.startsWith('text-')) return `${variant}text-color`;
  if (FONT_WEIGHT_RE.test(base)) return `${variant}font-weight`;
  if (FONT_FAMILY_RE.test(base)) return `${variant}font-family`;

  for (const [re, group] of GROUP_PREFIXES) {
    if (re.test(base)) return `${variant}${group}`;
  }
  return null;
}

export function cn(...inputs: ClassValue[]): string {
  const tokens = clsx(inputs).trim().split(/\s+/).filter(Boolean);
  const kept: string[] = [];
  const lastIndexByGroup = new Map<string, number>();

  for (const token of tokens) {
    const group = getConflictKey(token);
    if (group !== null) {
      const prevIdx = lastIndexByGroup.get(group);
      if (prevIdx !== undefined) {
        kept[prevIdx] = '';
      }
      lastIndexByGroup.set(group, kept.length);
    }
    kept.push(token);
  }

  return kept.filter(Boolean).join(' ');
}
