/**
 * Blueprint DAG Extractor (`shared/collaboration/blueprint-extractor.ts`)
 *
 * Parses Lean 4 and Python source files into declaration nodes, dependency edges,
 * topological layers, cycle diagnostics, and SHA-256 content hashes.
 *
 * Epistemic Invariant:
 * Static extraction NEVER mints `kernel_verified`, `empirically_validated`,
 * `kernelCertificate`, or `empiricalCertificate`. Only dual-engine kernel
 * consensus (via HybridAdjudicator) or executed witness runs may certify nodes.
 */

import type {
  BlueprintNode,
  BlueprintEdge,
  DeclarationKind,
  VerificationStatus,
} from '../types/blueprint';
import { computeContentHash } from '../crypto/sha256';
import { escapeRegExp, safeCompileRegExp } from '../utils/safe-regexp';
import { scanLeanSnippetPreflight } from '../verification/lean-lexical-preflight';
import { assignTopologicalLayers, deriveBlueprintEdges } from './blueprint-graph';

export { assignTopologicalLayers, computeContentHash, deriveBlueprintEdges };

export interface SourceFilePayload {
  readonly path: string;
  readonly content: string;
  readonly language?: 'lean4' | 'python';
}

export interface ExtractionResult {
  readonly nodes: readonly BlueprintNode[];
  readonly edges: readonly BlueprintEdge[];
  readonly layersCount: number;
  readonly acyclic: boolean;
  readonly cycles: readonly (readonly string[])[];
  readonly cycleEdges: readonly string[];
  readonly hybridComplexityScore: number;
}

const LEAN_DECL_RE =
  /^(?:@\[[^\]]+\]\s*)?(?:(?:noncomputable|private|protected)\s+)?(theorem|lemma|def|axiom|inductive)\s+([A-Za-z0-9_.'’]+)/;
const LEAN_NEXT_DECL_RE =
  /^(?:@\[[^\]]+\]\s*)?(?:(?:noncomputable|private|protected)\s+)?(theorem|lemma|def|axiom|inductive)\s+/;
const PYTHON_DEF_RE = /^def\s+([A-Za-z0-9_]+)\s*\(([^)]*)\)(?:\s*->\s*[^:]+)?:/;
const WITNESS_TARGET_RE = /(?:witness\s+for|targets?|validates?):\s*([A-Za-z0-9_.]+)/i;

const LEAN_KIND_MAP = new Map<string, DeclarationKind>([
  ['theorem', 'theorem'],
  ['lemma', 'lemma'],
  ['axiom', 'axiom'],
  ['inductive', 'inductive'],
  ['def', 'definition'],
]);

function collectLeanDeclBlock(
  lines: readonly string[],
  startIdx: number,
): { declLines: string[]; endLine: number } {
  let endLine = startIdx + 1;
  const declLines: string[] = [lines[startIdx] ?? ''];
  for (let lookahead = startIdx + 1; lookahead < lines.length; lookahead++) {
    const nextLine = lines[lookahead] ?? '';
    if (!/^\s+/.test(nextLine) && LEAN_NEXT_DECL_RE.test(nextLine)) break;
    declLines.push(nextLine);
    endLine = lookahead + 1;
    if (nextLine.trim() === '' && declLines.length > 2) break;
  }
  return { declLines, endLine };
}

function resolveLeanDeclStatus(
  kind: DeclarationKind,
  name: string,
  declCode: string,
  filePath: string,
): { status: VerificationStatus; hasSorry: boolean; openGoals: string[] } {
  const preflight = scanLeanSnippetPreflight(declCode, filePath);
  const hasSorry = !preflight.ok;
  if (kind === 'axiom') return { status: 'assumption', hasSorry, openGoals: [] };
  if (hasSorry) {
    return {
      status: 'unproven',
      hasSorry,
      openGoals: preflight.issues.map(
        (issue) =>
          `Unproven proof obligation in ${name} (contains ${issue.token} at line ${issue.line}, col ${issue.column})`,
      ),
    };
  }
  if (kind === 'definition' || kind === 'inductive') {
    return { status: 'parsed', hasSorry, openGoals: [] };
  }
  return { status: 'candidate', hasSorry, openGoals: [] };
}

function extractLeadingComment(lines: readonly string[], lineIdx: number): string | undefined {
  if (lineIdx <= 0) return undefined;
  const prevTrim = (lines[lineIdx - 1] ?? '').trim();
  if (!prevTrim.endsWith('/-') && !prevTrim.startsWith('--')) return undefined;
  return prevTrim.replace(/^[-\s/]+/, '').trim();
}

