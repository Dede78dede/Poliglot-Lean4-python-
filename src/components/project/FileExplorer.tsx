import React, { useState, useSyncExternalStore, useEffect, useRef } from 'react';
import { Plus, Upload, Layers, Archive } from 'lucide-react';
import { useProjectContext } from '../../context/ProjectContext';
import { sidePanelStore, type ExplorerViewMode } from '../../services/shell/side-panel-store';
import { trashService } from '../../services/files/trash-service';
import { archiveService, type ArchivePreviewResult } from '../../services/files/archive-service';
import { TrashView } from './TrashView';
import { ArchiveDialog } from './ArchiveDialog';
import { FilePreview } from './FilePreview';
import { FileTreeNodes, renderExplorerFileIcon } from './explorer/FileTreeNodes';
import {
  FileExplorerContextMenu,
  type ExplorerContextMenuState,
} from './explorer/FileExplorerContextMenu';

export interface FileExplorerProps {
  readonly onImportZipClick?: () => void;
}

export function FileExplorer({ onImportZipClick }: FileExplorerProps): React.JSX.Element {
  const {
    currentProject,
    activeFilePath,
    fileTree,
    openFile,
    createFile,
    deleteFile,
  } = useProjectContext();

  const sidePanelSnapshot = useSyncExternalStore(
    sidePanelStore.subscribe,
    sidePanelStore.getSnapshot,
  );
  const viewMode = (sidePanelSnapshot.viewModes['explorer'] ?? 'tree') as ExplorerViewMode;

  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({});
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const [lastSelectedPath, setLastSelectedPath] = useState<string | null>(null);

  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState<string>('');
  const [renameError, setRenameError] = useState<string | null>(null);

  const [isCreatingFile, setIsCreatingFile] = useState(false);
  const [newFileName, setNewFileName] = useState('');

  const [draggedPaths, setDraggedPaths] = useState<string[]>([]);
  const [dropTargetFolder, setDropTargetFolder] = useState<string | null>(null);

  const [contextMenu, setContextMenu] = useState<ExplorerContextMenuState | null>(null);

  const [archiveModalData, setArchiveModalData] = useState<{
    fileName: string;
    preview: ArchivePreviewResult | null;
    rawBytes?: Uint8Array;
  } | null>(null);
  const [previewingFile, setPreviewingFile] = useState<{ path: string; content: string } | null>(null);
  const [pendingDeleteTargets, setPendingDeleteTargets] = useState<string[] | null>(null);
  const [explorerError, setExplorerError] = useState<string | null>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const newFileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (renamingPath) {
      renameInputRef.current?.focus();
    }
  }, [renamingPath]);

  useEffect(() => {
    if (isCreatingFile) {
      newFileInputRef.current?.focus();
    }
  }, [isCreatingFile]);

  useEffect(() => {
    if (!contextMenu) return;
    const handleOutside = () => setContextMenu(null);
    window.addEventListener('click', handleOutside);
    window.addEventListener('contextmenu', handleOutside);
    return () => {
      window.removeEventListener('click', handleOutside);
      window.removeEventListener('contextmenu', handleOutside);
    };
  }, [contextMenu]);

  const toggleFolder = (path: string) => {
    setExpandedFolders((prev) => ({ ...prev, [path]: !prev[path] }));
  };

  const handleItemSelect = (path: string, e: React.MouseEvent) => {
    if (e.shiftKey && lastSelectedPath && currentProject) {
      const allPaths = currentProject.files.map((f) => f.path);
      const startIdx = allPaths.indexOf(lastSelectedPath);
      const endIdx = allPaths.indexOf(path);
      if (startIdx !== -1 && endIdx !== -1) {
        const [low, high] = startIdx < endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
        const range = allPaths.slice(low, high + 1);
        setSelectedPaths(new Set([...selectedPaths, ...range]));
      }
    } else if (e.ctrlKey || e.metaKey) {
      const next = new Set(selectedPaths);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      setSelectedPaths(next);
      setLastSelectedPath(path);
    } else {
      setSelectedPaths(new Set([path]));
      setLastSelectedPath(path);
    }
  };

  const handleSoftDelete = async (path: string) => {
    const file = currentProject?.files.find((f) => f.path === path);
    const content = file?.content ?? '';
    trashService.moveToTrash(path, content);
    await deleteFile(path);
  };

  const handleDeleteSelected = () => {
    const targets = selectedPaths.size > 0 ? Array.from(selectedPaths) : (lastSelectedPath ? [lastSelectedPath] : []);
    if (targets.length === 0) return;
    setPendingDeleteTargets(targets);
  };

  const handleConfirmDeleteSelected = async () => {
    if (!pendingDeleteTargets) return;
    for (const p of pendingDeleteTargets) {
      await handleSoftDelete(p);
    }
    setPendingDeleteTargets(null);
    setSelectedPaths(new Set());
    setLastSelectedPath(null);
  };

  const handleRenameSubmit = async (oldPath: string) => {
    const trimmed = renameValue.trim();
    if (!trimmed || trimmed === oldPath.split('/').pop()) {
      setRenamingPath(null);
      setRenameError(null);
      return;
    }

    if (trimmed.includes('/') || trimmed.includes('\\')) {
      setRenameError('File name cannot contain slashes');
      return;
    }

    const segments = oldPath.split('/');
    segments[segments.length - 1] = trimmed;
    const newPath = segments.join('/');

    if (currentProject?.files.some((f) => f.path === newPath)) {
      setRenameError('File with this name already exists');
      return;
    }

    const file = currentProject?.files.find((f) => f.path === oldPath);
    const content = file?.content ?? '';

    await createFile(newPath, content);
    await deleteFile(oldPath);
    setRenamingPath(null);
    setRenameError(null);
    openFile(newPath);
  };

  const handleCreateZip = () => {
    if (!currentProject || currentProject.files.length === 0) return;
    const targets =
      selectedPaths.size > 0
        ? currentProject.files.filter((f) => selectedPaths.has(f.path))
        : currentProject.files;

    try {
      const bytes = archiveService.createArchive(targets);
      const blobBytes = new Uint8Array(bytes.byteLength);
      blobBytes.set(bytes);
      const blob = new Blob([blobBytes], { type: 'application/zip' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${currentProject.name || 'project'}_archive.zip`;
      a.click();
      URL.revokeObjectURL(url);
      setExplorerError(null);
    } catch (err) {
      setExplorerError(err instanceof Error ? err.message : 'Failed to create archive');
    }
  };

  const handleDropOnFolder = async (destFolder: string) => {
    if (draggedPaths.length === 0 || !currentProject) return;
    for (const p of draggedPaths) {
      const fileName = p.split('/').pop();
      if (!fileName) continue;
      const newPath = destFolder ? `${destFolder}/${fileName}` : fileName;
      if (newPath === p) continue;

      const file = currentProject.files.find((f) => f.path === p);
      if (file) {
        await createFile(newPath, file.content);
        await deleteFile(p);
      }
    }
    setDraggedPaths([]);
    setDropTargetFolder(null);
  };

  const handlePreviewByPath = (path: string) => {
    const f = currentProject?.files.find((file) => file.path === path);
    if (f) setPreviewingFile({ path: f.path, content: f.content });
  };

  if (viewMode === 'trash') {
    return <TrashView />;
  }

  return (
    <aside
      aria-label="File Explorer"
      className="flex flex-col h-full bg-[#090d15] text-slate-300 select-none overflow-hidden w-full font-sans"
    >
      <div className="flex items-center justify-between px-3 py-2 border-b border-neutral-800 bg-[#06090e] text-xs font-semibold shrink-0">
        <div className="flex items-center gap-1.5 text-slate-200 truncate">
          <Layers className="w-3.5 h-3.5 text-blue-400 shrink-0" />
          <span className="truncate max-w-[130px]">
            {currentProject?.name ?? 'Workspace'}
          </span>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            title="Create new file"
            aria-label="Create new file"
            onClick={() => setIsCreatingFile(true)}
            className="p-1 rounded text-slate-400 hover:text-slate-100 hover:bg-neutral-800 transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            title="Create ZIP Archive"
            aria-label="Create ZIP Archive"
            onClick={handleCreateZip}
            className="p-1 rounded text-slate-400 hover:text-slate-100 hover:bg-neutral-800 transition-colors"
          >
            <Archive className="w-3.5 h-3.5" />
          </button>
          {onImportZipClick && (
            <button
              type="button"
              title="Import ZIP Project"
              aria-label="Import ZIP Project"
              onClick={onImportZipClick}
              className="p-1 rounded text-slate-400 hover:text-slate-100 hover:bg-neutral-800 transition-colors"
            >
              <Upload className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {explorerError && (
        <div
          role="alert"
          className="px-3 py-1.5 bg-rose-950/60 border-b border-rose-800 text-[11px] text-rose-200 flex items-center justify-between gap-2 shrink-0"
        >
          <span className="truncate">{explorerError}</span>
          <button
            type="button"
            onClick={() => setExplorerError(null)}
            className="text-rose-300 hover:text-white shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {pendingDeleteTargets && (
        <div className="px-3 py-2 bg-amber-950/50 border-b border-amber-800 text-[11px] text-amber-100 flex items-center justify-between gap-2 shrink-0">
          <span>
            Move {pendingDeleteTargets.length} item{pendingDeleteTargets.length === 1 ? '' : 's'} to trash?
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => void handleConfirmDeleteSelected()}
              className="px-2 py-0.5 rounded bg-rose-600 hover:bg-rose-500 text-white font-medium"
            >
              Confirm
            </button>
            <button
              type="button"
              onClick={() => setPendingDeleteTargets(null)}
              className="px-2 py-0.5 rounded bg-neutral-800 hover:bg-neutral-700 text-slate-200"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {isCreatingFile && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (newFileName.trim()) {
              void createFile(newFileName.trim());
              setNewFileName('');
              setIsCreatingFile(false);
            }
          }}
          className="p-2 border-b border-neutral-800 bg-neutral-900/60"
        >
          <input
            ref={newFileInputRef}
            type="text"
            placeholder="src/main.py or Proof.lean"
            value={newFileName}
            onChange={(e) => setNewFileName(e.target.value)}
            onBlur={() => {
              if (!newFileName.trim()) setIsCreatingFile(false);
            }}
            className="w-full px-2 py-1 rounded bg-black/60 border border-neutral-700 text-xs font-mono text-slate-100 placeholder-slate-500 focus:outline-hidden focus:border-blue-500"
          />
        </form>
      )}

      <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
        {viewMode === 'changes' ? (
          <div className="space-y-1">
            <div className="px-2 py-1 text-[11px] font-mono text-slate-500 uppercase tracking-wider">
              Modified Files
            </div>
            {currentProject?.files.filter((f) => f.isDirty).length === 0 ? (
              <div className="p-4 text-center text-xs text-slate-500">
                No uncommitted changes in workspace
              </div>
            ) : (
              currentProject?.files
                .filter((f) => f.isDirty)
                .map((file) => (
                  <button
                    key={file.path}
                    type="button"
                    onClick={() => openFile(file.path)}
                    className="flex items-center justify-between w-full px-2 py-1.5 rounded hover:bg-neutral-800/60 text-left font-mono text-xs transition-colors"
                  >
                    <div className="flex items-center gap-1.5 truncate">
                      {renderExplorerFileIcon(file.path)}
                      <span className="truncate text-slate-200">{file.path}</span>
                    </div>
                    <span className="text-[10px] text-amber-400 font-bold">M</span>
                  </button>
                ))
            )}
          </div>
        ) : viewMode === 'list' ? (
          <div className="space-y-0.5">
            {currentProject?.files.map((file) => (
              <button
                key={file.path}
                type="button"
                onClick={(e) => {
                  handleItemSelect(file.path, e);
                  openFile(file.path);
                }}
                className={`flex items-center justify-between w-full px-2 py-1 rounded hover:bg-neutral-800/60 text-left font-mono text-xs transition-colors ${
                  selectedPaths.has(file.path) ? 'bg-[#1e293b] text-blue-200' : 'text-slate-300'
                }`}
              >
                <div className="flex items-center gap-1.5 truncate">
                  {renderExplorerFileIcon(file.path)}
                  <span className="truncate">{file.path}</span>
                </div>
              </button>
            ))}
          </div>
        ) : fileTree.length === 0 ? (
          <div className="p-4 text-center text-xs text-slate-500 leading-relaxed font-sans">
            No files in workspace. Click <span className="text-blue-400">+</span> or import a ZIP archive.
          </div>
        ) : (
          <FileTreeNodes
            nodes={fileTree}
            expandedFolders={expandedFolders}
            selectedPaths={selectedPaths}
            activeFilePath={activeFilePath}
            renamingPath={renamingPath}
            renameValue={renameValue}
            renameError={renameError}
            dropTargetFolder={dropTargetFolder}
            renameInputRef={renameInputRef}
            onToggleFolder={toggleFolder}
            onSetDropTarget={setDropTargetFolder}
            onDropOnFolder={(dest) => void handleDropOnFolder(dest)}
            onContextMenu={(x, y, targetPath, isDirectory) => {
              if (!isDirectory && !selectedPaths.has(targetPath)) {
                setSelectedPaths(new Set([targetPath]));
                setLastSelectedPath(targetPath);
              }
              setContextMenu({ x, y, targetPath, isDirectory });
            }}
            onDragStartFile={(path) => {
              const targets = selectedPaths.has(path) ? Array.from(selectedPaths) : [path];
              setDraggedPaths(targets);
            }}
            onClickFile={(path, e) => {
              handleItemSelect(path, e);
              if (!e.ctrlKey && !e.metaKey && !e.shiftKey) {
                openFile(path);
              }
            }}
            onStartRename={(path, name) => {
              setRenamingPath(path);
              setRenameValue(name);
            }}
            onRenameValueChange={setRenameValue}
            onRenameSubmit={(path) => void handleRenameSubmit(path)}
            onRenameCancel={() => setRenamingPath(null)}
            onOpenFile={openFile}
            onPreviewFile={handlePreviewByPath}
            onSoftDelete={(path) => void handleSoftDelete(path)}
          />
        )}
      </div>

      {contextMenu && (
        <FileExplorerContextMenu
          menu={contextMenu}
          onNewFile={() => {
            setIsCreatingFile(true);
            setContextMenu(null);
          }}
          onRename={(target) => {
            const fileName = target.split('/').pop() ?? target;
            setRenamingPath(target);
            setRenameValue(fileName);
            setContextMenu(null);
          }}
          onPreview={(target) => {
            handlePreviewByPath(target);
            setContextMenu(null);
          }}
          onCreateZip={() => {
            handleCreateZip();
            setContextMenu(null);
          }}
          onDeleteSelected={() => {
            handleDeleteSelected();
            setContextMenu(null);
          }}
        />
      )}

      {archiveModalData && (
        <ArchiveDialog
          isOpen={Boolean(archiveModalData)}
          fileName={archiveModalData.fileName}
          preview={archiveModalData.preview}
          onExtract={() => {
            if (archiveModalData.rawBytes) {
              const res = archiveService.extractArchive(archiveModalData.rawBytes);
              for (const f of res.files) {
                void createFile(f.path, f.content);
              }
            }
            setArchiveModalData(null);
          }}
          onClose={() => setArchiveModalData(null)}
        />
      )}

      {previewingFile && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-2xl h-[70vh] rounded-lg overflow-hidden shadow-2xl border border-neutral-700">
            <FilePreview
              path={previewingFile.path}
              content={previewingFile.content}
              onClose={() => setPreviewingFile(null)}
            />
          </div>
        </div>
      )}
    </aside>
  );
}
