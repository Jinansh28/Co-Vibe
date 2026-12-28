import { test, expect, type Page, type WebSocketRoute } from '@playwright/test';
import { randomUUID } from 'node:crypto';

/** Signs in to a site whose server, runtime and room are made up. Each test decides what fails. */
async function open(page: Page) {
  const [workspace, project] = [randomUUID(), randomUUID()];
  const user = {
    id: randomUUID(),
    email: 'developer@example.invalid',
    aud: 'authenticated',
    role: 'authenticated',
    app_metadata: {},
    user_metadata: {},
    created_at: new Date().toISOString(),
  };
  const server = {
    user,
    workspace,
    canSave: true,
    canSignOut: true,
    commands: 0,
    room: undefined as WebSocketRoute | undefined,
  };
  await page.routeWebSocket(/\/room/, (socket) => {
    server.room = socket;
    socket.onMessage(() => {});
    socket.send(Buffer.from([0, 1, 2, 0, 0]));
  });
  await page.route('**/*', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/auth/v1/token'))
      return route.fulfill({
        json: {
          access_token: 'test-token',
          refresh_token: 'test-refresh',
          token_type: 'bearer',
          expires_in: 3600,
          user,
        },
      });
    if (path.endsWith('/auth/v1/user')) return route.fulfill({ json: user });
    if (path.endsWith('/auth/v1/logout'))
      return server.canSignOut ? route.fulfill({ status: 204 }) : route.abort('failed');
    if (path.endsWith('/api/v1/projects'))
      return route.fulfill({
        json: {
          projects: [{ id: project, name: 'Studio', activeWorkspaceId: workspace, role: 'owner' }],
        },
      });
    if (path.endsWith('/api/v1/projects/' + project))
      return route.fulfill({
        json: { project: { id: project }, role: 'owner', workspaces: [{ id: workspace }] },
      });
    if (path.endsWith('/files'))
      return route.fulfill({
        json: { ok: true, files: [{ id: 'app.js', name: 'app.js', type: 'file' }] },
      });
    if (path.endsWith('/files/content'))
      return request.method() === 'GET'
        ? route.fulfill({ json: { ok: true, content: 'let count = 1;' } })
        : server.canSave
          ? route.fulfill({ json: { ok: true } })
          : route.fulfill({ status: 500, json: { ok: false, error: 'The disk is full' } });
    if (path.endsWith('/exec')) {
      server.commands++;
      return route.fulfill({ body: '{"stream":"exit","exitCode":0}\n' });
    }
    if (path.endsWith('/agent/tasks')) return route.fulfill({ json: { tasks: [] } });
    if (path.startsWith('/api/') || path === '/health')
      return route.fulfill({ status: 503, body: '' });
    return route.continue();
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.locator('#email').fill(user.email);
  await page.locator('#password').fill('fixture-password');
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await expect(page.getByTestId('projects-page')).toBeVisible();
  return server;
}

async function openFile(page: Page) {
  await page.getByRole('button', { name: 'Open workspace for Studio' }).click();
  await page.getByTestId('sidebar-panel').getByText('app.js', { exact: true }).click();
  const editor = page.locator('.monaco-editor .view-lines').first();
  await expect(editor).toContainText('count');
  return editor;
}

async function typeAtEnd(page: Page, text: string) {
  await page.locator('.monaco-editor .view-lines').first().click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(text);
}

test('nothing runs after a failed save (BUG-070)', async ({ page }) => {
  const server = await open(page);
  await openFile(page);
  server.canSave = false;
  await typeAtEnd(page, ' // new');
  await page.getByRole('button', { name: 'Run Project' }).click();
  await expect(page.getByText('could not be saved, so the file was not run')).toBeVisible();
  expect(server.commands).toBe(0);
  server.canSave = true;
  await page.getByRole('button', { name: 'Run Project' }).click();
  await expect.poll(() => server.commands).toBe(1);
});

test('unsaved text survives a full browser storage and a reload (BUG-067)', async ({ page }) => {
  const server = await open(page);
  await openFile(page);
  const history = 'co_vibe_agent_tasks_v2_other';
  await page.evaluate((key) => {
    for (let size = 1 << 22, part = 0; size >= 1;)
      try {
        localStorage.setItem(`${key}${part}`, 'x'.repeat(size));
        part++;
      } catch {
        size = size >> 1;
      }
  }, history);
  await typeAtEnd(page, ' // typed while nothing saves');
  // The room says that it could not save.
  server.room!.send(Buffer.from([64, 0]));
  const key = `covibe:unsaved:${server.user.id}:${server.workspace}`;
  await expect.poll(() => page.evaluate((name) => localStorage.getItem(name), key)).toBeTruthy();
  expect(await page.evaluate((name) => localStorage.getItem(`${name}0`), history)).toBeNull();

  page.on('dialog', (dialog) => void dialog.accept());
  await page.goto('/');
  // The room starts empty again, so only the copy in the browser has the text.
  await expect(await openFile(page)).toContainText('typed while nothing saves');
});

test('a failed sign-out says so, and the next one works (BUG-076)', async ({ page }) => {
  const server = await open(page);
  server.canSignOut = false;
  const signOut = async () => {
    const button = page.getByRole('button', { name: 'Sign Out' });
    if (!(await button.isVisible())) await page.getByLabel(/^Account for /).click();
    await button.click();
  };
  await signOut();
  await expect(page.getByText('Could not sign out')).toBeVisible();
  await expect(page.getByTestId('projects-page')).toBeVisible();
  server.canSignOut = true;
  await signOut();
  await expect(page.locator('#password')).toBeVisible();
});
