// @vitest-environment jsdom
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../App.js';

const auth = vi.hoisted(() => ({
  getSession: vi.fn(),
  onAuthStateChange: vi.fn(),
  signInWithPassword: vi.fn(),
  signUp: vi.fn(),
  signOut: vi.fn(),
  resetPasswordForEmail: vi.fn(),
  updateUser: vi.fn(),
}));
vi.mock('../../lib/supabaseClient.js', () => ({ supabase: { auth } }));
const email = 'dev@example.com';
const credentials = { email, password: 'secret-123456' };
const signUpOptions = { emailRedirectTo: window.location.origin + '/' };
const user = { id: 'test-user', email };
const session = { user, access_token: 'test-token' };
const signedIn = { data: { user, session }, error: null };

beforeEach(() => {
  vi.resetAllMocks();
  auth.getSession.mockResolvedValue({ data: { session: null }, error: null });
  auth.onAuthStateChange.mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } });
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ projects: [] }));
});
afterEach(() => vi.restoreAllMocks());

async function open() {
  await act(async () => {
    render(<App />);
  });
}
function fill(address = email, password = credentials.password) {
  fireEvent.change(screen.getByLabelText('Email Address'), { target: { value: address } });
  fireEvent.change(screen.getByLabelText('Password', { exact: true }), {
    target: { value: password },
  });
}
function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
}
function signUp() {
  fireEvent.click(screen.getByRole('tab', { name: 'Sign Up' }));
}

