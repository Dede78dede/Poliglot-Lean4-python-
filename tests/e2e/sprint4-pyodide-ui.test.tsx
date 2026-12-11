// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { App } from '../../src/App';
import { executionStore } from '../../src/services/execution/execution-store';
import { editorTabsStore } from '../../src/services/shell/editor-tabs-store';

vi.mock('@monaco-editor/react', () => ({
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
      value={value ?? ''}
      onChange={(e) => onChange?.(e.target.value)}
    />
  ),
}));

class FakeResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

interface ControllableWorker {
  readonly terminateSpy: ReturnType<typeof vi.fn>;
  readonly postMessageSpy: ReturnType<typeof vi.fn>;
  readonly interruptBuffers: Int32Array[];
  emitExecutionError: (msg: string) => void;
}

describe('Sprint 4 Pyodide Worker v2 Cancellation & Posture UI', () => {
  const originalWorker = globalThis.Worker;
  const originalResizeObserver = globalThis.ResizeObserver;
  const originalCrossOriginIsolated = Object.getOwnPropertyDescriptor(
    globalThis,
    'crossOriginIsolated',
  );

  let latestWorker: ControllableWorker | null = null;
  let spawnCount = 0;

  function installWorkerMock(autoRespondExecution = false) {
    spawnCount = 0;
    latestWorker = null;

    class MockPyodideWorker {
      public onmessage: ((ev: MessageEvent) => void) | null = null;
      public onerror: ((ev: ErrorEvent) => void) | null = null;
      private readonly listeners = new Set<(ev: MessageEvent) => void>();
      public readonly terminate = vi.fn();
      public readonly postMessage = vi.fn((msg: { type: string; payload?: unknown }) => {
        if (msg.type === 'SET_INTERRUPT_BUFFER') {
          const payload = msg.payload as { buffer?: SharedArrayBuffer } | undefined;
          if (payload?.buffer) {
            interruptBuffers.push(new Int32Array(payload.buffer));
          }
        }
        if (autoRespondExecution && msg.type === 'EXECUTE') {
          setTimeout(() => {
            this.emit({
              type: 'EXECUTION_RESULT',
              payload: { stdout: 'ok', stderr: '', exitCode: 0, durationMs: 5 },
            });
          }, 10);
        }
      });

      constructor() {
        spawnCount += 1;
        latestWorker = {
          terminateSpy: this.terminate,
          postMessageSpy: this.postMessage,
          interruptBuffers,
          emitExecutionError: (msg: string) => {
            this.emit({ type: 'EXECUTION_ERROR', payload: msg });
          },
        };
        setTimeout(() => {
          this.emit({
            type: 'PYODIDE_READY',
            source: 'opfs',
            verifiedSha256: true,
          });
        }, 5);
      }

      private emit(data: unknown) {
        const event = { data } as MessageEvent;
        this.onmessage?.(event);
        for (const listener of this.listeners) {
          listener(event);
        }
      }

      addEventListener(_type: string, cb: (ev: MessageEvent) => void) {
        this.listeners.add(cb);
      }

      removeEventListener(_type: string, cb: (ev: MessageEvent) => void) {
        this.listeners.delete(cb);
      }
    }

    const interruptBuffers: Int32Array[] = [];
    (globalThis as unknown as { Worker: unknown }).Worker = MockPyodideWorker;
  }

  beforeEach(() => {
    executionStore.reset();
    editorTabsStore.reset();
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = FakeResizeObserver;
  });

  afterEach(() => {
    cleanup();
    (globalThis as unknown as { Worker: unknown }).Worker = originalWorker;
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = originalResizeObserver;
    if (originalCrossOriginIsolated) {
      Object.defineProperty(globalThis, 'crossOriginIsolated', originalCrossOriginIsolated);
    } else {
      delete (globalThis as unknown as { crossOriginIsolated?: unknown }).crossOriginIsolated;
    }
    vi.restoreAllMocks();
  });

  it('1. shows OPFS SHA-256 posture and terminates/respawns worker on Cancel when not cross-origin isolated', async () => {
    Object.defineProperty(globalThis, 'crossOriginIsolated', {
      value: false,
      configurable: true,
    });
    installWorkerMock(false);

    render(<App />);

    const pythonTab = await screen.findByRole('tab', { name: /scratchpad\.py/i });
    fireEvent.click(pythonTab);

    await waitFor(() => {
      const posture = screen.getByTestId('pyodide-posture');
      expect(posture.textContent).toContain('Pyodide: ready');
      expect(posture.textContent).toContain('Worker Reset Cancel');
      expect(posture.textContent).toContain('OPFS SHA-256 (opfs)');
    });

    const firstWorker = latestWorker!;
    expect(spawnCount).toBe(1);

    fireEvent.click(screen.getByRole('button', { name: 'Run Python' }));

    const cancelHeaderBtn = await screen.findByRole('button', {
      name: 'Cancel Python Execution',
    });
    expect(screen.getByRole('button', { name: 'Cancel Run' })).toBeTruthy();

    fireEvent.click(cancelHeaderBtn);

    await waitFor(() => {
      expect(firstWorker.terminateSpy).toHaveBeenCalledTimes(1);
      expect(spawnCount).toBe(2);
      expect(screen.getByText(/cancelled via worker termination/i)).toBeTruthy();
    });
  });

  it('2. shows SIGINT Ready posture and signals SharedArrayBuffer interrupt on Cancel when crossOriginIsolated', async () => {
    Object.defineProperty(globalThis, 'crossOriginIsolated', {
      value: true,
      configurable: true,
    });
    installWorkerMock(false);

    render(<App />);

    const pythonTab = await screen.findByRole('tab', { name: /scratchpad\.py/i });
    fireEvent.click(pythonTab);

    await waitFor(() => {
      const posture = screen.getByTestId('pyodide-posture');
      expect(posture.textContent).toContain('Pyodide: ready');
      expect(posture.textContent).toContain('SIGINT Ready');
      expect(posture.textContent).toContain('OPFS SHA-256 (opfs)');
    });

    const worker = latestWorker!;
    expect(worker.interruptBuffers.length).toBe(1);

    fireEvent.click(screen.getByRole('button', { name: 'Run Python' }));

    const interruptBtn = await screen.findByRole('button', {
      name: 'Cancel Python Execution',
    });
    expect(interruptBtn.textContent).toBe('Interrupt (SIGINT)');

    fireEvent.click(interruptBtn);

    expect(Atomics.load(worker.interruptBuffers[0], 0)).toBe(2);
    expect(screen.getByText(/Sending cooperative SIGINT to Pyodide WASM worker/i)).toBeTruthy();

    // Worker completes KeyboardInterrupt cleanly without terminating worker
    worker.emitExecutionError('KeyboardInterrupt');
    await waitFor(() => {
      expect(screen.getByText(/KeyboardInterrupt/i)).toBeTruthy();
    });
    expect(worker.terminateSpy).not.toHaveBeenCalled();
  });
});
