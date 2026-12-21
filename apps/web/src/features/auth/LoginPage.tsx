import React, { useEffect, useRef, useState } from 'react';
import { useAuth } from './useAuth.js';
import { AuthLayout } from './AuthLayout.js';
import { requestPasswordReset, saveRecoveredPassword } from './passwordRecovery.js';
import { useNotification } from '../../context/NotificationContext.js';
import { ProjectIcon } from '../projects/ProjectIcon.js';

const screens = {
  signin: ['Welcome back', 'Sign in to your Co-Vibe workspace.', 'Sign In', 'Signing in…'],
  signup: [
    'Create an account',
    'Set up your account to start building together.',
    'Create Account',
    'Creating account…',
  ],
  request: [
    'Reset your password',
    'Enter your email to request a password reset link.',
    'Send reset link',
    'Sending link…',
  ],
  update: [
    'Choose a new password',
    'Set a new password for your Co-Vibe account.',
    'Save password',
    'Saving password…',
  ],
} as const;
type Mode = keyof typeof screens;

function ModeSwitcher({
  mode,
  busy,
  select,
}: {
  mode: 'signin' | 'signup';
  busy: boolean;
  select: (mode: Mode) => void;
}) {
  return (
    <div role="tablist" aria-label="Account access" className="auth-tabs">
      {(['signin', 'signup'] as const).map((item) => (
        <button
          type="button"
          role="tab"
          key={item}
          id={'tab-' + item}
          aria-controls="auth-form-panel"
          aria-selected={mode === item}
          tabIndex={mode === item ? 0 : -1}
          disabled={busy}
          onClick={() => select(item)}
          onKeyDown={(event) => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            const target =
              event.key === 'Home'
                ? 'signin'
                : event.key === 'End'
                  ? 'signup'
                  : item === 'signin'
                    ? 'signup'
                    : 'signin';
            select(target);
            document.getElementById('tab-' + target)?.focus();
          }}
        >
          {item === 'signin' ? 'Sign In' : 'Sign Up'}
        </button>
      ))}
    </div>
  );
}

interface LoginPageProps {
  onSuccess?: () => void;
  recovery?: { userId: string | null };
}

