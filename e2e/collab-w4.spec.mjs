import { test, expect } from '@playwright/test';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';

const MESSAGE_SYNC = 0;

function encodeSyncUpdate(update) {
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, MESSAGE_SYNC);
  syncProtocol.writeUpdate(enc, update);
  return encoding.toUint8Array(enc);
}

async function authenticateContext(request, baseURL, username, password) {
  const statusRes = await request.get(`${baseURL}/api/v1/auth/status`);
  expect(statusRes.ok(), `auth/status failed: ${statusRes.status()}`).toBe(true);
  const status = await statusRes.json();

  if (status.requiresBootstrap) {
    const bootRes = await request.post(`${baseURL}/api/v1/auth/bootstrap`, {
      data: {
        username,
        password,
      },
    });
    expect(bootRes.ok(), `auth/bootstrap failed: ${bootRes.status()} ${await bootRes.text()}`).toBe(true);
  }

  const loginRes = await request.post(`${baseURL}/api/v1/auth/login`, {
    data: {
      username,
      password,
    },
  });
  expect(loginRes.ok(), `auth/login failed: ${loginRes.status()} ${await loginRes.text()}`).toBe(true);
  const loginJson = await loginRes.json();
  expect(typeof loginJson.token).toBe('string');
  return { token: loginJson.token };
}

async function mintCollabTicket(request, baseURL, token, room) {
  const res = await request.post(`${baseURL}/api/v1/auth/stream-ticket`, {
    headers: { Authorization: `Bearer ${token}` },
    data: { channel: 'collab', resourceId: room },
  });
  expect(res.ok(), `stream-ticket failed: ${res.status()} ${await res.text()}`).toBe(true);
  const json = await res.json();
  expect(typeof json.ticket).toBe('string');
  return json.ticket;
}

async function waitForCondition(predicate, label, timeoutMs = 8_000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for condition: ${label}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function attachYjsBridge(page, bridgeName, ydoc) {
  await page.exposeFunction(bridgeName, async (bytes) => {
    const buf = Uint8Array.from(bytes);
    const dec = decoding.createDecoder(buf);
    const msgType = decoding.readVarUint(dec);
    if (msgType !== MESSAGE_SYNC) return;
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MESSAGE_SYNC);
    syncProtocol.readSyncMessage(dec, enc, ydoc, 'remote-ws');
    if (encoding.length(enc) > 1) {
      const reply = Array.from(encoding.toUint8Array(enc));
      await page.evaluate((arr) => {
        if (window.__collabWs && window.__collabWs.readyState === WebSocket.OPEN) {
          window.__collabWs.send(new Uint8Array(arr).buffer);
        }
      }, reply);
    }
  });

  ydoc.on('update', (update, origin) => {
    if (origin === 'remote-ws') return;
    const payload = Array.from(encodeSyncUpdate(update));
    void page.evaluate((arr) => {
      if (window.__collabWs && window.__collabWs.readyState === WebSocket.OPEN) {
        window.__collabWs.send(new Uint8Array(arr).buffer);
      }
    }, payload);
  });
}

async function openBrowserCollabSocket(page, wsUrl, bridgeName) {
  return page.evaluate(
    async ({ url, handler }) => {
      return new Promise((resolve) => {
        const ws = new WebSocket(url);
        window.__collabWs = ws;
        ws.binaryType = 'arraybuffer';
        let settled = false;
        ws.onmessage = (event) => {
          if (event.data instanceof ArrayBuffer) {
            const bytes = Array.from(new Uint8Array(event.data));
            void window[handler](bytes);
          }
        };
        ws.onopen = () => {
          if (!settled) {
            settled = true;
            resolve(true);
          }
        };
        ws.onerror = () => {
          if (!settled) {
            settled = true;
            resolve(false);
          }
        };
        ws.onclose = () => {
          if (!settled) {
            settled = true;
            resolve(false);
          }
        };
      });
    },
    { url: wsUrl, handler: bridgeName },
  );
}

async function sendSyncStep1(page, ydoc) {
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, MESSAGE_SYNC);
  syncProtocol.writeSyncStep1(enc, ydoc);
  const payload = Array.from(encoding.toUint8Array(enc));
  await page.evaluate((arr) => {
    if (window.__collabWs && window.__collabWs.readyState === WebSocket.OPEN) {
      window.__collabWs.send(new Uint8Array(arr).buffer);
    }
  }, payload);
}

