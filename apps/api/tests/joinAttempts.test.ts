import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { sign } from 'hono/jwt';
import app from '../src/index.js';
import {
  MAX_JOIN_ATTEMPTS_PER_ACCOUNT,
  MAX_JOIN_ATTEMPTS_PER_NETWORK,
  networkOf,
} from '../src/services/joinAttempts.js';
import { projectService } from '../src/services/projectService.js';
import { createRoomNamespace } from './helpers/supabaseStub.js';

const SECRET = 'dev-secret-key-change-in-prod';

describe('Limit for trying collaboration codes', () => {
  let rooms: ReturnType<typeof createRoomNamespace>;
  let joinCode: string;
  const env = () => ({ ENVIRONMENT: 'test', WORKSPACE_ROOM: rooms.binding });
  const token = (sub: string) =>
    sign(
      { sub, email: `${sub}@co-vibe.dev`, exp: Math.floor(Date.now() / 1000) + 3600 },
      SECRET,
      'HS256'
    );
  const join = async (person: string, code: string, address?: string) =>
    app.request(
      '/api/v1/projects/join',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${await token(person)}`,
          'Content-Type': 'application/json',
          ...(address && { 'CF-Connecting-IP': address }),
        },
        body: JSON.stringify({ joinCode: code }),
      },
      env() as never
    );

  beforeEach(async () => {
    projectService.reset();
    rooms = createRoomNamespace(() => ({}) as never);
    const { project } = await projectService.createProject('owner', 'owner@co-vibe.dev', {
      name: 'Team',
    });
    joinCode = project.joinCode!;
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('refuses an account after its attempts, also with the right code and at the same moment', async () => {
    const tries = Array.from({ length: MAX_JOIN_ATTEMPTS_PER_ACCOUNT + 5 }, () =>
      join('guesser', 'WRONG1')
    );
    const statuses = (await Promise.all(tries)).map(({ status }) => status);
    expect(statuses.filter((status) => status === 404)).toHaveLength(MAX_JOIN_ATTEMPTS_PER_ACCOUNT);
    expect(statuses.filter((status) => status === 429)).toHaveLength(5);

    const refused = await join('guesser', joinCode);
    expect(refused.status).toBe(429);
    // The answer does not tell whether this code was right.
    expect(await refused.json()).toEqual(await (await join('guesser', 'WRONG1')).json());
    expect((await join('somebody', joinCode)).status).toBe(201);
  });

  it('keeps the count when the counting object starts again, and forgets it the next day', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-28T12:00:00Z') });
    for (let i = 0; i < MAX_JOIN_ATTEMPTS_PER_ACCOUNT; i++) await join('guesser', 'WRONG1');
    for (const name of [...rooms.rooms.keys()]) rooms.restart(name);
    expect((await join('guesser', joinCode)).status).toBe(429);
    vi.setSystemTime(new Date('2026-12-29T00:00:01Z'));
    expect((await join('guesser', joinCode)).status).toBe(201);
  });

  it('does not count right codes, also not after a restart', async () => {
    for (let i = 0; i < MAX_JOIN_ATTEMPTS_PER_ACCOUNT - 1; i++) await join('person', 'WRONG1');
    expect((await join('person', joinCode)).status).toBe(201);
    for (let i = 0; i < 5; i++) expect((await join('person', joinCode)).status).toBe(409);
    for (const name of [...rooms.rooms.keys()]) rooms.restart(name);
    expect((await join('person', 'WRONG1')).status).toBe(404);
    expect((await join('person', joinCode)).status).toBe(429);
  });

  it('refuses a network that tries with many accounts', async () => {
    const people = Math.ceil(MAX_JOIN_ATTEMPTS_PER_NETWORK / MAX_JOIN_ATTEMPTS_PER_ACCOUNT);
    for (let person = 0; person < people; person++)
      for (let i = 0; i < MAX_JOIN_ATTEMPTS_PER_ACCOUNT; i++)
        await join(`guesser${person}`, 'WRONG1', '2001:db8:1:2::' + (i + 1));
    expect((await join('new', joinCode, '2001:db8:1:2:ffff::1')).status).toBe(429);
    expect((await join('new', joinCode, '2001:db8:1:3::1')).status).toBe(201);
  });

  it('refuses, and does not look the code up, if the attempt cannot be counted', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const lookup = vi.spyOn(projectService, 'joinProjectByCode');
    rooms.binding.get = () => ({ fetch: async () => new Response(null, { status: 500 }) }) as never;
    expect((await join('somebody', joinCode)).status).toBe(503);
    expect(lookup).not.toHaveBeenCalled();
  });

  it('stores no address and no account in the names of the counters', async () => {
    await join('guesser', 'WRONG1', '203.0.113.7');
    const names = [...rooms.rooms.keys()].filter((name) => name.startsWith('join-'));
    expect(names).toHaveLength(2);
    for (const name of names) expect(name).toMatch(/^join-(account|network):[0-9a-f]{64}$/);
  });

  it.each([
    ['203.0.113.7', '203.0.113.7'],
    ['2001:DB8:1:2:3:4:5:6', '2001:db8:1:2'],
    ['2001:db8::1', '2001:db8:0:0'],
    ['2001:0db8:0001:0002::1', '2001:db8:1:2'],
    ['::1', '0:0:0:0'],
  ])('reads the network of %s', (address, network) => expect(networkOf(address)).toBe(network));
});
