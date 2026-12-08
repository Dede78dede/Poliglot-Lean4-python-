// @vitest-environment jsdom
/**
 * Wave 10B: Deep Branch Coverage for UI Panels & React Contexts
 *
 * Strictly zero mocks on verification-formula, session-manager, policy, zip-validator, or proof-outcome.
 */

import React, { useEffect } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const capturedProviders: {
  completions: Array<{ lang: string; provider: { provideCompletionItems: (m: unknown, p: unknown) => unknown } }>;
  codelenses: Array<{ lang: string; provider: { provideCodeLenses: (m: unknown) => unknown } }>;
  inlayHints: Array<{ lang: string; provider: { provideInlayHints: (m: unknown) => unknown } }>;
} = {
  completions: [],
  codelenses: [],
  inlayHints: [],
};

vi.mock('@monaco-editor/react', () => {
  const MockEditor = ({
    value,
    onChange,
    onMount,
  }: {
    value: string;
    onChange?: (v: string) => void;
    onMount?: (editor: unknown, monaco: unknown) => void;
  }) => {
    useEffect(() => {
      if (!onMount) return;
      let cursorCb: ((e: { position: { lineNumber: number; column: number } }) => void) | undefined;
      let cmdCb: (() => void) | undefined;
      const fakeEditor = {
        layout: vi.fn(),
        focus: vi.fn(),
        getModel: () => ({}),
        onDidChangeCursorPosition: (cb: (e: { position: { lineNumber: number; column: number } }) => void) => {
          cursorCb = cb;
        },
        addCommand: (_k: number, cb: () => void) => {
          cmdCb = cb;
        },
      };
      const fakeMonaco = {
        KeyMod: { CtrlCmd: 2048 },
        KeyCode: { Enter: 3 },
        languages: {
          CompletionItemKind: { Snippet: 15 },
          CompletionItemInsertTextRule: { InsertAsSnippet: 4 },
          InlayHintKind: { Type: 1, Parameter: 2 },
          getLanguages: () => [],
          register: vi.fn(),
          setMonarchTokensProvider: vi.fn(),
          setLanguageConfiguration: vi.fn(),
          registerCompletionItemProvider: (lang: string, provider: { provideCompletionItems: (m: unknown, p: unknown) => unknown }) => {
            capturedProviders.completions.push({ lang, provider });
          },
          registerCodeLensProvider: (lang: string, provider: { provideCodeLenses: (m: unknown) => unknown }) => {
            capturedProviders.codelenses.push({ lang, provider });
          },
          registerInlayHintsProvider: (lang: string, provider: { provideInlayHints: (m: unknown) => unknown }) => {
            capturedProviders.inlayHints.push({ lang, provider });
          },
        },
      };
      void Promise.resolve(onMount(fakeEditor, fakeMonaco)).then(() => {
        cursorCb?.({ position: { lineNumber: 2, column: 4 } });
        cmdCb?.();
      });
    }, [onMount]);

    return (
      <textarea
        data-testid="mock-monaco-editor"
        value={value}
        onChange={(e) => onChange?.(e.target.value)}
      />
    );
  };
  return { default: MockEditor, Editor: MockEditor };
});

