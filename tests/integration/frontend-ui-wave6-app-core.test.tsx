// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act, within } from '@testing-library/react';
import * as fflate from 'fflate';
import { Button as AriaButton } from 'react-aria-components';
import { App } from '../../src/App';
import { AuthProvider } from '../../src/context/AuthContext';
import { PyodideProvider } from '../../src/context/PyodideContext';
import { ProjectProvider } from '../../src/context/ProjectContext';
import { StorageProvider, useStorageProvider } from '../../src/context/StorageContext';
import { AuthModal } from '../../src/components/auth/AuthModal';
import { SettingsModal } from '../../src/components/settings/SettingsModal';
import { NotebookPanel } from '../../src/components/notebook/NotebookPanel';
import { StorageSyncButton } from '../../src/components/storage/StorageSyncButton';
import { VeriphyCasPanel } from '../../src/components/proof/panels/VeriphyCasPanel';
import { Tooltip } from '../../src/shared/ui/tooltip';
import { settingsStore } from '../../src/services/settings/settings-store';
import { setSessionBearerToken } from '../../src/services/auth/api-client';
import { ROLE_PERMISSIONS } from '../../shared/auth/roles';
import { notebookKernel } from '../../src/workers/notebook.worker';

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
            cb({ position: { lineNumber: 1, column: 1 } });
            return { dispose: vi.fn() };
          },
          addCommand: vi.fn(),
        };
        const monacoStub = {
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
        };
        void onMount(editorStub, monacoStub);
      }, [onMount, value]);

      return (
        <textarea
          aria-label={`Monaco ${language ?? 'code'} editor`}
          data-testid="mock-monaco-editor"
          value={value ?? ''}
          onChange={(e) => onChange?.(e.target.value)}
        />
      );
    },
    DiffEditor: ({ original, modified }: { original?: string; modified?: string }) => (
      <div data-testid="mock-monaco-diff-editor">
        <span>{original ?? ''}</span>
        <span>{modified ?? ''}</span>
      </div>
    ),
  };
});

class FakeResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

