// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import { AuthProvider } from '../../src/context/AuthContext';
import { PyodideProvider } from '../../src/context/PyodideContext';
import { ProjectProvider, useProjectContext } from '../../src/context/ProjectContext';
import { StorageProvider, useStorageProvider } from '../../src/context/StorageContext';
import { ChatPanel } from '../../src/components/chat/ChatPanel';
import { AutoCorrectionPanel } from '../../src/components/autocorrect/AutoCorrectionPanel';
import { BlueprintWorkspaceModal } from '../../src/components/collaboration/BlueprintWorkspaceModal';
import { EvidenceTimelinePanel } from '../../src/components/femev/EvidenceTimelinePanel';
import { TranslationPanel } from '../../src/components/femev/TranslationPanel';
import { ProposalLoopPanel } from '../../src/components/femev/ProposalLoopPanel';
import { StorageModal } from '../../src/components/storage/StorageModal';
import { ROLE_PERMISSIONS } from '../../shared/auth/roles';
import { setSessionBearerToken } from '../../src/services/auth/api-client';
import { chatStore } from '../../src/services/chat/chat-store';
import { featureFlagRegistry } from '../../shared/flags/feature-flag-registry';
import { evidenceTimelineService } from '../../src/services/femev/evidence-timeline';
import { localFsProvider } from '../../src/services/storage/local-fs-provider';
import { tokenVault } from '../../src/services/storage/webcrypto-keystore';
import type { Project } from '../../src/types/projects';

