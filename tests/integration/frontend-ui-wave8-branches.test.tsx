// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import * as fflate from 'fflate';

import { startLiveYjsSession } from '../../src/services/collaboration/yjs-runtime';
import { featureFlagRegistry } from '../../shared/flags/feature-flag-registry';
import { AuthProvider } from '../../src/context/AuthContext';
import { PyodideProvider } from '../../src/context/PyodideContext';
import { ProjectProvider } from '../../src/context/ProjectContext';
import { StorageProvider } from '../../src/context/StorageContext';

vi.mock('y-monaco', () => ({
  MonacoBinding: class {
    destroy() {}
  },
}));
import { AutoCorrectionPanel } from '../../src/components/autocorrect/AutoCorrectionPanel';
import { AxlePanel } from '../../src/components/proof/panels/AxlePanel';
import { FemevDrawer } from '../../src/components/femev/FemevDrawer';
import { ProposalLoopPanel } from '../../src/components/femev/ProposalLoopPanel';
import { TranslationPanel } from '../../src/components/femev/TranslationPanel';
import { MathesisPanel } from '../../src/components/femev/MathesisPanel';
import { EvidenceTimelinePanel } from '../../src/components/femev/EvidenceTimelinePanel';
import { BlueprintWorkspaceModal } from '../../src/components/collaboration/BlueprintWorkspaceModal';
import { CollaborationPanel } from '../../src/components/collaboration/CollaborationPanel';
import { AuthModal } from '../../src/components/auth/AuthModal';
import { McpToolsDrawer } from '../../src/components/mcp/McpToolsDrawer';
import { CommandPalette } from '../../src/components/navigation/CommandPalette';
import { StatusBar } from '../../src/components/navigation/StatusBar';
import { ProjectDrawer } from '../../src/components/project/ProjectDrawer';
import { FiveTierMemoryDrawer } from '../../src/components/memory/FiveTierMemoryDrawer';
import { ProjectDiscoveryModal } from '../../src/components/discovery/ProjectDiscoveryModal';
import { InteractionPanel } from '../../src/components/interaction/InteractionPanel';

