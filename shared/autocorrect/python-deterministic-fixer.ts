import {
  applyB006UnsafeMutableDefault,
  applyE701SplitInlineIf,
  applyF401RemoveUnusedImports,
  applyI001SortImports,
  applyTypingModernization,
  applyW292TrailingNewline,
  applyW293StripBlankLines,
} from './python-deterministic-rules';

export interface DeterministicFixOptions {
  readonly allowUnsafe?: boolean;
  readonly rules?: readonly string[];
}

export interface DeterministicFixResult {
  readonly correctedCode: string;
  readonly appliedRules: readonly string[];
  readonly unsafeApplied: boolean;
}

/**
 * Deterministic Python Rule Engine (Canonical Shared Layer, L1 Fallback when native Ruff binary is absent)
 * Pure TypeScript, zero Node.js dependencies — runs seamlessly in browser and server.
 */
export function runDeterministicPythonFixer(
  code: string,
  options: DeterministicFixOptions = {}
): DeterministicFixResult {
  const appliedRules = new Set<string>();
  let current = applyW293StripBlankLines(code, appliedRules);
  current = applyE701SplitInlineIf(current, appliedRules);
  current = applyTypingModernization(current, appliedRules);
  current = applyF401RemoveUnusedImports(current, appliedRules);
  current = applyI001SortImports(current, appliedRules);
  const b006 = applyB006UnsafeMutableDefault(current, options.allowUnsafe, appliedRules);
  current = applyW292TrailingNewline(b006.code, appliedRules);

  return {
    correctedCode: current,
    appliedRules: Array.from(appliedRules),
    unsafeApplied: b006.unsafeApplied,
  };
}
