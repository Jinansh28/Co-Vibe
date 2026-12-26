import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TokenManager } from '../src/auth/tokenManager.js';
import { createRuntimePairing } from '../src/server/runtimePairing.js';

/** The answers of the Worker are made up here. `apps/api/tests/runtimePairing.test.ts` has real ones. */
describe('the runtime checks the answer to its pairing request', () => {
  const NOW = Date.UTC(2027, 0, 5, 12) / 1000;
  const DAY = 24 * 60 * 60;
  const workspaceId = '018d82aa-a302-7040-93ab-85393eff5e5c';
  const challengeId = '018d82aa-a302-7040-93ab-85393eff5e5d';
  const code = '482913';
  const token = 'secret-worker-grant';
  const tokens = new TokenManager();

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW * 1000 });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  async function pair(
    answer: () => Response | Promise<Response>,
    { typed = code, signal = new AbortController().signal } = {}
  ) {
    vi.stubGlobal('fetch', async () => answer());
    const onGrant = vi.fn();
    const refused: string[] = [];
    const approve = createRuntimePairing(
      tokens,
      new URL('https://worker.test'),
      onGrant,
      async () => typed,
      (reason) => refused.push(reason)
    );
    const approval = await approve({ workspaceId, challengeId }, signal).catch(() => null);
    return { approval, onGrant, refused };
  }
  const answerWith =
    (overrides: Record<string, unknown> = {}) =>
    () =>
      Response.json({
        token,
        grant: {
          iss: 'co-vibe-worker',
          aud: 'co-vibe-runtime-bridge',
          sub: tokens.getIdentity().runtimeId,
          userId: 'person',
          role: 'runtime',
          workspaceId,
          iat: NOW,
          exp: NOW + DAY,
          ...overrides,
        },
      });

  it('accepts a valid grant without a refusal', async () => {
    const { approval, onGrant, refused } = await pair(answerWith());
    expect(approval?.grant.sub).toBe(tokens.getIdentity().runtimeId);
    expect(onGrant).toHaveBeenCalledOnce();
    expect(refused).toEqual([]);
  });

  it.each([
    ['is expired', { iat: NOW - DAY, exp: NOW }, 'grant_expired'],
    ['expired a second ago, within the clock tolerance', { exp: NOW - 1 }, 'grant_expired'],
    ['lives longer than a day', { exp: NOW + DAY + 1 }, 'grant_invalid'],
    [
      'uses the clock tolerance to live longer',
      { iat: NOW + 30, exp: NOW + DAY + 31 },
      'grant_invalid',
    ],
    ['ends before it starts', { iat: NOW + 20, exp: NOW + 10 }, 'grant_invalid'],
    ['is 31 seconds early', { iat: NOW + 31, exp: NOW + DAY }, 'clock_behind_31s'],
    ['has no time of issue', { iat: undefined }, 'grant_invalid'],
    ['has a broken time of issue', { iat: NOW + 0.5 }, 'grant_invalid'],
    ['comes from another issuer', { iss: 'somebody' }, 'grant_invalid'],
    ['is for another audience', { aud: 'browser' }, 'grant_invalid'],
    ['is for another role', { role: 'owner' }, 'grant_invalid'],
    ['has no user', { userId: '' }, 'grant_invalid'],
    [
      'was issued to another runtime',
      { sub: new TokenManager().getIdentity().runtimeId },
      'grant_for_another_runtime',
    ],
    [
      'is for another workspace',
      { workspaceId: '018d82aa-a302-7040-93ab-85393eff5e5e' },
      'grant_for_another_workspace',
    ],
  ])('refuses a grant that %s', async (_name, overrides, reason) => {
    const { approval, onGrant, refused } = await pair(answerWith(overrides));
    expect(approval).toBeNull();
    expect(onGrant).not.toHaveBeenCalled();
    expect(refused).toEqual([reason]);
  });

  it('names every other reason once', async () => {
    const cases: Array<[Parameters<typeof pair>, string]> = [
      [[answerWith(), { typed: '' }], 'no_code'],
      [[answerWith(), { typed: '12345' }], 'no_code'],
      [[answerWith(), { signal: AbortSignal.abort() }], 'cancelled'],
      [[() => new Response(null, { status: 401 })], 'worker_401'],
      [[() => new Response(null, { status: 426 })], 'worker_426'],
      [[() => Promise.reject(new TypeError('fetch failed'))], 'worker_unreachable'],
      [[() => new Response('<html>')], 'grant_invalid'],
    ];
    for (const [args, reason] of cases) {
      const { approval, onGrant, refused } = await pair(...args);
      expect(approval, reason).toBeNull();
      expect(onGrant, reason).not.toHaveBeenCalled();
      expect(refused).toEqual([reason]);
    }
  });

  it('refuses a second request while the first one waits, without a line in the terminal', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', async () => answerWith()());
    let enter = (_code: string) => {};
    const typed = new Promise<string>((resolve) => (enter = resolve));
    const url = new URL('https://worker.test');
    const request = { workspaceId, challengeId };
    const { signal } = new AbortController();
    for (const onRefused of [undefined, vi.fn()]) {
      const approve = createRuntimePairing(tokens, url, vi.fn(), () => typed, onRefused);
      const first = approve(request, signal);
      expect(await approve(request, signal)).toBeNull();
      if (onRefused) expect(onRefused.mock.calls).toEqual([['busy']]);
      enter(code);
      expect((await first)?.grant.workspaceId).toBe(workspaceId);
    }
    expect(log).not.toHaveBeenCalled();
  });

  it('writes a reason without the code, the grant or an identity to the terminal', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const approve = createRuntimePairing(
      tokens,
      new URL('https://worker.test'),
      vi.fn(),
      async () => code
    );
    const answers = [
      answerWith({ iat: NOW + 90 }),
      answerWith({ exp: NOW - 1 }),
      () => new Response(token, { status: 401 }),
      () => Promise.reject(new Error(`failed with ${token}`)),
    ];
    for (const answer of answers) {
      vi.stubGlobal('fetch', async () => answer());
      await approve({ workspaceId, challengeId }, new AbortController().signal).catch(() => null);
    }
    const lines = log.mock.calls.map((call) => call.join(' '));
    expect(lines).toHaveLength(answers.length);
    expect(lines[0]).toContain('Pairing failed (clock_behind_90s)');
    expect(lines[0]).toContain("This computer's clock is 90 seconds behind");
    for (const line of lines) {
      const { runtimeId, publicKey } = tokens.getIdentity();
      for (const hidden of [code, token, workspaceId, challengeId, runtimeId, publicKey, 'person'])
        expect(line).not.toContain(hidden);
    }
  });
});
