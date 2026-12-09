import React, { useEffect, useRef } from 'react';
import { ProjectIcon } from '../projects/ProjectIcon.js';
import './auth.css';

export function AuthLayout({ children }: { children: React.ReactNode }) {
  const page = useRef<HTMLElement>(null);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    function resize() {
      page.current?.style.setProperty('--auth-height', viewport!.height + 'px');
      const field = document.activeElement;
      if (field instanceof HTMLInputElement && page.current?.contains(field)) {
        field.scrollIntoView({ block: 'nearest' });
      }
    }
    resize();
    viewport.addEventListener('resize', resize);
    return () => viewport.removeEventListener('resize', resize);
  }, []);
  return (
    <main className="auth-screen" ref={page}>
      <div className="auth-layout">
        <aside className="auth-brand" aria-label="About Co-Vibe">
          <div className="auth-wordmark">
            <svg width="32" height="32" viewBox="0 0 32 32" aria-hidden="true">
              <path fill="var(--pd-accent)" d="M11 2h11l7 7v9l-6-4-4-5h-7l-6 7-5-3z" />
              <path fill="var(--pd-logo-light)" d="m2 15 6-2 5 5h7l5-5 5 4-4 8-6 5H9l-7-7z" />
            </svg>
            Co-Vibe
          </div>
          <div className="auth-intro">
            <p className="auth-tagline">
              Collaborate.
              <br />
              <span>Code. Create.</span>
            </p>
            <p className="auth-summary">
              A shared coding workspace for you, your team, and your AI assistant.
            </p>
            <ul>
              <li>
                <ProjectIcon name="bolt" /> AI-powered coding
              </li>
              <li>
                <ProjectIcon name="people" /> Real-time collaboration
              </li>
              <li>
                <ProjectIcon name="code" /> Local execution
              </li>
            </ul>
          </div>
          <div className="auth-waves" aria-hidden="true" />
        </aside>
        <section className="auth-content" aria-label="Account access">
          <div className="auth-card">{children}</div>
        </section>
      </div>
    </main>
  );
}
