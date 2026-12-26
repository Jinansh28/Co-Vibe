// @vitest-environment jsdom
// @vitest-environment-options {"url":"http://localhost/#error=access_denied&error_code=otp_expired"}
import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import App from '../../App.js';

vi.mock('../../lib/supabaseClient.js', () => ({
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: null }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
    },
  },
}));

it('explains a confirmation link that has expired or was used already', async () => {
  await act(async () => {
    render(<App />);
  });
  expect(screen.getByText(/This confirmation link has expired or was used already/)).toBeDefined();
  expect(screen.getByRole('button', { name: 'Sign In' })).toBeDefined();
});
