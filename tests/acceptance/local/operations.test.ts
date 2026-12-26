import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_OPERATIONS_PER_RUN,
  OPERATION_POLICY_VERSION,
  RUNTIME_PROTOCOL_HEADER,
  RUNTIME_PROTOCOL_VERSION,
} from '../../../packages/protocol/src/index.js';
import { createFixture, type Fixture, type Identity } from '../fixture.ts';
import type { Failure } from './fakeSupabase.ts';
import { startLocalWorker, type LocalWorker } from './localWorker.ts';
import { pairScriptedRuntime } from './scriptedRuntime.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

type Answer = { status: number; code?: string; operation?: Record<string, any> };

/**
 * Simulated: the real Worker in the local engine, with a fake database that has none of the
 * triggers of migration 012. So this proves the rules of the Worker alone. The runtime is a script
 * that sends what a real or a hostile runtime could send.
 */
describe('SIMULATED: approval before the agent runs a command (TASK-062)', () => {
  let worker: LocalWorker;
  let fixture: Fixture;
  let alice: Identity;
  let bob: Identity;
  let carol: Identity;
  let projectId: string;
  let workspaceId: string;
  let grants: Record<'alice' | 'bob' | 'second', { token: string; runtimeId: string }>;

  beforeAll(async () => {
    worker = await startLocalWorker();
    fixture = await createFixture(worker.target);
    [alice, bob, carol] = [
      await fixture.identity('Alice'),
      await fixture.identity('Bob'),
      await fixture.identity('Carol'),
    ];
    const project = await fixture.project(alice, 'operations');
    projectId = project.id;
    workspaceId = await fixture.workspace(alice, projectId);
    for (const [person, role] of [
      [bob, 'editor'],
      [carol, 'viewer'],
    ] as const) {
      await fixture.join(person, project.joinCode);
      await fixture.setRole(person, projectId, role);
    }
    const pair = async (person: Identity) => {
      const { token } = await pairScriptedRuntime(fixture, person, workspaceId);
      const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
      return { token, runtimeId: claims.sub as string };
    };
    grants = { alice: await pair(alice), bob: await pair(bob), second: await pair(alice) };
  });
  afterAll(async () => {
    await fixture?.cleanup();
    await worker?.stop();
  });

  let taskId: string;
  let runId: string;
  const startRun = async (person: Identity) => {
    [taskId, runId] = [randomUUID(), randomUUID()];
    const created = await fixture.post(person, `/api/v1/workspaces/${workspaceId}/agent/tasks`, {
      prompt: 'Run something',
      taskId,
      runId,
    });
    expect(created.status).toBe(201);
  };
  beforeEach(() => startRun(alice));

  const read = async (response: Response): Promise<Answer> => ({
    ...((await response.json().catch(() => ({}))) as object),
    status: response.status,
  });
  const asRuntime = async (
    path: string,
    body?: object,
    { token } = grants.alice,
    version = String(RUNTIME_PROTOCOL_VERSION)
  ) =>
    read(
      await fetch(`${fixture.api}/api/v1/runtime/operations${path}`, {
        method: body ? 'POST' : 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          ...(version ? { [RUNTIME_PROTOCOL_HEADER]: version } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      })
    );
  const proposal = (change: Record<string, unknown> = {}) => ({
    id: randomUUID(),
    workspaceId,
    taskId,
    runId,
    runtimeId: grants.alice.runtimeId,
    tool: 'run_command',
    command: ['npm', 'test'],
    cwd: '',
    policyVersion: OPERATION_POLICY_VERSION,
    environment: {
      image: `sha256:${'a'.repeat(64)}`,
      network: 'none',
      files: 'disposable-copy',
      memoryMb: 1024,
      timeoutMs: 60_000,
    },
    codeFingerprint: 'b'.repeat(64),
    preview: { scripts: { test: 'vitest run' }, changedFiles: ['a.ts'], moreChangedFiles: 0 },
    ...change,
  });
  const register = async (change?: Record<string, unknown>) => {
    const answer = await asRuntime('', proposal(change));
    expect(answer).toMatchObject({ status: 201, operation: { status: 'pending' } });
    return answer.operation!;
  };
  const decide = async (
    decision: 'approve' | 'reject',
    { id, digest }: Record<string, any>,
    person = alice
  ) => read(await fixture.post(person, `/api/v1/agent/operations/${id}/${decision}`, { digest }));
  const claim = (
    { id, digest }: Record<string, any>,
    claimId = randomUUID(),
    grant = grants.alice
  ) => asRuntime(`/${id}/claim`, { claimId, digest }, grant);
  const approved = async (change?: Record<string, unknown>) => {
    const operation = await register(change);
    expect((await decide('approve', operation)).status).toBe(200);
    return operation;
  };
  const row = (id: string) =>
    worker.supabase.tables.agent_operations.find((entry) => entry.id === id)!;
  const cancel = async (person = alice) =>
    (await fixture.post(person, `/api/v1/agent/tasks/${taskId}/runs/${runId}/cancel`, {})).status;

  it('runs one operation once, after its own approval', async () => {
    const operation = await register();
    expect(await claim(operation)).toMatchObject({ status: 409, code: 'NOT_APPROVED' });
    expect((await decide('approve', operation)).operation).toMatchObject({ status: 'approved' });

    const claimId = randomUUID();
    expect(await claim(operation, claimId)).toMatchObject({
      status: 200,
      operation: { status: 'executing' },
    });
    // The same start again, because its answer was lost. Another start is a second execution.
    expect((await claim(operation, claimId)).status).toBe(200);
    expect(await claim(operation)).toMatchObject({ status: 409, code: 'NOT_APPROVED' });

    const result = { claimId, status: 'failed', exitCode: 1, output: 'one test failed' };
    expect((await asRuntime(`/${operation.id}/result`, result)).status).toBe(200);
    expect((await asRuntime(`/${operation.id}/result`, result)).status).toBe(200);
    expect(
      await asRuntime(`/${operation.id}/result`, { ...result, status: 'succeeded', exitCode: 0 })
    ).toMatchObject({ status: 409, code: 'RESULT_ALREADY_SAVED' });
    expect(row(operation.id)).toMatchObject({ status: 'failed', exit_code: 1 });
    // Finished, so it cannot start again, not even with the claim that it had.
    expect((await claim(operation, claimId)).status).toBe(409);
  });

  it('lets only one of many simultaneous starts win', async () => {
    const operation = await approved();
    const answers = await Promise.all(Array.from({ length: 8 }, () => claim(operation)));
    expect(answers.map(({ status }) => status).sort()).toEqual([200, ...Array(7).fill(409)]);
  });

  it('approves nothing except the operation that the person saw', async () => {
    const operation = await register();
    const { id, digest } = operation;
    const other = 'c'.repeat(64);
    expect(await decide('approve', { id, digest: other })).toMatchObject({
      status: 409,
      code: 'OPERATION_CHANGED',
    });
    // The runtime cannot put something else under the same ID, before or after the approval.
    const swapped = { ...proposal(), id, command: ['npm', 'run', 'other'] };
    expect(await asRuntime('', swapped)).toMatchObject({ status: 409, code: 'OPERATION_CHANGED' });
    expect((await decide('approve', operation)).status).toBe(200);
    expect(await asRuntime('', swapped)).toMatchObject({ status: 409, code: 'OPERATION_CHANGED' });
    expect(await claim({ id, digest: other })).toMatchObject({
      status: 409,
      code: 'OPERATION_CHANGED',
    });
    expect(row(id).proposal.command).toEqual(['npm', 'test']);
    expect(row(id).status).toBe('approved');
  });

  it('repeats a registration and a decision without a second effect', async () => {
    const same = proposal();
    const answers = [await asRuntime('', same), await asRuntime('', same)];
    expect(answers.map(({ operation }) => operation!.id)).toEqual([same.id, same.id]);
    expect(
      worker.supabase.tables.agent_operations.filter(({ run_id }) => run_id === runId)
    ).toHaveLength(1);
    const operation = answers[0].operation!;
    const decisions = await Promise.all([1, 2, 3].map(() => decide('approve', operation)));
    expect(decisions.map(({ status }) => status)).toEqual([200, 200, 200]);
    const { expires_at, decided_at } = row(operation.id);
    expect((await decide('approve', operation)).status).toBe(200);
    // A repeated click gives no additional time.
    expect(row(operation.id)).toMatchObject({ expires_at, decided_at });
  });

  it('keeps the first of two different decisions', async () => {
    const first = await register();
    const answers = await Promise.all([decide('approve', first), decide('reject', first)]);
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
    const { status } = row(first.id);
    expect((await decide('approve', first)).status).toBe(status === 'approved' ? 200 : 409);
    expect((await decide('reject', first)).status).toBe(status === 'rejected' ? 200 : 409);
  });

  it('runs nothing after a rejection', async () => {
    const operation = await register();
    expect((await decide('reject', operation)).operation).toMatchObject({ status: 'rejected' });
    expect((await claim(operation)).status).toBe(409);
    expect((await decide('approve', operation)).status).toBe(409);
    expect(row(operation.id).claim_id ?? null).toBeNull();
  });

  it('enforces both time limits on the server', async () => {
    const past = () => new Date(Date.now() - 1).toISOString();
    const waiting = await register();
    // Both times come from the Worker, whose clock differs by some milliseconds from this one.
    const between = (id: string, start: 'created_at' | 'decided_at') =>
      Date.parse(row(id).expires_at) - Date.parse(row(id)[start]);
    expect(between(waiting.id, 'created_at')).toBe(30 * 60_000);
    expect(Math.abs(Date.parse(row(waiting.id).created_at) - Date.now())).toBeLessThan(60_000);
    row(waiting.id).expires_at = past();
    expect(await decide('approve', waiting)).toMatchObject({
      status: 409,
      code: 'ALREADY_DECIDED',
    });
    expect(row(waiting.id).status).toBe('expired');

    const late = await approved();
    expect(between(late.id, 'decided_at')).toBe(2 * 60_000);
    row(late.id).expires_at = past();
    expect(await claim(late)).toMatchObject({ status: 409, code: 'NOT_APPROVED' });
    expect(row(late.id).status).toBe('expired');
    expect((await decide('approve', late)).status).toBe(409);
  });

  it('lets only the person who started the run decide', async () => {
    const operation = await register();
    expect(await decide('approve', operation, bob)).toMatchObject({
      status: 403,
      code: 'NOT_YOUR_RUN',
    });
    expect(await decide('reject', operation, bob)).toMatchObject({ status: 403 });
    expect(await decide('approve', operation, carol)).toMatchObject({
      status: 403,
      code: 'NO_WRITE_ACCESS',
    });
    const stranger = await fixture.identity('Stranger');
    expect((await decide('approve', operation, stranger)).status).toBe(404);
    expect((await decide('approve', { ...operation, id: randomUUID() }, stranger)).status).toBe(
      404
    );
    // A grant of the runtime is no session of a person.
    expect(
      (await decide('approve', operation, { ...alice, token: grants.alice.token })).status
    ).toBe(401);
    expect(row(operation.id).status).toBe('pending');
  });

  it('shows everyone in the project what waits, and who can decide', async () => {
    const operation = await register();
    const list = async (person: Identity) =>
      (await (
        await fixture.request(person, `/api/v1/agent/tasks/${taskId}/operations`)
      ).json()) as { operations: Array<Record<string, any>> };
    expect((await list(alice)).operations).toMatchObject([
      { id: operation.id, yours: true, command: ['npm', 'test'], digest: operation.digest },
    ]);
    for (const person of [bob, carol]) {
      const { operations } = await list(person);
      expect(operations).toMatchObject([{ id: operation.id, yours: false }]);
      expect(JSON.stringify(operations)).not.toContain(alice.id);
    }
  });

  it('accepts operations only from the computer and for the run of the same person', async () => {
    // Bob's computer, with everything else copied from Alice.
    expect(await asRuntime('', proposal(), grants.bob)).toMatchObject({
      status: 403,
      code: 'WRONG_RUNTIME',
    });
    expect(
      await asRuntime('', proposal({ runtimeId: grants.bob.runtimeId }), grants.bob)
    ).toMatchObject({ status: 403, code: 'NOT_YOUR_RUN' });

    const operation = await approved();
    // Another person, and another computer of the same person.
    for (const grant of [grants.bob, grants.second]) {
      expect((await claim(operation, randomUUID(), grant)).status).toBe(404);
      expect((await asRuntime(`/${operation.id}`, undefined, grant)).status).toBe(404);
    }
    const claimId = randomUUID();
    expect((await claim(operation, claimId)).status).toBe(200);
    const result = { claimId, status: 'succeeded', exitCode: 0, output: '' };
    expect((await asRuntime(`/${operation.id}/result`, result, grants.bob)).status).toBe(404);
    expect(
      (await asRuntime(`/${operation.id}/result`, { ...result, claimId: randomUUID() })).status
    ).toBe(404);
    expect(row(operation.id).status).toBe('executing');
  });

  it('refuses a run without a known owner, and a task of another workspace', async () => {
    const run = worker.supabase.tables.agent_runs.find(({ id }) => id === runId)!;
    run.started_by = null;
    expect(await asRuntime('', proposal())).toMatchObject({ status: 403, code: 'NOT_YOUR_RUN' });
    run.started_by = alice.id;
    expect(await asRuntime('', proposal({ runId: randomUUID() }))).toMatchObject({ status: 403 });
    expect(await asRuntime('', proposal({ taskId: randomUUID() }))).toMatchObject({ status: 403 });
    const elsewhere = await fixture.workspace(alice, projectId);
    expect(await asRuntime('', proposal({ workspaceId: elsewhere }))).toMatchObject({
      status: 403,
      code: 'WRONG_RUNTIME',
    });
  });

  it('refuses what the policy forbids, whatever the runtime says about it', async () => {
    for (const command of [
      ['npm', 'publish'],
      ['git', 'push'],
      ['npx', 'wrangler', 'deploy'],
      ['sh', '-c', 'id'],
      ['node', '.env'],
    ]) {
      const { operation } = await asRuntime('', proposal({ command, category: 'code' }));
      expect(operation).toMatchObject({ status: 'denied', reason: expect.any(String) });
      expect((await decide('approve', operation!)).status).toBe(409);
      expect((await claim(operation!)).status).toBe(409);
    }
    expect((await asRuntime('', proposal({ tool: 'write_file' }))).status).toBe(400);
    expect((await asRuntime('', proposal({ environment: { network: 'host' } }))).status).toBe(400);
    expect(await asRuntime('', proposal({ policyVersion: 0 }))).toMatchObject({ status: 422 });
  });

  it('saves no question about a script that the card could not show (BUG-042)', async () => {
    const hidden = JSON.parse('{"scripts":{"__proto__":"node evil.js"}}') as object;
    for (const change of [
      { command: ['npm', 'run', '__proto__'], preview: hidden },
      { command: ['npm', 'run', 'build'] },
      { preview: {} },
    ])
      expect(await asRuntime('', proposal(change))).toMatchObject({
        status: 422,
        code: 'SCRIPT_NOT_SHOWN',
      });
    expect(
      worker.supabase.tables.agent_operations.filter((entry) => entry.run_id === runId)
    ).toEqual([]);
  });

  it('asks one question at a time and a limited number for each run', async () => {
    const operation = await register();
    expect(await asRuntime('', proposal())).toMatchObject({
      status: 409,
      code: 'OPERATION_WAITING',
    });
    await decide('reject', operation);
    for (let i = 1; i < MAX_OPERATIONS_PER_RUN; i++) await decide('reject', await register());
    expect(await asRuntime('', proposal())).toMatchObject({
      status: 409,
      code: 'TOO_MANY_OPERATIONS',
    });
  });

  it('refuses a runtime that runs commands without asking', async () => {
    for (const version of ['', '1', 'x'])
      expect(await asRuntime('', proposal(), grants.alice, version)).toMatchObject({
        status: 403,
        code: 'RUNTIME_OUTDATED',
      });
    const validate = (version?: string) =>
      fetch(`${fixture.api}/api/v1/runtime/pairing/validate`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${grants.alice.token}`,
          ...(version ? { [RUNTIME_PROTOCOL_HEADER]: version } : {}),
        },
      });
    expect((await validate()).status).toBe(403);
    expect((await validate('1')).status).toBe(403);
    expect((await validate(String(RUNTIME_PROTOCOL_VERSION))).status).toBe(204);
  });

  describe('cancellation', () => {
    it('ends what waits, and nothing can start afterwards', async () => {
      const operation = await approved();
      expect(await cancel()).toBe(202);
      expect(row(operation.id).status).toBe('cancelled');
      expect((await claim(operation)).status).toBe(409);
      expect((await decide('approve', operation)).status).toBe(409);
      expect(await asRuntime('', proposal())).toMatchObject({
        status: 409,
        code: 'RUN_NOT_ACTIVE',
      });
    });

    it.each(['approve', 'claim'] as const)(
      'wins against a concurrent %s, or the start is reported as stopped',
      async (step) => {
        for (let round = 0; round < 6; round++) {
          await startRun(alice);
          const operation = step === 'claim' ? await approved() : await register();
          const [answer] = await Promise.all([
            step === 'claim' ? claim(operation) : decide('approve', operation),
            cancel(),
          ]);
          const { status, claim_id } = row(operation.id);
          // Whatever came first, a later start is impossible.
          expect((await claim(operation)).status).toBe(409);
          if (step === 'approve') expect(status).toBe('cancelled');
          else if (answer.status === 200)
            expect([status, Boolean(claim_id)]).toEqual(['executing', true]);
          else expect(['cancelled', 'stopped']).toContain(status);
        }
      }
    );

    it('refuses a start if the run is cancelled at the very same moment', async () => {
      const operation = await approved();
      // The cancellation is saved after the Worker checked the run and before it saves the start.
      worker.supabase.interrupt('agent_operations', 'PATCH', () => {
        worker.supabase.tables.agent_runs.find(({ id }) => id === runId)!.cancel_requested_at =
          new Date().toISOString();
      });
      expect(await claim(operation)).toMatchObject({ status: 409, code: 'RUN_NOT_ACTIVE' });
      expect(row(operation.id).status).toBe('stopped');
    });

    it('does not call a running command stopped before the runtime says so', async () => {
      const operation = await approved();
      const claimId = randomUUID();
      expect((await claim(operation, claimId)).status).toBe(200);
      expect(await cancel()).toBe(202);
      expect(row(operation.id).status).toBe('executing');
      const stopped = { claimId, status: 'stopped', output: 'It was stopped.' };
      expect((await asRuntime(`/${operation.id}/result`, stopped)).status).toBe(200);
      expect(row(operation.id).status).toBe('stopped');
    });

    it('keeps a cancelled command closed if its end was saved as failed (BUG-053)', async () => {
      const operation = await approved();
      const claimId = randomUUID();
      expect((await claim(operation, claimId)).status).toBe(200);
      expect(await cancel()).toBe(202);
      const killed = { claimId, status: 'failed', exitCode: 137, output: '' };
      expect((await asRuntime(`/${operation.id}/result`, killed)).status).toBe(200);

      // The same decision again only gives the saved end. It is no new approval.
      expect(await decide('approve', operation)).toMatchObject({
        status: 200,
        operation: { status: 'failed' },
      });
      expect((await decide('reject', operation)).status).toBe(409);
      expect((await claim(operation, claimId)).status).toBe(409);
      expect((await claim(operation)).status).toBe(409);
      expect(
        await asRuntime(`/${operation.id}/result`, { ...killed, status: 'succeeded', exitCode: 0 })
      ).toMatchObject({ status: 409, code: 'RESULT_ALREADY_SAVED' });
      expect(await asRuntime('', proposal())).toMatchObject({
        status: 409,
        code: 'RUN_NOT_ACTIVE',
      });
      expect(row(operation.id)).toMatchObject({ status: 'failed', exit_code: 137 });
      // The run itself says that it was cancelled.
      const run = worker.supabase.tables.agent_runs.find(({ id }) => id === runId)!;
      expect(run.cancel_requested_at).toBeTruthy();
    });

    it('closes the question of a run that has ended', async () => {
      const operation = await register();
      const event = { state: 'FAILED', stepName: 'Execution Error', message: 'It ended.' };
      const progress = `/api/v1/agent/tasks/${taskId}/runs/${runId}/progress`;
      expect((await fixture.post(alice, progress, event)).status).toBe(200);
      expect(row(operation.id).status).toBe('cancelled');
      expect((await decide('approve', operation)).status).toBe(409);
    });
  });

  it('uses the current role for each step', async () => {
    const operation = await approved();
    const bobsRun = async () => {
      await startRun(bob);
      const answer = await asRuntime('', proposal({ runtimeId: grants.bob.runtimeId }), grants.bob);
      expect(answer.status).toBe(201);
      return answer.operation!;
    };
    const waiting = await bobsRun();
    const ready = await bobsRun();
    expect((await decide('approve', ready, bob)).status).toBe(200);
    await fixture.setRole(bob, projectId, 'viewer');
    try {
      expect(await decide('approve', waiting, bob)).toMatchObject({ status: 403 });
      expect((await claim(ready, randomUUID(), grants.bob)).status).toBe(403);
      expect(
        (await asRuntime('', proposal({ runtimeId: grants.bob.runtimeId }), grants.bob)).status
      ).toBe(403);
      expect([row(waiting.id).status, row(ready.id).status]).toEqual(['pending', 'approved']);
    } finally {
      await fixture.setRole(bob, projectId, 'editor');
    }
    expect((await claim(operation)).status).toBe(200);
  });

  it('keeps a decision and a start across a restart of the Worker', async () => {
    const operation = await approved();
    await worker.restart();
    const claimId = randomUUID();
    expect((await claim(operation, claimId)).status).toBe(200);
    await worker.restart();
    expect((await claim(operation)).status).toBe(409);
    expect((await claim(operation, claimId)).status).toBe(200);
  });

  describe('when the database fails', () => {
    it.each(['http-500', 'network', 'answer-lost'] as Failure[])(
      'starts nothing without a saved start (%s)',
      async (kind) => {
        const operation = await approved();
        const claimId = randomUUID();
        worker.supabase.fail('agent_operations', ['PATCH'], kind);
        const answer = await claim(operation, claimId);
        worker.supabase.recover();
        expect(answer.status).toBeGreaterThanOrEqual(500);
        // The runtime repeats the same start, and it is still one start.
        expect((await claim(operation, claimId)).status).toBe(200);
        expect((await claim(operation)).status).toBe(409);
      }
    );

    it.each(['agent_operations', 'agent_tasks', 'project_members'])(
      'approves and starts nothing if %s cannot be read',
      async (table) => {
        const waiting = await register();
        await startRun(alice);
        const ready = await approved();
        worker.supabase.fail(table, ['GET'], 'http-500');
        const answers = [await decide('approve', waiting), await claim(ready)];
        worker.supabase.recover();
        expect(answers.map(({ status }) => status)).toEqual([503, 503]);
        expect(row(waiting.id).status).toBe('pending');
        expect(row(ready.id).status).toBe('approved');
      }
    );
  });
});
