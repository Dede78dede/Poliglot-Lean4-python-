/**
 * TypeScript AST Epistemic Authority Static Checker (Sprint 2 S2.5 / ADR-015 / ADR-018)
 *
 * Uses the full TypeScript compiler AST (`typescript-6`) rather than regex/comment-stripping
 * to enforce the single certifying authority invariant across `server/src/`, `src/`, and `shared/`:
 *
 * 1. Sole certifying authority: `server/src/services/verification/hybrid-adjudicator.ts` is the ONLY
 *    production module authorized to emit `verified: true`, set `status: 'kernel_verified'`, mint
 *    `SEAL_KERNEL_VERIFIED_TIER5`, or construct a `KernelVerificationCertificate`.
 * 2. Zero synthetic static seals (`LEAN4_KERNEL_SEAL_*`) in source code or default demo workspaces.
 * 3. Tracks Sprint 3 auth-role fallback remediation allowlist (no new `?? APP_ROLES.ADMIN` permitted).
 */

import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript-6';

export interface EpistemicViolation {
  readonly file: string;
  readonly line: number;
  readonly rule:
    | 'unauthorized_verified_true'
    | 'unauthorized_kernel_verified_status'
    | 'unauthorized_kernel_seal'
    | 'synthetic_seal_literal'
    | 'manual_certificate_construction'
    | 'unauthorized_admin_role_fallback'
    | 'mcp_gate_violation';
  readonly detail: string;
}

export interface EpistemicCheckResult {
  readonly valid: boolean;
  readonly certifyingFiles: string[];
  readonly unauthorizedBridgeFiles: string[];
  readonly violations: EpistemicViolation[];
  readonly scannedFilesCount: number;
}

const ALLOWED_CERTIFIER = 'server/src/services/verification/hybrid-adjudicator.ts';

const SCHEMA_ALLOWLIST = new Set<string>([
  'shared/types/proof-outcome.ts',
  'shared/types/verification-ui.ts',
  'shared/types/blueprint.ts',
  'src/contracts/index.ts',
  'src/types/contracts.ts',
  'shared/contracts/api-contracts.ts',
]);

// Empty allowlist: Sprint 3 eliminated all silent `?? APP_ROLES.ADMIN` fallbacks across the codebase
const SPRINT3_ADMIN_FALLBACK_ALLOWLIST = new Set<string>([]);

function isInsideTypeContext(node: ts.Node): boolean {
  let curr: ts.Node | undefined = node.parent;
  while (curr) {
    if (
      ts.isTypeNode(curr) ||
      ts.isTypeAliasDeclaration(curr) ||
      ts.isInterfaceDeclaration(curr)
    ) {
      return true;
    }
    curr = curr.parent;
  }
  return false;
}

function getPropertyNameText(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }
  return undefined;
}

function getLineNumber(sf: ts.SourceFile, node: ts.Node): number {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
}

function isStartsWithOrComparisonGuard(node: ts.StringLiteral | ts.NoSubstitutionTemplateLiteral): boolean {
  const parent = node.parent;
  if (!parent) return false;
  if (ts.isCallExpression(parent) && ts.isPropertyAccessExpression(parent.expression)) {
    const method = parent.expression.name.text;
    if (method === 'startsWith' || method === 'includes' || method === 'indexOf') {
      return true;
    }
  }
  if (ts.isBinaryExpression(parent)) {
    const op = parent.operatorToken.kind;
    if (
      op === ts.SyntaxKind.EqualsEqualsEqualsToken ||
      op === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
      op === ts.SyntaxKind.EqualsEqualsToken ||
      op === ts.SyntaxKind.ExclamationEqualsToken
    ) {
      return true;
    }
  }
  return false;
}

function isAppRolesAdminExpr(node: ts.Expression): boolean {
  if (ts.isPropertyAccessExpression(node)) {
    return (
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'APP_ROLES' &&
      node.name.text === 'ADMIN'
    );
  }
  return false;
}

