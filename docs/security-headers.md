# Deployment Security Headers Specification

Polyglot Code Studio applies baseline defensive headers directly in Express 5 (`server/src/middleware/security-headers.ts`) and Vite dev preview (`vite.config.ts`), with optional reverse-proxy alignment for Nginx / Caddy.

## Baseline Runtime Headers (Always Active)
- `X-Powered-By`: disabled (`app.disable('x-powered-by')`)
- `X-Content-Type-Options: nosniff`
- `Referrer-Policy: strict-origin-when-cross-origin`
- `Permissions-Policy: camera=(), microphone=(), geolocation=()`

## Configurable Cross-Origin Isolation (Pyodide Worker v2 `SharedArrayBuffer`)
Set `POLYGLOT_ENABLE_CROSS_ORIGIN_ISOLATION=true` to unlock cooperative `SIGINT` interrupts via `SharedArrayBuffer`:
- `Cross-Origin-Opener-Policy: same-origin`
- `Cross-Origin-Embedder-Policy: credentialless` (default for iframe & external CDN compatibility; override with `POLYGLOT_COEP_POLICY=require-corp` in locked-down single-origin deployments)
- `Cross-Origin-Resource-Policy: same-origin`

## Configurable Framing, CSP & HSTS
- `Content-Security-Policy`: enabled when `POLYGLOT_ENABLE_CSP=true` (defaults to `default-src 'self'; script-src 'self' 'wasm-unsafe-eval' https://cdn.jsdelivr.net; connect-src 'self' ws: wss: https://cdn.jsdelivr.net; frame-ancestors ${POLYGLOT_FRAME_ANCESTORS:-'self'}`; custom policy via `POLYGLOT_CSP_POLICY`)
- `X-Frame-Options`: omitted by default to allow embedded workbench previews; set `POLYGLOT_X_FRAME_OPTIONS=DENY` or `SAMEORIGIN` for standalone deployments
- `Strict-Transport-Security: max-age=31536000; includeSubDomains; preload`: emitted when `POLYGLOT_ENABLE_HSTS=true` or on HTTPS production requests
