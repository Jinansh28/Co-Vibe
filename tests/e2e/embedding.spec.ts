import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from '@playwright/test';

/** BUG-036. The development server sends the headers of `apps/web/public/_headers`. */
test('another site cannot show the app in a frame', async ({ page, baseURL }) => {
  const hostile = createServer((_request, response) => {
    response.setHeader('Content-Type', 'text/html');
    response.end(`<iframe title="app" src="${baseURL}/login"></iframe>`);
  });
  await new Promise<void>((resolve) => hostile.listen(0, '127.0.0.1', resolve));
  try {
    // First without a frame, so that an app that does not load cannot pass for a blocked one.
    await page.goto('/login');
    await expect(page.locator('#root > *').first()).toBeVisible();

    const blocked = page.waitForEvent('console', {
      predicate: (message) => message.text().includes('frame-ancestors'),
    });
    await page.goto(`http://127.0.0.1:${(hostile.address() as AddressInfo).port}/`);
    await blocked;
    await expect(page.frameLocator('iframe').locator('#root')).toHaveCount(0);
  } finally {
    await new Promise((resolve) => hostile.close(resolve));
  }
});
