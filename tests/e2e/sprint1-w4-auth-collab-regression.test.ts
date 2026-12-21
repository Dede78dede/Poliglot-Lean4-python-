/**
 * Sprint 1 W4 Authenticated Collaboration Regression Suite
 *
 * Exercises the exact auth + ticket + WebSocket Yjs flow used by
 * `e2e/collab-w4.spec.mjs` against a real Express `createApp` server,
 * SQLite persistence, `TokenVault`, and `HocuspocusServer`:
 * 1. Fresh DB reports `requiresBootstrap: true`.
 * 2. Disallowed `passcode` field on `POST /api/v1/auth/bootstrap` is rejected (HTTP 400).
 * 3. Valid bootstrap (`{ username, password }`), login, and `stream-ticket` succeed.
 * 4. `?token=` query param and single-use ticket replay are rejected on WS upgrade.
 * 5. Two Yjs clients sync live, diverge offline, converge on reconnect, and persist across close.
 */

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import WebSocket from 'ws';
import { createApp } from '../../server/src/app';
import { createPersistenceStoreSync } from '../../server/src/persistence/persistence-factory';
import type { PersistenceStore } from '../../server/src/persistence/persistence-types';
import { TokenVault } from '../../server/src/services/auth/token-vault';
import { UserStore } from '../../server/src/services/auth/user-store';
import { HocuspocusServer } from '../../server/src/services/collaboration/hocuspocus-server';
import { featureFlagRegistry } from '../../shared/flags/feature-flag-registry';

const MESSAGE_SYNC = 0;
const ORIGIN = 'http://127.0.0.1:3000';

function encodeSyncUpdate(update: Uint8Array): Uint8Array {
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, MESSAGE_SYNC);
  syncProtocol.writeUpdate(enc, update);
  return encoding.toUint8Array(enc);
}

function sendSyncStep1(ws: WebSocket, ydoc: Y.Doc): void {
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, MESSAGE_SYNC);
  syncProtocol.writeSyncStep1(enc, ydoc);
  ws.send(encoding.toUint8Array(enc));
}

function connectYjsClient(
  url: string,
  origin: string,
  ydoc: Y.Doc,
): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers: { Origin: origin } });
    ws.binaryType = 'arraybuffer';

    const onDocUpdate = (update: Uint8Array, updateOrigin: unknown) => {
      if (updateOrigin !== 'remote-ws' && ws.readyState === WebSocket.OPEN) {
        ws.send(encodeSyncUpdate(update));
      }
    };
    ydoc.on('update', onDocUpdate);

    ws.on('message', (raw) => {
      const buf = raw instanceof ArrayBuffer ? new Uint8Array(raw) : new Uint8Array(raw as Buffer);
      const dec = decoding.createDecoder(buf);
      const msgType = decoding.readVarUint(dec);
      if (msgType === MESSAGE_SYNC) {
        const enc = encoding.createEncoder();
        encoding.writeVarUint(enc, MESSAGE_SYNC);
        syncProtocol.readSyncMessage(dec, enc, ydoc, 'remote-ws');
        if (encoding.length(enc) > 1 && ws.readyState === WebSocket.OPEN) {
          ws.send(encoding.toUint8Array(enc));
        }
      }
    });

    ws.once('close', () => {
      ydoc.off('update', onDocUpdate);
    });
    ws.once('open', () => resolve(ws));
    ws.once('error', (err) => {
      ydoc.off('update', onDocUpdate);
      reject(err);
    });
  });
}

