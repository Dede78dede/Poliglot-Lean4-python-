// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import * as fflate from 'fflate';
import { App } from '../../src/App';
import { AuthProvider, useAuthContext } from '../../src/context/AuthContext';
import { PyodideProvider, usePyodideContext } from '../../src/context/PyodideContext';
import { ProjectProvider, useProjectContext } from '../../src/context/ProjectContext';
import { StorageProvider, useStorageProvider } from '../../src/context/StorageContext';
import { ProjectRepository } from '../../src/services/project-repository';
import { localFsProvider } from '../../src/services/storage/local-fs-provider';
import { tokenVault } from '../../src/services/storage/webcrypto-keystore';
import { executionStore } from '../../src/services/execution/execution-store';
import { editorTabsStore } from '../../src/services/shell/editor-tabs-store';
import { settingsStore } from '../../src/services/settings/settings-store';
import { getSessionBearerToken, setSessionBearerToken } from '../../src/services/auth/api-client';
import { ROLE_PERMISSIONS } from '../../shared/auth/roles';
import { ROUTES } from '../../src/constants/navigation';
import type { Project } from '../../src/types/projects';

vi.mock('@monaco-editor/react', () => {
  return {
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
        const editorStub = {
          layout: vi.fn(),
          focus: vi.fn(),
          getModel: () => ({
            getValue: () => value ?? '',
            getWordUntilPosition: () => ({ startColumn: 1, endColumn: 1 }),
          }),
          onDidChangeCursorPosition: (cb: (e: { position: { lineNumber: number; column: number } }) => void) => {
            cb({ position: { lineNumber: 3, column: 2 } });
            return { dispose: vi.fn() };
          },
          addCommand: vi.fn(),
        };
        const registeredLangs: { id: string }[] = [{ id: 'python' }];
        const monacoStub = {
          KeyMod: { CtrlCmd: 2048 },
          KeyCode: { Enter: 3 },
          languages: {
            getLanguages: () => registeredLangs,
            register: (lang: { id: string }) => registeredLangs.push(lang),
            setMonarchTokensProvider: vi.fn(),
            setLanguageConfiguration: vi.fn(),
            CompletionItemKind: { Snippet: 27 },
            CompletionItemInsertTextRule: { InsertAsSnippet: 4 },
            InlayHintKind: { Type: 1, Parameter: 2 },
            registerCompletionItemProvider: (_lang: string, provider: { provideCompletionItems: (m: unknown, p: unknown) => unknown }) => {
              provider.provideCompletionItems(editorStub.getModel(), { lineNumber: 1, column: 1 });
            },
            registerCodeLensProvider: (_lang: string, provider: { provideCodeLenses: (m: unknown) => unknown }) => {
              provider.provideCodeLenses(editorStub.getModel());
            },
            registerInlayHintsProvider: (_lang: string, provider: { provideInlayHints: (m: unknown) => unknown }) => {
              provider.provideInlayHints(editorStub.getModel());
            },
          },
        };
        void onMount(editorStub, monacoStub);
      }, [onMount]);

      return (
        <textarea
          aria-label={`Monaco ${language ?? 'code'} editor`}
          data-testid="mock-monaco-editor"
          value={value ?? ''}
          onChange={(e) => onChange?.(e.target.value)}
        />
      );
    },
    DiffEditor: ({
      original,
      modified,
      onMount,
    }: {
      original?: string;
      modified?: string;
      onMount?: (editor: unknown) => void;
    }) => {
      React.useEffect(() => {
        onMount?.({ layout: vi.fn() });
      }, [onMount]);
      return (
        <div data-testid="mock-diff-editor">
          <textarea aria-label="Diff original" readOnly value={original ?? ''} />
          <textarea aria-label="Diff modified" readOnly value={modified ?? ''} />
        </div>
      );
    },
  };
});

class FakeResizeObserver {
  private readonly cb: ResizeObserverCallback;
  constructor(cb: ResizeObserverCallback) {
    this.cb = cb;
  }
  observe(target: Element) {
    queueMicrotask(() => {
      try {
        this.cb([{ target } as ResizeObserverEntry], this);
      } catch {
        // ignore unmounted element
      }
    });
  }
  unobserve() {}
  disconnect() {}
}

