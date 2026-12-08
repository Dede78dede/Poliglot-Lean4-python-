/**
 * Pure LSpec CI Workflow Template Renderer & YAML Syntax Validator
 * Isomorphic module shared cleanly between frontend LSpecPanel and server generator.
 */

export interface LSpecCiTemplateOptions {
  readonly projectName: string;          // e.g., "my-lean-project"
  readonly branch?: string;              // default "main"
  readonly leanVersion?: string;         // default read from lean-toolchain
  readonly includeCache?: boolean;       // default true
  readonly correlationId?: string;
}

export interface LSpecCiTemplateResult {
  readonly fileName: string;             // ".github/workflows/lspec.yml"
  readonly content: string;              // full YAML
  readonly warnings: readonly string[];  // e.g., "LSpec not found in lakefile.toml"
}

/**
 * Validates basic YAML structure without external dependencies
 */
export function validateYamlSyntax(yaml: string): { valid: boolean; error?: string } {
  if (!yaml || typeof yaml !== 'string') {
    return { valid: false, error: 'Empty YAML content' };
  }

  const lines = yaml.split('\n');
  let inBlockScalar = false;
  let blockScalarIndent = 0;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i] ?? '';
    const trimmed = rawLine.trim();

    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }

    const indent = rawLine.search(/\S/);

    if (inBlockScalar) {
      if (indent > blockScalarIndent) {
        continue;
      } else {
        inBlockScalar = false;
      }
    }

    if (trimmed.endsWith('|') || trimmed.endsWith('|-') || trimmed.endsWith('>')) {
      inBlockScalar = true;
      blockScalarIndent = indent;
      continue;
    }

    const isListItem = trimmed.startsWith('-');
    const hasColon = trimmed.includes(':');

    if (!isListItem && !hasColon) {
      return {
        valid: false,
        error: `Syntax error at line ${i + 1}: expected key-value pair or list item: "${trimmed}"`,
      };
    }
  }

  return { valid: true };
}

/**
 * Pure YAML generator for LSpec CI workflow templates.
 */
export function renderLSpecWorkflowTemplate(params: {
  readonly leanVersion: string;
  readonly branch?: string;
  readonly includeCache?: boolean;
  readonly warnings?: readonly string[];
}): LSpecCiTemplateResult {
  const targetBranch = params.branch || 'main';
  const includeCache = params.includeCache !== false;

  const cacheStep = includeCache
    ? `      - name: Cache .lake\n        uses: actions/cache@v4\n        with:\n          path: .lake\n          key: \${{ runner.os }}-lake-\${{ hashFiles('lake-manifest.json') }}\n          restore-keys: |\n            \${{ runner.os }}-lake-\n`
    : '';

  const content = `# =============================================================================
# LSpec Continuous Integration Workflow
# Generated automatically by Polyglot Code Studio (Phase 10.9.7)
# Toolchain: ${params.leanVersion}
# =============================================================================
name: "LSpec CI"

on:
  push:
    branches:
      - ${targetBranch}
  pull_request:
    branches:
      - ${targetBranch}

jobs:
  lspec:
    name: Run LSpec Test Suites
    runs-on: ubuntu-latest
    steps:
      - name: Checkout Repository
        uses: actions/checkout@v4

      - name: Setup Lean 4 Toolchain
        uses: leanprover/lean-action@v1
        with:
          lean-version: "${params.leanVersion}"

${cacheStep}      - name: Build Lake Project
        run: lake build

      - name: Execute LSpec Tests
        run: lake exe lspec
`;

  const validation = validateYamlSyntax(content);
  if (!validation.valid) {
    throw new Error(validation.error ?? 'Generated YAML validation failed');
  }

  return {
    fileName: '.github/workflows/lspec.yml',
    content,
    warnings: Object.freeze([...(params.warnings ?? [])]),
  };
}