test.describe('W4 External Release Gate — Two-Browser Authenticated Yjs Collaboration', () => {
  test('two isolated browser contexts authenticate, sync CRDT edits, survive offline reconnect replay, and persist across reload', async ({
    browser,
    baseURL,
  }) => {
    const contextA = await browser.newContext();
    const contextB = await browser.newContext();
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();
    const pageErrors = [];
    pageA.on('pageerror', (err) => pageErrors.push(`pageA: ${err.message}`));
    pageB.on('pageerror', (err) => pageErrors.push(`pageB: ${err.message}`));

    const room = `W4Collab_${Date.now()}.lean`;
    const wsBase = baseURL.replace(/^http/, 'ws');
    const docA = new Y.Doc();
    const docB = new Y.Doc();
    const docReload = new Y.Doc();

    try {
      const auth = await authenticateContext(
        pageA.request,
        baseURL,
        'e2e-admin',
        'BootstrapPassword123!',
      );

      await Promise.all([pageA.goto(baseURL), pageB.goto(baseURL)]);
      await expect(pageA.locator('#root')).toBeVisible();
      await expect(pageB.locator('#root')).toBeVisible();

      const health = await pageA.request.get(`${baseURL}/healthz`);
      expect(health.ok()).toBe(true);

      await Promise.all([
        attachYjsBridge(pageA, '__onCollabFrameA', docA),
        attachYjsBridge(pageB, '__onCollabFrameB', docB),
      ]);

      // Negative gate: query-parameter ?token= must be rejected
      const tokenRejected = await openBrowserCollabSocket(
        pageA,
        `${wsBase}/collab?room=${encodeURIComponent(room)}&token=forbidden-query-token`,
        '__onCollabFrameA',
      );
      expect(tokenRejected).toBe(false);

      // Mint single-use tickets bound to the isolated room
      const [ticketA, ticketB] = await Promise.all([
        mintCollabTicket(pageA.request, baseURL, auth.token, room),
        mintCollabTicket(pageB.request, baseURL, auth.token, room),
      ]);

      const [openA, openB] = await Promise.all([
        openBrowserCollabSocket(
          pageA,
          `${wsBase}/collab?room=${encodeURIComponent(room)}&ticket=${encodeURIComponent(ticketA)}`,
          '__onCollabFrameA',
        ),
        openBrowserCollabSocket(
          pageB,
          `${wsBase}/collab?room=${encodeURIComponent(room)}&ticket=${encodeURIComponent(ticketB)}`,
          '__onCollabFrameB',
        ),
      ]);
      expect(openA).toBe(true);
      expect(openB).toBe(true);

      // Negative gate: replaying a consumed single-use ticket must be rejected
      const replayRejected = await openBrowserCollabSocket(
        pageB,
        `${wsBase}/collab?room=${encodeURIComponent(room)}&ticket=${encodeURIComponent(ticketA)}`,
        '__onCollabFrameB',
      );
      expect(replayRejected).toBe(false);

      await Promise.all([sendSyncStep1(pageA, docA), sendSyncStep1(pageB, docB)]);

      // Live CRDT sync A -> B
      docA.transact(() => {
        docA.getText('monaco').insert(0, 'theorem w4_sync : True := ');
      });
      await waitForCondition(
        () => docB.getText('monaco').toString() === 'theorem w4_sync : True := ',
        'initial sync A -> B',
      );

      // Take Context B offline, perform concurrent edits on both peers
      await pageB.evaluate(() => window.__collabWs?.close());
      await new Promise((resolve) => setTimeout(resolve, 100));

      docA.transact(() => {
        const textA = docA.getText('monaco');
        textA.insert(textA.length, 'trivial');
      });
      docB.transact(() => {
        docB.getText('monaco').insert(0, '-- offline-edit\n');
      });

      // Reconnect Context B with a fresh single-use ticket and replay offline edits
      const reconnectTicket = await mintCollabTicket(pageB.request, baseURL, auth.token, room);
      const reconnectedB = await openBrowserCollabSocket(
        pageB,
        `${wsBase}/collab?room=${encodeURIComponent(room)}&ticket=${encodeURIComponent(reconnectTicket)}`,
        '__onCollabFrameB',
      );
      expect(reconnectedB).toBe(true);
      await sendSyncStep1(pageB, docB);

      const expectedMerged = '-- offline-edit\ntheorem w4_sync : True := trivial';
      await waitForCondition(
        () =>
          docA.getText('monaco').toString() === expectedMerged &&
          docB.getText('monaco').toString() === expectedMerged,
        'offline reconnect CRDT convergence',
      );

      // Close both sockets to trigger snapshot persistence, reload Page A, and verify persisted state
      await Promise.all([
        pageA.evaluate(() => window.__collabWs?.close()),
        pageB.evaluate(() => window.__collabWs?.close()),
      ]);
      await new Promise((resolve) => setTimeout(resolve, 150));

      await pageA.reload();
      await expect(pageA.locator('#root')).toBeVisible();
      await attachYjsBridge(pageA, '__onCollabFrameReload', docReload);
      const reloadTicket = await mintCollabTicket(pageA.request, baseURL, auth.token, room);
      const reloadOpen = await openBrowserCollabSocket(
        pageA,
        `${wsBase}/collab?room=${encodeURIComponent(room)}&ticket=${encodeURIComponent(reloadTicket)}`,
        '__onCollabFrameReload',
      );
      expect(reloadOpen).toBe(true);
      await sendSyncStep1(pageA, docReload);

      await waitForCondition(
        () => docReload.getText('monaco').toString() === expectedMerged,
        'persisted snapshot loaded after reload',
      );

      expect(pageErrors).toEqual([]);
    } finally {
      docA.destroy();
      docB.destroy();
      docReload.destroy();
      await contextA.close();
      await contextB.close();
    }
  });
});