export function LoginPage({ onSuccess, recovery }: LoginPageProps) {
  const { signInWithEmail, signUpWithEmail } = useAuth();
  const { showNotification } = useNotification();
  const [selected, setSelected] = useState<Mode>('signin');
  const mode = recovery ? (recovery.userId ? 'update' : 'request') : selected;
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [error, setError] = useState<{ field?: 'email' | 'password'; message: string }>();
  const [notice, setNotice] = useState<'confirmation' | 'reset' | 'updated'>();
  const heading = useRef<HTMLHeadingElement>(null);
  const emailInput = useRef<HTMLInputElement>(null);
  const passwordInput = useRef<HTMLInputElement>(null);
  const accountMode = mode === 'signin' || mode === 'signup';
  const [title, description, action, pendingAction] = screens[mode];

  function switchMode(next: Mode) {
    setSelected(next);
    setError(undefined);
    setNotice(undefined);
    setVisible(false);
  }
  function backToSignIn() {
    switchMode('signin');
    requestAnimationFrame(() => emailInput.current?.focus());
  }
  useEffect(() => {
    if (notice || selected === 'request') heading.current?.focus();
  }, [notice, selected]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (lock.current) return;
    const address = email.trim();
    if (mode !== 'update' && (!address || emailInput.current?.validity.typeMismatch)) {
      setError({
        field: 'email',
        message: address ? 'Enter a valid email address.' : 'Enter your email address.',
      });
      emailInput.current?.focus();
      return;
    }
    if (mode !== 'request' && password.length < 6) {
      setError({
        field: 'password',
        message: password ? 'Use at least 6 characters for your password.' : 'Enter your password.',
      });
      passwordInput.current?.focus();
      return;
    }
    lock.current = true;
    setBusy(true);
    setError(undefined);
    try {
      if (mode === 'request') {
        const { error } = await requestPasswordReset(address);
        if (error?.status === 504 || error?.code === 'request_timeout') {
          setError({
            message:
              'The reset request timed out. Check your inbox and spam folder before requesting another link.',
          });
          return;
        }
        if (error) throw error;
        setNotice('reset');
      } else if (mode === 'update' && recovery?.userId) {
        await saveRecoveredPassword(recovery.userId, password);
        setPassword('');
        setNotice('updated');
      } else if (mode === 'signup') {
        const result = await signUpWithEmail(address, password);
        if (result.error) throw result.error;
        if (result.needsEmailConfirmation) {
          setPassword('');
          setNotice('confirmation');
        } else {
          showNotification('Account created successfully!', 'success');
          onSuccess?.();
        }
      } else if (mode === 'signin') {
        const { error } = await signInWithEmail(address, password);
        if (error) throw error;
        showNotification('Successfully signed in!', 'success');
        onSuccess?.();
      }
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : '';
      setError({
        message:
          !message || /failed to fetch|network|load failed/i.test(message)
            ? 'Could not reach Co-Vibe. Check your connection and try again.'
            : message,
      });
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  return (
    <AuthLayout>
      {notice ? (
        <div className="auth-result">
          <h1 ref={heading} tabIndex={-1}>
            {notice === 'updated' ? 'Password updated' : 'Check your email'}
          </h1>
          <p role="status">
            {notice === 'updated' ? (
              'Your new password is ready to use.'
            ) : notice === 'confirmation' ? (
              <>
                Check <strong>{email.trim()}</strong> for a confirmation link before signing in.
              </>
            ) : (
              <>
                If an account exists for <strong>{email.trim()}</strong>, you’ll receive a password
                reset link.
              </>
            )}
          </p>
          {recovery ? (
            <a className="auth-primary" href="/">
              {notice === 'updated' ? 'Continue to Co-Vibe' : 'Return to Co-Vibe'}
            </a>
          ) : (
            <button className="auth-primary" onClick={backToSignIn}>
              Back to sign in
            </button>
          )}
        </div>
      ) : (
        <>
          {accountMode && <ModeSwitcher mode={mode} busy={busy} select={switchMode} />}
          <div
            role={accountMode ? 'tabpanel' : undefined}
            id="auth-form-panel"
            aria-labelledby={accountMode ? 'tab-' + mode : undefined}
          >
            <h1 tabIndex={-1} ref={heading}>
              {title}
            </h1>
            <p className="auth-description">{description}</p>
            {recovery && !recovery.userId && (
              <p role="status" className="auth-message">
                This reset link is unavailable or has expired. Request a fresh link below.
              </p>
            )}
            <form onSubmit={submit} noValidate aria-busy={busy}>
              {mode !== 'update' && (
                <div className="auth-field">
                  <label htmlFor="email">Email Address</label>
                  <input
                    ref={emailInput}
                    id="email"
                    name="email"
                    type="email"
                    autoComplete="email"
                    autoCapitalize="none"
                    spellCheck={false}
                    required
                    value={email}
                    readOnly={busy}
                    placeholder="developer@example.com"
                    aria-invalid={error?.field === 'email'}
                    aria-describedby={error?.field === 'email' ? 'auth-error' : undefined}
                    onChange={(e) => {
                      setEmail(e.target.value);
                      setError(undefined);
                    }}
                  />
                  {error?.field === 'email' && (
                    <small id="auth-error" role="alert">
                      {error.message}
                    </small>
                  )}
                </div>
              )}
              {mode !== 'request' && (
                <div className="auth-field">
                  <div className="auth-label-row">
                    <label htmlFor="password">
                      {mode === 'update' ? 'New password' : 'Password'}
                    </label>
                    {mode === 'signin' && (
                      <button
                        className="auth-link"
                        type="button"
                        disabled={busy}
                        onClick={() => switchMode('request')}
                      >
                        Forgot password?
                      </button>
                    )}
                  </div>
                  <div className="auth-secret">
                    <input
                      id="password"
                      name="password"
                      ref={passwordInput}
                      type={visible ? 'text' : 'password'}
                      required
                      minLength={6}
                      autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
                      placeholder="Enter your password"
                      value={password}
                      readOnly={busy}
                      aria-invalid={error?.field === 'password'}
                      aria-describedby={
                        error?.field === 'password'
                          ? 'auth-error'
                          : mode !== 'signin'
                            ? 'password-hint'
                            : undefined
                      }
                      onChange={(e) => {
                        setPassword(e.target.value);
                        setError(undefined);
                      }}
                    />
                    <button
                      type="button"
                      className="auth-eye"
                      aria-label={visible ? 'Hide password' : 'Show password'}
                      onClick={() => setVisible(!visible)}
                    >
                      <svg
                        aria-hidden="true"
                        width="18"
                        height="18"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.6"
                        strokeLinecap="round"
                      >
                        <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
                        <circle cx="12" cy="12" r="2.6" />
                        {visible && <path d="m3 3 18 18" />}
                      </svg>
                    </button>
                  </div>
                  {error?.field === 'password' ? (
                    <small id="auth-error" role="alert">
                      {error.message}
                    </small>
                  ) : (
                    mode !== 'signin' && (
                      <small id="password-hint">Use at least 6 characters.</small>
                    )
                  )}
                </div>
              )}
              {error && !error.field && (
                <p role="alert" className="auth-message">
                  {error.message}
                </p>
              )}
              <button type="submit" disabled={busy} className="auth-primary">
                {busy ? pendingAction : action}
                {busy ? (
                  <span className="auth-spinner" aria-hidden="true" />
                ) : (
                  <ProjectIcon name="arrow" />
                )}
              </button>
            </form>
            <span role="status" className="auth-sr">
              {busy ? pendingAction : ''}
            </span>
            {mode === 'request' &&
              (recovery ? (
                <a className="auth-back auth-link" href="/">
                  Return to Co-Vibe
                </a>
              ) : (
                <button className="auth-back auth-link" disabled={busy} onClick={backToSignIn}>
                  Back to sign in
                </button>
              ))}
          </div>
        </>
      )}
    </AuthLayout>
  );
}
export default LoginPage;