vi.mock('@monaco-editor/react', () => ({
  __esModule: true,
  default: ({ value, onChange }: { value?: string; onChange?: (v: string) => void }) => (
    <textarea data-testid="mock-monaco" value={value ?? ''} onChange={(e) => onChange?.(e.target.value)} />
  ),
  DiffEditor: ({ original, modified }: { original?: string; modified?: string }) => (
    <div data-testid="mock-diff-editor">
      <textarea aria-label="Diff original" readOnly value={original ?? ''} />
      <textarea aria-label="Diff modified" readOnly value={modified ?? ''} />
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
    if (msg.type === 'WRITE_FILES') {
      setTimeout(() => this.emit({ type: 'FILES_WRITTEN_SUCCESS' }), 0);
    } else if (msg.type === 'MOUNT_ZIP') {
      setTimeout(() => this.emit({ type: 'ZIP_MOUNTED_SUCCESS' }), 0);
    }
  }
  terminate() {}
}

const activeSockets: FakeWebSocket[] = [];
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
  private readonly listeners = new Set<(ev: { data: string }) => void>();

  constructor(public readonly url: string) {
    activeSockets.push(this);
    setTimeout(() => this.onopen?.(), 0);
  }

  triggerMessage(payload: unknown) {
    const ev = { data: JSON.stringify(payload) };
    this.onmessage?.(ev);
    for (const l of this.listeners) l(ev);
  }

  addEventListener(type: string, fn: (ev: { data: string }) => void) {
    if (type === 'message') this.listeners.add(fn);
  }
  removeEventListener(type: string, fn: (ev: { data: string }) => void) {
    if (type === 'message') this.listeners.delete(fn);
  }
  send() {}
  close() {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.();
  }
}

const SAMPLE_PROJECT: Project = {
  id: 'proj-wave4-1',
  name: 'Wave4Studio',
  type: 'mixed',
  files: [
    { path: 'Main.lean', content: 'theorem t : True := trivial\n', language: 'lean4', isDirty: true },
    { path: 'app.py', content: 'def f(x=[]):\n  return x\n', language: 'python', isDirty: false },
  ],
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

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

describe('Frontend Wave 4 Gap Closure (Chat, AutoCorrect, Blueprint, Timeline, Translation, ProposalLoop, Storage)', () => {
  beforeEach(() => {
    setSessionBearerToken('pg_admin_token');
    featureFlagRegistry.reset();
    activeSockets.length = 0;
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal('WebSocket', FakeWebSocket);
    Element.prototype.scrollIntoView = vi.fn();
    URL.createObjectURL = vi.fn(() => 'blob:wave4');
    URL.revokeObjectURL = vi.fn();
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
  });

  afterEach(() => {
    cleanup();
    featureFlagRegistry.reset();
    tokenVault.clear();
    setSessionBearerToken(null);
    vi.unstubAllGlobals();
  });

  it('exercises ChatPanel full branches: sessions create/select/delete, model change, autonomous mode, slash autocomplete, SpeculativeProbeCard, ToolCallCard & DiffPreviewModal', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            authenticated: true,
            requiresBootstrap: false,
            user: { id: 'u1', username: 'admin', displayName: 'Admin', role: 'admin', createdAt: '2026-01-01T00:00:00Z' },
            activeRole: 'admin',
            baseRole: 'admin',
            permissions: ROLE_PERMISSIONS.admin,
            content: 'Response OK',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );

    featureFlagRegistry.set('ENABLE_AGENTIC_AUTOMATION', true);
    let projCtx!: ReturnType<typeof useProjectContext>;

    function ChatHarness() {
      projCtx = useProjectContext();
      return <ChatPanel />;
    }

    render(
      <Providers>
        <ChatHarness />
      </Providers>,
    );

    await act(async () => {
      await projCtx.loadProject(SAMPLE_PROJECT);
    });

    // Inject rich assistant message with ToolCallCard, 3 SpeculativeProbeCard states, and proposedDiff
    const active = chatStore.getActiveSession()!;
    const snap = chatStore.getSnapshot();
    const richMsgId = 'msg-rich-1';
    act(() => {
      chatStore.setProviderAndModel(active.id, 'no-ai', 'local-heuristic-prover');
      chatStore.setAutonomousMode(active.id, false);
      active.messages.push({
        id: 'msg-user-seed',
        role: 'user',
        content: 'Help prove add_comm',
        timestamp: Date.now() - 2000,
      });
      active.messages.push({
        id: richMsgId,
        role: 'assistant',
        content: 'Checked probes and proposed patch.',
        timestamp: Date.now(),
        toolCalls: [
          {
            id: 'tc-regular',
            name: 'verify_lean_proof',
            status: 'completed',
            durationMs: 14,
            args: { file: 'Main.lean' },
            result: { ok: true },
          },
          {
            id: 'tc-running',
            name: 'search_mathlib',
            status: 'running',
            args: { query: 'add_comm' },
          },
          {
            id: 'tc-err',
            name: 'run_tactic',
            status: 'failed',
            args: { tactic: 'bad' },
          },
          {
            id: 'tc-probe-solved',
            name: 'polyglot_probe_tactic',
            status: 'completed',
            durationMs: 9,
            args: { text: 'simp' },
            result: { valid: true, goalsBefore: ['⊢ 1 + 1 = 2'], goalsAfter: [], durationMs: 9 },
          },
          {
            id: 'tc-probe-remaining',
            name: 'polyglot_probe_tactic',
            status: 'completed',
            durationMs: 11,
            args: { text: 'intro h' },
            result: { valid: true, goalsBefore: ['⊢ P -> P'], goalsAfter: ['h : P ⊢ P'], durationMs: 11 },
          },
          {
            id: 'tc-probe-fail',
            name: 'polyglot_probe_tactic',
            status: 'failed',
            durationMs: 6,
            args: { text: 'ring' },
            result: { valid: false, goalsBefore: [], goalsAfter: ['⊢ False'], errors: ['tactic ring failed'] },
          },
        ],
        proposedDiff: {
          path: 'Main.lean',
          originalContent: 'theorem t : True := trivial\n',
          proposedContent: 'theorem t : True := by trivial\n',
          applied: false,
        },
      });
      // Trigger listeners cleanly via chatStore.setAutonomousMode
      chatStore.setAutonomousMode(active.id, true);
    });
    expect(snap.sessions.length).toBeGreaterThan(0);

    // Show sessions list, create new, switch back to first, then delete second
    fireEvent.click(screen.getByTitle(/Show Sessions/i));
    fireEvent.click(screen.getByTitle(/New Conversation/i));
    const session2Id = chatStore.getActiveSession()!.id;
    act(() => {
      chatStore.selectSession(active.id);
    });

    await waitFor(() => {
      expect(screen.getByText(/Deterministic Local Heuristics active/i)).toBeTruthy();
    });

    // Change model & provider
    fireEvent.change(screen.getByLabelText(/Select Model/i), { target: { value: 'local-heuristic-prover' } });

    // Expand ToolCallCard, collapse/expand SpeculativeProbeCard, apply tactic, inspect diff & apply
    fireEvent.click(screen.getByText('verify_lean_proof'));
    expect(screen.getByText('Arguments:')).toBeTruthy();
    expect(screen.getAllByText('tactic ring failed').length).toBeGreaterThan(0);
    fireEvent.click(screen.getAllByRole('button', { name: /Apply this tactic/i })[0]!);

    // Put another diff on a fresh message to exercise Inspect Diff modal + Reject
    act(() => {
      active.messages.push({
        id: 'msg-diff-2',
        role: 'assistant',
        content: 'Second diff',
        timestamp: Date.now(),
        proposedDiff: {
          path: 'app.py',
          originalContent: 'x=1',
          proposedContent: 'x = 1\n',
          applied: false,
        },
      });
      chatStore.setAutonomousMode(active.id, false);
    });

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: /Inspect Diff/i }).length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByRole('button', { name: /Inspect Diff/i })[0]!);
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: /Inspect Proposed Code Diff/i })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: /Apply Changes/i }));

    // Reject if any unapplied diff remains
    const rejectBtns = screen.queryAllByRole('button', { name: /^Reject$/i });
    if (rejectBtns.length > 0) fireEvent.click(rejectBtns[0]!);

    // Slash commands toggle + click autocomplete + typing '/'
    fireEvent.click(screen.getByRole('button', { name: /Slash Commands/i }));
    const slashBtn = screen.getByRole('button', { name: '/prove' });
    fireEvent.click(slashBtn);
    const textbox = screen.getByRole('textbox', { name: /Chat prompt or slash command/i }) as HTMLTextAreaElement;
    expect(textbox.value).toContain('/prove');
    fireEvent.change(textbox, { target: { value: '/explain lemma t' } });
    await act(async () => {
      fireEvent.keyDown(textbox, { key: 'Enter', shiftKey: false });
      await Promise.resolve();
    });

    // Trigger Delete Session on created session
    const deleteBtns = screen.getAllByTitle(/Delete Session/i);
    if (deleteBtns.length > 1) {
      fireEvent.click(deleteBtns[deleteBtns.length - 1]!);
    }
    act(() => {
      chatStore.deleteSession(session2Id);
    });
    await act(async () => {
      await Promise.resolve();
    });
  });

  it('exercises AutoCorrectionPanel error paths (403, 429, 503, offline/rejected CAS, network error, Lean quickfix single apply, Escape)', async () => {
    const onClose = vi.fn();
    const onApplyFix = vi.fn();
    let mode: '403' | '429' | '503' | 'rejected' | 'throw' | 'fallback' = 'fallback';

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (mode === 'throw') throw new Error('Network unreachable');
        if (url.includes('/autocorrect/deterministic')) {
          return new Response(JSON.stringify({ message: 'fallback needed' }), { status: 500 });
        }
        if (url.includes('/autocorrect/feedback-loop')) {
          if (mode === '503') return new Response(JSON.stringify({ message: 'offline' }), { status: 503 });
          return new Response(JSON.stringify({ message: 'Loop failed internally' }), { status: 500 });
        }
        if (url.includes('/autocorrect/python-specialized')) {
          return new Response(
            JSON.stringify({ result: { repairedCode: 'pass', contractGatePassed: false, reason: 'Diverged', workerReports: [] } }),
            { status: 200 },
          );
        }
        if (url.includes('/autocorrect/specialized')) {
          return new Response(JSON.stringify({ message: 'Leanstral offline' }), { status: 503 });
        }
        if (url.includes('/autocorrect/cloud')) {
          if (mode === '403') return new Response(JSON.stringify({ message: 'No consent' }), { status: 403 });
          if (mode === '429') return new Response(JSON.stringify({ retryAfter: 45 }), { status: 429 });
          return new Response(JSON.stringify({ message: 'Cloud down' }), { status: 500 });
        }
        if (url.includes('/autocorrect/certified-cas')) {
          if (mode === '503') return new Response(JSON.stringify({}), { status: 503 });
          return new Response(JSON.stringify({ result: { kernelVerified: false, error: 'Axiom violation' } }), { status: 200 });
        }
        return new Response('{}', { status: 200 });
      }),
    );

    const { rerender } = render(
      <AutoCorrectionPanel
        isOpen={true}
        onClose={onClose}
        currentCode={'def g(x=[]):\n  return x\n'}
        language="python"
        onApplyFix={onApplyFix}
      />,
    );

    // L1 fallback local Python fixer when server returns non-ok
    fireEvent.click(screen.getByRole('button', { name: /Run Deterministic Ruff Fixer/i }));
    await waitFor(() => expect(screen.getByText(/via deterministic engine/i)).toBeTruthy());

    // L3 Python contract gate failed branch
    fireEvent.click(screen.getByRole('button', { name: /L3\s*Specialized Models/i }));
    fireEvent.click(screen.getByRole('button', { name: /Run Specialized Model Repair/i }));
    await waitFor(() => expect(screen.getByText(/L3 PyFixer: Diverged/i)).toBeTruthy());

    // L4 403 -> 429 -> 500
    fireEvent.click(screen.getByRole('button', { name: /L4\s*Cloud Metaprogramming/i }));
    fireEvent.click(screen.getByLabelText(/I consent to sending/i));
    mode = '403';
    fireEvent.click(screen.getByRole('button', { name: /Execute AXLE Cloud Repair/i }));
    await waitFor(() => expect(screen.getByText(/HTTP 403 CONSENT_REQUIRED/i)).toBeTruthy());

    mode = '429';
    fireEvent.click(screen.getByRole('button', { name: /Execute AXLE Cloud Repair/i }));
    await waitFor(() => expect(screen.getByText(/Retry after 45s/i)).toBeTruthy());

    mode = '503';
    fireEvent.click(screen.getByRole('button', { name: /Execute AXLE Cloud Repair/i }));
    await waitFor(() => expect(screen.getByText(/Cloud down/i)).toBeTruthy());

    // L5 Veriphy 503 + Veriphy rejected
    fireEvent.click(screen.getByRole('button', { name: /L5\s*Certified CAS/i }));
    mode = '503';
    fireEvent.click(screen.getByRole('button', { name: /Certify Algebraic Goal via Veriphy/i }));
    await waitFor(() => expect(screen.getByText(/SageMath 10\.x binary not found/i)).toBeTruthy());

    mode = 'rejected';
    fireEvent.click(screen.getByRole('button', { name: /Certify Algebraic Goal via Veriphy/i }));
    await waitFor(() => expect(screen.getByText(/Veriphy rejected proof: Axiom violation/i)).toBeTruthy());

    // Switch to Lean4 + Quick Fix single-line apply + L2 503/500 + maxAttempts select + L3 offline + throw
    rerender(
      <AutoCorrectionPanel
        isOpen={true}
        onClose={onClose}
        currentCode={'theorem t : True := by\n  sorry\n'}
        language="lean4"
        compilerOutput={'Try this: trivial'}
        onApplyFix={onApplyFix}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /L1\s*Deterministic/i }));
    const applyOne = screen.queryByRole('button', { name: /^Apply$/i });
    if (applyOne) {
      fireEvent.click(applyOne);
      expect(onApplyFix).toHaveBeenCalled();
    }

    fireEvent.click(screen.getByRole('button', { name: /L2\s*Feedback-Loop/i }));
    const selectAttempts = screen.getByRole('combobox');
    fireEvent.change(selectAttempts, { target: { value: '5' } });
    mode = '503';
    fireEvent.click(screen.getByRole('button', { name: /Run Feedback-Loop Auto-Repair/i }));
    await waitFor(() => expect(screen.getByText(/LeanProbe compiler daemon offline/i)).toBeTruthy());

    mode = 'throw';
    fireEvent.click(screen.getByRole('button', { name: /Run Feedback-Loop Auto-Repair/i }));
    await waitFor(() => expect(screen.getByText(/Network unreachable/i)).toBeTruthy());

    // Escape key closes panel
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  it('exercises EvidenceTimelinePanel, TranslationPanel (503/error), ProposalLoopPanel (503/stop/edit) & BlueprintWorkspaceModal (ws events/error)', async () => {
    const spyTimeline = vi.spyOn(evidenceTimelineService, 'timeline').mockResolvedValueOnce([
      {
        id: 'ev-1',
        declarationId: 'decl-1',
        timestamp: '2026-01-01T10:00:00Z',
        actor: 'kernel',
        evidenceKind: 'kernel-proof',
        summary: 'Lean 4 Kernel proved theorem',
        correlationId: 'cid-001',
        transition: { from: 'conjecture', to: 'kernel_verified' },
        details: { ms: 12 },
      },
      {
        id: 'ev-2',
        declarationId: 'decl-1',
        timestamp: '2026-01-01T09:59:00Z',
        actor: 'veriphy',
        evidenceKind: 'numeric-certificate',
        summary: 'Veriphy numeric bound',
        correlationId: 'cid-002',
        transition: { from: 'heuristic', to: 'cas_witnessed' },
      },
    ]);

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/v1/translation/lp2') || url.includes('/api/v1/translation/fidelity-check')) {
          return new Response(JSON.stringify({ title: 'FEATURE_DISABLED', detail: 'Enable translation flag' }), { status: 503 });
        }
        if (url.includes('/api/v1/proof/proposal-loop')) {
          return new Response(JSON.stringify({ title: 'FEATURE_DISABLED', detail: 'Proposal loop disabled' }), { status: 503 });
        }
        if (url.includes('/api/v1/workspaces/ws-1/blueprint/claim')) {
          return new Response(JSON.stringify({ message: 'Already locked' }), { status: 409 });
        }
        if (url.includes('/api/v1/workspaces/ws-1/blueprint/verify')) {
          return new Response(JSON.stringify({ message: 'Missing lemma' }), { status: 400 });
        }
        if (url.includes('/api/v1/workspaces/ws-1')) {
          return new Response(
            JSON.stringify({
              workspace: {
                id: 'ws-1',
                name: 'WS One',
                toolchain: 'v4.35.0',
                nodes: [
                  {
                    id: 'n0',
                    name: 'Axiom Zero',
                    kind: 'definition',
                    layer: 0,
                    status: 'empirically_validated',
                    signature: 'def n0 : Nat := 0',
                    filePath: 'N0.lean',
                    lineRange: { start: 1, end: 2 },
                    code: 'def n0 := 0',
                    language: 'lean4',
                  },
                  {
                    id: 'n1',
                    name: 'Lemma One',
                    kind: 'python_witness',
                    layer: 1,
                    status: 'unproven',
                    signature: 'lemma n1 : True',
                    filePath: 'N1.lean',
                    lineRange: { start: 3, end: 5 },
                    code: 'sorry',
                    language: 'python',
                  },
                ],
                edges: [{ from: 'n0', to: 'n1', kind: 'uses' }],
                collaborators: [{ userId: 'u1', userName: 'Ada', userColor: '#2563eb', status: 'online' }],
                roadmap: [],
                ledger: [],
              },
            }),
            { status: 200 },
          );
        }
        if (url.includes('/api/v1/workspaces')) {
          return new Response(JSON.stringify({ workspaces: [{ id: 'ws-1', name: 'WS One', completionPercent: 10 }] }), { status: 200 });
        }
        return new Response('{}', { status: 200 });
      }),
    );

    render(
      <>
        <EvidenceTimelinePanel declarationId="decl-1" />
        <TranslationPanel />
        <ProposalLoopPanel />
        <BlueprintWorkspaceModal isOpen={true} onClose={vi.fn()} onOpenInEditor={vi.fn()} />
      </>,
    );

    // EvidenceTimelinePanel filter, payload expand, copy CID, export
    await waitFor(() => expect(screen.getByText('Lean 4 Kernel proved theorem')).toBeTruthy());
    fireEvent.click(screen.getByText('View Payload'));
    expect(screen.getByText(/"ms": 12/)).toBeTruthy();
    fireEvent.click(screen.getByText('Hide Payload'));
    fireEvent.click(screen.getAllByTitle(/Click to copy correlation ID/i)[0]!);
    const selects = screen.getAllByRole('combobox');
    if (selects[0]) fireEvent.change(selects[0], { target: { value: 'veriphy' } });
    if (selects[1]) fireEvent.change(selects[1], { target: { value: 'numerically-verified' } });
    if (selects[0]) fireEvent.change(selects[0], { target: { value: 'all' } });
    if (selects[1]) fireEvent.change(selects[1], { target: { value: 'all' } });
    fireEvent.change(screen.getByPlaceholderText(/Search evidence or details/i), { target: { value: 'Veriphy' } });
    expect(screen.queryByText('Lean 4 Kernel proved theorem')).toBeNull();
    fireEvent.change(screen.getByPlaceholderText(/Search evidence or details/i), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: /Export JSON/i }));

    // TranslationPanel 503 FEATURE_DISABLED + open feature flags + toggle LP2 off
    fireEvent.click(screen.getByRole('button', { name: /Using PastaLean\/Lungo/i }));
    await waitFor(() => expect(screen.getByText('Enable translation flag')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Using LP² \(Lossy\)/i }));
    fireEvent.click(screen.getByRole('button', { name: /Check Fidelity/i }));
    await waitFor(() => expect(screen.getByText('FIDELITY_FAILED')).toBeTruthy());

    // ProposalLoopPanel edit inputs + 503 FEATURE_DISABLED
    fireEvent.change(screen.getByDisplayValue('add_comm_polyglot'), { target: { value: 'new_thm' } });
    fireEvent.click(screen.getByRole('button', { name: /Run Proposal Loop/i }));
    await waitFor(() => expect(screen.getByText('Proposal loop disabled')).toBeTruthy());

    // BlueprintWorkspaceModal WebSocket events + failing claim/verify + dep navigation
    await waitFor(() => expect(screen.getAllByText('Lemma One').length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByText('Lemma One')[0]!);
    fireEvent.click(screen.getByRole('button', { name: /Claim Obligation/i }));
    await waitFor(() => expect(screen.getByText(/Could not claim node|Already locked/i)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Verify in Kernel/i }));
    await waitFor(() => expect(screen.getByText(/Verification rejected/i)).toBeTruthy());

    // Upstream dependency button click navigates to n0
    fireEvent.click(screen.getByRole('button', { name: /← Axiom Zero/i }));
    // Emit WS events if connected
    for (const sock of activeSockets) {
      act(() => {
        sock.triggerMessage({ type: 'connection_status', payload: { status: 'connected' } });
        sock.triggerMessage({
          type: 'presence_joined',
          payload: { presences: [{ userId: 'u2', userName: 'Euler', userColor: '#10b981', status: 'online' }] },
        });
      });
    }
    fireEvent.click(screen.getByRole('button', { name: /Shared Ledger & Roadmap/i }));
    expect(screen.getByText(/No roadmap milestones configured/i)).toBeTruthy();
    await act(async () => {
      await Promise.resolve();
    });

    spyTimeline.mockRestore();
  });

  it('exercises StorageModal UI error/success flows (Local FS, Vault unlock/wrong pass, GitHub Commit/Push/Pull)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        const json = (b: unknown, s = 200) =>
          new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json' } });

        if (url.includes('/api/v1/auth/status')) return json({ requiresBootstrap: false, envPasscodeConfigured: false, userCount: 1 });
        if (url.includes('/api/v1/auth/me')) {
          return json({
            authenticated: true,
            requiresBootstrap: false,
            user: { id: 'u1', username: 'ada', displayName: 'Ada', role: 'admin', createdAt: '2026-01-01T00:00:00Z' },
            activeRole: 'admin',
            baseRole: 'admin',
            permissions: ROLE_PERMISSIONS.admin,
          });
        }
        if (url === 'https://api.github.com/user') {
          return json({ login: 'ada', name: 'Ada Lovelace', avatar_url: 'https://example.com/ada.png' });
        }
        if (url.includes('https://api.github.com/user/repos')) {
          return json([{ id: 1, name: 'lean-proj', full_name: 'ada/lean-proj', default_branch: 'main', private: false }]);
        }
        if (url.includes('/git/ref/')) return json({ object: { sha: 'base-sha' } });
        if (url.includes('/git/commits/')) return json({ tree: { sha: 'tree-sha' } });
        if (url.includes('/git/trees/') && method === 'GET') return json({ tree: [{ path: 'Main.lean', type: 'blob', sha: 's1' }] });
        if (url.includes('/contents/') || url.includes('/git/blobs/')) {
          return json({ content: btoa('theorem t : True := trivial'), encoding: 'base64' });
        }
        if (method === 'POST') return json({ sha: 'commit-1234567' }, 201);
        if (method === 'PATCH') return json({ ref: 'refs/heads/main', object: { sha: 'commit-1234567' } });
        return json({ ok: true });
      }),
    );

    const selectSpy = vi.spyOn(localFsProvider, 'promptSelectDirectory').mockResolvedValue({
      success: true,
      data: { folderName: 'local-lean-ws', handle: {} as FileSystemDirectoryHandle },
    });
    const readSpy = vi.spyOn(localFsProvider, 'readProjectFromDirectory').mockResolvedValue({
      success: false,
      error: { code: 'NOT_FOUND', message: 'Empty dir' },
    });
    const saveSpy = vi.spyOn(localFsProvider, 'saveProject').mockResolvedValue({ success: true, data: undefined });
    const checkSpy = vi.spyOn(localFsProvider, 'checkSyncStatus').mockResolvedValue({ status: 'synced', diffs: [], message: 'Synced' });

    function StorageHarness() {
      const storage = useStorageProvider();
      const proj = useProjectContext();
      React.useEffect(() => {
        if (!proj.currentProject) void proj.loadProject(SAMPLE_PROJECT);
        storage.openStorageModal();
      }, [proj, storage]);
      return <StorageModal />;
    }

    render(
      <Providers>
        <StorageHarness />
      </Providers>,
    );

    await waitFor(() => expect(screen.getByText(/Project Persistence & Version Control/i)).toBeTruthy());

    // Local tab: attach -> save now -> disconnect
    fireEvent.click(screen.getByRole('button', { name: /Attach Local Folder/i }));
    await waitFor(() => expect(screen.getByText(/Connected: local-lean-ws/i)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Save Now to Disk/i }));
    fireEvent.click(screen.getByRole('button', { name: /Disconnect/i }));
    await waitFor(() => expect(screen.getByText(/No Local Folder Attached/i)).toBeTruthy());

    // GitHub tab: validation errors then valid PAT save -> authenticated card -> Lock -> Unlock fail -> Unlock ok -> Sign Out
    fireEvent.click(screen.getByRole('button', { name: /GitHub Auth & Vault/i }));
    fireEvent.click(screen.getByRole('button', { name: /Encrypt & Save into Vault/i }));
    expect(screen.getByText(/Personal Access Token cannot be empty/i)).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText(/GitHub Token/i), { target: { value: 'ghp_valid_pat' } });
    fireEvent.change(screen.getByPlaceholderText(/Choose Master Passphrase/i), { target: { value: '12' } });
    fireEvent.click(screen.getByRole('button', { name: /Encrypt & Save into Vault/i }));
    expect(screen.getByText(/Master passphrase must have at least 4 characters/i)).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText(/Choose Master Passphrase/i), { target: { value: 'master1234' } });
    fireEvent.click(screen.getByRole('button', { name: /Encrypt & Save into Vault/i }));
    await waitFor(() => expect(screen.getByText(/@ada \(Authenticated\)/i)).toBeTruthy());

    // Lock vault -> Unlock wrong passphrase -> Unlock right passphrase
    fireEvent.click(screen.getByRole('button', { name: /^Lock$/i }));
    await waitFor(() => expect(screen.getByText(/Unlock Token Vault/i)).toBeTruthy());
    fireEvent.change(screen.getByPlaceholderText(/Master Passphrase/i), { target: { value: 'wrong-pass' } });
    fireEvent.click(screen.getByRole('button', { name: /Unlock Vault/i }));
    await waitFor(() => expect(screen.getByText(/Incorrect passphrase/i)).toBeTruthy());

    fireEvent.change(screen.getByPlaceholderText(/Master Passphrase/i), { target: { value: 'master1234' } });
    fireEvent.click(screen.getByRole('button', { name: /Unlock Vault/i }));
    await waitFor(() => expect(screen.getByText(/@ada \(Authenticated\)/i)).toBeTruthy());

    // Commit & Push tab: select repo -> update branch -> Commit & Push -> Pull from Remote
    fireEvent.click(screen.getByRole('button', { name: /GitHub Sync & Commit/i }));
    const repoSelect = screen.getByRole('combobox');
    fireEvent.change(repoSelect, { target: { value: 'ada/lean-proj' } });
    await waitFor(() => expect(screen.getByRole('button', { name: /Pull from Remote/i })).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: /Commit & Push Atomically/i }));
    await waitFor(() => expect(screen.getByText(/Successfully pushed commit/i)).toBeTruthy());

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Pull from Remote/i }));
      await new Promise((r) => setTimeout(r, 20));
    });

    selectSpy.mockRestore();
    readSpy.mockRestore();
    saveSpy.mockRestore();
    checkSpy.mockRestore();
  });
});
