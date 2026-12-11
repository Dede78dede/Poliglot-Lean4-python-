/**
 * HTTP Security Headers & Configurable Cross-Origin Isolation Middleware (Sprint 4)
 *
 * Emits baseline defense-in-depth HTTP headers on every response and supports
 * env-configurable COOP/COEP (`credentialless` default when enabled) so browser
 * SharedArrayBuffer cooperative interrupts work on Pyodide Worker v2 without
 * breaking iframe previews or external Pyodide CDN asset fetches.
 */

import type { NextFunction, Request, Response } from 'express';

export type CoepPolicy = 'credentialless' | 'require-corp';

export interface SecurityHeadersConfig {
  readonly crossOriginIsolationEnabled: boolean;
  readonly coepPolicy: CoepPolicy;
  readonly cspEnabled: boolean;
  readonly cspPolicy: string;
  readonly xFrameOptions?: 'DENY' | 'SAMEORIGIN';
  readonly hstsEnabled: boolean;
}

const DEFAULT_CSP_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "connect-src 'self' https: wss: ws:",
].join('; ');

export function resolveSecurityHeadersConfig(
  env: Record<string, string | undefined> = process.env
): SecurityHeadersConfig {
  const rawIso = env['POLYGLOT_ENABLE_CROSS_ORIGIN_ISOLATION']?.trim().toLowerCase();
  const crossOriginIsolationEnabled = rawIso === 'true' || rawIso === '1';
  const rawCoep = env['POLYGLOT_COEP_POLICY']?.trim().toLowerCase();
  const coepPolicy: CoepPolicy = rawCoep === 'require-corp' ? 'require-corp' : 'credentialless';

  const rawCsp = env['POLYGLOT_ENABLE_CSP']?.trim().toLowerCase();
  const cspEnabled = rawCsp === 'true' || rawCsp === '1';
  const customCsp = env['POLYGLOT_CSP_POLICY']?.trim();
  const frameAncestors = env['POLYGLOT_FRAME_ANCESTORS']?.trim();
  const baseCsp = customCsp || DEFAULT_CSP_POLICY;
  const cspPolicy = frameAncestors && !baseCsp.includes('frame-ancestors')
    ? `${baseCsp}; frame-ancestors ${frameAncestors}`
    : baseCsp;

  const rawXFrame = env['POLYGLOT_X_FRAME_OPTIONS']?.trim().toUpperCase();
  const xFrameOptions =
    rawXFrame === 'DENY' || rawXFrame === 'SAMEORIGIN' ? rawXFrame : undefined;

  const hstsEnabled = env['POLYGLOT_ENABLE_HSTS'] === 'true';

  return {
    crossOriginIsolationEnabled,
    coepPolicy,
    cspEnabled,
    cspPolicy,
    ...(xFrameOptions ? { xFrameOptions } : {}),
    hstsEnabled,
  };
}

export function buildViteSecurityHeaders(
  env: Record<string, string | undefined> = process.env
): Record<string, string> {
  const cfg = resolveSecurityHeadersConfig(env);
  const headers: Record<string, string> = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  };

  if (cfg.crossOriginIsolationEnabled) {
    headers['Cross-Origin-Opener-Policy'] = 'same-origin';
    headers['Cross-Origin-Embedder-Policy'] = cfg.coepPolicy;
    headers['Cross-Origin-Resource-Policy'] = 'same-origin';
  }

  if (cfg.xFrameOptions) {
    headers['X-Frame-Options'] = cfg.xFrameOptions;
  }

  if (cfg.cspEnabled) {
    headers['Content-Security-Policy'] = cfg.cspPolicy;
  }

  return headers;
}

export function createSecurityHeadersMiddleware(
  env: Record<string, string | undefined> = process.env
) {
  return function securityHeadersMiddleware(
    req: Request,
    res: Response,
    next: NextFunction
  ): void {
    const cfg = resolveSecurityHeadersConfig(env);

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');

    if (cfg.crossOriginIsolationEnabled) {
      res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
      res.setHeader('Cross-Origin-Embedder-Policy', cfg.coepPolicy);
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    }

    if (cfg.xFrameOptions) {
      res.setHeader('X-Frame-Options', cfg.xFrameOptions);
    }

    if (cfg.cspEnabled) {
      res.setHeader('Content-Security-Policy', cfg.cspPolicy);
    }

    const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
    if (cfg.hstsEnabled || (env['NODE_ENV'] === 'production' && isHttps)) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
    }

    next();
  };
}
