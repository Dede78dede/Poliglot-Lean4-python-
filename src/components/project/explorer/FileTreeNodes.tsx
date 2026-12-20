import React from 'react';
import {
  Folder,
  FolderOpen,
  FileCode,
  FileText,
  FileJson,
  ChevronRight,
  ChevronDown,
  Archive,
  Eye,
  Trash2,
} from 'lucide-react';
import type { TreeNode } from '../../../services/vfs';

export function renderExplorerFileIcon(path: string): React.JSX.Element {
  if (path.endsWith('.py')) return <FileCode className="w-3.5 h-3.5 text-emerald-400 shrink-0" />;
  if (path.endsWith('.lean')) return <FileCode className="w-3.5 h-3.5 text-blue-400 shrink-0" />;
  if (path.endsWith('.json')) return <FileJson className="w-3.5 h-3.5 text-amber-400 shrink-0" />;
  if (path.endsWith('.zip')) return <Archive className="w-3.5 h-3.5 text-amber-300 shrink-0" />;
  return <FileText className="w-3.5 h-3.5 text-slate-400 shrink-0" />;
}

export interface FileTreeNodesProps {
  readonly nodes: readonly TreeNode[];
  readonly depth?: number;
  readonly expandedFolders: Record<string, boolean>;
  readonly selectedPaths: ReadonlySet<string>;
  readonly activeFilePath: string | null;
  readonly renamingPath: string | null;
  readonly renameValue: string;
  readonly renameError: string | null;
  readonly dropTargetFolder: string | null;
  readonly renameInputRef: React.RefObject<HTMLInputElement | null>;
  readonly onToggleFolder: (path: string) => void;
  readonly onSetDropTarget: (path: string | null) => void;
  readonly onDropOnFolder: (destFolder: string) => void;
  readonly onContextMenu: (x: number, y: number, targetPath: string, isDirectory: boolean) => void;
  readonly onDragStartFile: (path: string) => void;
  readonly onClickFile: (path: string, e: React.MouseEvent) => void;
  readonly onStartRename: (path: string, name: string) => void;
  readonly onRenameValueChange: (val: string) => void;
  readonly onRenameSubmit: (path: string) => void;
  readonly onRenameCancel: () => void;
  readonly onOpenFile: (path: string) => void;
  readonly onPreviewFile: (path: string) => void;
  readonly onSoftDelete: (path: string) => void;
}

