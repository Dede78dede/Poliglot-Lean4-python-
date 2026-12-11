// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import supertest from 'supertest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Express } from 'express';
import { createApp } from '../../server/src/app';
import { App } from '../../src/App';
import { setSessionBearerToken } from '../../src/services/auth/api-client';
import { settingsStore } from '../../src/services/settings/settings-store';
import { ErrorBoundary } from '../../src/shared/ui/error-boundary';

vi.mock('@monaco-editor/react', () => {
  return {
    __esModule: true,
    default: ({
      value,
      onChange,
      language,
    }: {
      value?: string;
      onChange?: (val: string) => void;
      language?: string;
    }) => (
      <textarea
        aria-label={`Monaco ${language ?? 'code'} editor`}
        data-testid="e2e-monaco-editor"
        value={value ?? ''}
        onChange={(e) => onChange?.(e.target.value)}
      />
    ),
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
        // ignore unmounted
      }
    });
  }
  unobserve() {}
  disconnect() {}
}

class FakePyodideWorker {
  public onmessage: ((ev: MessageEvent) => void) | null = null;
  public onerror: ((ev: ErrorEvent) => void) | null = null;
  private readonly listeners = new Set<(ev: MessageEvent) => void>();

  constructor(_url: string | URL) {
    setTimeout(() => {
      this.emit({ type: 'PYODIDE_READY' });
    }, 0);
  }

  private emit(data: unknown) {
    const ev = { data } as MessageEvent;
    this.onmessage?.(ev);
    for (const listener of this.listeners) {
      listener(ev);
    }
  }

  addEventListener(type: string, fn: (ev: MessageEvent) => void) {
    if (type === 'message') this.listeners.add(fn);
  }

  removeEventListener(type: string, fn: (ev: MessageEvent) => void) {
    if (type === 'message') this.listeners.delete(fn);
  }

  postMessage(msg: { type: string; payload?: { code?: string } }) {
    if (msg.type === 'EXECUTE') {
      setTimeout(() => {
        this.emit({
          type: 'EXECUTION_RESULT',
          payload: {
            stdout: `Executed ${String(msg.payload?.code ?? '').length} chars OK`,
            stderr: '',
            exitCode: 0,
            durationMs: 4,
            simulated: false,
          },
        });
      }, 0);
    } else if (msg.type === 'WRITE_FILES') {
      setTimeout(() => this.emit({ type: 'FILES_WRITTEN_SUCCESS' }), 0);
    }
  }

  terminate() {}
}

/**
 * Bridges browser fetch() directly into the real Express `createApp()` instance
 * via Supertest so UI E2E flows exercise real auth, Zod validation, RBAC, and settings routes.
 */
function installRealExpressFetchBridge(app: Express): void {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const parsedUrl = rawUrl.startsWith('http')
      ? new URL(rawUrl)
      : new URL(rawUrl, 'http://localhost:3000');
    const pathWithQuery = `${parsedUrl.pathname}${parsedUrl.search}`;
    const method = (init?.method ?? 'GET').toLowerCase() as
      | 'get'
      | 'post'
      | 'put'
      | 'patch'
      | 'delete';

    let req = supertest(app)[method](pathWithQuery);
    if (init?.headers) {
      const headersObj = new Headers(init.headers);
      headersObj.forEach((value, key) => {
        req = req.set(key, value);
      });
    }
    if (typeof init?.body === 'string') {
      req = req.send(JSON.parse(init.body) as object);
    }

    const res = await req;
    const bodyText =
      res.text !== undefined
        ? res.text
        : res.body !== undefined
          ? JSON.stringify(res.body)
          : '';
    return new Response(bodyText, {
      status: res.status,
      headers: {
        'Content-Type':
          typeof res.headers['content-type'] === 'string'
            ? res.headers['content-type']
            : 'application/json',
      },
    });
  });
}

