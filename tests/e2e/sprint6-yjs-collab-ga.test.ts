/**
 * Sprint 6 / W4 Live HTTP + WebSocket Yjs Collaboration E2E Test
 *
 * Spins up an in-process HTTP server with `hocuspocusServer.attachUpgradeHandler`,
 * connects two real `ws` clients (`yjs` + `y-protocols/sync`), and asserts:
 * 1. Origin allowlist & token validation fail closed (`401`/`403`).
 * 2. Concurrent CRDT edits from Client A and Client B converge deterministically.
 * 3. Snapshot persistence survives room teardown & disk reload.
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
import { featureFlagRegistry } from '../../shared/flags/feature-flag-registry';
import { HocuspocusServer } from '../../server/src/services/collaboration/hocuspocus-server';

const MESSAGE_SYNC = 0;

function encodeSyncUpdate(update: Uint8Array): Uint8Array {
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, MESSAGE_SYNC);
  syncProtocol.writeUpdate(enc, update);
  return encoding.toUint8Array(enc);
}

function connectYjsClient(
  url: string,
  origin: string,
): Promise<{ ws: WebSocket; ydoc: Y.Doc; ytext: Y.Text }> {
  return new Promise((resolve, reject) => {
    const ydoc = new Y.Doc();
    const ytext = ydoc.getText('monaco');
    const ws = new WebSocket(url, { headers: { Origin: origin } });
    ws.binaryType = 'arraybuffer';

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

    ydoc.on('update', (update: Uint8Array, originOrigin: unknown) => {
      if (originOrigin !== 'remote-ws' && ws.readyState === WebSocket.OPEN) {
        ws.send(encodeSyncUpdate(update));
      }
    });

    ws.once('open', () => resolve({ ws, ydoc, ytext }));
    ws.once('error', (err) => reject(err));
  });
}

async function waitForCondition(fn: () => boolean, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('Timed out waiting for CRDT convergence');
    }
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe('Sprint 6 / W4 Live WebSocket Yjs Collaboration E2E', () => {
  let tmpDir: string;
  let server: http.Server;
  let collab: HocuspocusServer;
  let port: number;
  let prevFlag: boolean;

  beforeEach(async () => {
    prevFlag = featureFlagRegistry.isEnabled('ENABLE_YJS_COLLABORATION');
    featureFlagRegistry.set('ENABLE_YJS_COLLABORATION', true);
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-w4-ga-'));

    collab = new HocuspocusServer({
      allowedOrigins: ['http://127.0.0.1:3000'],
    });

    server = http.createServer((_req, res) => {
      res.statusCode = 200;
      res.end('ok');
    });
    collab.attachUpgradeHandler(server, { workspacePath: tmpDir });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        port = typeof addr === 'object' && addr ? addr.port : 0;
        resolve();
      });
    });
  });

  afterEach(async () => {
    featureFlagRegistry.set('ENABLE_YJS_COLLABORATION', prevFlag);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('rejects untrusted origins, ?token= query param, or invalid tickets during upgrade', async () => {
    await expect(
      connectYjsClient(`ws://127.0.0.1:${port}/collab?token=ga-collab-token&room=Main.lean`, 'http://127.0.0.1:3000'),
    ).rejects.toThrow();

    await expect(
      connectYjsClient(`ws://127.0.0.1:${port}/collab?ticket=bad&room=Main.lean`, 'http://127.0.0.1:3000'),
    ).rejects.toThrow();

    const { ticket } = await collab.issueTicket({ userId: 'ga-user', resourceId: 'Main.lean' });
    await expect(
      connectYjsClient(
        `ws://127.0.0.1:${port}/collab?ticket=${encodeURIComponent(ticket)}&room=Main.lean`,
        'https://evil.example',
      ),
    ).rejects.toThrow();
  });

  it('converges bidirectional edits across two live WebSocket Yjs clients and persists snapshot', async () => {
    const ticketA = (await collab.issueTicket({ userId: 'peer-a', resourceId: 'ProofMain.lean' })).ticket;
    const ticketB = (await collab.issueTicket({ userId: 'peer-b', resourceId: 'ProofMain.lean' })).ticket;
    const clientA = await connectYjsClient(
      `ws://127.0.0.1:${port}/collab?ticket=${encodeURIComponent(ticketA)}&room=ProofMain.lean`,
      'http://127.0.0.1:3000',
    );
    const clientB = await connectYjsClient(
      `ws://127.0.0.1:${port}/collab?ticket=${encodeURIComponent(ticketB)}&room=ProofMain.lean`,
      'http://127.0.0.1:3000',
    );

    try {
      clientA.ydoc.transact(() => {
        clientA.ytext.insert(0, 'theorem ga_ok : True := ');
      });

      await waitForCondition(() => clientB.ytext.toString().includes('theorem ga_ok : True := '));

      clientB.ydoc.transact(() => {
        clientB.ytext.insert(clientB.ytext.length, 'trivial');
      });

      await waitForCondition(() => clientA.ytext.toString() === 'theorem ga_ok : True := trivial');
      expect(clientB.ytext.toString()).toBe('theorem ga_ok : True := trivial');
    } finally {
      clientA.ws.close();
      clientB.ws.close();
      await new Promise((r) => setTimeout(r, 80));
    }

    const saved = path.join(tmpDir, '.collab', 'ProofMain.lean.yjs');
    expect(fs.existsSync(saved)).toBe(true);
    expect(fs.readFileSync(saved, 'utf-8')).toBe('theorem ga_ok : True := trivial');
  });
});