export function checkEpistemicAuthority(rootDir = process.cwd()): EpistemicCheckResult {
  const serverSrcDir = path.join(rootDir, 'server/src');
  const clientSrcDir = path.join(rootDir, 'src');
  const sharedSrcDir = path.join(rootDir, 'shared');

  function findSourceFiles(dir: string): string[] {
    if (!fs.existsSync(dir)) return [];
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const results: string[] = [];
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === 'dist') continue;
        results.push(...findSourceFiles(full));
      } else if (
        entry.isFile() &&
        (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) &&
        !entry.name.includes('.test.') &&
        !entry.name.endsWith('.spec.ts') &&
        !entry.name.endsWith('.d.ts')
      ) {
        results.push(full);
      }
    }
    return results;
  }

  const serverFiles = findSourceFiles(serverSrcDir);
  const clientFiles = findSourceFiles(clientSrcDir);
  const sharedFiles = findSourceFiles(sharedSrcDir);
  const allProductionFiles = [...serverFiles, ...clientFiles, ...sharedFiles];

  const certifyingFilesSet = new Set<string>();
  const violations: EpistemicViolation[] = [];

  const RELEVANT_TOKEN_RE =
    /verified|kernelVerified|kernel_verified|SEAL_KERNEL_VERIFIED_TIER5|LEAN4_KERNEL_SEAL_|KernelVerificationCertificate|APP_ROLES/;

  for (const fullPath of allProductionFiles) {
    const relPath = path.normalize(path.relative(rootDir, fullPath)).replace(/\\/g, '/');
    const raw = fs.readFileSync(fullPath, 'utf-8');
    if (relPath !== ALLOWED_CERTIFIER && !RELEVANT_TOKEN_RE.test(raw)) {
      continue;
    }
    const scriptKind = fullPath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const sf = ts.createSourceFile(fullPath, raw, ts.ScriptTarget.Latest, true, scriptKind);

    let hasRuntimeVerifiedTrue = false;
    let hasRuntimeSealLiteral = false;

    const visit = (node: ts.Node): void => {
      if (isInsideTypeContext(node)) {
        return;
      }

      // 1. Property assignments (`verified: true`, `status: 'kernel_verified'`, `kernelCertificate: { ... }`)
      if (ts.isPropertyAssignment(node)) {
        const propName = getPropertyNameText(node.name);
        const init = node.initializer;

        if (
          (propName === 'verified' || propName === 'kernelVerified') &&
          init.kind === ts.SyntaxKind.TrueKeyword
        ) {
          if (propName === 'verified') {
            hasRuntimeVerifiedTrue = true;
          }
          if (relPath !== ALLOWED_CERTIFIER && !SCHEMA_ALLOWLIST.has(relPath)) {
            violations.push({
              file: relPath,
              line: getLineNumber(sf, node),
              rule: 'unauthorized_verified_true',
              detail: `Runtime assignment \`${propName}: true\` is forbidden outside hybrid-adjudicator.ts.`,
            });
          }
        }

        if (
          propName === 'status' &&
          ts.isStringLiteral(init) &&
          init.text === 'kernel_verified' &&
          relPath !== ALLOWED_CERTIFIER &&
          !SCHEMA_ALLOWLIST.has(relPath)
        ) {
          violations.push({
            file: relPath,
            line: getLineNumber(sf, node),
            rule: 'unauthorized_kernel_verified_status',
            detail: "Direct write `status: 'kernel_verified'` is forbidden outside hybrid-adjudicator.ts.",
          });
        }

        if (
          propName === 'kernelCertificate' &&
          ts.isObjectLiteralExpression(init) &&
          relPath !== ALLOWED_CERTIFIER &&
          !SCHEMA_ALLOWLIST.has(relPath)
        ) {
          violations.push({
            file: relPath,
            line: getLineNumber(sf, node),
            rule: 'manual_certificate_construction',
            detail: 'Manual `kernelCertificate` literal construction is forbidden outside hybrid-adjudicator.ts.',
          });
        }
      }

      // 2. Direct assignments (`x.status = 'kernel_verified'`, `x.verified = true`)
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        if (ts.isPropertyAccessExpression(node.left)) {
          const prop = node.left.name.text;
          if (
            prop === 'verified' &&
            node.right.kind === ts.SyntaxKind.TrueKeyword &&
            relPath !== ALLOWED_CERTIFIER
          ) {
            violations.push({
              file: relPath,
              line: getLineNumber(sf, node),
              rule: 'unauthorized_verified_true',
              detail: 'Mutation `.verified = true` is forbidden outside hybrid-adjudicator.ts.',
            });
          }
          if (
            prop === 'status' &&
            ts.isStringLiteral(node.right) &&
            node.right.text === 'kernel_verified' &&
            relPath !== ALLOWED_CERTIFIER
          ) {
            violations.push({
              file: relPath,
              line: getLineNumber(sf, node),
              rule: 'unauthorized_kernel_verified_status',
              detail: "Mutation `.status = 'kernel_verified'` is forbidden outside hybrid-adjudicator.ts.",
            });
          }
        }
      }

      // 3. Seal string literals (`SEAL_KERNEL_VERIFIED_TIER5`, `LEAN4_KERNEL_SEAL_*`)
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
        if (node.text === 'SEAL_KERNEL_VERIFIED_TIER5') {
          hasRuntimeSealLiteral = true;
          if (
            relPath !== ALLOWED_CERTIFIER &&
            !SCHEMA_ALLOWLIST.has(relPath) &&
            !isStartsWithOrComparisonGuard(node)
          ) {
            violations.push({
              file: relPath,
              line: getLineNumber(sf, node),
              rule: 'unauthorized_kernel_seal',
              detail: 'SEAL_KERNEL_VERIFIED_TIER5 may not be emitted outside hybrid-adjudicator.ts.',
            });
          }
        }

        if (node.text.startsWith('LEAN4_KERNEL_SEAL_') && !isStartsWithOrComparisonGuard(node)) {
          violations.push({
            file: relPath,
            line: getLineNumber(sf, node),
            rule: 'synthetic_seal_literal',
            detail: `Synthetic seal literal "${node.text}" is strictly prohibited.`,
          });
        }
      }

      if (ts.isTemplateHead(node) && node.text.startsWith('LEAN4_KERNEL_SEAL_')) {
        violations.push({
          file: relPath,
          line: getLineNumber(sf, node),
          rule: 'synthetic_seal_literal',
          detail: 'Synthetic seal template literal `LEAN4_KERNEL_SEAL_*` is strictly prohibited.',
        });
      }

      // 4. Typed KernelVerificationCertificate variable/return literals outside hybrid-adjudicator.ts
      if (
        ts.isVariableDeclaration(node) &&
        node.type &&
        node.type.getText(sf).includes('KernelVerificationCertificate') &&
        node.initializer &&
        ts.isObjectLiteralExpression(node.initializer) &&
        relPath !== ALLOWED_CERTIFIER
      ) {
        violations.push({
          file: relPath,
          line: getLineNumber(sf, node),
          rule: 'manual_certificate_construction',
          detail: 'Manual KernelVerificationCertificate object creation is forbidden outside hybrid-adjudicator.ts.',
        });
      }

      // 5. Auth ADMIN fallback guard (`?? APP_ROLES.ADMIN` outside Sprint 3 remediation allowlist)
      if (
        ts.isBinaryExpression(node) &&
        (node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
          node.operatorToken.kind === ts.SyntaxKind.BarBarToken) &&
        isAppRolesAdminExpr(node.right) &&
        !SPRINT3_ADMIN_FALLBACK_ALLOWLIST.has(relPath)
      ) {
        violations.push({
          file: relPath,
          line: getLineNumber(sf, node),
          rule: 'unauthorized_admin_role_fallback',
          detail: 'Silent fallback to APP_ROLES.ADMIN is forbidden.',
        });
      }

      ts.forEachChild(node, visit);
    };

    visit(sf);

    if (relPath.startsWith('server/src/') && hasRuntimeVerifiedTrue && hasRuntimeSealLiteral) {
      certifyingFilesSet.add(relPath);
    }
  }

  const certifyingFiles = Array.from(certifyingFilesSet);
  const unauthorizedBridgeFiles = Array.from(new Set(violations.map((v) => v.file)));

  const valid =
    certifyingFiles.length === 1 &&
    certifyingFiles[0] === ALLOWED_CERTIFIER &&
    violations.length === 0;

  return {
    valid,
    certifyingFiles,
    unauthorizedBridgeFiles,
    violations,
    scannedFilesCount: allProductionFiles.length,
  };
}

if (process.argv[1]?.endsWith('check-epistemic-authority.ts')) {
  console.log('Verifying Epistemic Authority Invariant (TypeScript AST) across full codebase...');
  const result = checkEpistemicAuthority();

  if (result.violations.length > 0) {
    console.error(`❌ Epistemic authority violations (${result.violations.length}):`);
    for (const v of result.violations) {
      console.error(`  [${v.rule}] ${v.file}:${v.line} — ${v.detail}`);
    }
    process.exit(1);
  }

  if (result.certifyingFiles.length !== 1 || !result.certifyingFiles[0]?.endsWith('hybrid-adjudicator.ts')) {
    console.error(
      `❌ Sole certifying authority must be hybrid-adjudicator.ts. Found: ${result.certifyingFiles.join(', ')}`
    );
    process.exit(1);
  }

  console.log(
    `✅ AST Epistemic Authority Invariant verified across ${result.scannedFilesCount} production files: Sole certifying authority is hybrid-adjudicator.ts`
  );
  process.exit(0);
}
