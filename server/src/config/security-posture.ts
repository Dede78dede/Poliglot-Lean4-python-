/**
 * Production Security Posture Validator
 *
 * Extracted as an import-safe module so startup posture checks can be
 * verified directly by automated security suites without booting the HTTP server.
 */

import { ENGINE_MODES } from '../../../shared/types/verification-ui';
import { resolveKiminaConfig } from './kimina-config';
import { resolveLeanRunnerConfig } from './lean-runner-config';
import { resolveServerProvenanceKeyRing } from '../services/verification/server-provenance';

export function assertProductionSecurityPosture(
  env: Record<string, string | undefined> = process.env,
): void {
  if (env['NODE_ENV'] !== 'production') {
    return;
  }

  // 1. Validate canonical JCS HMAC provenance secret and single-instance lock
  resolveServerProvenanceKeyRing(env);

  // 2. Forbid CI auth bypass and static test secrets in production
  if (env['ALLOW_CI_BYPASS'] === 'true') {
    throw new Error(
      'CRITICAL SECURITY VIOLATION: ALLOW_CI_BYPASS=true is strictly forbidden in production.',
    );
  }
  if (env['POLYGLOT_CI_TEST_SECRET']?.trim()) {
    throw new Error(
      'CRITICAL SECURITY VIOLATION: POLYGLOT_CI_TEST_SECRET must not be configured in production.',
    );
  }

  // 3. Enforce real-mode & bearer tokens for external kernel runners
  const kiminaCfg = resolveKiminaConfig(env);
  if (kiminaCfg.mode !== ENGINE_MODES.REAL || !kiminaCfg.authToken) {
    throw new Error(
      'CRITICAL SECURITY VIOLATION: Production requires KIMINA_MODE=real with non-empty KIMINA_AUTH_TOKEN.',
    );
  }

  const runnerCfg = resolveLeanRunnerConfig(env);
  if (runnerCfg.mode !== ENGINE_MODES.REAL || !runnerCfg.authToken) {
    throw new Error(
      'CRITICAL SECURITY VIOLATION: Production requires LEAN_RUNNER_MODE=real with non-empty LEAN_RUNNER_AUTH_TOKEN.',
    );
  }

  // 4. Require explicit settings encryption key in production (no ephemeral or local keyfile)
  if (!env['POLYGLOT_SETTINGS_ENCRYPTION_KEY']?.trim()) {
    throw new Error(
      'CRITICAL SECURITY VIOLATION: Production requires non-empty POLYGLOT_SETTINGS_ENCRYPTION_KEY.',
    );
  }

  // 5. Reject weak bootstrap token or admin passcode when configured in production
  const bootstrapToken = env['POLYGLOT_BOOTSTRAP_TOKEN']?.trim();
  if (bootstrapToken && bootstrapToken.length < 16) {
    throw new Error(
      'CRITICAL SECURITY VIOLATION: POLYGLOT_BOOTSTRAP_TOKEN must be at least 16 characters in production.',
    );
  }

  const adminPasscode = env['POLYGLOT_ADMIN_PASSCODE']?.trim();
  if (adminPasscode && adminPasscode.length < 12) {
    throw new Error(
      'CRITICAL SECURITY VIOLATION: POLYGLOT_ADMIN_PASSCODE must be at least 12 characters in production.',
    );
  }
}
