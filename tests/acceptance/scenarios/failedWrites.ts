import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Fixture, Identity } from '../fixture.ts';
import { projectName } from '../../../scripts/staging/testResources.ts';

export interface WriteContext {
  alice: Identity;
  projectId: string;
  workspaceId: string;
}

interface PreparedWrite {
  /** With `refused`, the request holds a value that PostgreSQL itself refuses to store. */
  send(refused?: boolean): Promise<Response>;
  /** Rows, read from the database, that a successful write adds or changes. */
  saved(): Promise<number>;
}

export interface WriteOperation {
  name: string;
  table: string;
  method: 'POST' | 'PATCH';
  /** The database can be made to refuse it with input alone, so staging can test it too. */
  refusable?: boolean;
  /** Known defects of BUG-030. A test that expects one starts to fail once it is fixed. */
  open?: Array<'reports success' | 'leaves a partial record'>;
  prepare(fixture: Fixture, context: WriteContext): Promise<PreparedWrite>;
}

/** PostgreSQL cannot store this character in text or JSON columns. */
const UNSTORABLE = 'before \u0000 after';

async function createTask(fixture: Fixture, { alice, workspaceId }: WriteContext) {
  const response = await fixture.post(alice, `/api/v1/workspaces/${workspaceId}/agent/tasks`, {
    prompt: 'Release task',
  });
  assert.equal(response.status, 201, 'the test needs a saved task');
  return (await response.json()) as { taskId: string; runId: string };
}

const createProject = (part: Partial<WriteOperation>): WriteOperation => ({
  name: 'create a project',
  table: 'projects',
  method: 'POST',
  ...part,
  async prepare(fixture, { alice }) {
    const [profile] = await fixture.rows('users', { auth_user_id: alice.id });
    const name = projectName(fixture.runId, randomUUID().slice(0, 8));
    return {
      send: (refused) =>
        fixture.post(alice, '/api/v1/projects', { name: refused ? name + UNSTORABLE : name }),
      saved: async () =>
        (await fixture.rows('projects', { owner_id: profile.id })).filter((row) =>
          row.name.startsWith(name)
        ).length,
    };
  },
});

const startTask = (part: Partial<WriteOperation>): WriteOperation => ({
  name: 'start an agent task',
  table: 'agent_tasks',
  method: 'POST',
  ...part,
  async prepare(fixture, { alice, workspaceId }) {
    const prompt = `Release task ${randomUUID()}`;
    return {
      send: (refused) =>
        fixture.post(alice, `/api/v1/workspaces/${workspaceId}/agent/tasks`, {
          prompt: refused ? prompt + UNSTORABLE : prompt,
        }),
      saved: async () =>
        (await fixture.rows('agent_tasks', { workspace_id: workspaceId })).filter((row) =>
          row.prompt.startsWith(prompt)
        ).length,
    };
  },
});

const finishTask = (part: Partial<WriteOperation>): WriteOperation => ({
  name: 'save the task status',
  table: 'agent_tasks',
  method: 'PATCH',
  open: ['reports success'],
  ...part,
  async prepare(fixture, context) {
    const { taskId } = await createTask(fixture, context);
    return {
      send: (refused) =>
        fixture.post(
          context.alice,
          `/api/v1/agent/tasks/${taskId}/status`,
          { status: refused ? 'not-a-status' : 'completed' },
          'PATCH'
        ),
      saved: async () =>
        part.table === 'agent_runs'
          ? (await fixture.rows('agent_runs', { task_id: taskId })).filter(
              (row) => row.status !== 'running'
            ).length
          : (await fixture.rows('agent_tasks', { id: taskId, status: 'completed' })).length,
    };
  },
});

