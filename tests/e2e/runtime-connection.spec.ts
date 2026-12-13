import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

test('runtime pairing, confirmation and reconnection preserve the workspace and terminal', async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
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
  const identity = { runtimeId: 'fixture-runtime', publicKey: 'A'.repeat(87) };
  const code = '246810',
    command = 'pnpm --filter @co-vibe/runtime exec tsx src/index.ts';
  const localGrant = 'controlled-fixture-grant';
  let available = false,
    confirmed = false,
    challengeCount = 0,
    verifyCount = 0,
    execCount = 0;
  let approve!: () => void, confirm!: () => void, finishExec!: () => void;
  const approval = new Promise<void>((resolve) => {
    approve = resolve;
  });
  const confirmation = new Promise<void>((resolve) => {
    confirm = resolve;
  });
  const execution = new Promise<void>((resolve) => {
    finishExec = resolve;
  });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.routeWebSocket(/\/room/, (socket) => {
    socket.onMessage(() => {});
    socket.send(Buffer.from([0, 1, 2, 0, 0]));
  });
  await page.route('**/*', async (route) => {
    const request = route.request(),
      url = new URL(request.url()),
      path = url.pathname;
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
            { id: project, name: 'Studio workspace', activeWorkspaceId: workspace, role: 'owner' },
          ],
        },
      });
    if (path === '/health')
      return available
        ? route.fulfill({ json: { service: 'local-runtime', status: 'ok', version: '0.1.0' } })
        : route.abort();
    if (path.endsWith('/pairing/status')) {
      const hasGrant = request.headers().authorization === 'Bearer ' + localGrant;
      if (hasGrant) await confirmation;
      return route.fulfill({ json: { ...identity, paired: hasGrant && confirmed } });
    }
    if (path.endsWith('/runtime/pairing')) {
      challengeCount++;
      expect(request.headers().authorization).toBe('Bearer fixture-user-token');
      expect(request.postDataJSON()).toEqual(identity);
      return route.fulfill({
        json: {
          workspaceId: workspace,
          challengeId: '018d82aa-a302-7040-93ab-85393eff5e5c',
          code,
          expiresAt: Date.now() + 300000,
        },
      });
    }
    if (path.endsWith('/pairing/verify')) {
      verifyCount++;
      expect(request.postDataJSON()).toEqual({
        workspaceId: workspace,
        challengeId: '018d82aa-a302-7040-93ab-85393eff5e5c',
      });
      await approval;
      return route.fulfill({
        json: {
          ok: true,
          token: localGrant,
          runtimeId: identity.runtimeId,
          expiresAt: Date.now() + 86400000,
        },
      });
    }
    if (path.endsWith('/api/v1/exec')) {
      execCount++;
      expect(request.headers().authorization).toBe('Bearer ' + localGrant);
      await execution;
      return route.fulfill({
        contentType: 'application/x-ndjson',
        body:
          JSON.stringify({
            stream: 'stdout',
            chunk: 'Fixture terminal output\n',
            executionId: 'fixture-execution',
          }) +
          '\n' +
          JSON.stringify({ stream: 'exit', exitCode: 0 }) +
          '\n',
      });
    }
    if (path.endsWith('/files')) return route.fulfill({ json: { ok: true, files: [] } });
    if (path.endsWith('/status'))
      return route.fulfill({ json: { status: { branch: 'main', modified: [] } } });
    if (path.startsWith('/api/')) return route.fulfill({ status: 503, body: '' });
    return route.continue();
  });
  const shot = async (name: string) => {
    if (process.env.RUNTIME_SHOTS)
      await page.screenshot({ path: join(process.env.RUNTIME_SHOTS, 'task6-' + name + '.png') });
  };
  await page.goto('/');
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], {
    origin: new URL(page.url()).origin,
  });
  await page.locator('#email').fill(user.email);
  await page.locator('#password').fill('fixture-password');
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await page.getByRole('button', { name: 'Open workspace for Studio workspace' }).click();
  const badge = page.getByTestId('runtime-status-badge'),
    dialog = page.getByTestId('runtime-connection-dialog');
  await expect(badge).toHaveAttribute('data-connection-state', 'disconnected');
  await page.getByText('Successfully signed in!', { exact: true }).waitFor({ state: 'hidden' });
  await badge.click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText(command, { exact: true })).toBeVisible();
  await shot('disconnected-desktop');
  await dialog.getByRole('button', { name: 'Copy terminal command' }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(command);
  available = true;
  await dialog.getByRole('button', { name: 'Connect Runtime', exact: true }).click();
  await expect(dialog.getByTestId('runtime-pairing-code')).toHaveText(code);
  await expect(badge).toHaveAttribute('data-connection-state', 'pairing');
  await expect(page.locator('.ws-status button')).toHaveText('Runtime Pairing');
  await shot('pairing-desktop');
  await dialog.getByRole('button', { name: 'Copy pairing code' }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(code);
  await page.setViewportSize({ width: 390, height: 844 });
  await shot('pairing-mobile');
  await page.setViewportSize({ width: 320, height: 420 });
  const rect = await dialog.boundingBox();
  expect(rect!.width).toBeLessThanOrEqual(320);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole('button', { name: 'Runtime connection', exact: true }).click();
  await expect(dialog.getByTestId('runtime-pairing-code')).toHaveText(code);
  expect(challengeCount).toBe(1);
  expect(verifyCount).toBe(1);
  await page.setViewportSize({ width: 1440, height: 900 });
  approve();
  await expect(badge).toHaveAttribute('data-connection-state', 'connecting');
  confirmed = true;
  confirm();
  await expect(badge).toHaveAttribute('data-connection-state', 'connected');
  await expect(dialog.getByText('0.1.0', { exact: true })).toBeVisible();
  await shot('connected-desktop');
  await page.setViewportSize({ width: 390, height: 844 });
  await shot('connected-mobile');
  await page.setViewportSize({ width: 1440, height: 900 });
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Run Project' }).click();
  const terminal = page.getByTestId('terminal-panel');
  await expect(terminal).toBeVisible();
  await expect.poll(() => execCount).toBe(1);
  const session = terminal.getByTestId('session-tab-default');
  await expect(session).toBeVisible();
  await badge.click();
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(session).toBeVisible();
  expect(execCount).toBe(1);
  finishExec();
  await expect(terminal).toContainText('Fixture terminal output');
  available = false;
  await expect(badge).toHaveAttribute('data-connection-state', 'lost', { timeout: 20000 });
  await badge.click();
  await shot('lost-desktop');
  available = true;
  await dialog.getByRole('button', { name: 'Reconnect', exact: true }).click();
  await expect(badge).toHaveAttribute('data-connection-state', 'connected');
  expect(challengeCount).toBe(1);
  await dialog.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await expect(badge).toHaveAttribute('data-connection-state', 'disconnected');
  await dialog.getByRole('button', { name: 'Connect Runtime', exact: true }).click();
  await expect.poll(() => challengeCount).toBe(2);
  expect(errors).toEqual([]);
});