import { AuthProvider, useAuthContext } from '../../src/context/AuthContext';
import { PyodideProvider } from '../../src/context/PyodideContext';
import { ProjectProvider, useProjectContext } from '../../src/context/ProjectContext';
import { StorageProvider, useStorageProvider } from '../../src/context/StorageContext';
import { APP_ROLES } from '../../src/services/auth/roles';
import { localFsProvider } from '../../src/services/storage/local-fs-provider';
import { githubProvider } from '../../src/services/storage/github-provider';
import { tokenVault } from '../../src/services/storage/webcrypto-keystore';
import { ProjectRepository } from '../../src/services/project-repository';
import * as apiClient from '../../src/services/auth/api-client';
import { InteractionPanel } from '../../src/components/interaction/InteractionPanel';
import { PipelineOrchestrator } from '../../src/services/interaction/pipeline-orchestrator';
import { EditorPane } from '../../src/components/EditorPane';
import { contextEngineService } from '../../src/services/editor/context-engine-service';
import { CollaborationPanel } from '../../src/components/collaboration/CollaborationPanel';
import { MonacoYjsAdapter } from '../../src/services/collaboration/monaco-yjs-adapter';
import { featureFlagRegistry } from '../../src/services/flags/feature-flag-registry';
import { EvidenceTimelinePanel } from '../../src/components/femev/EvidenceTimelinePanel';
import { evidenceTimelineService } from '../../src/services/femev/evidence-timeline';
import { ProposalLoopPanel } from '../../src/components/femev/ProposalLoopPanel';
import { TranslationPanel } from '../../src/components/femev/TranslationPanel';
import { AxlePanel } from '../../src/components/proof/panels/AxlePanel';
import { proofAutomationClient } from '../../src/services/proof/proof-automation-client';
import { ProjectDiscoveryModal } from '../../src/components/discovery/ProjectDiscoveryModal';
import { discoveryEngine } from '../../src/services/discovery/DiscoveryEngine';
import { WorkspaceGrid } from '../../src/components/Layout/WorkspaceGrid';
import { ChatPanel } from '../../src/components/chat/ChatPanel';
import { chatStore } from '../../src/services/chat/chat-store';
import { FemevDrawer } from '../../src/components/femev/FemevDrawer';
import { femevEngine } from '../../src/services/femev/femev-engine';
import { pastaLeanBridge } from '../../server/src/services/pastalean/pastalean-bridge';
import { leanFlowBridge } from '../../server/src/services/leanflow/leanflow-bridge';
import { leanScreenBridge } from '../../server/src/services/leanscreen/leanscreen-bridge';
import { leanCertBridge } from '../../server/src/services/leancert/leancert-bridge';