export function extractLeanDeclarations(filePath: string, content: string): BlueprintNode[] {
  const nodes: BlueprintNode[] = [];
  const lines = content.split('\n');

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const trimmed = (lines[lineIdx] ?? '').trimStart();
    const match = trimmed.match(LEAN_DECL_RE);
    if (!match || !match[2]) continue;

    const name = match[2];
    const kind: DeclarationKind = LEAN_KIND_MAP.get(match[1] ?? '') ?? 'definition';
    const { declLines, endLine } = collectLeanDeclBlock(lines, lineIdx);
    const declCode = declLines.join('\n');
    const signatureMatch = declCode.match(/^([\s\S]*?)(?::=|\bby\b|\n\s*:=)/);
    const signature = (signatureMatch?.[1] ?? declLines[0] ?? '').trim();
    const { status, hasSorry, openGoals } = resolveLeanDeclStatus(kind, name, declCode, filePath);
    const statement = extractLeadingComment(lines, lineIdx);

    nodes.push({
      id: name,
      name: name.split('.').pop() || name,
      kind,
      language: 'lean4',
      filePath,
      lineRange: { start: lineIdx + 1, end: endLine },
      signature,
      ...(statement !== undefined ? { statement } : {}),
      status,
      code: declCode,
      contentHash: computeContentHash(declCode),
      ...(openGoals.length > 0 ? { openGoals } : {}),
      complexityWeight: Math.min(10, Math.max(1, Math.round(declLines.length / 3) + (hasSorry ? 3 : 0))),
      layer: 0,
    });
  }

  return nodes;
}

function collectPythonFuncBlock(
  lines: readonly string[],
  startIdx: number,
): { funcLines: string[]; endLine: number } {
  let endLine = startIdx + 1;
  const funcLines: string[] = [lines[startIdx] ?? ''];
  for (let lookahead = startIdx + 1; lookahead < lines.length; lookahead++) {
    const nextLine = lines[lookahead] ?? '';
    if (lookahead > startIdx + 1 && nextLine.trimStart().length > 0 && !/^\s+/.test(nextLine)) {
      break;
    }
    funcLines.push(nextLine);
    endLine = lookahead + 1;
  }
  return { funcLines, endLine };
}

function resolveWitnessStatement(
  funcName: string,
  funcCode: string,
  hasAssert: boolean,
): string {
  const target = funcCode.match(WITNESS_TARGET_RE)?.[1];
  if (target) return `Validates invariant for ${target}`;
  return hasAssert
    ? `Candidate Python witness (${funcName})`
    : 'Empirical Python test harness candidate';
}

export function extractPythonWitnesses(filePath: string, content: string): BlueprintNode[] {
  const nodes: BlueprintNode[] = [];
  const lines = content.split('\n');

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx] ?? '';
    if (/^\s+/.test(line)) continue;
    const match = line.trimStart().match(PYTHON_DEF_RE);
    if (!match || !match[1]) continue;

    const funcName = match[1];
    const { funcLines, endLine } = collectPythonFuncBlock(lines, lineIdx);
    const funcCode = funcLines.join('\n');
    const isPrefixedWitness = /^(test_|verify_|witness_|check_)/.test(funcName);
    const hasInlineAssert = /\bassert\b/.test(funcCode);
    const fileAssertRegex = safeCompileRegExp(`\\bassert\\b[^\\n]*\\b${escapeRegExp(funcName)}\\b`);
    const hasFileAssert = fileAssertRegex.ok && fileAssertRegex.regex.test(content);

    if (!isPrefixedWitness && !hasInlineAssert && !hasFileAssert) continue;

    nodes.push({
      id: funcName,
      name: funcName.startsWith('check_') ? funcName : funcName.replace(/^(test_|verify_|witness_)/, ''),
      kind: 'python_witness',
      language: 'python',
      filePath,
      lineRange: { start: lineIdx + 1, end: endLine },
      signature: `def ${funcName}(${match[2] ?? ''}):`,
      statement: resolveWitnessStatement(funcName, funcCode, hasFileAssert || hasInlineAssert),
      status: 'candidate',
      code: funcCode,
      contentHash: computeContentHash(funcCode),
      complexityWeight: 2,
      layer: 0,
    });
  }

  return nodes;
}

export function extractBlueprintDAG(files: readonly SourceFilePayload[]): ExtractionResult {
  const allNodes: BlueprintNode[] = [];
  for (const file of files) {
    if (file.path.endsWith('.lean') || file.language === 'lean4') {
      allNodes.push(...extractLeanDeclarations(file.path, file.content));
    } else if (file.path.endsWith('.py') || file.language === 'python') {
      allNodes.push(...extractPythonWitnesses(file.path, file.content));
    }
  }

  const edges = deriveBlueprintEdges(allNodes);
  const { nodes: layeredNodes, acyclic, maxLayer, cycles, cycleEdges } = assignTopologicalLayers(allNodes, edges);
  const verifiedCount = layeredNodes.filter(
    (n) => n.status === 'kernel_verified' || n.status === 'empirically_validated',
  ).length;
  const ratio = verifiedCount / (layeredNodes.length || 1);
  const hybridComplexityScore = Math.round((ratio * 60 + maxLayer * 10 + edges.length * 2) * 10) / 10;

  return {
    nodes: layeredNodes,
    edges,
    layersCount: maxLayer + 1,
    acyclic,
    cycles,
    cycleEdges,
    hybridComplexityScore,
  };
}
