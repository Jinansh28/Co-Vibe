import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { rootDir } from '../../../scripts/lib/guard.ts';

/**
 * BUG-036. Serves the static files of the web app with the local version of Cloudflare Pages, which
 * reads `_headers` and `_redirects` like the hosted one. It does not show what a deployed site sends.
 */
describe('SIMULATED: headers of the web site', () => {
  let folder: string;
  let url: string;
  let server: ReturnType<typeof spawn>;

  beforeAll(async () => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'covibe-site-'));
    const site = path.join(folder, 'site');
    fs.cpSync(path.join(rootDir, 'apps/web/public'), site, { recursive: true });
    fs.mkdirSync(path.join(site, 'assets'));
    fs.writeFileSync(path.join(site, 'index.html'), '<!doctype html><title>Co-Vibe</title>');
    fs.writeFileSync(path.join(site, 'assets/app.js'), '1');

    const port = await new Promise<number>((resolve) => {
      const probe = net.createServer().listen(0, '127.0.0.1', () => {
        const { port } = probe.address() as AddressInfo;
        probe.close(() => resolve(port));
      });
    });
    url = `http://127.0.0.1:${port}`;
    const api = createRequire(path.join(rootDir, 'apps/api/package.json'));
    const wrangler = path.join(
      path.dirname(api.resolve('wrangler/package.json')),
      'bin/wrangler.js'
    );
    let output = '';
    server = spawn(
      process.execPath,
      [wrangler, 'pages', 'dev', site, '--ip', '127.0.0.1', '--port', String(port)].concat(
        '--compatibility-date=2024-11-06'
      ),
      {
        // Outside of the project, so it reads no configuration and no secrets.
        cwd: folder,
        env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' },
        detached: process.platform !== 'win32',
      }
    );
    server.stdout!.on('data', (data) => (output += data));
    server.stderr!.on('data', (data) => (output += data));
    for (const end = Date.now() + 50_000; ;) {
      if (
        await fetch(url).then(
          (answer) => answer.ok,
          () => false
        )
      )
        return;
      if (Date.now() > end || server.exitCode !== null) throw new Error(`No site: ${output}`);
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }, 60_000);

  afterAll(async () => {
    if (server?.pid && server.exitCode === null) {
      const ended = new Promise((resolve) => server.once('exit', resolve));
      // The engine is a child of its own.
      if (process.platform === 'win32')
        execFileSync('taskkill', ['/pid', String(server.pid), '/t', '/f'], { stdio: 'ignore' });
      else process.kill(-server.pid, 'SIGKILL');
      await ended;
    }
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }, 30_000);

  it.each(['/', '/projects/any/address', '/assets/app.js'])(
    'lets no other site show %s in a frame',
    async (address) => {
      const answer = await fetch(url + address);
      expect(answer.status).toBe(200);
      expect(answer.headers.get('content-security-policy')).toBe("frame-ancestors 'none'");
      expect(answer.headers.get('x-frame-options')).toBe('DENY');
    }
  );
});
