import React, { createContext, useContext, useState, useCallback } from 'react';
import type { Project, ProjectFile } from '../types/projects';
import { vfs, type TreeNode } from '../services/vfs';
import { ProjectRepository } from '../services/project-repository';
import { usePyodideContext } from './PyodideContext';
import {
  detectLanguage,
  extractValidatedZipProject,
  mountPythonArchiveWithFallback,
  syncLeanProjectUpload,
  syncLeanSessionPin,
  writeProjectFilesToVfs,
} from './project-context-helpers';

export type FileTreeNode = TreeNode;

export interface ProjectContextValue {
  readonly currentProject: Project | null;
  readonly activeFilePath: string | null;
  readonly openTabs: readonly string[];
  readonly fileTree: readonly FileTreeNode[];
  readonly isSaving: boolean;
  readonly error: string | null;
  readonly loadProject: (project: Project) => Promise<void>;
  readonly openFile: (path: string) => void;
  readonly closeTab: (path: string) => void;
  readonly updateFileContent: (path: string, content: string) => void;
  readonly createFile: (path: string, content?: string) => Promise<void>;
  readonly deleteFile: (path: string) => Promise<void>;
  readonly togglePinProject: (projectId: string) => Promise<boolean>;
  readonly importZipFile: (file: File) => Promise<{ success: boolean; errors?: readonly string[] }>;
  readonly getActiveFile: () => ProjectFile | null;
  readonly clearError: () => void;
}

const ProjectContext = createContext<ProjectContextValue | null>(null);

export function ProjectProvider({ children }: { readonly children: React.ReactNode }): React.JSX.Element {
  const [currentProject, setCurrentProject] = useState<Project | null>(null);
  const [activeFilePath, setActiveFilePath] = useState<string | null>(null);
  const [openTabs, setOpenTabs] = useState<readonly string[]>([]);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pyodide = usePyodideContext();

  const loadProject = useCallback(async (project: Project) => {
    setCurrentProject(project);
    await writeProjectFilesToVfs(project.id, project.files, false);

    const firstFile = project.files[0];
    setActiveFilePath(firstFile ? firstFile.path : null);
    setOpenTabs(firstFile ? [firstFile.path] : []);

    const pyFiles = project.files.filter((f) => f.language === 'python');
    if (pyFiles.length > 0 && pyodide.status === 'ready') {
      void pyodide.syncFiles(pyFiles);
    }
  }, [pyodide]);

  const openFile = useCallback((path: string) => {
    setActiveFilePath(path);
    setOpenTabs((prev) => (prev.includes(path) ? prev : [...prev, path]));
  }, []);

  const closeTab = useCallback((path: string) => {
    setOpenTabs((prev) => {
      const filtered = prev.filter((p) => p !== path);
      if (activeFilePath === path) {
        setActiveFilePath(filtered[filtered.length - 1] ?? null);
      }
      return filtered;
    });
  }, [activeFilePath]);

  const updateFileContent = useCallback((path: string, content: string) => {
    setCurrentProject((prev) => {
      if (!prev) return null;
      const updatedFiles = prev.files.map((f) =>
        f.path === path ? { ...f, content, isDirty: true } : f,
      );
      const changed = updatedFiles.find((f) => f.path === path);
      if (changed) {
        void vfs.writeFile(prev.id, changed);
        if (changed.language === 'python' && pyodide.status === 'ready') {
          void pyodide.syncFiles([changed]);
        }
      }
      return { ...prev, files: updatedFiles, updatedAt: new Date().toISOString() };
    });
  }, [pyodide]);

  const createFile = useCallback(async (path: string, initialContent = '') => {
    if (!currentProject) return;
    const cleanPath = path.trim().replace(/^[/\\]+/, '');
    if (!cleanPath) return;

    const newFile: ProjectFile = {
      path: cleanPath,
      content: initialContent,
      language: detectLanguage(cleanPath),
      isDirty: false,
    };

    await vfs.writeFile(currentProject.id, newFile);
    setCurrentProject((prev) => {
      if (!prev) return null;
      const exists = prev.files.some((f) => f.path === cleanPath);
      const files = exists
        ? prev.files.map((f) => (f.path === cleanPath ? newFile : f))
        : [...prev.files, newFile];
      return { ...prev, files, updatedAt: new Date().toISOString() };
    });

    openFile(cleanPath);
    if (newFile.language === 'python' && pyodide.status === 'ready') {
      void pyodide.syncFiles([newFile]);
    }
  }, [currentProject, openFile, pyodide]);

  const deleteFile = useCallback(async (path: string) => {
    if (!currentProject) return;
    await vfs.deleteFile(currentProject.id, path);
    closeTab(path);
    setCurrentProject((prev) =>
      prev
        ? { ...prev, files: prev.files.filter((f) => f.path !== path), updatedAt: new Date().toISOString() }
        : null,
    );
  }, [currentProject, closeTab]);

  const togglePinProject = useCallback(
    async (projectId: string): Promise<boolean> => {
      const repo = new ProjectRepository();
      const proj = await repo.getProject(projectId);
      if (!proj) return false;

      const nextPinned = !proj.isPinned;
      const updated: Project = { ...proj, isPinned: nextPinned, updatedAt: new Date().toISOString() };
      await repo.saveProject(updated);

      if (currentProject && currentProject.id === projectId) {
        setCurrentProject(updated);
      }

      const hasLean = proj.files.some((f) => f.language === 'lean4' || f.path === 'lakefile.lean');
      if (hasLean) {
        await syncLeanSessionPin(projectId, nextPinned);
      }
      return nextPinned;
    },
    [currentProject],
  );

  const importZipFile = useCallback(
    async (file: File): Promise<{ success: boolean; errors?: readonly string[] }> => {
      setIsSaving(true);
      setError(null);

      try {
        const extracted = await extractValidatedZipProject(file);
        if (!extracted.ok) {
          setError(extracted.errors.join(' '));
          setIsSaving(false);
          return { success: false, errors: extracted.errors };
        }

        const { project, arrayBuffer, hasPython, hasLean } = extracted;
        await writeProjectFilesToVfs(project.id, project.files, true);
        if (hasPython) {
          await mountPythonArchiveWithFallback(pyodide, arrayBuffer, project.files);
        }
        if (hasLean) {
          await syncLeanProjectUpload(project.id, project.files);
        }

        await loadProject(project);
        setIsSaving(false);
        return { success: true };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Failed to decompress ZIP archive';
        setError(msg);
        setIsSaving(false);
        return { success: false, errors: [msg] };
      }
    },
    [pyodide, loadProject],
  );

  const getActiveFile = useCallback((): ProjectFile | null => {
    if (!currentProject || !activeFilePath) return null;
    return currentProject.files.find((f) => f.path === activeFilePath) ?? null;
  }, [currentProject, activeFilePath]);

  const fileTree = currentProject ? vfs.buildFileTree(currentProject.files) : [];

  return (
    <ProjectContext
      value={{
        currentProject,
        activeFilePath,
        openTabs,
        fileTree,
        isSaving,
        error,
        loadProject,
        openFile,
        closeTab,
        updateFileContent,
        createFile,
        deleteFile,
        togglePinProject,
        importZipFile,
        getActiveFile,
        clearError: () => setError(null),
      }}
    >
      {children}
    </ProjectContext>
  );
}

export function useProjectContext(): ProjectContextValue {
  const ctx = useContext(ProjectContext);
  if (!ctx) {
    throw new Error('useProjectContext must be used within a ProjectProvider');
  }
  return ctx;
}
