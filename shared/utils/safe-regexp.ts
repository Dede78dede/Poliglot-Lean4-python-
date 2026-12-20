/**
 * Safe Regular Expression Utilities (Isomorphic)
 *
 * Centralizes literal escaping and guarded dynamic RegExp compilation to prevent
 * ReDoS (catastrophic backtracking), uncaught SyntaxError crashes on untrusted
 * patterns, and identifier-escaping bugs across client, server, and shared code.
 */

export const DEFAULT_MAX_REGEX_LENGTH = 512;
export const DEFAULT_MAX_REGEX_FLAGS = 8;

const ALLOWED_REGEX_FLAGS = /^[dgimsuvy]*$/;

export type SafeRegExpFailureReason =
  | 'PATTERN_TOO_LONG'
  | 'INVALID_FLAGS'
  | 'UNSAFE_QUANTIFIER'
  | 'INVALID_SYNTAX';

export type SafeRegExpResult =
  | { readonly ok: true; readonly regex: RegExp }
  | { readonly ok: false; readonly reason: SafeRegExpFailureReason; readonly message: string };

/**
 * Escapes all ECMAScript RegExp metacharacters so an arbitrary string is matched literally.
 */
export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Detects obvious nested/ambiguous quantifier constructs prone to catastrophic
 * backtracking (e.g. `(a+)+`, `([a-zA-Z]+)*`, `(a|aa)+`, `(.*a){20}`) as well as
 * backreferences combined with quantifiers.
 */
export function hasUnsafeRegexQuantifiers(pattern: string): boolean {
  // Strip escaped characters and character classes before structural scanning
  let stripped = '';
  let inCharClass = false;
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i] ?? '';
    if (ch === '\\') {
      const next = pattern[i + 1];
      if (!inCharClass && next !== undefined && /^[1-9]$/.test(next)) {
        // Backreference inside pattern is risky when combined with dynamic input
        return true;
      }
      if (!inCharClass) {
        stripped += 'L';
      }
      i++;
      continue;
    }
    if (ch === '[') {
      inCharClass = true;
      stripped += 'C';
      continue;
    }
    if (ch === ']') {
      inCharClass = false;
      continue;
    }
    if (!inCharClass) {
      stripped += ch;
    }
  }

  // Flag quantified groups that themselves contain a quantifier: e.g. (a+)+, (?:foo*){2,}
  const isQuantifierStart = (ch: string | undefined): boolean =>
    ch === '+' || ch === '*' || ch === '{';

  const groupHasQuantifier: boolean[] = [];
  for (let i = 0; i < stripped.length; i++) {
    const ch = stripped[i];
    if (ch === '(') {
      groupHasQuantifier.push(false);
    } else if (ch === ')') {
      const hadInnerQuantifier = groupHasQuantifier.pop() ?? false;
      const next = stripped[i + 1];
      if (hadInnerQuantifier && isQuantifierStart(next)) {
        return true;
      }
      if (hadInnerQuantifier || isQuantifierStart(next)) {
        if (groupHasQuantifier.length > 0) {
          groupHasQuantifier[groupHasQuantifier.length - 1] = true;
        }
      }
    } else if (isQuantifierStart(ch)) {
      if (groupHasQuantifier.length > 0) {
        groupHasQuantifier[groupHasQuantifier.length - 1] = true;
      }
    }
  }

  // Flag duplicate/adjacent quantifiers outside escaped tokens (e.g. "++", "**", "+*")
  if (/(?:\+\+|\*\*|\+\*|\*\+|\{\d+(?:,\d*)?\}\s*[+*])/.test(stripped)) {
    return true;
  }

  return false;
}

function normalizeAndValidateFlags(flags: string): string | null {
  if (flags.length > DEFAULT_MAX_REGEX_FLAGS || !ALLOWED_REGEX_FLAGS.test(flags)) {
    return null;
  }
  const seen = new Set<string>();
  for (const ch of flags) {
    if (seen.has(ch)) return null;
    seen.add(ch);
  }
  return flags;
}

/**
 * Safely compiles a dynamic regular expression pattern without throwing.
 */
export function safeCompileRegExp(
  pattern: string,
  flags = '',
  maxLength = DEFAULT_MAX_REGEX_LENGTH,
): SafeRegExpResult {
  if (pattern.length > maxLength) {
    return {
      ok: false,
      reason: 'PATTERN_TOO_LONG',
      message: `RegExp pattern length ${pattern.length} exceeds limit ${maxLength}.`,
    };
  }

  const validFlags = normalizeAndValidateFlags(flags);
  if (validFlags === null) {
    return {
      ok: false,
      reason: 'INVALID_FLAGS',
      message: `Invalid or duplicate RegExp flags "${flags}".`,
    };
  }

  if (hasUnsafeRegexQuantifiers(pattern)) {
    return {
      ok: false,
      reason: 'UNSAFE_QUANTIFIER',
      message: 'RegExp pattern rejected due to nested quantifier or backreference (ReDoS risk).',
    };
  }

  try {
    return {
      ok: true,
      regex: new RegExp(pattern, validFlags),
    };
  } catch (err) {
    return {
      ok: false,
      reason: 'INVALID_SYNTAX',
      message: err instanceof Error ? err.message : 'Invalid regular expression syntax.',
    };
  }
}

/**
 * Tests a candidate value against a dynamic pattern safely (returns false on invalid/unsafe pattern).
 */
export function safeTestRegExp(
  pattern: string,
  value: string,
  flags = '',
  maxLength = DEFAULT_MAX_REGEX_LENGTH,
): boolean {
  const compiled = safeCompileRegExp(pattern, flags, maxLength);
  if (!compiled.ok) return false;
  return compiled.regex.test(value);
}

/**
 * Builds a word-boundary or template regex strictly from escaped literal fragments.
 */
export function compileEscapedWordRegExp(literal: string, flags = ''): SafeRegExpResult {
  return safeCompileRegExp(`\\b${escapeRegExp(literal)}\\b`, flags);
}
