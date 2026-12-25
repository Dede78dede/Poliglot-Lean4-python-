/**
 * LP2Adapter (Phase 12 & Phase 15 Wave 3)
 *
 * Encapsulates bidirectional Python <-> Lean 4 transpilation over a genuine typed pure subset
 * using tokenization and recursive-descent AST parsing/emission.
 *
 * Unsupported imperative or dynamic constructs (e.g. while loops, in-place list mutations,
 * comprehensions, generators, classes, dynamic imports, f-strings) are explicitly detected
 * and reported in structured `diagnostics` and `unsupportedConstructs` warnings instead of
 * being silently dropped.
 *
 * Epistemic Rules:
 * - Feature-flagged: ENABLE_LP2 defaults to false.
 * - Any LP2 translation carries source: 'lp2' and requiresFidelityCheck: true.
 * - Never emits a certifying verification flag or SEAL_KERNEL_VERIFIED_TIER5.
 */

import { featureFlagRegistry } from '../flags/feature-flag-registry';
import { BridgeError } from '../errors/bridge-error';
import {
  type LP2Diagnostic,
  collectPyBlockLines,
  flushLeanBodyToPython,
  lowerLeanDefHeader,
  parseLeanExprToPy,
  parsePyDefSignature,
  parsePyStatementsToLean,
} from './lp2-statements';

export type { LP2Diagnostic };

export interface LP2TranslationResult {
  readonly translated: string;
  readonly warnings: readonly string[];
  readonly diagnostics: readonly LP2Diagnostic[];
  readonly unsupportedConstructs: readonly string[];
  readonly source: 'lp2';
  readonly requiresFidelityCheck: true;
}

export const LP2_STANDARD_WARNINGS: readonly string[] = Object.freeze([
  'LP² is a rapid prototyping transpiler; round-trip conversion is lossy.',
  'In-place list mutations are unsupported in Lean 4 immutable functional semantics.',
  'Recursive integer loops may lack Lean 4 termination proofs (decreases clause).',
  'Constructs like generators, comprehensions, bytearrays, and f-strings require @no_transpile.',
]);

const PY_DEF_RE = /^def\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\(([^)]*)\)\s*(?:->\s*([^:]+))?\s*:\s*(.*)$/;
const LEAN_DEF_RE = /^def\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*((?:\([^)]+\)\s*)*):\s*([^:=]+)\s*:=(.*)$/;
const LEAN_UNSUPPORTED_RE = /^(theorem|lemma|inductive|mutual|axiom)\b/;
const LEAN_MONADIC_RE = /\b(sorry|by|do)\b/;

function buildResult(
  lines: string[],
  diagnostics: LP2Diagnostic[],
  unsupportedConstructs: string[]
): LP2TranslationResult {
  return {
    translated: lines.join('\n'),
    warnings: [
      ...LP2_STANDARD_WARNINGS,
      ...diagnostics.map((d) => `[${d.code}] ${d.message}`),
    ],
    diagnostics,
    unsupportedConstructs: Array.from(new Set(unsupportedConstructs)),
    source: 'lp2',
    requiresFidelityCheck: true,
  };
}

export class LP2Adapter {
  public isEnabled(): boolean {
    return featureFlagRegistry.isEnabled('ENABLE_LP2');
  }

  private assertEnabled(): void {
    if (this.isEnabled()) return;
    const err = new BridgeError('FEATURE_DISABLED', `lp2-${Date.now()}`, {
      feature: 'ENABLE_LP2',
      message: 'LP2_DISABLED: ENABLE_LP2 feature flag is disabled',
    });
    err.message = 'LP2_DISABLED: ENABLE_LP2 feature flag is disabled';
    throw err;
  }

  public async pyToLean(pythonCode: string): Promise<LP2TranslationResult> {
    this.assertEnabled();

    const diagnostics: LP2Diagnostic[] = [];
    const unsupportedConstructs: string[] = [];
    const blockLines = collectPyBlockLines(pythonCode, diagnostics, unsupportedConstructs);
    const leanLines: string[] = [
      '-- Translated by LP² (Typed Pure Subset AST Transpiler)',
      '-- Warning: Definitional fidelity check required before proof verification',
    ];

    let i = 0;
    while (i < blockLines.length) {
      const cur = blockLines[i];
      if (!cur) break;
      const defMatch = PY_DEF_RE.exec(cur.text);
      if (defMatch) {
        const { signature, inlineBody } = parsePyDefSignature(cur, defMatch, diagnostics);
        leanLines.push(signature);
        if (inlineBody) {
          parsePyStatementsToLean(
            [{ lineNum: cur.lineNum, indent: cur.indent + 4, text: inlineBody }],
            0,
            cur.indent + 1,
            2,
            diagnostics,
            unsupportedConstructs,
            leanLines
          );
          i++;
        } else {
          i = parsePyStatementsToLean(
            blockLines,
            i + 1,
            cur.indent + 1,
            2,
            diagnostics,
            unsupportedConstructs,
            leanLines
          );
        }
        continue;
      }

      i = parsePyStatementsToLean(
        blockLines,
        i,
        cur.indent,
        0,
        diagnostics,
        unsupportedConstructs,
        leanLines
      );
    }

    return buildResult(leanLines, diagnostics, unsupportedConstructs);
  }

  public async leanToPy(leanCode: string): Promise<LP2TranslationResult> {
    this.assertEnabled();

    const diagnostics: LP2Diagnostic[] = [];
    const unsupportedConstructs: string[] = [];
    const rawLines = leanCode.split('\n');
    const pyLines: string[] = [
      '# Translated by LP² (Typed Pure Subset AST Transpiler)',
      '# Warning: Definitional fidelity check required before proof verification',
    ];

    let inFunction = false;
    let bodyBuffer: string[] = [];

    const flushBody = () => {
      if (!inFunction || bodyBuffer.length === 0) return;
      flushLeanBodyToPython(bodyBuffer, pyLines);
      bodyBuffer = [];
      inFunction = false;
    };

    for (let idx = 0; idx < rawLines.length; idx++) {
      const trimmed = (rawLines[idx] ?? '').trim();
      if (!trimmed || trimmed.startsWith('--')) continue;

      if (LEAN_UNSUPPORTED_RE.test(trimmed) || LEAN_MONADIC_RE.test(trimmed)) {
        unsupportedConstructs.push('lean_proof_or_monadic_construct');
        diagnostics.push({
          severity: 'unsupported',
          code: 'LP2_UNSUPPORTED_LEAN_CONSTRUCT',
          message: 'Tactic proofs, axioms, inductive declarations, and do-notation cannot execute directly in Python.',
          line: idx + 1,
        });
        pyLines.push(`# @lp2_unsupported line ${idx + 1}: ${trimmed}`);
        continue;
      }

      const defMatch = LEAN_DEF_RE.exec(trimmed);
      if (defMatch) {
        flushBody();
        const { header, inlineBody } = lowerLeanDefHeader(defMatch);
        pyLines.push(header);
        inFunction = true;
        if (inlineBody.length > 0) bodyBuffer.push(inlineBody);
        continue;
      }

      if (inFunction) {
        bodyBuffer.push(trimmed);
      } else {
        pyLines.push(parseLeanExprToPy(trimmed));
      }
    }

    flushBody();
    return buildResult(pyLines, diagnostics, unsupportedConstructs);
  }
}

export const lp2Adapter = new LP2Adapter();