type WorkerScenario = {
  executeMode?: 'ok' | 'error' | 'timeout' | 'pyodide_error' | 'worker_onerror';
  mountZipFail?: boolean;
  syncFilesFail?: boolean;
};

const workerScenario: WorkerScenario = {};
const spawnedWorkers: FakeWorker[] = [];

class FakeWorker {
  public onmessage: ((ev: MessageEvent) => void) | null = null;
  public onerror: ((ev: ErrorEvent) => void) | null = null;
  public terminated = false;
  private readonly listeners = new Set<(ev: MessageEvent) => void>();

  constructor(_url: string | URL) {
    spawnedWorkers.push(this);
    setTimeout(() => {
      if (!this.terminated) {
        this.emit({ type: 'PYODIDE_READY' });
      }
    }, 0);
  }

  emit(data: unknown) {
    const ev = { data } as MessageEvent;
    this.onmessage?.(ev);
    for (const listener of this.listeners) {
      listener(ev);
    }
  }

  triggerError(msg: string) {
    this.onerror?.({ message: msg } as ErrorEvent);
  }

  addEventListener(type: string, fn: (ev: MessageEvent) => void) {
    if (type === 'message') this.listeners.add(fn);
  }

  removeEventListener(type: string, fn: (ev: MessageEvent) => void) {
    if (type === 'message') this.listeners.delete(fn);
  }

  postMessage(msg: { type: string; payload?: unknown }) {
    if (msg.type === 'EXECUTE') {
      const mode = workerScenario.executeMode ?? 'ok';
      if (mode === 'timeout') return; // let timeout fire
      setTimeout(() => {
        if (this.terminated) return;
        if (mode === 'error') {
          this.emit({ type: 'EXECUTION_ERROR', payload: 'NameError: boom' });
        } else if (mode === 'pyodide_error') {
          this.emit({ type: 'PYODIDE_ERROR', payload: 'WASM init aborted' });
        } else if (mode === 'worker_onerror') {
          this.triggerError('Fatal worker exception');
        } else {
          this.emit({
            type: 'EXECUTION_RESULT',
            payload: {
              stdout: 'Pythagorean contract holds!',
              stderr: '',
              exitCode: 0,
              durationMs: 7,
              simulated: false,
            },
          });
        }
      }, 0);
    } else if (msg.type === 'WRITE_FILES') {
      setTimeout(() => {
        if (workerScenario.syncFilesFail) {
          this.emit({ type: 'FILES_WRITTEN_ERROR', payload: 'MEMFS write denied' });
        } else {
          this.emit({ type: 'FILES_WRITTEN_SUCCESS' });
        }
      }, 0);
    } else if (msg.type === 'MOUNT_ZIP') {
      setTimeout(() => {
        if (workerScenario.mountZipFail) {
          this.emit({ type: 'ZIP_MOUNTED_ERROR', payload: 'Invalid zip unpack' });
        } else {
          this.emit({ type: 'ZIP_MOUNTED_SUCCESS' });
        }
      }, 0);
    }
  }

  terminate() {
    this.terminated = true;
  }
}

