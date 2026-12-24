import { expect, test } from '@playwright/test';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { loadManifest } from '../../scripts/lib/manifest.ts';
import { allowLocalRuntime } from './localRuntimePermission.js';

/**
 * The browser blocks a public site that contacts this computer, unless a person allowed it. Local
 * tests open a local site, so they never see that. Here the staging address shows a stand-in page.
 * Staging is not contacted.
 */
test('only the staging site may contact this computer in hosted tests', async ({ browser }) => {
  const staging = loadManifest().web.origin;
  const others = ['https://other.example.invalid', staging.replace('https://', 'https://preview.')];
  let requests = 0;
  const runtime = createServer((_req, res) => {
    requests++;
    // The runtime itself refuses other origins. This server answers all, so only the browser blocks.
    res.writeHead(200, { 'Access-Control-Allow-Origin': '*' });
    res.end('ok');
  });
  await new Promise<void>((resolve) => runtime.listen(0, '127.0.0.1', resolve));
  const address = `http://127.0.0.1:${(runtime.address() as AddressInfo).port}/`;
  const open = async () => {
    const context = await browser.newContext();
    await context.route('https://**', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<title>Stand-in</title>' })
    );
    const call = async (origin: string) => {
      const page = await context.newPage();
      await page.goto(origin);
      return page.evaluate(
        (url) =>
          fetch(url).then(
            (response) => response.status,
            () => 'blocked'
          ),
        address
      );
    };
    return { context, call };
  };
  const allowed = await open();
  const untouched = await open();
  try {
    expect(await allowed.call(staging)).toBe('blocked');
    expect(requests).toBe(0);

    await allowLocalRuntime(allowed.context, staging);
    expect(await allowed.call(staging)).toBe(200);
    expect(requests).toBe(1);

    for (const origin of others) expect(await allowed.call(origin), origin).toBe('blocked');
    expect(await untouched.call(staging)).toBe('blocked');
    expect(requests).toBe(1);
  } finally {
    await allowed.context.close();
    await untouched.context.close();
    runtime.closeAllConnections();
    await new Promise((resolve) => runtime.close(resolve));
  }
});

test('refuses to allow anything but the staging site', async ({ context }) => {
  for (const origin of ['*', '', 'https://co-vibe.pages.dev', loadManifest().web.origin + '/']) {
    await expect(allowLocalRuntime(context, origin), origin).rejects.toThrow('staging site');
  }
});
