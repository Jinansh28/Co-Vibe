import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { until } from '../acceptance/fixture.ts';
import { startFakeDocker } from '../acceptance/local/fakeDocker.ts';
import type { LocalWorker } from '../acceptance/local/localWorker.ts';
import { withLocalRuntimes } from '../acceptance/local/withLocalRuntimes.ts';
import type { TwoRuntimes } from '../acceptance/scenarios/independentRuntimes.ts';

/**
 * The real website in Chromium, the real Worker and its objects in the local Workers engine, and
 * real runtime processes with files and Git. Simulated: sign-in, the database, the AI model and
 * Docker, so a command only seems to run.
 * The editor's live room is a stub. Requests are forwarded, so this proves nothing about CORS.
 *
 * Start the website first, so that it cannot use the addresses of a real project:
 * VITE_API_URL=http://localhost:5173 VITE_SUPABASE_URL=http://supabase.invalid
 * VITE_RUNTIME_URL=http://127.0.0.1:7890 pnpm --filter @co-vibe/web dev
 */
test.describe('SIMULATED: decisions, approvals and cancellation in the browser (TASK-062)', () => {
  test.skip(process.env.COVIBE_LIVE_AGENT !== '1', 'Needs the local website. It is opt-in.');
  test.describe.configure({ mode: 'serial', timeout: 150_000 });

  let docker: Awaited<ReturnType<typeof startFakeDocker>>;
  const before = process.env.DOCKER_HOST;
  test.beforeAll(async () => {
    docker = await startFakeDocker(() => ({ stdout: 'it worked\n' }));
    process.env.DOCKER_HOST = docker.host;
  });
  test.beforeEach(() => docker.reset());
  test.afterAll(async () => {
    if (before === undefined) delete process.env.DOCKER_HOST;
    else process.env.DOCKER_HOST = before;
    await docker?.stop();
  });

  type Setup = Awaited<ReturnType<typeof open>>;
  const withBrowser = (page: Page, use: (setup: Setup) => Promise<void>) =>
    withLocalRuntimes(async (two, worker) => {
      try {
        await use(await open(page, two, worker));
      } finally {
        await page.unrouteAll({ behavior: 'ignoreErrors' });
      }
    });

  async function open(page: Page, two: TwoRuntimes, worker: LocalWorker) {
    const { alice, bob, fixture, workspaceId, model } = two;
    const user = {
      id: alice.actor.id,
      email: alice.actor.email,
      aud: 'authenticated',
      role: 'authenticated',
      app_metadata: {},
      user_metadata: { full_name: 'Alice' },
      created_at: new Date().toISOString(),
    };
    const session = {
      access_token: alice.actor.token,
      refresh_token: 'local-fixture',
      token_type: 'bearer',
      expires_in: 3600,
      user,
    };
    const site = new URL(test.info().project.use.baseURL!).origin;
    const escaped: string[] = [];
    await page.routeWebSocket(/\/room/, (socket) => {
      socket.onMessage(() => {});
      socket.send(Buffer.from([0, 1, 2, 0, 0]));
    });
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      const rest = url.pathname + url.search;
      if (url.pathname.startsWith('/auth/v1/token')) return route.fulfill({ json: session });
      if (url.pathname.startsWith('/auth/v1/')) return route.fulfill({ json: user });
      if (url.port === '7890') return route.continue({ url: alice.runtime.url + rest });
      if (url.origin === site)
        return route.continue(
          url.pathname.startsWith('/api/') ? { url: fixture.api + rest } : undefined
        );
      if (['data:', 'blob:'].includes(url.protocol)) return route.continue();
      escaped.push(url.origin);
      return route.abort();
    });

    const agent = page.getByTestId('agent-panel');
    const review = page.getByTestId('diff-review-modal');
    const outcome = agent.getByTestId('agent-outcome');
    const file = path.join(alice.computer.root, 'shared.txt');
    const { tables } = worker.supabase;

    const enterWorkspace = () => page.getByRole('button', { name: /^Open workspace for/ }).click();
    async function connect() {
      const badge = page.getByTestId('runtime-status-badge');
      const dialog = page.getByTestId('runtime-connection-dialog');
      await badge.click();
      const challenge = page.waitForResponse((response) =>
        response.url().endsWith('/runtime/pairing')
      );
      await dialog.getByRole('button', { name: 'Connect Runtime', exact: true }).click();
      alice.runtime.type(((await (await challenge).json()) as { code: string }).code);
      await expect(badge).toHaveAttribute('data-connection-state', 'connected');
      await dialog.getByRole('button', { name: 'Close', exact: true }).click();
      await until(
        'the Worker to reach the new connection',
        async () =>
          (await fixture.request(alice.actor, `/api/v1/workspaces/${workspaceId}/status`))
            .status === 200
      );
    }

    await page.goto('/');
    await page.locator('#email').fill(user.email);
    await page.locator('#password').fill('local-fixture');
    await page.getByRole('button', { name: 'Sign In', exact: true }).click();
    await enterWorkspace();
    // Loading the workspace closes an open dialog, and is over before this message is.
    await page.getByText('Successfully signed in!', { exact: true }).waitFor({ state: 'hidden' });
    await connect();
    await expect(agent).toBeVisible();

    return {
      agent,
      review,
      outcome,
      alice,
      bob,
      fixture,
      model,
      supabase: worker.supabase,
      connect,
      escaped,
      text: () => fs.readFileSync(file, 'utf8'),
      task: () => tables.agent_tasks.at(-1)!,
      run: () => tables.agent_runs.at(-1)!,
      change: () => tables.change_sets.at(-1)!,
      operations: () => tables.agent_operations,
      async send(prompt = 'Edit shared.txt') {
        await agent.getByRole('textbox', { name: 'Agent prompt' }).fill(prompt);
        await agent.getByRole('button', { name: 'Send prompt' }).click();
      },
      async propose() {
        await this.send();
        await expect(outcome).toContainText('Awaiting review');
        await expect.poll(() => this.task().status).toBe('awaiting_review');
      },
      async openReview() {
        await agent.getByTestId('review-diff-button').click();
        await expect(review.getByTestId('accept-button')).toBeEnabled();
      },
      decide: (person: typeof alice, action: 'accept' | 'reject') =>
        fixture.post(
          person.actor,
          `/api/v1/changesets/${tables.change_sets.at(-1)!.id}/${action}`,
          {}
        ),
      /** Reloads without the browser's own copy of the history, so only the server can answer. */
      async reopen() {
        await page.evaluate(() => {
          for (const key of Object.keys(localStorage))
            if (key.startsWith('co_vibe_agent_tasks')) localStorage.removeItem(key);
        });
        await page.reload();
        await expect(
          agent.or(page.getByRole('button', { name: /^Open workspace for/ })).first()
        ).toBeVisible();
        if (!(await agent.isVisible())) await enterWorkspace();
        await agent.getByTestId('agent-history-tab').click();
        await agent.getByTestId('history-task-item').first().click();
      },
      /** Holds the next such database write, until `release` is called. */
      hold(table: string, method: string) {
        let release!: () => void;
        let reach!: () => void;
        const released = new Promise<void>((resolve) => (release = resolve));
        const reached = new Promise<void>((resolve) => (reach = resolve));
        worker.supabase.interrupt(table, method, () => (reach(), released));
        return { reached, release };
      },
    };
  }

  test('shows a proposal and its result only once they are saved', async ({ page }) => {
    await withBrowser(page, async (at) => {
      const proposal = at.hold('change_sets', 'POST');
      await at.send();
      await proposal.reached;
      expect(at.task()).toMatchObject({ prompt: 'Edit shared.txt' });
      await expect(at.agent.getByTestId('agent-review-card')).toContainText('Not saved yet');
      await expect(at.agent.getByTestId('review-diff-button')).toHaveCount(0);
      proposal.release();
      await expect(at.outcome).toContainText('Awaiting review');
      expect(at.change()).toMatchObject({ status: 'pending' });
      expect(at.text()).toBe('shared text\n');

      await at.openReview();
      const approval = at.hold('change_sets', 'PATCH');
      await at.review.getByTestId('accept-button').click();
      await approval.reached;
      expect(at.text(), 'no file may change before the approval is saved').toBe('shared text\n');
      const result = at.hold('change_sets', 'PATCH');
      approval.release();
      await result.reached;
      // The files have the change, and the server does not know it yet.
      expect(at.text()).toBe('shared text - edited\n');
      expect(at.change()).toMatchObject({ status: 'applying', decided_by: at.alice.actor.id });
      await expect(at.review.getByText('Applying changes…')).toBeVisible();
      await expect(at.review.getByText('Applied', { exact: true })).toHaveCount(0);
      expect((await at.decide(at.bob, 'reject')).status).toBe(409);
      result.release();
      await expect(at.review.getByText('Applied', { exact: true })).toBeVisible();
      expect(at.change()).toMatchObject({ status: 'accepted' });

      await at.reopen();
      await expect(at.agent.getByTestId('agent-review-card')).toContainText('accepted', {
        ignoreCase: true,
      });
      await expect(at.agent.getByTestId('review-diff-button')).toHaveCount(0);
      expect(at.escaped).toEqual([]);
    });
  });

  test('rejects through the Worker, and a lost race changes no file', async ({ page }) => {
    await withBrowser(page, async (at) => {
      await at.propose();
      await at.openReview();
      await at.review.getByTestId('reject-button').click();
      await at.review.getByTestId('confirm-reject-button').click();
      await expect(at.review.getByText('Rejected', { exact: true })).toBeVisible();
      expect(at.change()).toMatchObject({ status: 'rejected', decided_by: at.alice.actor.id });
      expect(at.text()).toBe('shared text\n');
      await at.review.getByRole('button', { name: 'Return to editor' }).click();

      // Bob's rejection is saved while Alice's approval is on its way to the database.
      await at.agent.getByRole('button', { name: 'New conversation' }).click();
      await at.propose();
      await at.openReview();
      const approval = at.hold('change_sets', 'PATCH');
      await at.review.getByTestId('accept-button').click();
      await approval.reached;
      expect((await at.decide(at.bob, 'reject')).status).toBe(200);
      approval.release();
      await expect(at.review.getByTestId('diff-viewer-error')).toContainText('already rejected');
      await expect(at.review.getByText('Applied', { exact: true })).toHaveCount(0);
      expect(at.change()).toMatchObject({ status: 'rejected', decided_by: at.bob.actor.id });
      expect(at.text()).toBe('shared text\n');

      await at.reopen();
      await expect(at.agent.getByTestId('agent-review-card')).toContainText('rejected', {
        ignoreCase: true,
      });
      await expect(at.agent.getByTestId('review-diff-button')).toHaveCount(0);
    });
  });

  test('calls a result unconfirmed if the runtime is lost while it applies', async ({ page }) => {
    await withBrowser(page, async (at) => {
      await at.propose();
      await at.openReview();
      const { root } = at.alice.computer;
      const journal = path.join(path.dirname(root), '~journal', path.basename(root), 'changes');
      const crashed = until('the runtime to begin', () => {
        if (!fs.existsSync(journal) || !fs.readdirSync(journal).length) return false;
        return at.alice.runtime.stop().then(() => true);
      });
      await at.review.getByTestId('accept-button').click();
      await crashed;
      await expect(at.review.getByText('Result not confirmed')).toBeVisible({ timeout: 40_000 });
      await expect(at.review.getByText('Applied', { exact: true })).toHaveCount(0);
      expect(at.change()).toMatchObject({ status: 'applying' });

      at.alice.runtime = await at.alice.computer.start();
      await at.reopen();
      await at.connect();
      // The runtime compares the files with the change. It decides what really happened. If no
      // file changed, the server waits until the approval is 30 seconds old before it believes it.
      await expect(async () => {
        await at.agent.getByRole('button', { name: 'Check again' }).click({ timeout: 2_000 });
        await expect.poll(() => at.change().status, { timeout: 2_000 }).not.toBe('applying');
      }).toPass({ timeout: 60_000 });
      const applied = at.text() === 'shared text - edited\n';
      expect(applied || at.text() === 'shared text\n').toBe(true);
      expect(at.change().status).toBe(applied ? 'accepted' : 'pending');
      await expect(at.agent.getByTestId('agent-review-card')).toContainText(
        applied ? /accepted/i : 'Pending approval'
      );
    });
  });

  const RUN = 'Run ["node","shared.js","two words"]';

  test('runs a command only after the click, and only once', async ({ page }) => {
    await withBrowser(page, async (at) => {
      await at.send(RUN);
      const card = at.agent.getByTestId('agent-operation');
      await expect(card).toHaveAttribute('data-status', 'pending');
      await expect(card.locator('.ag-operation-command code')).toHaveText([
        'node',
        'shared.js',
        'two words',
      ]);
      await expect(card).toContainText('no network');
      await expect(card).toBeInViewport();
      expect(docker.commands).toEqual([]);

      const decision = at.hold('agent_operations', 'PATCH');
      await card.getByRole('button', { name: 'Run once' }).click();
      await decision.reached;
      await expect(card.getByRole('button', { name: 'Run once' })).toBeDisabled();
      expect(docker.commands, 'nothing may start before the approval is saved').toEqual([]);
      const release = docker.hold();
      decision.release();
      await expect(card).toHaveAttribute('data-status', 'executing');
      await expect(card.getByRole('button')).toHaveCount(0);
      release();
      await expect(card).toHaveAttribute('data-status', 'succeeded');
      await expect(at.outcome).toBeVisible();
      expect(docker.commands).toEqual([['node', 'shared.js', 'two words']]);

      await at.reopen();
      await expect(card).toHaveAttribute('data-status', 'succeeded');
      expect(at.operations()).toMatchObject([
        { status: 'succeeded', decided_by: at.alice.actor.id },
      ]);
      expect(at.escaped).toEqual([]);
    });
  });

  test('runs nothing after a rejection, or after a cancellation', async ({ page }) => {
    await withBrowser(page, async (at) => {
      await at.send(RUN);
      const card = at.agent.getByTestId('agent-operation');
      await card.getByRole('button', { name: 'Don’t run' }).click();
      await expect(card).toHaveAttribute('data-status', 'rejected');
      await expect(at.outcome).toBeVisible();

      await at.agent.getByRole('button', { name: 'New conversation' }).click();
      await at.send(RUN);
      await expect(card).toHaveAttribute('data-status', 'pending');
      await at.agent.getByTestId('agent-stop-button').click();
      await expect(at.outcome).toContainText('Cancelled');
      await expect(card).toHaveAttribute('data-status', 'cancelled');
      await expect(card.getByRole('button')).toHaveCount(0);
      const late = at.operations().at(-1)!;
      const answer = await at.fixture.post(
        at.alice.actor,
        `/api/v1/agent/operations/${late.id}/approve`,
        { digest: late.digest }
      );
      expect(answer.status).toBe(409);
      expect(at.operations().map(({ status }) => status)).toEqual(['rejected', 'cancelled']);
      expect(docker.commands).toEqual([]);
    });
  });

  test('shows a run as cancelled only once it has stopped', async ({ page }) => {
    await withBrowser(page, async (at) => {
      const release = at.model.hold();
      await at.send();
      await until('the agent to be busy', () => at.model.requests.length > 0);
      const stop = at.agent.getByTestId('agent-stop-button');
      const request = at.hold('agent_runs', 'PATCH');
      await stop.click();
      await request.reached;
      await expect(stop).toHaveText('Stopping…');
      await expect(at.outcome).toHaveCount(0);
      expect(at.task().status).not.toBe('cancelled');
      request.release();
      await expect(at.outcome).toContainText('Cancelled');
      await expect.poll(() => at.run().status).toBe('cancelled');
      await expect.poll(() => at.task().status).toBe('cancelled');
      release();

      // Late reports, and requests of people who may not decide about this run.
      const { alice, bob, fixture } = at;
      const task = `/api/v1/agent/tasks/${at.task().id}`;
      const done = { state: 'SUCCESS', stepName: 'Task Complete', message: 'Late' };
      await fixture.post(alice.actor, `${task}/runs/${at.run().id}/progress`, done);
      const late = { status: 'completed', runId: at.run().id };
      expect((await fixture.post(alice.actor, `${task}/status`, late, 'PATCH')).status).toBe(409);
      const stranger = await fixture.identity('Stranger');
      const elsewhere = await fixture.workspace(
        stranger,
        (await fixture.project(stranger, 'elsewhere')).id
      );
      expect((await fixture.request(stranger, task)).status).toBe(403);
      const cancel = `${task}/runs/${at.run().id}/cancel`;
      expect((await fixture.post(stranger, cancel, {})).status).toBe(403);
      const others = await fixture.request(
        bob.actor,
        `/api/v1/workspaces/${elsewhere}/agent/tasks`
      );
      expect(others.status).toBe(403);
      expect(at.task().status).toBe('cancelled');

      await at.reopen();
      await expect(at.outcome).toContainText('Cancelled');
      expect(at.model.requests).toHaveLength(1);
      expect(at.text()).toBe('shared text\n');
      expect(at.escaped).toEqual([]);
    });
  });
});
