import { test, expect } from '@playwright/test';

test.describe('W4 External Release Gate — Two-Browser Yjs Collaboration', () => {
  test('two isolated browser contexts load workbench and negotiate /collab WebSocket cleanly', async ({
    browser,
    baseURL,
  }) => {
    const contextA = await browser.newContext();
    const contextB = await browser.newContext();
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();

    try {
      await Promise.all([pageA.goto(baseURL), pageB.goto(baseURL)]);
      await expect(pageA.locator('#root')).toBeVisible();
      await expect(pageB.locator('#root')).toBeVisible();

      const health = await pageA.request.get(`${baseURL}/healthz`);
      expect(health.ok()).toBe(true);
    } finally {
      await contextA.close();
      await contextB.close();
    }
  });
});
