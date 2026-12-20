// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import * as fflate from 'fflate';

vi.mock('@monaco-editor/react', () => ({
  __esModule: true,
  default: ({
    value,
    onChange,
    onMount,
    language,
  }: {
    value: string;
    onChange?: (val: string) => void;
    onMount?: (editor: unknown, monaco: unknown) => void;
    language: string;
  }) => {
    const mountedRef = React.useRef(false);
    React.useEffect(() => {
      if (mountedRef.current || !onMount) return;
      mountedRef.current = true;
      const registeredLangs: Array<{ id: string }> = [];
      let cursorCb: ((e: { position: { lineNumber: number; column: number } }) => void) | undefined;
      let runCmdCb: (() => void) | undefined;
      const modelMock = {
        getWordUntilPosition: () => ({ startColumn: 1, endColumn: 3 }),
        getValue: () => value,
      };
      const fakeEditor = {
        layout: vi.fn(),
        focus: vi.fn(),
        getModel: () => modelMock,
        onDidChangeCursorPosition: (cb: (e: { position: { lineNumber: number; column: number } }) => void) => {
          cursorCb = cb;
          return { dispose: vi.fn() };
        },
        addCommand: (_key: number, cb: () => void) => {
          runCmdCb = cb;
        },
      };
      const fakeMonaco = {
        KeyMod: { CtrlCmd: 2048 },
        KeyCode: { Enter: 3 },
        languages: {
          CompletionItemKind: { Snippet: 15 },
          CompletionItemInsertTextRule: { InsertAsSnippet: 4 },
          InlayHintKind: { Type: 1, Parameter: 2 },
          getLanguages: () => registeredLangs,
          register: (lang: { id: string }) => {
            registeredLangs.push(lang);
          },
          setMonarchTokensProvider: vi.fn(),
          setLanguageConfiguration: vi.fn(),
          registerCompletionItemProvider: (_id: string, provider: { provideCompletionItems: (m: unknown, p: unknown) => unknown }) => {
            provider.provideCompletionItems(modelMock, { lineNumber: 1, column: 2 });
            return { dispose: vi.fn() };
          },
          registerCodeLensProvider: (_id: string, provider: { provideCodeLenses: (m: unknown) => unknown }) => {
            provider.provideCodeLenses(modelMock);
            return { dispose: vi.fn() };
          },
          registerInlayHintsProvider: (_id: string, provider: { provideInlayHints: (m: unknown) => unknown }) => {
            provider.provideInlayHints(modelMock);
            return { dispose: vi.fn() };
          },
        },
      };
      void Promise.resolve(onMount(fakeEditor, fakeMonaco)).then(() => {
        cursorCb?.({ position: { lineNumber: 2, column: 5 } });
        runCmdCb?.();
      });
    }, [onMount, value]);

    return (
      <textarea
        data-testid={`mock-monaco-${language}`}
        value={value}
        onChange={(e) => onChange?.(e.target.value)}
      />
    );
  },
}));

import { PyodideProvider } from '../../src/context/PyodideContext';
import { ProjectProvider, useProjectContext } from '../../src/context/ProjectContext';
import { StorageProvider, useStorageProvider } from '../../src/context/StorageContext';
import { AuthProvider, useAuthContext } from '../../src/context/AuthContext';
import { FileExplorer } from '../../src/components/project/FileExplorer';
import { MonacoTabs } from '../../src/components/project/MonacoTabs';
import { ProjectDrawer } from '../../src/components/project/ProjectDrawer';
import { AutoCorrectionPanel } from '../../src/components/autocorrect/AutoCorrectionPanel';
import { InteractionPanel } from '../../src/components/interaction/InteractionPanel';
import { EditorPane } from '../../src/components/EditorPane';
import { AuthModal } from '../../src/components/auth/AuthModal';
import { MathesisPanel } from '../../src/components/femev/MathesisPanel';
import { FiveTierMemoryDrawer } from '../../src/components/memory/FiveTierMemoryDrawer';
import GalleryModal from '../../src/components/gallery/GalleryModal';
import { CommandPalette } from '../../src/components/navigation/CommandPalette';
import { StatusBar } from '../../src/components/navigation/StatusBar';
import { sidePanelStore } from '../../src/services/shell/side-panel-store';
import { editorTabsStore } from '../../src/services/shell/editor-tabs-store';
import { archiveService } from '../../src/services/files/archive-service';
import { trashService } from '../../src/services/files/trash-service';
import { mathesisProvider } from '../../src/services/formalization/mathesis-provider';
import { memoryManager } from '../../src/services/memory/MemoryManager';
import { commandRegistry } from '../../src/services/navigation/command-registry';
import { statusBarRegistry } from '../../src/services/status-bar/status-bar-registry';
import { localFsProvider } from '../../src/services/storage/local-fs-provider';
import { githubProvider } from '../../src/services/storage/github-provider';
import { tokenVault } from '../../src/services/storage/webcrypto-keystore';
import { projectRepository } from '../../src/services/project-repository';
import { setSessionBearerToken } from '../../src/services/auth/api-client';
import type { Project } from '../../src/types/projects';

class FakePyodideWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  private listeners = new Map<string, Set<(e: MessageEvent) => void>>();

  constructor() {
    setTimeout(() => {
      this.emit({ type: 'PYODIDE_READY' });
    }, 0);
  }

  private emit(data: unknown) {
    const evt = { data } as MessageEvent;
    this.onmessage?.(evt);
    this.listeners.get('message')?.forEach((fn) => fn(evt));
  }

  addEventListener(type: string, fn: (e: MessageEvent) => void) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(fn);
  }

  removeEventListener(type: string, fn: (e: MessageEvent) => void) {
    this.listeners.get(type)?.delete(fn);
  }

  postMessage(msg: { type: string }) {
    if (msg.type === 'WRITE_FILES') {
      setTimeout(() => this.emit({ type: 'FILES_WRITTEN_SUCCESS' }), 0);
    } else if (msg.type === 'MOUNT_ZIP') {
      setTimeout(() => this.emit({ type: 'ZIP_MOUNTED_SUCCESS' }), 0);
    } else if (msg.type === 'EXECUTE') {
      setTimeout(
        () =>
          this.emit({
            type: 'EXECUTION_RESULT',
            payload: {
              status: 'success',
              language: 'python',
              stdout: '{"ok": true}',
              stderr: '',
              exitCode: 0,
              durationMs: 12,
              verified: false,
            },
          }),
        0,
      );
    }
  }

  terminate() {}
}

function makeSampleProject(): Project {
  return {
    id: 'proj-wave9c',
    name: 'Wave9C Studio',
    type: 'mixed',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    files: [
      { path: 'src/main.py', content: 'x = 1\n', language: 'python', isDirty: true },
      { path: 'src/util.py', content: 'y = 2\n', language: 'python', isDirty: false },
      { path: 'Proof.lean', content: 'theorem t1 : 1 = 1 := by\n  sorry\n', language: 'lean4', isDirty: false },
      { path: 'data.json', content: '{}', language: 'json', isDirty: false },
      { path: 'notes.txt', content: 'hello', language: 'text', isDirty: false },
      { path: 'pack.zip', content: 'zip', language: 'text', isDirty: false },
    ],
  };
}

function ProjectHarness({
  initialProject,
  onCtx,
  children,
}: {
  initialProject?: Project;
  onCtx?: (ctx: ReturnType<typeof useProjectContext>) => void;
  children?: React.ReactNode;
}) {
  const ctx = useProjectContext();
  const loadedRef = React.useRef(false);
  React.useEffect(() => {
    onCtx?.(ctx);
  });
  React.useEffect(() => {
    if (initialProject && !loadedRef.current) {
      loadedRef.current = true;
      void ctx.loadProject(initialProject);
    }
  }, [initialProject, ctx]);
  return <>{children}</>;
}

