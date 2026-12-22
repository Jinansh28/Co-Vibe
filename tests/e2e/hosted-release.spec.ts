import { test, expect, type Page } from '@playwright/test';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { createPairingServer } from '../../apps/runtime/src/server/pairingServer.js';
import { TokenManager } from '../../apps/runtime/src/auth/tokenManager.js';
import { createRuntimePairing } from '../../apps/runtime/src/server/runtimePairing.js';
import { WorkerClient } from '../../apps/runtime/src/server/workerClient.js';
import { registerRuntimeRpcHandlers } from '../../apps/runtime/src/server/runtimeRpcHandlers.js';
import { DockerManager } from '../../apps/runtime/src/docker/DockerManager.js';
import { ProcessManager } from '../../apps/runtime/src/process/ProcessManager.js';

function required(name: string) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error('Missing dedicated hosted test configuration: ' + name);
  return value;
}
interface Identity {
  id: string;
  email: string;
  password: string;
  token: string;
}
interface Project {
  id: string;
  name: string;
  joinCode: string;
}

async function hostedFixture() {
  const supabase = required('TASK13_SUPABASE_URL').replace(/\/$/, '');
  const adminKey = required('TASK13_SUPABASE_SERVICE_ROLE_KEY');
  const anonKey = required('TASK13_SUPABASE_ANON_KEY');
  const api = required('TASK13_API_URL').replace(/\/$/, '');
  const suffix = randomUUID().slice(0, 12);
  const createdUsers: string[] = [];
  const createdProjects: string[] = [];
  const adminHeaders = {
    apikey: adminKey,
    Authorization: 'Bearer ' + adminKey,
    'Content-Type': 'application/json',
  };
  const admin = (path: string, init: RequestInit = {}) =>
    fetch(supabase + path, {
      ...init,
      headers: { ...adminHeaders, ...init.headers },
      signal: AbortSignal.timeout(30000),
    });
  async function identity(label: string): Promise<Identity> {
    const email = `covibe-task13-${suffix}-${label}@example.invalid`;
    const password = 'Aa1!' + randomBytes(24).toString('base64url');
    const response = await admin('/auth/v1/admin/users', {
      method: 'POST',
      body: JSON.stringify({
        email,
        password,
        email_confirm: true,
        user_metadata: { full_name: 'Release ' + label },
      }),
    });
    if (!response.ok)
      throw new Error('Hosted test identity creation returned HTTP ' + response.status);
    const data = (await response.json()) as { id?: string; user?: { id?: string } };
    const id = data.id || data.user?.id;
    if (!id) throw new Error('Hosted identity creation did not return an ID');
    createdUsers.push(id);
    const signed = await fetch(supabase + '/auth/v1/token?grant_type=password', {
      method: 'POST',
      headers: { apikey: anonKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
      signal: AbortSignal.timeout(30000),
    });
    if (!signed.ok)
      throw new Error('Hosted password authentication returned HTTP ' + signed.status);
    const session = (await signed.json()) as { access_token?: string; user?: { id?: string } };
    if (!session.access_token || session.user?.id !== id)
      throw new Error('Hosted sign-in did not confirm the dedicated identity');
    return { id, email, password, token: session.access_token };
  }
  function request(actor: Identity, path: string, init: RequestInit = {}) {
    return fetch(api + path, {
      ...init,
      headers: {
        Authorization: 'Bearer ' + actor.token,
        'Content-Type': 'application/json',
        ...init.headers,
      },
      signal: AbortSignal.timeout(30000),
    });
  }
  async function project(actor: Identity, label: string): Promise<Project> {
    const name = `Release ${suffix} ${label}`;
    const response = await request(actor, '/api/v1/projects', {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
    if (response.status !== 201)
      throw new Error('Fixture project creation returned HTTP ' + response.status);
    const result = (await response.json()) as { project: Project };
    if (!result.project?.id || !result.project.joinCode)
      throw new Error('Fixture project was not confirmed');
    createdProjects.push(result.project.id);
    const hosted = await admin(
      '/rest/v1/projects?select=id&id=eq.' + encodeURIComponent(result.project.id)
    );
    if (
      !hosted.ok ||
      !((await hosted.json()) as { id: string }[]).some((row) => row.id === result.project.id)
    )
      throw new Error('Project was not persisted in the actual hosted database');
    return result.project;
  }
  async function workspace(actor: Identity, projectId: string) {
    const response = await request(actor, `/api/v1/projects/${projectId}/workspaces`, {
      method: 'POST',
      body: JSON.stringify({ name: 'Release workspace', activeBranch: 'main' }),
    });
    if (response.status !== 201)
      throw new Error('Fixture workspace creation returned HTTP ' + response.status);
    const data = (await response.json()) as { workspace: { id: string } };
    return data.workspace.id;
  }
  async function setViewer(actor: Identity, projectId: string) {
    const user = await admin(
      '/rest/v1/users?select=id&auth_user_id=eq.' + encodeURIComponent(actor.id)
    );
    if (!user.ok) throw new Error('Fixture user lookup failed');
    const rows = (await user.json()) as { id: string }[];
    if (rows.length !== 1) throw new Error('Fixture user mapping was not unique');
    const response = await admin(
      '/rest/v1/project_members?project_id=eq.' +
        encodeURIComponent(projectId) +
        '&user_id=eq.' +
        encodeURIComponent(rows[0].id),
      {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({ role: 'viewer' }),
      }
    );
    if (!response.ok || ((await response.json()) as unknown[]).length !== 1)
      throw new Error('Fixture viewer role change was not confirmed');
  }
  async function cleanup() {
    let failures = 0;
    for (const id of createdUsers) {
      try {
        const response = await admin('/auth/v1/admin/users/' + encodeURIComponent(id), {
          method: 'DELETE',
          body: JSON.stringify({ should_soft_delete: false }),
        });
        if (!response.ok) failures++;
      } catch {
        failures++;
      }
    }
    for (const id of createdProjects) {
      try {
        const response = await admin('/rest/v1/projects?select=id&id=eq.' + encodeURIComponent(id));
        if (!response.ok || ((await response.json()) as unknown[]).length !== 0) failures++;
      } catch {
        failures++;
      }
    }
    if (failures)
      throw new Error(
        'Dedicated hosted fixture cleanup could not be confirmed for ' + failures + ' operations'
      );
  }
  return { identity, project, workspace, setViewer, request, cleanup, api };
}

async function login(page: Page, actor: Identity, label: string) {
  await page.getByLabel('Email Address').fill(actor.email);
  await page.getByLabel('Password', { exact: true }).fill(actor.password);
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Welcome back, Release/ })).toBeVisible({
    timeout: 45000,
  });
  await expect(page.getByLabel('Account for Release ' + label)).toBeVisible();
}
async function logout(page: Page, label: string) {
  await page.getByLabel('Account for Release ' + label).click();
  await page.getByRole('button', { name: 'Sign Out' }).click();
  await expect(page.getByRole('button', { name: 'Sign In', exact: true })).toBeVisible({
    timeout: 45000,
  });
}

