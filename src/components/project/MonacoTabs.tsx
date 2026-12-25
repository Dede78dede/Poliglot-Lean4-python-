import React, { useState, useSyncExternalStore, useEffect, useCallback } from 'react';
import { X, FileCode, Plus, Circle, Columns2, Copy } from 'lucide-react';
import { useProjectContext } from '../../context/ProjectContext';
import { editorTabsStore } from '../../services/shell/editor-tabs-store';

export interface MonacoTabsProps {
  readonly onNewFileClick?: () => void;
  readonly onSplitToggle?: () => void;
}

interface TabContextMenuState {
  readonly path: string;
  readonly x: number;
  readonly y: number;
}

function isTabOrderSynced(openTabs: readonly string[], storedOrder: readonly string[]): boolean {
  return storedOrder.length === openTabs.length && openTabs.every((t) => storedOrder.includes(t));
}

function getFileIconColor(path: string): string {
  if (path.endsWith('.py')) return 'text-emerald-400';
  if (path.endsWith('.lean')) return 'text-blue-400';
  return 'text-slate-400';
}

function MonacoTabItem({
  path,
  index,
  isActive,
  isDirty,
  onDragStart,
  onDrop,
  onOpen,
  onClose,
  onContextMenu,
}: {
  readonly path: string;
  readonly index: number;
  readonly isActive: boolean;
  readonly isDirty: boolean;
  readonly onDragStart: (index: number, path: string, e: React.DragEvent) => void;
  readonly onDrop: (index: number, e: React.DragEvent) => void;
  readonly onOpen: (path: string) => void;
  readonly onClose: (path: string, e?: React.MouseEvent) => void;
  readonly onContextMenu: (menu: TabContextMenuState) => void;
}): React.JSX.Element {
  const fileName = path.split('/').pop() ?? path;

  return (
    <div
      role="tab"
      aria-selected={isActive}
      tabIndex={0}
      draggable
      onDragStart={(e) => onDragStart(index, path, e)}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => onDrop(index, e)}
      onClick={() => onOpen(path)}
      onAuxClick={(e) => {
        if (e.button === 1) {
          e.preventDefault();
          onClose(path);
        }
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        onContextMenu({ path, x: e.clientX, y: e.clientY });
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') onOpen(path);
        if (e.key === 'Delete' || (e.ctrlKey && e.key === 'w')) onClose(path);
      }}
      className={`group flex items-center gap-1.5 px-3 py-1.5 rounded-t border-t-2 text-xs font-mono transition-all cursor-pointer shrink-0 max-w-[220px] ${
        isActive
          ? 'bg-[#0d1117] border-blue-500 text-slate-100 font-medium'
          : 'bg-transparent border-transparent text-slate-400 hover:text-slate-200 hover:bg-neutral-900/60'
      }`}
    >
      <FileCode className={`w-3.5 h-3.5 shrink-0 ${getFileIconColor(path)}`} />
      <span className="truncate">{fileName}</span>
      {isDirty && <Circle className="w-2 h-2 fill-current text-blue-400 shrink-0" />}
      <button
        type="button"
        aria-label={`Close tab ${fileName}`}
        onClick={(e) => onClose(path, e)}
        className="p-0.5 rounded hover:bg-neutral-800 text-slate-400 hover:text-white transition-colors opacity-60 group-hover:opacity-100 shrink-0 ml-1"
      >
        <X className="w-3 h-3" />
      </button>
    </div>
  );
}

