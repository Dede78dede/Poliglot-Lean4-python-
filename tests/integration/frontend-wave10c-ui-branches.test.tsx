// @vitest-environment jsdom
/**
 * Wave 10C: Deep Branch Coverage for UI Panels, Modals, Explorer, Tabs & App Shell
 *
 * Strictly zero mocks on verification-formula, session-manager, policy, zip-validator, or proof-outcome.
 */

import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@monaco-editor/react', () => {
  const MockEditor = ({
    value,
    onChange,
  }: {
    value: string;
    onChange?: (v: string) => void;
  }) => (
    <textarea
      data-testid="mock-monaco-editor"
      value={value}
      onChange={(e) => onChange?.(e.target.value)}
    />
  );
  const MockDiffEditor = ({ original, modified }: { original: string; modified: string }) => (
    <div data-testid="mock-monaco-diff" data-orig={original} data-mod={modified} />
  );
  return { default: MockEditor, Editor: MockEditor, DiffEditor: MockDiffEditor };
});

import { AutoCorrectionPanel } from '../../src/components/autocorrect/AutoCorrectionPanel';
import { FileExplorer } from '../../src/components/project/FileExplorer';
import { MonacoTabs } from '../../src/components/project/MonacoTabs';
import { BlueprintWorkspaceModal } from '../../src/components/collaboration/BlueprintWorkspaceModal';
import { AuthModal } from '../../src/components/auth/AuthModal';
import { App } from '../../src/App';
import { AuthProvider } from '../../src/context/AuthContext';
import { PyodideProvider } from '../../src/context/PyodideContext';
import { ProjectProvider, useProjectContext } from '../../src/context/ProjectContext';
import { StorageProvider } from '../../src/context/StorageContext';
import * as apiClient from '../../src/services/auth/api-client';
import { APP_ROLES } from '../../shared/auth/roles';
import { sidePanelStore } from '../../src/services/shell/side-panel-store';
import { editorTabsStore } from '../../src/services/shell/editor-tabs-store';
import { trashService } from '../../src/services/files/trash-service';
import { archiveService } from '../../src/services/files/archive-service';
import { sharedWorkspaceClient } from '../../src/services/collaboration/blueprint-workspace-client';
import { executionStore } from '../../src/services/execution/execution-store';
import * as leanExecutor from '../../src/services/lean-executor';