test.use({ trace: 'off', screenshot: 'off', video: 'off' });
test('hosted Supabase same-browser BUG-024 acceptance with dedicated accounts', async ({
  page,
}) => {
  test.skip(process.env.COVIBE_HOSTED_RELEASE !== '1', 'Dedicated hosted verification is opt-in.');
  test.setTimeout(180000);
  const fixture = await hostedFixture();
  try {
    const a = await fixture.identity('A');
    const b = await fixture.identity('B');
    const privateA = await fixture.project(a, 'private A');
    const privateB = await fixture.project(b, 'private B');
    const exactProject =
      required('TASK13_SUPABASE_URL').replace(/\/$/, '') +
      '/rest/v1/projects?select=id,join_code&id=eq.' +
      encodeURIComponent(privateA.id);
    for (const token of [b.token, undefined]) {
      const result = await fetch(exactProject, {
        headers: {
          apikey: required('TASK13_SUPABASE_ANON_KEY'),
          ...(token ? { Authorization: 'Bearer ' + token } : {}),
        },
      });
      if (result.ok) expect(await result.json()).toEqual([]);
      else expect([401, 403]).toContain(result.status);
    }
    const other = await fixture.request(b, `/api/v1/projects/${privateA.id}`);
    expect(other.status).toBe(403);
    await page.goto('/');
    await login(page, a, 'A');
    await expect(page.getByText(privateA.name, { exact: true })).toBeVisible({ timeout: 30000 });
    await expect(
      page.getByRole('button', { name: 'Copy collaboration code ' + privateA.joinCode })
    ).toBeVisible();
    const cacheA = 'co-vibe.projects.v2.' + a.id;
    expect(await page.evaluate((key) => sessionStorage.getItem(key), cacheA)).toContain(
      privateA.joinCode
    );
    await page.evaluate(() => Reflect.set(window, '__sameHostedDocument', true));
    await logout(page, 'A');
    expect(await page.evaluate((key) => sessionStorage.getItem(key), cacheA)).toBeNull();
    await page.route('**/api/v1/projects', async (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({
            status: 503,
            json: { message: 'Intentional release-test outage' },
            headers: { 'Access-Control-Allow-Origin': new URL(page.url()).origin },
          })
        : route.continue()
    );
    await page.evaluate(
      ({ name, code }) => {
        const hits: string[] = [];
        const scan = () => {
          const values = [
            document.body.textContent || '',
            ...Array.from(document.querySelectorAll('[aria-label]')).map(
              (node) => node.getAttribute('aria-label') || ''
            ),
            ...Object.values(localStorage),
            ...Object.values(sessionStorage),
          ];
          if (
            values.some(
              (value) => typeof value === 'string' && (value.includes(name) || value.includes(code))
            )
          )
            hits.push('private account metadata visible');
        };
        const observer = new MutationObserver(scan);
        observer.observe(document.body, {
          childList: true,
          subtree: true,
          characterData: true,
          attributes: true,
        });
        Reflect.set(window, '__hostedIsolationObserver', { hits, observer });
        scan();
      },
      { name: privateA.name, code: privateA.joinCode }
    );
    await login(page, b, 'B');
    await expect(page.getByText('Projects unavailable', { exact: true })).toBeVisible({
      timeout: 30000,
    });
    await expect(page.getByText(privateA.name, { exact: true })).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: 'Copy collaboration code ' + privateA.joinCode })
    ).toHaveCount(0);
    expect(await page.evaluate((key) => sessionStorage.getItem(key), cacheA)).toBeNull();
    await page.unroute('**/api/v1/projects');
    await page.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(page.getByText(privateB.name, { exact: true })).toBeVisible({ timeout: 30000 });
    const leaks = await page.evaluate(() => {
      const monitor = Reflect.get(window, '__hostedIsolationObserver') as {
        hits: string[];
        observer: MutationObserver;
      };
      monitor.observer.disconnect();
      return monitor.hits.length;
    });
    expect(leaks).toBe(0);
    await logout(page, 'B');
    await login(page, a, 'A');
    await expect(page.getByText(privateA.name, { exact: true })).toBeVisible({ timeout: 30000 });
    expect(await page.evaluate(() => Reflect.get(window, '__sameHostedDocument'))).toBe(true);
    console.log(
      'HOSTED_CACHE: real hosted auth + database, same document, zero DOM/storage exposures, successful A reauthentication'
    );
  } finally {
    await fixture.cleanup();
  }
});