function createFetchMock(opts: {
  initialAuth?: boolean;
  role?: 'admin' | 'verifier' | 'collaborator' | 'viewer';
  leanOutcome?: 'verified' | 'simulated' | 'failed';
  githubFail?: boolean;
} = {}) {
  let authenticated = opts.initialAuth ?? true;
  let activeRole = opts.role ?? 'admin';
  const baseRole = opts.role ?? 'admin';
  let leanOutcome = opts.leanOutcome ?? 'verified';

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });

  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? 'GET').toUpperCase();
    const rawBody = typeof init?.body === 'string' ? JSON.parse(init.body) : {};

    if (url.includes('/api/v1/auth/status')) {
      return json({ requiresBootstrap: false, envPasscodeConfigured: true, userCount: 1 });
    }
    if (url.includes('/api/v1/auth/me')) {
      if (!authenticated) return json({ detail: 'Unauthorized' }, 401);
      return json({
        authenticated: true,
        requiresBootstrap: false,
        user: { id: 'u1', username: 'ada', displayName: 'Ada', role: baseRole, createdAt: '2026-01-01T00:00:00Z' },
        activeRole,
        baseRole,
        tokenId: 'tok-1',
        permissions: ROLE_PERMISSIONS[activeRole],
      });
    }
    if (url.includes('/api/v1/auth/login') && method === 'POST') {
      authenticated = true;
      return json({
        authenticated: true,
        token: 'pg_login_tok',
        tokenId: 'tok-1',
        expiresAt: null,
        user: { id: 'u1', username: 'ada', displayName: 'Ada', role: baseRole, createdAt: '2026-01-01T00:00:00Z' },
        activeRole,
        baseRole,
        permissions: ROLE_PERMISSIONS[activeRole],
      });
    }
    if (url.includes('/api/v1/auth/switch-role') && method === 'POST') {
      activeRole = rawBody.role;
      return json({ success: true, activeRole, baseRole, permissions: ROLE_PERMISSIONS[activeRole] });
    }
    if (url.includes('/api/v1/auth/logout') && method === 'POST') {
      authenticated = false;
      return json({ ok: true });
    }
    if (url.includes('/api/v1/lean/consensus')) {
      if (leanOutcome === 'failed') {
        return json({ detail: 'Lean kernel crashed' }, 500);
      }
      if (leanOutcome === 'simulated') {
        return json({
          protocolVersion: 'polyglot.verification.v1',
          requestId: rawBody.requestId || 'req-views-sim',
          verdict: 'unconfirmed',
          verified: false,
          seal: null,
          axiomPolicyCompliance: false,
          enginesConsulted: [],
          consensusAchieved: false,
          reason: 'Consensus unavailable (unconfirmed)',
          diagnostics: [],
        });
      }
      return json({
        protocolVersion: 'polyglot.verification.v1',
        requestId: rawBody.requestId || 'req-views-ok',
        verdict: 'confirmed_valid',
        verified: true,
        seal: 'SEAL_KERNEL_VERIFIED_TIER5',
        axiomPolicyCompliance: true,
        enginesConsulted: ['kimina', 'lake_runner'],
        consensusAchieved: true,
        reason: 'All goals accomplished.',
        diagnostics: [],
      });
    }
    if (url.includes('/api/v1/lean/execute')) {
      if (leanOutcome === 'failed') {
        return json({ detail: 'Lean kernel crashed' }, 500);
      }
      if (leanOutcome === 'simulated') {
        return json({
          stdout: 'Simulation completed',
          stderr: '',
          exitCode: 0,
          durationMs: 11,
          verified: false,
          simulated: true,
        });
      }
      return json({
        stdout: 'No goals\nAll goals accomplished.',
        stderr: '',
        exitCode: 0,
        durationMs: 9,
        verified: true,
        simulated: false,
      });
    }
    if (url.includes('/api/v1/settings')) {
      if (method === 'PUT') return json({ success: true, settings: rawBody });
      return json({ settings: settingsStore.getSnapshot().settings, editable: true });
    }
    if (url.includes('/api/v1/discovery')) {
      return json({ projects: [], packages: [], items: [] });
    }
    if (url.includes('/api/v1/projects/')) {
      return json({ projects: [], ok: true });
    }
    if (url.includes('https://api.github.com/user/repos')) {
      if (opts.githubFail) return json({ message: 'Forbidden' }, 403);
      return json([{ id: 1, name: 'poly-repo', full_name: 'ada/poly-repo', default_branch: 'main', owner: { login: 'ada' } }]);
    }
    if (url.includes('https://api.github.com/user')) {
      if (opts.githubFail) return json({ message: 'Unauthorized' }, 401);
      return json({ login: 'ada', avatar_url: 'https://example.com/a.png', name: 'Ada' });
    }
    if (url.includes('/api/v1/auth/github/device/code')) {
      return json({
        device_code: 'dev-code-1',
        user_code: 'ABCD-1234',
        verification_uri: 'https://github.com/login/device',
        expires_in: 900,
        interval: 1,
      });
    }
    if (url.includes('/api/v1/auth/github/device/token')) {
      return json({ access_token: 'gho_poll_token_123', token_type: 'bearer', scope: 'repo' });
    }
    if (url.includes('https://api.github.com/repos/')) {
      if (method === 'GET' && url.includes('/git/trees/')) {
        return json({ tree: [{ path: 'Main.lean', type: 'blob', sha: 'sha1' }] });
      }
      if (method === 'GET' && url.includes('/contents/')) {
        return json({ content: btoa('theorem t : True := trivial'), encoding: 'base64', sha: 'sha1' });
      }
      if (method === 'GET' && url.includes('/git/ref/')) {
        return json({ object: { sha: 'base-sha' } });
      }
      if (method === 'GET' && url.includes('/git/commits/')) {
        return json({ tree: { sha: 'tree-sha' } });
      }
      if (method === 'POST') {
        return json({ sha: 'new-sha' }, 201);
      }
      if (method === 'PATCH') {
        return json({ ref: 'refs/heads/main', object: { sha: 'new-sha' } });
      }
    }
    return json({ ok: true, results: [], entries: [], tools: [], memories: [] });
  });
}

