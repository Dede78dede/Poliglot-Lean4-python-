import React from 'react';
import { Plus, Edit2, Eye, Archive, Trash2 } from 'lucide-react';

export interface ExplorerContextMenuState {
  readonly x: number;
  readonly y: number;
  readonly targetPath?: string;
  readonly isDirectory?: boolean;
}

export interface FileExplorerContextMenuProps {
  readonly menu: ExplorerContextMenuState;
  readonly onNewFile: () => void;
  readonly onRename: (targetPath: string) => void;
  readonly onPreview: (targetPath: string) => void;
  readonly onCreateZip: () => void;
  readonly onDeleteSelected: () => void;
}

export function FileExplorerContextMenu({
  menu,
  onNewFile,
  onRename,
  onPreview,
  onCreateZip,
  onDeleteSelected,
}: FileExplorerContextMenuProps): React.JSX.Element {
  return (
    <div
      role="menu"
      aria-label="Explorer Context Menu"
      style={{ top: `${menu.y}px`, left: `${menu.x}px` }}
      className="fixed z-50 min-w-[190px] bg-[#111827] border border-neutral-700 rounded-md shadow-2xl p-1 text-xs text-slate-200 font-sans"
    >
      <button
        type="button"
        role="menuitem"
        onClick={onNewFile}
        className="flex items-center gap-2 w-full px-2.5 py-1.5 rounded hover:bg-neutral-800 text-left transition-colors"
      >
        <Plus className="w-3.5 h-3.5 text-blue-400" />
        <span>New File</span>
      </button>

      {menu.targetPath && (
        <>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              if (menu.targetPath) onRename(menu.targetPath);
            }}
            className="flex items-center justify-between w-full px-2.5 py-1.5 rounded hover:bg-neutral-800 text-left transition-colors"
          >
            <div className="flex items-center gap-2">
              <Edit2 className="w-3.5 h-3.5 text-slate-400" />
              <span>Rename</span>
            </div>
            <span className="text-[10px] text-slate-500 font-mono">F2</span>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              if (menu.targetPath) onPreview(menu.targetPath);
            }}
            className="flex items-center gap-2 w-full px-2.5 py-1.5 rounded hover:bg-neutral-800 text-left transition-colors"
          >
            <Eye className="w-3.5 h-3.5 text-slate-400" />
            <span>Preview</span>
          </button>

          <div className="my-1 border-t border-neutral-800" />

          <button
            type="button"
            role="menuitem"
            onClick={onCreateZip}
            className="flex items-center gap-2 w-full px-2.5 py-1.5 rounded hover:bg-neutral-800 text-left transition-colors"
          >
            <Archive className="w-3.5 h-3.5 text-amber-400" />
            <span>Create ZIP Archive</span>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={onDeleteSelected}
            className="flex items-center justify-between w-full px-2.5 py-1.5 rounded hover:bg-rose-950 text-rose-300 text-left transition-colors"
          >
            <div className="flex items-center gap-2">
              <Trash2 className="w-3.5 h-3.5" />
              <span>Delete (Move to Trash)</span>
            </div>
            <span className="text-[10px] font-mono">Del</span>
          </button>
        </>
      )}
    </div>
  );
}
