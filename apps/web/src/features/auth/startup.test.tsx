// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react';
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { AuthProvider } from './AuthProvider.js';
import { useAuth } from './useAuth.js';

vi.mock('../../lib/supabaseClient.js', () => ({
  supabase: {
    auth: {
      // The service never answers.
      getSession: () => new Promise(() => {}),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    },
  },
}));

const Status = () => <p>{useAuth().isLoading ? 'loading' : 'ready'}</p>;

afterEach(() => vi.useRealTimers());

it('stops loading if the sign-in service never answers (BUG-012)', async () => {
  vi.useFakeTimers();
  render(
    <AuthProvider>
      <Status />
    </AuthProvider>
  );
  expect(screen.getByText('loading')).toBeDefined();
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(screen.getByText('ready')).toBeDefined();
});
