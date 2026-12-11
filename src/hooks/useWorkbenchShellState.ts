import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import type { WorkbenchToolId } from '../components/navigation/NavigationDrawer';
import { executionStore } from '../services/execution/execution-store';
import { editorTabsStore } from '../services/shell/editor-tabs-store';
import { useStoreSelector } from '../services/stores/use-store-selector';
import { executeLean } from '../services/lean-executor';
import { ExecutionError } from '../types/execution';
import { useAuthContext } from '../context/AuthContext';
import { usePyodideContext } from '../context/PyodideContext';
import { useProjectContext } from '../context/ProjectContext';
import { useStorageProvider } from '../context/StorageContext';
import type { BlueprintNode, BlueprintEdge } from '../../shared/types/blueprint';
import {
  VIEWS,
  ActiveView,
  ROUTES,
  LANGUAGES,
  DEFAULT_FILE_NAMES,
  EXECUTION_STATUS,
} from '../constants/navigation';

export type LeftDockTab = 'explorer' | 'lspec' | 'chat' | 'pipeline' | 'archon' | 'blueprint';

export const DEFAULT_WORKBENCH_FILES: Record<string, string> = {
  [DEFAULT_FILE_NAMES.LEAN_MAIN]: `-- Polyglot Code Studio: Dual-Runtime Lean 4 & Python 3.14\n\ntheorem add_comm_polyglot (n m : Nat) : n + m = m + n := by\n  omega\n`,
  [DEFAULT_FILE_NAMES.PYTHON_SCRATCH]: `# Polyglot Code Studio: Python 3.14 Symbolic Verification\n\ndef check_pythagorean(a: int, b: int, c: int) -> bool:\n    """Verify Pythagorean triple invariant."""\n    return a * a + b * b == c * c\n\nassert check_pythagorean(3, 4, 5) is True\nprint("Pythagorean contract holds!")\n`,
};