class FakeWorker {
  public static shouldFailNext = false;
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
      if (FakeWorker.shouldFailNext) {
        FakeWorker.shouldFailNext = false;
        setTimeout(() => {
          this.emit({ type: 'EXECUTION_ERROR', payload: { error: 'SyntaxError in script' } });
        }, 0);
        return;
      }
      setTimeout(() => {
        this.emit({
          type: 'EXECUTION_RESULT',
          payload: { stdout: 'Wave6 Python OK', stderr: '', exitCode: 0, durationMs: 4, simulated: false },
        });
      }, 0);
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

interface MockFetchConfig {
  authenticated?: boolean;
  role?: 'admin' | 'verifier' | 'collaborator' | 'viewer';
  baseRole?: 'admin' | 'verifier' | 'collaborator' | 'viewer';
  requiresBootstrap?: boolean;
  failSettingsPut?: boolean;
  failAdminEndpoints?: boolean;
  leanMode?: 'simulated' | 'verified' | 'unverified' | 'error';
}

function makeMockFetch(cfg: MockFetchConfig = {}) {
  let authenticated = cfg.authenticated ?? false;
  let activeRole = cfg.role ?? 'admin';
  const baseRole = cfg.baseRole ?? cfg.role ?? 'admin';
  let requiresBootstrap = cfg.requiresBootstrap ?? false;
  let failSettingsPut = cfg.failSettingsPut ?? false;
  let leanMode = cfg.leanMode ?? 'simulated';

  const json = (b: unknown, status = 200) =>
    new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });

  return {
    setLeanMode(mode: 'simulated' | 'verified' | 'unverified' | 'error') {
      leanMode = mode;
    },
    setFailSettingsPut(flag: boolean) {
      failSettingsPut = flag;
    },
    fn: vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();
      const rawBody = typeof init?.body === 'string' ? JSON.parse(init.body) : {};

      if (url.includes('/api/v1/auth/status')) {
        return json({ requiresBootstrap, envPasscodeConfigured: true, userCount: requiresBootstrap ? 0 : 1 });
      }
      if (url.includes('/api/v1/auth/me')) {
        const authHeader =
          init?.headers instanceof Headers
            ? init.headers.get('Authorization')
            : (init?.headers as Record<string, string> | undefined)?.['Authorization'];
        if (authHeader && authHeader.startsWith('Bearer pg_')) {
          authenticated = true;
        }
        if (!authenticated) return json({ detail: 'Unauthorized' }, 401);
        return json({
          authenticated: true,
          requiresBootstrap,
          user: { id: 'u-1', username: 'admin', displayName: 'Studio Admin', role: baseRole, createdAt: '2026-01-01T00:00:00Z' },
          activeRole,
          baseRole,
          tokenId: 'tok-1',
          permissions: ROLE_PERMISSIONS[activeRole],
        });
      }
      if (url.includes('/api/v1/auth/bootstrap') && method === 'POST') {
        authenticated = true;
        requiresBootstrap = false;
        return json({
          authenticated: true,
          token: 'pg_boot_tok',
          tokenId: 'tok-boot',
          user: { id: 'u-1', username: rawBody.username || 'admin', displayName: 'Admin', role: 'admin', createdAt: '2026-01-01T00:00:00Z' },
          activeRole: 'admin',
          baseRole: 'admin',
          permissions: ROLE_PERMISSIONS.admin,
        });
      }
      if (url.includes('/api/v1/auth/login') && method === 'POST') {
        if (rawBody.password === 'badpass' || rawBody.passcode === 'badcode') {
          return json({ detail: 'Credenziali non valide' }, 401);
        }
        authenticated = true;
        return json({
          authenticated: true,
          token: 'pg_login_tok',
          tokenId: 'tok-login',
          user: { id: 'u-1', username: rawBody.username || 'admin', displayName: 'Admin', role: baseRole, createdAt: '2026-01-01T00:00:00Z' },
          activeRole,
          baseRole,
          permissions: ROLE_PERMISSIONS[activeRole],
        });
      }
      if (url.includes('/api/v1/auth/switch-role') && method === 'POST') {
        activeRole = rawBody.role;
        return json({ success: true, activeRole, baseRole, permissions: ROLE_PERMISSIONS[activeRole] });
      }
      if (url.includes('/api/v1/auth/users')) {
        if (cfg.failAdminEndpoints) return json({ detail: 'Users DB failed' }, 500);
        if (method === 'GET') {
          return json({
            users: [{ id: 'u-2', username: 'noether', displayName: 'Emmy Noether', role: 'verifier', createdAt: '2026-01-01T00:00:00Z' }],
          });
        }
        return json({ user: { id: 'u-2', username: 'noether', displayName: 'Emmy Noether', role: 'verifier', createdAt: '2026-01-01T00:00:00Z' } });
      }
      if (url.includes('/api/v1/auth/tokens')) {
        if (cfg.failAdminEndpoints) return json({ detail: 'Vault RPC failed' }, 500);
        if (method === 'GET') {
          return json({
            tokens: [{ id: 'tok-9', name: 'Build Token', role: 'verifier', createdAt: '2026-01-01T00:00:00Z', expiresAt: '2027-01-01T00:00:00Z' }],
          });
        }
        return json({ id: 'tok-new', rawToken: 'pg_tok_xyz', expiresAt: null }, 201);
      }
      if (url.includes('/api/v1/settings')) {
        if (method === 'PUT') {
          if (failSettingsPut) return json({ detail: 'Disk full' }, 500);
          return json({ success: true, settings: rawBody });
        }
        return json({ settings: settingsStore.getSnapshot().settings, editable: true });
      }
      if (url.includes('/api/v1/lean/consensus')) {
        if (leanMode === 'error') {
          return json({ error: 'LEAN_EXECUTION_FAILED', detail: 'Lean syntax crash' }, 500);
        }
        if (leanMode === 'verified') {
          return json({
            protocolVersion: 'polyglot.verification.v1',
            requestId: rawBody.requestId || 'req-wave6',
            verdict: 'confirmed_valid',
            verified: true,
            seal: 'SEAL_KERNEL_VERIFIED_TIER5',
            axiomPolicyCompliance: true,
            enginesConsulted: ['kimina', 'lake_runner'],
            consensusAchieved: true,
            reason: 'All goals accomplished',
            diagnostics: [],
          });
        }
        if (leanMode === 'unverified') {
          return json({
            protocolVersion: 'polyglot.verification.v1',
            requestId: rawBody.requestId || 'req-wave6',
            verdict: 'confirmed_invalid',
            verified: false,
            seal: null,
            axiomPolicyCompliance: false,
            enginesConsulted: ['kimina', 'lake_runner'],
            consensusAchieved: false,
            reason: 'warning: sorry used',
            diagnostics: ['sorry'],
          });
        }
        return json({
          protocolVersion: 'polyglot.verification.v1',
          requestId: rawBody.requestId || 'req-wave6',
          verdict: 'unconfirmed',
          verified: false,
          seal: null,
          axiomPolicyCompliance: false,
          enginesConsulted: [],
          consensusAchieved: false,
          reason: 'Engines unavailable (unconfirmed)',
          diagnostics: [],
        });
      }
      if (url.includes('/api/v1/lean/execute')) {
        if (leanMode === 'error') {
          return json({ error: 'LEAN_EXECUTION_FAILED', message: 'Lean syntax crash' }, 500);
        }
        if (leanMode === 'verified') {
          return json({ stdout: 'All goals accomplished', stderr: '', exitCode: 0, durationMs: 12, verified: true, simulated: false });
        }
        if (leanMode === 'unverified') {
          return json({ stdout: 'warning: sorry used', stderr: 'sorry', exitCode: 1, durationMs: 8, verified: false, simulated: false });
        }
        return json({ stdout: 'Simulated pass', stderr: '', exitCode: 0, durationMs: 5, verified: false, simulated: true });
      }
      if (url.includes('/api/v1/autocorrect/cas/factor')) {
        return json({
          ok: true,
          polynomial: 'x^2 - y^2',
          factorization: '(x - y) * (x + y)',
          synthesizedProof: 'ring',
          kernelVerified: true,
        });
      }
      if (url.includes('/api/v1/autocorrect/cas/coefficients')) {
        return json({ detail: 'CAS offline' }, 503);
      }
      if (url.includes('/api/v1/notebook/session')) {
        return json({ ok: true });
      }
      if (url.includes('/api/v1/projects') || url.includes('/api/v1/workspaces')) {
        return json({ projects: [], workspaces: [] });
      }
      return json({ ok: true });
    }),
  };
}