describe('Wave 10B — UI Panels & Contexts Branch Coverage', () => {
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
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    apiClient.setSessionBearerToken(null);
    tokenVault.clear();
  });

  it('covers AuthContext, ProjectContext, and StorageContext error & async branches', async () => {
    // Hooks outside provider throw
    function BadAuthConsumer() {
      useAuthContext();
      return null;
    }
    function BadProjConsumer() {
      useProjectContext();
      return null;
    }
    function BadStoreConsumer() {
      useStorageProvider();
      return null;
    }
    expect(() => render(<BadAuthConsumer />)).toThrow(/useAuthContext must be used within/);
    expect(() => render(<BadProjConsumer />)).toThrow(/useProjectContext must be used within/);
    expect(() => render(<BadStoreConsumer />)).toThrow(/useStorageProvider must be used within/);

    vi.spyOn(apiClient, 'fetchAuthStatus').mockResolvedValue({
      requiresBootstrap: true,
      envPasscodeConfigured: false,
      defaultRole: APP_ROLES.VIEWER,
      usersCount: 0,
    });
    vi.spyOn(apiClient, 'bootstrapAdminAccount').mockRejectedValue(new Error('boot fail'));
    vi.spyOn(apiClient, 'loginWithCredentials').mockRejectedValue(new Error('bad creds'));
    vi.spyOn(apiClient, 'fetchCurrentSession').mockRejectedValue(new Error('bad tok'));
    vi.spyOn(apiClient, 'switchSessionRole').mockRejectedValue(new Error('denied'));

    let authApi!: ReturnType<typeof useAuthContext>;
    let projApi!: ReturnType<typeof useProjectContext>;
    let storeApi!: ReturnType<typeof useStorageProvider>;

    function Probe() {
      authApi = useAuthContext();
      projApi = useProjectContext();
      storeApi = useStorageProvider();
      return <div data-testid="ctx-probe">{authApi.error ?? storeApi.syncMessage ?? 'ok'}</div>;
    }

    render(
      <AuthProvider>
        <PyodideProvider>
          <ProjectProvider>
            <StorageProvider>
              <Probe />
            </StorageProvider>
          </ProjectProvider>
        </PyodideProvider>
      </AuthProvider>,
    );

    await waitFor(() => expect(authApi.loading).toBe(false));

    expect(authApi.hasPermission('proof:verify')).toBe(false);
    await act(async () => {
      expect(await authApi.bootstrapAdmin({ username: 'a', password: 'b' })).toBe(false);
      expect(await authApi.login({ username: 'a', password: 'b' })).toBe(false);
      expect(await authApi.loginWithToken('bad')).toBe(false);
      expect(await authApi.switchRole(APP_ROLES.VERIFIER)).toBe(false);
    });

    // ProjectContext createFile / deleteFile / togglePinProject / importZipFile error
    await act(async () => {
      await projApi.createFile('before-load.py'); // no project yet
      await projApi.deleteFile('missing.py');
      expect(projApi.getActiveFile()).toBeNull();
      await projApi.loadProject({
        id: 'p-empty',
        name: 'Empty',
        type: 'python',
        files: [],
        createdAt: '2026-01-01',
        updatedAt: '2026-01-01',
      });
    });
    await act(async () => {
      await projApi.createFile('   '); // blank ignored
      await projApi.createFile('/app.py', 'print(1)');
    });
    await act(async () => {
      await projApi.createFile('app.py', 'print(2)'); // overwrite existing
    });
    expect(projApi.getActiveFile()?.content).toBe('print(2)');
    await act(async () => {
      await projApi.deleteFile('app.py');
    });

    vi.spyOn(ProjectRepository.prototype, 'getProject').mockResolvedValueOnce(null);
    await act(async () => {
      expect(await projApi.togglePinProject('missing')).toBe(false);
    });

    vi.spyOn(ProjectRepository.prototype, 'getProject').mockResolvedValueOnce({
      id: 'p-lean',
      name: 'Lean',
      type: 'lean4',
      files: [{ path: 'Main.lean', content: 'def a := 1', language: 'lean4' }],
      createdAt: '2026-01-01',
      updatedAt: '2026-01-01',
      isPinned: false,
    });
    vi.spyOn(ProjectRepository.prototype, 'saveProject').mockResolvedValue(undefined);
    vi.spyOn(apiClient, 'authorizedFetch').mockRejectedValueOnce(new Error('network pin err'));
    await act(async () => {
      expect(await projApi.togglePinProject('p-lean')).toBe(true);
      const badFile = { name: 'broken.zip', arrayBuffer: () => Promise.reject(new Error('corrupt stream')) } as unknown as File;
      expect((await projApi.importZipFile(badFile)).success).toBe(false);
    });

    // StorageContext vault & local FS & GitHub error/success branches
    vi.spyOn(tokenVault, 'getStoredPayload').mockReturnValueOnce(null);
    await act(async () => {
      expect(await storeApi.unlockVault('pass')).toBe(false);
    });

    vi.spyOn(tokenVault, 'getStoredPayload').mockReturnValueOnce({ salt: 's', iv: 'i', ciphertext: 'c' } as never);
    vi.spyOn(tokenVault, 'decrypt').mockRejectedValueOnce(new Error('bad pass'));
    await act(async () => {
      expect(await storeApi.unlockVault('wrong')).toBe(false);
    });

    vi.spyOn(localFsProvider, 'promptSelectDirectory').mockResolvedValueOnce({
      success: false,
      error: { code: 'PERMISSION_DENIED', message: 'Denied' },
    });
    await act(async () => {
      expect(await storeApi.selectLocalFolder()).toBe(false);
    });

    vi.spyOn(localFsProvider, 'promptSelectDirectory').mockResolvedValueOnce({
      success: true,
      data: { folderName: 'Workspace' },
    });
    vi.spyOn(localFsProvider, 'readProjectFromDirectory').mockResolvedValueOnce({
      success: true,
      data: {
        id: 'local-1',
        name: 'Workspace',
        type: 'python',
        files: [{ path: 'main.py', content: 'x=1', language: 'python' }],
        createdAt: '2026-01-01',
        updatedAt: '2026-01-01',
      },
    });
    await act(async () => {
      expect(await storeApi.selectLocalFolder()).toBe(true);
    });

    vi.spyOn(localFsProvider, 'saveProject').mockResolvedValueOnce({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'disk full' },
    });
    await act(async () => {
      expect(await storeApi.syncCurrentProject()).toBe(false);
      await storeApi.setGitHubRepoTarget('owner', 'repo', 'main');
    });
    await act(async () => {
      expect(await storeApi.pushToGitHub('msg')).toBeNull(); // no token
      expect(await storeApi.pullFromGitHub('owner', 'repo', 'main')).toBe(false); // no token
    });

    tokenVault.setActiveToken('ghp_valid');
    vi.spyOn(githubProvider, 'commitAndPush').mockResolvedValueOnce({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'push rejected' },
    });
    vi.spyOn(githubProvider, 'pullProject').mockResolvedValueOnce({
      success: false,
      error: { code: 'NOT_FOUND', message: 'missing branch' },
    });
    await act(async () => {
      expect(await storeApi.pushToGitHub('commit')).toBeNull();
      expect(await storeApi.pullFromGitHub('owner', 'repo', 'main')).toBe(false);
    });

    // GitHub Device Flow polling loop (pending -> slow_down -> access_token)
    vi.useFakeTimers();
    vi.spyOn(githubProvider, 'initiateDeviceFlow').mockResolvedValueOnce({
      success: true,
      data: {
        device_code: 'dc-1',
        user_code: 'ABCD-1234',
        verification_uri: 'https://github.com/login/device',
        expires_in: 900,
        interval: 5,
      },
    });
    const pollSpy = vi
      .spyOn(githubProvider, 'pollDeviceToken')
      .mockResolvedValueOnce({ success: true, data: { error: 'authorization_pending' } })
      .mockResolvedValueOnce({ success: true, data: { error: 'slow_down' } })
      .mockResolvedValueOnce({ success: true, data: { access_token: 'ghp_polled' } });
    vi.spyOn(githubProvider, 'getUserProfile').mockResolvedValue({
      success: true,
      data: { login: 'octo', name: 'Octo', avatarUrl: 'https://example.com/a.png' },
    });
    vi.spyOn(githubProvider, 'listRepositories').mockResolvedValue({ success: true, data: [] });

    await act(async () => {
      const started = await storeApi.startDeviceFlow('cid');
      expect(started?.user_code).toBe('ABCD-1234');
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(pollSpy).toHaveBeenCalledTimes(3);
  });

  it('covers InteractionPanel and EditorPane branches', async () => {
    const runSpy = vi.spyOn(PipelineOrchestrator.prototype, 'run');
    runSpy.mockImplementationOnce(async (_req, onStep) => {
      onStep({ step: 1, status: 'success', language: 'python', stdout: 'hi', stderr: '', durationMs: 5, verified: false });
      onStep({ step: 2, status: 'success', language: 'lean4', stdout: 'ok', stderr: '', durationMs: 12, verified: true });
      return {
        success: true,
        pipelineVerified: true,
        totalDurationMs: 17,
        steps: [],
      };
    });

    const { rerender } = render(
      <PyodideProvider>
        <InteractionPanel />
      </PyodideProvider>,
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run Pipeline/i }));
    });
    await waitFor(() => expect(screen.getByText(/Pipeline Formally Verified/i)).toBeTruthy());

    // Switch to Session Data tab & back, expand/collapse step via Enter
    fireEvent.click(screen.getByRole('button', { name: /Session Data/i }));
    expect(screen.getByText(/IndexedDB Session Data Keys/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Pipeline$/i }));

    // Failed outcome + Unverified Lean badge
    runSpy.mockImplementationOnce(async (_req, onStep) => {
      onStep({ step: 1, status: 'error', language: 'python', stdout: '', stderr: 'boom', durationMs: 4, verified: false });
      onStep({ step: 2, status: 'success', language: 'lean4', stdout: '', stderr: '', durationMs: 9, verified: false, simulated: false });
      return {
        success: false,
        pipelineVerified: false,
        totalDurationMs: 13,
        steps: [],
      };
    });

    const selects = screen.getAllByRole('combobox');
    fireEvent.change(selects[0]!, { target: { value: '1' } });
    fireEvent.change(selects[1]!, { target: { value: 'require-verified' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run Pipeline/i }));
    });
    await waitFor(() => expect(screen.getByText(/Pipeline Failed/i)).toBeTruthy());
    expect(screen.getByText(/Unverified \(9ms\)/i)).toBeTruthy();
    const stepBtns = screen.getAllByRole('button', { name: /Step 1/i });
    fireEvent.keyDown(stepBtns[0]!, { key: 'Enter' });

    // EditorPane providers, resize observer, narrow viewport
    vi.spyOn(contextEngineService, 'generateInlayHints').mockImplementation((_val, lang) => [
      { position: { lineNumber: 1, column: 1 }, label: lang === 'python' ? ': int' : 'n:', kind: lang === 'python' ? 1 : 2, tooltip: 'tip' } as never,
    ]);
    vi.spyOn(contextEngineService, 'generateLeanCodeLenses').mockReturnValue([
      { range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 2 }, command: { id: 'c1', title: 'Lens', arguments: [] } } as never,
    ]);

    const origResizeObserver = globalThis.ResizeObserver;
    const origInnerWidth = window.innerWidth;
    let roCallback: ResizeObserverCallback | null = null;
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      constructor(cb: ResizeObserverCallback) {
        roCallback = cb;
      }
      observe() {}
      disconnect() {}
    };
    Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true });

    const onRun = vi.fn();
    const onCursor = vi.fn();
    const onChange = vi.fn();
    const editorView = render(
      <EditorPane
        language="lean4"
        value="def x := 1"
        onChange={onChange}
        onCursorChange={onCursor}
        onRunRequested={onRun}
      />,
    );

    await waitFor(() => expect(capturedProviders.completions.length).toBeGreaterThanOrEqual(2));
    const fakeModel = {
      getWordUntilPosition: () => ({ startColumn: 1, endColumn: 4 }),
      getValue: () => 'def x := 1',
    };
    for (const c of capturedProviders.completions) {
      c.provider.provideCompletionItems(fakeModel, { lineNumber: 1, column: 2 });
    }
    for (const l of capturedProviders.codelenses) {
      l.provider.provideCodeLenses(fakeModel);
    }
    for (const h of capturedProviders.inlayHints) {
      h.provider.provideInlayHints(fakeModel);
    }

    roCallback?.([], {} as ResizeObserver);
    roCallback?.([], {} as ResizeObserver);
    fireEvent.change(screen.getByTestId('mock-monaco-editor'), { target: { value: 'def y := 2' } });
    expect(onChange).toHaveBeenCalled();

    editorView.unmount();

    // Also mount/unmount without ResizeObserver and narrow width
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = undefined;
    Object.defineProperty(window, 'innerWidth', { value: 500, configurable: true });
    const narrowView = render(<EditorPane language="python" value="x = 1" onChange={vi.fn()} />);
    narrowView.unmount();

    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = origResizeObserver;
    Object.defineProperty(window, 'innerWidth', { value: origInnerWidth, configurable: true });
  });

  it('covers CollaborationPanel, EvidenceTimelinePanel, ProposalLoopPanel, TranslationPanel, AxlePanel & ProjectDiscoveryModal', async () => {
    // 1. CollaborationPanel (disabled -> enabled -> connect -> peers -> disconnect -> error)
    const snap = featureFlagRegistry.getSnapshot();
    const flagSpy = vi.spyOn(featureFlagRegistry, 'getSnapshot').mockReturnValue({
      ...snap,
      ENABLE_YJS_COLLABORATION: false,
    });
    const collabDisabled = render(<CollaborationPanel activeDocId="Main.lean" bufferContent="def a := 1" />);
    expect(screen.getByText(/ENABLE_YJS_COLLABORATION=false/i)).toBeTruthy();
    collabDisabled.unmount();

    flagSpy.mockReturnValue({
      ...snap,
      ENABLE_YJS_COLLABORATION: true,
    });
    const collab = render(<CollaborationPanel activeDocId="Main.lean" bufferContent="def b := 2" onRemoteBufferChange={vi.fn()} />);
    const connectSpy = vi.spyOn(MonacoYjsAdapter, 'connectSession').mockImplementation(async (opts) => {
      queueMicrotask(() => {
        opts.onStatusChange('connected', 'Synced');
        opts.onPeersChange([{ clientId: 7, userName: 'Ada' } as never]);
      });
      return { applyLocalText: vi.fn(), destroy: vi.fn() } as never;
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Connect/i }));
    });
    await waitFor(() => expect(screen.getByText(/Connected · 1 peer/i)).toBeTruthy());
    expect(screen.getByText('Ada')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Disconnect/i }));
    expect(screen.getByText(/Offline Queue/i)).toBeTruthy();

    connectSpy.mockRejectedValueOnce(new Error('WS auth failed'));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Connect/i }));
    });
    await waitFor(() => expect(screen.getByText(/WS auth failed/i)).toBeTruthy());
    collab.unmount();

    // 2. EvidenceTimelinePanel
    vi.spyOn(evidenceTimelineService, 'timeline').mockResolvedValueOnce([
      {
        id: 'e1',
        timestamp: Date.now(),
        actor: 'kernel',
        evidenceKind: 'formal-proof',
        summary: 'Kernel proved theorem',
        correlationId: 'cid-1',
        transition: { from: 'conjecture', to: 'formally-proven' },
        details: { ms: 10 },
      },
      {
        id: 'e2',
        timestamp: Date.now(),
        actor: 'veriphy',
        evidenceKind: 'numerical-test',
        summary: 'Veriphy numeric sweep',
        correlationId: 'cid-2',
        transition: { from: 'conjecture', to: 'heuristically-validated' },
      },
      {
        id: 'e3',
        timestamp: Date.now(),
        actor: 'leancert',
        evidenceKind: 'numeric-certificate',
        summary: 'Bounds',
        correlationId: 'cid-3',
        transition: { from: 'conjecture', to: 'heuristically-validated' },
      },
      {
        id: 'e4',
        timestamp: Date.now(),
        actor: 'leanscreen',
        evidenceKind: 'faithfulness-screening',
        summary: 'Screen',
        correlationId: 'cid-4',
        transition: { from: 'conjecture', to: 'conjecture' },
      },
      {
        id: 'e5',
        timestamp: Date.now(),
        actor: 'axle',
        evidenceKind: 'sage-witness',
        summary: 'Witness',
        correlationId: 'cid-5',
        transition: { from: 'conjecture', to: 'conjecture' },
      },
      {
        id: 'e6',
        timestamp: Date.now(),
        actor: 'duper',
        evidenceKind: 'visual-pattern',
        summary: 'Visual',
        correlationId: 'cid-6',
        transition: { from: 'conjecture', to: 'conjecture' },
      },
    ]);
    const tl = render(<EvidenceTimelinePanel declarationId="thm1" />);
    await waitFor(() => expect(screen.getByText('Kernel proved theorem')).toBeTruthy());
    fireEvent.click(screen.getByText('cid-1'));
    fireEvent.click(screen.getByRole('button', { name: /View Payload/i }));
    expect(screen.getByText(/Hide Payload/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Export JSON/i }));
    fireEvent.change(screen.getByPlaceholderText(/Search evidence/i), { target: { value: 'Kernel' } });
    fireEvent.change(screen.getAllByRole('combobox')[0]!, { target: { value: 'kernel' } });
    fireEvent.change(screen.getAllByRole('combobox')[1]!, { target: { value: 'formally-proven' } });
    tl.unmount();

    // 3. ProposalLoopPanel
    const fetchSpy = vi.spyOn(apiClient, 'authorizedFetch');
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ title: 'FEATURE_DISABLED', detail: 'Proposal loop disabled' }), { status: 503 }),
    );
    const pl = render(<ProposalLoopPanel />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run Proposal Loop/i }));
    });
    await waitFor(() => expect(screen.getByText(/Apri Feature Flags/i)).toBeTruthy());

    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          proved: true,
          totalIterations: 3,
          totalCostUsd: 0.25,
          totalTimeMs: 4000,
          candidateProof: 'by rfl',
          lessons: [{ id: 'l1', iteration: 1, errorClass: 'TACTIC', lesson: 'Use rfl' }],
        }),
        { status: 200 },
      ),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run Proposal Loop/i }));
    });
    await waitFor(() => expect(screen.getByText(/CANDIDATE_CLOSED/i)).toBeTruthy());
    pl.unmount();

    // 4. TranslationPanel
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ title: 'FEATURE_DISABLED', detail: 'LP2 off' }), { status: 503 }),
    );
    const tp = render(<TranslationPanel />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Using PastaLean\/Lungo/i }));
    });
    await waitFor(() => expect(screen.getByText(/LP2 off/i)).toBeTruthy());

    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          passed: true,
          checks: { definitionalRfl: true, lungoAssurance: true, differentialPassed: 20, differentialTotal: 20 },
          differentialRows: [
            { input: 3, py: '6', lean: '6', match: true },
            { input: 4, py: '8', lean: '9', match: false },
          ],
        }),
        { status: 200 },
      ),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Check Fidelity/i }));
    });
    await waitFor(() => expect(screen.getByText(/FIDELITY_CONFIRMED/i)).toBeTruthy());
    tp.unmount();

    // 5. AxlePanel
    const onApplyAxle = vi.fn();
    const ap = render(<AxlePanel currentCode="theorem t : True := by trivial" onApplyCode={onApplyAxle} />);
    fireEvent.click(screen.getByRole('button', { name: /Run AXLE Metaprogramming/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Grant Consent/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Grant Consent/i }));

    vi.spyOn(proofAutomationClient, 'disprove').mockResolvedValueOnce({
      hasCounterexample: true,
      counterexample: '1 != 2',
      negationProof: 'by decide',
      timeMs: 11,
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run AXLE Metaprogramming/i }));
    });
    await waitFor(() => expect(screen.getByText(/Counterexample Identified/i)).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: /Extract States/i }));
    vi.spyOn(proofAutomationClient, 'extractProofStates').mockResolvedValueOnce({
      totalLines: 1,
      perLineStates: [{ line: 1, codeLine: 'trivial', state: 'no goals' }],
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run AXLE Metaprogramming/i }));
    });
    await waitFor(() => expect(screen.getByText('no goals')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: /Simplify Proof/i }));
    vi.spyOn(proofAutomationClient, 'simplifyProof').mockResolvedValueOnce({
      tacticsRemoved: 1,
      originalLength: 20,
      simplifiedLength: 10,
      simplifiedCode: 'by rfl',
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run AXLE Metaprogramming/i }));
    });
    await waitFor(() => expect(screen.getByRole('button', { name: /Apply Simplified Code/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Apply Simplified Code/i }));
    expect(onApplyAxle).toHaveBeenCalledWith('by rfl');
    ap.unmount();

    // 6. ProjectDiscoveryModal
    const onCloseDisc = vi.fn();
    const onImpDisc = vi.fn();
    vi.spyOn(discoveryEngine, 'search').mockResolvedValue({
      packages: discoveryEngine.search ? [] : [],
      results: [],
      total: 0,
      source: 'reservoir',
    });
    const dm = render(
      <ProjectDiscoveryModal isOpen={true} onClose={onCloseDisc} onImportProject={onImpDisc} />,
    );
    await waitFor(() => expect(screen.getByText(/Esplora Progetti Open Source/i)).toBeTruthy());
    const searchInput = screen.getByPlaceholderText(/Cerca per nome/i);
    fireEvent.change(searchInput, { target: { value: 'zzzz_none_match' } });
    await waitFor(() => expect(screen.getByText(/Nessun progetto trovato/i)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Reimposta filtri di ricerca/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Lean 4$/i }));
    fireEvent.click(screen.getByRole('button', { name: /Python WASM/i }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onCloseDisc).toHaveBeenCalled();
    dm.unmount();
  });

  it('covers WorkspaceGrid, ChatPanel & FemevDrawer branches', async () => {
    // 1. WorkspaceGrid (desktop + drag split + tabs + diff + narrow)
    const onToggleExp = vi.fn();
    const origW = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true });
    const wg = render(
      <WorkspaceGrid
        language="lean4"
        editorNode={<div>EDITOR_CANVAS</div>}
        infoviewNode={<div>INFOVIEW_PANE</div>}
        outputNode={<div>OUTPUT_PANE</div>}
        pipelineNode={<div>PIPELINE_PANE</div>}
        fileExplorerNode={<div>EXPLORER_PANE</div>}
        isExplorerOpen={true}
        onToggleExplorer={onToggleExp}
        diffViewerNode={<div>DIFF_VIEWER</div>}
        isDiffActive={true}
      />,
    );
    expect(screen.getByText('DIFF_VIEWER')).toBeTruthy();
    const sep = screen.getByRole('separator', { name: /Resize workspace panes/i });
    fireEvent.mouseDown(sep, { clientX: 500 });
    fireEvent.mouseMove(window, { clientX: 600 });
    fireEvent.mouseUp(window);
    fireEvent.click(screen.getByRole('button', { name: /Output Console/i }));
    fireEvent.click(screen.getByRole('button', { name: /Pipeline/i }));
    fireEvent.click(screen.getByRole('button', { name: /Infoview/i }));

    Object.defineProperty(window, 'innerWidth', { value: 640, configurable: true });
    act(() => {
      fireEvent(window, new Event('resize'));
    });
    await waitFor(() => expect(screen.getAllByRole('button', { name: /Output Console/i }).length).toBeGreaterThanOrEqual(1));
    wg.unmount();
    Object.defineProperty(window, 'innerWidth', { value: origW, configurable: true });

    // 2. ChatPanel
    vi.spyOn(featureFlagRegistry, 'isEnabled').mockReturnValue(true);
    const cp = render(
      <AuthProvider>
        <PyodideProvider>
          <ProjectProvider>
            <ChatPanel />
          </ProjectProvider>
        </PyodideProvider>
      </AuthProvider>,
    );
    fireEvent.click(screen.getByTitle(/Show Sessions/i));
    fireEvent.click(screen.getByTitle(/New Conversation/i));
    fireEvent.click(screen.getByTitle(/Export Conversation JSON/i));
    fireEvent.change(screen.getByLabelText(/Select AI Provider/i), { target: { value: 'no-ai' } });
    expect(screen.getByText(/Deterministic Local Heuristics active/i)).toBeTruthy();
    const chatBox = screen.getByRole('textbox', { name: /Chat prompt/i });
    fireEvent.change(chatBox, { target: { value: '/prove' } });
    await act(async () => {
      fireEvent.keyDown(chatBox, { key: 'Enter', shiftKey: false });
    });
    await waitFor(() => expect(screen.getByText(/Generated draft Lean 4 proof candidate/i)).toBeTruthy());
    cp.unmount();

    // 3. FemevDrawer (all tabs & handlers)
    vi.spyOn(femevEngine, 'executePhase1Simulation').mockResolvedValue(undefined);
    vi.spyOn(femevEngine, 'runHeuristicValidation').mockResolvedValue(undefined);
    vi.spyOn(femevEngine, 'executeFormalProofVerification').mockResolvedValue(undefined);
    vi.spyOn(pastaLeanBridge, 'generateTwoFileBundle').mockResolvedValueOnce({
      generatedLeanCode: 'def f := 1',
      proofsLeanCode: 'theorem t : 1=1 := rfl',
      fidelityVerified: true,
      fidelityDiagnostic: 'ok',
    } as never);
    vi.spyOn(leanFlowBridge, 'formalize').mockResolvedValueOnce({
      projectPath: '/tmp/lf',
      declarations: [{ sourceLabel: 'thm:primes_infinite', leanName: 'primes_inf', hasSorry: true, statement: 's', leanStatement: 'theorem primes_inf : True := sorry' }],
    } as never);
    vi.spyOn(leanFlowBridge, 'prove').mockResolvedValueOnce({ proved: true } as never);
    vi.spyOn(leanScreenBridge, 'checkFast').mockResolvedValueOnce({ passed: true, vacuityIssues: [], lintWarnings: [] } as never);
    vi.spyOn(leanScreenBridge, 'checkDeep').mockResolvedValueOnce({
      judgesConsensus: true,
      judgeVerdicts: [{ judgeId: 'j1', passed: true, explanation: 'faithful' }],
      counterexampleFound: false,
      estimatedCostUsd: 0.22,
    } as never);
    vi.spyOn(leanCertBridge, 'verifyNumeric').mockResolvedValueOnce({
      outcome: { kind: 'numeric-certificate', verified: false },
      bounds: { lower: -1, upper: 1 },
      certificate: 'sha256:abc',
    } as never);

    const onCloseFemev = vi.fn();
    const onApplyFemev = vi.fn();
    const fd = render(<FemevDrawer isOpen={true} onClose={onCloseFemev} onApplyCodeToEditor={onApplyFemev} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run Python Simulation/i }));
    });
    fireEvent.click(screen.getByRole('button', { name: /LeanFlow & LaTeX/i }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Formalize$/i }));
    });
    await waitFor(() => expect((screen.getByRole('button', { name: /AutoProve/i }) as HTMLButtonElement).disabled).toBe(false));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /AutoProve/i }));
      fireEvent.click(screen.getByRole('button', { name: /Deep Screen/i }));
    });
    await waitFor(() => expect(screen.getByText(/CONSENSUS FAITHFUL/i)).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: /^PastaLean$/i }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Translate AST/i }));
    });
    await waitFor(() => expect(screen.getByRole('button', { name: /Apply Generated.lean/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Apply Generated.lean/i }));
    expect(onApplyFemev).toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /^LeanCert$/i }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Verify Bounds/i }));
    });
    await waitFor(() => expect(screen.getByText(/Certificate Fingerprint/i)).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: /^Paperproof$/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Timeline$/i }));
    fireEvent.click(screen.getByRole('button', { name: /^6-Kernel$/i }));
    expect(screen.getByText(/Lean 4.35.0 Multi-Kernel Matrix/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Lungo/i }));
    fd.unmount();
  });
});
