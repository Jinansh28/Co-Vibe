// @vitest-environment jsdom
// @vitest-environment-options {"url":"http://localhost/reset-password"}
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from './AuthProvider.js';
import { ProtectedRoute } from './ProtectedRoute.js';
import { NotificationProvider } from '../../context/NotificationContext.js';
import type { AuthChangeEvent, Session } from '@supabase/supabase-js';

const service = vi.hoisted(() => {
  const listeners = new Set<(event: AuthChangeEvent, session: Session | null) => void>();
  const auth = {
    getSession: vi.fn(),
    updateUser: vi.fn(),
    onAuthStateChange: (callback: (event: AuthChangeEvent, session: Session | null) => void) => {
      listeners.add(callback);
      return { data: { subscription: { unsubscribe: () => listeners.delete(callback) } } };
    },
  };
  return {
    auth,
    emit: (event: AuthChangeEvent, session: Session | null) =>
      listeners.forEach((fn) => fn(event, session)),
  };
});
vi.mock('../../lib/supabaseClient.js', () => ({ supabase: { auth: service.auth } }));
const session = { user: { id: 'recovery-user' } } as Session;
beforeEach(() => {
  service.emit('SIGNED_OUT', null);
  service.auth.getSession.mockResolvedValue({ data: { session }, error: null });
  service.auth.updateUser.mockReset();
});
async function open() {
  await act(async () => {
    render(
      <NotificationProvider>
        <AuthProvider>
          <ProtectedRoute>Projects</ProtectedRoute>
        </AuthProvider>
      </NotificationProvider>
    );
  });
}
describe('Emailed password recovery return', () => {
  it('accepts an early SDK recovery event, preserves the form on rejection, and saves on retry', async () => {
    service.emit('PASSWORD_RECOVERY', session);
    await open();
    const input = screen.getByLabelText<HTMLInputElement>('New password');
    fireEvent.change(input, { target: { value: 'short' } });
    const button = screen.getByRole('button', { name: 'Save password' });
    fireEvent.click(button);
    expect(service.auth.updateUser).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: 'new-password' } });
    service.auth.updateUser.mockResolvedValueOnce({
      error: new Error('Choose a different password'),
    });
    fireEvent.click(button);
    await screen.findByText('Choose a different password');
    expect(input.value).toBe('new-password');
    service.auth.updateUser.mockResolvedValueOnce({ data: { user: session.user }, error: null });
    fireEvent.click(button);
    await screen.findByRole('heading', { name: 'Password updated' });
    expect(service.auth.updateUser).toHaveBeenLastCalledWith({ password: 'new-password' });
    expect(screen.getByRole('link', { name: 'Continue to Co-Vibe' }).getAttribute('href')).toBe(
      '/'
    );
  });
  it('withdraws the password form when the account changes during recovery', async () => {
    await open();
    await act(async () => service.emit('PASSWORD_RECOVERY', session));
    expect(screen.getByLabelText('New password')).toBeDefined();
    await act(async () => service.emit('SIGNED_IN', { user: { id: 'other-user' } } as Session));
    expect(screen.queryByLabelText('New password')).toBeNull();
    expect(screen.getByRole('button', { name: 'Send reset link' })).toBeDefined();
    expect(service.auth.updateUser).not.toHaveBeenCalled();
  });
});
