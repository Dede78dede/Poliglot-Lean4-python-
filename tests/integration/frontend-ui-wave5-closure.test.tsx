// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import { AuthProvider, useAuthContext } from '../../src/context/AuthContext';
import { PyodideProvider } from '../../src/context/PyodideContext';
import { ProjectProvider, useProjectContext } from '../../src/context/ProjectContext';
import { FileExplorer } from '../../src/components/project/FileExplorer';
import { TrashView } from '../../src/components/project/TrashView';
import { ArchiveDialog } from '../../src/components/project/ArchiveDialog';
import { MonacoTabs } from '../../src/components/project/MonacoTabs';
import { ProjectDrawer } from '../../src/components/project/ProjectDrawer';
import { SettingsModal } from '../../src/components/settings/SettingsModal';
import { AuthModal } from '../../src/components/auth/AuthModal';
import { ProjectDiscoveryModal } from '../../src/components/discovery/ProjectDiscoveryModal';
import { LeanAtlasViewer } from '../../src/components/blueprint/LeanAtlasViewer';
import { MenuBar } from '../../src/components/navigation/MenuBar';
import { OutlinePanel } from '../../src/components/shell/OutlinePanel';
import { WorkspaceGrid } from '../../src/components/Layout/WorkspaceGrid';
import { CollaborationPanel } from '../../src/components/collaboration/CollaborationPanel';
import { ErrorBoundary } from '../../src/components/ErrorBoundary';
import { Menu } from '../../src/shared/ui/menu';
import { Button as AriaButton } from 'react-aria-components';
import { useExecution } from '../../src/hooks/useExecution';
import { ROLE_PERMISSIONS } from '../../src/services/auth/roles';
import { setSessionBearerToken } from '../../src/services/auth/api-client';
import { settingsStore } from '../../src/services/settings/settings-store';
import { sidePanelStore } from '../../src/services/shell/side-panel-store';
import { editorTabsStore } from '../../src/services/shell/editor-tabs-store';
import { activityBarStore } from '../../src/services/shell/activity-bar-store';
import { trashService } from '../../src/services/files/trash-service';
import { featureFlagRegistry } from '../../src/services/flags/feature-flag-registry';
import { pyodideBuildService } from '../../src/services/discovery/pyodide-build-service';
import { projectRepository } from '../../src/services/project-repository';
import { ExecutionError } from '../../src/types/execution';
import type { Project } from '../../src/types/projects';
import type { BlueprintNode, BlueprintEdge } from '../../shared/types/blueprint';

class FakeResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

class FakeWorker {
  public onmessage: ((ev: MessageEvent) => void) | null = null;
  public onerror: ((ev: ErrorEvent) => void) | null = null;
  private readonly listeners = new Set<(ev: MessageEvent) => void>();

  constructor() {
    setTimeout(() => this.emit({ type: 'PYODIDE_READY' }), 0);
  }

  private emit(data: unknown) {
    const ev = { data } as MessageEvent;
    this.onmessage?.(ev);
    for (const l of this.listeners) l(ev);
  }
  addEventListener(type: string, fn: (ev: MessageEvent) => void) {
    if (type === 'message') this.listeners.add(fn);
  }
  removeEventListener(type: string, fn: (ev: MessageEvent) => void) {
    if (type === 'message') this.listeners.delete(fn);
  }
  postMessage(msg: { type: string }) {
    if (msg.type === 'WRITE_FILES') {
      setTimeout(() => this.emit({ type: 'FILES_WRITTEN_SUCCESS' }), 0);
    } else if (msg.type === 'EXECUTE') {
      setTimeout(
        () =>
          this.emit({
            type: 'EXECUTION_RESULT',
            payload: { stdout: '42\n', stderr: '', exitCode: 0, durationMs: 2, simulated: false },
          }),
        0,
      );
    }
  }
  terminate() {}
}

class FakeWebSocket {
  public static readonly CONNECTING = 0;
  public static readonly OPEN = 1;
  public static readonly CLOSING = 2;
  public static readonly CLOSED = 3;
  public readyState = FakeWebSocket.OPEN;
  public onopen: (() => void) | null = null;
  public onmessage: ((ev: { data: string }) => void) | null = null;
  public onclose: (() => void) | null = null;
  public onerror: ((ev: unknown) => void) | null = null;
  constructor(public readonly url: string) {
    setTimeout(() => this.onopen?.(), 0);
  }
  addEventListener() {}
  removeEventListener() {}
  send() {}
  close() {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.();
  }
}

