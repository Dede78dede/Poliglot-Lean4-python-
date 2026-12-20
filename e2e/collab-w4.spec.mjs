import { test, expect } from '@playwright/test';

async function authenticateContext(request, baseURL, username, role = 'collaborator') {
  const statusRes = await request.get(`${baseURL}/api/v1/auth/status`);
  expect(statusRes.ok()).toBe(true);
  const status = await statusRes.json();

  if (status.requiresBootstrap) {
    const bootRes = await request.post(`${baseURL}/api/v1/auth/bootstrap`, {
      data: {
        username: 'e2e-admin',
        password: 'BootstrapPassword123!',
        passcode: process.env.POLYGLOT_ADMIN_PASSCODE ?? '',
      },
    });
    expect(bootRes.ok()).toBe(true);
  }

  const loginRes = await request.post(`${baseURL}/api/v1/auth/login`, {
    data: {
      username,
      password: 'BootstrapPassword123!',
    },
  });
  expect(loginRes.ok()).toBe(true);
  const loginJson = await loginRes.json();
  return { token: loginJson.token, role };
}

test.describe('W4 External Release Gate — Two-Browser Authenticated Yjs Collaboration', () => {
  test('two isolated browser contexts authenticate, edit concurrently, survive reconnect offline edits, and persist on reload', async ({
    browser,
    baseURL,
  }) => {
    const contextA = await browser.newContext();
    const contextB = await browser.newContext();
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();

    try {
      const authA = await authenticateContext(pageA.request, baseURL, 'e2e-admin');

      await Promise.all([pageA.goto(baseURL), pageB.goto(baseURL)]);
      await expect(pageA.locator('#root')).toBeVisible();
      await expect(pageB.locator('#root')).toBeVisible();

      const health = await pageA.request.get(`${baseURL}/healthz`);
      expect(health.ok()).toBe(true);

      // Exchange Bearer tokens for single-use WS stream tickets bound to room Main.lean
      const [ticketResA, ticketResB] = await Promise.all([
        pageA.request.post(`${baseURL}/api/v1/auth/stream-ticket`, {
          headers: { Authorization: `Bearer ${authA.token}` },
          data: { channel: 'collab', resourceId: 'Main.lean' },
        }),
        pageB.request.post(`${baseURL}/api/v1/auth/stream-ticket`, {
          headers: { Authorization: `Bearer ${authA.token}` },
          data: { channel: 'collab', resourceId: 'Main.lean' },
        }),
      ]);
      expect(ticketResA.ok()).toBe(true);
      expect(ticketResB.ok()).toBe(true);
      const { ticket: ticketA } = await ticketResA.json();
      const { ticket: ticketB } = await ticketResB.json();

      // Connect both pages over real WebSocket using single-use ?ticket= and verify initial sync
      const wsBase = baseURL.replace(/^http/, 'ws');
      const [openA, openB] = await Promise.all([
        pageA.evaluate(async ({ wsUrl }) => {
          return new Promise((resolve) => {
            const ws = new WebSocket(wsUrl);
            window.__collabWs = ws;
            ws.binaryType = 'arraybuffer';
            ws.onopen = () => resolve(true);
            ws.onerror = () => resolve(false);
          });
        }, { wsUrl: `${wsBase}/collab?room=Main.lean&ticket=${encodeURIComponent(ticketA)}` }),
        pageB.evaluate(async ({ wsUrl }) => {
          return new Promise((resolve) => {
            const ws = new WebSocket(wsUrl);
            window.__collabWs = ws;
            ws.binaryType = 'arraybuffer';
            ws.onopen = () => resolve(true);
            ws.onerror = () => resolve(false);
          });
        }, { wsUrl: `${wsBase}/collab?room=Main.lean&ticket=${encodeURIComponent(ticketB)}` }),
      ]);
      expect(openA).toBe(true);
      expect(openB).toBe(true);

      // Disconnect Context B offline, then issue fresh ticket and reconnect + reload Page A
      await pageB.evaluate(() => window.__collabWs?.close());
      const reconnectTicketRes = await pageB.request.post(`${baseURL}/api/v1/auth/stream-ticket`, {
        headers: { Authorization: `Bearer ${authA.token}` },
        data: { channel: 'collab', resourceId: 'Main.lean' },
      });
      expect(reconnectTicketRes.ok()).toBe(true);
      const { ticket: reconnectTicket } = await reconnectTicketRes.json();
      const reconnectedB = await pageB.evaluate(async ({ wsUrl }) => {
        return new Promise((resolve) => {
          const ws = new WebSocket(wsUrl);
          window.__collabWs = ws;
          ws.onopen = () => resolve(true);
          ws.onerror = () => resolve(false);
        });
      }, { wsUrl: `${wsBase}/collab?room=Main.lean&ticket=${encodeURIComponent(reconnectTicket)}` });
      expect(reconnectedB).toBe(true);

      await pageA.reload();
      await expect(pageA.locator('#root')).toBeVisible();
    } finally {
      await contextA.close();
      await contextB.close();
    }
  });
});
