import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const webRequire = createRequire(join(process.cwd(), 'apps/web/package.json'));
const Y = webRequire('yjs') as {
  Doc: new () => { getText: (name: string) => { toString: () => string }; destroy: () => void };
};
const sync = webRequire('y-protocols/sync');
const protocolRequire = createRequire(webRequire.resolve('y-protocols/sync'));
const decoding = protocolRequire('lib0/decoding');
const encoding = protocolRequire('lib0/encoding');

test('editor preserves model edits, validates saves, opens files and dispatches selection context', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const browserErrors: string[] = [];
  page.on('pageerror', (error) => browserErrors.push(error.message));
  const project = randomUUID(),
    workspace = randomUUID();
  const user = {
    id: randomUUID(),
    email: 'developer@example.invalid',
    aud: 'authenticated',
    role: 'authenticated',
    app_metadata: {},
    user_metadata: {},
    created_at: new Date().toISOString(),
  };
  const first = 'src/features/editor/editorConfig.ts',
    second = 'src/features/editor/useEditorStore.ts';
  const contents = new Map([
    [first, readFileSync('apps/web/src/features/editor/editorConfig.ts', 'utf8')],
    [second, readFileSync('apps/web/src/features/editor/useEditorStore.ts', 'utf8')],
    ['README.md', readFileSync('README.md', 'utf8')],
    ['package.json', readFileSync('apps/web/package.json', 'utf8')],
  ]);
  const files = [
    {
      id: 'src',
      name: 'src',
      type: 'folder',
      children: [
        {
          id: 'src/features',
          name: 'features',
          type: 'folder',
          children: [
            {
              id: 'src/features/editor',
              name: 'editor',
              type: 'folder',
              children: [
                { id: first, name: 'editorConfig.ts', type: 'file' },
                { id: second, name: 'useEditorStore.ts', type: 'file' },
              ],
            },
          ],
        },
      ],
    },
    { id: 'README.md', name: 'README.md', type: 'file' },
    { id: 'package.json', name: 'package.json', type: 'file' },
  ];
  let socketCount = 0,
    reads = 0,
    saves = 0,
    failSave = false;
  let aiPrompt = '';
  const sharedDoc = new Y.Doc();
  await page.routeWebSocket(/\/room/, (socket) => {
    socketCount++;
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
            { id: project, name: 'Co-Vibe Web', activeWorkspaceId: workspace, role: 'owner' },
          ],
        },
      });
    if (path.endsWith('/api/v1/projects/' + project))
      return route.fulfill({
        json: { project: { id: project }, role: 'owner', workspaces: [{ id: workspace }] },
      });
    if (path.endsWith('/files')) {
      reads++;
      return route.fulfill({ json: { ok: true, files } });
    }
    if (path.endsWith('/files/content')) {
      const name = url.searchParams.get('path')!;
      if (request.method() === 'PUT') {
        saves++;
        if (failSave) return route.fulfill({ status: 503, json: { ok: false, error: 'offline' } });
        contents.set(name, request.postDataJSON().content);
        return route.fulfill({ json: { ok: true } });
      }
      return route.fulfill({ json: { ok: true, content: contents.get(name) ?? '' } });
    }
    if (path.endsWith('/status'))
      return route.fulfill({ json: { status: { branch: 'main', modified: [] } } });
    if (path.endsWith('/agent/run')) {
      aiPrompt = request.postDataJSON().prompt;
      return route.fulfill({ body: '' });
    }
    if (path.endsWith('/agent/tasks'))
      return route.fulfill({
        json:
          request.method() === 'POST'
            ? { taskId: 'fixture-task', runId: 'fixture-run' }
            : { tasks: [] },
      });
    if (path.startsWith('/api/') || path === '/health')
      return route.fulfill({ status: 503, body: '' });
    return route.continue();
  });
  const shot = async (name: string) => {
    if (process.env.EDITOR_SHOTS)
      await page.screenshot({ path: join(process.env.EDITOR_SHOTS, 'task5-' + name + '.png') });
  };
  await page.goto('/');
  await page.locator('#email').fill(user.email);
  await page.locator('#password').fill('fixture-password');
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await page.getByRole('button', { name: 'Open workspace for Co-Vibe Web' }).click();
  const explorer = page.getByTestId('sidebar-panel');
  await expect(explorer.getByText('src', { exact: true })).toBeVisible();
  await page.getByText('Successfully signed in!', { exact: true }).waitFor({ state: 'hidden' });
  await shot('empty');
  await page.getByRole('button', { name: 'File explorer', exact: true }).click(); // close
  await page.getByRole('button', { name: 'Open File', exact: true }).click();
  for (const folder of ['src', 'features', 'editor'])
    await explorer.getByRole('button', { name: folder, exact: true }).click();
  await explorer.getByRole('button', { name: 'editorConfig.ts', exact: true }).click();
  const editor = page.locator('.monaco-editor .view-lines').first();
  await expect(editor).toContainText('EditorSettings');
  await expect(
    explorer.getByRole('button', { name: 'editorConfig.ts', exact: true })
  ).toHaveAttribute('aria-current', 'true');
  await shot('explorer');
  await editor.click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.type('// Local editor preferences');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('active-editor-tab').getByLabel('Unsaved changes')).toBeVisible();
  await explorer.getByRole('button', { name: 'useEditorStore.ts', exact: true }).click();
  await expect(editor).toContainText('CursorNavigationTarget');
  await page
    .getByTestId('editor-tab-bar')
    .getByRole('button', { name: 'editorConfig.ts', exact: true })
    .click();
  await expect(editor).toContainText('Local editor preferences');
  await expect
    .poll(() => sharedDoc.getText(first).toString())
    .toContain('Local editor preferences');
  expect(sharedDoc.getText(second).toString()).toContain('CursorNavigationTarget');
  expect(sharedDoc.getText(second).toString()).not.toContain('Local editor preferences');
  await shot('tabs');
  const before = reads;
  await page.keyboard.press('Control+p');
  const query = page.getByRole('combobox', { name: 'Search files' });
  await expect(query).toBeFocused();
  await query.fill('useEditorStore');
  await expect(page.getByRole('option').first()).toHaveAttribute('data-filepath', second);
  await shot('quick-open');
  await query.fill('not_a_real_file');
  await expect(page.getByText('No matching files found')).toBeVisible();
  await query.fill('useEditorStore');
  await page.keyboard.press('Enter');
  await expect(editor).toContainText('CursorNavigationTarget');
  expect(reads).toBe(before);
  await page.keyboard.press('Control+p');
  await page.keyboard.press('Escape');
  await expect(query).toBeHidden();
  await page
    .getByTestId('editor-tab-bar')
    .getByRole('button', { name: 'editorConfig.ts', exact: true })
    .click();
  await editor.click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.press('Shift+End');
  await expect(page.getByTestId('inline-action-bubble')).toBeVisible();
  await shot('inline-ai');
  await page.getByTestId('quick-action-explain').click();
  await expect.poll(() => aiPrompt).toContain('Local editor preferences');
  await expect.poll(() => aiPrompt).toContain(first);
  await expect(page.getByTestId('inline-action-bubble')).toBeHidden();
  await page.getByRole('button', { name: 'Close Tab ' + first, exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Unsaved changes' })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(editor).toContainText('Local editor preferences');
  failSave = true;
  await editor.click();
  await page.keyboard.press('Control+s');
  await expect(
    page.getByRole('alert').filter({ hasText: 'Could not save this file' })
  ).toBeVisible();
  await expect(page.getByTestId('active-editor-tab').getByLabel('Unsaved changes')).toBeVisible();
  failSave = false;
  await page.keyboard.press('Control+s');
  await expect(page.getByTestId('active-editor-tab').getByLabel('Unsaved changes')).toHaveCount(0);
  expect(contents.get(first)).toContain('Local editor preferences');
  expect(saves).toBe(2);
  for (const width of [1024, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(editor).toContainText('Local editor preferences');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true
    );
    if (width === 1024) await shot('narrow');
    if (width === 390) await shot('mobile');
  }
  await page.getByRole('button', { name: 'File explorer', exact: true }).click();
  await expect(
    explorer.getByRole('button', { name: 'editorConfig.ts', exact: true })
  ).toHaveAttribute('aria-current', 'true');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+p');
  await expect(query).toBeFocused();
  const bounds = await page.getByTestId('quick-open-modal').boundingBox();
  expect(bounds!.width).toBeLessThanOrEqual(320);
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('button', { name: 'Close Tab ' + second, exact: true }).click();
  await expect(
    page
      .getByTestId('editor-tab-bar')
      .getByRole('button', { name: 'useEditorStore.ts', exact: true })
  ).toHaveCount(0);
  await page.getByRole('button', { name: 'Close Tab ' + first, exact: true }).click();
  await expect(page.getByTestId('empty-editor-state')).toBeVisible();
  await explorer.getByRole('button', { name: 'editorConfig.ts', exact: true }).click();
  await expect(editor).toContainText('Local editor preferences');
  expect(socketCount).toBe(1);
  expect(browserErrors).toEqual([]);
  sharedDoc.destroy();
});
