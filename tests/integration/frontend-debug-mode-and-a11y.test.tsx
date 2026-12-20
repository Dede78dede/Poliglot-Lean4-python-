// @vitest-environment jsdom
/**
 * Specialized Accessibility Audit Suite (axe-core) & Debug Mode UI Integration
 *
 * Audits:
 * - DebugModeDrawer (live SSE stream parsing, filters, pause/resume buffering,
 *   clear, export, Escape close, error/reconnect states)
 * - AdminDiagnosticsPanel (readiness check, contract parity, Lean CI export, RBAC gate)
 * - SetupHelperPanel (secrets configuration helper with external real links)
 *
 * Asserts zero critical or serious axe-core WCAG violations on every rendered view.
 */

import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import axe from 'axe-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DebugModeDrawer,
  formatClientDebugExport,
} from '../../src/components/debug/DebugModeDrawer';
import { AdminDiagnosticsPanel } from '../../src/components/debug/AdminDiagnosticsPanel';
import { SetupHelperPanel } from '../../src/components/secrets/SetupHelperPanel';
import { setSessionBearerToken } from '../../src/services/auth/api-client';
import type { LogEntry } from '../../shared/logging/logger';

function makeSseResponse(chunks: readonly string[]): Response {
  const encoder = new TextEncoder();
  let index = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index < chunks.length) {
        controller.enqueue(encoder.encode(chunks[index] ?? ''));
        index += 1;
      } else {
        controller.close();
      }
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
  });
}

async function expectNoSeriousA11yViolations(container: HTMLElement): Promise<void> {
  const results = await axe.run(container, {
    rules: {
      // jsdom does not compute stylesheet colors/canvas metrics reliably
      'color-contrast': { enabled: false },
    },
  });
  const blocking = results.violations.filter(
    (v) => v.impact === 'critical' || v.impact === 'serious',
  );
  expect(
    blocking.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.length })),
  ).toEqual([]);
}

const SAMPLE_ENTRIES: readonly LogEntry[] = [
  {
    timestamp: '2026-12-18T10:00:00.123Z',
    level: 'info',
    service: 'kernel-api',
    correlationId: 'cid-1',
    traceId: 'trace-1',
    message: 'Kernel check passed',
    durationMs: 18,
    details: { module: 'Main.lean' },
  },
  {
    timestamp: '2026-12-18T10:00:01.456Z',
    level: 'error',
    service: 'runner',
    correlationId: 'cid-2',
    message: 'Timeout executing lake',
  },
];

