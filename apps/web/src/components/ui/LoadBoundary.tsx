import React from 'react';
import '../../features/auth/auth.css';

export function LoadingView({ text, testId }: { text: string; testId?: string }) {
  return (
    <div
      role="status"
      data-testid={testId}
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        height: '100vh',
        width: '100vw',
        backgroundColor: 'var(--bg-app, #0f172a)',
        color: 'var(--text-primary, #f8fafc)',
        fontSize: '14px',
        fontWeight: 500,
      }}
    >
      <div
        style={{
          width: '32px',
          height: '32px',
          border: '3px solid rgba(255, 255, 255, 0.1)',
          borderTopColor: '#6366f1',
          borderRadius: '50%',
          animation: 'auth-spin 0.8s linear infinite',
          marginBottom: '16px',
        }}
      />
      {text}
    </div>
  );
}

/**
 * A page that was open during an update asks for files that no longer exist. Loading the page again
 * gets the new ones.
 */
export class LoadBoundary extends React.Component<
  { children: React.ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div role="alert" style={{ padding: 32, textAlign: 'center' }}>
        <p>The workspace could not be opened. Check your connection, then load the page again.</p>
        <button type="button" onClick={() => window.location.reload()}>
          Load again
        </button>
      </div>
    );
  }
}
