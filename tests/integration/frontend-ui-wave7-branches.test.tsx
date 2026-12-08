// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import * as fflate from 'fflate';
import { App } from '../../src/App';
import { AuthProvider } from '../../src/context/AuthContext';
import { PyodideProvider } from '../../src/context/PyodideContext';
import { ProjectProvider, useProjectContext } from '../../src/context/ProjectContext';
import { StorageProvider, useStorageProvider } from '../../src/context/StorageContext';
import { BlueprintWorkspaceModal } from '../../src/components/collaboration/BlueprintWorkspaceModal';
import { FileExplorer } from '../../src/components/project/FileExplorer';
import { StorageModal } from '../../src/components/storage/StorageModal';
import { AutoCorrectionPanel } from '../../src/components/autocorrect/AutoCorrectionPanel';
import { ChatPanel } from '../../src/components/chat/ChatPanel';
import { FemevDrawer } from '../../src/components/femev/FemevDrawer';
import { CollaborationPanel } from '../../src/components/collaboration/CollaborationPanel';
import { ProposalLoopPanel } from '../../src/components/femev/ProposalLoopPanel';
import { TranslationPanel } from '../../src/components/femev/TranslationPanel';
import { WorkspaceGrid } from '../../src/components/Layout/WorkspaceGrid';
import { InteractionPanel } from '../../src/components/interaction/InteractionPanel';
import { MonacoTabs } from '../../src/components/project/MonacoTabs';
import { ProjectDiscoveryModal } from '../../src/components/discovery/ProjectDiscoveryModal';
import { sharedWorkspaceClient } from '../../src/services/collaboration/blueprint-workspace-client';
import { MonacoYjsAdapter } from '../../src/services/collaboration/monaco-yjs-adapter';
import { chatStore } from '../../src/services/chat/chat-store';
import { featureFlagRegistry } from '../../src/services/flags/feature-flag-registry';
import { settingsStore } from '../../src/services/settings/settings-store';
import { sidePanelStore } from '../../src/services/shell/side-panel-store';
import { editorTabsStore } from '../../src/services/shell/editor-tabs-store';
import { activityBarStore } from '../../src/services/shell/activity-bar-store';
import { executionStore } from '../../src/services/execution/execution-store';
import { localFsProvider, LocalFileSystemProvider } from '../../src/services/storage/local-fs-provider';
import { githubProvider } from '../../src/services/storage/github-provider';
import { tokenVault } from '../../src/services/storage/webcrypto-keystore';
import { pastaLeanBridge } from '../../server/src/services/pastalean/pastalean-bridge';
import { leanFlowBridge } from '../../server/src/services/leanflow/leanflow-bridge';
import { leanScreenBridge } from '../../server/src/services/leanscreen/leanscreen-bridge';
import { leanCertBridge } from '../../server/src/services/leancert/leancert-bridge';
import { ROLE_PERMISSIONS } from '../../src/services/auth/roles';
import type { Project } from '../../src/types/projects';
import type { ArchonWorkspace, BlueprintNode } from '../../shared/types/blueprint';

