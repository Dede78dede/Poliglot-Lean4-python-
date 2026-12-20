import React, { useState, useEffect, useCallback, useRef } from 'react';
import { editorTabsStore } from '../services/shell/editor-tabs-store';
import { useStoreSelector } from '../services/stores/use-store-selector';
import { useProjectContext } from '../context/ProjectContext';
import {
  DEFAULT_FILE_NAMES,
  LANGUAGES,
  VIEWS,
  type ActiveView,
} from '../constants/navigation';

export const DEFAULT_WORKBENCH_FILES: Record<string, string> = {
  [DEFAULT_FILE_NAMES.LEAN_MAIN]: `-- Polyglot Code Studio: Dual-Runtime Lean 4 & Python 3.14\n\ntheorem add_comm_polyglot (n m : Nat) : n + m = m + n := by\n  omega\n`,
  [DEFAULT_FILE_NAMES.PYTHON_SCRATCH]: `# Polyglot Code Studio: Python 3.14 Symbolic Verification\n\ndef check_pythagorean(a: int, b: int, c: int) -> bool:\n    """Verify Pythagorean triple invariant."""\n    return a * a + b * b == c * c\n\nassert check_pythagorean(3, 4, 5) is True\nprint("Pythagorean contract holds!")\n`,
};

export interface UseWorkbenchBuffersOptions {
  readonly navigateToView: (view: ActiveView) => void;
}

export function useWorkbenchBuffers({ navigateToView }: UseWorkbenchBuffersOptions) {
  const projectCtx = useProjectContext();

  const [files, setFiles] = useState<Record<string, string>>(DEFAULT_WORKBENCH_FILES);
  const [openTabs, setOpenTabs] = useState<string[]>([
    DEFAULT_FILE_NAMES.LEAN_MAIN,
    DEFAULT_FILE_NAMES.PYTHON_SCRATCH,
  ]);
  const [activeTab, setActiveTab] = useState<string>(DEFAULT_FILE_NAMES.LEAN_MAIN);
  const [monacoEditor, setMonacoEditor] = useState<{ getModel?: () => unknown } | null>(null);

  const zipInputRef = useRef<HTMLInputElement | null>(null);
  const hasSeededProjectRef = useRef(false);
  const lastSyncedProjectFileRef = useRef<string | null>(DEFAULT_FILE_NAMES.LEAN_MAIN);

  const tabsState = useStoreSelector(editorTabsStore, (s) => s);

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
          content: DEFAULT_WORKBENCH_FILES[DEFAULT_FILE_NAMES.LEAN_MAIN] ?? '',
          language: 'lean4',
        },
        {
          path: DEFAULT_FILE_NAMES.PYTHON_SCRATCH,
          content: DEFAULT_WORKBENCH_FILES[DEFAULT_FILE_NAMES.PYTHON_SCRATCH] ?? '',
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

  const focusTab = useCallback(
    (filePath: string) => {
      lastSyncedProjectFileRef.current = filePath;
      setOpenTabs((prev) => (prev.includes(filePath) ? prev : [...prev, filePath]));
      setActiveTab(filePath);
      projectCtx.openFile(filePath);
      navigateToView(VIEWS.EDITOR);
    },
    [navigateToView, projectCtx],
  );

  const handleCloseTab = useCallback(
    (tabName: string, e: React.MouseEvent) => {
      e.stopPropagation();
      if (openTabs.length <= 1) return;
      editorTabsStore.pushClosedTab(tabName);
      const updated = openTabs.filter((t) => t !== tabName);
      setOpenTabs(updated);
      if (activeTab === tabName) {
        const nextActive = updated[updated.length - 1];
        if (nextActive !== undefined) {
          setActiveTab(nextActive);
        }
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

  return {
    projectCtx,
    files,
    openTabs,
    activeTab,
    setActiveTab,
    currentCode,
    currentLanguage,
    tabsState,
    monacoEditor,
    setMonacoEditor,
    zipInputRef,
    focusTab,
    handleCloseTab,
    handleNewTab,
    handleReopenClosedTab,
    updateCurrentBuffer,
    applyCodeInEditor,
  };
}