function MonacoTabContextMenu({
  menu,
  onCloseTab,
  onCloseOthers,
  onCloseToRight,
  onCloseSaved,
  onDismiss,
}: {
  readonly menu: TabContextMenuState;
  readonly onCloseTab: (path: string) => void;
  readonly onCloseOthers: (path: string) => void;
  readonly onCloseToRight: (path: string) => void;
  readonly onCloseSaved: () => void;
  readonly onDismiss: () => void;
}): React.JSX.Element {
  const runAndDismiss = (action: () => void) => () => {
    action();
    onDismiss();
  };

  return (
    <div
      role="menu"
      aria-label="Tab Options"
      style={{ top: `${menu.y}px`, left: `${menu.x}px` }}
      className="fixed z-50 min-w-[180px] bg-[#111827] border border-neutral-700 rounded-md shadow-2xl p-1 text-xs text-slate-200 font-sans"
    >
      <button
        type="button"
        role="menuitem"
        onClick={runAndDismiss(() => onCloseTab(menu.path))}
        className="flex items-center justify-between w-full px-2.5 py-1.5 rounded hover:bg-neutral-800 text-left transition-colors"
      >
        <span>Close</span>
        <span className="text-[10px] text-slate-500 font-mono">Ctrl+W</span>
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={runAndDismiss(() => onCloseOthers(menu.path))}
        className="flex items-center justify-between w-full px-2.5 py-1.5 rounded hover:bg-neutral-800 text-left transition-colors"
      >
        <span>Close Others</span>
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={runAndDismiss(() => onCloseToRight(menu.path))}
        className="flex items-center justify-between w-full px-2.5 py-1.5 rounded hover:bg-neutral-800 text-left transition-colors"
      >
        <span>Close to the Right</span>
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={runAndDismiss(onCloseSaved)}
        className="flex items-center justify-between w-full px-2.5 py-1.5 rounded hover:bg-neutral-800 text-left transition-colors"
      >
        <span>Close Saved</span>
      </button>
      <div className="my-1 border-t border-neutral-800" />
      <button
        type="button"
        role="menuitem"
        onClick={runAndDismiss(() => {
          void navigator.clipboard?.writeText(menu.path);
        })}
        className="flex items-center gap-2 w-full px-2.5 py-1.5 rounded hover:bg-neutral-800 text-left transition-colors"
      >
        <Copy className="w-3 h-3 text-slate-400" />
        <span>Copy Path</span>
      </button>
    </div>
  );
}

function useMonacoTabShortcuts(
  activeFilePath: string | null,
  openFile: (path: string) => void,
  closeTab: (path: string) => void
): void {
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 't' || e.key === 'T')) {
        e.preventDefault();
        const reopenPath = editorTabsStore.popClosedTab();
        if (reopenPath) openFile(reopenPath);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && (e.key === 'w' || e.key === 'W')) {
        const isEditable =
          document.activeElement instanceof HTMLInputElement ||
          document.activeElement instanceof HTMLTextAreaElement;
        if (activeFilePath && !isEditable) {
          e.preventDefault();
          editorTabsStore.pushClosedTab(activeFilePath);
          closeTab(activeFilePath);
        }
      }
    };
    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [activeFilePath, closeTab, openFile]);
}

function useTabBulkActions(
  openTabs: readonly string[],
  currentFiles: readonly { readonly path: string; readonly isDirty?: boolean }[] | undefined,
  closeTab: (path: string) => void
) {
  const closeAndRemember = useCallback(
    (path: string, e?: React.MouseEvent) => {
      e?.stopPropagation();
      editorTabsStore.pushClosedTab(path);
      closeTab(path);
    },
    [closeTab]
  );

  const closeOthers = useCallback(
    (targetPath: string) => {
      for (const tab of openTabs) {
        if (tab !== targetPath) closeAndRemember(tab);
      }
    },
    [closeAndRemember, openTabs]
  );

  const closeToRight = useCallback(
    (targetPath: string) => {
      const idx = openTabs.indexOf(targetPath);
      if (idx === -1) return;
      for (const tab of openTabs.slice(idx + 1)) {
        closeAndRemember(tab);
      }
    },
    [closeAndRemember, openTabs]
  );

  const closeSaved = useCallback(() => {
    if (!currentFiles) return;
    for (const tab of openTabs) {
      const file = currentFiles.find((f) => f.path === tab);
      if (file && !file.isDirty) closeAndRemember(tab);
    }
  }, [closeAndRemember, currentFiles, openTabs]);

  return { closeAndRemember, closeOthers, closeToRight, closeSaved };
}