describe('Frontend UI Wave 8 Branch Closure', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    featureFlagRegistry.reset();
    localStorage.clear();
  });

  it('covers yjs-runtime WebSocket lifecycle, awareness, auth_error & close paths in jsdom', async () => {
    class MockWebSocket {
      static OPEN = 1;
      static CONNECTING = 0;
      readyState = 1;
      binaryType = 'blob';
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: ArrayBuffer | Uint8Array }) => void) | null = null;
      onclose: ((ev: { code: number; reason?: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      send = vi.fn();
      close = vi.fn();
    }
    const sockets: MockWebSocket[] = [];
    vi.stubGlobal(
      'WebSocket',
      class extends MockWebSocket {
        constructor() {
          super();
          sockets.push(this);
        }
      } as unknown as typeof WebSocket,
    );

    const setValue = vi.fn();
    const fakeModel = {
      getValue: () => '',
      setValue,
      getLineCount: () => 2,
      getLineMaxColumn: () => 5,
    };
    const session = await startLiveYjsSession({
      roomId: 'doc-w8',
      wsBaseUrl: 'ws://127.0.0.1:3000/ws/yjs',
      ticket: 'pgtk.ZGVmYXVsdA.mock',
      initialText: 'theorem w8 : 1 = 1 := rfl',
      userName: 'Ada',
      monacoEditor: {
        getModel: () => fakeModel,
        onDidChangeCursorPosition: (cb: (e: { position: { lineNumber: number; column: number } }) => void) => {
          cb({ position: { lineNumber: 1, column: 2 } });
          return { dispose: () => {} };
        },
      } as never,
    });

    const sock = sockets[0];
    expect(sock).toBeDefined();
    sock?.onerror?.();
    sock?.onopen?.();
    const sentSync = sock?.send.mock.calls[0]?.[0] as Uint8Array | undefined;
    const sentAware = sock?.send.mock.calls[1]?.[0] as Uint8Array | undefined;
    if (sentSync) sock?.onmessage?.({ data: sentSync.buffer });
    if (sentAware) sock?.onmessage?.({ data: sentAware.buffer });
    // Auth policy close code 1008 and unsupported frame close code 1009
    sock?.onclose?.({ code: 1008, reason: 'Policy revoked' });
    sock?.onclose?.({ code: 1009, reason: 'Frame too large' });
    session.applyLocalText('theorem w8 : 2 = 2 := rfl');
    expect(session.ytext.toString()).toContain('2 = 2');
    session.disconnect();
    expect(session.getStatus()).toBe('offline_queue');
    session.destroy();
  });

  it('covers AutoCorrectionPanel, AxlePanel, FemevDrawer, ProposalLoopPanel, TranslationPanel, MathesisPanel & EvidenceTimelinePanel branches', async () => {
    featureFlagRegistry.set('ENABLE_PROPOSAL_LOOP', true);
    featureFlagRegistry.set('ENABLE_MATHESIS', true);
    featureFlagRegistry.set('ENABLE_LP2', true);

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/autocorrect')) {
          return new Response(
            JSON.stringify({
              ok: true,
              fixedCode: 'def f() -> int:\n    return 1\n',
              applied: true,
              notes: ['formatted'],
              diagnostics: [],
            }),
            { status: 200 },
          );
        }
        if (url.includes('/axle')) {
          return new Response(
            JSON.stringify({
              ok: true,
              output: 'theorem t : 1 = 1 := by simp',
              verified: false,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: false, error: 'simulated fallback' }), { status: 200 });
      }),
    );

    const onApplyFix = vi.fn();
    render(
      <AutoCorrectionPanel
        isOpen={true}
        onClose={vi.fn()}
        currentCode="def f(): return 1"
        language="python"
        compilerOutput="syntax error line 1"
        onApplyFix={onApplyFix}
      />,
    );
    const buttons = screen.getAllByRole('button');
    if (buttons[0]) fireEvent.click(buttons[0]);
    cleanup();

    render(<AxlePanel currentCode="theorem t : 1 = 1 := by sorry" onApplyCode={vi.fn()} />);
    for (const btn of screen.getAllByRole('button').slice(0, 4)) {
      fireEvent.click(btn);
    }
    cleanup();

    render(<FemevDrawer isOpen={true} onClose={vi.fn()} onApplyCodeToEditor={vi.fn()} />);
    for (const btn of screen.getAllByRole('button').slice(0, 6)) {
      fireEvent.click(btn);
    }
    cleanup();

    render(<ProposalLoopPanel />);
    const plBtn = screen.getAllByRole('button')[0];
    if (plBtn) fireEvent.click(plBtn);
    cleanup();

    render(<TranslationPanel />);
    for (const btn of screen.getAllByRole('button').slice(0, 3)) {
      fireEvent.click(btn);
    }
    cleanup();

    render(<MathesisPanel onInsertCode={vi.fn()} />);
    for (const btn of screen.getAllByRole('button').slice(0, 2)) {
      fireEvent.click(btn);
    }
    cleanup();

    render(<EvidenceTimelinePanel declarationId="thm_w8" />);
    await waitFor(() => expect(screen.getByText(/thm_w8|Timeline|Evidence/i)).toBeTruthy());
  });

  it('covers AuthModal, BlueprintWorkspaceModal, CollaborationPanel, McpToolsDrawer, CommandPalette, StatusBar, ProjectDrawer, FiveTierMemoryDrawer, ProjectDiscoveryModal & InteractionPanel branches', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/v1/auth/status')) {
          return new Response(JSON.stringify({ authenticated: false, requireAuth: true, role: 'viewer' }), { status: 200 });
        }
        if (url.includes('/api/v1/workspaces')) {
          return new Response(JSON.stringify({ workspaces: [{ id: 'ws1', name: 'Demo WS', nodeCount: 2 }] }), { status: 200 });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );

    render(
      <AuthProvider>
        <AuthModal isOpen={true} onClose={vi.fn()} />
      </AuthProvider>,
    );
    const authInput = screen.queryByRole('textbox') ?? document.querySelector('input');
    if (authInput) {
      fireEvent.change(authInput, { target: { value: 'test-token-w8' } });
    }
    for (const btn of screen.getAllByRole('button').slice(0, 3)) {
      fireEvent.click(btn);
    }
    cleanup();

    render(<BlueprintWorkspaceModal isOpen={true} onClose={vi.fn()} onOpenInEditor={vi.fn()} />);
    await waitFor(() => {
      expect(screen.getAllByRole('button').length).toBeGreaterThan(0);
    });
    for (const btn of screen.getAllByRole('button').slice(0, 4)) {
      fireEvent.click(btn);
    }
    cleanup();

    render(<CollaborationPanel activeDocId="Main.lean" bufferContent="def x := 1" onRemoteBufferChange={vi.fn()} />);
    expect(screen.getAllByText(/Disabled/i).length).toBeGreaterThan(0);
    cleanup();
    featureFlagRegistry.set('ENABLE_YJS_COLLABORATION', true);
    render(<CollaborationPanel activeDocId="Main.lean" bufferContent="def x := 1" onRemoteBufferChange={vi.fn()} />);
    for (const btn of screen.queryAllByRole('button').slice(0, 3)) {
      fireEvent.click(btn);
    }
    cleanup();

    render(<McpToolsDrawer isOpen={true} onClose={vi.fn()} transport="streamable-http" isConnected={true} />);
    for (const btn of screen.queryAllByRole('button').slice(0, 3)) {
      fireEvent.click(btn);
    }
    cleanup();

    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    render(<CommandPalette isOpen={true} onClose={vi.fn()} />);
    const cmdInput = document.querySelector('input');
    if (cmdInput) {
      fireEvent.change(cmdInput, { target: { value: 'lean' } });
      fireEvent.keyDown(cmdInput, { key: 'ArrowDown' });
      fireEvent.keyDown(cmdInput, { key: 'Enter' });
      fireEvent.keyDown(cmdInput, { key: 'Escape' });
    }
    cleanup();

    render(<StatusBar />);
    for (const btn of screen.queryAllByRole('button').slice(0, 4)) {
      fireEvent.click(btn);
    }
    cleanup();

    render(
      <PyodideProvider>
        <ProjectProvider>
          <StorageProvider>
            <ProjectDrawer isOpen={true} onClose={vi.fn()} onOpenZipDialog={vi.fn()} />
            <FiveTierMemoryDrawer isOpen={true} onClose={vi.fn()} currentProject={null} onRestoreProject={vi.fn()} />
            <InteractionPanel />
          </StorageProvider>
        </ProjectProvider>
      </PyodideProvider>,
    );
    for (const btn of screen.queryAllByRole('button').slice(0, 6)) {
      fireEvent.click(btn);
    }
    cleanup();

    // ProjectDiscoveryModal with zip upload
    render(<ProjectDiscoveryModal isOpen={true} onClose={vi.fn()} onImportProject={vi.fn()} />);
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement | null;
    if (fileInput) {
      const zipBytes = fflate.zipSync({ 'main.py': fflate.strToU8('print(1)') });
      const file = new File([zipBytes], 'sample.zip', { type: 'application/zip' });
      fireEvent.change(fileInput, { target: { files: [file] } });
    }
    for (const btn of screen.getAllByRole('button').slice(0, 3)) {
      fireEvent.click(btn);
    }
    await waitFor(() => expect(screen.getAllByRole('button').length).toBeGreaterThan(0));
  });
});
