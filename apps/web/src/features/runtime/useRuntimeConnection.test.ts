// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeStatus } from '../../lib/runtimeConfig.js';
import { useRuntimeConnection } from './useRuntimeConnection.js';

const read = vi.hoisted(() => vi.fn<() => Promise<RuntimeStatus>>());
vi.mock('../../lib/runtimeConfig.js', () => ({
  readRuntimeStatus: read,
  pairWithRuntime: vi.fn(),
  forgetRuntimeGrant: vi.fn(),
}));

const paired = (expiresAt = Date.now() + 3_600_000): RuntimeStatus => ({
  status: 'paired',
  runtimeId: 'rt-1',
  expiresAt,
});
const unconfirmed: RuntimeStatus = { status: 'unpaired', unconfirmed: true };

async function start(first: RuntimeStatus) {
  read.mockResolvedValue(first);
  const { result } = renderHook(() => useRuntimeConnection('ws-1', 'token', 'user-1', 15_000));
  await act(() => vi.advanceTimersByTimeAsync(0));
  return {
    state: () => result.current.state,
    next: async (status: RuntimeStatus) => {
      read.mockResolvedValue(status);
      await act(() => vi.advanceTimersByTimeAsync(15_000));
      return result.current.state;
    },
  };
}

describe('BUG-099: the shown runtime connection', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('stays connected after one check without an answer, and is lost after two', async () => {
    const page = await start(paired());
    expect(page.state()).toBe('connected');
    expect(await page.next(unconfirmed)).toBe('connected');
    expect(await page.next(paired())).toBe('connected');
    expect(await page.next(unconfirmed)).toBe('connected');
    expect(await page.next(unconfirmed)).toBe('lost');
    expect(await page.next(paired())).toBe('connected');
  });

  it('shows a refusal, a stopped runtime and an expired pairing at once', async () => {
    const page = await start(paired());
    expect(await page.next({ status: 'unpaired' })).toBe('lost');
    await page.next(paired());
    expect(await page.next({ status: 'offline' })).toBe('lost');
    await page.next(paired(Date.now() + 16_000));
    expect(await page.next(unconfirmed)).toBe('lost');
  });

  it('does not claim a connection that was never confirmed', async () => {
    const page = await start(unconfirmed);
    expect(page.state()).toBe('disconnected');
  });
});

it('BUG-103: shows the reason why the runtime cannot be reached, also if it names the network', async () => {
  const detail = 'Allow local network access, then reload the page.';
  read.mockResolvedValue({ status: 'offline', detail });
  const { result } = renderHook(() => useRuntimeConnection('ws-1', 'token', 'user-1', 15_000));
  await act(() => result.current.connect());
  expect(result.current).toMatchObject({ state: 'error', error: detail });
});
