import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

test('workspace panels preserve the editor, room and running assistant across breakpoints', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const workspace = randomUUID(),
    project = randomUUID();
  const user = {
    id: randomUUID(),
    email: 'developer@example.invalid',
    aud: 'authenticated',
    role: 'authenticated',
    app_metadata: {},
    user_metadata: {},
    created_at: new Date().toISOString(),
  };
  let roomCount = 0;
  await page.routeWebSocket(/\/room/, (socket) => {
    roomCount++;
    socket.onMessage(() => {});
    socket.send(Buffer.from([0, 1, 2, 0, 0]));
  });
  const code = [
    'export interface Workspace {',
    '  name: string;',
    '  collaborators: string[];',
    '}',
    '',
    'export function createWorkspace(name: string): Workspace {',
    '  return { name, collaborators: [] };',
    '}',
  ].join('\n');
  let finishTask!: () => void;
  const running = new Promise<void>((resolve) => {
    finishTask = resolve;
  });
  const files = ['workspace.ts', 'README.md', 'package.json'].map((name) => ({
    id: name,
    name,
    type: 'file',
  }));
  await page.route('**/*', async (route) => {
    const req = route.request(),
      path = new URL(req.url()).pathname;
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
    if (path.endsWith('/api/v1/projects'))
      return route.fulfill({
        json: {
          projects: [
            { id: project, name: 'Studio workspace', activeWorkspaceId: workspace, role: 'owner' },
          ],
        },
      });
    if (path.endsWith('/api/v1/projects/' + project))
      return route.fulfill({
        json: { project: { id: project }, role: 'owner', workspaces: [{ id: workspace }] },
      });
    if (path.endsWith('/files')) return route.fulfill({ json: { ok: true, files } });
    if (path.endsWith('/files/content'))
      return route.fulfill({ json: { ok: true, content: code } });
    if (path.endsWith('/status'))
      return route.fulfill({ json: { status: { branch: 'main', modified: [] } } });
    if (path.endsWith('/agent/run')) {
      await running;
      return route.fulfill({ body: '' });
    }
    if (path.endsWith('/agent/tasks'))
      return route.fulfill({
        json:
          req.method() === 'POST'
            ? { taskId: 'fixture-task', runId: 'fixture-run' }
            : { tasks: [] },
      });
    if (path.startsWith('/api/') || path === '/health')
      return route.fulfill({ status: 503, body: '' });
    return route.continue();
  });
  await page.goto('/');
  await page.locator('#email').fill(user.email);
  await page.locator('#password').fill('fixture-password');
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await page.getByRole('button', { name: 'Open workspace for Studio workspace' }).click();
  const side = page.getByTestId('sidebar-panel'),
    agent = page.getByTestId('agent-panel'),
    drawer = page.getByTestId('terminal-panel');
  await expect(side).toBeVisible();
  await expect(agent).toBeVisible();
  await expect(drawer).toBeHidden();
  await side.getByText('workspace.ts', { exact: true }).click();
  const editor = page.locator('.monaco-editor .view-lines').first();
  await expect(editor).toContainText('createWorkspace');
  await editor.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('// unsaved');
  await page.keyboard.press('Shift+Home');
  const cursor = await page.getByTestId('editor-cursor-position').innerText();
  const prompt = agent.locator('textarea');
  await prompt.fill('Summarize this file');
  const capture = async (name: string) => {
    if (process.env.WORKSPACE_SHOTS)
      await page.screenshot({ path: join(process.env.WORKSPACE_SHOTS, name + '.png') });
  };
  await capture('workspace-desktop');
  await agent.getByRole('button', { name: 'Send prompt', exact: true }).click();
  await expect(agent.getByRole('button', { name: 'Send prompt' })).toHaveText('Running...');
  for (const width of [1280, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(editor).toContainText('unsaved');
    if (width < 1200) await expect(agent).toBeHidden();
    if (width < 900) await expect(side).toBeHidden();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true
    );
    if (width === 1024) await capture('workspace-narrow');
    if (width === 390) await capture('workspace-mobile');
  }
  await page.getByRole('button', { name: 'Assistant', exact: true }).click();
  await expect(agent.getByRole('button', { name: 'Send prompt' })).toHaveText('Running...');
  expect(roomCount).toBe(1);
  await page.getByRole('button', { name: 'Terminal drawer', exact: true }).click();
  await expect(drawer).toBeVisible();
  await expect(agent).toBeHidden();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(drawer).toBeHidden();
  await expect(page.getByTestId('editor-cursor-position')).toHaveText(cursor);
  await expect(page.locator('.monaco-editor .selected-text').first()).toBeVisible();
  await expect(editor).toContainText('unsaved');
  finishTask();
});
