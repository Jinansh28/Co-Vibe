import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const nativeCapture = process.env.COVIBE_NATIVE_CAPTURE === '1';
const nativeCaptureTitle = 'Co-Vibe isolated preview capture fixture';
test.use(
  nativeCapture
    ? {
        headless: false,
        launchOptions: {
          args: [
            '--auto-select-tab-capture-source-by-title=' + nativeCaptureTitle,
            '--enable-usermedia-screen-capturing',
          ],
        },
      }
    : {}
);

const webRequire = createRequire(join(process.cwd(), 'apps/web/package.json'));
const Y = webRequire('yjs');
const sync = webRequire('y-protocols/sync');
const protocolRequire = createRequire(webRequire.resolve('y-protocols/sync'));
const decoding = protocolRequire('lib0/decoding');
const encoding = protocolRequire('lib0/encoding');

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sprint Studio</title>
<style>
* { box-sizing: border-box; }
body { margin: 0; background: #edf2f8; font-family: system-ui,sans-serif; color: #192235; }
header { padding: 22px 25px 12px; display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.brand { font-size: 15px; font-weight: 750; letter-spacing: -.4px; }
.brand b { color: #6745da; }
.avatar { border-radius: 50%; background: #ddd3ff; color: #5835c2; width: 32px; height: 32px; display:grid; place-items:center; font-size: 12px; font-weight: 700; }
main { padding: 12px 25px 28px; }
small { font-weight: 650; color: #6953c3; letter-spacing: .06em; font-size: 10px; }
h1 { font-size: clamp(26px, 5vw, 38px); margin: 6px 0; letter-spacing: -1.1px; }
p { color: #64748b; font-size: 13px; line-height: 1.6; margin: 4px 0 18px; }
.hero { background: #28234c; color: white; padding: 20px; border-radius: 14px; margin: 18px 0; }
.hero p { color: #c3bde5; margin: 4px 0 16px; }
.hero h2 { margin: 5px 0; font-size: 21px; }
progress { width: 100%; accent-color: #a68bff; height: 9px; }
.row { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.card { background: white; border: 1px solid #e0e7f0; border-radius: 12px; padding: 13px 16px; margin-bottom: 10px; }
.card strong { font-size: 13px; }
.card span { display: block; font-size: 11px; color: #64748b; margin-top: 5px; }
.tag { color: #6243c8 !important; background: #eee9ff; border-radius: 12px; padding: 5px 8px; white-space: nowrap; }
button { background: #6945dc; color: white; border: 0; border-radius: 8px; padding: 10px 14px; font-weight: 650; cursor: pointer; }
footer { color: #657287; font-size: 11px; margin-top: 18px; }
@media(max-width:350px) { header,main { padding-left:14px;padding-right:14px; } .row { flex-wrap:wrap; } }
</style>
</head>
<body>
<header><div class="brand"><b>◆</b> Sprint Studio</div><span class="avatar">JL</span></header>
<main>
<small>TEAM WORKSPACE</small><h1>Make progress.</h1>
<p>Track your sprint and build momentum, one task at a time.</p>
<section class="hero"><small style="color:#c6b8ff">CURRENT SPRINT</small><h2>Design system</h2><p id="count">2 of 6 tasks complete</p><progress id="bar" value="2" max="6"></progress></section>
<div class="row"><h3>Today's work</h3><button id="complete">Complete task</button></div>
<div class="card row"><div><strong>Workspace navigation</strong><span>Design · 2 hours</span></div><span class="tag">In progress</span></div>
<div class="card row"><div><strong>Preview component</strong><span>Engineering · 30 min</span></div><span class="tag">Review</span></div>
<div class="card row"><div><strong>Accessibility audit</strong><span>Quality assurance</span></div><span class="tag">Next up</span></div>
<footer>SPRINT 04 &nbsp; / &nbsp; PRODUCT TEAM</footer>
</main>
<script>
let completed=2;
document.querySelector('#complete').addEventListener('click',()=>{
 completed=Math.min(6,completed+1);
 document.querySelector('#count').textContent=completed+' of 6 tasks complete';
 document.querySelector('#bar').value=completed;
});
try { parent.localStorage.getItem('fixture'); document.body.dataset.isolation='failed'; }
catch { document.body.dataset.isolation='blocked'; }
</script>
</body></html>`;

test('HTML preview preserves the workspace and attaches only actual rendered pixels when supported', async ({
  page,
}) => {
  test.setTimeout(120000);
  const project = randomUUID(),
    workspace = randomUUID();
  const user = {
    id: randomUUID(),
    email: 'preview@example.invalid',
    aud: 'authenticated',
    role: 'authenticated',
    app_metadata: {},
    user_metadata: { full_name: 'Preview developer' },
    created_at: new Date().toISOString(),
  };
  await page.setViewportSize({ width: 1536, height: 900 });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const contents = new Map([
    ['index.html', html],
    ['notes.md', '# Sprint notes\n'],
    ['package.json', '{"name":"sprint-studio"}'],
  ]);
  const files = Array.from(contents.keys()).map((name) => ({ id: name, name, type: 'file' }));
  let connections = 0,
    saves = 0,
    kills = 0,
    execs = 0;
  let failRead = false;
  let releaseRead!: () => void;
  const readGate = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  let releaseExec!: () => void;
  const execGate = new Promise<void>((resolve) => {
    releaseExec = resolve;
  });
  let agentImage: { mimeType: string; base64: string } | undefined;
  let agentRequests = 0;
  let releaseAgent!: () => void;
  const agentGate = new Promise<void>((resolve) => {
    releaseAgent = resolve;
  });
  const sharedDoc = new Y.Doc();
  await page.routeWebSocket(/\/room/, (socket) => {
    connections++;
    socket.onMessage((message) => {
      if (typeof message === 'string') return;
      const decoder = decoding.createDecoder(message);
      if (decoding.readVarUint(decoder) !== 0) return;
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, 0);
      sync.readSyncMessage(decoder, encoder, sharedDoc, socket);
      if (encoding.length(encoder) > 1) socket.send(Buffer.from(encoding.toUint8Array(encoder)));
    });
  });
  await page.route('**/*', async (route) => {
    const request = route.request(),
      url = new URL(request.url()),
      path = url.pathname;
    if (path.endsWith('/auth/v1/token'))
      return route.fulfill({
        json: {
          access_token: 'fixture-token',
          refresh_token: 'fixture-refresh',
          token_type: 'bearer',
          expires_in: 3600,
          user,
        },
      });
    if (path.endsWith('/auth/v1/user')) return route.fulfill({ json: user });
    if (path.endsWith('/api/v1/projects'))
      return route.fulfill({
        json: {
          projects: [
            { id: project, name: 'Sprint Studio', activeWorkspaceId: workspace, role: 'owner' },
          ],
        },
      });
    if (path.endsWith('/api/v1/projects/' + project))
      return route.fulfill({
        json: { project: { id: project }, role: 'owner', workspaces: [{ id: workspace }] },
      });
    const identity = { runtimeId: 'fixture-runtime', publicKey: 'A'.repeat(87) };
    const grant = 'controlled-fixture-grant';
    if (path === '/health')
      return route.fulfill({ json: { service: 'local-runtime', status: 'ok', version: '0.1.0' } });
    if (path.endsWith('/pairing/status'))
      return route.fulfill({
        json: { ...identity, paired: request.headers().authorization === 'Bearer ' + grant },
      });
    if (path.endsWith('/runtime/pairing'))
      return route.fulfill({
        json: {
          workspaceId: workspace,
          challengeId: '018d82aa-a302-7040-93ab-85393eff5e5c',
          code: '246810',
          expiresAt: Date.now() + 300000,
        },
      });
    if (path.endsWith('/pairing/verify'))
      return route.fulfill({
        json: {
          ok: true,
          token: grant,
          runtimeId: identity.runtimeId,
          expiresAt: Date.now() + 86400000,
        },
      });
    if (path.endsWith('/files')) return route.fulfill({ json: { ok: true, files } });
    if (path.endsWith('/files/content')) {
      const name = url.searchParams.get('path')!;
      if (request.method() === 'PUT') {
        saves++;
        contents.set(name, request.postDataJSON().content);
        return route.fulfill({ json: { ok: true } });
      }
      if (name === 'index.html') {
        await readGate;
        if (failRead)
          return route.fulfill({
            status: 503,
            json: { ok: false, error: 'Runtime could not read index.html.' },
          });
      }
      return route.fulfill({ json: { ok: true, content: contents.get(name) ?? '' } });
    }
    if (path.endsWith('/git/status'))
      return route.fulfill({ json: { status: { branch: 'main', modified: [] } } });
    if (path.endsWith('/agent/info'))
      return route.fulfill({ json: { ok: true, provider: 'Ollama', model: 'text-only-fixture' } });
    if (path.endsWith('/agent/tasks'))
      return route.fulfill({
        json:
          request.method() === 'POST'
            ? { taskId: 'fixture-task', runId: 'fixture-run' }
            : { tasks: [] },
      });
    if (path.endsWith('/agent/run')) {
      agentRequests++;
      agentImage = request.postDataJSON().image;
      await agentGate;
      return route.fulfill({ status: 400, body: 'The selected model does not support images.' });
    }
    if (path.endsWith('/exec')) {
      expect(request.headers().authorization).toBe('Bearer ' + grant);
      execs++;
      await execGate;
      return route.fulfill({
        contentType: 'application/x-ndjson',
        body:
          [
            JSON.stringify({
              stream: 'system',
              chunk: 'Started\n',
              executionId: 'fixture-execution',
            }),
            JSON.stringify({ stream: 'stdout', chunk: 'Preview terminal survived\n' }),
            JSON.stringify({ stream: 'exit', exitCode: 0 }),
          ].join('\n') + '\n',
      });
    }
    if (path.includes('/kill')) {
      kills++;
      return route.fulfill({ json: { ok: true } });
    }
    if (path.startsWith('/api/') || path === '/health')
      return route.fulfill({ status: 503, body: '' });
    return route.continue();
  });
  const shot = async (name: string) => {
    if (process.env.PREVIEW_SHOTS)
      await page.screenshot({ path: join(process.env.PREVIEW_SHOTS, 'task9-' + name + '.png') });
  };
  try {
    await page.goto('/');
    await page.locator('#email').fill(user.email);
    await page.locator('#password').fill('fixture-password');
    await page.getByRole('button', { name: 'Sign In', exact: true }).click();
    await page.getByRole('button', { name: 'Open workspace for Sprint Studio' }).click();
    const explorer = page.getByTestId('sidebar-panel');
    await expect(explorer.getByRole('button', { name: 'index.html', exact: true })).toBeVisible();
    await page.getByText('Successfully signed in!', { exact: true }).waitFor({ state: 'hidden' });
    const runtimeBadge = page.getByTestId('runtime-status-badge');
    await runtimeBadge.click();
    const runtimeDialog = page.getByTestId('runtime-connection-dialog');
    await runtimeDialog.getByRole('button', { name: 'Connect Runtime', exact: true }).click();
    await expect(runtimeBadge).toHaveAttribute('data-connection-state', 'connected');
    await runtimeDialog.getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('button', { name: 'Assistant', exact: true }).click();
    await explorer.getByRole('button', { name: 'index.html', exact: true }).click();
    const toggle = page.getByTestId('preview-button');
    await toggle.click();
    const preview = page.getByTestId('html-preview-pane');
    await expect(preview.getByText('Loading preview…', { exact: true }).first()).toBeVisible();
    await shot('loading');
    releaseRead();
    const frame = page.frameLocator('[data-testid="html-preview-iframe"]');
    await expect(frame.getByRole('heading', { name: 'Make progress.' })).toBeVisible();
    await expect(preview.getByText('HTML source loaded')).toBeVisible();
    await expect(frame.locator('body')).toHaveAttribute('data-isolation', 'blocked');
    await frame.getByRole('button', { name: 'Complete task' }).click();
    await expect(frame.getByText('3 of 6 tasks complete')).toBeVisible();
    await shot('desktop');
    if (process.env.PREVIEW_SHOTS)
      await page
        .getByTestId('html-preview-toolbar')
        .screenshot({ path: join(process.env.PREVIEW_SHOTS, 'task9-toolbar.png') });
    const resize = page.getByTestId('preview-resize-handle');
    const initialWidth = (await preview.boundingBox())!.width;
    await resize.focus();
    await page.keyboard.press('Shift+ArrowLeft');
    await expect
      .poll(async () => (await preview.boundingBox())!.width)
      .toBeGreaterThan(initialWidth);
    const keyboardWidth = (await preview.boundingBox())!.width;
    const handleBox = (await resize.boundingBox())!;
    await page.mouse.move(handleBox.x + 4, handleBox.y + 55);
    await page.mouse.down();
    await page.mouse.move(handleBox.x - 12, handleBox.y + 55);
    await page.mouse.up();
    await expect
      .poll(async () => (await preview.boundingBox())!.width)
      .toBeGreaterThan(keyboardWidth);
    const extendedWidth = (await preview.boundingBox())!.width;
    await expect
      .poll(async () =>
        page.evaluate(
          (key) => JSON.parse(localStorage.getItem(key) || '{}').previewWidth,
          'covibe.workspace-layout.v1.' + user.id
        )
      )
      .toBe(extendedWidth);
    await expect(frame.getByText('3 of 6 tasks complete')).toBeVisible();
    await preview.getByLabel('Preview viewport').selectOption('phone');
    await expect
      .poll(async () => (await page.getByTestId('html-preview-iframe').boundingBox())!.width)
      .toBe(390);
    await preview.getByLabel('Preview viewport').selectOption('fit');
    const popupPromise = page.context().waitForEvent('page');
    await preview.getByRole('button', { name: 'Open in New Tab' }).click();
    const popup = await popupPromise;
    await expect(
      popup.frameLocator('iframe').getByRole('heading', { name: 'Make progress.' })
    ).toBeVisible();
    await expect(popup.frameLocator('iframe').locator('body')).toHaveAttribute(
      'data-isolation',
      'blocked'
    );
    expect(await popup.evaluate(() => window.opener)).toBeNull();
    await popup.close();
    await page.bringToFront();

    await explorer.getByRole('button', { name: 'notes.md', exact: true }).click();
    const editor = page.locator('.monaco-editor .view-lines').first();
    await expect(editor).toContainText('Sprint notes');
    await editor.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('Keep this draft');
    await expect(page.getByTestId('active-editor-tab').getByLabel('Unsaved changes')).toBeVisible();
    await expect(preview.getByTestId('html-preview-badge')).toHaveText('index.html');
    const cursor = page.getByTestId('editor-cursor-position');
    const cursorBefore = await cursor.textContent();
    const connectedBefore = connections;
    await page.getByRole('button', { name: 'Terminal drawer', exact: true }).click();
    const command = page.getByTestId('terminal-command-input');
    await expect(command).toBeEnabled();
    await command.fill('node hello.js');
    await command.press('Enter');
    await expect.poll(() => execs).toBe(1);
    await preview.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(preview).toBeHidden();
    await toggle.click();
    await expect(preview).toBeVisible();
    await expect.poll(async () => (await preview.boundingBox())!.width).toBe(extendedWidth);
    await expect(frame.getByText('3 of 6 tasks complete')).toBeVisible();
    await expect(editor).toContainText('Keep this draft');
    await expect(cursor).toHaveText(cursorBefore!);
    expect(connections).toBe(connectedBefore);
    expect(kills).toBe(0);
    releaseExec();
    await expect(page.getByText('Preview terminal survived', { exact: false })).toBeVisible();
    await shot('reopened');
    await page.getByRole('button', { name: 'Terminal drawer', exact: true }).click();

    // Remove the source model so reload uses the runtime file endpoint.
    await page.getByRole('button', { name: 'Close Tab index.html', exact: true }).click();
    failRead = true;
    await preview.getByRole('button', { name: 'Refresh' }).click();
    await expect(preview.getByRole('alert')).toContainText('Runtime could not read index.html.');
    await expect(frame.getByText('3 of 6 tasks complete')).toBeVisible();
    await shot('error');
    failRead = false;
    await preview.getByRole('button', { name: 'Retry' }).click();
    await expect(frame.getByText('2 of 6 tasks complete')).toBeVisible();
    await expect(editor).toContainText('Keep this draft');
    expect(saves).toBe(0);

    await explorer.getByRole('button', { name: 'index.html', exact: true }).click();
    await expect(editor).toContainText(/doctype\s+html/i);
    await editor.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.insertText('<!-- unsaved HTML preview source -->');
    await expect(page.getByTestId('active-editor-tab').getByLabel('Unsaved changes')).toBeVisible();
    await preview.getByRole('button', { name: 'Refresh' }).click();
    await expect(page.getByTestId('html-preview-iframe')).toHaveAttribute(
      'srcdoc',
      /unsaved HTML preview source/
    );
    await page
      .getByTestId('editor-tab-bar')
      .getByRole('button', { name: 'notes.md', exact: true })
      .click();
    await expect(editor).toContainText('Keep this draft');
    expect(saves).toBe(0);

    if (nativeCapture) {
      await page.setViewportSize({ width: 1280, height: 720 });
      await page.evaluate((title) => {
        document.title = title;
      }, nativeCaptureTitle);
      await expect(page).toHaveTitle(nativeCaptureTitle);
      await page.bringToFront();
      await frame.getByRole('button', { name: 'Complete task' }).click();
      const snapshot = preview.getByRole('button', { name: 'Snapshot to AI' });
      const surface = (await page.locator('.preview-surface').boundingBox())!;
      await snapshot.click();
      const attachment = page.getByTestId('agent-attachment-badge');
      await expect(attachment).toBeVisible({ timeout: 25000 });
      await expect(attachment).toContainText('index.html');
      const thumbnail = page.getByTestId('agent-attachment-thumbnail');
      const image = await thumbnail.evaluate(async (node) => {
        const img = node as HTMLImageElement;
        await img.decode();
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(img, 0, 0);
        return {
          width: img.naturalWidth,
          height: img.naturalHeight,
          color: Array.from(ctx.getImageData(1, 1, 1, 1).data),
          data: img.src,
        };
      });
      await expect(page.getByTestId('agent-panel')).toContainText('Ollama (text-only-fixture)');
      await shot('attachment');
      expect(image.width / image.height).toBeCloseTo(surface.width / surface.height, 1);
      // Video capture can round RGB channels during color conversion.
      [237, 242, 248].forEach((channel, index) => {
        expect(Math.abs(image.color[index] - channel)).toBeLessThanOrEqual(3);
      });
      expect(image.color[3]).toBe(255);
      expect(image.width).toBeGreaterThan(100);
      expect(image.data).toMatch(/^data:image\/png;base64,/);
      await attachment.getByRole('button', { name: 'Remove attachment' }).click();
      await expect(attachment).toBeHidden();
      await snapshot.click();
      await expect(attachment).toBeVisible({ timeout: 25000 });
      await page.getByTestId('agent-panel').locator('textarea').fill('Explain this preview');
      await page.getByRole('button', { name: 'Send prompt' }).click();
      await expect.poll(() => agentImage?.mimeType).toBe('image/png');
      expect(agentImage!.base64.length).toBeGreaterThan(1000);
      await preview.getByRole('button', { name: 'Close', exact: true }).click();
      await toggle.click();
      await expect(preview).toBeVisible();
      await expect(
        page.getByTestId('agent-panel').getByRole('button', { name: 'Send prompt' })
      ).toBeDisabled();
      expect(agentRequests).toBe(1);
      releaseAgent();
      await expect(page.getByTestId('agent-panel')).toContainText(
        'The selected model does not support images.'
      );
      await page.getByRole('button', { name: 'Assistant', exact: true }).click();
    }

    await page.setViewportSize({ width: 1000, height: 800 });
    await expect(preview).toBeVisible();
    expect((await preview.boundingBox())!.width).toBeGreaterThanOrEqual(280);
    expect((await page.getByTestId('editor-pane').boundingBox())!.width).toBeGreaterThanOrEqual(
      300
    );
    await shot('narrow');
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(preview).toBeVisible();
    await expect(page.getByRole('button', { name: 'HTML preview', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      390
    );
    await shot('mobile');
    await preview.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(preview).toBeHidden();
    await expect(editor).toContainText('Keep this draft');
    await page.getByRole('button', { name: 'HTML preview', exact: true }).click();
    await expect(preview).toBeVisible();
    await expect(frame.getByRole('heading', { name: 'Make progress.' })).toBeVisible();
    expect(connections).toBe(connectedBefore);
    expect(kills).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    releaseRead();
    releaseExec();
    releaseAgent();
    sharedDoc.destroy();
  }
});