describe('Frontend Wave 6 App Core, SettingsModal, AuthModal, NotebookPanel & CAS Coverage', () => {
  beforeEach(() => {
    setSessionBearerToken(null);
    settingsStore.resetAllToDefaults();
    settingsStore.closeModal();
    FakeWorker.shouldFailNext = false;
    window.history.pushState(null, '', '/');
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal('WebSocket', FakeWebSocket);
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockImplementation((q: string) => ({
        matches: false,
        media: q,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    );
    URL.createObjectURL = vi.fn(() => 'blob:wave6-url');
    URL.revokeObjectURL = vi.fn();
    Element.prototype.scrollIntoView = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
  });

  afterEach(() => {
    cleanup();
    setSessionBearerToken(null);
    settingsStore.closeModal();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('covers App shell shortcuts, view routes, tabs, execution branches, mobile bar, and all drawer tools', async () => {
    setSessionBearerToken('pg_viewer_tok');
    const mockFetch = makeMockFetch({ authenticated: true, role: 'viewer', baseRole: 'admin' });
    vi.stubGlobal('fetch', mockFetch.fn);

    render(<App />);

    await waitFor(() => expect(screen.getByRole('button', { name: /Verify Proof/i })).toBeTruthy());

    // Viewer role lacks proof:verify -> FORBIDDEN_ROLE alert + button to open AuthModal
    fireEvent.click(screen.getByRole('button', { name: /Verify Proof/i }));
    await waitFor(() => expect(screen.getByText(/non dispone del permesso proof:verify/i)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Apri Login \/ Cambia Ruolo/i }));
    await waitFor(() => expect(screen.getByRole('dialog', { name: /Sessione e Gestione Accessi RBAC/i })).toBeTruthy());

    // Switch role to Admin via AuthModal session tab
    fireEvent.click(screen.getByRole('button', { name: /^Admin$/i }));
    await waitFor(() => expect(screen.getByText(/· ADMIN/)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Chiudi finestra accesso/i }));

    // Consensus Lean execution: unconfirmed, certified, rejected, and error branches
    fireEvent.click(screen.getByRole('button', { name: /Verify Proof/i }));
    await waitFor(() => expect(screen.getByText(/CONSENSUS UNCONFIRMED/i)).toBeTruthy());

    mockFetch.setLeanMode('verified');
    fireEvent.click(screen.getByRole('button', { name: /Verify Proof/i }));
    await waitFor(() => expect(screen.getByText(/CONSENSUS CERTIFIED \(TIER-5\)/i)).toBeTruthy());

    mockFetch.setLeanMode('unverified');
    fireEvent.click(screen.getByRole('button', { name: /Verify Proof/i }));
    await waitFor(() => expect(screen.getByText(/CONSENSUS REJECTED/i)).toBeTruthy());

    mockFetch.setLeanMode('error');
    fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(screen.getByText(/EXECUTION FAILED/i)).toBeTruthy());

    // Edit Monaco buffer, toggle DiffViewer & close it
    const monaco = screen.getByTestId('mock-monaco-editor');
    fireEvent.change(monaco, { target: { value: '-- updated lean buffer\ntheorem t : True := trivial\n' } });
    fireEvent.click(screen.getByRole('button', { name: /Toggle Diff Viewer/i }));
    fireEvent.click(screen.getByRole('button', { name: /Toggle Diff Viewer/i }));

    // New tab -> Close tab -> Reopen button & Ctrl+Shift+T
    fireEvent.click(screen.getByRole('button', { name: /New File Tab/i }));
    const closeTabBtn = screen.getByRole('button', { name: /Close scratch_3\.lean/i });
    fireEvent.click(closeTabBtn);
    await waitFor(() => expect(screen.getByTitle(/Reopen Closed Tab/i)).toBeTruthy());
    fireEvent.click(screen.getByTitle(/Reopen Closed Tab/i));

    fireEvent.click(screen.getByRole('button', { name: /Close scratch_3\.lean/i }));
    fireEvent.keyDown(window, { key: 't', ctrlKey: true, shiftKey: true });

    // Switch to Python tab -> Reset Worker & Python execution failure + success
    fireEvent.click(screen.getByRole('tab', { name: /\.py$/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Run Python/i })).toBeTruthy());
    FakeWorker.shouldFailNext = true;
    fireEvent.click(screen.getByRole('button', { name: /Run Python/i }));
    await waitFor(() => expect(screen.getByText(/EXECUTION FAILED/i)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Reset Worker/i }));
    fireEvent.click(screen.getByRole('button', { name: /Run Python/i }));
    await waitFor(() => expect(screen.getByText(/Wave6 Python OK/i)).toBeTruthy());

    // Split view button
    fireEvent.click(screen.getByRole('button', { name: /Toggle Split View/i }));

    // Enable Laboratorio avanzato before testing Lab editor actions & drawer tools
    fireEvent.click(screen.getByRole('button', { name: /^Laboratorio avanzato$/i }));

    // Header Auto-Correction & Proof Automation & Settings & Command Palette buttons
    fireEvent.click(screen.getByRole('button', { name: /^Auto-Correction$/i }));
    await waitFor(() => expect(screen.getByRole('complementary', { name: /5-Level Auto-Correction System/i })).toBeTruthy());
    fireEvent.click(screen.getByTitle(/Close drawer \(Esc\)/i));

    fireEvent.click(screen.getByRole('button', { name: /^Proof Automation$/i }));
    await waitFor(() => expect(screen.getAllByText(/Proof Automation/i).length).toBeGreaterThan(0));
    fireEvent.keyDown(window, { key: 'Escape' });

    fireEvent.click(screen.getByRole('button', { name: /Open Command Palette/i }));
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });

    fireEvent.keyDown(window, { key: ',', ctrlKey: true });
    await waitFor(() => expect(screen.getByRole('dialog', { name: /Polyglot Studio Settings/i })).toBeTruthy());
    fireEvent.click(screen.getByTitle(/Close Settings \(Esc\)/i));

    // Import ZIP input inside AppShell
    const zipBytes = fflate.zipSync({ 'demo.py': new TextEncoder().encode('print(1)') });
    const zipFile = new File([zipBytes as unknown as BlobPart], 'demo.zip', { type: 'application/zip' });
    Object.defineProperty(zipFile, 'arrayBuffer', { value: async () => zipBytes.buffer });
    const zipInput = screen.getByLabelText(/Importa archivio ZIP progetto/i);
    fireEvent.change(zipInput, { target: { files: [zipFile] } });

    // Trigger workbench tools through NavigationDrawer to hit handleOpenTool switch branches
    const openToolFromDrawer = async (btnRegex: RegExp) => {
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /Apri menu navigazione/i }));
      });
      const drawer = await waitFor(() => screen.getByRole('dialog', { name: /POLYGLOT STUDIO/i }));
      await act(async () => {
        fireEvent.click(within(drawer).getByRole('button', { name: btnRegex }));
      });
    };

    await openToolFromDrawer(/Progetti/i);
    await openToolFromDrawer(/Nuovo Progetto/i);
    await openToolFromDrawer(/Discovery Hub/i);
    await openToolFromDrawer(/FEMEV Drawer/i);
    await openToolFromDrawer(/Blueprint DAG/i);
    await openToolFromDrawer(/GitHub & Storage/i);
    await openToolFromDrawer(/5-Tier Memory/i);
    await openToolFromDrawer(/Token Secrets/i);
    await openToolFromDrawer(/MCP Tools/i);
    await openToolFromDrawer(/Diff Viewer/i);
    await openToolFromDrawer(/File Explorer/i);
    await openToolFromDrawer(/LSpec & CI/i);
    await openToolFromDrawer(/Pyodide Pipeline/i);
    await openToolFromDrawer(/Archon Monitor/i);
    await openToolFromDrawer(/AI Chat Studio/i);

    // Keyboard Alt+1..6 views & mobile bottom bar navigation
    for (const k of ['2', '3', '4', '5', '6', '1']) {
      await act(async () => {
        fireEvent.keyDown(window, { key: k, altKey: true });
      });
    }
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Vai al notebook/i }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Vai a Femev/i }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Altre sezioni/i }));
    });
    await act(async () => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Vai all'editor/i }));
    });
  });

  it('covers initial /notebook route on App mount', async () => {
    window.history.pushState(null, '', '/notebook');
    vi.stubGlobal('fetch', makeMockFetch().fn);
    render(<App />);
    await waitFor(() => expect(screen.getByText(/Interactive Formal Exploration/i)).toBeTruthy());
  });

  it('covers SettingsModal server sync success/error, all form controls, JSON import valid/invalid, and category resets', async () => {
    setSessionBearerToken('pg_admin_tok');
    const mockFetch = makeMockFetch({ authenticated: true, role: 'admin' });
    vi.stubGlobal('fetch', mockFetch.fn);

    settingsStore.openModal('editor');
    const { container } = render(
      <AuthProvider>
        <SettingsModal />
      </AuthProvider>,
    );

    await waitFor(() => expect(screen.getByText(/admin · ADMIN/i)).toBeTruthy());

    // Editor controls (number inputs + checkboxes) + server sync success
    const numberInputs = container.querySelectorAll('input[type="number"]');
    fireEvent.change(numberInputs[0]!, { target: { value: '18' } });
    fireEvent.change(numberInputs[1]!, { target: { value: '4' } });
    const editorCheckboxes = container.querySelectorAll('input[type="checkbox"]');
    for (const cb of editorCheckboxes) {
      fireEvent.click(cb);
    }
    await waitFor(() => expect(screen.getByText(/Sincronizzato sul server/i)).toBeTruthy());

    // Server sync error path
    mockFetch.setFailSettingsPut(true);
    fireEvent.click(screen.getByRole('button', { name: /Reset Section/i }));
    await waitFor(() => expect(screen.getByText(/sync server non riuscito/i)).toBeTruthy());
    mockFetch.setFailSettingsPut(false);

    // Appearance selects
    fireEvent.click(screen.getByRole('button', { name: /^Appearance$/i }));
    const selects = container.querySelectorAll('select');
    fireEvent.change(selects[0]!, { target: { value: 'high-contrast' } });
    fireEvent.change(selects[1]!, { target: { value: 'compact' } });

    // AI Providers reveal key button + onBlur credential
    fireEvent.click(screen.getByRole('button', { name: /^AI Providers$/i }));
    const keyInput = screen.getAllByPlaceholderText(/Enter API Key/i)[0] as HTMLInputElement;
    const toggleBtn = keyInput.parentElement!.querySelector('button')!;
    expect(keyInput.type).toBe('password');
    fireEvent.click(toggleBtn);
    expect(keyInput.type).toBe('text');
    fireEvent.blur(keyInput, { target: { value: 'sk-wave6-secret' } });

    // Feature Flags toggle
    fireEvent.click(screen.getByRole('button', { name: /^Feature Flags$/i }));
    const flagCb = container.querySelector('input[type="checkbox"]')!;
    fireEvent.click(flagCb);

    // Chat & Prover controls
    fireEvent.click(screen.getByRole('button', { name: /^Chat & Prover$/i }));
    fireEvent.change(container.querySelector('input[type="number"]')!, { target: { value: '60' } });
    fireEvent.click(container.querySelector('input[type="checkbox"]')!);

    // Advanced controls
    fireEvent.click(screen.getByRole('button', { name: /^Advanced$/i }));
    fireEvent.click(container.querySelector('input[type="checkbox"]')!);

    // Import JSON invalid & valid via FileReader stub
    const originalFileReader = globalThis.FileReader;
    class MockFileReader {
      public onload: ((ev: { target: { result: string } }) => void) | null = null;
      readAsText(file: File) {
        void file.text().then((txt) => {
          this.onload?.({ target: { result: txt } });
        });
      }
    }
    vi.stubGlobal('FileReader', MockFileReader);

    const fileInput = container.querySelector('input[type="file"]')!;
    const badFile = new File(['{invalid json'], 'bad.json', { type: 'application/json' });
    Object.defineProperty(badFile, 'text', { value: async () => '{invalid json' });
    fireEvent.change(fileInput, { target: { files: [badFile] } });
    await waitFor(() => expect(container.textContent).toMatch(/JSON|Unexpected|Expected property name|Validation error/i));

    const validJson = settingsStore.exportJson();
    const goodFile = new File([validJson], 'good.json', { type: 'application/json' });
    Object.defineProperty(goodFile, 'text', { value: async () => validJson });
    fireEvent.change(fileInput, { target: { files: [goodFile] } });
    await waitFor(() => expect(screen.getByText(/Settings imported/i)).toBeTruthy());

    vi.stubGlobal('FileReader', originalFileReader);

    // Open Auth modal button in Settings header & close settings
    fireEvent.click(screen.getByRole('button', { name: /admin · ADMIN/i }));
    fireEvent.click(screen.getByTitle(/Close Settings \(Esc\)/i));
  });

  it('covers AuthModal credentials/token/passcode logins + error alerts in admin tabs', async () => {
    const mockUnauth = makeMockFetch({ authenticated: false, requiresBootstrap: false });
    vi.stubGlobal('fetch', mockUnauth.fn);

    const onClose = vi.fn();
    render(
      <AuthProvider>
        <AuthModal isOpen={true} onClose={onClose} />
      </AuthProvider>,
    );

    await waitFor(() => expect(screen.getByRole('button', { name: /Utente e Password/i })).toBeTruthy());

    // Failed credentials login
    fireEvent.change(screen.getByLabelText(/^Username$/i), { target: { value: 'ada' } });
    fireEvent.change(screen.getByLabelText(/^Password$/i), { target: { value: 'badpass' } });
    fireEvent.submit(screen.getByRole('button', { name: /Accedi al Workspace/i }).closest('form')!);
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());

    // Token login mode
    fireEvent.click(screen.getByRole('button', { name: /Token Vault Bearer/i }));
    fireEvent.change(screen.getByLabelText(/Bearer Token dal Vault/i), { target: { value: 'pg_tok_123' } });
    fireEvent.submit(screen.getByRole('button', { name: /Accedi al Workspace/i }).closest('form')!);
    await waitFor(() => expect(onClose).toHaveBeenCalled());

    cleanup();
    setSessionBearerToken(null);
    // Passcode login failure
    vi.stubGlobal('fetch', makeMockFetch({ authenticated: false, requiresBootstrap: false }).fn);
    render(
      <AuthProvider>
        <AuthModal isOpen={true} onClose={vi.fn()} />
      </AuthProvider>,
    );
    await waitFor(() => expect(screen.getByRole('button', { name: /Passcode Admin/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Passcode Admin/i }));
    fireEvent.change(screen.getByLabelText(/Passcode Amministratore Ambiente/i), { target: { value: 'badcode' } });
    fireEvent.submit(screen.getByRole('button', { name: /Accedi al Workspace/i }).closest('form')!);
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());

    cleanup();
    // Authenticated admin with failing users/tokens endpoints -> hits all catch blocks
    setSessionBearerToken('pg_admin_tok');
    vi.stubGlobal('fetch', makeMockFetch({ authenticated: true, role: 'admin', failAdminEndpoints: true }).fn);
    render(
      <AuthProvider>
        <AuthModal isOpen={true} onClose={vi.fn()} />
      </AuthProvider>,
    );
    await waitFor(() => expect(screen.getByRole('button', { name: /Token Vault/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Token Vault/i }));
    await waitFor(() => expect(screen.getByText(/Vault RPC failed/i)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Genera Token/i }));
    fireEvent.click(screen.getByRole('button', { name: /Utenti & Ruoli/i }));
    await waitFor(() => expect(screen.getByText(/Users DB failed/i)).toBeTruthy());
    fireEvent.change(screen.getByPlaceholderText('Username'), { target: { value: 'gauss' } });
    fireEvent.change(screen.getByPlaceholderText('Password (min 8 char)'), { target: { value: 'GaussPass123!' } });
    fireEvent.click(screen.getByRole('button', { name: /^Crea$/i }));
  });

  it('covers NotebookPanel (Run All, edit, add/delete, restart cancel/confirm, exports), StorageSyncButton, VeriphyCasPanel & Tooltip', async () => {
    const fetchMock = makeMockFetch();
    vi.stubGlobal('fetch', fetchMock.fn);
    const execSpy = vi.spyOn(notebookKernel, 'executeCell').mockResolvedValue({
      stdout: 'kernel cell output',
      stderr: '',
      status: 'success',
      durationMs: 7,
    });
    const restartSpy = vi.spyOn(notebookKernel, 'restartKernel').mockImplementation(() => {});

    function StorageSyncHarness() {
      const storage = useStorageProvider();
      return (
        <div>
          <StorageSyncButton />
          <button type="button" onClick={() => void storage.setGitHubRepoTarget('acme', 'lean-repo', 'main')}>
            SetGH
          </button>
        </div>
      );
    }

    const { container } = render(
      <AuthProvider>
        <PyodideProvider>
          <ProjectProvider>
            <StorageProvider>
              <NotebookPanel />
              <StorageSyncHarness />
              <VeriphyCasPanel />
              <Tooltip content="Helpful tooltip">
                <AriaButton type="button">Hover target</AriaButton>
              </Tooltip>
            </StorageProvider>
          </ProjectProvider>
        </PyodideProvider>
      </AuthProvider>,
    );

    // NotebookPanel actions
    fireEvent.click(screen.getByRole('button', { name: /Run All/i }));
    await waitFor(() => expect(execSpy).toHaveBeenCalled());

    const textareas = container.querySelectorAll('textarea');
    fireEvent.change(textareas[0]!, { target: { value: 'x = 99\nprint(x)' } });
    fireEvent.click(screen.getByRole('button', { name: /Add Cell/i }));
    fireEvent.click(screen.getAllByRole('button', { name: /^Run$/i })[0]!);
    await waitFor(() => expect(screen.getAllByText(/kernel cell output/i).length).toBeGreaterThan(0));

    // Delete cell down to 1 cell (and verify delete on 1 cell is guarded)
    for (const delBtn of screen.getAllByTitle('Delete cell')) {
      fireEvent.click(delBtn);
    }

    // Restart cancel -> confirm
    fireEvent.click(screen.getByRole('button', { name: /Restart Kernel/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Cancel$/i }));
    fireEvent.click(screen.getByRole('button', { name: /Restart Kernel/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Confirm$/i }));
    expect(restartSpy).toHaveBeenCalled();

    // Exports
    fireEvent.click(screen.getByTitle(/Export as standard Jupyter \.ipynb/i));
    fireEvent.click(screen.getByTitle(/Export as \.polyglot-notebook/i));

    // StorageSyncButton GitHub target switch
    fireEvent.click(screen.getByRole('button', { name: 'SetGH' }));
    await waitFor(() => expect(screen.getByText('lean-repo@main')).toBeTruthy());

    // VeriphyCasPanel success & catch branch
    const polyInput = screen.getByPlaceholderText(/e\.g\. x\^2 - y\^2/i);
    fireEvent.change(polyInput, { target: { value: 'x^2 - 1' } });
    fireEvent.click(screen.getByRole('button', { name: /Factor Polynomial/i }));
    await waitFor(() => expect(screen.getByText(/\(x - y\) \* \(x \+ y\)/i)).toBeTruthy());

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    fireEvent.click(screen.getByRole('button', { name: /Extract Coefficients/i }));
    await waitFor(() =>
      expect(
        fetchMock.fn.mock.calls.some(([u]) => String(u).includes('/api/v1/autocorrect/cas/coefficients'))
      ).toBe(true)
    );
    errSpy.mockRestore();

    // Tooltip focus/hover
    const tipBtn = screen.getByRole('button', { name: 'Hover target' });
    fireEvent.mouseEnter(tipBtn);
    fireEvent.focus(tipBtn);
  });
});