const SAMPLE_PROJECT: Project = {
  id: 'proj-wave5-ui',
  name: 'Wave5UI',
  type: 'mixed',
  files: [
    { path: 'src/Main.lean', content: 'theorem foo : True := trivial\n', language: 'lean4', isDirty: true },
    { path: 'src/helper.py', content: 'def helper():\n  return 1\n', language: 'python', isDirty: false },
    { path: 'README.md', content: '# Docs', language: 'text', isDirty: false },
    { path: 'config.json', content: '{}', language: 'json', isDirty: false },
  ],
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

function AppShell({ children }: { readonly children: React.ReactNode }) {
  return (
    <AuthProvider>
      <PyodideProvider>
        <ProjectProvider>{children}</ProjectProvider>
      </PyodideProvider>
    </AuthProvider>
  );
}

describe('Frontend Wave 5 UI Closure (Explorer, Tabs, Drawer, Settings, Auth, Discovery, Atlas, Menu, Grid, ErrorBoundary, useExecution)', () => {
  beforeEach(() => {
    setSessionBearerToken('pg_admin_tok');
    featureFlagRegistry.reset();
    settingsStore.closeModal();
    sidePanelStore.setViewMode('explorer', 'tree');
    trashService.emptyTrash();
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal('WebSocket', FakeWebSocket);
    URL.createObjectURL = vi.fn(() => 'blob:ui-wave5');
    URL.revokeObjectURL = vi.fn();
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    cleanup();
    settingsStore.closeModal();
    featureFlagRegistry.reset();
    trashService.emptyTrash();
    setSessionBearerToken(null);
    vi.unstubAllGlobals();
  });

  it('exercises FileExplorer (multi-select, rename validation/success, drag-drop, changes/list/trash, context menu), TrashView, ArchiveDialog & MonacoTabs', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ authenticated: false, requiresBootstrap: false, userCount: 1 }), { status: 401 })),
    );

    let projCtx!: ReturnType<typeof useProjectContext>;

    function ExplorerTabsHarness() {
      projCtx = useProjectContext();
      return (
        <>
          <FileExplorer onImportZipClick={vi.fn()} />
          <MonacoTabs onNewFileClick={() => void projCtx.createFile('extra.py', 'x=1')} onSplitToggle={vi.fn()} />
        </>
      );
    }

    render(
      <AppShell>
        <ExplorerTabsHarness />
      </AppShell>,
    );

    await act(async () => {
      await projCtx.loadProject(SAMPLE_PROJECT);
      projCtx.openFile('src/helper.py');
      projCtx.openFile('README.md');
    });

    // Multi-select: click, ctrl+click, shift+click
    const readmeNode = screen.getAllByText('README.md')[0]!;
    const cfgNode = screen.getAllByText('config.json')[0]!;
    fireEvent.click(readmeNode);
    fireEvent.click(cfgNode, { ctrlKey: true });
    fireEvent.click(screen.getAllByText('Main.lean')[0]!, { shiftKey: true });

    // Inline rename: double click -> slash error -> duplicate error -> valid rename
    fireEvent.doubleClick(cfgNode);
    const renameInput = screen.getByDisplayValue('config.json');
    fireEvent.change(renameInput, { target: { value: 'bad/name.json' } });
    fireEvent.keyDown(renameInput, { key: 'Enter' });
    expect(screen.getByText(/File name cannot contain slashes/i)).toBeTruthy();

    fireEvent.change(renameInput, { target: { value: 'README.md' } });
    fireEvent.keyDown(renameInput, { key: 'Enter' });
    expect(screen.getByText(/File with this name already exists/i)).toBeTruthy();

    fireEvent.change(renameInput, { target: { value: 'config_v2.json' } });
    fireEvent.keyDown(renameInput, { key: 'Enter' });
    await waitFor(() => expect(screen.getAllByText('config_v2.json').length).toBeGreaterThan(0));

    // Create new file via prompt
    fireEvent.click(screen.getAllByRole('button', { name: /Create new file/i })[0]!);
    const newInput = screen.getByPlaceholderText(/src\/main\.py or Proof\.lean/i);
    fireEvent.change(newInput, { target: { value: 'notes.lean' } });
    fireEvent.submit(newInput.closest('form')!);
    await waitFor(() => expect(screen.getAllByText('notes.lean').length).toBeGreaterThan(0));

    // Context menu -> Preview -> close preview
    fireEvent.contextMenu(screen.getAllByText('README.md')[0]!, { clientX: 40, clientY: 50 });
    await waitFor(() => expect(screen.getByRole('menu', { name: /Explorer Context Menu/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('menuitem', { name: /^Preview$/i }));
    // Context menu -> Rename -> Escape
    fireEvent.contextMenu(screen.getAllByText('README.md')[0]!, { clientX: 40, clientY: 50 });
    fireEvent.click(screen.getByRole('menuitem', { name: /^Rename/i }));
    fireEvent.keyDown(screen.getByDisplayValue('README.md'), { key: 'Escape' });

    // Drag & Drop onto folder 'src'
    const folderSrc = screen.getAllByText('src')[0]!;
    fireEvent.dragStart(screen.getAllByText('README.md')[0]!, { dataTransfer: { setData: vi.fn() } });
    fireEvent.dragOver(folderSrc);
    fireEvent.drop(folderSrc);

    // Create ZIP button
    fireEvent.click(screen.getByRole('button', { name: /Create ZIP Archive/i }));

    // View modes: 'changes' -> 'list' -> 'trash' (restore + empty trash confirm/cancel)
    act(() => sidePanelStore.setViewMode('explorer', 'changes'));
    expect(screen.getByText('Modified Files')).toBeTruthy();

    act(() => sidePanelStore.setViewMode('explorer', 'list'));
    fireEvent.click(screen.getAllByText('src/helper.py')[0]!);

    await act(async () => {
      trashService.moveToTrash('deleted_demo.py', 'print("trash")');
      sidePanelStore.setViewMode('explorer', 'trash');
    });
    await waitFor(() => expect(screen.getByRole('region', { name: 'Trash' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Restore deleted_demo\.py/i }));
    await act(async () => {
      trashService.moveToTrash('perm_del.py', 'print(0)');
    });
    await waitFor(() => expect(screen.getByRole('button', { name: /Empty Trash/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Empty Trash/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Cancel$/i }));
    fireEvent.click(screen.getByRole('button', { name: /Empty Trash/i }));
    fireEvent.click(screen.getByRole('button', { name: /Confirm Empty/i }));
    expect(screen.getByText(/Trash is empty/i)).toBeTruthy();

    // MonacoTabs: context menu Close Others, Close Saved, Copy Path, Middle click, Drag/Drop reorder, Split toggle
    const tabMain = screen.getAllByRole('tab')[0]!;
    fireEvent.contextMenu(tabMain, { clientX: 10, clientY: 10 });
    await waitFor(() => expect(screen.getByRole('menu', { name: /Tab Options/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('menuitem', { name: /Copy Path/i }));
    fireEvent.click(screen.getByRole('button', { name: /Split Editor View/i }));
    fireEvent(tabMain, new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }));
    fireEvent.keyDown(window, { key: 'T', ctrlKey: true, shiftKey: true });

    // ArchiveDialog (valid + invalid preview)
    const onExtract = vi.fn();
    render(
      <>
        <ArchiveDialog
          isOpen={true}
          fileName="good.zip"
          preview={{
            valid: true,
            entries: [{ path: 'a.py', compressedSize: 10, uncompressedSize: 2048, isDirectory: false }],
            totalCompressedSize: 10,
            totalUncompressedSize: 2048,
            compressionRatio: 20,
            errors: [],
          }}
          onExtract={onExtract}
          onClose={vi.fn()}
        />
        <ArchiveDialog
          isOpen={true}
          fileName="evil.zip"
          preview={{
            valid: false,
            entries: [{ path: '../evil.py', compressedSize: 10, uncompressedSize: 2000000, isDirectory: false }],
            totalCompressedSize: 10,
            totalUncompressedSize: 2000000,
            compressionRatio: 200,
            errors: ['Path traversal rejected'],
          }}
          onExtract={vi.fn()}
          onClose={vi.fn()}
        />
      </>,
    );
    fireEvent.click(screen.getAllByRole('button', { name: /Extract to Workspace/i })[0]!);
    expect(onExtract).toHaveBeenCalled();
    expect(screen.getByText(/Path traversal rejected/i)).toBeTruthy();
  });

  it('exercises SettingsModal (all categories, JSON import valid/invalid, reset, undo), AuthModal (bootstrap/login/tokens/users), & ProjectDrawer (create/pin/export/delete)', async () => {
    let authStatusBootstrap = true;
    let isLoggedIn = false;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        const json = (b: unknown, s = 200) =>
          new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json' } });

        if (url.includes('/api/v1/auth/status')) {
          return json({ requiresBootstrap: authStatusBootstrap, envPasscodeConfigured: true, userCount: authStatusBootstrap ? 0 : 1 });
        }
        if (url.includes('/api/v1/auth/bootstrap') && method === 'POST') {
          authStatusBootstrap = false;
          isLoggedIn = true;
          return json({
            authenticated: true,
            token: 'pg_boot_1',
            tokenId: 't-boot',
            user: { id: 'u1', username: 'admin', displayName: 'Admin', role: 'admin', createdAt: '2026-01-01T00:00:00Z' },
            activeRole: 'admin',
            baseRole: 'admin',
            permissions: ROLE_PERMISSIONS.admin,
          });
        }
        if (url.includes('/api/v1/auth/login') && method === 'POST') {
          isLoggedIn = true;
          return json({
            authenticated: true,
            token: 'pg_login_1',
            tokenId: 't-login',
            user: { id: 'u1', username: 'admin', displayName: 'Admin', role: 'admin', createdAt: '2026-01-01T00:00:00Z' },
            activeRole: 'admin',
            baseRole: 'admin',
            permissions: ROLE_PERMISSIONS.admin,
          });
        }
        if (url.includes('/api/v1/auth/me')) {
          if (!isLoggedIn) return json({ detail: 'Unauthorized' }, 401);
          return json({
            authenticated: true,
            requiresBootstrap: false,
            user: { id: 'u1', username: 'admin', displayName: 'Admin', role: 'admin', createdAt: '2026-01-01T00:00:00Z' },
            activeRole: 'admin',
            baseRole: 'admin',
            tokenId: 't-login',
            permissions: ROLE_PERMISSIONS.admin,
          });
        }
        if (url.includes('/api/v1/auth/tokens') && method === 'POST') {
          return json({ id: 'tok-99', rawToken: 'pg_new_secret_tok', name: 'CI Token', role: 'verifier', expiresAt: null });
        }
        if (url.includes('/rotate')) return json({ newRawToken: 'pg_rotated_tok' });
        if (url.includes('/api/v1/auth/tokens')) {
          return json({ tokens: [{ id: 'tok-99', name: 'CI Token', role: 'verifier', revokedAt: null, expiresAt: '2026-12-31T00:00:00Z' }] });
        }
        if (url.includes('/api/v1/auth/users') && method === 'POST') {
          return json({ user: { id: 'u2', username: 'alice', displayName: 'Alice', role: 'verifier', createdAt: '2026-01-01T00:00:00Z' } }, 201);
        }
        if (url.includes('/api/v1/auth/users')) {
          return json({ users: [{ id: 'u2', username: 'alice', displayName: 'Alice', role: 'verifier', createdAt: '2026-01-01T00:00:00Z' }] });
        }
        if (url.includes('/api/v1/auth/switch-role')) {
          return json({ success: true, activeRole: 'verifier', baseRole: 'admin', permissions: ROLE_PERMISSIONS.verifier });
        }
        if (url.includes('/api/v1/settings')) {
          return json({ settings: settingsStore.getSnapshot().settings, editable: true });
        }
        return json({ ok: true });
      }),
    );

    await projectRepository.saveProject(SAMPLE_PROJECT);
    settingsStore.openModal('editor');

    render(
      <AppShell>
        <SettingsModal />
        <AuthModal isOpen={true} onClose={vi.fn()} />
        <ProjectDrawer isOpen={true} onClose={vi.fn()} onOpenZipDialog={vi.fn()} />
      </AppShell>,
    );

    // SettingsModal categories + inputs + Export + Undo + Reset
    await waitFor(() => expect(screen.getByRole('dialog', { name: /Polyglot Studio Settings/i })).toBeTruthy());
    fireEvent.change(screen.getByPlaceholderText(/Search all settings/i), { target: { value: 'YJS' } });
    fireEvent.click(screen.getByRole('button', { name: /^Appearance$/i }));
    fireEvent.click(screen.getByRole('button', { name: /^AI Providers$/i }));
    const providerKeyInput = screen.getAllByPlaceholderText(/Enter API Key/i)[0]!;
    fireEvent.blur(providerKeyInput, { target: { value: 'test-key-123' } });
    fireEvent.click(screen.getByRole('button', { name: /^Feature Flags$/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Toolchain$/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Chat & Prover$/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Privacy & Data$/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Advanced$/i }));
    fireEvent.click(screen.getByRole('button', { name: /Reset All Settings to Defaults/i }));
    fireEvent.click(screen.getByRole('button', { name: /Export JSON/i }));

    // AuthModal bootstrap admin -> then check Users & Tokens tabs
    await waitFor(() => expect(screen.getByLabelText(/Username Admin/i)).toBeTruthy());
    fireEvent.change(screen.getByLabelText(/Username Admin/i), { target: { value: 'admin' } });
    fireEvent.change(screen.getByLabelText(/Password \(min 8 caratteri\)/i), { target: { value: 'StrongAdmin123!' } });
    fireEvent.click(screen.getByRole('button', { name: /Crea Amministratore ed Entra/i }));

    await waitFor(() => expect(screen.getByRole('button', { name: /Token Vault/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Token Vault/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Genera Token/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Genera Token/i }));
    await waitFor(() => expect(screen.getByText('pg_new_secret_tok')).toBeTruthy());
    fireEvent.click(screen.getByTitle(/Ruota token/i));
    fireEvent.click(screen.getByTitle(/Revoca token/i));

    fireEvent.click(screen.getByRole('button', { name: /Utenti & Ruoli/i }));
    await waitFor(() => expect(screen.getByText('@alice')).toBeTruthy());
    fireEvent.change(screen.getByLabelText(/Ruolo utente alice/i), { target: { value: 'admin' } });
    fireEvent.click(screen.getByRole('button', { name: /Elimina utente alice/i }));

    // ProjectDrawer: create python project, pin, export, delete confirm
    fireEvent.click(screen.getByRole('button', { name: /Create New Multi-File Project/i }));
    fireEvent.change(screen.getByPlaceholderText(/My Formal Verification Library/i), { target: { value: 'PyWave5Proj' } });
    fireEvent.click(screen.getByRole('button', { name: /^python$/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Create Project$/i }));
    await waitFor(() => expect(screen.getAllByTitle(/Download ZIP archive/i).length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByTitle(/Download ZIP archive/i)[0]!);
    fireEvent.click(screen.getAllByTitle(/Delete project/i)[0]!);
    fireEvent.click(screen.getByRole('button', { name: /^Confirm$/i }));
  });

  it('exercises ProjectDiscoveryModal (filters, empty reset, pyodide-build), LeanAtlasViewer (enabled/zoom/edges), MenuBar, OutlinePanel, WorkspaceGrid (mobile/desktop), CollaborationPanel, ErrorBoundary, Menu & useExecution', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ packages: [] }), { status: 200 })));
    featureFlagRegistry.set('ENABLE_YJS_COLLABORATION', false);
    pyodideBuildService.setFeatureEnabled(true);

    const atlasNodes: BlueprintNode[] = [
      {
        id: 'n-ver',
        name: 'VerifiedNode',
        kind: 'theorem',
        layer: 0,
        status: 'kernel_verified',
        signature: 'theorem v : True',
        filePath: 'V.lean',
        lineRange: { start: 1, end: 2 },
        code: 'theorem v : True := trivial',
        language: 'lean4',
        kernelCertificate: { verified: true, durationMs: 5, toolchain: 'v4.35.0', signatureSeal: 'SEAL_TIER5' } as BlueprintNode['kernelCertificate'],
      },
      {
        id: 'n-claim',
        name: 'ClaimedNode',
        kind: 'lemma',
        layer: 1,
        status: 'claimed',
        signature: 'lemma c : True',
        filePath: 'C.lean',
        lineRange: { start: 3, end: 4 },
        code: 'sorry',
        language: 'lean4',
      },
    ];
    const atlasEdges: BlueprintEdge[] = [{ from: 'n-ver', to: 'n-claim', kind: 'uses' } as unknown as BlueprintEdge];

    const onSymbol = vi.fn();
    const onMenuAction = vi.fn();
    let execHook!: ReturnType<typeof useExecution>;

    function ExecutionProbe() {
      execHook = useExecution();
      return <div data-testid="exec-state">{execHook.state.isRunning ? 'running' : 'idle'}</div>;
    }

    // Narrow window -> mobile layout + desktop toggle
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 800 });
    activityBarStore.setPosition('right');

    const { rerender } = render(
      <AppShell>
        <MenuBar onOpenCommandPalette={vi.fn()} />
        <OutlinePanel code={'theorem th1 : True := trivial\nlemma l1 : True := trivial\ndef d1 := 1\nstructure S where\n  x : Nat\n'} language="lean4" onSelectSymbol={onSymbol} />
        <LeanAtlasViewer nodes={atlasNodes} edges={atlasEdges} isEnabled={true} onSelectNode={vi.fn()} />
        <ProjectDiscoveryModal isOpen={true} onClose={vi.fn()} onImportProject={vi.fn()} />
        <CollaborationPanel activeDocId="Main.lean" bufferContent="x" />
        <WorkspaceGrid
          language="lean4"
          editorNode={<div>EditorPane</div>}
          infoviewNode={<div>InfoPane</div>}
          outputNode={<div>OutPane</div>}
          pipelineNode={<div>PipePane</div>}
          diffViewerNode={<div>DiffPane</div>}
          isDiffActive={false}
          isExplorerOpen={true}
          fileExplorerNode={<div>ExpPane</div>}
          onToggleExplorer={vi.fn()}
        />
        <Menu
          trigger={<AriaButton type="button">Open ARIA Menu</AriaButton>}
          items={[
            { id: 'act-1', label: 'Run Check', shortcut: 'Ctrl+R', onAction: onMenuAction },
            { id: 'act-2', label: 'Remove', destructive: true, disabled: false },
          ]}
        />
        <ExecutionProbe />
      </AppShell>,
    );

    // OutlinePanel filter & click
    fireEvent.change(screen.getByLabelText(/Filter symbols/i), { target: { value: 'th1' } });
    fireEvent.click(screen.getByText('th1'));
    expect(onSymbol).toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/Filter symbols/i), { target: { value: 'nonexistent_sym' } });
    expect(screen.getByText(/No matching symbols/i)).toBeTruthy();

    // LeanAtlasViewer zoom + node select + 8-edge filter toggle
    fireEvent.click(screen.getByTitle('Zoom In'));
    fireEvent.click(screen.getByTitle('Zoom Out'));
    fireEvent.click(screen.getByTitle('Reset Zoom'));
    fireEvent.click(screen.getByText('VerifiedNode'));
    fireEvent.click(screen.getByText('Fwd · Strict · Proven'));

    // MenuBar open dropdown + command palette trigger
    fireEvent.click(screen.getByRole('button', { name: /Open Command Palette/i }));
    fireEvent.click(screen.getByRole('button', { name: /^File$/i }));

    // ARIA Menu trigger click
    fireEvent.click(screen.getByRole('button', { name: /Open ARIA Menu/i }));
    await waitFor(() => expect(screen.getByText('Run Check')).toBeTruthy());
    fireEvent.click(screen.getByText('Run Check'));
    expect(onMenuAction).toHaveBeenCalled();

    // WorkspaceGrid resize to desktop & drag divider + switch tabs
    act(() => {
      Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1400 });
      window.dispatchEvent(new Event('resize'));
    });
    const sep = screen.queryByRole('separator', { name: /Resize workspace panes/i });
    if (sep) {
      fireEvent.mouseDown(sep, { clientX: 500 });
      fireEvent.mouseMove(window, { clientX: 600 });
      fireEvent.mouseUp(window);
    }
    fireEvent.click(screen.getByRole('button', { name: /Pipeline/i }));

    // ProjectDiscoveryModal ecosystem switches + no-results reset + debounced search
    fireEvent.click(screen.getByRole('button', { name: /Python WASM/i }));
    fireEvent.change(screen.getByPlaceholderText(/Cerca per nome, tag/i), { target: { value: 'zzznomatchzzz' } });
    await waitFor(() => expect(screen.getByText(/Nessun progetto trovato/i)).toBeTruthy(), { timeout: 2500 });
    fireEvent.click(screen.getByRole('button', { name: /Reimposta filtri di ricerca/i }));

    // useExecution success + error branch
    await waitFor(() => expect(execHook).toBeTruthy());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15));
      await execHook.runCode({ language: 'python', code: 'print(42)', timeoutMs: 2000 });
    });
    await act(async () => {
      try {
        await execHook.runCode({ language: 'lean4', code: '', timeoutMs: 2000 });
      } catch (err) {
        expect(err).toBeInstanceOf(ExecutionError);
      }
      execHook.reset();
    });

    // ErrorBoundary fallback catch
    const consoleErrSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    function Boom(): React.JSX.Element {
      throw new Error('Synthetic UI Crash');
    }
    rerender(
      <ErrorBoundary>
        <Boom />
      </ErrorBoundary>,
    );
    expect(screen.getByText('Polyglot Studio Crashed')).toBeTruthy();
    expect(screen.getByText('Synthetic UI Crash')).toBeTruthy();
    consoleErrSpy.mockRestore();
  });
});