export function FileTreeNodes({
  nodes,
  depth = 0,
  expandedFolders,
  selectedPaths,
  activeFilePath,
  renamingPath,
  renameValue,
  renameError,
  dropTargetFolder,
  renameInputRef,
  onToggleFolder,
  onSetDropTarget,
  onDropOnFolder,
  onContextMenu,
  onDragStartFile,
  onClickFile,
  onStartRename,
  onRenameValueChange,
  onRenameSubmit,
  onRenameCancel,
  onOpenFile,
  onPreviewFile,
  onSoftDelete,
}: FileTreeNodesProps): React.JSX.Element {
  return (
    <>
      {nodes.map((node) => {
        const isExpanded = expandedFolders[node.path] ?? true;
        const isSelected = selectedPaths.has(node.path);
        const isActive = activeFilePath === node.path;
        const isRenaming = renamingPath === node.path;
        const isDropTarget = dropTargetFolder === node.path;

        if (node.isDirectory) {
          return (
            <div
              key={node.path}
              className="select-none"
              onDragOver={(e) => {
                e.preventDefault();
                onSetDropTarget(node.path);
              }}
              onDragLeave={() => {
                if (dropTargetFolder === node.path) onSetDropTarget(null);
              }}
              onDrop={(e) => {
                e.preventDefault();
                onDropOnFolder(node.path);
              }}
            >
              <div
                role="button"
                tabIndex={0}
                onClick={() => onToggleFolder(node.path)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onToggleFolder(node.path);
                  }
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  onContextMenu(e.clientX, e.clientY, node.path, true);
                }}
                style={{ paddingLeft: `${depth * 12 + 8}px` }}
                className={`flex items-center gap-1.5 py-1 pr-2 rounded text-xs transition-colors cursor-pointer ${
                  isDropTarget
                    ? 'bg-blue-600/30 text-blue-200 border border-blue-500'
                    : 'text-slate-300 hover:bg-neutral-800/60 hover:text-white'
                }`}
              >
                {isExpanded ? (
                  <ChevronDown className="w-3 h-3 text-slate-500 shrink-0" />
                ) : (
                  <ChevronRight className="w-3 h-3 text-slate-500 shrink-0" />
                )}
                {isExpanded ? (
                  <FolderOpen className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                ) : (
                  <Folder className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                )}
                <span className="truncate">{node.name}</span>
              </div>
              {isExpanded && node.children && (
                <div>
                  <FileTreeNodes
                    nodes={node.children}
                    depth={depth + 1}
                    expandedFolders={expandedFolders}
                    selectedPaths={selectedPaths}
                    activeFilePath={activeFilePath}
                    renamingPath={renamingPath}
                    renameValue={renameValue}
                    renameError={renameError}
                    dropTargetFolder={dropTargetFolder}
                    renameInputRef={renameInputRef}
                    onToggleFolder={onToggleFolder}
                    onSetDropTarget={onSetDropTarget}
                    onDropOnFolder={onDropOnFolder}
                    onContextMenu={onContextMenu}
                    onDragStartFile={onDragStartFile}
                    onClickFile={onClickFile}
                    onStartRename={onStartRename}
                    onRenameValueChange={onRenameValueChange}
                    onRenameSubmit={onRenameSubmit}
                    onRenameCancel={onRenameCancel}
                    onOpenFile={onOpenFile}
                    onPreviewFile={onPreviewFile}
                    onSoftDelete={onSoftDelete}
                  />
                </div>
              )}
            </div>
          );
        }

        return (
          <div
            key={node.path}
            role="button"
            tabIndex={0}
            draggable
            onDragStart={(e) => {
              onDragStartFile(node.path);
              e.dataTransfer.setData('text/plain', node.path);
            }}
            onClick={(e) => onClickFile(node.path, e)}
            onDoubleClick={() => onStartRename(node.path, node.name)}
            onContextMenu={(e) => {
              e.preventDefault();
              onContextMenu(e.clientX, e.clientY, node.path, false);
            }}
            onKeyDown={(e) => {
              if (e.key === 'F2') onStartRename(node.path, node.name);
              else if (e.key === 'Delete') onSoftDelete(node.path);
              else if (e.key === 'Enter') onOpenFile(node.path);
            }}
            style={{ paddingLeft: `${depth * 12 + 18}px` }}
            className={`group flex items-center justify-between py-1 pr-2 rounded text-xs cursor-pointer font-mono transition-colors ${
              isSelected
                ? 'bg-[#1e293b] text-blue-200 font-semibold'
                : isActive
                  ? 'bg-[#0f172a] text-blue-300'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-neutral-800/40'
            }`}
          >
            {isRenaming ? (
              <div className="flex-1 mr-1">
                <input
                  ref={renameInputRef}
                  type="text"
                  value={renameValue}
                  onChange={(e) => onRenameValueChange(e.target.value)}
                  onBlur={() => onRenameSubmit(node.path)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') onRenameSubmit(node.path);
                    if (e.key === 'Escape') onRenameCancel();
                  }}
                  className="w-full px-1.5 py-0.5 rounded bg-black border border-blue-500 text-xs font-mono text-white focus:outline-none"
                />
                {renameError && <div className="text-[10px] text-rose-400 mt-0.5">{renameError}</div>}
              </div>
            ) : (
              <div className="flex items-center gap-1.5 truncate flex-1 min-w-0">
                {renderExplorerFileIcon(node.path)}
                <span className="truncate">{node.name}</span>
              </div>
            )}

            <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
              <button
                type="button"
                title="Preview file"
                onClick={(e) => {
                  e.stopPropagation();
                  onPreviewFile(node.path);
                }}
                className="p-0.5 rounded text-slate-500 hover:text-blue-300"
              >
                <Eye className="w-3 h-3" />
              </button>
              <button
                type="button"
                title={`Delete ${node.name}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onSoftDelete(node.path);
                }}
                className="p-0.5 rounded text-slate-500 hover:text-rose-400"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </div>
          </div>
        );
      })}
    </>
  );
}