export const writeOperations: WriteOperation[] = [
  createProject({ refusable: true }),
  createProject({
    name: 'create a project: its owner membership',
    table: 'project_members',
    open: ['leaves a partial record'],
  }),
  {
    name: 'create a workspace',
    table: 'workspaces',
    method: 'POST',
    async prepare(fixture, { alice, projectId }) {
      const name = `Release ${randomUUID().slice(0, 8)}`;
      return {
        send: () => fixture.post(alice, `/api/v1/projects/${projectId}/workspaces`, { name }),
        saved: async () =>
          (await fixture.rows('workspaces', { project_id: projectId, name })).length,
      };
    },
  },
  {
    name: 'join a project',
    table: 'project_members',
    method: 'POST',
    async prepare(fixture, { alice }) {
      const project = await fixture.project(alice, 'join');
      const guest = await fixture.identity(`Guest${randomUUID().slice(0, 6)}`);
      return {
        send: () => fixture.post(guest, '/api/v1/projects/join', { joinCode: project.joinCode }),
        // The owner is the first member.
        saved: async () =>
          (await fixture.rows('project_members', { project_id: project.id })).length,
      };
    },
  },
  startTask({ refusable: true }),
  startTask({
    name: 'start an agent task: its run',
    table: 'agent_runs',
    open: ['reports success', 'leaves a partial record'],
  }),
  startTask({
    name: 'start an agent task: its first message',
    table: 'ai_conversations',
    open: ['reports success', 'leaves a partial record'],
  }),
  {
    name: 'save an agent message',
    table: 'ai_conversations',
    method: 'POST',
    refusable: true,
    open: ['reports success'],
    async prepare(fixture, context) {
      const { taskId } = await createTask(fixture, context);
      return {
        send: (refused) =>
          fixture.post(context.alice, `/api/v1/agent/tasks/${taskId}/conversations`, {
            role: 'assistant',
            content: refused ? UNSTORABLE : 'Release answer',
          }),
        saved: async () =>
          (await fixture.rows('ai_conversations', { task_id: taskId, role: 'assistant' })).length,
      };
    },
  },
  {
    name: 'save an agent tool call',
    table: 'tool_calls',
    method: 'POST',
    refusable: true,
    open: ['reports success'],
    async prepare(fixture, context) {
      const { taskId, runId } = await createTask(fixture, context);
      return {
        // A run that does not exist violates the foreign key.
        send: (refused) =>
          fixture.post(
            context.alice,
            `/api/v1/agent/tasks/${taskId}/runs/${refused ? randomUUID() : runId}/progress`,
            { stepName: 'Execute Tool', message: 'Executing tool read_file' }
          ),
        saved: async () => (await fixture.rows('tool_calls', { run_id: runId })).length,
      };
    },
  },
  {
    name: 'save a proposed change',
    table: 'change_sets',
    method: 'POST',
    refusable: true,
    open: ['reports success'],
    async prepare(fixture, context) {
      const { taskId, runId } = await createTask(fixture, context);
      return {
        send: (refused) =>
          fixture.post(context.alice, `/api/v1/agent/tasks/${taskId}/changesets`, {
            runId: refused ? randomUUID() : runId,
            patch: 'release patch',
            changedFiles: ['release.txt'],
          }),
        saved: async () => (await fixture.rows('change_sets', { task_id: taskId })).length,
      };
    },
  },
  finishTask({ refusable: true }),
  finishTask({ name: 'save the task status: its run', table: 'agent_runs' }),
  {
    name: 'save a rejected change',
    table: 'change_sets',
    method: 'PATCH',
    open: ['reports success'],
    async prepare(fixture, context) {
      const { taskId, runId } = await createTask(fixture, context);
      const response = await fixture.post(
        context.alice,
        `/api/v1/agent/tasks/${taskId}/changesets`,
        { runId, patch: 'release patch', changedFiles: ['release.txt'] }
      );
      const { changeSetId } = (await response.json()) as { changeSetId: string };
      return {
        send: () => fixture.post(context.alice, `/api/v1/changesets/${changeSetId}/reject`, {}),
        saved: async () =>
          (await fixture.rows('change_sets', { id: changeSetId, status: 'rejected' })).length,
      };
    },
  },
];

export async function createWriteContext(fixture: Fixture): Promise<WriteContext> {
  const alice = await fixture.identity('Alice');
  const project = await fixture.project(alice, 'writes');
  return { alice, projectId: project.id, workspaceId: await fixture.workspace(alice, project.id) };
}

export interface WriteOutcome {
  status: number;
  /** Rows that the failed request left behind. */
  leftBehind: number;
  /** True if the answer shows database details to the user. */
  leaked: boolean;
  retryStatus: number;
  savedByRetry: number;
}

/** Makes one write fail, looks at the answer and the database, then retries without the fault. */
export async function observeFailedWrite(
  write: PreparedWrite,
  failing: () => Promise<Response>
): Promise<WriteOutcome> {
  const before = await write.saved();
  const response = await failing();
  const body = await response.text();
  const afterFailure = await write.saved();
  const retry = await write.send();
  return {
    status: response.status,
    leftBehind: afterFailure - before,
    leaked: /postgres|constraint|violates|sqlstate|XX000|22P05|235\d\d|simulated/i.test(body),
    retryStatus: retry.status,
    savedByRetry: (await write.saved()) - afterFailure,
  };
}

/**
 * BUG-030. Sends values that the database itself refuses, so it needs no change to the
 * database. Returns every rule that the Worker broke. An empty list is the requirement.
 */
export async function refusedWritesScenario(fixture: Fixture): Promise<string[]> {
  const context = await createWriteContext(fixture);
  const problems: string[] = [];
  const operations = writeOperations.filter(({ refusable }) => refusable);
  for (const operation of operations) {
    const write = await operation.prepare(fixture, context);
    const outcome = await observeFailedWrite(write, () => write.send(true));
    const report = (problem: string) => problems.push(`${operation.name}: ${problem}`);
    // Otherwise the database accepted the value, and this proves nothing about failures.
    assert.equal(outcome.leftBehind, 0, `${operation.name}: the refused value was stored`);
    if (outcome.status < 400) report('reports success');
    if (outcome.leaked) report('shows database details');
    if (outcome.retryStatus >= 300 || outcome.savedByRetry !== 1) report('a retry does not work');
  }
  fixture.report(
    'FAILED_WRITES',
    `${operations.length} writes refused by the database, ${problems.length} problems` +
      (problems.length ? `: ${problems.join('; ')}` : '')
  );
  return problems;
}