describe('axe-core accessibility & Debug Mode UI suite', () => {
  const originalFetch = globalThis.fetch;
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;

  beforeEach(() => {
    setSessionBearerToken('test-admin-token-in-memory');
    URL.createObjectURL = vi.fn(() => 'blob:mock-download');
    URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    cleanup();
    setSessionBearerToken(null);
    globalThis.fetch = originalFetch;
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
  });

  it('formats JSON, NDJSON, and TXT debug exports deterministically', () => {
    const json = formatClientDebugExport(SAMPLE_ENTRIES, 'json');
    expect(json.mimeType).toContain('application/json');
    expect(JSON.parse(json.content)).toHaveLength(2);

    const ndjson = formatClientDebugExport(SAMPLE_ENTRIES, 'ndjson');
    expect(ndjson.content.split('\n')).toHaveLength(2);

    const txt = formatClientDebugExport(SAMPLE_ENTRIES, 'txt');
    expect(txt.content).toContain('Kernel check passed (18ms)');
    expect(txt.content).toContain('Timeout executing lake');
  });

  it('DebugModeDrawer passes axe-core, streams SSE logs, filters, expands, pauses, exports, and clears', async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/v1/debug/stream')) {
        const headers = new Headers(init?.headers);
        expect(headers.get('Authorization')).toBe('Bearer test-admin-token-in-memory');
        expect(url).not.toContain('token=');
        return makeSseResponse([
          `event: connected\ndata: ${JSON.stringify({ backlog: [SAMPLE_ENTRIES[0]] })}\n\n`,
          `event: log\ndata: ${JSON.stringify(SAMPLE_ENTRIES[1])}\n\n`,
        ]);
      }
      if (url.includes('/api/v1/debug/logs') && init?.method === 'DELETE') {
        return new Response(JSON.stringify({ ok: true, cleared: true }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    });

    const onClose = vi.fn();
    const { container } = render(React.createElement(DebugModeDrawer, { isOpen: true, onClose }));

    await waitFor(() => {
      expect(screen.getByText('Kernel check passed')).toBeTruthy();
      expect(screen.getByText('Timeout executing lake')).toBeTruthy();
    });

    await expectNoSeriousA11yViolations(container);

    // Expand details for first log row
    fireEvent.click(screen.getByRole('button', { name: /Kernel check passed/i }));
    expect(screen.getByText(/trace-1/)).toBeTruthy();

    // Filter by level = error
    fireEvent.click(screen.getByRole('button', { name: 'error' }));
    expect(screen.queryByText('Kernel check passed')).toBeNull();
    expect(screen.getByText('Timeout executing lake')).toBeTruthy();

    // Reset via empty search query then Azzera filtri
    fireEvent.change(screen.getByLabelText('Cerca nei log'), { target: { value: 'no-such-entry' } });
    fireEvent.click(screen.getByRole('button', { name: 'Azzera filtri' }));
    expect(screen.getByText('Kernel check passed')).toBeTruthy();

    // Pause / Resume toggle
    fireEvent.click(screen.getByRole('button', { name: 'Pausa' }));
    expect(screen.getByRole('button', { name: 'Riprendi' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Riprendi' }));

    // Trigger export buttons (JSON / NDJSON / TXT)
    fireEvent.click(screen.getByRole('button', { name: 'JSON' }));
    fireEvent.click(screen.getByRole('button', { name: 'NDJSON' }));
    fireEvent.click(screen.getByRole('button', { name: 'TXT' }));
    expect(URL.createObjectURL).toHaveBeenCalledTimes(3);

    // Clear logs
    fireEvent.click(screen.getByRole('button', { name: 'Pulisci' }));
    await waitFor(() => {
      expect(screen.getByText('Nessun evento corrisponde ai filtri attuali.')).toBeTruthy();
    });

    // Escape closes drawer
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('DebugModeDrawer handles 403 unauthorized error and reconnect button cleanly', async () => {
    let attempt = 0;
    globalThis.fetch = vi.fn(async () => {
      attempt += 1;
      if (attempt === 1) {
        return new Response(JSON.stringify({ detail: 'Forbidden' }), { status: 403 });
      }
      return makeSseResponse([
        `event: connected\ndata: ${JSON.stringify({ backlog: [SAMPLE_ENTRIES[0]] })}\n\n`,
      ]);
    });

    render(React.createElement(DebugModeDrawer, { isOpen: true, onClose: vi.fn() }));
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('privilegi amministratore');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Riconnetti' }));
    await waitFor(() => {
      expect(screen.getByText('Kernel check passed')).toBeTruthy();
    });
  });

  it('AdminDiagnosticsPanel gates Debug Mode to admins, executes diagnostic actions, and passes axe-core', async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/readyz') {
        return new Response(JSON.stringify({ status: 'ready' }), { status: 200 });
      }
      if (url.includes('/api/v1/contracts/parity-check')) {
        return new Response(JSON.stringify({ ok: true, value: { status: 'synced' } }), { status: 200 });
      }
      if (url.includes('/lspec-ci-template')) {
        return new Response('name: lean-ci\n', { status: 200 });
      }
      return makeSseResponse([`event: connected\ndata: {"backlog":[]}\n\n`]);
    });

    const nonAdmin = render(React.createElement(AdminDiagnosticsPanel, { isAdmin: false }));
    expect(nonAdmin.queryByRole('button', { name: /Apri Debug Mode/i })).toBeNull();
    nonAdmin.unmount();

    const { container } = render(
      React.createElement(AdminDiagnosticsPanel, { isAdmin: true, activeProjectId: 'proj-1' }),
    );
    await expectNoSeriousA11yViolations(container);

    fireEvent.click(screen.getByRole('button', { name: 'Verifica server' }));
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain('Server pronto');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Parità contratti' }));
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain('Contratti verificati');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Export CI Lean' }));
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain('Workflow YAML esportato');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Apri Debug Mode' }));
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: 'Debug Mode Log Console' })).toBeTruthy();
    });
  });

  it('SetupHelperPanel passes axe-core accessibility audit', async () => {
    const { container } = render(React.createElement(SetupHelperPanel));
    await expectNoSeriousA11yViolations(container);
  });

  it('DebugModeDrawer handles pause buffering, service filter, cleared event, and non-stream fallback', async () => {
    let enqueueLog: ((chunk: string) => void) | null = null;
    let closeStream: (() => void) | null = null;
    const encoder = new TextEncoder();

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v1/debug/stream')) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            enqueueLog = (chunk: string) => controller.enqueue(encoder.encode(chunk));
            closeStream = () => controller.close();
            controller.enqueue(
              encoder.encode(`event: connected\ndata: ${JSON.stringify({ backlog: [SAMPLE_ENTRIES[0]] })}\n\n`),
            );
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        });
      }
      return new Response('{}', { status: 404 });
    });

    const { rerender } = render(React.createElement(DebugModeDrawer, { isOpen: false, onClose: vi.fn() }));
    expect(screen.queryByRole('dialog')).toBeNull();

    rerender(React.createElement(DebugModeDrawer, { isOpen: true, onClose: vi.fn() }));
    await waitFor(() => {
      expect(screen.getByText('Kernel check passed')).toBeTruthy();
    });

    // Pause, push live log while paused, verify counter, then resume
    fireEvent.click(screen.getByRole('button', { name: 'Pausa' }));
    enqueueLog?.(`event: log\ndata: ${JSON.stringify(SAMPLE_ENTRIES[1])}\n\n`);
    await waitFor(() => {
      expect(screen.getByText(/In pausa \(1 nuovi\)/)).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Riprendi' }));
    await waitFor(() => {
      expect(screen.getByText('Timeout executing lake')).toBeTruthy();
    });

    // Filter by service
    fireEvent.change(screen.getByLabelText('Filtra per servizio'), { target: { value: 'kernel' } });
    expect(screen.getByText('Kernel check passed')).toBeTruthy();
    expect(screen.queryByText('Timeout executing lake')).toBeNull();

    // Server broadcasts cleared event
    enqueueLog?.('event: cleared\ndata: {"timestamp":"2026-12-18T10:01:00Z"}\n\n');
    await waitFor(() => {
      expect(screen.getByText('Nessun evento corrisponde ai filtri attuali.')).toBeTruthy();
    });
    closeStream?.();

    // Also test non-streaming body fallback & network rejection
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v1/debug/stream')) {
        return { ok: true, status: 200, body: null } as Response;
      }
      return new Response(JSON.stringify({ entries: [SAMPLE_ENTRIES[0]] }), { status: 200 });
    });
    rerender(React.createElement(DebugModeDrawer, { isOpen: false, onClose: vi.fn() }));
    rerender(React.createElement(DebugModeDrawer, { isOpen: true, onClose: vi.fn() }));
    await waitFor(() => {
      expect(screen.getByText('Kernel check passed')).toBeTruthy();
    });
  });

  it('AdminDiagnosticsPanel reports error and network failure statuses cleanly', async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/readyz') {
        return new Response(JSON.stringify({ error: 'kimina offline' }), { status: 503 });
      }
      if (url.includes('/parity-check')) {
        return new Response(JSON.stringify({ ok: false, error: { message: 'drift detected' } }), { status: 500 });
      }
      if (url.includes('/lspec-ci-template')) {
        return new Response('missing', { status: 404 });
      }
      throw new Error('offline');
    });

    render(React.createElement(AdminDiagnosticsPanel, { isAdmin: false, activeProjectId: 'proj-err' }));

    fireEvent.click(screen.getByRole('button', { name: 'Verifica server' }));
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain('Server non pronto');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Parità contratti' }));
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain('Verifica fallita');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Export CI Lean' }));
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain('Export CI non riuscito');
    });

    // Hard network failures
    globalThis.fetch = vi.fn(async () => {
      throw new Error('network down');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Verifica server' }));
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain('Impossibile raggiungere');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Parità contratti' }));
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain('Errore di rete');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Export CI Lean' }));
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain('Errore durante il download');
    });
  });

  it('covers DebugModeDrawer and AdminDiagnosticsPanel edge branches cleanly', async () => {
    // 1. DebugModeDrawer: tokenless, malformed SSE, non-Escape key, row collapse, empty-filter download
    setSessionBearerToken(null);
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v1/debug/stream')) {
        return makeSseResponse([
          `: keep-alive comment\n\n`,
          `event: log\ndata: {bad-json\n\n`,
          `event: connected\ndata: ${JSON.stringify({ backlog: [SAMPLE_ENTRIES[0]] })}\n\n`,
        ]);
      }
      return new Response('{}', { status: 404 });
    });

    const onClose = vi.fn();
    const { unmount } = render(React.createElement(DebugModeDrawer, { isOpen: true, onClose }));
    await waitFor(() => {
      expect(screen.getByText('Kernel check passed')).toBeTruthy();
    });
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(onClose).not.toHaveBeenCalled();

    // Expand then collapse
    const rowBtn = screen.getByRole('button', { name: /Kernel check passed/i });
    fireEvent.click(rowBtn);
    fireEvent.click(rowBtn);

    // Search miss + download fallback uses full entries
    fireEvent.change(screen.getByLabelText('Cerca nei log'), { target: { value: 'missing-query' } });
    fireEvent.click(screen.getByRole('button', { name: 'JSON' }));
    expect(URL.createObjectURL).toHaveBeenCalled();
    unmount();

    // 2. DebugModeDrawer: HTTP 500 + pause/resume in error state
    globalThis.fetch = vi.fn(async () => new Response('boom', { status: 500 }));
    const err500 = render(React.createElement(DebugModeDrawer, { isOpen: true, onClose: vi.fn() }));
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('HTTP 500');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Pausa' }));
    fireEvent.click(screen.getByRole('button', { name: 'Riprendi' }));
    err500.unmount();

    // 3. DebugModeDrawer: Error rejection + non-Error rejection
    globalThis.fetch = vi.fn(async () => {
      throw new Error('stream dropped');
    });
    const rej1 = render(React.createElement(DebugModeDrawer, { isOpen: true, onClose: vi.fn() }));
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('stream dropped');
    });
    rej1.unmount();

    globalThis.fetch = vi.fn(async () => {
      throw 'raw string failure';
    });
    const rej2 = render(React.createElement(DebugModeDrawer, { isOpen: true, onClose: vi.fn() }));
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('interrotta');
    });
    rej2.unmount();

    // 4. AdminDiagnosticsPanel: empty JSON payloads for 200 and non-200
    globalThis.fetch = vi.fn(async () => new Response('{}', { status: 200 }));
    const okEmpty = render(React.createElement(AdminDiagnosticsPanel, { isAdmin: false }));
    fireEvent.click(screen.getByRole('button', { name: 'Verifica server' }));
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain('ready');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Parità contratti' }));
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain('synced');
    });
    okEmpty.unmount();

    globalThis.fetch = vi.fn(async () => new Response('{}', { status: 500 }));
    render(React.createElement(AdminDiagnosticsPanel, { isAdmin: false }));
    fireEvent.click(screen.getByRole('button', { name: 'Verifica server' }));
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain('HTTP 500');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Parità contratti' }));
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain('HTTP 500');
    });
  });
});
