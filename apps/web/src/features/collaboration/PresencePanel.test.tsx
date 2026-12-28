// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { Avatar, PresenceAvatars, PresencePanel } from './PresencePanel.js';
import {
  emptyCollaboration,
  readParticipants,
  sharedFileTree,
  type CollaborationSnapshot,
  type Participant,
} from './presence.js';
const identity = { name: 'Ada', userId: 'ada', role: 'owner' as const, color: '' };
const states = new Map<number, unknown>([
  [1, { activeFile: 'src/App.ts' }],
  [2, { user: { name: 'Grace', userId: 'grace', role: 'editor' }, activeFile: 'src/App.ts' }],
  [3, { user: { name: 'Lin', userId: 'lin', role: 'viewer' }, activeFile: 'src/other.ts' }],
  [4, { user: { name: 'Alan', userId: 'alan' } }],
  [5, { user: { name: 'Grace', userId: 'grace' }, selection: {} }],
]);
afterEach(cleanup);
describe('collaboration presence', () => {
  it.each([
    ['Ada Lovelace', 'AL'],
    ['  ada   lovelace king ', 'AL'],
    ['Ada', 'A'],
    ['🎉 Party', '🎉P'],
  ])('shows the initials of "%s" (BUG-074)', (name, initials) => {
    const participant = { clientId: 1, name, color: 0, local: false } as unknown as Participant;
    const { container } = render(<Avatar participant={participant} />);
    expect(container.textContent).toBe(initials);
  });
  it('lists the current user first and de-duplicates an account across reconnects', () => {
    const participants = readParticipants(states, 1, identity);
    expect(participants).toHaveLength(4);
    expect(participants[0]).toMatchObject({ local: true, name: 'Ada', role: 'owner' });
    expect(participants.find((p) => p.name === 'Grace')).toMatchObject({
      activeFile: 'src/App.ts',
      role: 'editor',
    });
    expect(readParticipants(new Map([[1, {}]]), 1, identity)).toHaveLength(1);
  });
  it('assigns distinct colors to the participants even when their initial palette positions collide', () => {
    const peers = readParticipants(
      new Map([
        [1, { user: { name: 'Ada', userId: 'ada' } }],
        [2, { user: { name: 'Other', userId: 'adi' } }],
      ]),
      1,
      identity
    );
    expect(new Set(peers.map((peer) => peer.color)).size).toBe(2);
  });
  it('shows avatar overflow, participant count, identity, roles and actual active files', () => {
    const onShow = vi.fn();
    const snapshot: CollaborationSnapshot = {
      state: 'connected',
      participants: readParticipants(states, 1, identity),
      sharedFiles: [],
    };
    render(
      <>
        <PresenceAvatars snapshot={snapshot} identity={identity} onShow={onShow} />
        <PresencePanel snapshot={snapshot} identity={identity} />
      </>
    );
    const avatars = screen.getByRole('button', { name: 'View active collaborators, 4 connected' });
    expect(within(avatars).getByText('+1')).toBeDefined();
    fireEvent.click(avatars);
    expect(onShow).toHaveBeenCalledTimes(1);
    const panel = screen.getByRole('region', { name: 'Collaboration presence' });
    expect(within(panel).getByText('(you)')).toBeDefined();
    expect(within(panel).getByText('Editor*')).toBeDefined();
    expect(within(panel).getByText('Viewer*')).toBeDefined();
    expect(within(panel).getAllByText('Viewing src/App.ts')).toHaveLength(2);
  });
  it('presents offline and failed status without claiming cached participants are online', () => {
    const retry = vi.fn();
    const { rerender } = render(
      <PresencePanel snapshot={emptyCollaboration} identity={identity} onRetry={retry} />
    );
    expect(screen.getByText('0 online')).toBeDefined();
    expect(screen.getByText('Not connected')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Retry collaboration' }));
    expect(retry).toHaveBeenCalledTimes(1);
    rerender(
      <PresencePanel
        snapshot={{ ...emptyCollaboration, state: 'failed' }}
        identity={{ ...identity, role: 'viewer' }}
        onRetry={retry}
      />
    );
    expect(screen.getByText('Connection failed')).toBeDefined();
    expect(screen.getByText(/Read-only access/)).toBeDefined();
  });
  it('builds only actual safe shared paths for view-only browsing', () => {
    expect(sharedFileTree(['src/App.ts', '../secret', '/abs', 'C:/private', 'src/App.ts'])).toEqual(
      [
        {
          id: 'src',
          name: 'src',
          type: 'folder',
          children: [{ id: 'src/App.ts', name: 'App.ts', type: 'file' }],
        },
      ]
    );
  });
});