describe('Frontend App Views, Shortcuts & Contexts Coverage', () => {
  beforeEach(() => {
    workerScenario.executeMode = 'ok';
    workerScenario.mountZipFail = false;
    workerScenario.syncFilesFail = false;
    spawnedWorkers.length = 0;
    setSessionBearerToken(null);
    settingsStore.closeModal();
    executionStore.reset();
    window.history.replaceState(null, '', '/');
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    );
    URL.createObjectURL = vi.fn(() => 'blob:mock-url');
    URL.revokeObjectURL = vi.fn();
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn(async () => {}) },
    });
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    cleanup();
    setSessionBearerToken(null);
    tokenVault.clear();
    settingsStore.closeModal();
    vi.unstubAllGlobals();
  });

  it('exercises authenticated App views, keyboard shortcuts, tabs, diff mode, Lean verified/simulated/failed, and tool drawers', async () => {
    setSessionBearerToken('pg_admin_token');
    const fetchMock = createFetchMock({ initialAuth: true, role: 'admin', leanOutcome: 'verified' });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);

    await waitFor(() => {
      expect(screen.getByText(/ada · ADMIN/i)).toBeTruthy();
    });

    // Execute Lean while consensus-certified
    fireEvent.click(screen.getByRole('button', { name: /Verify Proof/i }));
    await waitFor(() => {
      expect(screen.getByText(/CONSENSUS CERTIFIED \(TIER-5\)/i)).toBeTruthy();
    });

    // Execute Lean with unconfirmed consensus result
    vi.stubGlobal('fetch', createFetchMock({ initialAuth: true, role: 'admin', leanOutcome: 'simulated' }));
    fireEvent.click(screen.getByRole('button', { name: /Verify Proof/i }));
    await waitFor(() => {
      expect(screen.getByText(/CONSENSUS UNCONFIRMED/i)).toBeTruthy();
    });

    // Execute Lean failing
    vi.stubGlobal('fetch', createFetchMock({ initialAuth: true, role: 'admin', leanOutcome: 'failed' }));
    fireEvent.click(screen.getByRole('button', { name: /Verify Proof/i }));
    await waitFor(() => {
      expect(screen.getByText(/EXECUTION FAILED/i)).toBeTruthy();
    });

    // Edit current code, toggle Diff mode and Apply/Revert/Close
    await waitFor(() => {
      expect(screen.getByTestId('mock-monaco-editor')).toBeTruthy();
    });
    const editor = screen.getByTestId('mock-monaco-editor') as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: '-- edited lean theorem\ntheorem x : True := trivial' } });
    fireEvent.click(screen.getByRole('button', { name: /Toggle Diff Viewer/i }));
    await waitFor(() => {
      expect(screen.getByTestId('mock-diff-editor')).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: /Apply Changes/i }));
    fireEvent.click(screen.getByRole('button', { name: /Close Diff/i }));

    // Tab management: New Tab, Close Tab, Reopen Closed Tab button & Ctrl+Shift+T, Split Toggle
    fireEvent.click(screen.getByRole('button', { name: /New File Tab/i }));
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: /scratch_3\.lean/i })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: /Close scratch_3\.lean/i }));
    await waitFor(() => {
      expect(screen.getByText(/Reopen \(1\)/i)).toBeTruthy();
    });
    fireEvent.click(screen.getByText(/Reopen \(1\)/i));
    fireEvent.click(screen.getByRole('button', { name: /Close scratch_3\.lean/i }));
    fireEvent.keyDown(window, { key: 'T', ctrlKey: true, shiftKey: true });
    fireEvent.click(screen.getByRole('button', { name: /Toggle Split View/i }));

    // Switch to Python tab, Reset Worker button, execute Python error
    fireEvent.click(screen.getByRole('tab', { name: /\.py$/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Reset Worker/i })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: /Reset Worker/i }));
    workerScenario.executeMode = 'error';
    fireEvent.click(screen.getByRole('button', { name: /Run Python/i }));
    await waitFor(() => {
      expect(screen.getByText(/NameError: boom/i)).toBeTruthy();
    });

    // ZIP file input upload
    const zipBytes = fflate.zipSync({ 'demo.py': fflate.strToU8('print(123)') });
    const zipFile = new File([zipBytes as unknown as BlobPart], 'demo.zip', { type: 'application/zip' });
    Object.defineProperty(zipFile, 'arrayBuffer', {
      value: async () => zipBytes.buffer.slice(zipBytes.byteOffset, zipBytes.byteOffset + zipBytes.byteLength),
    });
    const fileInput = screen.getByLabelText(/Importa archivio ZIP progetto/i) as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [zipFile] } });

    // Top-level shortcuts & views: Alt+2..6, Alt+1, Ctrl+K, Ctrl+,
    fireEvent.keyDown(window, { key: '2', altKey: true });
    fireEvent.keyDown(window, { key: '3', altKey: true });
    fireEvent.keyDown(window, { key: '4', altKey: true });
    await waitFor(() => {
      expect(screen.getByText(/Formal Proof Ledger/i)).toBeTruthy();
    }, { timeout: 4000 });
    fireEvent.keyDown(window, { key: '5', altKey: true });
    fireEvent.keyDown(window, { key: '6', altKey: true });
    await waitFor(() => {
      expect(screen.getByText(/Studio Preferences/i)).toBeTruthy();
    }, { timeout: 4000 });
    fireEvent.click(screen.getByRole('button', { name: /Sessione & Ruolo/i }));
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: /Sessione e Gestione Accessi RBAC/i })).toBeTruthy();
    }, { timeout: 4000 });
    fireEvent.click(screen.getByRole('button', { name: /Chiudi finestra accesso/i }));

    // Alt+1 back to editor + mobile nav bar buttons
    fireEvent.keyDown(window, { key: '1', altKey: true });
    fireEvent.click(screen.getByRole('button', { name: /Vai al notebook/i }));
    fireEvent.click(screen.getByRole('button', { name: /Vai a Femev/i }));
    fireEvent.click(screen.getByRole('button', { name: /Vai all'editor/i }));

    // Ctrl+K Command Palette & Ctrl+, Settings
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    await waitFor(
      () => {
        expect(screen.getByRole('dialog', { name: /Command Palette/i })).toBeTruthy();
      },
      { timeout: 4000 },
    );
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    fireEvent.keyDown(window, { key: ',', ctrlKey: true });
    await waitFor(
      () => {
        expect(screen.getByRole('dialog', { name: /Polyglot Studio Settings/i })).toBeTruthy();
      },
      { timeout: 4000 },
    );
    settingsStore.closeModal();

    // Open all dormant tools from Editor buttons & NavigationDrawer
    fireEvent.click(screen.getByRole('button', { name: /Auto-Correction/i }));
    fireEvent.click(screen.getByRole('button', { name: /Proof Automation/i }));
    fireEvent.click(screen.getByRole('button', { name: /Altre sezioni/i }));
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: /POLYGLOT STUDIO/i })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: /^Progetti$/i }));
    fireEvent.keyDown(window, { key: 'm', ctrlKey: true });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /FEMEV Drawer/i })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: /FEMEV Drawer/i }));
  });

  it('exercises ROUTES.NOTEBOOK initial path and viewer forbidden Lean verification', async () => {
    window.history.replaceState(null, '', ROUTES.NOTEBOOK);
    setSessionBearerToken('pg_viewer_token');
    vi.stubGlobal('fetch', createFetchMock({ initialAuth: true, role: 'viewer' }));

    render(<App />);
    await waitFor(() => {
      expect(screen.getByText(/VIEWER/i)).toBeTruthy();
    });

    // Switch back to Editor and try Verify Proof as viewer
    fireEvent.keyDown(window, { key: '1', altKey: true });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Verify Proof/i })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: /Verify Proof/i }));
    await waitFor(() => {
      expect(screen.getByText(/non dispone del permesso proof:verify/i)).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: /Apri Login \/ Cambia Ruolo/i }));
  });

  it('exercises ProjectContext, StorageContext, AuthContext & usePyodide direct methods and error branches', async () => {
    setSessionBearerToken('pg_admin_token');
    vi.stubGlobal('fetch', createFetchMock({ initialAuth: true, role: 'admin' }));

    let latestProjectCtx!: ReturnType<typeof useProjectContext>;
    let latestStorageCtx!: ReturnType<typeof useStorageProvider>;
    let latestAuthCtx!: ReturnType<typeof useAuthContext>;
    let latestPyodideCtx!: ReturnType<typeof usePyodideContext>;

    function Probe() {
      latestProjectCtx = useProjectContext();
      latestStorageCtx = useStorageProvider();
      latestAuthCtx = useAuthContext();
      latestPyodideCtx = usePyodideContext();
      return <div data-testid="probe">{latestPyodideCtx.status}</div>;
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

    await waitFor(() => {
      expect(screen.getByTestId('probe').textContent).toBe('ready');
    });

    // Seed project into ProjectRepository & load into context
    const sampleProject: Project = {
      id: 'proj-cov-1',
      name: 'CoverageProj',
      type: 'mixed',
      files: [
        { path: 'main.lean', content: 'theorem a : True := trivial', language: 'lean4' },
        { path: 'helper.py', content: 'print(1)', language: 'python' },
      ],
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    };
    const repo = new ProjectRepository();
    await repo.saveProject(sampleProject);

    await act(async () => {
      await latestProjectCtx.loadProject(sampleProject);
    });
    expect(latestProjectCtx.getActiveFile()?.path).toBe('main.lean');

    await act(async () => {
      await latestProjectCtx.createFile('notes.md', '# Hi');
      await latestProjectCtx.createFile('cfg.json', '{}');
      await latestProjectCtx.createFile('lakefile.toml', '[package]');
      await latestProjectCtx.createFile('README.txt', 'hello');
      latestProjectCtx.updateFileContent('helper.py', 'print(2)');
      await latestProjectCtx.togglePinProject('proj-cov-1');
      await latestProjectCtx.togglePinProject('missing-id');
      latestProjectCtx.closeTab('main.lean');
      await latestProjectCtx.deleteFile('README.txt');
      latestProjectCtx.clearError();
    });

    // Import valid ZIP (with mountZip failing then fallback to syncFiles) + invalid ZIP
    workerScenario.mountZipFail = true;
    const validZip = fflate.zipSync({
      'dir/': new Uint8Array(),
      '__MACOSX/ignored.py': fflate.strToU8('x=1'),
      'app.py': fflate.strToU8('print("zip")'),
      'Proof.lean': fflate.strToU8('theorem z : True := trivial'),
    });
    const validFile = new File([validZip as unknown as BlobPart], 'bundle.zip', { type: 'application/zip' });
    Object.defineProperty(validFile, 'arrayBuffer', {
      value: async () => validZip.buffer.slice(validZip.byteOffset, validZip.byteOffset + validZip.byteLength),
    });
    await act(async () => {
      const ok = await latestProjectCtx.importZipFile(validFile);
      expect(ok.success).toBe(true);
    });

    const badZip = fflate.zipSync({ '../evil.py': fflate.strToU8('import os') });
    const badFile = new File([badZip as unknown as BlobPart], 'bad.zip', { type: 'application/zip' });
    Object.defineProperty(badFile, 'arrayBuffer', {
      value: async () => badZip.buffer.slice(badZip.byteOffset, badZip.byteOffset + badZip.byteLength),
    });
    await act(async () => {
      const fail = await latestProjectCtx.importZipFile(badFile);
      expect(fail.success).toBe(false);
    });

    // StorageContext: Vault + Local FS + GitHub actions
    const selectSpy = vi.spyOn(localFsProvider, 'promptSelectDirectory').mockResolvedValueOnce({
      success: true,
      data: { folderName: 'workspace-dir', handle: {} as FileSystemDirectoryHandle },
    });
    const readSpy = vi.spyOn(localFsProvider, 'readProjectFromDirectory').mockResolvedValueOnce({
      success: true,
      data: { ...sampleProject, files: [] },
    });
    const saveSpy = vi.spyOn(localFsProvider, 'saveProject').mockResolvedValueOnce({ success: true, data: undefined });
    const checkSpy = vi.spyOn(localFsProvider, 'checkSyncStatus').mockResolvedValue({ status: 'synced', diffs: [], message: 'Local OK' });

    await act(async () => {
      latestStorageCtx.openStorageModal();
      expect(await latestStorageCtx.selectLocalFolder()).toBe(true);
      await latestStorageCtx.syncCurrentProject();
      latestStorageCtx.disconnectLocalFolder();
      latestStorageCtx.closeStorageModal();
    });

    selectSpy.mockRestore();
    readSpy.mockRestore();
    saveSpy.mockRestore();
    checkSpy.mockRestore();

    // Vault & GitHub
    await act(async () => {
      await latestStorageCtx.saveTokenToVault('ghp_test_token_999', 'secret-pass');
      await latestStorageCtx.setGitHubRepoTarget('ada', 'poly-repo', 'main');
      await latestStorageCtx.pushToGitHub('sync commit');
      await latestStorageCtx.pullFromGitHub('ada', 'poly-repo', 'main');
      await latestStorageCtx.syncCurrentProject();
      latestStorageCtx.lockVault();
      expect(await latestStorageCtx.unlockVault('wrong-pass')).toBe(false);
      latestStorageCtx.clearVault();
    });

    // GitHub Device Flow start & cancel
    await act(async () => {
      const dev = await latestStorageCtx.startDeviceFlow('client-123');
      expect(dev?.user_code).toBe('ABCD-1234');
      latestStorageCtx.cancelDeviceFlow();
    });

    // Pyodide execute timeout, pyodide_error, worker_onerror
    workerScenario.executeMode = 'timeout';
    await expect(latestPyodideCtx.execute('while True: pass', 20)).rejects.toThrow(/timed out/i);

    workerScenario.executeMode = 'pyodide_error';
    await expect(latestPyodideCtx.execute('print(1)', 200)).rejects.toThrow(/WASM init aborted/i);

    workerScenario.executeMode = 'worker_onerror';
    await expect(latestPyodideCtx.execute('print(1)', 200)).rejects.toThrow(/Fatal worker/i);

    // AuthContext login, switchRole, logout
    await act(async () => {
      await latestAuthCtx.login({ username: 'ada', password: 'StrongPass123!' });
    });
    await act(async () => {
      await latestAuthCtx.switchRole('collaborator');
    });
    await waitFor(() => {
      expect(latestAuthCtx.activeRole).toBe('collaborator');
    });
    expect(latestAuthCtx.hasPermission('files:write')).toBe(true);
    await act(async () => {
      await latestAuthCtx.logout();
    });
  });
});