vi.mock('@monaco-editor/react', () => ({
  __esModule: true,
  default: ({
    value,
    onChange,
    onMount,
    language,
  }: {
    value?: string;
    onChange?: (val: string) => void;
    onMount?: (editor: unknown, monaco: unknown) => void;
    language?: string;
  }) => {
    const mountedRef = React.useRef(false);
    React.useEffect(() => {
      if (!onMount || mountedRef.current) return;
      mountedRef.current = true;
      onMount(
        {
          layout: vi.fn(),
          focus: vi.fn(),
          getModel: () => ({
            getValue: () => value ?? '',
            getWordUntilPosition: () => ({ startColumn: 1, endColumn: 1 }),
          }),
          onDidChangeCursorPosition: (cb: (e: { position: { lineNumber: number; column: number } }) => void) => {
            cb({ position: { lineNumber: 1, column: 1 } });
            return { dispose: vi.fn() };
          },
          addCommand: vi.fn(),
        },
        {
          KeyMod: { CtrlCmd: 2048 },
          KeyCode: { Enter: 3 },
          languages: {
            getLanguages: () => [{ id: 'python' }, { id: 'lean4' }],
            register: vi.fn(),
            setMonarchTokensProvider: vi.fn(),
            setLanguageConfiguration: vi.fn(),
            CompletionItemKind: { Snippet: 27 },
            CompletionItemInsertTextRule: { InsertAsSnippet: 4 },
            InlayHintKind: { Type: 1, Parameter: 2 },
            registerCompletionItemProvider: vi.fn(),
            registerCodeLensProvider: vi.fn(),
            registerInlayHintsProvider: vi.fn(),
          },
        },
      );
    }, [onMount, value]);

    return (
      <textarea
        aria-label={`Monaco ${language ?? 'code'} editor`}
        data-testid="mock-monaco-w7"
        value={value ?? ''}
        onChange={(e) => onChange?.(e.target.value)}
      />
    );
  },
  DiffEditor: ({ original, modified }: { original?: string; modified?: string }) => (
    <div data-testid="mock-diff-w7">
      <span>{original ?? ''}</span>
      <span>{modified ?? ''}</span>
    </div>
  ),
}));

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
    if (msg.type === 'EXECUTE') {
      setTimeout(
        () =>
          this.emit({
            type: 'EXECUTION_RESULT',
            payload: { stdout: 'wave7 py ok\n', stderr: '', exitCode: 0, durationMs: 3, simulated: false },
          }),
        0,
      );
    } else if (msg.type === 'WRITE_FILES') {
      setTimeout(() => this.emit({ type: 'FILES_WRITTEN_SUCCESS' }), 0);
    } else if (msg.type === 'MOUNT_ZIP') {
      setTimeout(() => this.emit({ type: 'ZIP_MOUNTED_SUCCESS' }), 0);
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
  constructor() {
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

function Providers({ children }: { readonly children: React.ReactNode }) {
  return (
    <AuthProvider>
      <PyodideProvider>
        <ProjectProvider>
          <StorageProvider>{children}</StorageProvider>
        </ProjectProvider>
      </PyodideProvider>
    </AuthProvider>
  );
}

const SAMPLE_PROJECT: Project = {
  id: 'proj-wave7-ui',
  name: 'Wave7UI',
  type: 'mixed',
  files: [
    { path: 'src/Main.lean', content: 'theorem t : 1 + 1 = 2 := by sorry\n', language: 'lean4', isDirty: true },
    { path: 'src/helper.py', content: 'def add(a, b):\n    return a + b\n', language: 'python', isDirty: false },
    { path: 'README.md', content: '# readme\n', language: 'text', isDirty: false },
  ],
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

describe('Frontend Wave 7 Branch & Interaction Coverage', () => {
  beforeEach(() => {
    localStorage.clear();
    featureFlagRegistry.reset();
    sidePanelStore.setViewMode('explorer', 'tree');
    executionStore.reset();
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal('WebSocket', FakeWebSocket);
    URL.createObjectURL = vi.fn(() => 'blob:wave7');
    URL.revokeObjectURL = vi.fn();
    Element.prototype.scrollIntoView = vi.fn();
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
  });

  afterEach(() => {
    cleanup();
    featureFlagRegistry.reset();
    tokenVault.clear();
    executionStore.reset();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('covers BlueprintWorkspaceModal WS events, error responses, layer 2+, and AI Agent Seam assignment', async () => {
    const nodes: BlueprintNode[] = [
      {
        id: 'Ax0',
        name: 'BaseDef',
        kind: 'definition',
        language: 'lean4',
        filePath: 'Base.lean',
        lineRange: { start: 1, end: 2 },
        signature: 'def base := 1',
        status: 'kernel_verified',
        code: 'def base := 1',
        contentHash: 'h0',
        complexityWeight: 1,
        layer: 0,
      },
      {
        id: 'Py1',
        name: 'WitnessPy',
        kind: 'python_witness',
        language: 'python',
        filePath: 'witness.py',
        lineRange: { start: 1, end: 3 },
        signature: 'def witness(): return True',
        statement: 'Check empirical invariant',
        status: 'empirically_validated',
        code: 'def witness(): return True',
        contentHash: 'h1',
        complexityWeight: 2,
        layer: 2,
      },
      {
        id: 'Lem3',
        name: 'CulminatingThm',
        kind: 'lemma',
        language: 'lean4',
        filePath: 'Final.lean',
        lineRange: { start: 4, end: 8 },
        signature: 'lemma fin : True := trivial',
        status: 'unproven',
        code: 'lemma fin : True := by sorry',
        contentHash: 'h2',
        complexityWeight: 4,
        layer: 3,
      },
    ];
    const ws: ArchonWorkspace = {
      id: 'ws-w7',
      name: 'Wave7 Blueprint',
      description: 'Multi-layer DAG',
      toolchain: 'v4.35.0',
      repositoryUrl: 'https://example.test/bp',
      nodes,
      edges: [
        { id: 'e1', from: 'Ax0', to: 'Py1', role: 'witness_dependency', description: 'feeds' },
        { id: 'e2', from: 'Py1', to: 'Lem3', role: 'proof_dependency', description: 'proves' },
      ],
      collaborators: [
        { userId: 'u1', userName: 'Ada', userColor: '#10b981', status: 'editing', activeNodeId: 'Ax0', lastSeen: '2026-01-01T00:00:00Z' },
      ],
      roadmap: [{ id: 'm1', title: 'Done Milestone', description: 'Completed', completed: true, targetNodeIds: ['Ax0'] }],
      ledger: [
        {
          seq: 1,
          type: 'node_verified',
          nodeId: 'Ax0',
          timestamp: '2026-01-01T00:00:00Z',
          author: { id: 'u1', name: 'Ada', role: 'human' },
          integrityHash: 'sha256:w7',
          payload: {},
        },
      ],
    };

    let wsSubscriber: ((ev: { type: string; payload: Record<string, unknown> }) => void) | null = null;
    vi.spyOn(sharedWorkspaceClient, 'fetchWorkspaces').mockResolvedValue([
      { id: 'ws-w7', name: 'Wave7 Blueprint', description: 'Multi', nodeCount: 3, verifiedCount: 2, completionPercent: 67 },
    ]);
    vi.spyOn(sharedWorkspaceClient, 'fetchWorkspace').mockResolvedValue(ws);
    vi.spyOn(sharedWorkspaceClient, 'connect').mockImplementation(() => {});
    vi.spyOn(sharedWorkspaceClient, 'subscribe').mockImplementation((cb) => {
      wsSubscriber = cb as (ev: { type: string; payload: Record<string, unknown> }) => void;
      return () => {
        wsSubscriber = null;
      };
    });
    vi.spyOn(sharedWorkspaceClient, 'claimNode').mockResolvedValueOnce({ success: false, message: 'Already locked' });
    vi.spyOn(sharedWorkspaceClient, 'verifyNode').mockResolvedValueOnce({ success: false, message: 'Kernel rejected sorry' });
    vi.spyOn(sharedWorkspaceClient, 'updateCursor').mockImplementation(() => {});

    const onOpenInEditor = vi.fn();
    const { rerender } = render(<BlueprintWorkspaceModal isOpen={false} onClose={vi.fn()} onOpenInEditor={onOpenInEditor} />);
    expect(screen.queryByRole('dialog')).toBeNull();

    rerender(<BlueprintWorkspaceModal isOpen={true} onClose={vi.fn()} onOpenInEditor={onOpenInEditor} />);
    await waitFor(() => expect(screen.getByText('CulminatingThm')).toBeTruthy());

    // Push live WebSocket events via captured subscriber
    act(() => {
      wsSubscriber?.({ type: 'connection_status', payload: { status: 'connected' } });
      wsSubscriber?.({
        type: 'presence_joined',
        payload: {
          presences: [
            { userId: 'u2', userName: 'Alan', userColor: '#f59e0b', status: 'idle', lastSeen: '2026-01-01T00:01:00Z' },
          ],
        },
      });
      wsSubscriber?.({ type: 'node_claimed', payload: { node: { ...nodes[2]!, status: 'claimed', claim: { userId: 'u2', userName: 'Alan', agentType: 'human', claimedAt: '2026-01-01T00:01:00Z' } } } });
      wsSubscriber?.({ type: 'node_verified', payload: { node: { ...nodes[1]!, status: 'kernel_verified' } } });
      wsSubscriber?.({ type: 'workspace_snapshot', payload: { workspace: ws } });
      wsSubscriber?.({ type: 'connection_status', payload: { status: 'disconnected' } });
    });

    // Select Layer 2/3 nodes and trigger upstream/downstream & failed claim/verify paths
    fireEvent.click(screen.getByText('WitnessPy'));
    expect(screen.getByText(/Check empirical invariant/i)).toBeTruthy();

    fireEvent.click(screen.getByText('CulminatingThm'));
    fireEvent.click(screen.getByRole('button', { name: /Claim Obligation/i }));
    await waitFor(() => expect(sharedWorkspaceClient.claimNode).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: /Verify in Kernel/i }));
    await waitFor(() => expect(sharedWorkspaceClient.verifyNode).toHaveBeenCalled());

    // AI Agent Seam tab: Assign unproven node to Leanstral
    fireEvent.click(screen.getByRole('button', { name: /AI Agent Seam/i }));
    const assignBtns = screen.queryAllByRole('button', { name: /Assign to Leanstral/i });
    if (assignBtns[0]) fireEvent.click(assignBtns[0]);

    // Filter by statement text
    fireEvent.click(screen.getByRole('button', { name: /Blueprint DAG/i }));
    fireEvent.change(screen.getByPlaceholderText(/Search theorems/i), { target: { value: 'empirical' } });
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'ws-w7' } });
    fireEvent.click(screen.getByLabelText(/Close blueprint modal/i));
  });

  it('covers FileExplorer viewModes (list/changes/trash), multi-select, inline create/rename, drag-drop move, and ProjectContext edge paths', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const u = String(input);
      if (u.includes('/api/v1/lean/sessions') && u.includes('/verify')) {
        return new Response(JSON.stringify({ stdout: 'ok', stderr: '', exitCode: 0, durationMs: 4, verified: true, simulated: false }), { status: 200 });
      }
      if (u.includes('/api/v1/lean/sessions')) {
        return new Response(JSON.stringify({ session: { id: 'sess-w7' } }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }));

    let projCtx!: ReturnType<typeof useProjectContext>;
    function Harness() {
      projCtx = useProjectContext();
      return <FileExplorer onImportZipClick={vi.fn()} />;
    }

    render(
      <Providers>
        <Harness />
      </Providers>,
    );

    await act(async () => {
      await projCtx.loadProject(SAMPLE_PROJECT);
      projCtx.openFile('src/Main.lean');
      projCtx.openFile('src/helper.py');
    });

    // Multi-select Ctrl+Click & Shift+Click
    const readmeNode = screen.getAllByText('README.md')[0]!;
    const helperNode = screen.getAllByText('helper.py')[0]!;
    fireEvent.click(readmeNode, { ctrlKey: true });
    fireEvent.click(helperNode, { shiftKey: true });

    // Inline create file: empty submit (no-op) -> valid nested file
    fireEvent.click(screen.getByRole('button', { name: /Create new file/i }));
    const newFileInput = screen.getByPlaceholderText('src/main.py or Proof.lean');
    fireEvent.change(newFileInput, { target: { value: ' ' } });
    fireEvent.submit(newFileInput.closest('form')!);
    fireEvent.change(newFileInput, { target: { value: 'src/extra.py' } });
    fireEvent.submit(newFileInput.closest('form')!);
    await waitFor(() => expect(screen.getByText('extra.py')).toBeTruthy());

    // Folder collapse toggle + drag-and-drop file move into folder
    const srcFolder = screen.getAllByText('src')[0]!;
    fireEvent.drop(srcFolder, {
      dataTransfer: { getData: () => 'README.md' },
    });
    fireEvent.click(srcFolder); // undefined -> true
    fireEvent.click(srcFolder); // true -> false (collapsed)
    fireEvent.click(srcFolder); // false -> true (re-expanded)

    // Context menu -> Rename -> submit new name; Preview file
    fireEvent.contextMenu(screen.getAllByText('extra.py')[0]!, { clientX: 30, clientY: 30 });
    await waitFor(() => expect(screen.getByRole('menu', { name: /Explorer Context Menu/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('menuitem', { name: /Rename/i }));
    const renameInput = screen.getByDisplayValue('extra.py');
    fireEvent.change(renameInput, { target: { value: 'renamed.py' } });
    fireEvent.keyDown(renameInput, { key: 'Enter' });
    await waitFor(() => expect(screen.getByText('renamed.py')).toBeTruthy());

    fireEvent.contextMenu(screen.getAllByText('renamed.py')[0]!, { clientX: 30, clientY: 30 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Preview/i }));

    // View modes: list, changes (unsaved dirty indicator), trash
    act(() => {
      sidePanelStore.setViewMode('explorer', 'changes');
    });
    expect(screen.getAllByText(/Main\.lean/i).length).toBeGreaterThan(0);

    act(() => {
      sidePanelStore.setViewMode('explorer', 'list');
    });
    expect(screen.getByText('src/Main.lean')).toBeTruthy();

    await act(async () => {
      await projCtx.deleteFile('src/renamed.py');
    });
    act(() => {
      sidePanelStore.setViewMode('explorer', 'trash');
    });
    const restoreBtns = screen.queryAllByRole('button', { name: /Restore/i });
    if (restoreBtns[0]) fireEvent.click(restoreBtns[0]);

    // ProjectContext remaining branches: invalid ZIP / togglePinProject / delete active tab fallback
    const badZipBytes = fflate.zipSync({ '../evil.py': new Uint8Array([120, 61, 49]) });
    const badZip = new File([badZipBytes as unknown as BlobPart], 'bad.zip', { type: 'application/zip' });
    Object.defineProperty(badZip, 'arrayBuffer', { value: async () => badZipBytes.buffer });

    await act(async () => {
      const badRes = await projCtx.importZipFile(badZip);
      expect(badRes.success).toBe(false);
      await projCtx.togglePinProject(SAMPLE_PROJECT.id);
      await projCtx.createFile('src/Helper2.py', 'x = 1');
      projCtx.openFile('src/Helper2.py');
      await projCtx.deleteFile('src/Helper2.py');
    });
  });

  it('covers StorageModal UI tabs (Local, GitHub Auth/Vault, Device Flow, Commit & Push) and StorageContext failure paths', async () => {
    let storCtx!: ReturnType<typeof useStorageProvider>;
    let projCtx!: ReturnType<typeof useProjectContext>;

    function Bridge() {
      storCtx = useStorageProvider();
      projCtx = useProjectContext();
      return <StorageModal />;
    }

    vi.spyOn(LocalFileSystemProvider, 'isSupported').mockReturnValue(false);
    vi.spyOn(localFsProvider, 'promptSelectDirectory').mockResolvedValue({ success: true, data: { folderName: 'disk-proj' } } as never);
    vi.spyOn(localFsProvider, 'readProjectFromDirectory').mockResolvedValue({ success: false, error: { code: 'NOT_FOUND', message: 'Empty' } } as never);
    vi.spyOn(localFsProvider, 'saveProject').mockResolvedValue({ success: true } as never);
    vi.spyOn(localFsProvider, 'checkSyncStatus').mockResolvedValue({ status: 'synced', diffs: [] } as never);

    vi.spyOn(tokenVault, 'getStoredPayload').mockReturnValue({ iv: 'iv', salt: 's', ciphertext: 'c' } as never);
    vi.spyOn(tokenVault, 'decrypt').mockRejectedValueOnce(new Error('Bad passphrase')).mockResolvedValue('ghp_ok');
    vi.spyOn(tokenVault, 'encrypt').mockImplementation(async (token: string) => {
      tokenVault.setActiveToken(token);
      return { iv: 'iv', salt: 's', ciphertext: 'c' } as never;
    });
    vi.spyOn(githubProvider, 'getUserProfile').mockResolvedValue({ success: true, data: { login: 'ada', name: 'Ada Lovelace', avatarUrl: 'https://example.test/a.png' } } as never);
    vi.spyOn(githubProvider, 'listRepositories').mockResolvedValue({
      success: true,
      data: [{ id: 1, fullName: 'ada/lean-repo', isPrivate: true, defaultBranch: 'main' }],
    } as never);
    vi.spyOn(githubProvider, 'commitAndPush')
      .mockResolvedValueOnce({ success: false, error: { code: 'FORBIDDEN', message: 'Protected branch' } } as never)
      .mockResolvedValueOnce({ success: true, data: { commitSha: 'deadbeef1234', filesCommitted: 3 } } as never);
    vi.spyOn(githubProvider, 'pullProject').mockResolvedValue({ success: true, data: SAMPLE_PROJECT } as never);
    vi.spyOn(githubProvider, 'checkSyncStatus').mockResolvedValue({ status: 'synced', diffs: [] } as never);
    vi.spyOn(githubProvider, 'initiateDeviceFlow').mockResolvedValue({
      success: true,
      data: {
        device_code: 'dc-1',
        user_code: 'ABCD-1234',
        verification_uri: 'https://github.com/login/device',
        expires_in: 900,
        interval: 60,
      },
    } as never);
    vi.spyOn(githubProvider, 'pollDeviceToken').mockResolvedValue({
      success: true,
      data: { error: 'authorization_pending' },
    } as never);

    render(
      <Providers>
        <Bridge />
      </Providers>,
    );

    await act(async () => {
      await projCtx.loadProject(SAMPLE_PROJECT);
      storCtx.openStorageModal();
    });

    // Local tab: unsupported notice -> attach folder -> save now -> disconnect
    expect(screen.getByText(/File System Access API is not enabled/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Attach Local Folder/i }));
    await waitFor(() => expect(screen.getByText(/Connected: disk-proj/i)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Save Now to Disk/i }));
    await waitFor(() => expect(localFsProvider.saveProject).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: /Disconnect/i }));

    // Commit tab unauthenticated -> redirects to GitHub tab
    fireEvent.click(screen.getByRole('button', { name: /GitHub Sync & Commit/i }));
    expect(screen.getByText(/GitHub Authentication Required/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Go to Authentication/i }));

    // GitHub tab: Reset stored vault -> Device flow start -> Copy code -> Cancel -> PAT validation errors -> Save -> Lock -> Unlock fail/success
    fireEvent.click(screen.getByRole('button', { name: /Reset \/ Clear Stored Vault/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Start Device Login/i })).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: /Start Device Login/i }));
    await waitFor(() => expect(screen.getByText('ABCD-1234')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Copy Code/i }));
    fireEvent.click(screen.getByRole('button', { name: /Cancel/i }));

    // PAT empty / short passphrase / valid save
    fireEvent.click(screen.getByRole('button', { name: /Encrypt & Save into Vault/i }));
    expect(screen.getByText(/Personal Access Token cannot be empty/i)).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText(/GitHub Token/i), { target: { value: 'ghp_valid' } });
    fireEvent.change(screen.getByPlaceholderText(/Choose Master Passphrase/i), { target: { value: '12' } });
    fireEvent.click(screen.getByRole('button', { name: /Encrypt & Save into Vault/i }));
    expect(screen.getByText(/Master passphrase must have at least 4 characters/i)).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText(/Choose Master Passphrase/i), { target: { value: 'passphrase123' } });
    fireEvent.click(screen.getByRole('button', { name: /Encrypt & Save into Vault/i }));
    await waitFor(() => expect(screen.getByText(/@ada \(Authenticated\)/i)).toBeTruthy());

    // Commit & Push error then success + Pull from remote
    fireEvent.click(screen.getByRole('button', { name: /GitHub Sync & Commit/i }));
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'ada/lean-repo' } });
    await waitFor(() => expect(screen.getByText(/GitHub \(ada\/lean-repo@main\)/i)).toBeTruthy());
    const pushBtn = screen.getByRole('button', { name: /Commit & Push Atomically/i }) as HTMLButtonElement;
    expect(pushBtn.disabled).toBe(false);
    fireEvent.click(pushBtn);
    await waitFor(() => expect(githubProvider.commitAndPush).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: /Commit & Push Atomically/i }));
    await waitFor(() => expect(screen.getByText(/Successfully pushed commit deadbee/i)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Pull from Remote/i }));

    // Lock vault -> bad unlock -> Sign out -> close modal
    fireEvent.click(screen.getByRole('button', { name: /GitHub Auth & Vault/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Lock$/i }));
    await waitFor(() => expect(screen.getByPlaceholderText('Master Passphrase')).toBeTruthy());
    fireEvent.change(screen.getByPlaceholderText('Master Passphrase'), { target: { value: 'wrong' } });
    fireEvent.click(screen.getByRole('button', { name: /Unlock Vault/i }));
    await waitFor(() => expect(screen.getByText(/Incorrect passphrase/i)).toBeTruthy());
  });

  it('covers AutoCorrectionPanel, ChatPanel, FemevDrawer, CollaborationPanel, ProposalLoopPanel & TranslationPanel edge branches', async () => {
    // 1. AutoCorrectionPanel: local fallback, L1 Lean individual apply, L2 error, L3 503, L4 no consent & 403, L5 503 & kernelVerified:false
    let mode: 'fallback' | '503' | '403' | 'cas-fail' | 'throw' = 'fallback';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const u = String(input);
        if (mode === 'throw') throw new Error('Network dropped');
        if (mode === '503') return new Response(JSON.stringify({ message: 'Offline', title: 'FEATURE_DISABLED', detail: 'Disabled by policy' }), { status: 503 });
        if (mode === '403') return new Response(JSON.stringify({ message: 'Forbidden' }), { status: 403 });
        if (mode === 'cas-fail') return new Response(JSON.stringify({ result: { kernelVerified: false, error: 'Axiom mismatch' } }), { status: 200 });
        if (u.includes('/api/v1/proof/proposal-loop')) {
          return new Response(
            JSON.stringify({
              proved: true,
              terminationReason: 'PROVED',
              totalIterations: 2,
              totalCostUsd: 0.04,
              totalTimeMs: 1200,
              candidateProof: 'by omega',
              lessons: [{ id: 'l1', iteration: 1, errorClass: 'UNSOLVED_GOAL', lesson: 'Use omega on Nat linear arithmetic' }],
            }),
            { status: 200 },
          );
        }
        if (u.includes('/api/v1/translation/lp2')) {
          return new Response(JSON.stringify({ translatedCode: 'def double_lp2 (n : Int) := n * 2', lossyWarning: 'Mutation stripped' }), { status: 200 });
        }
        if (u.includes('/api/v1/translation/fidelity-check')) {
          return new Response(
            JSON.stringify({
              passed: true,
              checks: { definitionalRfl: true, lungoAssurance: true, differentialPassed: 20, differentialTotal: 20 },
              differentialRows: [{ input: 3, py: '6', lean: '6', match: true }],
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ detail: 'bad request', message: 'Cannot repair' }), { status: 400 });
      }),
    );

    const onCloseAc = vi.fn();
    const onApplyFix = vi.fn();
    const { rerender } = render(
      <AutoCorrectionPanel isOpen={true} onClose={onCloseAc} currentCode={'import sys\ndef g():\n  return 1'} language="python" onApplyFix={onApplyFix} />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Run Deterministic Ruff Fixer/i }));
    await waitFor(() => expect(screen.getByText(/deterministic engine/i)).toBeTruthy());

    rerender(
      <AutoCorrectionPanel
        isOpen={true}
        onClose={onCloseAc}
        currentCode={'theorem t : True := by sorry'}
        language="lean4"
        onApplyFix={onApplyFix}
        compilerOutput="Try this: trivial"
      />,
    );
    const singleApply = screen.queryAllByRole('button', { name: /^Apply$/i });
    if (singleApply[0]) fireEvent.click(singleApply[0]);
    fireEvent.click(screen.getByRole('button', { name: /L2\s*Feedback-Loop/i }));
    fireEvent.click(screen.getByRole('button', { name: /Run Feedback-Loop Auto-Repair/i }));
    await waitFor(() => expect(screen.getByText(/Cannot repair/i)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /L3\s*Specialized Models/i }));
    mode = '503';
    fireEvent.click(screen.getByRole('button', { name: /Run Specialized Model Repair/i }));
    await waitFor(() => expect(screen.getByText(/Offline/i)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /L4\s*Cloud Metaprogramming/i }));
    fireEvent.click(screen.getByText(/I consent to sending this proof buffer/i));
    mode = '403';
    fireEvent.click(screen.getByRole('button', { name: /Execute AXLE Cloud Repair/i }));
    await waitFor(() => expect(screen.getByText(/CONSENT_REQUIRED/i)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /L5\s*Certified CAS/i }));
    mode = '503';
    fireEvent.click(screen.getByRole('button', { name: /Certify Algebraic Goal via Veriphy/i }));
    await waitFor(() => expect(screen.getByText(/SageMath 10\.x binary not found/i)).toBeTruthy());
    mode = 'cas-fail';
    fireEvent.click(screen.getByRole('button', { name: /Certify Algebraic Goal via Veriphy/i }));
    await waitFor(() => expect(screen.getByText(/Axiom mismatch/i)).toBeTruthy());
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onCloseAc).toHaveBeenCalled();
    cleanup();

    // 2. ChatPanel: SpeculativeProbeCard, ToolCallCard, DiffPreviewModal, Apply/Reject, Delete session
    const sess = chatStore.createNewSession('Wave7 Chat');
    sess.messages.push({
      id: 'msg-w7-asst',
      role: 'assistant',
      content: 'Probe result ready',
      timestamp: Date.now(),
      toolCalls: [
        {
          id: 'tc-probe',
          name: 'polyglot_probe_tactic',
          status: 'completed',
          durationMs: 12,
          args: { text: 'omega' },
          result: { valid: true, goalsBefore: ['1 goal\n⊢ n + 0 = n'], goalsAfter: [], durationMs: 12 },
        },
        {
          id: 'tc-generic',
          name: 'lean_search',
          status: 'error',
          durationMs: 5,
          args: { q: 'Nat.add' },
          result: { hits: [] },
        },
      ],
      proposedDiff: {
        path: 'src/Main.lean',
        originalContent: 'theorem t : 1 + 1 = 2 := by sorry\n',
        proposedContent: 'theorem t : 1 + 1 = 2 := by omega\n',
        applied: false,
      },
    });
    featureFlagRegistry.set('ENABLE_AGENTIC_AUTOMATION', true);

    render(
      <Providers>
        <ChatPanel />
      </Providers>,
    );
    fireEvent.click(screen.getByRole('button', { name: /lean_search/i }));
    fireEvent.click(screen.getByRole('button', { name: /Inspect Diff/i }));
    expect(screen.getByRole('dialog', { name: /Inspect Proposed Code Diff/i })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Reject/i }));
    fireEvent.click(screen.getByRole('button', { name: /Apply this tactic/i }));
    fireEvent.change(screen.getByLabelText(/Select Model/i), { target: { value: 'gemini-2.5-pro' } });
    fireEvent.click(screen.getByTitle(/Autonomous Mode/i));
    fireEvent.click(screen.getByTitle(/Show Sessions/i));
    const delButtons = screen.queryAllByTitle(/Delete Session/i);
    if (delButtons[0]) fireEvent.click(delButtons[0]);
    cleanup();

    // 3. CollaborationPanel (disabled -> auth_error -> peers) & ProposalLoopPanel & TranslationPanel
    featureFlagRegistry.set('ENABLE_YJS_COLLABORATION', false);
    const { rerender: rerenderCollab } = render(<CollaborationPanel activeDocId="Main.lean" />);
    expect(screen.getByText(/Real-time collaboration is disabled by policy flag/i)).toBeTruthy();
    featureFlagRegistry.set('ENABLE_YJS_COLLABORATION', true);
    vi.spyOn(MonacoYjsAdapter, 'connectSession').mockRejectedValueOnce(new Error('Invalid room token'));
    rerenderCollab(<CollaborationPanel activeDocId="Main.lean" />);
    fireEvent.change(screen.getByLabelText(/Display Name/i), { target: { value: 'Noether' } });
    fireEvent.change(screen.getByLabelText(/Access Token/i), { target: { value: 'bad-tok' } });
    fireEvent.click(screen.getByRole('button', { name: /^Connect$/i }));
    await waitFor(() => expect(screen.getByText(/Invalid room token/i)).toBeTruthy());
    cleanup();

    // ProposalLoopPanel 503 FEATURE_DISABLED -> 200 PROVED
    mode = '503';
    render(<ProposalLoopPanel />);
    fireEvent.click(screen.getByRole('button', { name: /Run Proposal Loop/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Apri Feature Flags/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Apri Feature Flags/i }));
    mode = 'fallback';
    fireEvent.click(screen.getByRole('button', { name: /Run Proposal Loop/i }));
    await waitFor(() => expect(screen.getByText(/CANDIDATE_CLOSED/i)).toBeTruthy());
    expect(screen.getByText(/Use omega on Nat linear arithmetic/i)).toBeTruthy();
    cleanup();

    // TranslationPanel: 503 -> LP2 toggle -> Check Fidelity 200
    mode = '503';
    render(<TranslationPanel />);
    fireEvent.click(screen.getByRole('button', { name: /Check Fidelity/i }));
    await waitFor(() => expect(screen.getByText(/FIDELITY_FAILED/i)).toBeTruthy());
    mode = 'fallback';
    fireEvent.click(screen.getByRole('button', { name: /Using PastaLean\/Lungo/i }));
    await waitFor(() => expect(screen.getByText(/LOSSY_TRANSLATION/i)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Check Fidelity/i }));
    await waitFor(() => expect(screen.getByText(/FIDELITY_CONFIRMED/i)).toBeTruthy());
    cleanup();

    // 4. FemevDrawer error catch branches
    vi.spyOn(pastaLeanBridge, 'generateTwoFileBundle').mockRejectedValueOnce(new Error('AST fail'));
    vi.spyOn(leanFlowBridge, 'formalize').mockRejectedValueOnce(new Error('Lemex down'));
    vi.spyOn(leanCertBridge, 'verifyNumeric').mockRejectedValueOnce(new Error('Interval fail'));
    render(<FemevDrawer isOpen={true} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /^PastaLean$/i }));
    fireEvent.click(screen.getByRole('button', { name: /Translate AST/i }));
    fireEvent.click(screen.getByRole('button', { name: /LeanFlow & LaTeX/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Formalize$/i }));
    fireEvent.click(screen.getByRole('button', { name: /^LeanCert$/i }));
    fireEvent.click(screen.getByRole('button', { name: /Verify Bounds/i }));
    await waitFor(() => expect(leanCertBridge.verifyNumeric).toHaveBeenCalled());
  });

  it('covers WorkspaceGrid (mobile + desktop resize + diff), InteractionPanel, MonacoTabs & ProjectDiscoveryModal', async () => {
    // WorkspaceGrid: invalid localStorage fallback + desktop split drag + narrow mobile view
    localStorage.setItem('polyglot_workspace_layout_v1', '{bad json');
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
    activityBarStore.setActiveActivity('explorer');
    sidePanelStore.setCollapsed(false);

    const { rerender } = render(
      <WorkspaceGrid
        language="lean4"
        editorNode={<div data-testid="ed-node">Editor</div>}
        infoviewNode={<div data-testid="iv-node">Infoview</div>}
        outputNode={<div data-testid="out-node">Output</div>}
        fileExplorerNode={<div data-testid="fe-node">Explorer</div>}
        isExplorerOpen={true}
        onToggleExplorer={vi.fn()}
        tabsNode={<div>Tabs</div>}
        pipelineNode={<div data-testid="pipe-node">Pipeline</div>}
        breadcrumbsNode={<div>Breadcrumbs</div>}
        diffViewerNode={<div data-testid="diff-node">Diff</div>}
        isDiffActive={true}
      />,
    );
    expect(screen.getByTestId('diff-node')).toBeTruthy();
    const sep = screen.getByRole('separator', { name: /Resize workspace panes/i });
    fireEvent.mouseDown(sep, { clientX: 500 });
    fireEvent.mouseMove(window, { clientX: 600 });
    fireEvent.mouseUp(window);
    fireEvent.click(screen.getByRole('button', { name: /Pipeline/i }));
    fireEvent.click(screen.getByRole('button', { name: /Output Console/i }));

    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 480 });
    fireEvent(window, new Event('resize'));
    rerender(
      <WorkspaceGrid
        language="python"
        editorNode={<div>Ed</div>}
        infoviewNode={<div>Iv</div>}
        outputNode={<div>Out</div>}
        pipelineNode={<div>Pipe</div>}
      />,
    );
    cleanup();
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });

    // InteractionPanel: template select, policy select, Enter key expand, unverified lean step
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('/api/v1/lean/execute')) {
        return new Response(JSON.stringify({ stdout: '', stderr: 'sorry found', exitCode: 1, durationMs: 8, verified: false, simulated: false }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }));
    render(
      <Providers>
        <InteractionPanel />
      </Providers>,
    );
    const selects = screen.getAllByRole('combobox');
    fireEvent.change(selects[0]!, { target: { value: '1' } });
    fireEvent.change(selects[1]!, { target: { value: 'continue' } });
    fireEvent.click(screen.getByRole('button', { name: /Run Pipeline/i }));
    await waitFor(() => expect(screen.getByRole('status')).toBeTruthy());
    const stepHeaders = screen.getAllByRole('button', { name: /Step 1/i });
    fireEvent.keyDown(stepHeaders[0]!, { key: 'Enter' });
    fireEvent.click(screen.getByRole('button', { name: /Session Data/i }));
    cleanup();

    // MonacoTabs: Close Saved, Copy Path, middle-click close, split toggle
    let projCtx!: ReturnType<typeof useProjectContext>;
    function TabsHarness() {
      projCtx = useProjectContext();
      return <MonacoTabs onNewFileClick={vi.fn()} onSplitToggle={vi.fn()} />;
    }
    render(
      <Providers>
        <TabsHarness />
      </Providers>,
    );
    await act(async () => {
      await projCtx.loadProject(SAMPLE_PROJECT);
      projCtx.openFile('src/helper.py');
      projCtx.openFile('README.md');
    });
    const tabs = screen.getAllByRole('tab');
    fireEvent.contextMenu(tabs[0]!, { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Copy Path/i }));
    fireEvent.contextMenu(tabs[0]!, { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Close Saved/i }));
    fireEvent.click(screen.getByLabelText(/Split Editor View/i));
    const leftTabs = screen.queryAllByRole('tab');
    if (leftTabs[0]) {
      fireEvent(leftTabs[0], new MouseEvent('auxclick', { bubbles: true, button: 1 }));
    }
    cleanup();

    // ProjectDiscoveryModal: category filter, ecosystem toggle, empty search reset, Escape
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ packages: [] }), { status: 200 })));
    const onCloseDisc = vi.fn();
    render(<ProjectDiscoveryModal isOpen={true} onClose={onCloseDisc} onImportProject={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /^Lean 4$/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Python WASM$/i }));
    fireEvent.click(screen.getByRole('button', { name: /Tutti/i }));
    const searchInput = screen.getByPlaceholderText(/Cerca per nome, tag/i);
    fireEvent.change(searchInput, { target: { value: 'zzzz_nonexistent_pkg_w7' } });
    await waitFor(() => expect(screen.getByText(/Nessun progetto trovato/i)).toBeTruthy(), { timeout: 1500 });
    fireEvent.click(screen.getByRole('button', { name: /Reimposta filtri di ricerca/i }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onCloseDisc).toHaveBeenCalled();
  });

  it('covers AppShell remaining drawers, views, mobile thumb bar, and auth-required execution CTA', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const u = String(input);
        if (u.includes('/api/v1/auth/status')) {
          return new Response(JSON.stringify({ requiresBootstrap: false, envPasscodeConfigured: false, userCount: 1 }), { status: 200 });
        }
        if (u.includes('/api/v1/auth/me')) {
          return new Response(JSON.stringify({ authenticated: false, permissions: ROLE_PERMISSIONS.viewer }), { status: 401 });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );

    render(<App />);
    await waitFor(() => expect(screen.getByText(/POLYGLOT CODE STUDIO/i)).toBeTruthy());

    // Execute Lean while unauthenticated -> shows AUTH_REQUIRED error & CTA button
    fireEvent.click(screen.getByRole('button', { name: /Verify Proof/i }));
    await waitFor(() => expect(screen.getByText(/Autenticazione richiesta/i)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Apri Login \/ Cambia Ruolo/i }));

    // Open left dock and switch through workbench dock tabs
    fireEvent.click(screen.getByRole('button', { name: /Toggle Workbench Dock/i }));
    for (const tabName of ['Chat', 'LSpec', 'Pipeline', 'Archon', 'DAG', 'Files']) {
      fireEvent.click(screen.getByRole('button', { name: tabName }));
    }

    // Open Diff mode & Collab drawer
    fireEvent.click(screen.getByRole('button', { name: /Toggle Diff Viewer/i }));
    fireEvent.click(screen.getByRole('button', { name: /Toggle Real-Time Collaboration/i }));

    // NavigationDrawer workbench tools: open FEMEV drawer & Auto-Correction
    fireEvent.click(screen.getByRole('button', { name: /Apri menu navigazione/i }));
    fireEvent.click(screen.getByRole('button', { name: /FEMEV Drawer/i }));
    await waitFor(() => expect(screen.getByText(/FEMEV Epistemic Workflow/i)).toBeTruthy(), { timeout: 5000 });
    fireEvent.click(screen.getByTitle(/Close Drawer/i));

    // Mobile bottom bar navigation (Notebook / Femev / Altro / Editor)
    fireEvent.click(screen.getByRole('button', { name: /Vai al notebook/i }));
    fireEvent.click(screen.getByRole('button', { name: /Vai a Femev/i }));
    fireEvent.click(screen.getByRole('button', { name: /Altre sezioni/i }));
    fireEvent.click(screen.getByRole('button', { name: /Chiudi menu navigazione/i }));
    fireEvent.click(screen.getByRole('button', { name: /Vai all'editor/i }));
  });
});
