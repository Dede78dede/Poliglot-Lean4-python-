import { describe, expect, it } from 'vitest';
import {
  compileEscapedWordRegExp,
  DEFAULT_MAX_REGEX_LENGTH,
  escapeRegExp,
  hasUnsafeRegexQuantifiers,
  safeCompileRegExp,
  safeTestRegExp,
} from '../../shared/utils/safe-regexp';
import { dispatchOperator } from '../../shared/when/when-operators';
import { validateAgainstJsonSchema } from '../../server/src/routes/contracts';

describe('safe-regexp utility (Sprint 1)', () => {
  it('escapes all ECMAScript metacharacters so literals match exactly', () => {
    const weird = 'Nat.add(x)+[0]?^${a|b}\\';
    const compiled = safeCompileRegExp(escapeRegExp(weird));
    expect(compiled.ok).toBe(true);
    if (compiled.ok) {
      expect(compiled.regex.test(`prefix ${weird} suffix`)).toBe(true);
      expect(compiled.regex.test('NatXadd(x)')).toBe(false);
    }
  });

  it('rejects nested quantifiers and backreferences (ReDoS protection)', () => {
    expect(hasUnsafeRegexQuantifiers('(a+)+$')).toBe(true);
    expect(hasUnsafeRegexQuantifiers('([a-zA-Z]+)*')).toBe(true);
    expect(hasUnsafeRegexQuantifiers('(?:foo*){2,}')).toBe(true);
    expect(hasUnsafeRegexQuantifiers('([a-z]+)\\1')).toBe(true);
    expect(hasUnsafeRegexQuantifiers('a++')).toBe(true);

    const res = safeCompileRegExp('(a+)+$');
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reason).toBe('UNSAFE_QUANTIFIER');
    }
  });

  it('allows normal safe patterns including escaped quantifiers and character classes', () => {
    expect(hasUnsafeRegexQuantifiers('^[a-z0-9_.-]+@[a-z0-9.-]+\\.[a-z]{2,}$')).toBe(false);
    expect(hasUnsafeRegexQuantifiers('\\(a+\\)+')).toBe(false);
    expect(hasUnsafeRegexQuantifiers('[+*{]+')).toBe(false);
    expect(safeTestRegExp('^[a-z]+$', 'lean4')).toBe(false);
    expect(safeTestRegExp('^[a-z]+$', 'lean')).toBe(true);
  });

  it('rejects overlong patterns, invalid flags, and syntax errors without throwing', () => {
    const tooLong = safeCompileRegExp('a'.repeat(DEFAULT_MAX_REGEX_LENGTH + 1));
    expect(tooLong.ok).toBe(false);
    if (!tooLong.ok) expect(tooLong.reason).toBe('PATTERN_TOO_LONG');

    const badFlags = safeCompileRegExp('abc', 'gg');
    expect(badFlags.ok).toBe(false);
    if (!badFlags.ok) expect(badFlags.reason).toBe('INVALID_FLAGS');

    const unknownFlag = safeCompileRegExp('abc', 'z');
    expect(unknownFlag.ok).toBe(false);
    if (!unknownFlag.ok) expect(unknownFlag.reason).toBe('INVALID_FLAGS');

    const syntaxErr = safeCompileRegExp('[unclosed');
    expect(syntaxErr.ok).toBe(false);
    if (!syntaxErr.ok) expect(syntaxErr.reason).toBe('INVALID_SYNTAX');
  });

  it('compiles escaped word boundary patterns safely', () => {
    const ok = compileEscapedWordRegExp('theorem_1');
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.regex.test('def theorem_1 := by rfl')).toBe(true);
      expect(ok.regex.test('def theorem_10 := by rfl')).toBe(false);
    }
  });

  it('guards when-operators regex matching against ReDoS and malformed literals', () => {
    expect(dispatchOperator('=~', 'a'.repeat(18) + '!', '/(a+)+$/')).toBe(false);
    expect(dispatchOperator('=~', 'abc', '/[broken/')).toBe(false);
    expect(dispatchOperator('=~', 'Main.LEAN', '/\\.lean$/i')).toBe(true);
    expect(dispatchOperator('matches', 'Main.lean', '\\.lean$')).toBe(true);
  });

  it('rejects unsafe or malformed pattern keywords in contracts JSON Schema validator', () => {
    const redosRes = validateAgainstJsonSchema('a'.repeat(35) + '!', {
      type: 'string',
      pattern: '(a+)+$',
    });
    expect(redosRes.valid).toBe(false);
    expect(redosRes.errors.some((e) => e.includes('UNSAFE_QUANTIFIER'))).toBe(true);

    const syntaxRes = validateAgainstJsonSchema('hello', {
      type: 'string',
      pattern: '[unclosed',
    });
    expect(syntaxRes.valid).toBe(false);
    expect(syntaxRes.errors.some((e) => e.includes('INVALID_SYNTAX'))).toBe(true);

    const okRes = validateAgainstJsonSchema('Main.lean', {
      type: 'string',
      pattern: '^[A-Za-z0-9_]+\\.lean$',
    });
    expect(okRes.valid).toBe(true);
  });
});
