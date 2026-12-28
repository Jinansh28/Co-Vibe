// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MembersDialog } from './MembersDialog.js';

const PROJECT = { id: '11111111-1111-4111-8111-111111111111', name: 'Team', joinCode: 'OLD123' };
const ID = {
  owner: '22222222-2222-4222-8222-222222222222',
  bob: '33333333-3333-4333-8333-333333333333',
};

describe('MembersDialog', () => {
  let members: Array<Record<string, unknown>>;
  let answer: (method: string) => { status: number; body: unknown } | 'offline';
  const requests: Array<{ method: string; url: string; body?: unknown; token?: string }> = [];
  const onCodeReplaced = vi.fn();
  const onUncertain = vi.fn();

  beforeEach(() => {
    requests.length = 0;
    members = [
      { id: ID.owner, name: 'Alice', role: 'owner', isYou: true, email: 'alice@example.test' },
      { id: ID.bob, name: 'Bob', role: 'editor', isYou: false, email: 'bob@example.test' },
    ];
    answer = () => ({ status: 200, body: { ok: true } });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit = {}) => {
        const method = init.method ?? 'GET';
        requests.push({
          method,
          url,
          ...(init.body ? { body: JSON.parse(init.body as string) } : {}),
          token: (init.headers as Record<string, string>).Authorization,
        });
        const result = method === 'GET' ? { status: 200, body: { members } } : answer(method);
        if (result === 'offline') throw new TypeError('fetch failed');
        return new Response(JSON.stringify(result.body), { status: result.status });
      })
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  const show = async () => {
    await act(async () => {
      render(
        <MembersDialog
          project={PROJECT}
          accessToken="session-token"
          onClose={vi.fn()}
          onCodeReplaced={onCodeReplaced}
          onUncertain={onUncertain}
        />
      );
    });
  };
  const click = (name: string) =>
    act(async () => void fireEvent.click(screen.getByRole('button', { name, hidden: true })));
  const changes = () => requests.filter(({ method }) => method !== 'GET');

  it('lets the owner change a role and shows what the server saved', async () => {
    await show();
    answer = () => {
      members[1].role = 'viewer';
      return { status: 200, body: { ok: true } };
    };
    const select = screen.getByLabelText<HTMLSelectElement>('Role of Bob');
    await act(async () => void fireEvent.change(select, { target: { value: 'viewer' } }));
    expect(changes()).toEqual([
      {
        method: 'PATCH',
        url: expect.stringMatching(`/api/v1/projects/${PROJECT.id}/members/${ID.bob}$`),
        body: { role: 'viewer' },
        token: 'Bearer session-token',
      },
    ]);
    expect(screen.getByText('Bob is now a viewer.')).toBeDefined();
    expect(screen.getByLabelText<HTMLSelectElement>('Role of Bob').value).toBe('viewer');
    // The owner's own row has no controls.
    expect(screen.queryByLabelText('Role of Alice')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove Alice', hidden: true })).toBeNull();
  });

  it('removes a member only after a second, explicit click', async () => {
    await show();
    await click('Remove Bob');
    expect(changes()).toEqual([]);
    await click('Keep');
    expect(screen.queryByText('Remove from project')).toBeNull();

    await click('Remove Bob');
    answer = () => {
      members.pop();
      return { status: 200, body: { ok: true, joinCode: 'NEW456' } };
    };
    await click('Remove from project');
    expect(changes().map(({ method }) => method)).toEqual(['DELETE']);
    expect(onCodeReplaced).toHaveBeenCalledWith('NEW456');
    expect(onUncertain).not.toHaveBeenCalled();
    expect(screen.getByText('Bob was removed.')).toBeDefined();
    expect(within(screen.getByRole('list', { hidden: true })).queryByText('Bob')).toBeNull();
  });

  it('replaces the code for the owner, and says that a short one is easier to guess', async () => {
    await show();
    expect(screen.getByText(/older code is short/)).toBeDefined();
    answer = () => ({ status: 200, body: { joinCode: 'NEWCODE789' } });
    await click('Replace code');
    expect(changes()).toMatchObject([
      {
        method: 'POST',
        url: expect.stringMatching(`/api/v1/projects/${PROJECT.id}/join-code$`),
      },
    ]);
    expect(onCodeReplaced).toHaveBeenCalledWith('NEWCODE789');

    answer = () => 'offline';
    await click('Replace code');
    expect(onUncertain).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alert', { hidden: true }).textContent).toContain('Could not reach');
  });

  it.each([
    ['a refusal', { status: 503, body: { message: 'This was not saved. You can try again.' } }],
    ['no answer', 'offline'],
  ] as const)('never shows a failed removal as done (%s)', async (_name, failure) => {
    await show();
    await click('Remove Bob');
    answer = () => failure;
    await click('Remove from project');
    expect(screen.getByRole('alert', { hidden: true }).textContent).toMatch(
      /not saved|Could not reach/
    );
    expect(screen.queryByText('Bob was removed.')).toBeNull();
    expect(screen.getByText('Bob')).toBeDefined();
    expect(onCodeReplaced).not.toHaveBeenCalled();
    expect(onUncertain).toHaveBeenCalledOnce();
  });

  it('shows the list without controls to somebody who is not the owner', async () => {
    members = members.map(({ email: _hidden, ...member }) => ({
      ...member,
      isYou: member.name === 'Bob',
    }));
    await show();
    expect(screen.getByText('Bob (you)')).toBeDefined();
    expect(screen.queryByRole('combobox', { hidden: true })).toBeNull();
    expect(screen.queryByRole('button', { name: /Remove/, hidden: true })).toBeNull();
    expect(screen.queryByText('OLD123')).toBeNull();
  });
});
