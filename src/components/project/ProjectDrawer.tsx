import React, { useState, useEffect, useRef } from 'react';
import { Folder, X, Plus } from 'lucide-react';
import type { Project, ProjectType } from '../../types/projects';
import { projectRepository } from '../../services/project-repository';
import { useProjectContext } from '../../context/ProjectContext';
import {
  buildDefaultProjectFiles,
  CreateProjectForm,
  ProjectListItem,
} from './ProjectDrawerParts';

export interface ProjectDrawerProps {
  readonly isOpen: boolean;
  readonly onClose: () => void;
  readonly onOpenZipDialog: () => void;
}

export function ProjectDrawer({
  isOpen,
  onClose,
  onOpenZipDialog,
}: ProjectDrawerProps): React.JSX.Element | null {
  const { currentProject, loadProject, togglePinProject } = useProjectContext();
  const [projects, setProjects] = useState<Project[]>([]);
  const [isCreating, setIsCreating] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const [newProjectType, setNewProjectType] = useState<ProjectType>('lean4');
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);

  const refreshList = async () => {
    setProjects(await projectRepository.listProjects());
  };

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    void projectRepository.listProjects().then((list) => {
      if (active) setProjects(list);
    });
    return () => {
      active = false;
    };
  }, [isOpen]);

  useEffect(() => {
    if (isCreating) {
      nameInputRef.current?.focus();
    }
  }, [isCreating]);

  if (!isOpen) return null;

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newProjectName.trim()) return;

    const nowIso = new Date().toISOString();
    const newProj: Project = {
      id: crypto.randomUUID(),
      name: newProjectName.trim(),
      type: newProjectType,
      files: buildDefaultProjectFiles(newProjectType),
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    await projectRepository.saveProject(newProj);
    await loadProject(newProj);
    setIsCreating(false);
    setNewProjectName('');
    onClose();
  };

  const handleExport = (proj: Project) => {
    const blob = projectRepository.exportProjectAsZip(proj);
    projectRepository.triggerDownload(blob, `${proj.name.toLowerCase().replace(/\s+/g, '_')}.zip`);
  };

  const handleDeleteConfirm = async (id: string) => {
    await projectRepository.deleteProject(id);
    setPendingDeleteId(null);
    void refreshList();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="projects-drawer-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-xs select-none"
    >
      <div className="relative flex flex-col w-full max-w-2xl max-h-[85vh] bg-[#0d131f] border border-neutral-800 rounded-xl shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-neutral-800 bg-[#090d15]">
          <div className="flex items-center gap-2">
            <Folder className="w-5 h-5 text-blue-400" />
            <h2 id="projects-drawer-title" className="text-base font-semibold text-white">
              Project Repository
            </h2>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onOpenZipDialog}
              className="flex items-center gap-1.5 px-3 py-1 rounded bg-neutral-800 hover:bg-neutral-700 text-xs font-medium text-slate-200 transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Import ZIP</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-neutral-800 transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          {!isCreating ? (
            <button
              type="button"
              onClick={() => setIsCreating(true)}
              className="flex items-center justify-center gap-2 w-full py-2.5 rounded-lg border border-dashed border-neutral-700 hover:border-blue-500 text-xs text-slate-300 hover:text-white hover:bg-blue-950/20 transition-all font-medium"
            >
              <Plus className="w-4 h-4 text-blue-400" />
              <span>Create New Multi-File Project</span>
            </button>
          ) : (
            <CreateProjectForm
              nameInputRef={nameInputRef}
              newProjectName={newProjectName}
              newProjectType={newProjectType}
              onChangeName={setNewProjectName}
              onChangeType={setNewProjectType}
              onCancel={() => setIsCreating(false)}
              onSubmit={handleCreate}
            />
          )}

          <div className="space-y-2">
            <div className="text-xs font-semibold text-slate-400">
              Saved Workspaces ({projects.length})
            </div>
            {projects.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500 border border-neutral-800 rounded-lg">
                No saved projects yet. Import a ZIP archive or create a project above.
              </div>
            ) : (
              projects.map((proj) => (
                <ProjectListItem
                  key={proj.id}
                  proj={proj}
                  isActive={currentProject?.id === proj.id}
                  isPendingDelete={pendingDeleteId === proj.id}
                  onTogglePin={() => {
                    void togglePinProject(proj.id).then(() => refreshList());
                  }}
                  onExport={() => handleExport(proj)}
                  onRequestDelete={() => setPendingDeleteId(proj.id)}
                  onCancelDelete={() => setPendingDeleteId(null)}
                  onConfirmDelete={() => void handleDeleteConfirm(proj.id)}
                  onOpen={() => {
                    void loadProject(proj).then(() => onClose());
                  }}
                />
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
