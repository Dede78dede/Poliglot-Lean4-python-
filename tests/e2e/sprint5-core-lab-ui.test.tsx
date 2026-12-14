// @vitest-environment jsdom
import React from 'react';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App } from '../../src/App';
import { settingsStore } from '../../src/services/settings/settings-store';
import { setSessionBearerToken } from '../../src/services/auth/api-client';

vi.mock('@monaco-editor/react', () => ({
  __esModule: true,
  default: ({ value, onChange }: { value?: string; onChange?: (v: string) => void }) => (
    <textarea
      data-testid="mock-monaco-editor"
      value={value ?? ''}
      onChange={(e) => onChange?.(e.target.value)}
    />
  ),
  DiffEditor: ({ original, modified }: { original?: string; modified?: string }) => (
    <div data-testid="mock-monaco-diff">
      {original}
      {modified}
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
  constructor() {
    setTimeout(() => {
      this.onmessage?.({ data: { type: 'PYODIDE_READY' } } as MessageEvent);
    }, 0);
  }
  addEventListener() {}
  removeEventListener() {}
  postMessage() {}
  terminate() {}
}

describe('Sprint 5 Core vs Advanced Lab Progressive Disclosure & Gemini Server UI', () => {
  beforeEach(() => {
    localStorage.clear();
    settingsStore.resetAllToDefaults();
    setSessionBearerToken(null);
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
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/v1/auth/status')) {
          return new Response(
            JSON.stringify({ requiresBootstrap: false, envPasscodeConfigured: false, userCount: 1 }),
            { status: 200 },
          );
        }
        if (url.includes('/api/v1/auth/me') || url.includes('/api/v1/chat/completions')) {
          return new Response(JSON.stringify({ authenticated: false, detail: 'Unauthorized' }), {
            status: 401,
          });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('starts in clean Core mode, hides Lab surfaces and Gemini key input, and toggles to Laboratorio avanzato cleanly', async () => {
    render(<App />);
    await waitFor(() => expect(screen.getByText(/POLYGLOT CODE STUDIO/i)).toBeTruthy());

    // 1. Header nav exposes Core sections only
    const nav = screen.getByRole('navigation', { name: /Studio Navigation/i });
    expect(within(nav).getByRole('button', { name: /Dual Editor/i })).toBeTruthy();
    expect(within(nav).getByRole('button', { name: /Native Notebook/i })).toBeTruthy();
    expect(within(nav).getByRole('button', { name: /Settings/i })).toBeTruthy();
    expect(within(nav).queryByRole('button', { name: /Femev Inspector/i })).toBeNull();
    expect(within(nav).queryByRole('button', { name: /Proof Ledger/i })).toBeNull();
    expect(within(nav).queryByRole('button', { name: /Design System/i })).toBeNull();

    // 2. Editor bar hides Fix, Provers, Collab in Core mode
    expect(screen.queryByRole('button', { name: /^Auto-Correction$/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Proof Automation$/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Toggle Real-Time Collaboration/i })).toBeNull();

    // 3. SettingsModal Appearance Workspace Focus Mode + Providers tab (no Gemini API Key input)
    fireEvent.keyDown(window, { key: ',', ctrlKey: true });
    const settingsDialog = await waitFor(() =>
      screen.getByRole('dialog', { name: /Polyglot Studio Settings/i }),
    );
    fireEvent.click(within(settingsDialog).getByRole('button', { name: /Appearance/i }));
    const modeSelect = within(settingsDialog).getByLabelText(/Workspace Focus Mode/i);
    fireEvent.change(modeSelect, { target: { value: 'lab' } });
    fireEvent.change(modeSelect, { target: { value: 'core' } });
    fireEvent.click(within(settingsDialog).getByRole('button', { name: /Providers/i }));
    expect(within(settingsDialog).getByText(/Managed server-side via environment configuration/i)).toBeTruthy();
    expect(within(settingsDialog).queryByLabelText(/Gemini API Key/i)).toBeNull();
    fireEvent.click(screen.getByTitle(/Close Settings \(Esc\)/i));

    // 4. Left Dock shows Core tabs (Files, Chat) and hides Lab tabs
    fireEvent.click(screen.getByRole('button', { name: /Toggle Workbench Dock/i }));
    const dock = await waitFor(() => screen.getByLabelText('Workbench Left Dock'));
    expect(within(dock).getByRole('button', { name: 'Files' })).toBeTruthy();
    expect(within(dock).getByRole('button', { name: 'Chat' })).toBeTruthy();
    expect(within(dock).queryByRole('button', { name: 'LSpec' })).toBeNull();
    expect(within(dock).queryByRole('button', { name: 'Pipeline' })).toBeNull();
    expect(within(dock).queryByRole('button', { name: 'Archon' })).toBeNull();
    expect(within(dock).queryByRole('button', { name: 'DAG' })).toBeNull();

    // 4b. Core Chat tab handles 401 server error & lets user switch to Local Fallback (no-ai)
    fireEvent.click(within(dock).getByRole('button', { name: 'Chat' }));
    const chatBox = await waitFor(() =>
      within(dock).getByPlaceholderText(/Ask a question, enter code, or type \//i),
    );
    fireEvent.change(chatBox, { target: { value: 'Prove 1 + 1 = 2' } });
    fireEvent.keyDown(chatBox, { key: 'Enter' });

    const fallbackBtn = await waitFor(() =>
      within(dock).getByRole('button', { name: /Passa a Fallback Locale \(no-ai\)/i }),
    );
    expect(within(dock).getByRole('button', { name: /Apri Login/i })).toBeTruthy();
    fireEvent.click(fallbackBtn);
    await waitFor(() =>
      expect(within(dock).getByText(/Deterministic Local Heuristics active/i)).toBeTruthy(),
    );

    fireEvent.change(chatBox, { target: { value: 'Local check' } });
    fireEvent.keyDown(chatBox, { key: 'Enter' });
    await waitFor(() =>
      expect(within(dock).getByText(/\[Deterministic Local Heuristic\]/i)).toBeTruthy(),
    );
    fireEvent.click(within(dock).getByRole('button', { name: 'Files' }));

    // 5. Switch to Laboratorio avanzato reveals Lab views, editor tools, and dock tabs
    const modeGroup = screen.getByRole('group', { name: 'Modalita spazio di lavoro' });
    fireEvent.click(within(modeGroup).getByRole('button', { name: 'Laboratorio avanzato' }));

    expect(within(nav).getByRole('button', { name: /Femev Inspector/i })).toBeTruthy();
    expect(within(nav).getByRole('button', { name: /Proof Ledger/i })).toBeTruthy();
    expect(within(nav).getByRole('button', { name: /Design System/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Auto-Correction$/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Proof Automation$/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Toggle Real-Time Collaboration/i })).toBeTruthy();
    expect(within(dock).getByRole('button', { name: 'LSpec' })).toBeTruthy();
    expect(within(dock).getByRole('button', { name: 'Pipeline' })).toBeTruthy();
    expect(within(dock).getByRole('button', { name: 'Archon' })).toBeTruthy();
    expect(within(dock).getByRole('button', { name: 'DAG' })).toBeTruthy();

    // 6. Drawer toggle & switching from Lab view (FEMEV) back to Core returns to Editor cleanly
    fireEvent.click(screen.getByRole('button', { name: /Apri menu navigazione/i }));
    const drawer = await waitFor(() => screen.getByRole('dialog', { name: /POLYGLOT STUDIO/i }));
    const drawerModeGroup = within(drawer).getByRole('group', { name: 'Modalita spazio di lavoro drawer' });
    fireEvent.click(within(drawerModeGroup).getByRole('button', { name: 'Core' }));
    expect(within(drawer).queryByRole('menuitem', { name: /Proof Ledger/i })).toBeNull();
    fireEvent.click(within(drawerModeGroup).getByRole('button', { name: 'Laboratorio avanzato' }));
    expect(within(drawer).getByRole('menuitem', { name: /Proof Ledger/i })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Chiudi menu navigazione/i }));

    fireEvent.keyDown(window, { key: '3', altKey: true });
    fireEvent.click(within(modeGroup).getByRole('button', { name: 'Core' }));
    expect(within(nav).queryByRole('button', { name: /Femev Inspector/i })).toBeNull();
  });
});