describe('Wave 10C — UI Modals, Explorer, Tabs & App Shell Branch Coverage', () => {
  beforeEach(() => {
    localStorage.clear();
    if (!URL.createObjectURL) {
      URL.createObjectURL = vi.fn().mockReturnValue('blob:mock');
    } else {
      vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock');
    }
    if (!URL.revokeObjectURL) {
      URL.revokeObjectURL = vi.fn();
    } else {
      vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    }
    Object.assign(navigator, {
      clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
    Element.prototype.scrollIntoView = vi.fn();
    HTMLAnchorElement.prototype.click = vi.fn();
    if (!globalThis.ResizeObserver) {
      globalThis.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      } as unknown as typeof ResizeObserver;
    }
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    apiClient.setSessionBearerToken(null);
    sidePanelStore.setViewMode('explorer', 'tree');
    executionStore.reset();
    trashService.emptyTrash();
  });

  it('covers AutoCorrectionPanel L1..L5 python & lean4 branches, consent guard, errors & preview apply', async () => {
    const fetchSpy = vi.spyOn(apiClient, 'authorizedFetch');
    const onClose = vi.fn();
    const onApplyFix = vi.fn();

    // Closed state renders null
    const closed = render(
      <AutoCorrectionPanel
        isOpen={false}
        onClose={onClose}
        currentCode="x=1"
        language="python"
        onApplyFix={onApplyFix}
      />,
    );
    expect(closed.container.firstChild).toBeNull();
    closed.unmount();

    // Python mode L1..L3
    const pyView = render(
      <AutoCorrectionPanel
        isOpen={true}
        onClose={onClose}
        currentCode="import unused\ndef f(x=[]): return x\n"
        language="python"
        onApplyFix={onApplyFix}
      />,
    );

    // L1 API ok
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ result: { correctedCode: 'def f():\n    return []', appliedRules: ['F401'], engine: 'ruff' } }),
        { status: 200 },
      ),
    );
    fireEvent.click(screen.getByRole('checkbox'));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run Deterministic Ruff Fixer/i }));
    });
    await waitFor(() => expect(screen.getByText(/L1 Python: Applied 1 rule/i)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Apply Fix to Workspace/i }));
    expect(onApplyFix).toHaveBeenCalledWith('def f():\n    return []');

    // L1 API non-ok -> local deterministic fallback
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 500 }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run Deterministic Ruff Fixer/i }));
    });
    await waitFor(() => expect(screen.getByText(/via deterministic engine/i)).toBeTruthy());

    // L1 throws
    fetchSpy.mockRejectedValueOnce(new Error('network timeout'));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run Deterministic Ruff Fixer/i }));
    });
    await waitFor(() => expect(screen.getByText(/network timeout/i)).toBeTruthy());

    // L2 Python feedback ok + throw
    fireEvent.click(screen.getByRole('button', { name: /L2/i }));
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          result: { repairedCode: 'def f() -> list[int]: return []', appliedFixes: ['ret'], diagnostics: [] },
        }),
        { status: 200 },
      ),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run Feedback-Loop Auto-Repair/i }));
    });
    await waitFor(() => expect(screen.getByText(/L2 Python: Injected 1/i)).toBeTruthy());

    // L3 Python PyFixer contract pass then contract fail
    fireEvent.click(screen.getByRole('button', { name: /L3/i }));
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          result: {
            repairedCode: 'def f() -> None: pass',
            contractGatePassed: true,
            workerReports: [{ workerName: 'SyntaxSurgeon', description: 'Clean AST' }],
          },
        }),
        { status: 200 },
      ),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run Specialized Model Repair/i }));
    });
    await waitFor(() => expect(screen.getByText(/PASSED \(0 divergence/i)).toBeTruthy());

    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          result: {
            repairedCode: 'broken',
            contractGatePassed: false,
            workerReports: [],
            reason: 'Semantic drift detected',
          },
        }),
        { status: 200 },
      ),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run Specialized Model Repair/i }));
    });
    await waitFor(() => expect(screen.getByText(/Semantic drift detected/i)).toBeTruthy());

    // Escape closes
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
    pyView.unmount();

    // Lean 4 mode L1..L5
    const leanView = render(
      <AutoCorrectionPanel
        isOpen={true}
        onClose={onClose}
        currentCode={'theorem t : 1 = 1 := by\n  sorry'}
        language="lean4"
        onApplyFix={onApplyFix}
        compilerOutput={'line 2: Try this: rfl'}
      />,
    );

    // L1 Quick Fix
    const applyQuick = screen.queryByRole('button', { name: /^Apply$/i });
    if (applyQuick) {
      fireEvent.click(applyQuick);
    }
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Fix All in File/i }));
    });
    expect(screen.getByText(/L1 Lean 4: Elaborated/i)).toBeTruthy();

    // L2 LeanProbe 200, 503, 500
    fireEvent.click(screen.getByRole('button', { name: /L2/i }));
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '5' } });
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ result: { repairedCode: 'theorem t : 1 = 1 := by rfl', attempts: 1, closedBy: 'rfl' } }),
        { status: 200 },
      ),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run Feedback-Loop Auto-Repair/i }));
    });
    await waitFor(() => expect(screen.getByText(/L2 LeanProbe: Declaration verified/i)).toBeTruthy());

    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 503 }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run Feedback-Loop Auto-Repair/i }));
    });
    await waitFor(() => expect(screen.getByText(/LeanProbe compiler daemon offline/i)).toBeTruthy());

    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ message: 'REPL crash' }), { status: 500 }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run Feedback-Loop Auto-Repair/i }));
    });
    await waitFor(() => expect(screen.getByText(/REPL crash/i)).toBeTruthy());

    // L3 Leanstral ok + offline
    fireEvent.click(screen.getByRole('button', { name: /L3/i }));
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ result: { repairedProof: 'by decide' } }), { status: 200 }),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run Specialized Model Repair/i }));
    });
    await waitFor(() => expect(screen.getByText(/L3 Leanstral 1.5/i)).toBeTruthy());

    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 503 }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run Specialized Model Repair/i }));
    });
    await waitFor(() => expect(screen.getByText(/Leanstral local daemon offline/i)).toBeTruthy());

    // L4 AXLE consent -> 403, 429, 200, 500
    fireEvent.click(screen.getByRole('button', { name: /L4/i }));
    fireEvent.click(screen.getByRole('checkbox'));
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 403 }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Execute AXLE Cloud Repair/i }));
    });
    await waitFor(() => expect(screen.getByText(/HTTP 403 CONSENT_REQUIRED/i)).toBeTruthy());

    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ retryAfter: 30 }), { status: 429 }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Execute AXLE Cloud Repair/i }));
    });
    await waitFor(() => expect(screen.getByText(/Retry after 30s/i)).toBeTruthy());

    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ result: { repairedProof: 'by simp', passesApplied: [{ name: 'relax_defeq' }] } }),
        { status: 200 },
      ),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Execute AXLE Cloud Repair/i }));
    });
    await waitFor(() => expect(screen.getByText(/L4 AXLE Cloud: Completed/i)).toBeTruthy());

    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ message: 'Cloud down' }), { status: 502 }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Execute AXLE Cloud Repair/i }));
    });
    await waitFor(() => expect(screen.getByText(/Cloud down/i)).toBeTruthy());

    // L5 Veriphy 503, rejected, certified
    fireEvent.click(screen.getByRole('button', { name: /L5/i }));
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 503 }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Certify Algebraic Goal via Veriphy/i }));
    });
    await waitFor(() => expect(screen.getByText(/SageMath 10.x binary not found/i)).toBeTruthy());

    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ result: { kernelVerified: false, error: 'sorry used' } }), { status: 200 }),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Certify Algebraic Goal via Veriphy/i }));
    });
    await waitFor(() => expect(screen.getByText(/Veriphy rejected proof: sorry used/i)).toBeTruthy());

    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ result: { kernelVerified: true, synthesizedTacticBlock: 'ring' } }), { status: 200 }),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Certify Algebraic Goal via Veriphy/i }));
    });
    await waitFor(() => expect(screen.getAllByText(/Certified by Lean 4 Kernel/i).length).toBeGreaterThanOrEqual(1));
    leanView.unmount();
  });

  it('covers FileExplorer & MonacoTabs interactions, context menus, rename, trash, zip & keyboard shortcuts', async () => {
    vi.spyOn(apiClient, 'fetchAuthStatus').mockResolvedValue({
      requiresBootstrap: false,
      envPasscodeConfigured: false,
      defaultRole: APP_ROLES.VIEWER,
      usersCount: 1,
    });

    let projApi!: ReturnType<typeof useProjectContext>;
    function ExplorerAndTabsHarness() {
      projApi = useProjectContext();
      return (
        <div>
          <MonacoTabs onNewFileClick={() => void projApi.createFile('extra.py', 'print(9)')} onSplitToggle={vi.fn()} />
          <FileExplorer onImportZipClick={vi.fn()} />
        </div>
      );
    }

    const view = render(
      <AuthProvider>
        <PyodideProvider>
          <ProjectProvider>
            <ExplorerAndTabsHarness />
          </ProjectProvider>
        </PyodideProvider>
      </AuthProvider>,
    );

    await act(async () => {
      await projApi.loadProject({
        id: 'proj-exp',
        name: 'ExplorerProj',
        type: 'mixed',
        files: [
          { path: 'src/a.py', content: 'a = 1', language: 'python', isDirty: true },
          { path: 'src/b.lean', content: 'def b := 2', language: 'lean4', isDirty: false },
          { path: 'notes.md', content: '# notes', language: 'python', isDirty: false },
          { path: 'data.json', content: '{}', language: 'python', isDirty: false },
        ],
        createdAt: '2026-01-01',
        updatedAt: '2026-01-01',
      });
    });

    // Open multiple tabs
    await act(async () => {
      projApi.openFile('src/a.py');
      projApi.openFile('src/b.lean');
      projApi.openFile('notes.md');
    });

    // MonacoTabs: middle click, context menu, Copy Path, Close Saved, Close to Right, Close Others, Split, Ctrl+Shift+T, Ctrl+W
    const tabB = screen.getByRole('tab', { name: /b\.lean/i });
    fireEvent.contextMenu(tabB, { clientX: 50, clientY: 50 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Copy Path/i }));
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('src/b.lean');

    fireEvent.click(screen.getByRole('button', { name: /Split Editor View/i }));
    fireEvent.keyDown(window, { key: 'w', ctrlKey: true });
    fireEvent.keyDown(window, { key: 't', ctrlKey: true, shiftKey: true });

    const tabA = screen.getByRole('tab', { name: /a\.py/i });
    fireEvent.dragStart(tabA, { dataTransfer: { setData: vi.fn() } });
    fireEvent.dragOver(tabB);
    fireEvent.drop(tabB, { dataTransfer: {} });
    fireEvent(tabB, new MouseEvent('auxclick', { bubbles: true, button: 1 }));
    await act(async () => {
      projApi.openFile('src/b.lean');
      projApi.openFile('notes.md');
    });
    fireEvent.contextMenu(screen.getByRole('tab', { name: /a\.py/i }), { clientX: 40, clientY: 40 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Close Saved/i }));

    // FileExplorer: folder collapse/expand, selection Shift/Ctrl, context menu, rename error/ok, ZIP create + error
    const folderBtn = screen.getByRole('button', { name: /^src$/i });
    fireEvent.click(folderBtn); // collapse
    fireEvent.click(folderBtn); // expand

    const notesRow = screen.getByText('notes.md').closest('[role="button"]')!;
    fireEvent.click(notesRow);
    fireEvent.click(screen.getByText('data.json').closest('[role="button"]')!, { shiftKey: true });
    fireEvent.click(notesRow, { ctrlKey: true });

    // Create new file inline (trigger MonacoTabs button[0] and FileExplorer button[1])
    const newFileBtns = screen.getAllByRole('button', { name: /Create new file/i });
    fireEvent.click(newFileBtns[0]!);
    fireEvent.click(newFileBtns[1]!);
    const newInput = screen.getByPlaceholderText(/src\/main\.py/i);
    fireEvent.change(newInput, { target: { value: 'fresh.py' } });
    fireEvent.submit(newInput.closest('form')!);
    await waitFor(() => expect(screen.getAllByText('fresh.py').length).toBeGreaterThanOrEqual(1));

    // Inline rename validation errors + valid rename
    fireEvent.keyDown(notesRow, { key: 'F2' });
    const renameInput = screen.getByDisplayValue('notes.md');
    fireEvent.change(renameInput, { target: { value: 'bad/name.md' } });
    fireEvent.keyDown(renameInput, { key: 'Enter' });
    expect(screen.getByText(/cannot contain slashes/i)).toBeTruthy();

    fireEvent.change(renameInput, { target: { value: 'data.json' } });
    fireEvent.keyDown(renameInput, { key: 'Enter' });
    expect(screen.getByText(/already exists/i)).toBeTruthy();

    fireEvent.change(renameInput, { target: { value: 'notes_v2.md' } });
    await act(async () => {
      fireEvent.keyDown(renameInput, { key: 'Enter' });
    });
    await waitFor(() => expect(screen.getAllByText('notes_v2.md').length).toBeGreaterThanOrEqual(1));

    // Preview & ZIP + Error banner + Soft delete confirm -> TrashView
    fireEvent.contextMenu(screen.getByText('data.json').closest('[role="button"]')!, { clientX: 60, clientY: 80 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Delete \(Move to Trash\)/i }));
    expect(screen.getByText(/Move .* to trash\?/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Cancel/i }));

    fireEvent.contextMenu(screen.getByText('data.json').closest('[role="button"]')!, { clientX: 60, clientY: 80 });
    fireEvent.click(screen.getByRole('menuitem', { name: /Delete \(Move to Trash\)/i }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Confirm$/i }));
    });

    fireEvent.click(screen.getByRole('button', { name: /Create ZIP Archive/i }));
    vi.spyOn(archiveService, 'createArchive').mockImplementationOnce(() => {
      throw new Error('ZIP failed');
    });
    fireEvent.click(screen.getByRole('button', { name: /Create ZIP Archive/i }));
    expect(screen.getByText('ZIP failed')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Dismiss/i }));

    // View modes: list, changes, trash
    act(() => {
      sidePanelStore.setViewMode('explorer', 'changes');
    });
    await waitFor(() => expect(screen.getByText(/Modified Files/i)).toBeTruthy());
    act(() => {
      sidePanelStore.setViewMode('explorer', 'list');
    });
    await waitFor(() => expect(screen.getByText('src/a.py')).toBeTruthy());
    act(() => {
      sidePanelStore.setViewMode('explorer', 'trash');
    });
    await waitFor(() => expect(screen.getByRole('region', { name: /^Trash$/i })).toBeTruthy());
    view.unmount();
  });

  it('covers BlueprintWorkspaceModal & AuthModal full RBAC, tokens & users CRUD flows', async () => {
    const onCloseBw = vi.fn();
    const onOpenInEditor = vi.fn();

    let wsListener: ((e: { type: string; payload: Record<string, unknown> }) => void) | null = null;
    const sampleWs = {
      id: 'ws-liquid-tensor',
      name: 'Liquid Tensor',
      toolchain: 'v4.35.0-rc4',
      nodes: [
        {
          id: 'thm1',
          name: 'MainTheorem',
          kind: 'theorem',
          language: 'lean4',
          filePath: 'src/Main.lean',
          lineRange: { start: 1, end: 10 },
          signature: 'theorem thm1 : True',
          statement: 'Trivial invariant',
          status: 'unproven',
          code: 'theorem thm1 : True := by trivial',
          layer: 0,
        },
        {
          id: 'thm2',
          name: 'HelperLemma',
          kind: 'lemma',
          language: 'python',
          filePath: 'src/helper.py',
          lineRange: { start: 1, end: 5 },
          signature: 'def helper() -> bool',
          status: 'kernel_verified',
          code: 'def helper(): return True',
          layer: 1,
          kernelCertificate: {
            durationMs: 12,
            toolchain: 'v4.35.0',
            signatureSeal: 'sha256:seal123',
          },
        },
      ],
      edges: [{ id: 'e1', from: 'thm1', to: 'thm2', role: 'dependency' }],
      collaborators: [{ userId: 'u1', userName: 'Euler', userColor: '#3b82f6', status: 'online' }],
      roadmap: [
        { id: 'r1', title: 'Milestone 1', description: 'Close core', completed: true, targetNodeIds: ['thm1'] },
      ],
      ledger: [
        {
          seq: 1,
          type: 'verify',
          nodeId: 'thm2',
          timestamp: Date.now(),
          author: { name: 'Euler', role: 'verifier' },
          integrityHash: 'abc123',
        },
      ],
    };

    vi.spyOn(sharedWorkspaceClient, 'fetchWorkspaces').mockResolvedValue([
      { id: 'ws-liquid-tensor', name: 'Liquid Tensor', completionPercent: 50, nodeCount: 2, activeCollaborators: 1 },
    ] as never);
    vi.spyOn(sharedWorkspaceClient, 'fetchWorkspace').mockResolvedValue(sampleWs as never);
    vi.spyOn(sharedWorkspaceClient, 'connect').mockImplementation(() => undefined);
    vi.spyOn(sharedWorkspaceClient, 'updateCursor').mockImplementation(() => undefined);
    vi.spyOn(sharedWorkspaceClient, 'subscribe').mockImplementation((cb) => {
      wsListener = cb;
      return () => {
        wsListener = null;
      };
    });
    vi.spyOn(sharedWorkspaceClient, 'claimNode').mockResolvedValue({
      success: true,
      node: { ...sampleWs.nodes[0], status: 'claimed', claim: { userName: 'Ada', claimedAt: Date.now() } } as never,
    });
    vi.spyOn(sharedWorkspaceClient, 'releaseNode').mockResolvedValue({
      success: true,
      node: { ...sampleWs.nodes[0], status: 'unproven' } as never,
    });
    vi.spyOn(sharedWorkspaceClient, 'verifyNode')
      .mockResolvedValueOnce({ success: false, message: 'sorry found' })
      .mockResolvedValueOnce({
        success: true,
        node: { ...sampleWs.nodes[0], status: 'kernel_verified' } as never,
      });

    const bw = render(
      <BlueprintWorkspaceModal isOpen={true} onClose={onCloseBw} onOpenInEditor={onOpenInEditor} />,
    );
    await waitFor(() => expect(screen.getByText('MainTheorem')).toBeTruthy());

    act(() => {
      wsListener?.({ type: 'connection_status', payload: { status: 'connected' } });
    });
    expect(screen.getByText('Relay Active')).toBeTruthy();

    // Filters, zoom, claim, verify fail & verify pass, release, open in editor, tabs
    fireEvent.click(screen.getByRole('button', { name: '+' }));
    fireEvent.click(screen.getByRole('button', { name: '-' }));
    fireEvent.click(screen.getByRole('button', { name: /Reset/i }));
    fireEvent.change(screen.getByPlaceholderText(/Search theorems/i), { target: { value: 'Main' } });
    fireEvent.change(screen.getByPlaceholderText(/Search theorems/i), { target: { value: '' } });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Claim Obligation/i }));
    });
    await waitFor(() => expect(screen.getByRole('button', { name: /Release Claim/i })).toBeTruthy());

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Verify in Kernel/i }));
    });
    await waitFor(() => expect(screen.getByText(/Verification rejected: sorry found/i)).toBeTruthy());

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Release Claim/i }));
    });

    fireEvent.click(screen.getByRole('button', { name: /Shared Ledger & Roadmap/i }));
    expect(screen.getByText(/Project Roadmap & Formal Milestones/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /AI Agent Seam/i }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Assign to Leanstral/i }));
    });

    fireEvent.click(screen.getByRole('button', { name: /Blueprint DAG/i }));
    fireEvent.click(screen.getByRole('button', { name: /Open in Monaco Editor/i }));
    expect(onOpenInEditor).toHaveBeenCalled();
    bw.unmount();

    // AuthModal: Bootstrap -> Authenticated Session + Tokens + Admin Users
    vi.spyOn(apiClient, 'fetchAuthStatus').mockResolvedValueOnce({
      requiresBootstrap: true,
      envPasscodeConfigured: true,
      defaultRole: APP_ROLES.VIEWER,
      usersCount: 0,
    });
    vi.spyOn(apiClient, 'bootstrapAdminAccount').mockResolvedValueOnce({
      token: 'tok-admin',
      tokenId: 'tid-1',
      activeRole: APP_ROLES.ADMIN,
      baseRole: APP_ROLES.ADMIN,
      permissions: ['proof:verify', 'user:manage'],
      expiresAt: '2027-01-01T00:00:00Z',
      user: { id: 'u-admin', username: 'admin', displayName: 'Admin', role: APP_ROLES.ADMIN, createdAt: '' },
    } as never);
    vi.spyOn(apiClient, 'fetchUsers').mockResolvedValue([
      { id: 'u2', username: 'bob', displayName: 'Bob', role: APP_ROLES.VERIFIER, createdAt: '' },
    ]);
    vi.spyOn(apiClient, 'createUserAccount').mockResolvedValue({} as never);
    vi.spyOn(apiClient, 'updateUserRoleRequest').mockResolvedValue({} as never);
    vi.spyOn(apiClient, 'deleteUserAccount').mockResolvedValue(undefined);
    vi.spyOn(apiClient, 'fetchVaultTokens').mockResolvedValue([
      { id: 'vk-1', name: 'CI Token', role: APP_ROLES.VERIFIER, createdAt: '' } as never,
    ]);
    vi.spyOn(apiClient, 'createVaultToken').mockResolvedValue({ rawToken: 'pcs_secret_123' } as never);
    vi.spyOn(apiClient, 'rotateVaultToken').mockResolvedValue({ newRawToken: 'pcs_rotated_456' } as never);
    vi.spyOn(apiClient, 'revokeVaultToken').mockResolvedValue(undefined);

    const onCloseAuth = vi.fn();
    const am = render(
      <AuthProvider>
        <AuthModal isOpen={true} onClose={onCloseAuth} />
      </AuthProvider>,
    );
    await waitFor(() => expect(screen.getByLabelText(/Username Admin/i)).toBeTruthy());
    fireEvent.change(screen.getByLabelText(/Username Admin/i), { target: { value: 'admin' } });
    fireEvent.change(screen.getByLabelText(/Password \(min 8/i), { target: { value: 'password123' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Crea Amministratore/i }));
    });
    await waitFor(() => expect(screen.getByRole('button', { name: /Token Vault/i })).toBeTruthy());

    // Tokens tab: create, rotate, revoke
    fireEvent.click(screen.getByRole('button', { name: /Token Vault/i }));
    await waitFor(() => expect(screen.getByText('CI Token')).toBeTruthy());
    fireEvent.change(screen.getByPlaceholderText(/Nome API token/i), { target: { value: 'Deploy' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Genera Token/i }));
    });
    await waitFor(() => expect(screen.getByText('pcs_secret_123')).toBeTruthy());
    await act(async () => {
      fireEvent.click(screen.getByTitle(/Ruota token/i));
    });
    await waitFor(() => expect(screen.getByText('pcs_rotated_456')).toBeTruthy());
    await act(async () => {
      fireEvent.click(screen.getByTitle(/Revoca token/i));
    });

    // Users tab: create, change role, delete
    fireEvent.click(screen.getByRole('button', { name: /Utenti & Ruoli/i }));
    await waitFor(() => expect(screen.getByText('Bob')).toBeTruthy());
    fireEvent.change(screen.getByPlaceholderText('Username'), { target: { value: 'alice' } });
    fireEvent.change(screen.getByPlaceholderText(/Password \(min 8/i), { target: { value: 'pass12345' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Crea$/i }));
    });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Ruolo utente bob/i), { target: { value: APP_ROLES.ADMIN } });
      fireEvent.click(screen.getByLabelText(/Elimina utente bob/i));
    });
    am.unmount();
  });

  it('covers App root shell navigation, shortcuts, left dock, diff, collab & execution flows', async () => {
    vi.spyOn(apiClient, 'fetchAuthStatus').mockResolvedValue({
      requiresBootstrap: false,
      envPasscodeConfigured: false,
      defaultRole: APP_ROLES.VIEWER,
      usersCount: 1,
    });
    vi.spyOn(leanExecutor, 'executeLeanConsensus').mockResolvedValue({
      status: 'success',
      stdout: 'lean verified ok',
      stderr: '',
      exitCode: 0,
      durationMs: 15,
      verified: true,
      simulated: false,
      executionLevel: 'consensus_certified',
      certification: 'SEAL_KERNEL_VERIFIED_TIER5',
    });

    const appView = render(<App />);
    await waitFor(() => expect(screen.getByText('POLYGLOT CODE STUDIO')).toBeTruthy());

    // Open new tab, switch to Python tab and run Python (Pyodide fallback/error)
    fireEvent.click(screen.getByRole('button', { name: /New File Tab/i }));
    fireEvent.click(screen.getByRole('tab', { name: /scratchpad\.py/i }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run Python/i }));
    });

    // Switch to Lean tab, test auth-required guard, diff mode, collab drawer, left dock tabs
    fireEvent.click(screen.getByRole('tab', { name: /Main\.lean/i }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Verify Proof/i }));
    });
    await waitFor(() => expect(screen.getByText(/Autenticazione richiesta/i)).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: /^Laboratorio avanzato$/i }));
    fireEvent.click(screen.getByRole('button', { name: /Toggle Diff Viewer/i }));
    fireEvent.click(screen.getByRole('button', { name: /Toggle Real-Time Collaboration/i }));
    fireEvent.click(screen.getByRole('button', { name: /Toggle Split View/i }));

    // Open left dock and switch tabs
    fireEvent.click(screen.getByRole('button', { name: /Toggle Workbench Dock/i }));
    for (const label of ['Chat', 'LSpec', 'Pipeline', 'Archon', 'DAG', 'Files']) {
      const btn = screen.queryByRole('button', { name: label });
      if (btn) fireEvent.click(btn);
    }

    // Keyboard shortcuts: Ctrl+K, Ctrl+M, Ctrl+,, Alt+2..6, Alt+1
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    fireEvent.keyDown(window, { key: 'm', ctrlKey: true });
    fireEvent.keyDown(window, { key: ',', ctrlKey: true });
    fireEvent.keyDown(window, { key: '4', altKey: true }); // Ledger
    await waitFor(() => expect(screen.getByText(/Formal Proof Ledger/i)).toBeTruthy());
    fireEvent.keyDown(window, { key: '6', altKey: true }); // Settings
    await waitFor(() => expect(screen.getByText(/Studio Preferences/i)).toBeTruthy());
    fireEvent.keyDown(window, { key: '1', altKey: true }); // Editor
    await waitFor(() => expect(screen.getByRole('button', { name: /New File Tab/i })).toBeTruthy());

    appView.unmount();
  });
});