export function MonacoTabs({
  onNewFileClick,
  onSplitToggle,
}: MonacoTabsProps): React.JSX.Element | null {
  const { currentProject, openTabs, activeFilePath, openFile, closeTab } = useProjectContext();
  const tabsSnapshot = useSyncExternalStore(
    editorTabsStore.subscribe,
    editorTabsStore.getSnapshot
  );

  const [draggedIndex, setDraggedIndex] = useState<number | null>(null);
  const [contextMenuTab, setContextMenuTab] = useState<TabContextMenuState | null>(null);

  useEffect(() => {
    if (openTabs.length > 0 && !isTabOrderSynced(openTabs, tabsSnapshot.tabOrder)) {
      editorTabsStore.setTabOrder(openTabs);
    }
  }, [openTabs, tabsSnapshot.tabOrder]);

  useMonacoTabShortcuts(activeFilePath, openFile, closeTab);

  useEffect(() => {
    if (!contextMenuTab) return;
    const handleOutside = () => setContextMenuTab(null);
    window.addEventListener('click', handleOutside);
    window.addEventListener('contextmenu', handleOutside);
    return () => {
      window.removeEventListener('click', handleOutside);
      window.removeEventListener('contextmenu', handleOutside);
    };
  }, [contextMenuTab]);

  const { closeAndRemember, closeOthers, closeToRight, closeSaved } = useTabBulkActions(
    openTabs,
    currentProject?.files,
    closeTab
  );

  if (!currentProject || openTabs.length === 0) {
    return null;
  }

  const effectiveTabs = isTabOrderSynced(openTabs, tabsSnapshot.tabOrder)
    ? tabsSnapshot.tabOrder
    : openTabs;

  return (
    <div
      role="tablist"
      aria-label="Open editor files"
      className="flex items-center justify-between bg-[#090d15] border-b border-neutral-800 text-xs select-none shrink-0 h-9 px-1"
    >
      <div className="flex items-center gap-0.5 overflow-x-auto no-scrollbar flex-1 min-w-0">
        {effectiveTabs.map((path, index) => {
          const file = currentProject.files.find((f) => f.path === path);
          return (
            <MonacoTabItem
              key={path}
              path={path}
              index={index}
              isActive={activeFilePath === path}
              isDirty={Boolean(file?.isDirty)}
              onDragStart={(idx, tabPath, e) => {
                setDraggedIndex(idx);
                e.dataTransfer.setData('text/plain', tabPath);
              }}
              onDrop={(idx, e) => {
                e.preventDefault();
                if (draggedIndex !== null && draggedIndex !== idx) {
                  editorTabsStore.moveTab(draggedIndex, idx);
                }
                setDraggedIndex(null);
              }}
              onOpen={openFile}
              onClose={closeAndRemember}
              onContextMenu={setContextMenuTab}
            />
          );
        })}

        {onNewFileClick && (
          <button
            type="button"
            onClick={onNewFileClick}
            title="Create new file"
            aria-label="Create new file"
            className="p-1 rounded text-slate-400 hover:text-slate-200 hover:bg-neutral-900 transition-colors ml-1 shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      <div className="flex items-center gap-1 pl-2 border-l border-neutral-850 shrink-0">
        <button
          type="button"
          onClick={() => {
            editorTabsStore.toggleSplit(activeFilePath);
            onSplitToggle?.();
          }}
          title={tabsSnapshot.splitMode === 'none' ? 'Split Editor Right (Ctrl+\\)' : 'Close Editor Split'}
          aria-label="Split Editor View"
          className={`p-1 rounded transition-colors ${
            tabsSnapshot.splitMode !== 'none'
              ? 'bg-blue-600/30 text-blue-300'
              : 'text-slate-400 hover:text-white hover:bg-neutral-800'
          }`}
        >
          <Columns2 className="w-3.5 h-3.5" />
        </button>
      </div>

      {contextMenuTab && (
        <MonacoTabContextMenu
          menu={contextMenuTab}
          onCloseTab={closeAndRemember}
          onCloseOthers={closeOthers}
          onCloseToRight={closeToRight}
          onCloseSaved={closeSaved}
          onDismiss={() => setContextMenuTab(null)}
        />
      )}
    </div>
  );
}
