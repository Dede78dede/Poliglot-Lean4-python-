/**
 * Global Branch Margin Hardening Suite
 *
 * Exercises genuine reachable edge-case, error-handling, and fallback branches in:
 * 1. `shared/translation/lp2-adapter.ts`
 * 2. `src/services/collaboration/yjs-runtime.ts`
 * 3. `src/services/settings/settings-store.ts`
 * 4. `server/src/runners/femev-runner-daemon.ts`
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as encoding from 'lib0/encoding';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { featureFlagRegistry } from '../../shared/flags/feature-flag-registry';
import { LP2Adapter } from '../../shared/translation/lp2-adapter';
import { WS_CLOSE_CODES } from '../../shared/types/verification-ui';
import { startLiveYjsSession } from '../../src/services/collaboration/yjs-runtime';
import {
  DEFAULT_SETTINGS,
  SettingsStore,
  applyThemeToDocument,
  syncFlagsToRegistry,
} from '../../src/services/settings/settings-store';
import type { PolyglotSettings } from '../../src/services/settings/settings-types';
import {
  defaultExecuteFemevRunAt,
  defaultProbeFemevReadiness,
} from '../../server/src/runners/femev-runner-daemon';

function cloneSettings(): PolyglotSettings {
  return JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as PolyglotSettings;
}

describe('Branch Margin Hardening — LP2Adapter', () => {
  let prevLp2: boolean;

  beforeEach(() => {
    prevLp2 = featureFlagRegistry.isEnabled('ENABLE_LP2');
  });

  afterEach(() => {
    featureFlagRegistry.set('ENABLE_LP2', prevLp2);
  });

  it('throws LP2_DISABLED for both directions when ENABLE_LP2 is false', async () => {
    featureFlagRegistry.set('ENABLE_LP2', false);
    const adapter = new LP2Adapter();
    await expect(adapter.pyToLean('def f(x: int) -> int:\n  return x')).rejects.toThrow(/LP2_DISABLED/);
    await expect(adapter.leanToPy('def f (x : Int) : Int := x')).rejects.toThrow(/LP2_DISABLED/);
  });

  it('covers Python -> Lean tokenizer, expressions, types, statements, inline defs, and diagnostics', async () => {
    featureFlagRegistry.set('ENABLE_LP2', true);
    const adapter = new LP2Adapter();

    const pySource = [
      '# header comment',
      'import math',
      'from typing import List',
      '',
      'def empty_params() -> None:',
      '  return',
      '',
      'def inline_fn(x: int) -> float: return x // 2',
      '',
      'def rich(a, b: list[str], c: CustomType) -> bool:',
      '  flag: bool = (not False) and (True or a == 1) and a != 2 and a <= 3 and a >= 0 and a < 5 and a > -1',
      '  s = "hello \\"world\\""',
      '  ratio = 3.14 * 2 % 5',
      '  pick = a if flag else (b if c else 0)',
      '  partial = a if flag',
      '  neg = -a',
      '  if a == 0:',
      '    return True',
      '  elif a == 1:',
      '    return False',
      '  else:',
      '    return pick',
      '  if a > 10:',
      '    return s',
      '    return ratio',
      '  return neg',
      '',
      'x = 42',
    ].join('\n');

    const res = await adapter.pyToLean(pySource);
    expect(res.source).toBe('lp2');
    expect(res.requiresFidelityCheck).toBe(true);
    expect(res.unsupportedConstructs).toContain('dynamic_import');
    expect(res.translated).toContain('def empty_params : Unit :=');
    expect(res.translated).toContain('def inline_fn (x : Int) : Float :=');
    expect(res.translated).toContain('List String');
    expect(res.translated).toContain('CustomType');
    expect(res.translated).toContain('let s :=');
    expect(res.translated).toContain('let flag : Bool :=');
    expect(res.translated).toContain('else ()');
    expect(res.diagnostics.some((d) => d.code === 'LP2_INFERRED_PARAM_TYPE')).toBe(true);

    // Unicode relational symbols and single-branch unsupported constructs
    const unicodeRes = await adapter.pyToLean([
      'def cmp(x: int, y: int) -> bool:',
      '  return x ≤ y and y ≥ 0 and x ≠ 1',
      'while x > 0:',
      '  x = x - 1',
      'for i in xs:',
      '  pass',
      'class Foo:',
      '  pass',
      'yield x',
      'xs.append(1)',
      'ys = [i for i in xs]',
      'msg = f"val={x}"',
      'bare_call(1, 2)',
    ].join('\n'));
    expect(unicodeRes.translated).toContain('<=');
    expect(unicodeRes.translated).toContain('>=');
    expect(unicodeRes.translated).toContain('!=');
    expect(unicodeRes.unsupportedConstructs).toEqual(
      expect.arrayContaining([
        'while_loop',
        'for_loop',
        'class_definition',
        'generator_yield',
        'in_place_mutation',
        'comprehension',
        'f_string',
      ]),
    );
  });

  it('covers Lean -> Python tokenizer, nested conditionals, prefix calls, let bindings, types, and unsupported proofs', async () => {
    featureFlagRegistry.set('ENABLE_LP2', true);
    const adapter = new LP2Adapter();

    const leanSource = [
      '-- top comment',
      '',
      'def constFn : Unit := ()',
      '',
      'def compute (xs : List Nat) (flag : Bool) (c : CustomT) : List String :=',
      '  let localTyped : Float := 2.5 * 4 / 2',
      '  let localUntyped := (helper xs 1) + -2',
      '  let malformed let without assign',
      '  let cond1 := if flag && !false then (if xs ≤ 3 then "ok" else "hi") else (if xs ≥ 1 || xs ≠ 0 then true else false)',
      '  let incomplete1 := if flag',
      '  let incomplete2 := if flag then 1',
      '  let unclosed := (wrap xs',
      '  let emptyArgs := (noop)',
      '  (helper localTyped localUntyped cond1)',
      '',
      'def topCall : Int := (add 1 2)',
      'theorem t : True := by trivial',
    ].join('\n');

    const res = await adapter.leanToPy(leanSource);
    expect(res.source).toBe('lp2');
    expect(res.requiresFidelityCheck).toBe(true);
    expect(res.unsupportedConstructs).toContain('lean_proof_or_monadic_construct');
    expect(res.translated).toContain('def constFn() -> None:');
    expect(res.translated).toContain('xs: list[int]');
    expect(res.translated).toContain('c: CustomT');
    expect(res.translated).toContain('-> list[str]:');
    expect(res.translated).toContain('localTyped: float =');
    expect(res.translated).toContain('localUntyped =');
    expect(res.translated).toContain('if ');
    expect(res.translated).toContain(' else ');
    expect(res.translated).toContain('!=');
    expect(res.translated).toContain('return helper(');
    expect(res.translated).toContain('def topCall() -> int:');

    const topExprRes = await adapter.leanToPy('if true then 1 else 2');
    expect(topExprRes.translated).toContain('1 if True else 2');
  });
});

describe('Branch Margin Hardening — Yjs Runtime', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function installFakeWebSocket() {
    const sockets: FakeSocket[] = [];
    class FakeSocket {
      OPEN = 1;
      CLOSED = 3;
      readyState = 1;
      binaryType = 'arraybuffer';
      url: string;
      send = vi.fn();
      close = vi.fn();
      onopen?: () => void;
      onmessage?: (ev: { data: ArrayBuffer }) => void;
      onerror?: () => void;
      onclose?: (ev: { code: number; reason: string }) => void;
      constructor(url: string) {
        this.url = url;
        sockets.push(this);
      }
    }
    vi.stubGlobal('WebSocket', FakeSocket);
    return sockets;
  }

  it('handles missing ticket/token, non-ok ticket fetch, omitted ticket field, and invalid wsBaseUrl fallback', async () => {
    installFakeWebSocket();
    const statuses: Array<{ status: string; detail?: string }> = [];

    // Neither ticket nor token
    const missingAuth = await startLiveYjsSession({
      wsBaseUrl: 'wss://example.com/collab',
      roomId: 'room-1',
      userName: 'Alice',
      onStatusChange: (status, detail) => statuses.push({ status, detail }),
    });
    expect(missingAuth.getStatus()).toBe('auth_error');
    missingAuth.destroy();

    // Non-OK HTTP response from stream-ticket endpoint (with tenantId header)
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce({ ok: false, status: 403, json: async () => ({}) }),
    );
    const forbidden = await startLiveYjsSession({
      wsBaseUrl: 'wss://example.com/collab',
      roomId: 'room-2',
      token: 'bearer-tok',
      tenantId: 'tenant-a',
      userName: 'Bob',
      onStatusChange: (status, detail) => statuses.push({ status, detail }),
    });
    expect(forbidden.getStatus()).toBe('auth_error');
    expect(statuses.at(-1)?.detail).toContain('403');
    forbidden.destroy();

    // Response missing ticket field + invalid URL triggering fallback endpoint
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({}) }),
    );
    const missingTicket = await startLiveYjsSession({
      wsBaseUrl: 'not-a-valid-url',
      roomId: 'room-3',
      token: 'bearer-tok',
      userName: 'Carol',
      onStatusChange: (status, detail) => statuses.push({ status, detail }),
    });
    expect(missingTicket.getStatus()).toBe('auth_error');
    expect(statuses.at(-1)?.detail).toContain('omitted ticket');
    missingTicket.destroy();
  });

  it('covers awareness sync, remote/local updates, closed-socket branches, monaco null model, and empty close reasons', async () => {
    vi.useFakeTimers();
    const sockets = installFakeWebSocket();
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ticket: 'fresh-ticket' }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const statuses: string[] = [];
    const remoteTexts: string[] = [];
    const peerLists: number[] = [];

    const session = await startLiveYjsSession({
      wsBaseUrl: 'ws://localhost:3000/collab',
      roomId: 'Main.lean',
      token: 'tok-live',
      streamTicketUrl: 'http://localhost:3000/api/v1/auth/stream-ticket',
      userName: 'Dana',
      initialText: 'init',
      monacoEditor: { getModel: () => null },
      onRemoteText: (txt) => remoteTexts.push(txt),
      onStatusChange: (s) => statuses.push(s),
      onPeersChange: (peers) => peerLists.push(peers.length),
    });

    const firstSock = sockets[0];
    expect(firstSock).toBeDefined();
    firstSock?.onopen?.();
    expect(session.getStatus()).toBe('connected');

    // Error after connected must NOT downgrade status to auth_error
    firstSock?.onerror?.();
    expect(session.getStatus()).toBe('connected');

    // Send awareness frame from a remote peer (one valid user, one without name)
    const remoteDoc = new Y.Doc();
    const remoteAwareness = new awarenessProtocol.Awareness(remoteDoc);
    remoteAwareness.setLocalStateField('user', { name: 'RemotePeer' });
    const awareEnc = encoding.createEncoder();
    encoding.writeVarUint(awareEnc, 1);
    encoding.writeVarUint8Array(
      awareEnc,
      awarenessProtocol.encodeAwarenessUpdate(remoteAwareness, [remoteDoc.clientID]),
    );
    firstSock?.onmessage?.({ data: encoding.toUint8Array(awareEnc).buffer as ArrayBuffer });
    expect(peerLists.some((count) => count >= 2)).toBe(true);

    // Unknown message type is ignored safely
    const unknownEnc = encoding.createEncoder();
    encoding.writeVarUint(unknownEnc, 99);
    firstSock?.onmessage?.({ data: encoding.toUint8Array(unknownEnc).buffer as ArrayBuffer });

    // Sync message while socket is no longer OPEN skips echo send
    if (firstSock) {
      firstSock.readyState = 3;
      const syncEnc = encoding.createEncoder();
      encoding.writeVarUint(syncEnc, 0);
      syncProtocol.writeSyncStep1(syncEnc, remoteDoc);
      const sendCountBefore = firstSock.send.mock.calls.length;
      firstSock.onmessage?.({ data: encoding.toUint8Array(syncEnc).buffer as ArrayBuffer });
      expect(firstSock.send.mock.calls.length).toBe(sendCountBefore);
    }

    // Remote origin update triggers onRemoteText but is not echoed back
    session.ydoc.transact(() => {
      session.ytext.insert(0, 'remote-');
    }, 'remote-ws');
    expect(remoteTexts.some((t) => t.startsWith('remote-'))).toBe(true);

    // Empty-reason close codes
    firstSock?.onclose?.({ code: WS_CLOSE_CODES.POLICY_VIOLATION, reason: '' });
    expect(session.getStatus()).toBe('auth_error');
    firstSock?.onclose?.({ code: WS_CLOSE_CODES.UNSUPPORTED_DATA, reason: '' });
    expect(session.getStatus()).toBe('protocol_error');
    firstSock?.onclose?.({ code: 1006, reason: '' });
    expect(session.getStatus()).toBe('offline_queue');

    // Editing while disconnected buffers in offline_queue
    session.applyLocalText('');
    session.applyLocalText('after-clear');
    expect(session.ytext.toString()).toBe('after-clear');

    // Reconnect timer fires and mints a fresh ticket
    await vi.advanceTimersByTimeAsync(1600);
    expect(sockets.length).toBeGreaterThanOrEqual(2);

    // Destroy before onopen closes the socket immediately
    const secondSock = sockets[1];
    session.destroy();
    secondSock?.onopen?.();
    expect(secondSock?.close).toHaveBeenCalled();

    remoteAwareness.destroy();
    remoteDoc.destroy();
  });
});

describe('Branch Margin Hardening — SettingsStore', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('validates strict schema rejection across every settings section and unsafe keys', () => {
    const store = new SettingsStore();
    expect(store.importJson('{bad').success).toBe(false);

    const badCases: Array<(s: Record<string, unknown>) => void> = [
      (s) => {
        s['extraRoot'] = 1;
      },
      (s) => {
        (s['editor'] as Record<string, unknown>)['fontSize'] = 999;
      },
      (s) => {
        (s['editor'] as Record<string, unknown>)['wordWrap'] = 'bad';
      },
      (s) => {
        (s['editor'] as Record<string, unknown>)['lineNumbers'] = 'bad';
      },
      (s) => {
        (s['editor'] as Record<string, unknown>)['renderWhitespace'] = 'bad';
      },
      (s) => {
        (s['editor'] as Record<string, unknown>)['minimap'] = 'yes';
      },
      (s) => {
        (s['appearance'] as Record<string, unknown>)['theme'] = 'neon';
      },
      (s) => {
        (s['appearance'] as Record<string, unknown>)['accentColor'] = 123;
      },
      (s) => {
        (s['appearance'] as Record<string, unknown>)['activityBarSize'] = 'xl';
      },
      (s) => {
        (s['appearance'] as Record<string, unknown>)['sidePanelPosition'] = 'top';
      },
      (s) => {
        (s['appearance'] as Record<string, unknown>)['workspaceMode'] = 'invalid';
      },
      (s) => {
        (s['runtime'] as Record<string, unknown>)['pyodideVersion'] = 1;
      },
      (s) => {
        (s['runtime'] as Record<string, unknown>)['memoryLimitMb'] = 16;
      },
      (s) => {
        s['providers'] = 'not-object';
      },
      (s) => {
        s['providers'] = { bad: { id: 'bad', enabled: 'yes', defaultModel: 'm', priorityOrder: 1 } };
      },
      (s) => {
        s['flags'] = 'not-object';
      },
      (s) => {
        s['flags'] = { SOME_FLAG: 'yes' };
      },
      (s) => {
        (s['mcp'] as Record<string, unknown>)['gateway'] = 'unknown';
      },
      (s) => {
        (s['chat'] as Record<string, unknown>)['maxToolCalls'] = 999;
      },
      (s) => {
        (s['privacy'] as Record<string, unknown>)['telemetryEnabled'] = 'no';
      },
      (s) => {
        (s['advanced'] as Record<string, unknown>)['logLevel'] = 'trace';
      },
    ];

    for (const mutate of badCases) {
      const candidate = cloneSettings() as unknown as Record<string, unknown>;
      mutate(candidate);
      expect(store.importJson(JSON.stringify(candidate)).success).toBe(false);
    }

    // Explicit __proto__ JSON key rejected by unsafe-key guard
    const protoJson = JSON.stringify(cloneSettings()).replace(
      '"flags":{}',
      '"flags":{"__proto__":true}',
    );
    expect(store.importJson(protoJson).success).toBe(false);

    const providerProtoJson = JSON.stringify(cloneSettings()).replace(
      '"providers":{',
      '"providers":{"constructor":{"id":"x","enabled":true,"defaultModel":"m","priorityOrder":1},',
    );
    expect(store.importJson(providerProtoJson).success).toBe(false);
  });

  it('covers modal/search/undo/reset/import/export, provider credentials, themes, and flag sync', () => {
    vi.useFakeTimers();
    const storageMap = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => storageMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storageMap.set(k, v);
      },
    });

    const store = new SettingsStore();
    expect(store.undoLastChange()).toBe(false);

    store.openModal();
    expect(store.getSnapshot().isModalOpen).toBe(true);
    expect(store.getSnapshot().activeCategory).toBe('editor');
    store.setCategory('appearance');
    store.setSearchQuery('theme');
    expect(store.getSnapshot().activeCategory).toBe('appearance');
    expect(store.getSnapshot().searchQuery).toBe('theme');
    store.closeModal();
    expect(store.getSnapshot().isModalOpen).toBe(false);

    // Provider credential handling
    const firstProviderId = Object.keys(DEFAULT_SETTINGS.providers)[0] ?? 'openai';
    store.updateProviderCredential(firstProviderId, '••••••••');
    store.updateProviderCredential(firstProviderId, 'secret-key-1', 'ab'); // short passphrase -> ephemeral
    store.updateProviderCredential(firstProviderId, 'secret-key-2', 'strong-passphrase');
    store.updateProviderCredential(firstProviderId, '', 'strong-passphrase');
    expect(store.undoLastChange()).toBe(true);

    // Valid import with workspaceMode + flags + provider apiKey
    const validSettings = cloneSettings();
    validSettings.appearance.workspaceMode = 'lab';
    validSettings.flags['ENABLE_LP2'] = false;
    validSettings.providers['custom'] = {
      id: 'custom',
      enabled: true,
      apiKey: '••••••••',
      defaultModel: 'm1',
      priorityOrder: 1,
    };
    expect(store.importJson(JSON.stringify(validSettings)).success).toBe(true);
    expect(store.exportJson()).toContain('"workspaceMode": "lab"');

    // applyServerSettings ignores invalid, accepts valid
    const invalidSettings = cloneSettings();
    invalidSettings.editor.fontSize = 1;
    store.applyServerSettings(invalidSettings);
    expect(store.getSnapshot().settings.appearance.workspaceMode).toBe('lab');
    store.applyServerSettings(validSettings);

    // resetSectionToDefaults for every category including default
    for (const cat of ['editor', 'appearance', 'runtime', 'mcp', 'chat', 'privacy', 'advanced', 'flags'] as const) {
      store.resetSectionToDefaults(cat);
    }

    // Undo timer expiration clears undoAvailable
    store.updateSettings('editor', { fontSize: 18 });
    expect(store.getSnapshot().undoAvailable).toBe(true);
    vi.advanceTimersByTime(5100);
    expect(store.getSnapshot().undoAvailable).toBe(false);

    // resetAllToDefaults preserves existing provider apiKey
    store.updateProviderCredential(firstProviderId, 'kept-key', 'valid-pass');
    store.resetAllToDefaults();

    // applyThemeToDocument with stubbed document & matchMedia
    const classes = new Set<string>();
    const root = {
      dataset: {} as Record<string, string>,
      classList: {
        add: (c: string) => classes.add(c),
        remove: (c: string) => classes.delete(c),
      },
    };
    vi.stubGlobal('document', { documentElement: root });
    vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) });
    applyThemeToDocument('system');
    expect(root.dataset['theme']).toBe('dark');
    vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
    applyThemeToDocument('system');
    expect(root.dataset['theme']).toBe('light');
    expect(classes.has('dark')).toBe(false);
    applyThemeToDocument('high-contrast');
    expect(root.dataset['theme']).toBe('high-contrast');

    // syncFlagsToRegistry swallows unknown flag names
    expect(() => syncFlagsToRegistry({ NON_EXISTENT_FLAG_XYZ: true })).not.toThrow();

    // Corrupted JSON in localStorage falls back safely
    storageMap.set('polyglot.settings', '{corrupted');
    const fallbackStore = new SettingsStore();
    expect(fallbackStore.getSnapshot().settings.editor.fontSize).toBe(DEFAULT_SETTINGS.editor.fontSize);
  });
});

describe('Branch Margin Hardening — FEMEV Runner Subprocess Helpers', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const d = tempDirs.pop();
      if (d) fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('covers defaultProbeFemevReadiness and defaultExecuteFemevRunAt with fake lean/beam/elan binaries', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'femev-margin-'));
    tempDirs.push(tmp);
    const binDir = path.join(tmp, 'bin');
    fs.mkdirSync(binDir, { recursive: true });

    const leanBin = path.join(binDir, 'lean');
    const beamOk = path.join(binDir, 'beam-ok');
    const beamFail = path.join(binDir, 'beam-fail');
    const elanBin = path.join(binDir, 'elan');

    fs.writeFileSync(leanBin, '#!/bin/sh\necho "Lean 4.35.0"\nexit 0\n', { mode: 0o755 });
    fs.writeFileSync(beamOk, '#!/bin/sh\necho "beam-ok-out"\nexit 0\n', { mode: 0o755 });
    fs.writeFileSync(beamFail, '#!/bin/sh\necho "beam-version"\nif [ "$1" = "run-at" ]; then exit 3; fi\nexit 0\n', { mode: 0o755 });
    fs.writeFileSync(elanBin, '#!/bin/sh\necho "elan-ok"\nexit 0\n', { mode: 0o755 });

    const prevPath = process.env['PATH'];
    try {
      process.env['PATH'] = binDir;
      const probeOk = await defaultProbeFemevReadiness(beamOk);
      expect(probeOk.ok).toBe(true);
      expect(probeOk.beamAvailable).toBe(true);
      expect(probeOk.leanVersion).toContain('Lean 4.35.0');

      const beamErrRes = await defaultExecuteFemevRunAt(
        { code: 'theorem t : True := trivial', line: 1, column: 0, toolchain: 'v4.35.0', timeoutMs: 3000 },
        beamFail,
      );
      expect(beamErrRes.usedBeam).toBe(true);
      expect(beamErrRes.exitCode).toBe(3);

      const elanFallbackRes = await defaultExecuteFemevRunAt(
        { code: 'theorem t : True := trivial', line: 1, column: 0, toolchain: 'v4.35.0', timeoutMs: 3000 },
        path.join(tmp, 'missing-beam'),
      );
      expect(elanFallbackRes.usedBeam).toBe(false);
      expect(elanFallbackRes.exitCode).toBe(0);

      // Missing lean binary reports not ok with fallback error message
      process.env['PATH'] = path.join(tmp, 'empty-bin');
      const probeMissing = await defaultProbeFemevReadiness(path.join(tmp, 'missing-beam'));
      expect(probeMissing.ok).toBe(false);
      expect(probeMissing.error).toContain('lean binary unavailable');
    } finally {
      process.env['PATH'] = prevPath;
    }
  });
});
