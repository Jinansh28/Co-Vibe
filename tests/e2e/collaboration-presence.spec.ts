import { test, expect, type Page, type WebSocketRoute } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const webRequire = createRequire(join(process.cwd(), 'apps/web/package.json'));
const Y = webRequire('yjs');
const sync = webRequire('y-protocols/sync');
const protocolRequire = createRequire(webRequire.resolve('y-protocols/sync'));
const decoding = protocolRequire('lib0/decoding');
const encoding = protocolRequire('lib0/encoding');

test('two browser clients synchronize real Yjs presence, selections, tabs and viewer access', async ({
  browser,
  baseURL,
}) => {
  const project = randomUUID(),
    workspace = randomUUID();
  const first = 'src/App.ts',
    second = 'src/other.ts';
  const code = 'export const greeting = "Hello team";\nexport const count = 3;\n';
  const files = [
    {
      id: 'src',
      name: 'src',
      type: 'folder',
      children: [
        { id: first, name: 'App.ts', type: 'file' },
        { id: second, name: 'other.ts', type: 'file' },
      ],
    },
  ];
  const room = new Y.Doc();
  // Controlled local relay mirrors WorkspaceRoom's sync and awareness contract.
  const sockets = new Map<WebSocketRoute, string>();
  const socketCounts = new Map<string, number>();
  const roles = new Map<string, 'owner' | 'viewer'>();
  const errors: string[] = [];
  const writes: string[] = [];
  const contexts = await Promise.all([
    browser.newContext({ baseURL, viewport: { width: 1440, height: 900 } }),
    browser.newContext({ baseURL, viewport: { width: 1440, height: 900 } }),
  ]);
  const [ada, grace] = await Promise.all(contexts.map((context) => context.newPage()));
  async function configure(page: Page, name: string, role: 'owner' | 'viewer') {
    roles.set(name, role);
    const user = {
      id: randomUUID(),
      email: name.toLowerCase() + '@example.invalid',
      aud: 'authenticated',
      role: 'authenticated',
      app_metadata: {},
      user_metadata: { full_name: name },
      created_at: new Date().toISOString(),
    };
    page.on('pageerror', (error) => errors.push(error.message));
    await page.routeWebSocket(/\/room/, (socket) => {
      sockets.set(socket, name);
      socketCounts.set(name, (socketCounts.get(name) || 0) + 1);
      const broadcast = (data: Buffer) => {
        for (const client of sockets.keys()) if (client !== socket) client.send(data);
      };
      const step = encoding.createEncoder();
      encoding.writeVarUint(step, 0);
      sync.writeSyncStep1(step, room);
      socket.onMessage((raw) => {
        if (typeof raw === 'string') return;
        const decoder = decoding.createDecoder(raw),
          kind = decoding.readVarUint(decoder);
        if (kind === 1) {
          broadcast(raw);
          return;
        }
        if (kind !== 0) return;
        const message = decoding.readVarUint(decoder);
        if (message === sync.messageYjsSyncStep1) {
          const response = encoding.createEncoder();
          encoding.writeVarUint(response, 0);
          sync.readSyncStep1(decoder, response, room);
          socket.send(Buffer.from(encoding.toUint8Array(response)));
        } else if (
          roles.get(name) !== 'viewer' &&
          (message === sync.messageYjsSyncStep2 || message === sync.messageYjsUpdate)
        ) {
          sync.readSyncStep2(decoder, room, null);
          broadcast(raw);
        }
      });
      socket.onClose(() => {
        sockets.delete(socket);
      });
      socket.send(Buffer.from(encoding.toUint8Array(step)));
    });
    await page.route('**/*', async (route) => {
      const request = route.request(),
        url = new URL(request.url()),
        path = url.pathname;
      if (path.endsWith('/auth/v1/token'))
        return route.fulfill({
          json: {
            access_token: name + '-fixture',
            refresh_token: 'fixture-refresh',
            token_type: 'bearer',
            expires_in: 3600,
            user,
          },
        });
      if (path.endsWith('/auth/v1/user')) return route.fulfill({ json: user });
      if (path.endsWith('/api/v1/projects/' + project))
        return route.fulfill({
          json: {
            project: { id: project },
            role: roles.get(name),
            workspaces: [{ id: workspace }],
          },
        });
      if (path.endsWith('/api/v1/projects'))
        return route.fulfill({
          json: {
            projects: [
              { id: project, name: 'Collaboration Studio', activeWorkspaceId: workspace, role },
            ],
          },
        });
      if (path.endsWith('/status'))
        return route.fulfill({ json: { status: { branch: 'main', modified: [] } } });
      if (path.endsWith('/files')) return route.fulfill({ json: { ok: true, files } });
      if (path.endsWith('/files/content')) {
        if (request.method() === 'PUT') {
          writes.push(name);
          return route.fulfill({ json: { ok: true } });
        }
        return route.fulfill({
          json: {
            ok: true,
            content: url.searchParams.get('path') === first ? code : 'export const other = true;',
          },
        });
      }
      if (path.endsWith('/agent/run') || path.endsWith('/exec')) {
        writes.push(name);
        return route.fulfill({ status: 403, body: '' });
      }
      if (path.startsWith('/api/') || path === '/health')
        return route.fulfill({ status: 503, body: '' });
      return route.continue();
    });
    await page.goto('/');
    await page.locator('#email').fill(user.email);
    await page.locator('#password').fill('fixture-password');
    await page.getByRole('button', { name: 'Sign In', exact: true }).click();
    await page.getByRole('button', { name: 'Open workspace for Collaboration Studio' }).click();
    await expect(
      page.getByTestId('editor-pane').getByText('Synchronized', { exact: true })
    ).toBeVisible();
  }
  async function openFile(page: Page, name: string) {
    const tree = page.getByTestId('sidebar-panel');
    await expect(tree.getByRole('button', { name: 'src', exact: true })).toBeVisible();
    if (
      (await tree
        .getByRole('button', { name: 'src', exact: true })
        .getAttribute('aria-expanded')) === 'false'
    )
      await tree.getByRole('button', { name: 'src', exact: true }).click();
    await tree.getByRole('button', { name, exact: true }).click();
  }
  async function screenshot(page: Page, name: string) {
    if (process.env.PRESENCE_SHOTS)
      await page.screenshot({ path: join(process.env.PRESENCE_SHOTS, 'task7-' + name + '.png') });
  }
  const count = (page: Page, n: number) =>
    page.getByRole('button', { name: 'View active collaborators, ' + n + ' connected' });
  try {
    await configure(ada, 'Ada', 'owner');
    await openFile(ada, 'App.ts');
    await expect(ada.locator('.monaco-editor .view-lines').first()).toContainText('Hello team');
    await expect.poll(() => room.getText(first).toString()).toBe(code);
    await openFile(ada, 'other.ts');
    await expect.poll(() => room.getText(second).toString()).toContain('other = true');
    await ada
      .getByTestId('editor-tab-bar')
      .getByRole('button', { name: 'App.ts', exact: true })
      .click();
    await configure(grace, 'Grace', 'viewer');
    await grace.getByText('Successfully signed in!', { exact: true }).waitFor({ state: 'hidden' });
    await openFile(grace, 'App.ts');
    await expect(grace.locator('.monaco-editor .view-lines').first()).toContainText('Hello team');
    await expect(grace.getByRole('button', { name: 'Run Project' })).toBeDisabled();
    await expect(grace.getByRole('button', { name: 'Run Tests' })).toBeDisabled();
    await expect(grace.getByRole('button', { name: 'New File', exact: true })).toHaveCount(0);
    await expect(grace.getByText('Read-only', { exact: true }).first()).toBeVisible();
    await ada.locator('.monaco-editor .view-lines').first().click();
    await ada.keyboard.press('Control+Home');
    await ada.keyboard.press('Shift+ArrowRight');
    await ada.keyboard.press('Shift+ArrowRight');
    await expect(grace.locator('.cv-remote-label', { hasText: 'Ada' })).toBeVisible();
    await expect(grace.locator('.cv-remote-selection').first()).toBeVisible();
    await expect(count(ada, 2)).toBeVisible();
    await expect(count(grace, 2)).toBeVisible();
    await count(grace, 2).click();
    const panel = grace.getByRole('region', { name: 'Collaboration presence' });
    await expect(panel.getByText('Ada', { exact: true })).toBeVisible();
    await expect(panel.getByText('Owner*')).toBeVisible();
    await expect(panel.getByText('Viewer', { exact: true })).toBeVisible();
    await expect(panel.getByText('Viewing src/App.ts')).toHaveCount(2);
    const avatarColors = await panel
      .locator('.cv-avatar')
      .evaluateAll((items) =>
        items.map((item) =>
          Array.from(item.classList).find((name) => name.startsWith('cv-remote-'))
        )
      );
    expect(new Set(avatarColors).size).toBe(2);
    await grace.getByText('Successfully signed in!', { exact: true }).waitFor({ state: 'hidden' });

    await screenshot(grace, 'desktop-viewer');
    await grace.setViewportSize({ width: 390, height: 844 });
    if (!(await panel.isVisible()))
      await grace.getByRole('button', { name: 'Collaborators', exact: true }).click();
    await expect(panel).toBeVisible();
    expect(await grace.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      390
    );
    await expect(count(grace, 2)).toBeInViewport();
    await screenshot(grace, 'mobile-presence');
    await grace.setViewportSize({ width: 1440, height: 900 });
    await grace.getByRole('button', { name: 'File explorer', exact: true }).click();
    await openFile(grace, 'other.ts');
    await expect(grace.locator('.cv-remote-label', { hasText: 'Ada' })).toHaveCount(0);
    await grace
      .getByTestId('editor-tab-bar')
      .getByRole('button', { name: 'App.ts', exact: true })
      .click();
    await expect(grace.locator('.cv-remote-label', { hasText: 'Ada' })).toBeVisible();
    await count(ada, 2).click();
    await screenshot(ada, 'desktop-collaborators');
    await grace.locator('.monaco-editor .view-lines').first().click();
    await grace.keyboard.press('Control+Home');
    await grace.keyboard.insertText('FORBIDDEN');
    // On line 1 the tab bar must not cover or cut off the refusal (BUG-057).
    const refusal = grace.locator('.monaco-editor-overlaymessage .message');
    await expect(refusal).toHaveText('Cannot edit in read-only editor');
    await screenshot(grace, 'desktop-refused-edit');
    const uncovered = await refusal.evaluate((element) => {
      const box = element.getBoundingClientRect();
      return [box.top + 2, box.bottom - 2].map((y) =>
        element.contains(document.elementFromPoint(box.left + box.width / 2, y))
      );
    });
    expect(uncovered).toEqual([true, true]);
    await expect(grace.locator('.monaco-editor .view-lines').first()).not.toContainText(
      'FORBIDDEN'
    );
    expect(room.getText(first).toString()).toBe(code);
    await grace.keyboard.press('ArrowRight');
    await grace.keyboard.press('ArrowRight');
    await expect(grace.getByTestId('editor-cursor-position')).toHaveText('Ln 1, Col 3');
    await ada.locator('.monaco-editor .view-lines').first().click();
    await ada.keyboard.press('Control+End');
    await ada.keyboard.insertText('// live update');
    await expect(grace.locator('.monaco-editor .view-lines').first()).toContainText(
      '// live update'
    );
    await expect.poll(() => room.getText(first).toString()).toContain('// live update');
    await expect(grace.getByTestId('editor-cursor-position')).toHaveText('Ln 1, Col 3');

    expect(socketCounts.get('Ada')).toBe(1);
    expect(socketCounts.get('Grace')).toBe(1);
    await grace.evaluate(() => window.dispatchEvent(new Event('offline')));
    await expect(count(grace, 0)).toBeVisible();
    await expect(count(ada, 1)).toBeVisible();
    await grace.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(count(grace, 2)).toBeVisible();
    await expect(count(ada, 2)).toBeVisible();
    expect(socketCounts.get('Grace')).toBe(2);
    await expect(grace.locator('.monaco-editor .view-lines').first()).toContainText(
      '// live update'
    );
    const graceSocket = [...sockets].find(([, name]) => name === 'Grace')?.[0];
    graceSocket?.close({ code: 4403, reason: 'fixture connection failure' });
    await expect(grace.getByTestId('editor-pane').getByText('Connection failed')).toBeVisible();
    await grace.getByRole('button', { name: 'Retry collaboration' }).first().click();
    await expect(count(grace, 2)).toBeVisible();
    expect(socketCounts.get('Grace')).toBe(3);
    await expect(grace.locator('.monaco-editor .view-lines').first()).toContainText(
      '// live update'
    );
    // A downgrade closes the open socket. The page then reads the new role and rejoins to match.
    await expect(ada.getByText('Read-only', { exact: true })).toHaveCount(0);
    roles.set('Ada', 'viewer');
    [...sockets]
      .find(([, name]) => name === 'Ada')?.[0]
      .close({ code: 4403, reason: 'Workspace is read-only' });
    await expect(ada.getByText('Read-only', { exact: true }).first()).toBeVisible();
    await expect(count(ada, 2)).toBeVisible();
    expect(socketCounts.get('Ada')).toBe(2);
    await expect(ada.locator('.monaco-editor .view-lines').first()).toContainText('// live update');

    ada.once('dialog', (dialog) => dialog.accept());
    await ada.getByRole('button', { name: 'Back to Projects' }).click();
    // The closed socket could not say goodbye, so Yjs expires its presence after 30 seconds.
    await expect(count(grace, 1)).toBeVisible({ timeout: 40_000 });
    await expect(grace.locator('.cv-remote-label', { hasText: 'Ada' })).toHaveCount(0);
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
    room.destroy();
  }
});