describe('Wave 9C: Frontend UI, Contexts & Navigation Branches', () => {
  const originalWorker = globalThis.Worker;
  const originalResizeObserver = globalThis.ResizeObserver;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    setSessionBearerToken(null);
    trashService.emptyTrash();
    sidePanelStore.setViewMode('explorer', 'tree');
    editorTabsStore.setTabOrder([]);

    globalThis.Worker = FakePyodideWorker as unknown as typeof Worker;
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
    if (!URL.createObjectURL) {
      Object.defineProperty(URL, 'createObjectURL', { value: vi.fn(() => 'blob:mock'), configurable: true });
    } else {
      vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock');
    }
    if (!URL.revokeObjectURL) {
      Object.defineProperty(URL, 'revokeObjectURL', { value: vi.fn(), configurable: true });
    } else {
      vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    }
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      configurable: true,
    });
  });

  afterEach(() => {
    cleanup();
    globalThis.Worker = originalWorker;
    globalThis.ResizeObserver = originalResizeObserver;
    globalThis.fetch = originalFetch;
  });

  it('covers FileExplorer tree, view modes (changes/list/trash), multi-select, rename, zip, preview and delete', async () => {
    const onImportZipClick = vi.fn();
    const project = makeSampleProject();
    let projectCtx!: ReturnType<typeof useProjectContext>;

    render(
      <PyodideProvider>
        <ProjectProvider>
          <ProjectHarness initialProject={project} onCtx={(c) => (projectCtx = c)}>
            <FileExplorer onImportZipClick={onImportZipClick} />
          </ProjectHarness>
        </ProjectProvider>
      </PyodideProvider>,
    );

    await waitFor(() => expect(screen.getByText('Proof.lean')).toBeTruthy());

    // Open import zip
    fireEvent.click(screen.getByLabelText('Import ZIP Project'));
    expect(onImportZipClick).toHaveBeenCalled();

    // Folder collapse/expand & context menu
    const folderBtn = screen.getByText('src').closest('[role="button"]')!;
    fireEvent.contextMenu(folderBtn, { clientX: 20, clientY: 30 });
    expect(screen.getByRole('menu', { name: 'Explorer Context Menu' })).toBeTruthy();
    fireEvent.click(folderBtn); // collapses src
    fireEvent.click(folderBtn); // expands src

    // Multi-select Ctrl and Shift
    const proofItem = screen.getByText('Proof.lean').closest('[role="button"]')!;
    const jsonItem = screen.getByText('data.json').closest('[role="button"]')!;
    fireEvent.click(proofItem);
    fireEvent.click(jsonItem, { ctrlKey: true });
    fireEvent.click(jsonItem, { ctrlKey: true }); // toggle off
    fireEvent.click(jsonItem, { shiftKey: true });

    // Create ZIP archive success and error branch
    const createArcSpy = vi.spyOn(archiveService, 'createArchive').mockReturnValue(new Uint8Array([1, 2, 3]));
    fireEvent.click(screen.getByLabelText('Create ZIP Archive'));
    expect(createArcSpy).toHaveBeenCalled();

    createArcSpy.mockImplementationOnce(() => {
      throw new Error('Archive boom');
    });
    fireEvent.click(screen.getByLabelText('Create ZIP Archive'));
    expect(screen.getByRole('alert').textContent).toContain('Archive boom');
    fireEvent.click(screen.getByText('Dismiss'));

    // Create new file via form
    fireEvent.click(screen.getByLabelText('Create new file'));
    const newInput = screen.getByPlaceholderText('src/main.py or Proof.lean');
    fireEvent.blur(newInput); // closes when empty
    fireEvent.click(screen.getByLabelText('Create new file'));
    const newInput2 = screen.getByPlaceholderText('src/main.py or Proof.lean');
    fireEvent.change(newInput2, { target: { value: 'added.py' } });
    fireEvent.submit(newInput2.closest('form')!);
    await waitFor(() => expect(screen.getByText('added.py')).toBeTruthy());

    // Preview via hover button + close preview
    const previewBtn = screen.getAllByTitle('Preview file')[0]!;
    fireEvent.click(previewBtn);
    await waitFor(() => expect(screen.getByLabelText(/Close Preview/i)).toBeTruthy());
    fireEvent.click(screen.getByLabelText(/Close Preview/i));

    // Rename validation errors (slashes & duplicate) + valid rename
    const notesItem = screen.getByText('notes.txt').closest('[role="button"]')!;
    fireEvent.doubleClick(notesItem);
    const renameInput = notesItem.querySelector('input')!;
    fireEvent.change(renameInput, { target: { value: 'bad/name.txt' } });
    fireEvent.keyDown(renameInput, { key: 'Enter' });
    expect(screen.getByText('File name cannot contain slashes')).toBeTruthy();

    fireEvent.change(renameInput, { target: { value: 'data.json' } });
    fireEvent.keyDown(renameInput, { key: 'Enter' });
    expect(screen.getByText('File with this name already exists')).toBeTruthy();

    fireEvent.change(renameInput, { target: { value: 'renamed.txt' } });
    fireEvent.keyDown(renameInput, { key: 'Enter' });
    await waitFor(() => expect(screen.getByText('renamed.txt')).toBeTruthy());

    // Context menu Rename, Preview, ZIP, Delete confirm/cancel
    const packItem = screen.getByText('pack.zip').closest('[role="button"]')!;
    fireEvent.contextMenu(packItem, { clientX: 50, clientY: 60 });
    fireEvent.click(screen.getByText('Preview'));
    await waitFor(() => expect(screen.getByLabelText(/Close Preview/i)).toBeTruthy());
    fireEvent.click(screen.getByLabelText(/Close Preview/i));

    fireEvent.contextMenu(packItem, { clientX: 50, clientY: 60 });
    fireEvent.click(screen.getByText('Delete (Move to Trash)'));
    expect(screen.getByText(/Move .* to trash\?/)).toBeTruthy();
    fireEvent.click(screen.getByText('Confirm'));
    await waitFor(() => expect(screen.queryByText('pack.zip')).toBeNull());

    // View mode: 'changes' (with dirty + without dirty) and 'list' and 'trash'
    act(() => sidePanelStore.setViewMode('explorer', 'changes'));
    expect(screen.getByText('Modified Files')).toBeTruthy();
    act(() => sidePanelStore.setViewMode('explorer', 'list'));
    expect(screen.getAllByText('Proof.lean').length).toBeGreaterThan(0);
    act(() => sidePanelStore.setViewMode('explorer', 'trash'));
    expect(screen.getAllByText(/Trash/i).length).toBeGreaterThan(0);

    // Drag and drop on folder
    act(() => sidePanelStore.setViewMode('explorer', 'tree'));
    const dataItem2 = screen.getByText('data.json').closest('[role="button"]')!;
    fireEvent.dragStart(dataItem2, { dataTransfer: { setData: vi.fn() } });
    const srcFolderWrapper = screen.getByText('src').closest('.select-none')!;
    fireEvent.dragOver(srcFolderWrapper);
    fireEvent.drop(srcFolderWrapper);
    await waitFor(() => expect(projectCtx.currentProject?.files.some((f) => f.path === 'src/data.json')).toBe(true));
  });

  it('covers MonacoTabs tab actions, context menu, keyboard shortcuts and split toggle', async () => {
    const project = makeSampleProject();
    const onNewFileClick = vi.fn();
    const onSplitToggle = vi.fn();
    let projectCtx!: ReturnType<typeof useProjectContext>;

    render(
      <PyodideProvider>
        <ProjectProvider>
          <ProjectHarness initialProject={project} onCtx={(c) => (projectCtx = c)}>
            <MonacoTabs onNewFileClick={onNewFileClick} onSplitToggle={onSplitToggle} />
          </ProjectHarness>
        </ProjectProvider>
      </PyodideProvider>,
    );

    await waitFor(() => expect(projectCtx.currentProject).not.toBeNull());
    act(() => {
      projectCtx.openFile('src/util.py');
      projectCtx.openFile('Proof.lean');
      projectCtx.openFile('data.json');
    });

    await waitFor(() => expect(screen.getByRole('tablist')).toBeTruthy());

    // New file & Split buttons
    fireEvent.click(screen.getByLabelText('Create new file'));
    expect(onNewFileClick).toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText('Split Editor View'));
    expect(onSplitToggle).toHaveBeenCalled();

    // Tab interactions: drag/drop, middle click, context menu options, Ctrl+W / Ctrl+Shift+T
    const tabLean = screen.getByText('Proof.lean').closest('[role="tab"]')!;
    const tabJson = screen.getByText('data.json').closest('[role="tab"]')!;
    fireEvent.dragStart(tabLean, { dataTransfer: { setData: vi.fn() } });
    fireEvent.dragOver(tabJson);
    fireEvent.drop(tabJson);

    fireEvent.contextMenu(tabLean, { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByText('Copy Path'));
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('Proof.lean');

    fireEvent.contextMenu(tabLean, { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByText('Close to the Right'));

    // Reopen with Ctrl+Shift+T then close with Ctrl+W
    fireEvent.keyDown(window, { key: 'T', ctrlKey: true, shiftKey: true });
    fireEvent.keyDown(window, { key: 'w', ctrlKey: true });

    // Close Others & Close Saved via context menu on util.py
    act(() => projectCtx.openFile('data.json'));
    const tabMain = screen.getByText('main.py').closest('[role="tab"]')!;
    fireEvent.contextMenu(tabMain, { clientX: 12, clientY: 12 });
    fireEvent.click(screen.getByText('Close Saved'));
    fireEvent(tabMain, new MouseEvent('auxclick', { bubbles: true, button: 1 }));
  });

  it('covers AutoCorrectionPanel L1-L5 for Python and Lean 4 including error, consent and fallback branches', async () => {
    const onClose = vi.fn();
    const onApplyFix = vi.fn();
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock;

    // 1. Python mode
    const { rerender } = render(
      <AutoCorrectionPanel
        isOpen={true}
        onClose={onClose}
        currentCode={'import os\ndef f(x=[]):\n  return 1'}
        language="python"
        onApplyFix={onApplyFix}
      />,
    );

    // Toggle allowUnsafe and run L1 (server OK -> preview -> apply)
    fireEvent.click(screen.getByRole('checkbox'));
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          result: { correctedCode: 'def f(x=None):\n    return 1', appliedRules: ['F401', 'B006'], engine: 'ruff' },
        }),
        { status: 200 },
      ),
    );
    fireEvent.click(screen.getByText('Run Deterministic Ruff Fixer'));
    await waitFor(() => expect(screen.getByText('Apply Fix to Workspace')).toBeTruthy());
    fireEvent.click(screen.getByText('Apply Fix to Workspace'));
    expect(onApplyFix).toHaveBeenCalledWith('def f(x=None):\n    return 1');

    // L1 fallback when server returns non-ok
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 500 }));
    fireEvent.click(screen.getByText('Run Deterministic Ruff Fixer'));
    await waitFor(() => expect(screen.getByText(/deterministic engine/i)).toBeTruthy());

    // L2 Python feedback
    fireEvent.click(screen.getByText('Feedback-Loop'));
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          result: { repairedCode: 'def f() -> int:\n  return 1', diagnostics: [], appliedFixes: ['ret'] },
        }),
        { status: 200 },
      ),
    );
    fireEvent.click(screen.getByText('Run Feedback-Loop Auto-Repair'));
    await waitFor(() => expect(screen.getByText(/Injected 1 type annotations/)).toBeTruthy());

    // L3 Python PyFixer pass + fail gate
    fireEvent.click(screen.getByText('Specialized Models'));
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          result: {
            repairedCode: 'def f() -> int: return 1',
            contractGatePassed: true,
            workerReports: [{ workerName: 'SyntaxSurgeon', description: 'OK' }],
          },
        }),
        { status: 200 },
      ),
    );
    fireEvent.click(screen.getByText('Run Specialized Model Repair'));
    await waitFor(() => expect(screen.getByText(/PASSED/)).toBeTruthy());

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          result: { repairedCode: 'x', contractGatePassed: false, workerReports: [], reason: 'Contract violated' },
        }),
        { status: 200 },
      ),
    );
    fireEvent.click(screen.getByText('Run Specialized Model Repair'));
    await waitFor(() => expect(screen.getByText(/Contract violated/)).toBeTruthy());

    // 2. Switch to Lean 4 mode
    rerender(
      <AutoCorrectionPanel
        isOpen={true}
        onClose={onClose}
        currentCode={'theorem t : 1 = 1 := by\n  exact?'}
        compilerOutput={'Try this: rfl'}
        language="lean4"
        onApplyFix={onApplyFix}
      />,
    );

    fireEvent.click(screen.getByText('Deterministic'));
    fireEvent.click(screen.getByText('Fix All in File (1-Click)'));
    await waitFor(() => expect(screen.getByText(/L1 Lean 4: Elaborated/)).toBeTruthy());

    // L2 LeanProbe 503 then 200
    fireEvent.click(screen.getByText('Feedback-Loop'));
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '5' } });
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 503 }));
    fireEvent.click(screen.getByText('Run Feedback-Loop Auto-Repair'));
    await waitFor(() => expect(screen.getByText(/LeanProbe compiler daemon offline/)).toBeTruthy());

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ result: { repairedCode: 'by simp', attempts: 2, closedBy: 'simp' } }), { status: 200 }),
    );
    fireEvent.click(screen.getByText('Run Feedback-Loop Auto-Repair'));
    await waitFor(() => expect(screen.getByText(/Declaration verified in 2/)).toBeTruthy());

    // L3 Leanstral 200 & offline warning
    fireEvent.click(screen.getByText('Specialized Models'));
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ result: { repairedProof: 'by omega' } }), { status: 200 }));
    fireEvent.click(screen.getByText('Run Specialized Model Repair'));
    await waitFor(() => expect(screen.getByText(/L3 Leanstral 1.5/)).toBeTruthy());
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ message: 'offline' }), { status: 503 }));
    fireEvent.click(screen.getByText('Run Specialized Model Repair'));
    await waitFor(() => expect(screen.getByText('offline')).toBeTruthy());

    // L4 AXLE consent + 403 + 429 + 200
    fireEvent.click(screen.getByText('Cloud Metaprogramming'));
    fireEvent.click(screen.getByRole('checkbox'));
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 403 }));
    fireEvent.click(screen.getByText('Execute AXLE Cloud Repair'));
    await waitFor(() => expect(screen.getByText(/HTTP 403 CONSENT_REQUIRED/)).toBeTruthy());

    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ retryAfter: 15 }), { status: 429 }));
    fireEvent.click(screen.getByText('Execute AXLE Cloud Repair'));
    await waitFor(() => expect(screen.getByText(/Retry after 15s/)).toBeTruthy());

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ result: { repairedProof: 'by rfl', passesApplied: [{ name: 'remove_unknown_options' }] } }),
        { status: 200 },
      ),
    );
    fireEvent.click(screen.getByText('Execute AXLE Cloud Repair'));
    await waitFor(() => expect(screen.getByText(/L4 AXLE Cloud/)).toBeTruthy());

    // L5 Veriphy 503 + rejected + certified
    fireEvent.click(screen.getByText('Certified CAS'));
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 503 }));
    fireEvent.click(screen.getByText('Certify Algebraic Goal via Veriphy'));
    await waitFor(() => expect(screen.getByText(/SageMath 10.x binary not found/)).toBeTruthy());

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ result: { kernelVerified: false, error: 'sorry found' } }), { status: 200 }),
    );
    fireEvent.click(screen.getByText('Certify Algebraic Goal via Veriphy'));
    await waitFor(() => expect(screen.getByText(/Veriphy rejected proof/)).toBeTruthy());

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ result: { kernelVerified: true, synthesizedTacticBlock: 'ring' } }), { status: 200 }),
    );
    fireEvent.click(screen.getByText('Certify Algebraic Goal via Veriphy'));
    await waitFor(() => expect(screen.getByText(/Certified by Lean 4 Kernel/)).toBeTruthy());

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  it('covers InteractionPanel, EditorPane, MathesisPanel, FiveTierMemoryDrawer, GalleryModal, ProjectDrawer, CommandPalette & StatusBar', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ status: 'success', stdout: 'verified', stderr: '', verified: true, durationMs: 5 }), {
        status: 200,
      }),
    );
    globalThis.fetch = fetchMock;

    // InteractionPanel + EditorPane inside PyodideProvider
    const onChange = vi.fn();
    const onCursorChange = vi.fn();
    const onRunRequested = vi.fn();
    const onMonacoInitState = vi.fn();

    render(
      <PyodideProvider>
        <div>
          <InteractionPanel />
          <EditorPane
            language="lean4"
            value={'def a := 1\n-- ?'}
            onChange={onChange}
            onCursorChange={onCursorChange}
            onRunRequested={onRunRequested}
            onMonacoInitState={onMonacoInitState}
          />
        </div>
      </PyodideProvider>,
    );

    const selects = screen.getAllByRole('combobox');
    fireEvent.change(selects[0]!, { target: { value: '1' } });
    fireEvent.change(selects[1]!, { target: { value: 'continue' } });
    fireEvent.click(screen.getByText('Run Pipeline'));
    await waitFor(() => expect(screen.getByRole('status')).toBeTruthy(), { timeout: 5000 });
    fireEvent.click(screen.getByText('Session Data'));
    expect(screen.getByText(/IndexedDB Session Data Keys/)).toBeTruthy();

    fireEvent.change(screen.getByTestId('mock-monaco-lean4'), { target: { value: 'def b := 2' } });
    expect(onChange).toHaveBeenCalledWith('def b := 2');
    await waitFor(() => expect(onRunRequested).toHaveBeenCalled());

    cleanup();

    // MathesisPanel (success + error + copy + insert)
    vi.spyOn(mathesisProvider, 'getEndpoint').mockReturnValue('http://mathesis.local');
    const formSpy = vi.spyOn(mathesisProvider, 'formalize').mockResolvedValueOnce({
      leanCode: 'theorem nat_nonneg (n : Nat) : 0 <= n := Nat.zero_le n',
      leanScorerScore: 0.95,
      accepted: true,
    } as never);
    const onInsertCode = vi.fn();
    const { rerender } = render(<MathesisPanel onInsertCode={onInsertCode} />);
    fireEvent.change(screen.getByPlaceholderText(/Every natural number/), { target: { value: 'Every nat >= 0' } });
    fireEvent.click(screen.getByText('Formalize'));
    await waitFor(() => expect(screen.getByText(/Accepted/)).toBeTruthy());
    fireEvent.click(screen.getByTitle('Copy code'));
    fireEvent.click(screen.getByText('Insert into active file'));
    expect(onInsertCode).toHaveBeenCalled();

    formSpy.mockRejectedValueOnce(new Error('Endpoint unavailable'));
    fireEvent.click(screen.getByText('Formalize'));
    await waitFor(() => expect(screen.getByText('Endpoint unavailable')).toBeTruthy());

    // FiveTierMemoryDrawer
    const project = makeSampleProject();
    vi.spyOn(memoryManager, 'getOverallStatus').mockResolvedValue({
      tier1AstCache: { entries: 2, totalBytes: 1024, hitRate: 0.5 },
      tier2InteractiveBuffer: { dirtyFilesCount: 1 },
      tier3ClientStore: { projectCount: 1, totalFiles: 6 },
      tier5ColdStorage: { snapshotCount: 1, uniqueHashesCount: 1, deduplicatedSavingsBytes: 512 },
    } as never);
    vi.spyOn(memoryManager, 'listColdSnapshots').mockResolvedValue([
      {
        id: 'snap-1',
        projectName: project.name,
        isDeduplicated: true,
        isPinned: true,
        contentSha256: 'abcdef1234567890',
        compressionRatio: 42,
        compressedSizeBytes: 2048,
        fileCount: 6,
        createdAt: '2026-01-01T00:00:00Z',
      },
    ]);
    vi.spyOn(memoryManager, 'archiveToColdStorage').mockResolvedValue({
      id: 'snap-2',
      projectName: project.name,
      isDeduplicated: true,
      compressionRatio: 50,
    } as never);
    vi.spyOn(memoryManager, 'restoreFromColdStorage').mockResolvedValue(project);
    const onRestoreProject = vi.fn();
    const onMemClose = vi.fn();

    rerender(
      <FiveTierMemoryDrawer
        isOpen={true}
        onClose={onMemClose}
        currentProject={project}
        onRestoreProject={onRestoreProject}
      />,
    );
    await waitFor(() => expect(screen.getByText('Svuota Cache AST')).toBeTruthy());
    fireEvent.click(screen.getByText('Svuota Cache AST'));
    fireEvent.click(screen.getByText(/Archivia "Wave9C Studio"/));
    await waitFor(() => expect(screen.getByText(/Deduplicazione SHA-256/)).toBeTruthy());
    fireEvent.click(screen.getByText('Ripristina nel Workspace'));
    await waitFor(() => expect(onRestoreProject).toHaveBeenCalled());

    // GalleryModal
    const onSelectExample = vi.fn();
    rerender(<GalleryModal isOpen={true} onClose={vi.fn()} onSelectExample={onSelectExample} />);
    fireEvent.click(screen.getByRole('button', { name: 'Python' }));
    fireEvent.click(screen.getByRole('button', { name: 'advanced' }));
    fireEvent.change(screen.getByPlaceholderText(/Search by topic/), { target: { value: 'zzzz_nonexistent' } });
    expect(screen.getByText('No examples match your search criteria.')).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText(/Search by topic/), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    fireEvent.click(screen.getByRole('button', { name: 'all' }));
    fireEvent.click(screen.getAllByText('Load into Studio')[0]!);
    expect(onSelectExample).toHaveBeenCalled();

    // ProjectDrawer
    vi.spyOn(projectRepository, 'listProjects').mockResolvedValue([project]);
    vi.spyOn(projectRepository, 'saveProject').mockResolvedValue(undefined);
    vi.spyOn(projectRepository, 'deleteProject').mockResolvedValue(undefined);
    vi.spyOn(projectRepository, 'exportProjectAsZip').mockReturnValue(new Blob(['zip']));
    vi.spyOn(projectRepository, 'triggerDownload').mockImplementation(() => {});
    rerender(
      <PyodideProvider>
        <ProjectProvider>
          <ProjectDrawer isOpen={true} onClose={vi.fn()} onOpenZipDialog={vi.fn()} />
        </ProjectProvider>
      </PyodideProvider>,
    );
    await waitFor(() => expect(screen.getByText('Wave9C Studio')).toBeTruthy());
    fireEvent.click(screen.getByTitle('Download ZIP archive'));
    fireEvent.click(screen.getByTitle('Delete project "Wave9C Studio"'));
    fireEvent.click(screen.getByText('Cancel'));
    fireEvent.click(screen.getByText('Create New Multi-File Project'));
    fireEvent.change(screen.getByPlaceholderText('My Formal Verification Library'), { target: { value: 'PyPkg' } });
    fireEvent.click(screen.getByText('python'));
    fireEvent.click(screen.getByText('Create Project'));
    await waitFor(() => expect(projectRepository.saveProject).toHaveBeenCalled());

    // CommandPalette + StatusBar
    const cmdSpy = vi.fn();
    const unregCmd = commandRegistry.registerCommand({
      id: 'wave9c.test.cmd',
      title: 'Wave9C Execute Check',
      category: 'File',
      handler: cmdSpy,
    });
    const unregBarLeft = statusBarRegistry.add({
      id: 'wave9c.left',
      text: 'LeftItem',
      alignment: 'left',
      priority: 1,
      commandId: 'wave9c.test.cmd',
      tooltip: 'Run Wave9C Cmd',
    });
    const unregBarCenter = statusBarRegistry.add({
      id: 'wave9c.center',
      text: 'CenterItem',
      alignment: 'center',
      priority: 1,
    });
    const unregBarRight = statusBarRegistry.add({
      id: 'wave9c.right',
      text: 'RightItem',
      alignment: 'right',
      priority: 1,
      color: '#10b981',
    });

    localStorage.setItem('polyglot_recent_commands', JSON.stringify(['wave9c.test.cmd']));
    rerender(
      <div>
        <CommandPalette isOpen={true} onClose={vi.fn()} />
        <StatusBar />
      </div>,
    );

    fireEvent.click(screen.getByLabelText('Run Wave9C Cmd'));
    expect(cmdSpy).toHaveBeenCalled();
    fireEvent.click(screen.getAllByText('Wave9C Execute Check')[0]!);
    await waitFor(() => expect(cmdSpy).toHaveBeenCalledTimes(2));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 25));
    });

    act(() => {
      unregCmd.dispose();
      unregBarLeft.dispose();
      unregBarCenter.dispose();
      unregBarRight.dispose();
    });
  });

  it('covers AuthProvider, AuthModal (bootstrap/login/session/tokens/users), StorageProvider & ProjectProvider ZIP import', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/v1/auth/status')) {
        return new Response(
          JSON.stringify({ requiresBootstrap: false, envPasscodeConfigured: true, userCount: 1 }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/v1/auth/login')) {
        return new Response(
          JSON.stringify({
            authenticated: true,
            token: 'sess-tok-1',
            tokenId: 'tid-1',
            expiresAt: null,
            user: { id: 'u1', username: 'admin', displayName: 'Admin', role: 'admin' },
            activeRole: 'admin',
            baseRole: 'admin',
            permissions: ['execute:code', 'manage:users'],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/v1/auth/me')) {
        return new Response(
          JSON.stringify({
            authenticated: true,
            requiresBootstrap: false,
            user: { id: 'u1', username: 'admin', displayName: 'Admin', role: 'admin' },
            activeRole: 'admin',
            baseRole: 'admin',
            tokenId: 'tid-1',
            permissions: ['execute:code', 'manage:users'],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/v1/auth/switch-role')) {
        const body = JSON.parse(String(init?.body || '{}')) as { role: string };
        return new Response(
          JSON.stringify({
            success: true,
            activeRole: body.role,
            baseRole: 'admin',
            permissions: ['execute:code'],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/v1/auth/tokens') && (!init?.method || init.method === 'GET')) {
        return new Response(
          JSON.stringify({ tokens: [{ id: 'tok-1', name: 'CI Token', role: 'verifier', createdAt: '2026-01-01T00:00:00Z' }] }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/v1/auth/tokens') && init?.method === 'POST') {
        return new Response(JSON.stringify({ id: 'tok-2', rawToken: 'pgcs_raw_new', expiresAt: null }), { status: 201 });
      }
      if (url.includes('/api/v1/auth/tokens/tok-1/rotate')) {
        return new Response(JSON.stringify({ id: 'tok-1', newRawToken: 'pgcs_rotated' }), { status: 200 });
      }
      if (url.includes('/api/v1/auth/tokens/tok-1/revoke')) {
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }
      if (url.endsWith('/api/v1/auth/users') && (!init?.method || init.method === 'GET')) {
        return new Response(
          JSON.stringify({ users: [{ id: 'u2', username: 'ver1', displayName: 'Verifier', role: 'verifier' }] }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/v1/auth/users') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({ user: { id: 'u3', username: 'newu', displayName: 'New U', role: 'collaborator' } }),
          { status: 201 },
        );
      }
      if (url.includes('/api/v1/auth/users/') && init?.method === 'PATCH') {
        return new Response(JSON.stringify({ user: { id: 'u2', username: 'ver1', displayName: 'Verifier', role: 'admin' } }), { status: 200 });
      }
      if (url.includes('/api/v1/auth/users/') && init?.method === 'DELETE') {
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }
      if (url.endsWith('/api/v1/settings')) {
        return new Response(JSON.stringify({ settings: {}, editable: true }), { status: 200 });
      }
      if (url.endsWith('/api/v1/auth/logout')) {
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    globalThis.fetch = fetchMock as typeof fetch;

    let authCtx!: ReturnType<typeof useAuthContext>;
    let storageCtx!: ReturnType<typeof useStorageProvider>;
    let projCtx!: ReturnType<typeof useProjectContext>;

    function Probe() {
      authCtx = useAuthContext();
      storageCtx = useStorageProvider();
      projCtx = useProjectContext();
      return <AuthModal isOpen={true} onClose={vi.fn()} />;
    }

    render(
      <PyodideProvider>
        <AuthProvider>
          <ProjectProvider>
            <StorageProvider>
              <Probe />
            </StorageProvider>
          </ProjectProvider>
        </AuthProvider>
      </PyodideProvider>,
    );

    // Wait for status loaded -> login with credentials
    await waitFor(() => expect(screen.getByText('Utente e Password')).toBeTruthy());
    fireEvent.click(screen.getByText('Passcode Admin'));
    fireEvent.click(screen.getByText('Token Vault Bearer'));
    fireEvent.click(screen.getByText('Utente e Password'));
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'admin' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'Secret1234' } });
    fireEvent.click(screen.getByText('Accedi al Workspace'));

    await waitFor(() => expect(authCtx.authenticated).toBe(true));

    // Switch role & inspect tokens + users tabs
    fireEvent.click(screen.getByText('Token Vault'));
    await waitFor(() => expect(screen.getByText('CI Token')).toBeTruthy());
    fireEvent.click(screen.getByText('Genera Token'));
    await waitFor(() => expect(screen.getByText('pgcs_raw_new')).toBeTruthy());
    fireEvent.click(screen.getByTitle('Ruota token'));
    await waitFor(() => expect(screen.getByText('pgcs_rotated')).toBeTruthy());
    await act(async () => {
      fireEvent.click(screen.getByTitle('Revoca token'));
    });

    fireEvent.click(screen.getByText('Utenti & Ruoli'));
    await waitFor(() => expect(screen.getByText('@ver1')).toBeTruthy());
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Ruolo utente ver1'), { target: { value: 'admin' } });
      fireEvent.click(screen.getByLabelText('Elimina utente ver1'));
    });

    fireEvent.click(screen.getByText('Sessione & Ruolo'));
    await act(async () => {
      fireEvent.click(screen.getByText(/Disconnetti/));
    });
    await waitFor(() => expect(authCtx.authenticated).toBe(false));

    // Test ProjectProvider ZIP import (valid + traversal error)
    const goodZipBytes = fflate.zipSync({
      'Main.lean': new TextEncoder().encode('def x := 1'),
      'helper.py': new TextEncoder().encode('print(1)'),
    });
    const goodZipFile = {
      name: 'good.zip',
      arrayBuffer: async () => goodZipBytes.buffer.slice(0),
    } as unknown as File;
    await act(async () => {
      const goodRes = await projCtx.importZipFile(goodZipFile);
      expect(goodRes.success).toBe(true);
    });

    const badZipBytes = fflate.zipSync({
      '../../etc/passwd': new TextEncoder().encode('nope'),
    });
    const badZipFile = {
      name: 'bad.zip',
      arrayBuffer: async () => badZipBytes.buffer.slice(0),
    } as unknown as File;
    await act(async () => {
      const badRes = await projCtx.importZipFile(badZipFile);
      expect(badRes.success).toBe(false);
    });

    // Test StorageProvider local folder, vault & GitHub push/pull
    vi.spyOn(localFsProvider, 'promptSelectDirectory').mockResolvedValueOnce({
      success: true,
      data: { folderName: 'local_dir' },
    } as never);
    vi.spyOn(localFsProvider, 'readProjectFromDirectory').mockResolvedValueOnce({
      success: false,
      error: { message: 'empty' },
    } as never);
    vi.spyOn(localFsProvider, 'saveProject').mockResolvedValue({ success: true } as never);
    vi.spyOn(localFsProvider, 'checkSyncStatus').mockResolvedValue({ status: 'synced', diffs: [], message: 'ok' } as never);

    await act(async () => {
      expect(await storageCtx.selectLocalFolder()).toBe(true);
    });
    await act(async () => {
      expect(await storageCtx.syncCurrentProject()).toBe(true);
    });
    act(() => storageCtx.disconnectLocalFolder());

    vi.spyOn(githubProvider, 'getUserProfile').mockResolvedValue({ success: true, data: { login: 'octocat' } } as never);
    vi.spyOn(githubProvider, 'listRepositories').mockResolvedValue({ success: true, data: [] } as never);
    vi.spyOn(githubProvider, 'checkSyncStatus').mockResolvedValue({ status: 'synced', diffs: [], message: 'gh' } as never);
    vi.spyOn(githubProvider, 'commitAndPush').mockResolvedValue({
      success: true,
      data: { filesCommitted: 2, commitSha: 'abcdef123456' },
    } as never);
    vi.spyOn(githubProvider, 'pullProject').mockResolvedValue({
      success: true,
      data: makeSampleProject(),
    } as never);
    vi.spyOn(tokenVault, 'encrypt').mockResolvedValue('enc' as never);
    vi.spyOn(tokenVault, 'saveEncryptedPayload').mockImplementation(() => {});
    vi.spyOn(tokenVault, 'getActiveToken').mockReturnValue('ghp_test');

    await act(async () => {
      await storageCtx.saveTokenToVault('ghp_test', 'pass123');
      await storageCtx.setGitHubRepoTarget('octocat', 'polyglot', 'main');
    });
    await act(async () => {
      const pushRes = await storageCtx.pushToGitHub('sync');
      expect(pushRes?.commitSha).toBe('abcdef123456');
    });
    await act(async () => {
      expect(await storageCtx.pullFromGitHub('octocat', 'polyglot', 'main')).toBe(true);
    });
    act(() => {
      storageCtx.lockVault();
      storageCtx.clearVault();
    });
    await act(async () => {
      await Promise.resolve();
    });
  });
});
