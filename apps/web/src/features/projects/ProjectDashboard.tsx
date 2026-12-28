import React, { useEffect, useRef, useState } from 'react';
import { ProjectCard, type ProjectCardData } from './ProjectCard.js';
import { ProjectIcon, type ProjectIconName } from './ProjectIcon.js';
import { recentProjectIds } from './recentProjects.js';
import './projects.css';

type ProjectView = 'Home' | 'My Projects' | 'Shared Projects' | 'Recent';
const navigation: { label: ProjectView; icon: ProjectIconName }[] = [
  { label: 'Home', icon: 'home' },
  { label: 'My Projects', icon: 'folder' },
  { label: 'Shared Projects', icon: 'people' },
  { label: 'Recent', icon: 'clock' },
];
const documentation = 'https://github.com/Jinansh28/Co-Vibe#readme';

interface DashboardProps {
  name: string;
  email?: string;
  userId?: string;
  projects: ProjectCardData[];
  loading: boolean;
  listError: 'offline' | 'denied' | null;
  dialogOpen: boolean;
  onRetry: () => void;
  onCreate: () => void;
  onJoin: () => void;
  onOpen: (project: ProjectCardData) => void;
  onShowMembers: (projectId: string) => void;
  onSignOut: () => void;
}

export function ProjectDashboard({
  name,
  email,
  userId,
  projects,
  loading,
  listError,
  dialogOpen,
  onRetry,
  onCreate,
  onJoin,
  onOpen,
  onShowMembers,
  onSignOut,
}: DashboardProps) {
  const [view, setView] = useState<ProjectView>('Home');
  const [query, setQuery] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const account = useRef<HTMLDetailsElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => [...word][0])
    .join('')
    .toUpperCase();
  const queryText = query.trim().toLowerCase();
  const candidates =
    view === 'Recent'
      ? recentProjectIds(userId).flatMap(
          (id) => projects.find((project) => project.id === id) ?? []
        )
      : projects;
  const visible = candidates.filter((project) => {
    const inView =
      view === 'Home' ||
      view === 'Recent' ||
      (view === 'My Projects'
        ? project.role === 'owner'
        : project.role === 'editor' || project.role === 'viewer');
    return (
      inView &&
      (project.name.toLowerCase().includes(queryText) ||
        project.description?.toLowerCase().includes(queryText))
    );
  });

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (
        dialogOpen ||
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        !(event.target instanceof HTMLElement)
      )
        return;
      if (event.target.closest('input, textarea, select, [contenteditable=true]')) return;
      if (event.key === '/') {
        event.preventDefault();
        search.current?.focus();
      }
      if (event.key.toLowerCase() === 'n') {
        event.preventDefault();
        onCreate();
      }
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [dialogOpen, onCreate]);

  function selectView(next: ProjectView) {
    setView(next);
    setQuery('');
  }

  function emptyState() {
    if (listError && !projects.length)
      return {
        title: 'Projects unavailable',
        description: 'Retry to load projects for your account.',
        label: 'Retry loading projects',
        action: onRetry,
      };
    if (queryText)
      return {
        title: 'No matching projects found',
        description: 'Try another name or description.',
        label: 'Clear search',
        action: () => setQuery(''),
      };
    if (view === 'Recent')
      return {
        title: 'No recently opened projects',
        description: 'Open a project from Home to see it here.',
        label: 'Back to Home',
        action: () => selectView('Home'),
      };
    if (view === 'Shared Projects')
      return {
        title: 'No shared projects yet',
        description: 'Enter a collaboration code to join a project.',
        label: 'Join a project',
        action: onJoin,
      };
    return {
      title: 'No projects yet',
      description: 'Create a project or join an existing workspace.',
      label: 'Create a project',
      action: onCreate,
    };
  }
  const empty = emptyState();

  return (
    <div className="pd" data-testid="projects-page">
      <aside className="pd-sidebar">
        <button
          className="pd-brand"
          type="button"
          onClick={() => selectView('Home')}
          aria-label="Co-Vibe home"
        >
          <svg width="31" height="31" viewBox="0 0 32 32" aria-hidden="true">
            <path fill="var(--pd-accent)" d="M11 2h11l7 7v9l-6-4-4-5h-7l-6 7-5-3z" />
            <path fill="var(--pd-logo-light)" d="m2 15 6-2 5 5h7l5-5 5 4-4 8-6 5H9l-7-7z" />
          </svg>
          Co-Vibe
        </button>
        <nav className="pd-nav" aria-label="Project navigation">
          {navigation.map(({ label, icon }) => (
            <button
              key={label}
              type="button"
              aria-current={view === label ? 'page' : undefined}
              onClick={() => selectView(label)}
            >
              <ProjectIcon name={icon} />
              {label}
            </button>
          ))}
        </nav>
        <a className="pd-help" href={documentation} target="_blank" rel="noreferrer">
          <ProjectIcon name="book" />
          Documentation
        </a>
        <details
          className="pd-account"
          ref={account}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null))
              event.currentTarget.open = false;
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && account.current) {
              account.current.open = false;
              account.current.querySelector('summary')?.focus();
            }
          }}
        >
          <summary aria-label={'Account for ' + name}>
            <span className="pd-avatar">{initials}</span>
            <span className="pd-account-name">{name}</span>
            <ProjectIcon name="down" />
          </summary>
          <div className="pd-account-menu">
            {email && <span>{email}</span>}
            <button type="button" onClick={onSignOut}>
              <ProjectIcon name="exit" />
              Sign Out
            </button>
          </div>
        </details>
      </aside>
      <div className="pd-body">
        <header className="pd-topbar">
          <label className="pd-search">
            <ProjectIcon name="search" />
            <input
              ref={search}
              aria-label="Search projects"
              type="search"
              data-testid="project-search-input"
              placeholder="Search projects..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <kbd>/</kbd>
          </label>
          <span className="pd-avatar pd-top-avatar" aria-hidden="true">
            {initials}
          </span>
        </header>
        <main className="pd-main">
          <div className="pd-heading">
            <div>
              <h1>
                {view === 'Home' ? (
                  <>
                    Welcome back, <span>{name.split(/\s+/)[0]}!</span>{' '}
                    <span aria-hidden="true">👋</span>
                  </>
                ) : (
                  view
                )}
              </h1>
              <p>
                {view === 'Home'
                  ? 'Collaborate. Code. Build together with Co-Vibe.'
                  : view === 'My Projects'
                    ? 'Projects you own.'
                    : view === 'Recent'
                      ? 'Projects opened in this browser tab.'
                      : 'Projects you’ve joined as a collaborator.'}
              </p>
            </div>
            <div className="pd-actions">
              <button
                className="pd-btn"
                type="button"
                data-testid="join-project-btn"
                onClick={onJoin}
              >
                <ProjectIcon name="people" />
                Join Project
              </button>
              <button
                className="pd-btn pd-primary"
                type="button"
                data-testid="create-project-btn"
                onClick={onCreate}
              >
                <ProjectIcon name="plus" />
                New Project
              </button>
            </div>
          </div>
          {listError && (
            <div className="pd-offline" role="status">
              {listError === 'denied'
                ? 'Project access could not be verified. Retry after signing in again.'
                : projects.length
                  ? 'Couldn’t refresh projects. Showing the local list.'
                  : 'Couldn’t refresh projects. No saved projects for this account.'}
              <button onClick={onRetry} type="button">
                Retry
              </button>
            </div>
          )}
          <section aria-label="Project list" aria-busy={loading}>
            {loading ? (
              <div className="pd-empty" role="status" data-testid="projects-loading">
                Loading your projects…
              </div>
            ) : visible.length ? (
              <div
                className="pd-grid"
                ref={grid}
                onKeyDown={(e) => {
                  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
                  const buttons = Array.from(
                    grid.current?.querySelectorAll<HTMLButtonElement>(
                      '.pd-open:not(.pd-show-members)'
                    ) ?? []
                  );
                  const index = buttons.indexOf(e.target as HTMLButtonElement);
                  if (index < 0) return;
                  e.preventDefault();
                  buttons[
                    (index + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
                  ]?.focus();
                }}
              >
                {visible.map((project) => (
                  <ProjectCard
                    key={project.id}
                    project={project}
                    onOpenWorkspace={() => onOpen(project)}
                    onShowMembers={() => onShowMembers(project.id)}
                  />
                ))}
              </div>
            ) : (
              <div className="pd-empty" data-testid="empty-projects-state">
                <span className="pd-empty-icon">
                  <ProjectIcon name={queryText ? 'search' : 'folder'} />
                </span>
                <h2>{empty.title}</h2>
                <p>{empty.description}</p>
                <button type="button" className="pd-btn" onClick={empty.action}>
                  {empty.label}
                </button>
              </div>
            )}
          </section>
          {view === 'Home' && (
            <div className="pd-lower">
              <section aria-labelledby="pd-quick-title">
                <h2 id="pd-quick-title">Quick Actions</h2>
                <div className="pd-quick-grid">
                  <button className="pd-quick" type="button" onClick={onCreate}>
                    <span className="pd-quick-icon">
                      <ProjectIcon name="plus" />
                    </span>
                    <span>
                      Create a New Project<small>Start from scratch</small>
                    </span>
                    <ProjectIcon name="chevron" />
                  </button>
                  <button className="pd-quick" type="button" onClick={onJoin}>
                    <span className="pd-quick-icon">
                      <ProjectIcon name="people" />
                    </span>
                    <span>
                      Join a Project<small>Enter a collaboration code</small>
                    </span>
                    <ProjectIcon name="chevron" />
                  </button>
                  <a className="pd-quick" href={documentation} target="_blank" rel="noreferrer">
                    <span className="pd-quick-icon">
                      <ProjectIcon name="book" />
                    </span>
                    <span>
                      Documentation<small>Read the project guide</small>
                    </span>
                    <ProjectIcon name="chevron" />
                  </a>
                </div>
              </section>
              <aside className="pd-invite">
                <ProjectIcon name="people" />
                <h2>Ready to collaborate?</h2>
                <p>Share a project’s join code to invite your team.</p>
                <button type="button" onClick={() => selectView('My Projects')}>
                  View my projects <ProjectIcon name="arrow" />
                </button>
              </aside>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
