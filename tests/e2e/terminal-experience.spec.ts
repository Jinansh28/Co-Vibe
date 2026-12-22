import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { createPairingServer } from '../../apps/runtime/src/server/pairingServer.js';
import { TokenManager } from '../../apps/runtime/src/auth/tokenManager.js';
import { DockerManager } from '../../apps/runtime/src/docker/DockerManager.js';
import { ProcessManager } from '../../apps/runtime/src/process/ProcessManager.js';

test('terminal, tests and problems use real local runtime streams and preserve a running process', async ({
  page,
  baseURL,
}) => {
  test.skip(
    process.env.COVIBE_LIVE_TERMINAL !== '1',
    'Local Docker sandbox verification is opt-in.'
  );
  test.setTimeout(120000);
  const workspace = randomUUID(),
    project = randomUUID(),
    challengeId = '018d82aa-a302-7040-93ab-85393eff5e5c';
  const tempRoot = await mkdtemp(join(tmpdir(), 'covibe-task8-'));
  const root = join(tempRoot, '.workspaces', workspace);
  const env = {
    BASE_WORKSPACE_ROOT: process.env.BASE_WORKSPACE_ROOT,
    SANDBOX_DOCKER_IMAGE: process.env.SANDBOX_DOCKER_IMAGE,
    RUNTIME_ALLOWED_ORIGINS: process.env.RUNTIME_ALLOWED_ORIGINS,
  };
  process.env.BASE_WORKSPACE_ROOT = tempRoot;
  process.env.SANDBOX_DOCKER_IMAGE = process.env.SANDBOX_DOCKER_IMAGE || 'co-vibe-sandbox:latest';
  process.env.RUNTIME_ALLOWED_ORIGINS = new URL(baseURL!).origin;
  const tokens = new TokenManager(),
    identity = tokens.getIdentity();
  const docker = new DockerManager();
  const manager = new ProcessManager(docker);
  const server = createPairingServer(tokens, {
    dockerManager: docker,
    processManager: manager,
    approvePairing: async (request) => {
      if (request.workspaceId !== workspace || request.challengeId !== challengeId) return null;
      const iat = Math.floor(Date.now() / 1000);
      return {
        grant: {
          workspaceId: workspace,
          userId: 'fixture-account',
          sub: identity.runtimeId,
          iat,
          exp: iat + 300,
          role: 'runtime',
          iss: 'co-vibe-worker',
          aud: 'co-vibe-runtime-bridge',
        },
        checkAccess: async () => 'allowed',
      };
    },
  });
  let containerId: string | undefined;
  const user = {
    id: randomUUID(),
    email: 'terminal@example.invalid',
    aud: 'authenticated',
    role: 'authenticated',
    app_metadata: {},
    user_metadata: { full_name: 'Terminal developer' },
    created_at: new Date().toISOString(),
  };
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const fixtureTest = (failure: boolean) =>
    [
      "import test from 'node:test';",
      "import assert from 'node:assert/strict';",
      "test('addition passes',()=>assert.equal(1+1,2));",
      "test('second assertion',()=>assert.equal(1," + (failure ? '2' : '1') + '));',
    ].join('\n');
  async function shot(name: string) {
    if (process.env.TERMINAL_SHOTS)
      await page.screenshot({ path: join(process.env.TERMINAL_SHOTS, 'task8-' + name + '.png') });
  }
  try {
    await mkdir(root, { recursive: true });
    await writeFile(
      join(root, 'package.json'),
      JSON.stringify({
        name: 'co-vibe-terminal-fixture',
        type: 'module',
        scripts: { test: 'node --test' },
      })
    );
    await writeFile(
      join(root, 'interactive.js'),
      [
        "import {createInterface} from 'node:readline';",
        "console.log('Interactive process ready');",
        'const input=createInterface({input:process.stdin});',
        "input.on('line',line=>{if(line==='exit'){input.close();process.stdout.write('Received '+line+String.fromCharCode(10),()=>process.exit(0));}else console.log('Received '+line);});",
      ].join('\n')
    );
    await writeFile(
      join(root, 'index.html'),
      '<!doctype html><title>Runtime Preview</title><h1>Runtime HTML source</h1><button onclick="this.textContent=\'Preview interacted\'">Interact</button>'
    );
    await writeFile(join(root, 'math.test.js'), fixtureTest(true));
    await writeFile(
      join(root, 'broken.ts'),
      "const answer: number = 'wrong';\nexport { answer };\n"
    );
    containerId = await docker.ensureWorkspaceContainer(workspace, root);
    await new Promise<void>((res, rej) => {
      server.once('error', rej);
      server.listen(7890, '127.0.0.1', () => res());
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.routeWebSocket(/\/room/, (socket) => {
      socket.onMessage(() => {});
      socket.send(Buffer.from([0, 1, 2, 0, 0]));
    });
    await page.route('**/*', async (route) => {
      const request = route.request(),
        url = new URL(request.url()),
        path = url.pathname;
      if (url.port === '7890' && ['localhost', '127.0.0.1'].includes(url.hostname))
        return route.continue();
      if (path.endsWith('/auth/v1/token'))
        return route.fulfill({
          json: {
            access_token: 'fixture-user-token',
            refresh_token: 'fixture-refresh',
            token_type: 'bearer',
            expires_in: 3600,
            user,
          },
        });
      if (path.endsWith('/auth/v1/user')) return route.fulfill({ json: user });
      if (path === '/api/v1/projects/' + project)
        return route.fulfill({
          json: { project: { id: project }, role: 'owner', workspaces: [{ id: workspace }] },
        });
      if (path === '/api/v1/projects')
        return route.fulfill({
          json: {
            projects: [
              { id: project, name: 'Terminal Studio', activeWorkspaceId: workspace, role: 'owner' },
            ],
          },
        });
      if (path.endsWith('/runtime/pairing'))
        return route.fulfill({
          json: {
            workspaceId: workspace,
            challengeId,
            code: '246810',
            expiresAt: Date.now() + 300000,
          },
        });
      if (path.endsWith('/status'))
        return route.fulfill({ json: { status: { branch: 'main', modified: [] } } });
      if (path.startsWith('/api/')) return route.fulfill({ status: 503, body: '' });
      return route.continue();
    });
    await page.goto('/');
    await page.locator('#email').fill(user.email);
    await page.locator('#password').fill('fixture-password');
    await page.getByRole('button', { name: 'Sign In', exact: true }).click();
    await page.getByRole('button', { name: 'Open workspace for Terminal Studio' }).click();
    await page.getByText('Successfully signed in!', { exact: true }).waitFor({ state: 'hidden' });
    const drawer = page.getByTestId('terminal-panel');
    const badge = page.getByTestId('runtime-status-badge');
    const dialog = page.getByTestId('runtime-connection-dialog');
    await expect(drawer).toBeHidden();
    await badge.click();
    await dialog.getByRole('button', { name: 'Connect Runtime', exact: true }).click();
    await expect(badge).toHaveAttribute('data-connection-state', 'connected');
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('button', { name: 'Terminal drawer', exact: true }).click();
    await expect(drawer).toBeVisible();
    const run = async (command: string) => {
      const input = drawer.getByTestId('terminal-command-input');
      await input.fill(command);
      await input.press('Enter');
    };
    await run('node interactive.js');
    await expect(drawer.getByText('Interactive process ready', { exact: false })).toBeVisible();
    const original = drawer.getByTestId('session-tab-default');
    await expect(original).toContainText('Running');
    const explorer = page.getByTestId('sidebar-panel');
    await explorer.getByRole('button', { name: 'index.html', exact: true }).click();
    await page.getByTestId('preview-button').click();
    const preview = page.getByTestId('html-preview-pane');
    const iframe = page.frameLocator('[data-testid="html-preview-iframe"]');
    await expect(iframe.getByRole('heading', { name: 'Runtime HTML source' })).toBeVisible();
    await iframe.getByRole('button', { name: 'Interact' }).click();
    await preview.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(preview).toBeHidden();
    await page.getByTestId('preview-button').click();
    await expect(iframe.getByRole('button', { name: 'Preview interacted' })).toBeVisible();
    await expect(original).toContainText('Running');
    await drawer.getByTestId('terminal-stdin-input').fill('during-preview');
    await drawer.getByTestId('terminal-stdin-input').press('Enter');
    await expect(drawer.getByText('Received during-preview', { exact: false })).toBeVisible();
    await preview.getByRole('button', { name: 'Refresh' }).click();
    await expect(iframe.getByRole('button', { name: 'Interact' })).toBeVisible();
    await preview.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(original).toContainText('Running');
    await badge.click();
    await dialog.getByRole('button', { name: 'Disconnect', exact: true }).click();
    await expect(badge).toHaveAttribute('data-connection-state', 'disconnected');
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(drawer.getByTestId('terminal-stdin-input')).toBeDisabled();
    await badge.click();
    await dialog.getByRole('button', { name: 'Connect Runtime', exact: true }).click();
    await expect(badge).toHaveAttribute('data-connection-state', 'connected');
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(original).toContainText('Running');
    await expect(drawer.getByTestId('terminal-session-tabs').getByRole('tab')).toHaveCount(1);
    await drawer.getByTestId('terminal-stdin-input').fill('hello');
    await drawer.getByTestId('terminal-stdin-input').press('Enter');
    await expect(drawer.getByText('Received hello', { exact: false })).toBeVisible();
    await drawer.getByTestId('terminal-resize-handle').focus();
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    await shot('desktop-terminal');
    await drawer.getByTestId('new-terminal-btn').click();
    await run('node -v');
    await expect(drawer.getByText('Exited 0', { exact: true }).first()).toBeVisible();
    await expect(original).toContainText('Running');
    await original.click();
    await shot('desktop-terminal');
    await drawer.getByTestId('terminal-tab-terminal').focus();
    await page.keyboard.press('ArrowRight');
    await expect(drawer.getByTestId('terminal-tab-tests')).toHaveAttribute('aria-selected', 'true');
    await expect(drawer.getByText('Tests available', { exact: true })).toBeVisible();
    await drawer.getByRole('button', { name: 'Run tests', exact: true }).click();
    await expect(drawer.getByText('Tests failed', { exact: true })).toBeVisible({ timeout: 20000 });
    await expect(drawer.getByText('1 passed', { exact: true })).toBeVisible();
    await expect(drawer.getByText('1 failed', { exact: true })).toBeVisible();
    await shot('desktop-tests');
    await drawer.locator('#td-panel-tests .td-output').evaluate((element) => {
      element.scrollTop = element.scrollHeight * 0.32;
    });
    await shot('desktop-test-details');
    const location = drawer.getByRole('button', { name: /math\.test\.js L/ }).first();
    await expect(location).toBeVisible();
    await location.click();
    await expect(page.getByTestId('editor-tab-bar')).toContainText('math.test.js');
    await writeFile(join(root, 'math.test.js'), fixtureTest(false));
    await drawer.getByRole('button', { name: 'Rerun tests', exact: true }).click();
    await expect(drawer.getByText('Passed', { exact: true })).toBeVisible({ timeout: 20000 });
    await expect(drawer.getByText('2 passed', { exact: true })).toBeVisible();
    await page
      .getByTestId('sidebar-panel')
      .getByRole('button', { name: 'broken.ts', exact: true })
      .click();
    await drawer.getByTestId('terminal-tab-problems').click();
    await expect(drawer.getByText(/Type 'string' is not assignable to type 'number'/)).toBeVisible({
      timeout: 20000,
    });
    await shot('desktop-problems');
    await drawer.getByTestId('terminal-tab-terminal').click();
    await original.click();
    await expect(original).toContainText('Running');
    await page.getByRole('button', { name: 'Terminal drawer', exact: true }).click();
    await expect(drawer).toBeHidden();
    await page.getByRole('button', { name: 'Terminal drawer', exact: true }).click();
    await expect(original).toContainText('Running');
    await page.setViewportSize({ width: 390, height: 844 });
    if (!(await drawer.isVisible()))
      await page.getByRole('button', { name: 'Terminal drawer', exact: true }).click();
    await expect(original).toContainText('Running');
    await shot('mobile-terminal');
    await page.setViewportSize({ width: 390, height: 360 });
    await expect(drawer.getByTestId('terminal-stdin-input')).toBeVisible();
    await drawer.getByTestId('terminal-stdin-input').fill('exit');
    await drawer.getByTestId('terminal-stdin-input').press('Enter');
    await expect(drawer.getByText('Received exit', { exact: false })).toBeVisible();
    await expect(original).toContainText('Exited 0');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      390
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await drawer.getByTestId('terminal-tab-problems').click();
    await drawer.getByRole('button', { name: 'Show diagnostic details' }).first().click();
    await shot('mobile-problems');
    await page.setViewportSize({ width: 1440, height: 900 });
    if (!(await drawer.isVisible()))
      await page.getByRole('button', { name: 'Terminal drawer', exact: true }).click();
    await drawer.getByTestId('terminal-tab-terminal').click();
    await drawer.getByTestId('new-terminal-btn').click();
    await run('node interactive.js');
    await expect(drawer.getByText('Interactive process ready', { exact: false })).toBeVisible();
    await drawer.getByRole('button', { name: 'Stop', exact: true }).click();
    const selected = drawer
      .getByTestId('terminal-session-tabs')
      .locator('button[role=tab][aria-selected=true]');
    await expect(selected).toContainText('Stopped');
    await expect(drawer.getByText(/\[Killed\]/)).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    if (server.listening) {
      server.closeAllConnections();
      await new Promise<void>((res) => server.close(() => res()));
    }
    if (containerId) await docker.removeContainer(containerId);
    else {
      const prefix = '/covibe-sandbox-' + workspace + '-';
      const containers = await docker
        .getDockerInstance()
        .listContainers({ all: true, filters: { name: [prefix.slice(1)] } })
        .catch(() => []);
      for (const container of containers)
        if (container.Names.some((name) => name.startsWith(prefix)))
          await docker.removeContainer(container.Id);
    }
    for (const [name, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    if (resolve(tempRoot).startsWith(resolve(tmpdir()) + sep + 'covibe-task8-'))
      await rm(tempRoot, { recursive: true, force: true });
  }
});
