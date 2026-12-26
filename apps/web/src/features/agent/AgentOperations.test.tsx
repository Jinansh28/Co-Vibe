import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OperationView } from '@co-vibe/protocol';
import { AgentOperations, visibleText } from './AgentOperations.js';

const operation = (change: Partial<OperationView> = {}): OperationView => ({
  id: '11111111-1111-4111-8111-111111111111',
  workspaceId: '22222222-2222-4222-8222-222222222222',
  taskId: '33333333-3333-4333-8333-333333333333',
  runId: '44444444-4444-4444-8444-444444444444',
  runtimeId: 'runtime-1',
  tool: 'run_command',
  command: ['npm', 'run', 'build all'],
  cwd: '',
  policyVersion: 1,
  environment: {
    image: `sha256:${'a'.repeat(64)}`,
    network: 'none',
    files: 'disposable-copy',
    memoryMb: 1024,
    timeoutMs: 60_000,
  },
  codeFingerprint: 'b'.repeat(64),
  preview: { scripts: { 'build all': 'node b.js' }, changedFiles: ['a.ts'], moreChangedFiles: 0 },
  digest: 'c'.repeat(64),
  category: 'code',
  status: 'pending',
  reason: null,
  createdAt: '2026-12-24T01:00:00.000Z',
  expiresAt: '2026-12-24T01:30:00.000Z',
  decidedAt: null,
  exitCode: null,
  output: '',
  yours: true,
  ...change,
});

describe('AgentOperations', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  /** A server that has these operations and answers a decision with `decision`. */
  function show(
    initial: OperationView[],
    decision: (path: string) => Response = () => new Response('{}'),
    readOnly = false
  ) {
    const server = { operations: initial };
    const posts: Array<{ path: string; body: unknown }> = [];
    const request = vi.fn(async (path: string, init?: RequestInit) => {
      if (init?.method !== 'POST') return Response.json({ operations: server.operations });
      posts.push({ path, body: JSON.parse(String(init.body)) });
      return decision(path);
    });
    render(
      <AgentOperations
        taskId="task"
        active
        unfinished
        changes={0}
        readOnly={readOnly}
        request={request}
      />
    );
    return { server, posts, request };
  }

  it('shows the exact command, its scripts and what the sandbox really limits', async () => {
    show([operation()]);
    const card = await screen.findByTestId('agent-operation');
    // One argument per line, so a space inside an argument cannot look like two arguments.
    expect(
      Array.from(card.querySelectorAll('.ag-operation-command code')).map(
        (code) => code.textContent
      )
    ).toEqual(['npm', 'run', 'build all']);
    expect(card.textContent).toContain('node b.js');
    expect(card.textContent).toContain('no network');
    expect(card.textContent).toContain('temporary copy');
    expect(card.textContent).toContain('can run any code inside the container');
  });

  it('offers no approval of a script that it cannot show (BUG-042)', async () => {
    const { posts } = show([operation({ command: ['npm', 'run', '__proto__'] })]);
    const run = (await screen.findByRole('button', { name: 'Run once' })) as HTMLButtonElement;
    expect(run.disabled).toBe(true);
    expect(screen.getByRole('alert').textContent).toContain('cannot be shown');
    fireEvent.click(run);
    expect(posts).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Don’t run' }));
    await waitFor(() => expect(posts).toHaveLength(1));
  });

  it('approves the operation on the screen once, and does not assume the result', async () => {
    let answer!: (response: Response) => void;
    const { posts, server } = show(
      [operation()],
      () => new Promise<Response>((resolve) => (answer = resolve)) as unknown as Response
    );
    const run = (await screen.findByRole('button', { name: 'Run once' })) as HTMLButtonElement;
    fireEvent.click(run);
    fireEvent.click(run);
    expect(posts).toEqual([
      {
        path: '/api/v1/agent/operations/11111111-1111-4111-8111-111111111111/approve',
        body: { digest: 'c'.repeat(64) },
      },
    ]);
    expect(run.disabled).toBe(true);
    expect(screen.getByTestId('agent-operation').dataset.status).toBe('pending');
    server.operations = [operation({ status: 'approved' })];
    await act(async () => answer(new Response('{}')));
    await waitFor(() =>
      expect(screen.getByTestId('agent-operation').dataset.status).toBe('approved')
    );
    expect(screen.queryByRole('button', { name: 'Run once' })).toBeNull();
  });

  it('says so if a decision was refused or is not confirmed', async () => {
    const answers = [
      Response.json({ message: 'It is already expired.' }, { status: 409 }),
      null as unknown as Response,
    ];
    show([operation()], () => {
      const next = answers.shift();
      if (!next) throw new Error('offline');
      return next;
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Run once' }));
    expect((await screen.findByRole('alert')).textContent).toBe('It is already expired.');
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: 'Don’t run' }) as HTMLButtonElement).disabled
      ).toBe(false)
    );
    fireEvent.click(screen.getByRole('button', { name: 'Don’t run' }));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('The decision is not confirmed')
    );
  });

  it.each([
    ['another member', operation({ yours: false }), false],
    ['a viewer', operation(), true],
  ])('offers no decision to %s', async (_label, entry, readOnly) => {
    show([entry], undefined, readOnly);
    await screen.findByTestId('agent-operation');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it.each([
    ['notices a command of an unfinished run after a reload', true, 'pending'],
    ['asks the server only once if nothing can change', false, undefined],
  ])('%s', async (_label, unfinished, expected) => {
    vi.useFakeTimers();
    let operations: OperationView[] = [];
    const request = vi.fn(async () => Response.json({ operations }));
    render(
      <AgentOperations
        taskId="task"
        active={false}
        unfinished={unfinished}
        changes={0}
        readOnly={false}
        request={request}
      />
    );
    await act(async () => vi.advanceTimersByTimeAsync(10));
    expect(request).toHaveBeenCalledOnce();
    operations = [operation()];
    await act(async () => vi.advanceTimersByTimeAsync(16_000));
    expect(screen.queryByTestId('agent-operation')?.dataset.status).toBe(expected);
    expect(request).toHaveBeenCalledTimes(unfinished ? 2 : 1);
  });

  it('never offers a decision after it was made', async () => {
    const statuses = ['denied', 'rejected', 'expired', 'cancelled', 'stopped', 'unknown'] as const;
    show(
      statuses.map((status, index) =>
        operation({ status, id: `11111111-1111-4111-8111-11111111111${index}` })
      )
    );
    expect(await screen.findAllByTestId('agent-operation')).toHaveLength(statuses.length);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText(/It is not repeated automatically/)).toBeTruthy();
  });
});

describe('visibleText', () => {
  it('shows characters that could disguise a command', () => {
    expect(visibleText('a\u202Eb')).toBe('a\\u{202e}b');
    expect(visibleText('a\u200Bb\u00A0c\nd\te')).toBe('a\\u{200b}b\\u{a0}c\\u{a}d\\u{9}e');
    expect(visibleText('a\u3164b')).toBe('a\\u{3164}b');
    expect(visibleText('normal text – ünï')).toBe('normal text – ünï');
  });
});
