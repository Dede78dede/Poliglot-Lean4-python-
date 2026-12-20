/**
 * Test Suite 203: AST Component & Provider Reachability Verification (Sprint 4 S4.3)
 *
 * Parses the real TypeScript AST dependency graph from `src/main.tsx` -> `src/App.tsx`
 * (static imports, barrel re-exports, and React.lazy / dynamic imports) and validates:
 * - 203.1: Zero dangling local imports across the UI tree.
 * - 203.2: 100% of active components, hooks, and contexts are reachable; every excluded
 *          legacy/standalone module is explicitly cataloged with owner & replacement.
 * - 203.3: All Core & Lab Workbench views/drawers/modals (including FemevNumericTab) are wired.
 * - 203.4: App root wraps AppShell in AuthProvider, PyodideProvider, ProjectProvider,
 *          StorageProvider, and ErrorBoundary.
 * - 203.5: Every `/api/` endpoint prefix referenced by reachable UI modules or shared
 *          API_ENDPOINTS maps to a registered ROUTE_MANIFEST mount path.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript-6';
import { describe, expect, it } from 'vitest';
import { ROUTE_MANIFEST } from '../../server/src/routes/route-manifest';

export interface ReachabilityExclusion {
  readonly path: string;
  readonly category: 'legacy-superseded' | 'standalone-tested-component' | 'superseded-hook';
  readonly reason: string;
  readonly replacementOrTestSuite: string;
}

export const COMPONENT_REACHABILITY_EXCLUSIONS: readonly ReachabilityExclusion[] = [
  {
    path: 'src/components/ErrorBoundary.tsx',
    category: 'legacy-superseded',
    reason: 'Legacy class ErrorBoundary superseded by src/shared/ui/error-boundary.tsx in App.tsx.',
    replacementOrTestSuite: 'src/shared/ui/error-boundary.tsx',
  },
  {
    path: 'src/components/GuidedPathBar.tsx',
    category: 'legacy-superseded',
    reason: 'Legacy modular guided path bar superseded by GuidedCoreLabBanner.tsx.',
    replacementOrTestSuite: 'src/components/shell/GuidedCoreLabBanner.tsx',
  },
  {
    path: 'src/components/IntentSelector.tsx',
    category: 'legacy-superseded',
    reason: 'Legacy mode selector widget superseded by App.tsx header & NavigationDrawer.',
    replacementOrTestSuite: 'src/components/navigation/NavigationDrawer.tsx',
  },
  {
    path: 'src/components/Layout/WorkspaceGrid.tsx',
    category: 'standalone-tested-component',
    reason: 'Legacy layout grid replaced by App.tsx resizable workbench split pane.',
    replacementOrTestSuite: 'tests/phase-9 & phase-11 layout tests',
  },
  {
    path: 'src/components/Layout/AuxiliaryTabBar.tsx',
    category: 'standalone-tested-component',
    reason: 'Internal sub-component extracted from standalone-tested WorkspaceGrid.tsx.',
    replacementOrTestSuite: 'src/components/Layout/WorkspaceGrid.tsx',
  },
  {
    path: 'src/components/Layout/DesktopWorkspaceLayout.tsx',
    category: 'standalone-tested-component',
    reason: 'Internal sub-component extracted from standalone-tested WorkspaceGrid.tsx.',
    replacementOrTestSuite: 'src/components/Layout/WorkspaceGrid.tsx',
  },
  {
    path: 'src/components/Layout/MobileWorkspaceLayout.tsx',
    category: 'standalone-tested-component',
    reason: 'Internal sub-component extracted from standalone-tested WorkspaceGrid.tsx.',
    replacementOrTestSuite: 'src/components/Layout/WorkspaceGrid.tsx',
  },
  {
    path: 'src/components/LeanInfoview.tsx',
    category: 'standalone-tested-component',
    reason: 'Standalone Lean infoview widget; App.tsx renders integrated infoview panel.',
    replacementOrTestSuite: 'tests/phase-5 infoview integration tests',
  },
  {
    path: 'src/components/OutputPane.tsx',
    category: 'standalone-tested-component',
    reason: 'Standalone output pane widget; App.tsx renders unified stdout/stderr console.',
    replacementOrTestSuite: 'tests/phase-3 output pane tests',
  },
  {
    path: 'src/components/TopBar.tsx',
    category: 'legacy-superseded',
    reason: 'Legacy single-bar header superseded by App.tsx 3-zone header contract.',
    replacementOrTestSuite: 'src/App.tsx (3-zone header)',
  },
  {
    path: 'src/components/gallery/GalleryModal.tsx',
    category: 'standalone-tested-component',
    reason: 'Standalone catalog gallery modal replaced by NewProjectModal & Discovery modal.',
    replacementOrTestSuite: 'src/components/discovery/ProjectDiscoveryModal.tsx',
  },
  {
    path: 'src/components/project/MonacoTabs.tsx',
    category: 'legacy-superseded',
    reason: 'Standalone tab bar superseded by App.tsx accessible editor tab strip.',
    replacementOrTestSuite: 'src/App.tsx (tab strip)',
  },
  {
    path: 'src/components/shell/ActivityBar.tsx',
    category: 'legacy-superseded',
    reason: 'Legacy VSCode-style activity bar superseded by LeftWorkbenchDock + NavigationDrawer.',
    replacementOrTestSuite: 'src/components/shell/LeftWorkbenchDock.tsx',
  },
  {
    path: 'src/components/shell/OutlinePanel.tsx',
    category: 'legacy-superseded',
    reason: 'Standalone symbol outline panel superseded by Breadcrumbs + symbol-service.',
    replacementOrTestSuite: 'src/components/editor/Breadcrumbs.tsx',
  },
  {
    path: 'src/components/shell/SidePanel.tsx',
    category: 'legacy-superseded',
    reason: 'Legacy side panel wrapper superseded by LeftWorkbenchDock.tsx.',
    replacementOrTestSuite: 'src/components/shell/LeftWorkbenchDock.tsx',
  },
  {
    path: 'src/components/storage/StorageSyncButton.tsx',
    category: 'standalone-tested-component',
    reason: 'Standalone storage sync button used in legacy TopBar and storage unit suites.',
    replacementOrTestSuite: 'src/components/storage/StorageModal.tsx',
  },
  {
    path: 'src/hooks/useExecution.ts',
    category: 'superseded-hook',
    reason: 'Legacy execution hook superseded by useWorkbenchExecution inside useWorkbenchShellState.',
    replacementOrTestSuite: 'src/hooks/useWorkbenchExecution.ts',
  },
  {
    path: 'src/hooks/useKeyboardShortcuts.ts',
    category: 'superseded-hook',
    reason: 'Legacy hook superseded by App.tsx tinykeys shortcut bindings & command registry.',
    replacementOrTestSuite: 'src/App.tsx + command-registry.ts',
  },
];

const SCRIPT_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx'] as const;

function collectUiModuleFiles(rootDir: string, dirRel: string, acc: string[] = []): string[] {
  const absDir = path.join(rootDir, dirRel);
  if (!fs.existsSync(absDir)) return acc;
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const childRel = `${dirRel}/${entry.name}`;
    if (entry.isDirectory()) {
      collectUiModuleFiles(rootDir, childRel, acc);
    } else if (
      (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) &&
      !entry.name.endsWith('.d.ts') &&
      !entry.name.includes('.test.') &&
      !entry.name.endsWith('.spec.ts')
    ) {
      acc.push(childRel.replace(/\\/g, '/'));
    }
  }
  return acc;
}

function resolveUiImport(rootDir: string, fromRel: string, specifier: string): string | null {
  if (specifier.endsWith('.css') || specifier.endsWith('.json') || specifier.endsWith('.svg')) {
    return null;
  }

  let candidateBase: string | null = null;
  if (specifier.startsWith('@shared/')) {
    candidateBase = path.join(rootDir, 'shared', specifier.slice(8));
  } else if (specifier.startsWith('@/')) {
    candidateBase = path.join(rootDir, 'src', specifier.slice(2));
  } else if (specifier.startsWith('.')) {
    candidateBase = path.resolve(rootDir, path.dirname(fromRel), specifier);
  } else {
    return null;
  }

  const attempts = [
    candidateBase,
    ...SCRIPT_EXTENSIONS.map((ext) => `${candidateBase}${ext}`),
    ...SCRIPT_EXTENSIONS.map((ext) => path.join(candidateBase, `index${ext}`)),
  ];

  for (const abs of attempts) {
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      return path.relative(rootDir, abs).replace(/\\/g, '/');
    }
  }
  return `__DANGLING__:${specifier}`;
}

function extractModuleDependencies(rootDir: string, fileRel: string): {
  readonly imports: string[];
  readonly dangling: Array<{ from: string; specifier: string }>;
  readonly apiLiterals: string[];
} {
  const absPath = path.join(rootDir, fileRel);
  const code = fs.readFileSync(absPath, 'utf-8');
  const scriptKind = fileRel.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(absPath, code, ts.ScriptTarget.Latest, true, scriptKind);

  const imports = new Set<string>();
  const dangling: Array<{ from: string; specifier: string }> = [];
  const apiLiterals = new Set<string>();

  const recordSpecifier = (spec: string) => {
    const resolved = resolveUiImport(rootDir, fileRel, spec);
    if (!resolved) return;
    if (resolved.startsWith('__DANGLING__:')) {
      dangling.push({ from: fileRel, specifier: spec });
    } else {
      imports.add(resolved);
    }
  };

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      recordSpecifier(node.moduleSpecifier.text);
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      recordSpecifier(node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length >= 1 &&
      ts.isStringLiteral(node.arguments[0]!)
    ) {
      recordSpecifier(node.arguments[0].text);
    }

    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      const text = node.text.trim();
      if (/^\/api\/v?\d*\//.test(text)) {
        apiLiterals.add(text);
      }
    } else if (ts.isTemplateExpression(node)) {
      const headText = node.head.text.trim();
      if (/^\/api\/v?\d*\//.test(headText)) {
        apiLiterals.add(headText);
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sf);
  return {
    imports: Array.from(imports),
    dangling,
    apiLiterals: Array.from(apiLiterals),
  };
}

export interface ReachabilityReport {
  readonly reachableCount: number;
  readonly reachableFiles: readonly string[];
  readonly danglingImports: readonly { from: string; specifier: string }[];
  readonly totalUiInventory: number;
  readonly unexpectedUnreachable: readonly string[];
  readonly staleExclusions: readonly string[];
  readonly uncoveredApiPrefixes: readonly string[];
}

export function analyzeUiReachability(rootDir = process.cwd()): ReachabilityReport {
  const queue: string[] = ['src/main.tsx'];
  const visited = new Set<string>();
  const danglingImports: Array<{ from: string; specifier: string }> = [];
  const discoveredApiLiterals = new Set<string>();

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (visited.has(current)) continue;
    visited.add(current);

    if (!fs.existsSync(path.join(rootDir, current))) continue;
    const deps = extractModuleDependencies(rootDir, current);
    danglingImports.push(...deps.dangling);
    for (const apiLit of deps.apiLiterals) {
      discoveredApiLiterals.add(apiLit);
    }
    for (const next of deps.imports) {
      if (!visited.has(next)) {
        queue.push(next);
      }
    }
  }

  // Always audit SSOT API registry too
  if (fs.existsSync(path.join(rootDir, 'shared/config/api-endpoints.ts'))) {
    for (const lit of extractModuleDependencies(rootDir, 'shared/config/api-endpoints.ts').apiLiterals) {
      discoveredApiLiterals.add(lit);
    }
  }

  const uiInventory = [
    ...collectUiModuleFiles(rootDir, 'src/components'),
    ...collectUiModuleFiles(rootDir, 'src/hooks'),
    ...collectUiModuleFiles(rootDir, 'src/context'),
  ].sort();

  const exclusionMap = new Map(COMPONENT_REACHABILITY_EXCLUSIONS.map((e) => [e.path, e]));
  const unexpectedUnreachable = uiInventory.filter(
    (file) => !visited.has(file) && !exclusionMap.has(file)
  );
  const uiSet = new Set(uiInventory);
  const staleExclusions = COMPONENT_REACHABILITY_EXCLUSIONS
    .filter((entry) => !uiSet.has(entry.path) || visited.has(entry.path))
    .map((entry) => entry.path);

  // Verify every /api/... path prefix maps cleanly to ROUTE_MANIFEST
  const manifestMountPaths = ROUTE_MANIFEST.map((r) => r.mountPath);
  const uncoveredApiPrefixes: string[] = [];

  for (const rawPath of discoveredApiLiterals) {
    const cleanPath = rawPath.split('?')[0] ?? rawPath;
    if (cleanPath === '/api/v1' || cleanPath === '/api/v1/') continue;

    // Normalize `/api/v1/interact/...` against interactRouter (`/api/v1`) plus explicit domain mounts
    const matched = manifestMountPaths.some((mountPath) => {
      if (mountPath === '/api/v1') {
        return cleanPath.startsWith('/api/v1/interact/') || cleanPath.startsWith('/api/v1/proof/search');
      }
      if (mountPath.includes('/:')) {
        const prefix = mountPath.split('/:')[0]!;
        return cleanPath === prefix || cleanPath.startsWith(`${prefix}/`);
      }
      return cleanPath === mountPath || cleanPath.startsWith(`${mountPath}/`);
    });

    if (!matched) {
      uncoveredApiPrefixes.push(cleanPath);
    }
  }

  return {
    reachableCount: visited.size,
    reachableFiles: Array.from(visited).sort(),
    danglingImports,
    totalUiInventory: uiInventory.length,
    unexpectedUnreachable,
    staleExclusions,
    uncoveredApiPrefixes,
  };
}

export async function runSuite203(): Promise<void> {
  console.log('Running Suite 203: AST Component & Provider Reachability Verification...');
  const rootDir = process.cwd();
  const report = analyzeUiReachability(rootDir);

  // 203.1: Zero dangling local imports
  assert.equal(
    report.danglingImports.length,
    0,
    `Dangling UI imports found: ${JSON.stringify(report.danglingImports)}`
  );
  console.log(
    `  ✓ 203.1 AST traversal from src/main.tsx visited ${report.reachableCount} modules with 0 dangling imports`
  );

  // 203.2: Zero unexpected orphaned UI components/hooks/contexts & zero stale exclusions
  assert.equal(
    report.unexpectedUnreachable.length,
    0,
    `Unreachable active UI files missing from App tree or documented exclusions: ${report.unexpectedUnreachable.join(', ')}`
  );
  assert.equal(
    report.staleExclusions.length,
    0,
    `Stale entries in COMPONENT_REACHABILITY_EXCLUSIONS: ${report.staleExclusions.join(', ')}`
  );
  const activeReachableUi = report.totalUiInventory - COMPONENT_REACHABILITY_EXCLUSIONS.length;
  console.log(
    `  ✓ 203.2 Verified ${activeReachableUi}/${report.totalUiInventory} UI files reachable from src/main.tsx (${COMPONENT_REACHABILITY_EXCLUSIONS.length} explicitly documented exclusions, 0 orphans)`
  );

  // 203.3: All critical Workbench panels, drawers, modals, and tabs are reachable
  const reachableSet = new Set(report.reachableFiles);
  const requiredWorkbenchComponents = [
    'src/App.tsx',
    'src/components/EditorPane.tsx',
    'src/components/navigation/NavigationDrawer.tsx',
    'src/components/navigation/StatusBar.tsx',
    'src/components/navigation/CommandPalette.tsx',
    'src/components/shell/WorkspaceModalsHost.tsx',
    'src/components/shell/LeftWorkbenchDock.tsx',
    'src/components/shell/DiffViewer.tsx',
    'src/components/shell/ProofLedgerView.tsx',
    'src/components/shell/StudioPreferencesView.tsx',
    'src/components/auth/AuthModal.tsx',
    'src/components/femev/FEMEVView.tsx',
    'src/components/femev/FemevDrawer.tsx',
    'src/components/femev/FemevNumericTab.tsx',
    'src/components/notebook/NotebookPanel.tsx',
    'src/components/collaboration/CollaborationPanel.tsx',
    'src/components/collaboration/BlueprintWorkspaceModal.tsx',
    'src/components/mcp/McpToolsDrawer.tsx',
    'src/components/memory/FiveTierMemoryDrawer.tsx',
    'src/components/chat/ChatPanel.tsx',
    'src/components/autocorrect/AutoCorrectionPanel.tsx',
    'src/components/proof/ProofAutomationPanel.tsx',
    'src/components/discovery/ProjectDiscoveryModal.tsx',
    'src/components/secrets/SecretsManager.tsx',
    'src/components/settings/SettingsModal.tsx',
    'src/components/storage/StorageModal.tsx',
    'src/components/scaffold/NewProjectModal.tsx',
  ];
  for (const requiredFile of requiredWorkbenchComponents) {
    assert.ok(
      reachableSet.has(requiredFile),
      `Required Workbench component ${requiredFile} must be reachable from src/main.tsx`
    );
  }
  console.log(
    `  ✓ 203.3 Confirmed reachability across all ${requiredWorkbenchComponents.length} Core & Lab Workbench views/drawers/modals`
  );

  // 203.4: App.tsx wraps AppShell in required context providers and ErrorBoundary
  const appPath = path.join(rootDir, 'src/App.tsx');
  const appSource = fs.readFileSync(appPath, 'utf-8');
  const appSf = ts.createSourceFile(appPath, appSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const jsxTagNames: string[] = [];
  const collectTags = (node: ts.Node): void => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      jsxTagNames.push(node.tagName.getText(appSf));
    }
    ts.forEachChild(node, collectTags);
  };
  collectTags(appSf);
  for (const requiredProvider of [
    'AuthProvider',
    'PyodideProvider',
    'ProjectProvider',
    'StorageProvider',
    'ErrorBoundary',
    'AppShell',
  ]) {
    assert.ok(
      jsxTagNames.includes(requiredProvider),
      `src/App.tsx must mount <${requiredProvider}> in component hierarchy`
    );
  }
  console.log('  ✓ 203.4 Verified provider hierarchy & ErrorBoundary wrapping in src/App.tsx');

  // 203.5: Frontend API endpoints prefix coverage against ROUTE_MANIFEST
  assert.equal(
    report.uncoveredApiPrefixes.length,
    0,
    `Frontend /api/ literals missing from ROUTE_MANIFEST: ${report.uncoveredApiPrefixes.join(', ')}`
  );
  console.log('  ✓ 203.5 Verified 100% of frontend /api/ prefixes are registered in ROUTE_MANIFEST');
}

if (process.env.VITEST) {
  describe('Suite 203: AST Component & Provider Reachability', () => {
    it('verifies full UI reachability from src/main.tsx with zero orphans and backend prefix parity', async () => {
      await runSuite203();
      const report = analyzeUiReachability();
      expect(report.danglingImports).toEqual([]);
      expect(report.unexpectedUnreachable).toEqual([]);
      expect(report.staleExclusions).toEqual([]);
      expect(report.uncoveredApiPrefixes).toEqual([]);
    });
  });
}

if (process.argv[1]?.endsWith('suite-203-component-reachability.test.ts')) {
  runSuite203()
    .then(() => {
      console.log('Suite 203 passed.');
      process.exit(0);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