test('hosted identities, real Worker room and local runtime pairing', async ({
  page,
  browser,
  baseURL,
}) => {
  test.skip(process.env.COVIBE_HOSTED_RELEASE !== '1', 'Dedicated hosted verification is opt-in.');
  test.setTimeout(420000);
  const fixture = await hostedFixture();
  const tempRoot = await mkdtemp(join(tmpdir(), 'covibe-task13-'));
  const env = {
    BASE_WORKSPACE_ROOT: process.env.BASE_WORKSPACE_ROOT,
    RUNTIME_ALLOWED_ORIGINS: process.env.RUNTIME_ALLOWED_ORIGINS,
    SANDBOX_DOCKER_IMAGE: process.env.SANDBOX_DOCKER_IMAGE,
  };
  process.env.BASE_WORKSPACE_ROOT = tempRoot;
  process.env.RUNTIME_ALLOWED_ORIGINS = new URL(baseURL!).origin;
  process.env.SANDBOX_DOCKER_IMAGE ||= 'co-vibe-sandbox:latest';
  const tokens = new TokenManager();
  const docker = new DockerManager();
  const processManager = new ProcessManager(docker);
  let client: WorkerClient | undefined;
  let containerId: string | undefined;
  let pairingCode = '';
  const wsUrl = new URL('/ws/runtime', fixture.api);
  wsUrl.protocol = wsUrl.protocol === 'https:' ? 'wss:' : 'ws:';
  const approvePairing = createRuntimePairing(
    tokens,
    new URL(fixture.api),
    (grant, token) => {
      client?.disconnect();
      client = new WorkerClient({ workerUrl: wsUrl.toString(), token, grant });
      registerRuntimeRpcHandlers(client, { dockerManager: docker, processManager });
      client.connect();
    },
    async () => {
      for (let i = 0; i < 200 && !pairingCode; i++) await new Promise((r) => setTimeout(r, 100));
      const code = pairingCode;
      pairingCode = '';
      return code;
    }
  );
  const server = createPairingServer(tokens, {
    dockerManager: docker,
    processManager,
    approvePairing,
  });
  const second = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const bPage = await second.newPage();
  const count = (p: Page, n: number) =>
    p.getByRole('button', { name: `View active collaborators, ${n} connected` });
  const editor = (p: Page) => p.locator('.monaco-editor .view-lines').first();
  async function synchronize(p: Page) {
    await expect(
      p.getByTestId('editor-pane').getByText('Synchronized', { exact: true })
    ).toBeVisible({ timeout: 45000 });
  }
  async function pair(p: Page) {
    const badge = p.getByTestId('runtime-status-badge');
    const dialog = p.getByTestId('runtime-connection-dialog');
    await badge.click();
    await dialog.getByRole('button', { name: 'Connect Runtime', exact: true }).click();
    pairingCode = (await dialog
      .getByTestId('runtime-pairing-code')
      .textContent({ timeout: 30000 }))!.trim();
    await expect(badge).toHaveAttribute('data-connection-state', 'connected', { timeout: 30000 });
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect.poll(() => client?.getState(), { timeout: 30000 }).toBe('connected');
  }
  try {
    const a = await fixture.identity('A');
    const b = await fixture.identity('B');
    const project = await fixture.project(a, 'shared');
    const privateProject = await fixture.project(a, 'private');
    const workspace = await fixture.workspace(a, project.id);
    const root = join(tempRoot, '.workspaces', workspace);
    await mkdir(root, { recursive: true });
    await writeFile(join(root, 'shared.ts'), 'export const release = true;\n');
    await writeFile(join(root, 'review.txt'), 'before\n');
    const git = promisify(execFile);
    for (const args of [
      ['init', '-b', 'main'],
      ['config', 'user.name', 'Release fixture'],
      ['config', 'user.email', 'release@example.invalid'],
      ['config', 'core.autocrlf', 'false'],
      ['add', '.'],
      ['commit', '-m', 'Release test baseline'],
    ])
      await git('git', args, { cwd: root });
    await new Promise<void>((res, rej) => {
      server.once('error', rej);
      server.listen(7890, '127.0.0.1', res);
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await login(page, a, 'A');
    await page.getByRole('button', { name: 'Open workspace for ' + project.name }).click();
    await synchronize(page);
    let aGrant = '';
    page.on('request', (request) => {
      if (new URL(request.url()).port === '7890' && request.headers()['authorization'])
        aGrant = request.headers()['authorization'];
    });
    await pair(page);
    await page
      .getByTestId('sidebar-panel')
      .getByRole('button', { name: 'shared.ts', exact: true })
      .click();
    await expect(editor(page)).toContainText('release');
    await expect.poll(() => Boolean(aGrant)).toBe(true);
    const runtime = (grant: string, path: string, method = 'GET', body?: unknown, ws = workspace) =>
      fetch('http://127.0.0.1:7890' + path, {
        method,
        headers: { Authorization: grant, 'X-Workspace-Id': ws, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(150000),
      });
    expect((await runtime(aGrant, '/api/v1/files', 'GET', undefined, randomUUID())).status).toBe(
      403
    );
    expect((await runtime('', '/api/v1/files')).status).toBe(401);
    containerId = await docker.ensureWorkspaceContainer(workspace, root);
    const execution = await runtime(aGrant, '/api/v1/exec', 'POST', {
      cmd: 'node',
      args: ['--version'],
    });
    expect(execution.status).toBe(200);
    const output = await execution.text();
    expect(output).toContain('stdout');
    expect(output).toMatch(/v22\./);
    expect(output).toContain('"exitCode":0');
    const policy = await runtime(aGrant, '/api/v1/exec', 'POST', {
      cmd: 'node',
      args: ['-e', 'console.log("fixture")'],
    });
    expect(policy.status).toBe(403);
    console.log(
      'HOSTED_TERMINAL: actual paired grant, Docker execution and disallowed command denial'
    );
    console.log(
      'HOSTED_RUNTIME: actual pairing challenge, proof exchange, runtime socket registration and scoped grant verified'
    );
    const status = await fixture.request(a, `/api/v1/workspaces/${workspace}/status`);
    console.log('HOSTED_RUNTIME_BRIDGE: git status HTTP ' + status.status);
    expect
      .soft(status.status, 'Worker cross-request runtime bridge must deliver Git status')
      .toBe(200);
    await bPage.goto('/');
    await login(bPage, b, 'B');
    await bPage.getByRole('button', { name: 'Join Project', exact: true }).first().click();
    await bPage.locator('#joinCode').fill(project.joinCode);
    await bPage.getByTestId('join-project-submit-btn').click();
    await synchronize(bPage);
    let bGrant = '';
    bPage.on('request', (request) => {
      if (new URL(request.url()).port === '7890' && request.headers()['authorization'])
        bGrant = request.headers()['authorization'];
    });
    await pair(bPage);
    await bPage
      .getByTestId('sidebar-panel')
      .getByRole('button', { name: 'shared.ts', exact: true })
      .click();
    await expect(editor(bPage)).toContainText('release');
    await expect(count(page, 2)).toBeVisible();
    await expect(count(bPage, 2)).toBeVisible();
    for (const [actor, marker] of [
      [page, '// EDIT_A'],
      [bPage, '// EDIT_B'],
    ] as const) {
      await editor(actor).click();
      await actor.keyboard.press('Control+End');
      await actor.keyboard.insertText('\n' + marker);
    }
    for (const actor of [page, bPage]) {
      await expect(editor(actor)).toContainText('EDIT_A');
      await expect(editor(actor)).toContainText('EDIT_B');
    }
    await editor(page).click();
    await page.keyboard.press('Control+Home');
    await page.keyboard.press('Shift+ArrowRight');
    await expect(bPage.locator('.cv-remote-label', { hasText: 'Release A' })).toBeVisible();
    expect((await fixture.request(b, `/api/v1/projects/${privateProject.id}`)).status).toBe(403);
    await bPage.evaluate(() => window.dispatchEvent(new Event('offline')));
    await expect(count(page, 1)).toBeVisible({ timeout: 45000 });
    await bPage.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(count(page, 2)).toBeVisible({ timeout: 45000 });
    await expect(editor(bPage)).toContainText('EDIT_A');
    await expect.poll(() => Boolean(bGrant)).toBe(true);
    console.log(
      'HOSTED_COLLAB: real room, two separate browser contexts, bidirectional edits, cursor, disconnect/reconnect, private project denial'
    );
    // Two independently authorized runtime clients use a genuine model and review the same proposal.
    {
      required('TASK13_GEMINI_API_KEY');
      const previous = {
        GEMINI_API_KEY: process.env.GEMINI_API_KEY,
        GEMINI_MODEL: process.env.GEMINI_MODEL,
        AI_PROVIDER: process.env.AI_PROVIDER,
      };
      const cwd = process.cwd();
      process.env.GEMINI_API_KEY = process.env.TASK13_GEMINI_API_KEY;
      process.env.GEMINI_MODEL = process.env.TASK13_GEMINI_MODEL || 'gemini-3.5-flash-lite';
      delete process.env.AI_PROVIDER;
      process.chdir(tempRoot);
      try {
        async function propose(target: string) {
          for (let attempt = 1; attempt <= 3; attempt++) {
            const result = await runtime(aGrant, '/api/v1/agent/run', 'POST', {
              prompt: `Complete this two-step tool task. First call read_file on review.txt. After receiving the tool result, you MUST call write_file on review.txt with content exactly ${target} followed by one newline. Use no shell tools. Do not produce a final answer before write_file succeeds.`,
              taskId: randomUUID(),
              runId: randomUUID(),
            });
            expect(result.status).toBe(200);
            const events = (await result.text())
              .trim()
              .split('\n')
              .map((line) => JSON.parse(line));
            const proposal = events.find((event) => event.state === 'AWAITING_APPROVAL');
            const read = events.some((event) => event.message === 'Executing tool read_file');
            const write = events.some((event) => event.message === 'Executing tool write_file');
            if (read && write && proposal?.diffData?.changeSetId)
              return proposal.diffData.changeSetId as string;
            console.log(
              'HOSTED_AI_ATTEMPT: attempt ' +
                attempt +
                ', read=' +
                read +
                ', write=' +
                write +
                ', proposal=' +
                Boolean(proposal) +
                ', final state=' +
                events.at(-1)?.state
            );
          }
          throw new Error(
            'Real provider did not complete the requested read/write tool sequence after three attempts'
          );
        }
        const rejected = await propose('rejected');
        expect(await readFile(join(root, 'review.txt'), 'utf8')).toBe('before\n');
        expect((await runtime(aGrant, `/api/v1/changesets/${rejected}`)).status).toBe(200);
        expect((await runtime(bGrant, `/api/v1/changesets/${rejected}`)).status).toBe(200);
        expect(
          (await runtime(bGrant, `/api/v1/changesets/${rejected}/reject`, 'POST', {})).status
        ).toBe(200);
        expect((await runtime(aGrant, `/api/v1/changesets/${rejected}`)).status).toBe(404);
        expect(await readFile(join(root, 'review.txt'), 'utf8')).toBe('before\n');
        const approved = await propose('approved');
        expect((await runtime(bGrant, `/api/v1/changesets/${approved}`)).status).toBe(200);
        expect(
          (await runtime(aGrant, `/api/v1/changesets/${approved}/accept`, 'POST', {})).status
        ).toBe(200);
        expect(await readFile(join(root, 'review.txt'), 'utf8')).toBe('approved\n');
        expect(
          (await runtime(bGrant, `/api/v1/changesets/${approved}/accept`, 'POST', {})).status
        ).toBe(404);
        await git('git', ['add', 'review.txt'], { cwd: root });
        await git('git', ['commit', '-m', 'Approved fixture'], { cwd: root });
        const stale = await propose('stale-proposal');
        await writeFile(join(root, 'review.txt'), 'human edit\n');
        expect(
          (await runtime(bGrant, `/api/v1/changesets/${stale}/accept`, 'POST', {})).status
        ).toBe(409);
        expect(await readFile(join(root, 'review.txt'), 'utf8')).toBe('human edit\n');
        console.log(
          'HOSTED_AI_REVIEW: actual Gemini read/write tool calls, pending original files, two runtime clients, rejection and approval, duplicate decision denied'
        );
      } catch (error) {
        expect
          .soft(false, error instanceof Error ? error.message : 'Real AI review failed')
          .toBe(true);
      } finally {
        process.chdir(cwd);
        for (const [key, value] of Object.entries(previous)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    }
    await second.close();
    await expect(count(page, 1)).toBeVisible({ timeout: 45000 });
    await fixture.setViewer(b, project.id);
    const denied = await fixture.request(b, `/api/v1/workspaces/${workspace}/runtime/pairing`, {
      method: 'POST',
      body: JSON.stringify(tokens.getIdentity()),
    });
    expect(denied.status).toBe(403);
    const viewer = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      const view = await viewer.newPage();
      await view.goto('/');
      await login(view, b, 'B');
      await view.getByRole('button', { name: 'Open workspace for ' + project.name }).click();
      await synchronize(view);
      await expect(view.getByRole('button', { name: 'Run Project' })).toBeDisabled();
      await expect(view.getByRole('button', { name: 'Run Tests' })).toBeDisabled();
      await expect(
        view.getByTestId('sidebar-panel').getByRole('button', { name: 'New File', exact: true })
      ).toHaveCount(0);
      await view
        .getByTestId('sidebar-panel')
        .getByRole('button', { name: 'shared.ts', exact: true })
        .click();
      await expect(editor(view)).toContainText('EDIT_A');
      await editor(view).click();
      await view.keyboard.press('Control+Home');
      await view.keyboard.insertText('VIEWER_DENIED');
      await expect(editor(view)).not.toContainText('VIEWER_DENIED');
      await expect(editor(page)).not.toContainText('VIEWER_DENIED');
      console.log('HOSTED_VIEWER: new viewer pairing denied, shared document remains read-only');
    } finally {
      await viewer.close();
    }
    const oldGrant = await runtime(bGrant, '/api/v1/files');
    console.log(
      'HOSTED_ROLE_REVOCATION: outstanding local grant after role downgrade HTTP ' + oldGrant.status
    );
    expect([401, 403]).toContain(oldGrant.status);
  } finally {
    await second.close().catch(() => {});
    client?.disconnect();
    if (containerId) await docker.removeContainer(containerId).catch(() => {});
    if (server.listening)
      await new Promise<void>((res) => {
        server.closeAllConnections();
        server.close(() => res());
      });
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    const cleanup = resolve(tempRoot);
    if (
      cleanup.startsWith(resolve(tmpdir()) + sep) &&
      basename(cleanup).startsWith('covibe-task13-')
    )
      await rm(cleanup, { recursive: true, force: true });
    await fixture.cleanup();
  }
});

test('hosted membership downgrade revokes an existing issued runtime grant', async () => {
  test.skip(process.env.COVIBE_HOSTED_RELEASE !== '1', 'Dedicated hosted verification is opt-in.');
  test.setTimeout(180000);
  const fixture = await hostedFixture();
  const tempRoot = await mkdtemp(join(tmpdir(), 'covibe-task13-'));
  const previousRoot = process.env.BASE_WORKSPACE_ROOT;
  process.env.BASE_WORKSPACE_ROOT = tempRoot;
  const tokens = new TokenManager();
  let code = '';
  let lastWorkerGrant = '';
  const approvePairing = createRuntimePairing(
    tokens,
    new URL(fixture.api),
    (_grant, token) => {
      lastWorkerGrant = token;
    },
    async () => code
  );
  const server = createPairingServer(tokens, { approvePairing });
  try {
    const a = await fixture.identity('A');
    const b = await fixture.identity('B');
    const project = await fixture.project(a, 'revocation');
    const workspace = await fixture.workspace(a, project.id);
    const member = await fixture.request(b, '/api/v1/projects/join', {
      method: 'POST',
      body: JSON.stringify({ joinCode: project.joinCode }),
    });
    expect(member.status).toBe(201);
    await new Promise<void>((res, rej) => {
      server.once('error', rej);
      server.listen(7890, '127.0.0.1', res);
    });
    async function pair(actor: Identity) {
      const challenge = await fixture.request(
        actor,
        `/api/v1/workspaces/${workspace}/runtime/pairing`,
        { method: 'POST', body: JSON.stringify(tokens.getIdentity()) }
      );
      expect(challenge.status).toBe(200);
      const value = (await challenge.json()) as {
        code: string;
        challengeId: string;
        workspaceId: string;
      };
      code = value.code;
      const local = await fetch('http://127.0.0.1:7890/api/v1/pairing/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceId: value.workspaceId, challengeId: value.challengeId }),
      });
      expect(local.status).toBe(200);
      const response = (await local.json()) as { token: string };
      return { local: response.token, worker: lastWorkerGrant };
    }
    const aGrant = await pair(a);
    const bGrant = await pair(b);
    const files = (token: string) =>
      fetch('http://127.0.0.1:7890/api/v1/files', {
        headers: { Authorization: 'Bearer ' + token, 'X-Workspace-Id': workspace },
      });
    expect((await files(aGrant.local)).status).toBe(200);
    expect((await files(bGrant.local)).status).toBe(200);
    await fixture.setViewer(b, project.id);
    expect((await files(bGrant.local)).status).toBe(403);
    expect((await files(bGrant.local)).status).toBe(401);
    expect((await files(aGrant.local)).status).toBe(200);
    expect(
      (
        await fetch(fixture.api + '/ws/runtime', {
          headers: { Authorization: 'Bearer ' + bGrant.worker },
        })
      ).status
    ).toBe(403);
    expect(
      (
        await fetch(fixture.api + '/ws/runtime', {
          headers: { Authorization: 'Bearer ' + aGrant.worker },
        })
      ).status
    ).toBe(200);
    console.log(
      'HOSTED_REVOCATION: B local grant HTTP 403, replay 401, B runtime registration 403, A retains access'
    );
  } finally {
    try {
      if (server.listening)
        await new Promise<void>((res) => {
          server.closeAllConnections();
          server.close(() => res());
        });
      if (previousRoot === undefined) delete process.env.BASE_WORKSPACE_ROOT;
      else process.env.BASE_WORKSPACE_ROOT = previousRoot;
      const cleanup = resolve(tempRoot);
      if (
        cleanup.startsWith(resolve(tmpdir()) + sep) &&
        basename(cleanup).startsWith('covibe-task13-')
      )
        await rm(cleanup, { recursive: true, force: true });
    } finally {
      await fixture.cleanup();
    }
  }
});

test('hosted room denies document writes from a connection opened before role downgrade', async () => {
  test.skip(process.env.COVIBE_HOSTED_RELEASE !== '1', 'Dedicated hosted verification is opt-in.');
  test.setTimeout(180000);
  const webRequire = createRequire(join(process.cwd(), 'apps/web/package.json'));
  const Y = webRequire('yjs');
  const sync = webRequire('y-protocols/sync');
  const protocolRequire = createRequire(webRequire.resolve('y-protocols/sync'));
  const decoding = protocolRequire('lib0/decoding');
  const encoding = protocolRequire('lib0/encoding');
  const fixture = await hostedFixture();
  const sockets: WebSocket[] = [];
  const documents: Array<{ destroy: () => void }> = [];
  try {
    const a = await fixture.identity('A');
    const b = await fixture.identity('B');
    const project = await fixture.project(a, 'room-revocation');
    const workspace = await fixture.workspace(a, project.id);
    expect(
      (
        await fixture.request(b, '/api/v1/projects/join', {
          method: 'POST',
          body: JSON.stringify({ joinCode: project.joinCode }),
        })
      ).status
    ).toBe(201);
    async function connect(actor: Identity) {
      const url = new URL(`/api/v1/workspaces/${workspace}/room`, fixture.api);
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      url.searchParams.set('token', actor.token);
      const document = new Y.Doc();
      documents.push(document);
      const socket = new WebSocket(url);
      sockets.push(socket);
      socket.binaryType = 'arraybuffer';
      socket.addEventListener('message', (event) => {
        if (!(event.data instanceof ArrayBuffer)) return;
        const decoder = decoding.createDecoder(new Uint8Array(event.data));
        if (decoding.readVarUint(decoder) !== 0) return;
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, 0);
        sync.readSyncMessage(decoder, encoder, document, socket);
        if (encoding.length(encoder) > 1 && socket.readyState === WebSocket.OPEN)
          socket.send(encoding.toUint8Array(encoder));
      });
      await new Promise<void>((res, rej) => {
        const timer = setTimeout(
          () => rej(new Error('Fixture collaboration connection timed out')),
          15000
        );
        socket.addEventListener(
          'open',
          () => {
            clearTimeout(timer);
            res();
          },
          { once: true }
        );
        socket.addEventListener(
          'error',
          () => {
            clearTimeout(timer);
            rej(new Error('Fixture collaboration connection rejected'));
          },
          { once: true }
        );
      });
      return { socket, document };
    }
    const owner = await connect(a);
    const editor = await connect(b);
    const path = 'security-fixture.txt';
    const write = (client: Awaited<ReturnType<typeof connect>>, value: string) => {
      const text = client.document.getText(path);
      text.insert(text.length, value + '\n');
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, 0);
      sync.writeUpdate(encoder, Y.encodeStateAsUpdate(client.document));
      client.socket.send(encoding.toUint8Array(encoder));
    };
    write(editor, 'EDITOR_ALLOWED');
    await expect
      .poll(() => owner.document.getText(path).toString(), { timeout: 15000 })
      .toContain('EDITOR_ALLOWED');
    await fixture.setViewer(b, project.id);
    write(editor, 'STALE_EDITOR_WRITE');
    await new Promise((res) => setTimeout(res, 3000));
    const staleExposed = owner.document.getText(path).toString().includes('STALE_EDITOR_WRITE');
    editor.socket.close();
    const viewer = await connect(b);
    write(viewer, 'NEW_VIEWER_WRITE');
    await new Promise((res) => setTimeout(res, 2000));
    const viewerExposed = owner.document.getText(path).toString().includes('NEW_VIEWER_WRITE');
    console.log(
      `HOSTED_ROOM_ROLE_REVOCATION: existing editor socket write delivered=${staleExposed}, new viewer socket write delivered=${viewerExposed}`
    );
    expect
      .soft(
        staleExposed,
        'A downgraded account must not retain write access on an already open room socket'
      )
      .toBe(false);
    expect(viewerExposed).toBe(false);
  } finally {
    for (const socket of sockets)
      if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)
        socket.close();
    for (const document of documents) document.destroy();
    await fixture.cleanup();
  }
});
