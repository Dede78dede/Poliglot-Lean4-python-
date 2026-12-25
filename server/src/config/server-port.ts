/**
 * Strict Server Port Resolver
 *
 * Extracted as an import-safe module so port validation can be tested directly
 * without booting the HTTP server. Accepts only canonical base-10 integer
 * strings in the valid TCP port range (1..65535); rejects prefixes, decimals,
 * signs, leading zeros, whitespace, and out-of-range values with fallback 3000.
 */

export const DEFAULT_SERVER_PORT = 3000;
const STRICT_PORT_RE = /^[1-9]\d{0,4}$/;

export function resolveServerPort(rawPort?: string): number {
  if (!rawPort || !STRICT_PORT_RE.test(rawPort)) {
    return DEFAULT_SERVER_PORT;
  }
  const parsed = Number(rawPort);
  if (parsed < 1 || parsed > 65535) {
    return DEFAULT_SERVER_PORT;
  }
  return parsed;
}
