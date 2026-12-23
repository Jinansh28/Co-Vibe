import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer, type Server } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { createPairingServer } from '../../apps/runtime/src/server/pairingServer.js';
import { TokenManager } from '../../apps/runtime/src/auth/tokenManager.js';
import { DockerManager } from '../../apps/runtime/src/docker/DockerManager.js';
import { ProcessManager } from '../../apps/runtime/src/process/ProcessManager.js';
import { registerRuntimeRpcHandlers } from '../../apps/runtime/src/server/runtimeRpcHandlers.js';
import type { RpcHandler, WorkerClient } from '../../apps/runtime/src/server/workerClient.js';
import {
  InMemoryAgentHistoryService,
  replayableChange,
  settleReview,
} from '../../apps/api/src/services/agentHistoryService.js';

const listen = (server: Server, port: number) =>
  new Promise<void>((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolveListen);
  });
const close = (server: Server) =>
  new Promise<void>((done) => {
    server.close(() => done());
    server.closeAllConnections();
  });

test('agent panel consumes real runtime progress, stages changes, preserves state and opens existing review', async ({
  page,
  baseURL,
}) => {
  test.skip(
    process.env.COVIBE_LIVE_AGENT !== '1',
    'Local deterministic provider and runtime verification is opt-in.'
  );
  test.setTimeout(180000);
  const workspace = randomUUID(),
    project = randomUUID(),
    challengeId = randomUUID();
  const tempRoot = await mkdtemp(join(tmpdir(), 'covibe-task10-'));
  const root = join(tempRoot, '.workspaces', workspace);
  const original = "export const greeting = 'Hello';\n";
  const changed = "export const greeting = 'Welcome to Co-Vibe';\n";
  const file = 'greeting.ts';
  const multiFile = 'feature flags.ts';
  const baseLines = [
    'export const featureFlags = {',
    ...Array.from({ length: 18 }, (_, i) => '  feature' + (i + 1) + ': false,'),
    '};',
  ];
  const multiOriginal = baseLines.join('\n') + '\n';
  const multiProposed = multiOriginal
    .replace('feature1: false', 'feature1: true')
    .replace('feature18: false', 'feature18: true');
  const multiPartial = multiOriginal.replace('feature1: false', 'feature1: true');
  const execGit = (args: string[]) => promisify(execFile)('git', args, { cwd: root });
  let frontendWrites = 0;
  page.on('request', (request) => {
    if (request.method() === 'PUT' && new URL(request.url()).pathname === '/api/v1/files/content')
      frontendWrites++;
  });
  const previousCwd = process.cwd();
  const envNames = [
    'BASE_WORKSPACE_ROOT',
    'RUNTIME_ALLOWED_ORIGINS',
    'AI_PROVIDER',
    'GEMINI_API_KEY',
    'OLLAMA_BASE_URL',
    'OLLAMA_MODEL',
  ] as const;
  const previousEnv = Object.fromEntries(envNames.map((key) => [key, process.env[key]]));
  const user = {
    id: randomUUID(),
    email: 'agent@example.invalid',
    aud: 'authenticated',
    role: 'authenticated',
    app_metadata: {},
    user_metadata: { full_name: 'Agent developer' },
    created_at: new Date().toISOString(),
  };
  const history = new InMemoryAgentHistoryService();
  let releaseModel!: () => void;
  const gate = new Promise<void>((resolveGate) => {
    releaseModel = resolveGate;
  });
  let modelCalls = 0;
  let verifiedRead = false,
    verifiedStage = false;
  let verifiedPrompt = false;
  const model = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString()) as {
      messages: { role: string; content: string }[];
    };
    const prompt = body.messages.find((message) => message.role === 'user')?.content || '';
    modelCalls++;
    response.setHeader('Content-Type', 'application/json');
    if (prompt.includes('Force provider failure')) {
      response.writeHead(503);
      response.end('{}');
      return;
    }
    // Never answers, so only stopping the run can end it.
    if (prompt.includes('Wait until stopped')) return;
    if (prompt.includes('Explain the greeting')) {
      response.end(
        JSON.stringify({
          message: {
            role: 'assistant',
            content: 'The greeting constant stores the text returned to the interface.',
          },
          done_reason: 'stop',
        })
      );
      return;
    }
    const toolMessages = body.messages.filter((message) => message.role === 'tool');
    const multi =
      prompt.includes('Review separate changes') || prompt.includes('Prepare stale proposal');
    const target = multi ? multiFile : file;
    const proposed = multi ? multiProposed : changed;
    if (toolMessages.length === 0) {
      verifiedPrompt =
        prompt.includes('[Code Snippet: greeting.ts:L1-L1]') && prompt.includes(original.trim());
      await gate;
    }
    if (toolMessages.length === 1) verifiedRead = toolMessages[0].content === original;
    if (toolMessages.length === 2)
      verifiedStage = toolMessages[1].content.includes('awaiting human review');
    if (toolMessages.length < 2) {
      const name = toolMessages.length === 0 ? 'read_file' : 'write_file';
      const args =
        toolMessages.length === 0 ? { path: target } : { path: target, content: proposed };
      response.end(
        JSON.stringify({
          message: {
            role: 'assistant',
            content: '',
            tool_calls: [
              {
                id: randomUUID(),
                type: 'function',
                function: { name, arguments: JSON.stringify(args) },
              },
            ],
          },
          done_reason: 'tool_calls',
        })
      );
      return;
    }
    response.end(
      JSON.stringify({
        message: {
          role: 'assistant',
          content: multi
            ? 'I prepared feature flag updates for human review. The workspace file remains unchanged until approved.'
            : 'I prepared a greeting update for human review. The workspace file remains unchanged until approved.',
        },
        done_reason: 'stop',
      })
    );
  });
  const tokens = new TokenManager(),
    identity = tokens.getIdentity();
  const runtime = createPairingServer(tokens, {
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
  // Plays the Worker for decisions and cancellations. The runtime's own handlers do the work.
  const handlers = new Map<string, RpcHandler>();
  const dockerManager = new DockerManager();
  registerRuntimeRpcHandlers(
    {
      registerRpcHandler: (method: string, handler: RpcHandler) => handlers.set(method, handler),
    } as unknown as WorkerClient,
    { dockerManager, processManager: new ProcessManager(dockerManager) }
  );
  const askRuntime = (
    method: 'changeset.accept' | 'changeset.reject' | 'agent.cancel',
    params: object
  ) =>
    handlers.get(method)!(params as Record<string, unknown>, {
      type: 'rpc.request',
      requestId: randomUUID(),
      method,
      workspaceId: workspace,
      params: params as Record<string, unknown>,
    }) as Promise<{ status: string; state: string; filePath?: string }>;
  const decide = async (id: string, action: 'accept' | 'reject', body: object) => {
    const change = (await history.getChangeSetById(id))!;
    const save = async (
      from: 'pending' | 'applying',
      to: 'applying' | 'accepted' | 'rejected' | 'conflicted'
    ) =>
      expect(
        await history.changeDecision(id, { status: [from] }, { status: to, decidedBy: user.id })
      ).toBe(true);
    if (action === 'accept') await save('pending', 'applying');
    try {
      const result = await askRuntime(`changeset.${action}`, {
        changeSetId: id,
        changeSet: replayableChange(change),
        ...body,
      });
      await save(action === 'accept' ? 'applying' : 'pending', `${action}ed`);
      await settleReview(history, change.taskId);
      return { status: 200, json: { ok: true, success: true, ...result } };
    } catch (error) {
      const { code, message } = error as { code?: string; message: string };
      if (code !== 'CHANGESET_CONFLICT') throw error;
      await save('applying', 'conflicted');
      return { status: 409, json: { ok: false, success: false, status: 'conflicted', message } };
    }
  };
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const shot = async (name: string) => {
    const shots = process.env.REVIEW_SHOTS || process.env.AGENT_SHOTS;
    if (shots)
      await page.screenshot({
        path: join(shots, (process.env.REVIEW_SHOTS ? 'task11-' : 'task10-') + name + '.png'),
      });
  };
  try {
    await mkdir(root, { recursive: true });
    await writeFile(join(root, file), original);
    // Keep the test provider isolated from any configured real provider credentials.
    process.chdir(tempRoot);
    for (const path of ['apps/runtime/.env', '.env', '../.env', '../../.env'])
      expect(existsSync(resolve(path))).toBe(false);
    await listen(model, 0);
    const modelAddress = model.address();
    if (!modelAddress || typeof modelAddress === 'string')
      throw new Error('Local model fixture has no port.');
    process.env.BASE_WORKSPACE_ROOT = tempRoot;
    process.env.RUNTIME_ALLOWED_ORIGINS = new URL(baseURL!).origin;
    process.env.AI_PROVIDER = 'ollama';
    process.env.GEMINI_API_KEY = '';
    process.env.OLLAMA_BASE_URL = 'http://127.0.0.1:' + modelAddress.port;
    process.env.OLLAMA_MODEL = 'fixture-vision';
    await listen(runtime, 7890);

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
      if (path === '/api/v1/projects')
        return route.fulfill({
          json: {
            projects: [
              { id: project, name: 'Agent Studio', activeWorkspaceId: workspace, role: 'owner' },
            ],
          },
        });
      if (path === '/api/v1/projects/' + project)
        return route.fulfill({
          json: { project: { id: project }, role: 'owner', workspaces: [{ id: workspace }] },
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
      if (path === '/api/v1/workspaces/' + workspace + '/agent/tasks') {
        expect(request.headers().authorization).toBe('Bearer fixture-user-token');
        return route.fulfill({
          json:
            request.method() === 'POST'
              ? await history.createTask(
                  workspace,
                  request.postDataJSON().prompt,
                  request.postDataJSON()
                )
              : { tasks: await history.listWorkspaceTasks(workspace) },
        });
      }
      const match = /^\/api\/v1\/agent\/tasks\/([^/]+)(?:\/(.*))?$/.exec(path);
      if (match) {
        expect(request.headers().authorization).toBe('Bearer fixture-user-token');
        const id = match[1],
          subpath = match[2] || '';
        if ((await history.getTaskWorkspaceId(id)) !== workspace)
          return route.fulfill({ status: 403, body: '' });
        if (!subpath) return route.fulfill({ json: { task: await history.getTaskDetails(id) } });
        if (subpath === 'conversations') {
          const body = request.postDataJSON();
          await history.addConversation(id, body.role, body.content, undefined, body.id);
          if (body.runId) await history.startRun(id, body.runId);
        } else if (subpath === 'status') {
          const body = request.postDataJSON();
          await history.updateTaskStatus(id, body.status, body.error, body.runId);
        } else if (subpath === 'reconcile') {
          return route.fulfill({ json: { ok: true, task: await history.getTaskDetails(id) } });
        } else if (/^runs\/[^/]+\/cancel$/.test(subpath)) {
          const runId = subpath.split('/')[1];
          await history.requestCancel(id, runId);
          const { state } = await askRuntime('agent.cancel', { runId });
          await history.updateTaskStatus(id, state, undefined, runId);
          return route.fulfill({ json: { ok: true, status: state } });
        } else {
          const progress = /^runs\/([^/]+)\/progress$/.exec(subpath);
          if (!progress) return route.fulfill({ status: 404, body: '' });
          await history.recordProgressEvent(id, progress[1], request.postDataJSON());
        }
        return route.fulfill({ json: { ok: true } });
      }
      const decision = /^\/api\/v1\/changesets\/([^/]+)\/(accept|reject)$/.exec(path);
      if (decision) {
        expect(request.headers().authorization).toBe('Bearer fixture-user-token');
        const [, id, action] = decision as unknown as [string, string, 'accept' | 'reject'];
        return route.fulfill(await decide(id, action, request.postDataJSON() ?? {}));
      }
      if (path.endsWith('/status'))
        return route.fulfill({ json: { status: { branch: 'main', modified: [] } } });
      if (path.startsWith('/api/') || path === '/health')
        return route.fulfill({ status: 503, body: '' });
      return route.continue();
    });

    await page.goto('/');
    await page.locator('#email').fill(user.email);
    await page.locator('#password').fill('fixture-password');
    await page.getByRole('button', { name: 'Sign In', exact: true }).click();
    await page.getByRole('button', { name: 'Open workspace for Agent Studio' }).click();
    await page.getByText('Successfully signed in!', { exact: true }).waitFor({ state: 'hidden' });
    const badge = page.getByTestId('runtime-status-badge'),
      dialog = page.getByTestId('runtime-connection-dialog');
    await badge.click();
    await dialog.getByRole('button', { name: 'Connect Runtime', exact: true }).click();
    await expect(badge).toHaveAttribute('data-connection-state', 'connected');
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    const agent = page.getByTestId('agent-panel');
    await expect(agent).toBeVisible();
    await expect(agent).toContainText('Ollama (fixture-vision)');
    await shot('idle');
    const explorer = page.getByTestId('sidebar-panel');
    await explorer.getByRole('button', { name: file, exact: true }).click();
    const editor = page.locator('.monaco-editor .view-lines').first();
    await expect(editor).toContainText('greeting');
    await editor.click();
    await page.keyboard.press('Control+Home');
    await page.keyboard.press('Shift+End');
    await expect(page.getByTestId('inline-action-bubble')).toBeVisible();
    await page.getByTestId('quick-action-refactor').click();
    await expect(agent).toContainText('Querying LLM with context and tools');
    await expect(agent.getByTestId('agent-snippet-badge')).toContainText(file);
    await expect(agent.getByRole('button', { name: 'Send prompt' })).toBeDisabled();
    await shot('running');
    await page.getByRole('button', { name: 'Assistant', exact: true }).click();
    await expect(agent).toBeHidden();
    await page.getByRole('button', { name: 'Assistant', exact: true }).click();
    await expect(agent).toContainText('Querying LLM with context and tools');
    await page.getByTestId('agent-resize-handle').focus();
    await page.keyboard.press('ArrowLeft');
    await page.setViewportSize({ width: 1050, height: 800 });
    await expect(page.getByTestId('app-layout')).toHaveAttribute('data-band', 'narrow');
    await expect(agent).toBeHidden();
    await page.getByRole('button', { name: 'Assistant', exact: true }).click();
    await expect(agent).toBeVisible();
    await expect(agent.getByRole('button', { name: 'Send prompt' })).toBeVisible();
    await shot('narrow');
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByTestId('app-layout')).toHaveAttribute('data-band', 'mobile');
    await expect(agent).toBeHidden();
    await page.getByRole('button', { name: 'Assistant', exact: true }).click();
    await expect(agent).toBeVisible();
    await expect(agent.getByTestId('agent-snippet-badge')).toBeVisible();
    await expect(agent.getByRole('button', { name: 'Send prompt' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      390
    );
    await shot('mobile');
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.getByTestId('app-layout')).toHaveAttribute('data-band', 'desktop');
    await expect(agent).toBeVisible();

    releaseModel();
    await expect(agent.getByTestId('agent-timeline')).toContainText('Tool read_file finished');
    await expect(agent.getByTestId('agent-timeline')).toContainText('Tool write_file finished');
    await expect(agent.getByTestId('agent-outcome')).toContainText('Awaiting review');
    expect(verifiedPrompt).toBe(true);
    expect(verifiedRead).toBe(true);
    expect(verifiedStage).toBe(true);
    expect(modelCalls).toBe(3);
    expect(await readFile(join(root, file), 'utf8')).toBe(original);
    // The panel shows the result first and saves it right after.
    await expect
      .poll(async () => (await history.listWorkspaceTasks(workspace)).map(({ status }) => status))
      .toEqual(['awaiting_review']);
    const summaries = await history.listWorkspaceTasks(workspace);
    await shot('review');
    await agent.getByTestId('review-diff-button').click();
    await expect(page.getByTestId('diff-review-modal')).toBeVisible();
    await expect(page.getByTestId('accept-button')).toBeEnabled();
    await expect(
      page.getByTestId('diff-review-modal').locator('.monaco-diff-editor')
    ).toBeVisible();
    await expect(
      page.getByTestId('diff-review-modal').locator('.monaco-diff-editor .view-lines').first()
    ).toContainText('Hello');
    await shot('pending-desktop');
    await page.setViewportSize({ width: 740, height: 700 });
    await shot('pending-narrow');
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByTestId('accept-button')).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      390
    );
    await shot('pending-mobile');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByTestId('reject-button').click();
    await page.getByTestId('confirm-reject-button').click();
    await expect(
      page.getByTestId('diff-review-modal').getByText('Rejected', { exact: true })
    ).toBeVisible();
    await shot('rejected-desktop');
    await page.getByRole('button', { name: 'Return to editor' }).click();
    await expect(page.getByTestId('diff-review-modal')).toBeHidden();
    await expect(agent.getByTestId('agent-outcome')).toContainText('Changes rejected');
    expect(await readFile(join(root, file), 'utf8')).toBe(original);
    await page
      .getByText('Rejected changes to greeting.ts', { exact: true })
      .waitFor({ state: 'hidden' });
    await agent.getByRole('button', { name: 'New conversation' }).click();
    await agent.getByTestId('agent-history-tab').click();
    await expect(agent.getByTestId('history-task-item')).toHaveCount(1);
    await shot('history');
    await agent.getByTestId('history-task-item').click();
    await expect(agent.getByTestId('agent-review-card')).toContainText('Changes rejected');
    await agent.getByRole('button', { name: 'New conversation' }).click();

    const prompt = agent.getByRole('textbox', { name: 'Agent prompt' });
    await prompt.fill('Prepare the greeting again');
    await agent.getByRole('button', { name: 'Send prompt' }).click();
    await expect(agent.getByTestId('agent-outcome')).toContainText('Awaiting review');
    await agent.getByTestId('review-diff-button').click();
    await expect(page.getByTestId('accept-button')).toBeEnabled();
    await page.getByTestId('accept-button').focus();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('diff-review-modal')).toBeHidden();
    await expect(agent.getByTestId('review-diff-button')).toBeFocused();
    await agent.getByTestId('review-diff-button').click();
    await expect(page.getByTestId('accept-button')).toBeEnabled();
    const writesBefore = frontendWrites;
    await page.getByTestId('accept-button').click();
    await expect(
      page.getByTestId('diff-review-modal').getByText('Applied', { exact: true })
    ).toBeVisible();
    expect(await readFile(join(root, file), 'utf8')).toBe(changed);
    await shot('applied-desktop');
    await page.getByRole('button', { name: 'Return to editor' }).click();
    await expect(agent.getByTestId('agent-outcome')).toContainText('Changes accepted');
    expect(frontendWrites).toBe(writesBefore);
    await expect(editor).toContainText('Welcome to Co-Vibe');
    await editor.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.insertText('// retained workspace draft');
    await expect(editor).toContainText('retained workspace draft');
    await agent.getByRole('button', { name: 'New conversation' }).click();

    await writeFile(join(root, multiFile), multiOriginal);
    await execGit(['init']);
    await execGit(['config', 'user.name', 'Review fixture']);
    await execGit(['config', 'user.email', 'review@example.invalid']);
    await execGit(['config', 'core.autocrlf', 'false']);
    await execGit(['add', file, multiFile]);
    await execGit(['commit', '-m', 'Review base']);
    await prompt.fill('Review separate changes');
    await agent.getByRole('button', { name: 'Send prompt' }).click();
    await expect(agent.getByTestId('agent-outcome')).toContainText('Awaiting review');
    await agent.getByTestId('review-diff-button').click();
    const review = page.getByTestId('diff-review-modal');
    await expect(
      review.getByRole('checkbox', { name: 'Include hunk 2 of ' + multiFile })
    ).toBeEnabled();
    await expect(review.locator('.monaco-diff-editor')).toBeVisible();
    await review.getByRole('checkbox', { name: 'Include hunk 2 of ' + multiFile }).uncheck();
    await expect(review).toContainText('1 of 2 hunks selected');
    await expect(
      review.getByRole('checkbox', { name: 'Include ' + multiFile, exact: true })
    ).toHaveJSProperty('indeterminate', true);
    await shot('partial-desktop');
    await review.getByTestId('close-modal-button').click();
    await agent.getByTestId('review-diff-button').click();
    await expect(
      review.getByRole('checkbox', { name: 'Include hunk 2 of ' + multiFile })
    ).not.toBeChecked();
    await review.getByTestId('accept-button').click();
    await expect(review.getByText('Applied', { exact: true })).toBeVisible();
    await review.getByRole('button', { name: 'Return to editor' }).click();
    expect(await readFile(join(root, multiFile), 'utf8')).toBe(multiPartial);
    expect(await readFile(join(root, file), 'utf8')).toBe(changed);
    await expect(editor).toContainText('retained workspace draft');
    expect(frontendWrites).toBe(writesBefore);
    await expect(agent.getByTestId('agent-review-card')).toContainText('Applied selected hunks');
    await agent.getByRole('button', { name: 'New conversation' }).click();

    await execGit(['add', multiFile]);
    await execGit(['commit', '-m', 'Apply selected hunk']);
    await prompt.fill('Prepare stale proposal');
    await agent.getByRole('button', { name: 'Send prompt' }).click();
    await expect(agent.getByTestId('agent-outcome')).toContainText('Awaiting review');
    const human = multiPartial.replace('feature18: false', 'feature18: "human edit"');
    await writeFile(join(root, multiFile), human);
    await agent.getByTestId('review-diff-button').click();
    await expect(review.getByTestId('accept-button')).toBeEnabled();
    await review.getByTestId('accept-button').click();
    await expect(review.getByText('Conflict detected', { exact: true })).toBeVisible();
    expect(await readFile(join(root, multiFile), 'utf8')).toBe(human);
    await shot('conflict-desktop');
    await review.getByTestId('close-modal-button').click();
    await expect(agent.getByTestId('agent-outcome')).toContainText('Conflicted');
    await agent.getByRole('button', { name: 'New conversation' }).click();
    await prompt.fill('Explain the greeting');
    await prompt.press('Shift+Enter');
    await expect(prompt).toHaveValue('Explain the greeting\n');
    await prompt.press('Enter');
    await expect(agent.getByTestId('agent-timeline')).toContainText(
      'The greeting constant stores the text returned to the interface.'
    );
    await expect(agent.getByTestId('agent-outcome')).toContainText('Response complete');
    await shot('completed');
    await agent.getByRole('button', { name: 'New conversation' }).click();
    await prompt.fill('Wait until stopped');
    await agent.getByRole('button', { name: 'Send prompt' }).click();
    await expect(agent.getByTestId('agent-timeline')).toContainText('Querying LLM');
    await agent.getByTestId('agent-stop-button').click();
    await expect(agent.getByTestId('agent-outcome')).toContainText('Cancelled');
    await expect(agent.getByTestId('agent-stop-button')).toBeHidden();
    await expect
      .poll(async () => (await history.listWorkspaceTasks(workspace))[0].status)
      .toBe('cancelled');
    await shot('cancelled');
    await agent.getByRole('button', { name: 'New conversation' }).click();
    await prompt.fill('Force provider failure');
    await agent.getByRole('button', { name: 'Send prompt' }).click();
    await expect(agent.getByTestId('agent-outcome')).toContainText('Failed');
    await expect(agent.getByRole('alert')).toContainText('Ollama API error: 503');
    await expect(prompt).toHaveValue('Force provider failure');
    await shot('failed');
    await page.setViewportSize({ width: 390, height: 420 });
    await expect(page.getByTestId('app-layout')).toHaveAttribute('data-band', 'mobile');
    await expect(agent).toBeHidden();
    await page.getByRole('button', { name: 'Assistant', exact: true }).click();
    await expect(agent).toBeVisible();
    await prompt.focus();
    await expect(agent.getByRole('button', { name: 'Send prompt' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      390
    );
    const sendBounds = await agent.getByRole('button', { name: 'Send prompt' }).boundingBox();
    expect(sendBounds!.y + sendBounds!.height).toBeLessThanOrEqual(420);
    await shot('compact-mobile');
    expect(errors).toEqual([]);
  } finally {
    releaseModel();
    await close(runtime);
    await close(model);
    process.chdir(previousCwd);
    for (const key of envNames) {
      const old = previousEnv[key];
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    }
    const cleanup = resolve(tempRoot);
    if (
      cleanup.startsWith(resolve(tmpdir()) + sep) &&
      basename(cleanup).startsWith('covibe-task10-')
    )
      await rm(cleanup, { recursive: true, force: true });
  }
});
