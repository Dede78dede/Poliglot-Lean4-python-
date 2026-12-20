export interface ProofSearchValidationResult {
  readonly valid: boolean;
  readonly errorCode?: 'QUERY_TOO_LONG' | 'CONTROL_CHARACTERS_NOT_ALLOWED' | 'UNBALANCED_DELIMITERS' | 'EMPTY_QUERY';
  readonly message?: string;
}

/**
 * Validates and sanitizes proof search queries (Canonical Shared Layer):
 * - Max 10,000 characters
 * - Reject ASCII control characters [\x00-\x1F] except CR/LF/TAB
 * - Reject unbalanced parentheses, brackets, or braces (), [], {}
 */
export function validateProofSearchQuery(query: string): ProofSearchValidationResult {
  if (typeof query !== 'string') {
    return {
      valid: false,
      errorCode: 'EMPTY_QUERY',
      message: 'Query must be a string.',
    };
  }

  if (query.length > 10_000) {
    return {
      valid: false,
      errorCode: 'QUERY_TOO_LONG',
      message: `Query exceeds maximum length of 10,000 characters (received ${query.length}).`,
    };
  }

  for (let i = 0; i < query.length; i++) {
    const code = query.charCodeAt(i);
    if (code <= 0x1f && code !== 0x09 && code !== 0x0a && code !== 0x0d) {
      return {
        valid: false,
        errorCode: 'CONTROL_CHARACTERS_NOT_ALLOWED',
        message: 'Control characters in range \\x00-\\x1F are strictly prohibited.',
      };
    }
  }

  const stack: { char: string; index: number }[] = [];
  const opening = new Set(['(', '[', '{']);
  const matchingPairs: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

  for (let i = 0; i < query.length; i++) {
    const char = query[i];
    if (char === undefined) continue;
    if (opening.has(char)) {
      stack.push({ char, index: i });
    } else if (char in matchingPairs) {
      const expectedOpening = matchingPairs[char];
      const top = stack[stack.length - 1];
      if (!top || top.char !== expectedOpening) {
        return {
          valid: false,
          errorCode: 'UNBALANCED_DELIMITERS',
          message: `Unbalanced delimiter detected: unexpected "${char}" at index ${i}.`,
        };
      }
      stack.pop();
    }
  }

  const unclosed = stack[stack.length - 1];
  if (unclosed) {
    return {
      valid: false,
      errorCode: 'UNBALANCED_DELIMITERS',
      message: `Unbalanced delimiter detected: unclosed "${unclosed.char}" at index ${unclosed.index}.`,
    };
  }

  return { valid: true };
}
