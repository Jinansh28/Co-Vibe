import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createFixture, type Fixture, type Identity } from '../fixture.ts';
import type { Failure } from './fakeSupabase.ts';
import { startLocalWorker, type LocalWorker } from './localWorker.ts';

vi.setConfig({ testTimeout: 45_000, hookTimeout: 45_000 });

interface Answer {
  status: number;
  code?: string;
  message?: string;
}

/**
 * Simulated: the real Worker in the local engine, with a fake Supabase that fails on request.
 * `failedWrites.test.ts` covers every single write. These tests cover what depends on several.
 */
describe('SIMULATED: agent history keeps its promises when the database fails (BUG-030)', () => {
  let worker: LocalWorker;
  let fixture: Fixture;
  let alice: Identity;
  let workspaceId: string;
  beforeAll(async () => {
    worker = await startLocalWorker();
    fixture = await createFixture(worker.target);
    alice = await fixture.identity('Alice');
    const project = await fixture.project(alice, 'history');
    workspaceId = await fixture.workspace(alice, project.id);
  });
  afterEach(() => worker.supabase.recover());
  afterAll(async () => {
    await fixture?.cleanup();
    await worker?.stop();
  });

  const send = async (path: string, body: unknown, method = 'POST'): Promise<Answer> => {
    // The address changes when the Worker restarts, so it is read for every request.
    const response = await fetch(worker.target.api + path, {
      method,
      headers: { Authorization: `Bearer ${alice.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { ...((await response.json()) as object), status: response.status };
  };
  const failing = async (
    table: string,
    method: string,
    request: () => Promise<Answer>,
    kind: Failure = 'http-500'
  ) => {
    worker.supabase.fail(table, [method], kind);
    try {
      return await request();
    } finally {
      worker.supabase.recover();
    }
  };

  /** A conversation as the website holds it: it chooses every ID before the first request. */
  function conversation() {
    const taskId = randomUUID();
    const firstRun = randomUUID();
    const task = `/api/v1/agent/tasks/${taskId}`;
    const rows = async (table: string, match: Record<string, string> = { task_id: taskId }) =>
      fixture.rows(table, match);
    return {
      taskId,
      firstRun,
      start: (prompt = 'Fix the login') =>
        send(`/api/v1/workspaces/${workspaceId}/agent/tasks`, { prompt, taskId, runId: firstRun }),
      say: (id: string, runId: string, content = 'And the logout') =>
        send(`${task}/conversations`, { id, runId, role: 'user', content }),
      progress: (event: object, runId = firstRun) => send(`${task}/runs/${runId}/progress`, event),
      setStatus: (status: string, runId?: string) =>
        send(`${task}/status`, { status, runId }, 'PATCH'),
      rows,
      messages: async () => (await rows('ai_conversations')).map(({ content }) => content),
      status: async () => (await rows('agent_tasks', { id: taskId }))[0]?.status,
      run: async (id = firstRun) => (await rows('agent_runs', { id }))[0],
      tools: (runId = firstRun) => rows('tool_calls', { run_id: runId }),
    };
  }
  async function started() {
    const chat = conversation();
    expect(await chat.start()).toMatchObject({
      status: 201,
      taskId: chat.taskId,
      runId: chat.firstRun,
    });
    return chat;
  }
  const toolStart = (toolCallId: string) => ({
    state: 'EXECUTING',
    stepName: 'Execute Tool',
    message: 'Executing tool run_command',
    toolCallId,
  });
  const toolResult = (toolCallId: string) => ({
    state: 'EXECUTING',
    stepName: 'Tool Result',
    message: 'Tool run_command finished',
    toolCallId,
  });
  const change = (changeSetId: string) => ({
    state: 'AWAITING_APPROVAL',
    stepName: 'Diff Review',
    message: 'Proposed modifications to a.ts',
    diffData: { changeSetId, filePath: 'a.ts', modifiedContent: 'new' },
  });
  const success = { state: 'SUCCESS', stepName: 'Task Complete', message: 'The login works.' };

  it('saves a whole run exactly once', async () => {
    const chat = await started();
    const call = randomUUID();
    for (const event of [toolStart(call), toolResult(call), success])
      expect((await chat.progress(event)).status).toBe(200);
    expect(await chat.status()).toBe('completed');
    expect(await chat.run()).toMatchObject({ status: 'completed' });
    expect(await chat.messages()).toEqual(['Fix the login', 'The login works.']);
    expect(await chat.tools()).toMatchObject([
      { id: call, tool_name: 'run_command', result: 'Tool run_command finished' },
    ]);
  });

  describe('when a write is stored but its answer is lost', () => {
    const cases: Array<{
      name: string;
      table: string;
      method?: string;
      request: (chat: ReturnType<typeof conversation>) => () => Promise<Answer>;
      count: (chat: ReturnType<typeof conversation>) => Promise<number>;
    }> = [
      {
        name: 'message',
        table: 'ai_conversations',
        request: (chat) => {
          const [id, run] = [randomUUID(), randomUUID()];
          return () => chat.say(id, run);
        },
        count: async (chat) => (await chat.messages()).length - 1,
      },
      {
        name: 'tool call',
        table: 'tool_calls',
        request: (chat) => {
          const event = toolStart(randomUUID());
          return () => chat.progress(event);
        },
        count: async (chat) => (await chat.tools()).length,
      },
      {
        name: 'proposed change',
        table: 'change_sets',
        request: (chat) => {
          const event = change(randomUUID());
          return () => chat.progress(event);
        },
        count: async (chat) => (await chat.rows('change_sets')).length,
      },
      {
        name: 'final answer',
        table: 'ai_conversations',
        request: (chat) => () => chat.progress(success),
        count: async (chat) => (await chat.messages()).length - 1,
      },
      {
        name: 'task status',
        table: 'agent_tasks',
        method: 'PATCH',
        request: (chat) => () => chat.setStatus('failed', chat.firstRun),
        count: async (chat) => ((await chat.status()) === 'failed' ? 1 : 0),
      },
    ];
    it.each(cases)(
      'says that the result is unknown, and repeating the request saves one $name',
      async ({ table, method = 'POST', request, count }) => {
        const chat = await started();
        const repeatable = request(chat);
        const lost = await failing(table, method, repeatable, 'answer-lost');
        expect(lost).toMatchObject({ status: 504, code: 'WRITE_UNKNOWN' });
        expect((await repeatable()).status).toBeLessThan(300);
        expect((await repeatable()).status).toBeLessThan(300);
        expect(await count(chat)).toBe(1);
      }
    );

    it('saves one task, also when the same request arrives twice at once', async () => {
      const chat = conversation();
      const lost = await failing('agent_runs', 'POST', () => chat.start(), 'answer-lost');
      expect(lost).toMatchObject({ status: 504, code: 'WRITE_UNKNOWN' });
      const answers = await Promise.all([chat.start(), chat.start()]);
      for (const answer of answers) expect([201, 503]).toContain(answer.status);
      expect((await chat.start()).status).toBe(201);
      expect(await chat.rows('agent_tasks', { id: chat.taskId })).toHaveLength(1);
      expect(await chat.rows('agent_runs')).toHaveLength(1);
      expect(await chat.messages()).toEqual(['Fix the login']);
    });
  });

  it('stops waiting for a database that does not answer, and says that the result is unknown', async () => {
    const chat = await started();
    const call = toolStart(randomUUID());
    const before = Date.now();
    const answer = await failing('tool_calls', 'POST', () => chat.progress(call), 'hang');
    expect(answer).toMatchObject({ status: 504, code: 'WRITE_UNKNOWN' });
    expect(Date.now() - before).toBeLessThan(8_000);
    expect(await chat.tools()).toEqual([]);
    expect((await chat.progress(call)).status).toBe(200);
    expect(await chat.tools()).toHaveLength(1);
  });

  it('refuses an ID that is already used for something else', async () => {
    const chat = await started();
    const [message, run, call, changeSet] = [1, 2, 3, 4].map(() => randomUUID());
    await chat.say(message, run);
    await chat.progress(toolStart(call), run);
    await chat.progress(change(changeSet), run);
    const answers = [
      await chat.start('A different prompt'),
      await chat.say(message, run, 'A different message'),
      await chat.progress({ ...toolStart(call), message: 'Executing tool read_file' }, run),
      await chat.progress({ ...change(changeSet), diffData: { changeSetId: changeSet } }, run),
    ];
    for (const answer of answers) expect(answer).toMatchObject({ code: 'WRITE_CONFLICT' });
    expect(await chat.messages()).toEqual(['Fix the login', 'And the logout']);
  });

  it('refuses records for a run that belongs to another task', async () => {
    const chat = await started();
    const other = await started();
    for (const event of [toolStart(randomUUID()), change(randomUUID()), success])
      expect(await chat.progress(event, other.firstRun)).toMatchObject({ status: 409 });
    expect(await chat.setStatus('completed', other.firstRun)).toMatchObject({ status: 409 });
    expect(await other.tools()).toEqual([]);
    expect(await other.status()).toBe('planning');
    expect(await other.messages()).toEqual(['Fix the login']);
  });

  it('says so if a task was saved in part and could not be removed', async () => {
    const chat = conversation();
    worker.supabase.interrupt('agent_runs', 'POST', () =>
      worker.supabase.fail('*', ['POST', 'DELETE'])
    );
    // The fault starts with this request, so the run is stored and its first message is not.
    expect(await chat.start()).toMatchObject({ status: 500, code: 'WRITE_PARTIAL' });
    worker.supabase.recover();
    expect((await chat.start()).status).toBe(201);
    expect(await chat.messages()).toEqual(['Fix the login']);
  });

  describe('a tool that ran, but whose result is not saved', () => {
    it('stays recorded as started, and the repeated result completes the same record', async () => {
      const chat = await started();
      const call = randomUUID();
      await chat.progress(toolStart(call));
      const lost = await failing('tool_calls', 'PATCH', () => chat.progress(toolResult(call)));
      expect(lost).toMatchObject({ status: 503, code: 'WRITE_NOT_SAVED' });
      expect(await chat.tools()).toMatchObject([{ id: call, result: null, completed_at: null }]);
      expect((await chat.progress(toolResult(call))).status).toBe(200);
      expect((await chat.progress(toolStart(call))).status).toBe(200);
      expect(await chat.tools()).toMatchObject([{ id: call, result: 'Tool run_command finished' }]);
    });

    it('is saved in full if its start is missing', async () => {
      const chat = await started();
      const call = randomUUID();
      expect((await chat.progress(toolResult(call))).status).toBe(200);
      expect(await chat.tools()).toMatchObject([{ id: call, result: 'Tool run_command finished' }]);
    });
  });

  describe('a finished task', () => {
    it.each([
      ['its answer', 'ai_conversations', 'POST'],
      ['the result of its run', 'agent_runs', 'PATCH'],
      ['its own status', 'agent_tasks', 'PATCH'],
    ])('is not completed while %s is missing', async (_part, table, method) => {
      const chat = await started();
      const answer = await failing(table, method, () => chat.progress(success));
      expect(answer).toMatchObject({ status: 503, code: 'WRITE_NOT_SAVED' });
      expect(await chat.status()).toBe('planning');
      expect((await chat.progress(success)).status).toBe(200);
      expect(await chat.status()).toBe('completed');
      expect(await chat.run()).toMatchObject({ status: 'completed' });
      expect(await chat.messages()).toEqual(['Fix the login', 'The login works.']);
    });
  });

  describe('a proposed change that is not saved', () => {
    it.each(['http-500', 'network'] as const)('does not wait for approval (%s)', async (kind) => {
      const chat = await started();
      const event = change(randomUUID());
      const answer = await failing('change_sets', 'POST', () => chat.progress(event), kind);
      expect(answer.status).toBeGreaterThanOrEqual(500);
      expect(await chat.status()).toBe('planning');
      expect(await chat.setStatus('awaiting_review', chat.firstRun)).toMatchObject({
        status: 409,
        code: 'STATUS_NOT_APPLIED',
      });
      expect(await chat.status()).toBe('planning');
      expect((await chat.progress(event)).status).toBe(200);
      expect(await chat.status()).toBe('awaiting_review');
    });
  });

  describe('a delayed status', () => {
    it('does not replace the status of a newer run', async () => {
      const chat = await started();
      const next = randomUUID();
      expect((await chat.say(randomUUID(), next)).status).toBe(201);
      expect((await chat.progress(success)).status).toBe(200);
      expect(await chat.setStatus('failed', chat.firstRun)).toMatchObject({
        status: 409,
        code: 'STATUS_NOT_APPLIED',
      });
      expect(await chat.status()).toBe('planning');
      expect(await chat.run(next)).toMatchObject({ status: 'created' });
      // Its answer still belongs to the conversation.
      expect(await chat.messages()).toContain('The login works.');
    });

    it('does not reopen a finished run', async () => {
      const chat = await started();
      await chat.progress(success);
      const call = randomUUID();
      expect((await chat.progress(toolStart(call))).status).toBe(200);
      expect(await chat.setStatus('executing')).toMatchObject({ status: 409 });
      expect(await chat.setStatus('failed', chat.firstRun)).toMatchObject({ status: 409 });
      expect(await chat.status()).toBe('completed');
      expect(await chat.run()).toMatchObject({ status: 'completed' });
    });

    it('is decided again if another request changes the task in between', async () => {
      const chat = await started();
      const event = { state: 'EXECUTING', stepName: 'Thinking', message: '' };
      // The run completes after the late request has read the task and before it writes.
      worker.supabase.interrupt('agent_tasks', 'PATCH', () => chat.progress(success));
      expect((await chat.progress(event)).status).toBe(200);
      expect(await chat.status()).toBe('completed');
    });
  });

  it('gives a further message its own run, and ends the one before it', async () => {
    const chat = await started();
    const [message, next] = [randomUUID(), randomUUID()];
    const say = () => chat.say(message, next);
    expect(await failing('agent_runs', 'POST', say)).toMatchObject({
      status: 500,
      code: 'WRITE_PARTIAL',
      message: expect.stringContaining('The message was saved'),
    });
    expect((await say()).status).toBe(201);
    expect(await chat.run()).toMatchObject({ status: 'ended' });
    expect((await chat.progress(toolStart(randomUUID()), next)).status).toBe(200);
    expect(await chat.status()).toBe('executing');
    // A late copy of the message does not set the task back.
    expect((await say()).status).toBe(201);
    expect(await chat.status()).toBe('executing');
    expect((await chat.progress(success, next)).status).toBe(200);
    expect(await chat.status()).toBe('completed');
    expect(await chat.messages()).toEqual(['Fix the login', 'And the logout', 'The login works.']);
  });

  it('recovers after the Worker restarts between a failure and the repeated request', async () => {
    const chat = conversation();
    expect((await failing('agent_runs', 'POST', () => chat.start())).status).toBe(503);
    await worker.restart();
    expect((await chat.start()).status).toBe(201);
    const call = randomUUID();
    await chat.progress(toolStart(call));
    await failing('tool_calls', 'PATCH', () => chat.progress(toolResult(call)), 'network');
    await worker.restart();
    // The start says what is known: the tool was called, and its result is not recorded.
    expect(await chat.tools()).toMatchObject([{ id: call, completed_at: null }]);
    expect(await chat.status()).toBe('executing');
    for (const event of [toolResult(call), success])
      expect((await chat.progress(event)).status).toBe(200);
    expect(await chat.tools()).toHaveLength(1);
    expect(await chat.status()).toBe('completed');
    expect(await chat.messages()).toEqual(['Fix the login', 'The login works.']);
  });

  it('never replaces an accepted change with another decision', async () => {
    const chat = await started();
    const id = randomUUID();
    await chat.progress(change(id));
    const [saved] = worker.supabase.tables.change_sets.filter((row) => row.id === id);
    saved.status = 'accepted';
    expect(await send(`/api/v1/changesets/${id}/reject`, {})).toMatchObject({ status: 409 });
    expect(saved.status).toBe('accepted');
    // Someone else may have accepted it, so without this person's runtime nothing is claimed.
    expect(await send(`/api/v1/changesets/${id}/accept`, {})).toMatchObject({ status: 503 });
    expect(saved.status).toBe('accepted');
  });

  it.each(['answer-lost', 'network'] as const)(
    'leaves no project without an owner (%s)',
    async (kind) => {
      const name = `Partial ${randomUUID()}`;
      const create = () => send('/api/v1/projects', { name });
      for (const table of ['projects', 'project_members'])
        expect((await failing(table, 'POST', create, kind)).status).toBe(504);
      expect(await fixture.rows('projects', { name })).toEqual([]);
    }
  );
});