export function useWorkbenchShellState() {
  const auth = useAuthContext();
  const pyodide = usePyodideContext();
  const projectCtx = useProjectContext();
  const storage = useStorageProvider();

  const [activeView, setActiveView] = useState<ActiveView>(() => {
    if (typeof window !== 'undefined' && window.location.pathname.startsWith(ROUTES.NOTEBOOK)) {
      return VIEWS.NOTEBOOK;
    }
    return VIEWS.EDITOR;
  });

  const [files, setFiles] = useState<Record<string, string>>(DEFAULT_WORKBENCH_FILES);
  const [openTabs, setOpenTabs] = useState<string[]>([
    DEFAULT_FILE_NAMES.LEAN_MAIN,
    DEFAULT_FILE_NAMES.PYTHON_SCRATCH,
  ]);
  const [activeTab, setActiveTab] = useState<string>(DEFAULT_FILE_NAMES.LEAN_MAIN);
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [isCollabDrawerOpen, setIsCollabDrawerOpen] = useState(false);
  const [isLeftDockOpen, setIsLeftDockOpen] = useState(false);
  const [leftDockTab, setLeftDockTab] = useState<LeftDockTab>('explorer');
  const [isDiffMode, setIsDiffMode] = useState(false);
  const [isProjectDrawerOpen, setIsProjectDrawerOpen] = useState(false);
  const [isAutoCorrectOpen, setIsAutoCorrectOpen] = useState(false);
  const [isProofAutomationOpen, setIsProofAutomationOpen] = useState(false);
  const [isFemevDrawerOpen, setIsFemevDrawerOpen] = useState(false);
  const [isBlueprintModalOpen, setIsBlueprintModalOpen] = useState(false);
  const [isSecretsOpen, setIsSecretsOpen] = useState(false);
  const [isMcpDrawerOpen, setIsMcpDrawerOpen] = useState(false);
  const [isMemoryDrawerOpen, setIsMemoryDrawerOpen] = useState(false);
  const [isDiscoveryModalOpen, setIsDiscoveryModalOpen] = useState(false);
  const [isNewProjectModalOpen, setIsNewProjectModalOpen] = useState(false);
  const [isCancellingPython, setIsCancellingPython] = useState(false);

  const [monacoEditor, setMonacoEditor] = useState<{ getModel?: () => unknown } | null>(null);
  const zipInputRef = useRef<HTMLInputElement | null>(null);
  const hasSeededProjectRef = useRef(false);
  const lastSyncedProjectFileRef = useRef<string | null>(DEFAULT_FILE_NAMES.LEAN_MAIN);

  const tabsState = useStoreSelector(editorTabsStore, (s) => s);
  const executionState = useStoreSelector(executionStore, (s) => s);

  // Seed ProjectContext on first load so FileExplorer, Memory, Storage share a real project
  useEffect(() => {
    if (hasSeededProjectRef.current || projectCtx.currentProject) return;
    hasSeededProjectRef.current = true;
    void projectCtx.loadProject({
      id: 'polyglot-starter-workspace',
      name: 'Polyglot Starter',
      type: 'mixed',
      files: [
        {
          path: DEFAULT_FILE_NAMES.LEAN_MAIN,
          content: DEFAULT_WORKBENCH_FILES[DEFAULT_FILE_NAMES.LEAN_MAIN],
          language: 'lean4',
        },
        {
          path: DEFAULT_FILE_NAMES.PYTHON_SCRATCH,
          content: DEFAULT_WORKBENCH_FILES[DEFAULT_FILE_NAMES.PYTHON_SCRATCH],
          language: 'python',
        },
      ],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
  }, [projectCtx]);

  // Reflect loaded ProjectContext files into editor buffers cleanly
  useEffect(() => {
    const project = projectCtx.currentProject;
    if (!project || project.files.length === 0) return;
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      setFiles((prev) => {
        const next = { ...prev };
        for (const f of project.files) {
          next[f.path] = f.content;
        }
        return next;
      });
      if (
        projectCtx.activeFilePath &&
        projectCtx.activeFilePath !== lastSyncedProjectFileRef.current
      ) {
        const targetPath = projectCtx.activeFilePath;
        lastSyncedProjectFileRef.current = targetPath;
        setOpenTabs((prev) => (prev.includes(targetPath) ? prev : [...prev, targetPath]));
        setActiveTab(targetPath);
      }
    });
    return () => {
      active = false;
    };
  }, [projectCtx.currentProject, projectCtx.activeFilePath]);

  const currentCode = files[activeTab] ?? '';
  const currentLanguage = activeTab.endsWith('.lean') ? LANGUAGES.LEAN4 : LANGUAGES.PYTHON;

  const blueprintNodes = useMemo<readonly BlueprintNode[]>(() => {
    return [
      {
        id: 'PythagoreanWitness',
        name: 'check_pythagorean',
        kind: 'python_witness',
        language: 'python',
        filePath: DEFAULT_FILE_NAMES.PYTHON_SCRATCH,
        lineRange: { start: 1, end: 8 },
        signature: 'def check_pythagorean(a: int, b: int, c: int) -> bool',
        status: 'empirically_validated',
        code: files[DEFAULT_FILE_NAMES.PYTHON_SCRATCH] ?? '',
        contentHash: 'witness-hash-1',
        complexityWeight: 2,
        layer: 0,
      },
      {
        id: 'AddCommPolyglot',
        name: 'add_comm_polyglot',
        kind: 'theorem',
        language: 'lean4',
        filePath: DEFAULT_FILE_NAMES.LEAN_MAIN,
        lineRange: { start: 1, end: 5 },
        signature: 'theorem add_comm_polyglot (n m : Nat) : n + m = m + n',
        status: 'kernel_verified',
        code: files[DEFAULT_FILE_NAMES.LEAN_MAIN] ?? '',
        contentHash: 'thm-hash-1',
        complexityWeight: 3,
        layer: 1,
      },
    ];
  }, [files]);

  const blueprintEdges = useMemo<readonly BlueprintEdge[]>(() => {
    return [
      {
        id: 'PythagoreanWitness->AddCommPolyglot:witness_dependency',
        from: 'PythagoreanWitness',
        to: 'AddCommPolyglot',
        role: 'witness_dependency',
        description: 'Python witness validates formal integer arithmetic invariance',
      },
    ];
  }, []);

  const navigateToView = useCallback((view: ActiveView) => {
    setActiveView(view);
    if (typeof window !== 'undefined') {
      const targetRoute =
        view === VIEWS.NOTEBOOK
          ? ROUTES.NOTEBOOK
          : view === VIEWS.FEMEV
          ? ROUTES.FEMEV
          : view === VIEWS.LEDGER
          ? ROUTES.LEDGER
          : view === VIEWS.SHOWCASE
          ? ROUTES.SHOWCASE
          : view === VIEWS.SETTINGS
          ? ROUTES.SETTINGS
          : ROUTES.HOME;
      window.history.pushState(null, '', targetRoute);
    }
  }, []);

  const handleOpenTool = useCallback(
    (toolId: WorkbenchToolId) => {
      switch (toolId) {
        case 'projects':
          setIsProjectDrawerOpen(true);
          break;
        case 'autocorrect':
          navigateToView(VIEWS.EDITOR);
          setIsAutoCorrectOpen(true);
          break;
        case 'proof':
          navigateToView(VIEWS.EDITOR);
          setIsProofAutomationOpen(true);
          break;
        case 'femev-drawer':
          setIsFemevDrawerOpen(true);
          break;
        case 'blueprint-modal':
          setIsBlueprintModalOpen(true);
          break;
        case 'discovery':
          setIsDiscoveryModalOpen(true);
          break;
        case 'new-project':
          setIsNewProjectModalOpen(true);
          break;
        case 'storage':
          storage.openStorageModal();
          break;
        case 'memory':
          setIsMemoryDrawerOpen(true);
          break;
        case 'secrets':
          setIsSecretsOpen(true);
          break;
        case 'mcp':
          setIsMcpDrawerOpen(true);
          break;
        case 'diff':
          navigateToView(VIEWS.EDITOR);
          setIsDiffMode((prev) => !prev);
          break;
        case 'dock-explorer':
          navigateToView(VIEWS.EDITOR);
          setIsLeftDockOpen(true);
          setLeftDockTab('explorer');
          break;
        case 'dock-lspec':
          navigateToView(VIEWS.EDITOR);
          setIsLeftDockOpen(true);
          setLeftDockTab('lspec');
          break;
        case 'dock-chat':
          navigateToView(VIEWS.EDITOR);
          setIsLeftDockOpen(true);
          setLeftDockTab('chat');
          break;
        case 'dock-pipeline':
          navigateToView(VIEWS.EDITOR);
          setIsLeftDockOpen(true);
          setLeftDockTab('pipeline');
          break;
        case 'dock-archon':
          navigateToView(VIEWS.EDITOR);
          setIsLeftDockOpen(true);
          setLeftDockTab('archon');
          break;
        case 'dock-blueprint':
          navigateToView(VIEWS.EDITOR);
          setIsLeftDockOpen(true);
          setLeftDockTab('blueprint');
          break;
      }
    },
    [navigateToView, storage],
  );

  const handleExecute = useCallback(async () => {
    if (currentLanguage === LANGUAGES.PYTHON) {
      setIsCancellingPython(false);
      executionStore.startExecution('python');
      try {
        const res = await pyodide.execute(currentCode, 15_000);
        executionStore.completeExecution(res, 'python');
      } catch (err: unknown) {
        executionStore.failExecution(
          err instanceof ExecutionError
            ? err
            : new ExecutionError(
                'PYODIDE_EXECUTION_FAILED',
                err instanceof Error ? err.message : String(err),
              ),
          'python',
        );
      } finally {
        setIsCancellingPython(false);
      }
      return;
    }

    if (!auth.authenticated) {
      auth.openAuthModal();
      executionStore.failExecution(
        new ExecutionError(
          'INVALID_REQUEST',
          'Autenticazione richiesta per eseguire il verificatore Lean sul server.',
          { reason: 'AUTH_REQUIRED' },
        ),
        'lean',
      );
      return;
    }

    if (!auth.hasPermission('proof:verify')) {
      executionStore.failExecution(
        new ExecutionError(
          'INVALID_REQUEST',
          `Il ruolo attivo (${auth.activeRole ?? 'viewer'}) non dispone del permesso proof:verify.`,
          { reason: 'FORBIDDEN_ROLE' },
        ),
        'lean',
      );
      return;
    }

    executionStore.startExecution('lean');
    try {
      const res = await executeLean({ language: LANGUAGES.LEAN4, code: currentCode, timeoutMs: 10_000 });
      executionStore.completeExecution(res, 'lean');
    } catch (err: unknown) {
      const executionErr =
        err instanceof ExecutionError
          ? err
          : new ExecutionError('LEAN_EXECUTION_FAILED', err instanceof Error ? err.message : String(err));
      executionStore.failExecution(executionErr, 'lean');
    }
  }, [auth, currentCode, currentLanguage, pyodide]);

  const handleCancelPython = useCallback(() => {
    setIsCancellingPython(true);
    pyodide.cancelExecution?.();
  }, [pyodide]);

  const handleCloseTab = useCallback(
    (tabName: string, e: React.MouseEvent) => {
      e.stopPropagation();
      if (openTabs.length <= 1) return;
      editorTabsStore.pushClosedTab(tabName);
      const updated = openTabs.filter((t) => t !== tabName);
      setOpenTabs(updated);
      if (activeTab === tabName) {
        setActiveTab(updated[updated.length - 1]);
      }
    },
    [activeTab, openTabs],
  );

  const handleNewTab = useCallback(() => {
    const newName = `scratch_${openTabs.length + 1}.lean`;
    const nextCode = `-- New Lean 4 theorem\ntheorem example_${openTabs.length + 1} : True := by\n  trivial\n`;
    lastSyncedProjectFileRef.current = newName;
    setFiles((prev) => ({
      ...prev,
      [newName]: nextCode,
    }));
    setOpenTabs((prev) => (prev.includes(newName) ? prev : [...prev, newName]));
    setActiveTab(newName);
    void projectCtx.createFile(newName, nextCode);
  }, [openTabs.length, projectCtx]);

  const handleReopenClosedTab = useCallback(() => {
    const reopened = editorTabsStore.popClosedTab();
    if (reopened) {
      lastSyncedProjectFileRef.current = reopened;
      setOpenTabs((prev) => (prev.includes(reopened) ? prev : [...prev, reopened]));
      setActiveTab(reopened);
    }
  }, []);

  const updateCurrentBuffer = useCallback(
    (newContent: string) => {
      setFiles((prev) => ({ ...prev, [activeTab]: newContent }));
      projectCtx.updateFileContent(activeTab, newContent);
    },
    [activeTab, projectCtx],
  );

  const applyCodeInEditor = useCallback(
    (code: string, targetLang?: 'lean4' | 'python', filePath?: string) => {
      const targetName =
        filePath ??
        (targetLang === 'python'
          ? activeTab.endsWith('.py')
            ? activeTab
            : DEFAULT_FILE_NAMES.PYTHON_SCRATCH
          : activeTab.endsWith('.lean')
          ? activeTab
          : DEFAULT_FILE_NAMES.LEAN_MAIN);
      setFiles((prev) => ({ ...prev, [targetName]: code }));
      if (!openTabs.includes(targetName)) {
        setOpenTabs((prev) => [...prev, targetName]);
      }
      setActiveTab(targetName);
      projectCtx.updateFileContent(targetName, code);
      navigateToView(VIEWS.EDITOR);
    },
    [activeTab, navigateToView, openTabs, projectCtx],
  );

  const compilerOutputText =
    executionState.kind === EXECUTION_STATUS.COMPLETED
      ? `${executionState.result.stdout}\n${executionState.result.stderr}`.trim()
      : executionState.kind === EXECUTION_STATUS.FAILED
      ? executionState.error.message
      : '';

  return {
    auth,
    pyodide,
    projectCtx,
    activeView,
    files,
    openTabs,
    activeTab,
    setActiveTab,
    currentCode,
    currentLanguage,
    tabsState,
    executionState,
    compilerOutputText,
    monacoEditor,
    setMonacoEditor,
    zipInputRef,
    blueprintNodes,
    blueprintEdges,
    isCommandPaletteOpen,
    setIsCommandPaletteOpen,
    isDrawerOpen,
    setIsDrawerOpen,
    isCollabDrawerOpen,
    setIsCollabDrawerOpen,
    isLeftDockOpen,
    setIsLeftDockOpen,
    leftDockTab,
    setLeftDockTab,
    isDiffMode,
    setIsDiffMode,
    isProjectDrawerOpen,
    setIsProjectDrawerOpen,
    isAutoCorrectOpen,
    setIsAutoCorrectOpen,
    isProofAutomationOpen,
    setIsProofAutomationOpen,
    isFemevDrawerOpen,
    setIsFemevDrawerOpen,
    isBlueprintModalOpen,
    setIsBlueprintModalOpen,
    isSecretsOpen,
    setIsSecretsOpen,
    isMcpDrawerOpen,
    setIsMcpDrawerOpen,
    isMemoryDrawerOpen,
    setIsMemoryDrawerOpen,
    isDiscoveryModalOpen,
    setIsDiscoveryModalOpen,
    isNewProjectModalOpen,
    setIsNewProjectModalOpen,
    isCancellingPython,
    navigateToView,
    handleOpenTool,
    handleExecute,
    handleCancelPython,
    handleCloseTab,
    handleNewTab,
    handleReopenClosedTab,
    updateCurrentBuffer,
    applyCodeInEditor,
  };
}
