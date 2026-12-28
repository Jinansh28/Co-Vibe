import { afterEach, describe, expect, it, vi } from 'vitest';
import { SupabaseAgentHistoryService } from '../src/services/agentHistoryService.js';
import { SupabaseGithubTokenService } from '../src/services/githubTokenService.js';

type Answer = { data?: unknown; error?: unknown; status?: number };
/** A database client that gives each table and action one answer, and notes what was asked. */
function client(answers: Record<string, Answer>) {
  const asked: unknown[][] = [];
  const from = (table: string) => {
    let action = 'select';
    const query: any = new Proxy(
      {},
      {
        get: (_target, name: string) => {
          if (name === 'then') {
            const {
              data = null,
              error = null,
              status = error ? 500 : 200,
            } = answers[`${table}.${action}`] ?? {};
            return (done: (answer: Answer) => void) => done({ data, error, status });
          }
          return (...args: unknown[]) => {
            asked.push([table, name, ...args]);
            if (['insert', 'update', 'delete'].includes(name)) action = name;
            return query;
          };
        },
      }
    );
    return query;
  };
  return { client: { from } as any, asked };
}
const broken = { code: 'XX000', message: 'database failure' };

afterEach(() => vi.restoreAllMocks());

describe('database errors that looked like answers (BUG-072)', () => {
  const user = { 'users.select': { data: { id: 'u1' } } };

  it('does not say that GitHub is disconnected if the token was not deleted', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const failed = client({ ...user, 'github_oauth_tokens.delete': { error: broken } });
    await expect(new SupabaseGithubTokenService(failed.client).deleteToken('a')).rejects.toThrow();
    const lookup = client({ 'users.select': { error: broken } });
    await expect(new SupabaseGithubTokenService(lookup.client).deleteToken('a')).rejects.toThrow();
    const works = client(user);
    await expect(
      new SupabaseGithubTokenService(works.client).deleteToken('a')
    ).resolves.toBeUndefined();
  });

  it('does not say "not connected" if the connection cannot be read', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const failed = client({ ...user, 'github_oauth_tokens.select': { error: broken } });
    await expect(new SupabaseGithubTokenService(failed.client).getStatus('a')).rejects.toThrow();
    const none = client(user);
    expect(await new SupabaseGithubTokenService(none.client).getStatus('a')).toEqual({
      connected: false,
    });
  });
});

it('lists the newest tasks only, without reading the patches (BUG-071)', async () => {
  const task = { id: 't1', workspace_id: 'w', prompt: 'p', status: 'completed', created_at: 'x' };
  const { client: database, asked } = client({
    'agent_tasks.select': { data: [task] },
    'agent_runs.select': { data: [] },
    'change_sets.select': { data: [{ id: 'c', task_id: 't1', changed_files: ['a.ts'] }] },
  });
  const [listed] = await new SupabaseAgentHistoryService(database).listWorkspaceTasks('w');
  expect(listed).toMatchObject({ hasDiff: true, changedFiles: ['a.ts'] });
  expect(asked).toContainEqual(['agent_tasks', 'limit', 50]);
  expect(asked.filter(([table, name]) => table === 'change_sets' && name === 'select')).toEqual([
    ['change_sets', 'select', expect.not.stringContaining('patch')],
  ]);
});