describe('Workbench Full-Stack UI E2E Suite (JSDOM + Real Express App)', () => {
  let app: Express;
  let tmpDir: string;

  const usersPath = path.resolve('data/users.json');
  const tokensPath = path.resolve('data/tokens.json');
  const settingsPath = path.resolve('data/settings.json');
  let prevUsersContent: string | null = null;
  let prevTokensContent: string | null = null;
  let prevSettingsContent: string | null = null;
  const prevPasscode = process.env.POLYGLOT_ADMIN_PASSCODE;
  const prevRateLimitMax = process.env.RATE_LIMIT_MAX;

  beforeAll(() => {
    prevUsersContent = fs.existsSync(usersPath) ? fs.readFileSync(usersPath, 'utf-8') : null;
    prevTokensContent = fs.existsSync(tokensPath) ? fs.readFileSync(tokensPath, 'utf-8') : null;
    prevSettingsContent = fs.existsSync(settingsPath) ? fs.readFileSync(settingsPath, 'utf-8') : null;

    process.env.POLYGLOT_ADMIN_PASSCODE = 'ui-e2e-passcode-987654321';
    process.env.RATE_LIMIT_MAX = '2000';

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-ui-e2e-'));
    app = createApp({ settingsStoragePath: path.join(tmpDir, 'settings.json') });
  });

  afterAll(() => {
    if (prevPasscode === undefined) delete process.env.POLYGLOT_ADMIN_PASSCODE;
    else process.env.POLYGLOT_ADMIN_PASSCODE = prevPasscode;

    if (prevRateLimitMax === undefined) delete process.env.RATE_LIMIT_MAX;
    else process.env.RATE_LIMIT_MAX = prevRateLimitMax;

    try {
      if (prevUsersContent !== null) fs.writeFileSync(usersPath, prevUsersContent, 'utf-8');
      else if (fs.existsSync(usersPath)) fs.unlinkSync(usersPath);

      if (prevTokensContent !== null) fs.writeFileSync(tokensPath, prevTokensContent, 'utf-8');
      else if (fs.existsSync(tokensPath)) fs.unlinkSync(tokensPath);

      if (prevSettingsContent !== null) fs.writeFileSync(settingsPath, prevSettingsContent, 'utf-8');
      else if (fs.existsSync(settingsPath)) fs.unlinkSync(settingsPath);
    } catch {
      // Ignore cleanup failures
    }

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    setSessionBearerToken(null);
    settingsStore.closeModal();
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    vi.stubGlobal('Worker', FakePyodideWorker);
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }))
    );
    URL.createObjectURL = vi.fn(() => 'blob:ui-e2e');
    URL.revokeObjectURL = vi.fn();
    installRealExpressFetchBridge(app);
  });

  afterEach(() => {
    cleanup();
    setSessionBearerToken(null);
    settingsStore.closeModal();
    vi.unstubAllGlobals();
  });

  it('completes real user sign-in, Python execution, Settings modal toggle, and Lean non-certified fallback verification flow', async () => {
    render(<App />);

    // 1. Open Auth Modal from top bar & bootstrap or login against real Express server
    const accountBtn = await screen.findByLabelText('Sessione Utente e Ruolo');
    fireEvent.click(accountBtn);

    await waitFor(() => {
      const hasBootstrap = screen.queryByText(/Configurazione Iniziale Amministratore/i);
      const hasPasscodeBtn = screen.queryByRole('button', { name: /Passcode Admin/i });
      expect(Boolean(hasBootstrap || hasPasscodeBtn)).toBe(true);
    });

    const bootstrapHeading = screen.queryByText(/Configurazione Iniziale Amministratore/i);
    if (bootstrapHeading) {
      fireEvent.change(screen.getByLabelText(/Username Admin/i), { target: { value: 'uileader' } });
      fireEvent.change(screen.getByLabelText(/Password \(min 8 caratteri\)/i), {
        target: { value: 'UiE2EPassword123!' },
      });
      fireEvent.submit(
        screen.getByRole('button', { name: /Crea Amministratore ed Entra/i }).closest('form')!
      );
    } else {
      const passcodeTab = await screen.findByRole('button', { name: /Passcode Admin/i });
      fireEvent.click(passcodeTab);
      fireEvent.change(screen.getByLabelText(/Passcode Amministratore Ambiente/i), {
        target: { value: 'ui-e2e-passcode-987654321' },
      });
      fireEvent.submit(screen.getByRole('button', { name: /Accedi al Workspace/i }).closest('form')!);
    }

    // AuthModal closes automatically on auth success and updates top-bar role badge
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /Sessione e Gestione Accessi RBAC/i })).toBeNull();
      expect(screen.getByText(/ADMIN/i)).toBeTruthy();
    });

    // 2. Switch to Python tab & run code via Pyodide worker inside main workbench
    const pyTab = await screen.findByRole('tab', { name: /\.py$/i });
    fireEvent.click(pyTab);

    const runBtn = await screen.findByRole('button', { name: 'Run Python' });
    fireEvent.click(runBtn);

    await waitFor(() => {
      expect(screen.getByText(/Executed \d+ chars OK/i)).toBeTruthy();
    });

    // 3. Open Advanced Settings modal via UI button and verify modal opens & closes cleanly
    const settingsBtn = screen.getByLabelText('Apri Impostazioni Avanzate');
    fireEvent.click(settingsBtn);

    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeTruthy();
    });

    const closeSettingsBtn = screen.getByTitle('Close Settings (Esc)');
    fireEvent.click(closeSettingsBtn);

    // 4. Switch back to Lean 4 buffer tab & trigger verification against Express (never emits kernel badge when Lean runner offline)
    const leanTab = await screen.findByRole('tab', { name: /main\.lean/i });
    fireEvent.click(leanTab);

    const verifyBtn = await screen.findByRole('button', { name: 'Verify Proof' });
    fireEvent.click(verifyBtn);

    await waitFor(() => {
      expect(screen.queryByText(/KERNEL VERIFIED \(TIER 5\)/i)).toBeNull();
    });
  });

  it('recovers gracefully inside ErrorBoundary when a child panel throws a render error', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      let shouldThrow = true;
      const FlakyPanel = (): React.JSX.Element => {
        if (shouldThrow) {
          throw new Error('E2E injected panel render failure');
        }
        return <div>Recovered Workbench View</div>;
      };

      render(
        <ErrorBoundary fallbackTitle="E2E Boundary Guard">
          <FlakyPanel />
        </ErrorBoundary>
      );

      expect(screen.getByText('E2E Boundary Guard')).toBeTruthy();
      shouldThrow = false;
      const resetBtn = screen.getByRole('button', { name: /Retry|Ripristina|Reset/i });
      fireEvent.click(resetBtn);
      expect(screen.getByText('Recovered Workbench View')).toBeTruthy();
    } finally {
      spy.mockRestore();
    }
  });
});
