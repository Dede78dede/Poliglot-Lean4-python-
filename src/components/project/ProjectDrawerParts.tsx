/**
 * Helper builders and sub-components for `ProjectDrawer`.
 */

import React from 'react';
import {
  Download,
  Trash2,
  Calendar,
  Layers,
  Sparkles,
  Compass,
  ArrowRight,
  Pin,
} from 'lucide-react';
import type { Project, ProjectFile, ProjectType } from '../../types/projects';

export function buildDefaultProjectFiles(type: ProjectType): ProjectFile[] {
  if (type === 'lean4') {
    return [
      {
        path: 'lakefile.lean',
        content: 'import Lake\nopen Lake DSL\n\npackage «my_project»\n',
        language: 'lean4',
      },
      {
        path: 'Main.lean',
        content: 'def main : IO Unit :=\n  IO.println "Hello from multi-file Lean 4!"\n',
        language: 'lean4',
      },
    ];
  }
  return [
    {
      path: 'main.py',
      content: '#!/usr/bin/env python3\nimport sys\n\nprint("Hello from multi-file Python project!")\n',
      language: 'python',
    },
    {
      path: 'utils.py',
      content: 'def add(a, b):\n    return a + b\n',
      language: 'python',
    },
  ];
}

export function CreateProjectForm({
  nameInputRef,
  newProjectName,
  newProjectType,
  onChangeName,
  onChangeType,
  onCancel,
  onSubmit,
}: {
  readonly nameInputRef: React.RefObject<HTMLInputElement | null>;
  readonly newProjectName: string;
  readonly newProjectType: ProjectType;
  readonly onChangeName: (name: string) => void;
  readonly onChangeType: (type: ProjectType) => void;
  readonly onCancel: () => void;
  readonly onSubmit: (e: React.FormEvent) => void;
}): React.JSX.Element {
  return (
    <form
      onSubmit={onSubmit}
      className="p-4 rounded-lg bg-[#111827] border border-neutral-700 space-y-3"
    >
      <div className="text-xs font-semibold text-white">New Project Details</div>
      <div className="space-y-1">
        <label htmlFor="project-drawer-name" className="text-[11px] text-slate-400">
          Project Name
        </label>
        <input
          id="project-drawer-name"
          ref={nameInputRef}
          type="text"
          placeholder="My Formal Verification Library"
          value={newProjectName}
          onChange={(e) => onChangeName(e.target.value)}
          className="w-full px-3 py-1.5 rounded bg-neutral-900 border border-neutral-700 text-xs text-white"
        />
      </div>

      <div className="space-y-1">
        <div className="text-[11px] text-slate-400">Project Type</div>
        <div className="flex items-center gap-2 text-xs">
          {(['lean4', 'python', 'mixed'] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => onChangeType(t)}
              className={`flex-1 py-1.5 rounded capitalize font-medium transition-colors ${
                newProjectType === t
                  ? 'bg-blue-600 text-white'
                  : 'bg-neutral-800 text-slate-400 hover:text-slate-200'
              }`}
            >
              {t}
            </button>
          ))}
        </div>
      </div>

      <div className="flex items-center justify-end gap-2 pt-2">
        <button
          type="button"
          onClick={onCancel}
          className="px-3 py-1.5 rounded text-xs text-slate-400 hover:text-slate-200"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={!newProjectName.trim()}
          className="px-4 py-1.5 rounded bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium disabled:opacity-50"
        >
          Create Project
        </button>
      </div>
    </form>
  );
}

function ProjectTypeIcon({ type }: { readonly type: ProjectType }): React.JSX.Element {
  if (type === 'lean4') {
    return <Compass className="w-4 h-4 text-blue-400" />;
  }
  if (type === 'python') {
    return <Sparkles className="w-4 h-4 text-emerald-400" />;
  }
  return <Layers className="w-4 h-4 text-amber-400" />;
}

export function ProjectListItem({
  proj,
  isActive,
  isPendingDelete,
  onTogglePin,
  onExport,
  onRequestDelete,
  onCancelDelete,
  onConfirmDelete,
  onOpen,
}: {
  readonly proj: Project;
  readonly isActive: boolean;
  readonly isPendingDelete: boolean;
  readonly onTogglePin: () => void;
  readonly onExport: () => void;
  readonly onRequestDelete: () => void;
  readonly onCancelDelete: () => void;
  readonly onConfirmDelete: () => void;
  readonly onOpen: () => void;
}): React.JSX.Element {
  return (
    <div
      className={`flex items-center justify-between p-3.5 rounded-lg border transition-all ${
        isActive
          ? 'bg-[#161f33] border-blue-500/80'
          : 'bg-[#111827] border-neutral-800 hover:border-neutral-700'
      }`}
    >
      <div className="flex items-center gap-3 min-w-0">
        <div className="p-2 rounded bg-neutral-900 border border-neutral-800 shrink-0">
          <ProjectTypeIcon type={proj.type} />
        </div>

        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold text-white truncate">{proj.name}</span>
            {isActive && (
              <span className="text-[10px] px-1.5 py-0.2 rounded bg-blue-500/20 text-blue-400 font-mono">
                Active
              </span>
            )}
            {proj.isPinned && (
              <span
                title="Exempt from 72h server session eviction"
                className="text-[10px] px-1.5 py-0.2 rounded bg-amber-500/20 text-amber-300 font-mono flex items-center gap-1"
              >
                <Pin className="w-2.5 h-2.5 fill-current" />
                Pinned
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 text-[11px] text-slate-400 mt-0.5">
            <span className="capitalize">{proj.type}</span>
            <span>·</span>
            <span>{proj.files.length} files</span>
            <span>·</span>
            <span className="flex items-center gap-1 font-mono">
              <Calendar className="w-2.5 h-2.5" />
              {new Date(proj.updatedAt).toLocaleDateString()}
            </span>
          </div>
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={onTogglePin}
          title={
            proj.isPinned
              ? 'Unpin project (subject to 72h server TTL)'
              : 'Pin project (exempt from 72h server session cleanup & eviction)'
          }
          className={`p-1.5 rounded hover:bg-neutral-800 transition-colors ${
            proj.isPinned
              ? 'text-amber-400 hover:text-amber-300'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Pin className={`w-4 h-4 ${proj.isPinned ? 'fill-current' : ''}`} />
        </button>

        <button
          type="button"
          onClick={onExport}
          title="Download ZIP archive"
          className="p-1.5 rounded hover:bg-neutral-800 text-slate-400 hover:text-white transition-colors"
        >
          <Download className="w-4 h-4" />
        </button>

        {isPendingDelete ? (
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onConfirmDelete}
              className="px-2 py-1 rounded bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-medium"
            >
              Confirm
            </button>
            <button
              type="button"
              onClick={onCancelDelete}
              className="px-2 py-1 rounded bg-neutral-800 hover:bg-neutral-700 text-slate-300 text-[11px]"
            >
              Cancel
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={onRequestDelete}
            title={`Delete project "${proj.name}"`}
            className="p-1.5 rounded hover:bg-neutral-800 text-slate-400 hover:text-rose-400 transition-colors"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        )}

        {!isActive && (
          <button
            type="button"
            onClick={onOpen}
            className="flex items-center gap-1 px-3 py-1.5 rounded bg-neutral-800 hover:bg-blue-600 text-white text-xs font-medium transition-colors"
          >
            <span>Open</span>
            <ArrowRight className="w-3 h-3" />
          </button>
        )}
      </div>
    </div>
  );
}