async function waitForCondition(predicate: () => boolean, label: string, timeoutMs = 5_000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`Timed out waiting for: ${label}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe('Sprint 1 W4 Authenticated Yjs Collaboration Regression', () => {
  let tmpDir: string;
  let persistence: PersistenceStore;
  let server: http.Server;
  let baseUrl: string;
  let wsBase: string;
  let prevFlag: boolean;

  beforeEach(async () => {
    prevFlag = featureFlagRegistry.isEnabled('ENABLE_YJS_COLLABORATION');
    featureFlagRegistry.set('ENABLE_YJS_COLLABORATION', true);
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-s1-w4-'));

    persistence = createPersistenceStoreSync({
      dialect: 'sqlite',
      sqlitePath: path.join(tmpDir, 'w4-regression.db'),
    });
    const vault = new TokenVault({ persistence });
    const users = new UserStore({ persistence });
    const collab = new HocuspocusServer({
      allowedOrigins: [ORIGIN],
      persistence,
      tokenVault: vault,
    });

    const app = createApp({
      persistence,
      tokenVault: vault,
      userStore: users,
      settingsStoragePath: path.join(tmpDir, 'settings.json'),
      chatStoragePath: path.join(tmpDir, 'chat.json'),
    });

    server = http.createServer(app);
    collab.attachUpgradeHandler(server, { workspacePath: tmpDir });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        const port = typeof addr === 'object' && addr ? addr.port : 0;
        baseUrl = `http://127.0.0.1:${port}`;
        wsBase = `ws://127.0.0.1:${port}`;
        resolve();
      });
    });
  });

  afterEach(async () => {
    featureFlagRegistry.set('ENABLE_YJS_COLLABORATION', prevFlag);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await persistence.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('rejects unknown passcode on bootstrap, authenticates via strict schema, enforces ticket security, and converges offline edits', async () => {
    const statusRes = await fetch(`${baseUrl}/api/v1/auth/status`);
    expect(statusRes.status).toBe(200);
    const statusBody = (await statusRes.json()) as { requiresBootstrap: boolean };
    expect(statusBody.requiresBootstrap).toBe(true);

    // Regression guard: legacy W4 spec sent `passcode` which strict BootstrapSchema rejects
    const badBootRes = await fetch(`${baseUrl}/api/v1/auth/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'e2e-admin',
        password: 'BootstrapPassword123!',
        passcode: '',
      }),
    });
    expect(badBootRes.status).toBe(400);

    const bootRes = await fetch(`${baseUrl}/api/v1/auth/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'e2e-admin',
        password: 'BootstrapPassword123!',
      }),
    });
    expect(bootRes.status).toBe(201);

    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'e2e-admin',
        password: 'BootstrapPassword123!',
      }),
    });
    expect(loginRes.status).toBe(200);
    const loginBody = (await loginRes.json()) as { token: string };
    expect(loginBody.token.length).toBeGreaterThan(10);

    const mintTicket = async (room: string): Promise<string> => {
      const res = await fetch(`${baseUrl}/api/v1/auth/stream-ticket`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${loginBody.token}`,
        },
        body: JSON.stringify({ channel: 'collab', resourceId: room }),
      });
      expect(res.status).toBe(201);
      const body = (await res.json()) as { ticket: string };
      return body.ticket;
    };

    const room = 'W4Regression.lean';
    const docA = new Y.Doc();
    const docB = new Y.Doc();
    const docReload = new Y.Doc();

    try {
      await expect(
        connectYjsClient(`${wsBase}/collab?room=${room}&token=forbidden`, ORIGIN, docA),
      ).rejects.toThrow();

      const ticketA = await mintTicket(room);
      const ticketB = await mintTicket(room);

      const wsA = await connectYjsClient(
        `${wsBase}/collab?room=${room}&ticket=${encodeURIComponent(ticketA)}`,
        ORIGIN,
        docA,
      );
      let wsB = await connectYjsClient(
        `${wsBase}/collab?room=${room}&ticket=${encodeURIComponent(ticketB)}`,
        ORIGIN,
        docB,
      );

      // Single-use ticket replay must fail
      await expect(
        connectYjsClient(
          `${wsBase}/collab?room=${room}&ticket=${encodeURIComponent(ticketA)}`,
          ORIGIN,
          new Y.Doc(),
        ),
      ).rejects.toThrow();

      sendSyncStep1(wsA, docA);
      sendSyncStep1(wsB, docB);

      docA.transact(() => {
        docA.getText('monaco').insert(0, 'theorem w4_sync : True := ');
      });
      await waitForCondition(
        () => docB.getText('monaco').toString() === 'theorem w4_sync : True := ',
        'initial sync A -> B',
      );

      // Simulate offline peer B editing concurrently with online peer A
      wsB.close();
      await new Promise((resolve) => setTimeout(resolve, 60));

      docA.transact(() => {
        const textA = docA.getText('monaco');
        textA.insert(textA.length, 'trivial');
      });
      docB.transact(() => {
        docB.getText('monaco').insert(0, '-- offline-edit\n');
      });

      const reconnectTicket = await mintTicket(room);
      wsB = await connectYjsClient(
        `${wsBase}/collab?room=${room}&ticket=${encodeURIComponent(reconnectTicket)}`,
        ORIGIN,
        docB,
      );
      sendSyncStep1(wsB, docB);

      const expected = '-- offline-edit\ntheorem w4_sync : True := trivial';
      await waitForCondition(
        () =>
          docA.getText('monaco').toString() === expected &&
          docB.getText('monaco').toString() === expected,
        'offline reconnect CRDT convergence',
      );

      wsA.close();
      wsB.close();
      await new Promise((resolve) => setTimeout(resolve, 100));

      const reloadTicket = await mintTicket(room);
      const wsReload = await connectYjsClient(
        `${wsBase}/collab?room=${room}&ticket=${encodeURIComponent(reloadTicket)}`,
        ORIGIN,
        docReload,
      );
      sendSyncStep1(wsReload, docReload);
      await waitForCondition(
        () => docReload.getText('monaco').toString() === expected,
        'snapshot recovery after reconnect',
      );
      wsReload.close();
    } finally {
      docA.destroy();
      docB.destroy();
      docReload.destroy();
    }
  });
});
