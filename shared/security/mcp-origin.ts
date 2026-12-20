/**
 * MCP 2026-07-28 Origin Validation & RFC 9728 Protected Resource Metadata
 *
 * Isomorphic helpers shared across Express middleware, Express routes, and the
 * stateless Streamable-HTTP MCP handler to prevent DNS rebinding / CSWSH attacks
 * and expose standardized OAuth 2.0 Protected Resource discovery metadata.
 */

export interface HeaderMapLike {
  readonly host?: string | string[] | undefined;
  readonly 'x-forwarded-proto'?: string | string[] | undefined;
}

export interface OAuthProtectedResourceMetadata {
  readonly resource: string;
  readonly authorization_servers: readonly string[];
  readonly bearer_methods_supported: readonly ['header'];
  readonly scopes_supported: readonly string[];
  readonly resource_name: string;
}

const VALID_HOST_HEADER_RE = /^(?:[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*|\[[0-9a-fA-F:]+\])(?::\d{1,5})?$/;

function readSingleHeader(val: string | string[] | undefined): string | undefined {
  if (typeof val === 'string') {
    return val;
  }
  if (Array.isArray(val) && typeof val[0] === 'string') {
    return val[0];
  }
  return undefined;
}

function readEnvVar(name: string): string | undefined {
  if (typeof process === 'undefined' || !process.env) {
    return undefined;
  }
  const value = process.env[name];
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

export function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase();
  return (
    normalized === 'localhost' ||
    normalized === '127.0.0.1' ||
    normalized === '0.0.0.0' ||
    normalized === '[::1]' ||
    normalized === '::1'
  );
}

/**
 * Validates an HTTP Origin header against:
 * 1. Explicit CORS_ORIGINS allowlist
 * 2. Loopback origins (localhost / 127.0.0.1 / 0.0.0.0 / [::1])
 * 3. Same-host origin matching the sanitized Host header
 */
export function isAllowedOrigin(origin: string, requestHost?: string): boolean {
  const trimmed = origin.trim();
  if (!trimmed || trimmed === 'null') {
    return false;
  }

  const configured = (readEnvVar('CORS_ORIGINS') ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (configured.includes(trimmed)) {
    return true;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    if (isLoopbackHostname(parsed.hostname)) {
      return true;
    }
    const cleanHost = requestHost?.trim();
    if (cleanHost && VALID_HOST_HEADER_RE.test(cleanHost) && parsed.host === cleanHost) {
      return true;
    }
  } catch {
    return false;
  }

  return false;
}

/**
 * Resolves a safe canonical base URL (never trusting arbitrary/malformed Host headers).
 */
export function resolveCanonicalBaseUrl(headers: HeaderMapLike = {}): string {
  const envBase = readEnvVar('APP_URL') ?? readEnvVar('PUBLIC_BASE_URL');
  if (envBase) {
    try {
      const parsed = new URL(envBase);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.origin;
      }
    } catch {
      // Fallback on invalid APP_URL to validated Host header
    }
  }

  const rawHost = readSingleHeader(headers.host)?.trim();
  const safeHost = rawHost && VALID_HOST_HEADER_RE.test(rawHost) ? rawHost : 'localhost:3000';
  const hostnameOnly = safeHost.startsWith('[')
    ? safeHost.slice(0, safeHost.indexOf(']') + 1)
    : safeHost.split(':')[0] ?? 'localhost';

  const forwardedProto = readSingleHeader(headers['x-forwarded-proto'])?.split(',')[0]?.trim().toLowerCase();
  const protocol =
    forwardedProto === 'https'
      ? 'https'
      : forwardedProto === 'http'
        ? 'http'
        : isLoopbackHostname(hostnameOnly)
          ? 'http'
          : 'https';

  return `${protocol}://${safeHost}`;
}

export function resolveMcpResourceMetadataUrl(headers: HeaderMapLike = {}): string {
  return `${resolveCanonicalBaseUrl(headers)}/.well-known/oauth-protected-resource`;
}

export function buildWwwAuthenticateHeader(headers: HeaderMapLike = {}): string {
  const metadataUrl = resolveMcpResourceMetadataUrl(headers);
  return `Bearer resource_metadata="${metadataUrl}"`;
}

export function buildOAuthProtectedResourceMetadata(
  baseUrl: string,
  resourcePath = '/mcp'
): OAuthProtectedResourceMetadata {
  const normalizedBase = baseUrl.replace(/\/+$/, '');
  const normalizedPath = resourcePath.startsWith('/') ? resourcePath : `/${resourcePath}`;
  const configuredAuthServers = (readEnvVar('POLYGLOT_OAUTH_AUTHORIZATION_SERVERS') ?? '')
    .split(',')
    .map((entry) => entry.trim().replace(/\/+$/, ''))
    .filter((entry) => {
      try {
        const parsed = new URL(entry);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
      } catch {
        return false;
      }
    });

  return {
    resource: `${normalizedBase}${normalizedPath}`,
    authorization_servers:
      configuredAuthServers.length > 0 ? configuredAuthServers : [`${normalizedBase}/api/v1/auth`],
    bearer_methods_supported: ['header'],
    scopes_supported: ['mcp:tools:read', 'mcp:tools:execute', 'lean:verify'],
    resource_name: 'Polyglot Code Studio MCP',
  };
}