describe('bot check', () => {
  const widget = { render: vi.fn(), reset: vi.fn(), remove: vi.fn() };
  let options: Record<string, any>;
  beforeEach(() => {
    vi.stubEnv('VITE_TURNSTILE_SITE_KEY', '0x4AAAAAAAfixture0123');
    widget.render.mockImplementation((_element, given) => {
      options = given;
      return 'widget-1';
    });
    window.turnstile = widget;
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    delete window.turnstile;
  });

  it('sends nothing without a token, then sends once with a new token per attempt', async () => {
    auth.signUp.mockResolvedValue({ data: {}, error: new Error('Refused') });
    await open();
    signUp();
    fill();
    click('Create Account');
    expect(screen.getByText(/quick security check/)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(auth.signUp).not.toHaveBeenCalled();

    act(() => options.callback('token-1'));
    await screen.findByText('Refused');
    expect(screen.queryByText(/quick security check/)).toBeNull();
    expect(auth.signUp).toHaveBeenCalledWith({
      ...credentials,
      options: { ...signUpOptions, captchaToken: 'token-1' },
    });
    expect(widget.reset).toHaveBeenCalledWith('widget-1');
    act(() => options.callback('token-2'));
    act(() => options['expired-callback']());
    click('Create Account');
    expect(auth.signUp).toHaveBeenCalledTimes(1);
    await act(async () => options.callback('token-3'));
    expect(auth.signUp).toHaveBeenCalledTimes(2);
    expect(auth.signUp).toHaveBeenLastCalledWith({
      ...credentials,
      options: { ...signUpOptions, captchaToken: 'token-3' },
    });
  });
  it('sends nothing later when the person leaves the form or the check fails', async () => {
    await open();
    fill();
    click('Sign In');
    signUp();
    await act(async () => options.callback('token-1'));
    expect(auth.signInWithPassword).not.toHaveBeenCalled();
    expect(auth.signUp).not.toHaveBeenCalled();

    act(() => options['expired-callback']());
    click('Create Account');
    await act(async () => options['error-callback']());
    expect(screen.getByRole('alert').textContent).toContain('could not load');
    expect(auth.signUp).not.toHaveBeenCalled();
  });
  it('protects signing in and the reset email too', async () => {
    auth.signInWithPassword.mockResolvedValue({ data: {}, error: new Error('Refused') });
    auth.resetPasswordForEmail.mockResolvedValue({ data: {}, error: null });
    await open();
    fill();
    act(() => options.callback('token-1'));
    click('Sign In');
    await screen.findByText('Refused');
    expect(auth.signInWithPassword).toHaveBeenCalledWith({
      ...credentials,
      options: { captchaToken: 'token-1' },
    });
    click('Forgot password?');
    act(() => options.callback('token-2'));
    click('Send reset link');
    await screen.findByRole('heading', { name: 'Check your email' });
    expect(auth.resetPasswordForEmail).toHaveBeenCalledWith(
      email,
      expect.objectContaining({ captchaToken: 'token-2' })
    );
    expect(widget.remove).toHaveBeenCalled();
  });
  it('says so when the check cannot load', async () => {
    await open();
    fill();
    act(() => options['error-callback']());
    click('Sign In');
    expect(screen.getByRole('alert').textContent).toContain('could not load');
    expect(auth.signInWithPassword).not.toHaveBeenCalled();
  });
});

describe('Co-Vibe authentication', () => {
  it('switches modes with the keyboard, keeps typed values and masks the password again', async () => {
    await open();
    fill();
    const password = screen.getByLabelText<HTMLInputElement>('Password', { exact: true });
    click('Show password');
    expect(password.type).toBe('text');
    click('Hide password');
    expect(password.type).toBe('password');
    click('Show password');
    const first = screen.getByRole('tab', { name: 'Sign In' }),
      second = screen.getByRole('tab', { name: 'Sign Up' });
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(second);
    expect(second.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('heading', { name: 'Create an account' })).toBeDefined();
    expect(password.autocomplete).toBe('new-password');
    expect(password.value).toBe(credentials.password);
    expect(password.type).toBe('password');
    fireEvent.keyDown(second, { key: 'Home' });
    expect(document.activeElement).toBe(first);
    expect(screen.getByLabelText<HTMLInputElement>('Email Address').value).toBe(email);
    expect(password.autocomplete).toBe('current-password');
  });
  it.each([
    ['Sign In', '', 'password', 'Enter your email address.', 'email'],
    ['Sign In', 'broken', 'password', 'Enter a valid email address.', 'email'],
    ['Create Account', email, '', 'Enter your password.', 'password'],
    [
      'Create Account',
      email,
      'elevenchars',
      'Use at least 12 characters for your password.',
      'password',
    ],
  ])(
    'validates %s with %s and directs focus to the invalid field',
    async (action, address, password, message, field) => {
      await open();
      if (action === 'Create Account') signUp();
      fill(address, password);
      click(action);
      expect(screen.getByRole('alert').textContent).toBe(message);
      expect(document.activeElement?.id).toBe(field);
      expect(document.activeElement?.getAttribute('aria-invalid')).toBe('true');
      expect(auth.signInWithPassword).not.toHaveBeenCalled();
      expect(auth.signUp).not.toHaveBeenCalled();
    }
  );
  it.each(['Sign In', 'Create Account'])(
    'opens the actual projects dashboard for %s with a session',
    async (action) => {
      await open();
      const api = action === 'Sign In' ? auth.signInWithPassword : auth.signUp;
      api.mockResolvedValueOnce(signedIn);
      if (action === 'Create Account') signUp();
      fill();
      click(action);
      await screen.findByTestId('projects-page');
      expect(api).toHaveBeenCalledWith(
        action === 'Sign In' ? credentials : { ...credentials, options: signUpOptions }
      );
      expect(auth.signOut).not.toHaveBeenCalled();
    }
  );
  it('leaves registration awaiting email confirmation when Supabase returns no session', async () => {
    auth.signUp.mockResolvedValue({ data: { user, session: null }, error: null });
    await open();
    signUp();
    fill();
    click('Create Account');
    await screen.findByRole('heading', { name: 'Check your email' });
    expect(screen.getByRole('status').textContent).toContain(email);
    expect(screen.queryByTestId('projects-page')).toBeNull();
    click('Back to sign in');
    expect(screen.getByLabelText<HTMLInputElement>('Email Address').value).toBe(email);
  });
  it.each(['Sign In', 'Create Account'])(
    'announces service errors and allows retry for %s',
    async (action) => {
      await open();
      const api = action === 'Sign In' ? auth.signInWithPassword : auth.signUp;
      if (action === 'Create Account') signUp();
      fill();
      const message =
        action === 'Sign In' ? 'Invalid login credentials' : 'Email rate limit exceeded';
      api.mockResolvedValueOnce({ data: { user: null, session: null }, error: new Error(message) });
      click(action);
      expect((await screen.findByRole('alert')).textContent).toBe(message);
      api.mockRejectedValueOnce(new TypeError('Failed to fetch'));
      click(action);
      await screen.findByText(/Check your connection/);
      expect(screen.getByLabelText<HTMLInputElement>('Password', { exact: true }).value).toBe(
        credentials.password
      );
      expect(screen.queryByTestId('projects-page')).toBeNull();
    }
  );
  it('still accepts an older, shorter password for signing in', async () => {
    auth.signInWithPassword.mockResolvedValueOnce(signedIn);
    await open();
    fill(email, 'old-1');
    click('Sign In');
    await screen.findByTestId('projects-page');
  });
  it.each([
    ['over_email_send_rate_limit', /Too many emails were requested/],
    ['captcha_failed', /security check did not pass/],
    ['email_not_confirmed', /Confirm your email first/],
    ['signup_disabled', /Registration is closed/],
  ])('explains the service error %s', async (code, message) => {
    auth.signUp.mockResolvedValueOnce({
      data: { user: null, session: null },
      error: Object.assign(new Error('raw text'), { code }),
    });
    await open();
    signUp();
    fill();
    click('Create Account');
    expect((await screen.findByRole('alert')).textContent).toMatch(message);
  });
  it('blocks duplicate submissions and mode switches during a pending request', async () => {
    let finish!: (result: typeof signedIn) => void;
    auth.signInWithPassword.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    await open();
    fill();
    click('Sign In');
    const submit = screen.getByRole<HTMLButtonElement>('button', { name: 'Signing in…' });
    expect(submit.disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>('tab', { name: 'Sign Up' }).disabled).toBe(true);
    fireEvent.submit(submit.form!);
    expect(auth.signInWithPassword).toHaveBeenCalledTimes(1);
    await act(async () => finish(signedIn));
    await screen.findByTestId('projects-page');
  });
  it('restores a previously signed-in session directly to projects', async () => {
    auth.getSession.mockResolvedValue({ data: { session }, error: null });
    await open();
    expect(screen.getByTestId('projects-page')).toBeDefined();
    expect(auth.signInWithPassword).not.toHaveBeenCalled();
    expect(auth.signOut).not.toHaveBeenCalled();
  });
  it('requests a Supabase recovery email after validation and supports retry', async () => {
    await open();
    fill();
    click('Forgot password?');
    expect(screen.queryByLabelText('Password', { exact: true })).toBeNull();
    auth.resetPasswordForEmail.mockRejectedValueOnce(new Error('Failed to fetch'));
    click('Send reset link');
    await screen.findByRole('alert');
    auth.resetPasswordForEmail.mockResolvedValueOnce({
      data: {},
      error: { status: 504, message: 'Gateway Timeout' },
    });
    click('Send reset link');
    await screen.findByText(/The reset request timed out/);
    expect(screen.queryByRole('heading', { name: 'Check your email' })).toBeNull();
    expect(screen.getByLabelText<HTMLInputElement>('Email Address').value).toBe(email);
    auth.resetPasswordForEmail.mockResolvedValueOnce({ data: {}, error: null });
    click('Send reset link');
    await screen.findByRole('heading', { name: 'Check your email' });
    expect(auth.resetPasswordForEmail).toHaveBeenCalledWith(email, {
      redirectTo: window.location.origin + '/reset-password',
    });
    expect(screen.getByRole('status').textContent).toContain('If an account exists');
    expect(auth.updateUser).not.toHaveBeenCalled();
  });
  it('offers a fresh link when the recovery URL has no confirmed recovery event, even with a session', async () => {
    history.replaceState(null, '', '/reset-password');
    try {
      auth.getSession.mockResolvedValue({ data: { session }, error: null });
      await open();
      expect(screen.getByRole('button', { name: 'Send reset link' })).toBeDefined();
      expect(screen.queryByLabelText('New password')).toBeNull();
      expect(auth.updateUser).not.toHaveBeenCalled();
    } finally {
      history.replaceState(null, '', '/');
    }
  });
});
