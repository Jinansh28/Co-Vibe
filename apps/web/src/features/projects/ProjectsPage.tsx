import React, { useState, useEffect } from 'react';
import { useAuth } from '../auth/useAuth.js';
import { useNotification } from '../../context/NotificationContext.js';
import { ProjectCard, ProjectCardData } from './ProjectCard.js';
import { CreateProjectModal } from './CreateProjectModal.js';
import { JoinProjectModal } from './JoinProjectModal.js';
import { apiUrl } from '../../lib/apiConfig.js';

const LOCAL_STORAGE_PROJECTS_KEY = 'co_vibe_projects_cache';
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isValidUuid(id?: string | null): id is string {
  return Boolean(id && UUID_REGEX.test(id));
}

const DEFAULT_STARTER_PROJECT: ProjectCardData = {
  id: 'starter-playground',
  name: 'Co-Vibe Playground',
  description:
    'Default collaborative starter workspace with Monaco editor, terminal execution, and AI agent.',
  createdAt: new Date().toISOString(),
  role: 'owner',
  workspaceCount: 1,
};

function sanitizeCachedProjects(projects: ProjectCardData[]): {
  sanitized: ProjectCardData[];
  changed: boolean;
} {
  let changed = false;
  const sanitized = projects.map((project) => {
    if (project.activeWorkspaceId && !isValidUuid(project.activeWorkspaceId)) {
      changed = true;
      const { activeWorkspaceId: _stale, ...rest } = project;
      return rest;
    }
    return project;
  });
  return { sanitized, changed };
}

function getLocalCachedProjects(): ProjectCardData[] {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const cached = localStorage.getItem(LOCAL_STORAGE_PROJECTS_KEY);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const { sanitized, changed } = sanitizeCachedProjects(parsed);
          if (changed) {
            saveLocalCachedProjects(sanitized);
          }
          return sanitized;
        }
      }
    }
  } catch {
    /* ignore localStorage errors */
  }
  return [DEFAULT_STARTER_PROJECT];
}

async function resolveProjectWorkspaceId(
  projectId: string,
  role?: 'owner' | 'editor' | 'viewer',
  accessToken?: string
): Promise<{ workspaceId?: string; workspaceCount?: number }> {
  if (!isValidUuid(projectId)) {
    return {};
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
  };

  const listRes = await fetch(
    apiUrl(`/api/v1/projects/${encodeURIComponent(projectId)}/workspaces`),
    { headers }
  ).catch(() => null);
  if (!listRes?.ok) return {};

  const listData = await listRes.json().catch(() => null);
  const workspaces = listData?.workspaces;
  if (!Array.isArray(workspaces)) return {};
  if (workspaces.length > 0) {
    const workspace = workspaces.find((item) => isValidUuid(item?.id));
    return { workspaceId: workspace?.id, workspaceCount: workspaces.length };
  }
  if (role !== 'owner' && role !== 'editor') return {};

  const createRes = await fetch(
    apiUrl(`/api/v1/projects/${encodeURIComponent(projectId)}/workspaces`),
    {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'Main Workspace', activeBranch: 'main' }),
    }
  ).catch(() => null);
  if (createRes?.ok) {
    const createdData = await createRes.json().catch(() => ({}));
    const createdId = createdData?.workspace?.id;
    if (isValidUuid(createdId)) {
      return { workspaceId: createdId, workspaceCount: 1 };
    }
  }

  return {};
}

function saveLocalCachedProjects(projects: ProjectCardData[]): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      localStorage.setItem(LOCAL_STORAGE_PROJECTS_KEY, JSON.stringify(projects));
    }
  } catch {
    /* ignore localStorage errors */
  }
}

export interface WorkspaceSelectionMeta {
  projectId: string;
  workspaceId?: string;
  workspaceName?: string;
  branchName?: string;
}

interface ProjectsPageProps {
  onOpenWorkspace?: (projectId: string, workspaceId?: string) => void;
  onOpenWorkspaceMeta?: (meta: WorkspaceSelectionMeta) => void;
  initialProjects?: ProjectCardData[];
}

export const ProjectsPage: React.FC<ProjectsPageProps> = ({
  onOpenWorkspace,
  onOpenWorkspaceMeta,
  initialProjects,
}) => {
  const { user, session, signOut } = useAuth();
  const { showNotification } = useNotification();

  const [projects, setProjects] = useState<ProjectCardData[]>(
    () => initialProjects || getLocalCachedProjects()
  );
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isJoinModalOpen, setIsJoinModalOpen] = useState(false);

  useEffect(() => {
    if (initialProjects) return;

    let isMounted = true;
    const fetchProjects = async () => {
      try {
        setIsLoading(true);
        const res = await fetch(apiUrl('/api/v1/projects'), {
          headers: {
            'Content-Type': 'application/json',
            ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
          },
        });

        if (res.ok) {
          const data = await res.json();
          if (isMounted) {
            const mappedProjects: ProjectCardData[] = (data.projects || []).map((p: any) => {
              const activeWorkspaceId = isValidUuid(p.activeWorkspaceId)
                ? p.activeWorkspaceId
                : undefined;
              return {
                id: p.id,
                name: p.name,
                description: p.description,
                createdAt: p.createdAt,
                role: p.role || 'owner',
                workspaceCount:
                  typeof p.workspaceCount === 'number'
                    ? p.workspaceCount
                    : activeWorkspaceId
                      ? 1
                      : 0,
                activeWorkspaceId,
                joinCode: p.joinCode,
              };
            });
            if (mappedProjects.length > 0) {
              setProjects(mappedProjects);
              saveLocalCachedProjects(mappedProjects);
            } else {
              const cached = getLocalCachedProjects();
              setProjects(cached);
            }
          }
        } else {
          // If API fails or backend offline, retain local cached projects
          if (isMounted) {
            const cached = getLocalCachedProjects();
            setProjects(cached);
          }
        }
      } catch (err) {
        if (isMounted) {
          const cached = getLocalCachedProjects();
          setProjects(cached);
        }
      } finally {
        if (isMounted) setIsLoading(false);
      }
    };

    fetchProjects();
    return () => {
      isMounted = false;
    };
  }, [initialProjects, session?.access_token]);

  const handleCreateProject = async (data: {
    name: string;
    description?: string;
    repoUrl?: string;
  }) => {
    try {
      const res = await fetch(apiUrl('/api/v1/projects'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
        },
        body: JSON.stringify({
          name: data.name,
          description: data.description,
          ...(data.repoUrl ? { repoUrl: data.repoUrl } : {}),
        }),
      });

      if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw new Error(errorData.message || 'Failed to create project');
      }

      const created = await res.json();
      const projectId = created.project?.id || `proj-${Date.now()}`;
      const memberRole = created.member?.role || 'owner';
      let activeWorkspaceId = isValidUuid(created.workspace?.id)
        ? created.workspace.id
        : isValidUuid(created.project?.activeWorkspaceId)
          ? created.project.activeWorkspaceId
          : undefined;
      let workspaceCount = activeWorkspaceId ? 1 : 0;

      if (!activeWorkspaceId && isValidUuid(projectId)) {
        const resolved = await resolveProjectWorkspaceId(
          projectId,
          memberRole,
          session?.access_token
        );
        activeWorkspaceId = resolved.workspaceId;
        workspaceCount = resolved.workspaceCount ?? (activeWorkspaceId ? 1 : 0);
      }

      const newProjectData: ProjectCardData = {
        id: projectId,
        name: created.project?.name || data.name,
        description: created.project?.description || data.description,
        createdAt: created.project?.createdAt || new Date().toISOString(),
        role: memberRole,
        workspaceCount,
        activeWorkspaceId,
        joinCode: created.project?.joinCode,
      };

      setProjects((prev) => {
        const next = [newProjectData, ...prev.filter((p) => p.id !== newProjectData.id)];
        saveLocalCachedProjects(next);
        return next;
      });

      if (isValidUuid(newProjectData.id) && !newProjectData.activeWorkspaceId) {
        showNotification('Project created, but failed to initialize workspace.', 'error');
        return;
      }

      // Automatically open workspace if callback provided
      onOpenWorkspaceMeta?.({
        projectId: newProjectData.id,
        workspaceId: newProjectData.activeWorkspaceId,
        workspaceName: newProjectData.name,
      });
      if (onOpenWorkspace) {
        onOpenWorkspace(newProjectData.id, newProjectData.activeWorkspaceId);
      }
    } catch (err: any) {
      // Fallback for local testing environments without active Worker server
      const newProjectData: ProjectCardData = {
        id: `proj-${Date.now()}`,
        name: data.name,
        description: data.description,
        createdAt: new Date().toISOString(),
        role: 'owner',
        workspaceCount: 0,
      };
      setProjects((prev) => {
        const next = [newProjectData, ...prev.filter((p) => p.id !== newProjectData.id)];
        saveLocalCachedProjects(next);
        return next;
      });
      onOpenWorkspaceMeta?.({
        projectId: newProjectData.id,
        workspaceId: newProjectData.activeWorkspaceId,
        workspaceName: newProjectData.name,
      });
      if (onOpenWorkspace) {
        onOpenWorkspace(newProjectData.id, newProjectData.activeWorkspaceId);
      }
    }
  };

  const handleJoinProject = async (joinCode: string) => {
    const res = await fetch(apiUrl('/api/v1/projects/join'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
      },
      body: JSON.stringify({ joinCode }),
    });

    if (!res.ok) {
      const errorData = await res.json().catch(() => ({}));
      throw new Error(errorData.message || 'Failed to join project');
    }

    const data = await res.json();
    const projectId = data.project.id;
    const memberRole = data.member?.role;
    let activeWorkspaceId = isValidUuid(data.activeWorkspaceId)
      ? data.activeWorkspaceId
      : isValidUuid(data.project?.activeWorkspaceId)
        ? data.project.activeWorkspaceId
        : undefined;
    let workspaceCount = activeWorkspaceId ? 1 : 0;

    if (!activeWorkspaceId && isValidUuid(projectId)) {
      const resolved = await resolveProjectWorkspaceId(
        projectId,
        memberRole,
        session?.access_token
      );
      activeWorkspaceId = resolved.workspaceId;
      workspaceCount = resolved.workspaceCount ?? (activeWorkspaceId ? 1 : 0);
    }

    const newProjectData: ProjectCardData = {
      id: projectId,
      name: data.project.name,
      description: data.project.description,
      createdAt: data.project.createdAt,
      role: memberRole,
      workspaceCount,
      activeWorkspaceId,
      joinCode: data.project.joinCode,
    };

    setProjects((prev) => {
      const filtered = prev.filter((p) => p.id !== newProjectData.id);
      const next = [newProjectData, ...filtered];
      saveLocalCachedProjects(next);
      return next;
    });

    if (isValidUuid(newProjectData.id) && !newProjectData.activeWorkspaceId) {
      showNotification('Joined project, but no accessible workspace was found.', 'error');
      return;
    }

    onOpenWorkspaceMeta?.({
      projectId: newProjectData.id,
      workspaceId: newProjectData.activeWorkspaceId,
      workspaceName: newProjectData.name,
    });
    if (onOpenWorkspace) {
      onOpenWorkspace(newProjectData.id, newProjectData.activeWorkspaceId);
    }
  };

  const filteredProjects = projects.filter(
    (p) =>
      p.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      (p.description && p.description.toLowerCase().includes(searchQuery.toLowerCase()))
  );

  return (
    <div
      data-testid="projects-page"
      style={{
        minHeight: '100vh',
        width: '100vw',
        backgroundColor: 'var(--bg-app, #0f172a)',
        color: 'var(--text-primary, #f8fafc)',
        fontFamily: 'system-ui, -apple-system, sans-serif',
        display: 'flex',
        flexDirection: 'column',
        boxSizing: 'border-box',
      }}
    >
      {/* Top Dashboard Navigation Bar */}
      <header
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '16px 32px',
          borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
          backgroundColor: 'rgba(15, 23, 42, 0.9)',
          backdropFilter: 'blur(12px)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <div
            style={{
              fontSize: '22px',
              fontWeight: 800,
              background: 'linear-gradient(135deg, #818cf8 0%, #c084fc 50%, #f472b6 100%)',
              WebkitBackgroundClip: 'text',
              WebkitTextFillColor: 'transparent',
              letterSpacing: '-0.5px',
            }}
          >
            Co-Vibe
          </div>
          <span
            style={{
              fontSize: '12px',
              color: '#64748b',
              backgroundColor: 'rgba(255, 255, 255, 0.05)',
              padding: '2px 8px',
              borderRadius: '6px',
            }}
          >
            Dashboard
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
          {user && <span style={{ fontSize: '13px', color: '#94a3b8' }}>{user.email}</span>}
          <button
            type="button"
            onClick={() => signOut && signOut()}
            style={{
              padding: '6px 14px',
              borderRadius: '8px',
              border: '1px solid rgba(255, 255, 255, 0.12)',
              backgroundColor: 'transparent',
              color: '#cbd5e1',
              fontSize: '13px',
              fontWeight: 500,
              cursor: 'pointer',
            }}
          >
            Sign Out
          </button>
        </div>
      </header>

      {/* Main Container Content */}
      <main
        style={{
          flex: 1,
          maxWidth: '1200px',
          width: '100%',
          margin: '0 auto',
          padding: '36px 24px',
          boxSizing: 'border-box',
        }}
      >
        {/* Header Action Section */}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '16px',
            marginBottom: '32px',
          }}
        >
          <div>
            <h1
              style={{
                margin: '0 0 6px 0',
                fontSize: '28px',
                fontWeight: 800,
                color: '#f8fafc',
                letterSpacing: '-0.5px',
              }}
            >
              Projects
            </h1>
            <p style={{ margin: 0, fontSize: '14px', color: '#94a3b8' }}>
              Manage your collaborative workspaces and repositories.
            </p>
          </div>

          <button
            type="button"
            data-testid="join-project-btn"
            onClick={() => setIsJoinModalOpen(true)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '8px',
              padding: '12px 20px',
              borderRadius: '10px',
              border: '1px solid rgba(255, 255, 255, 0.1)',
              backgroundColor: 'rgba(255, 255, 255, 0.05)',
              color: '#cbd5e1',
              fontSize: '14px',
              fontWeight: 700,
              cursor: 'pointer',
              transition: 'background-color 0.15s ease',
            }}
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
            >
              <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" />
              <polyline points="10 17 15 12 10 7" />
              <line x1="15" y1="12" x2="3" y2="12" />
            </svg>
            Join Project
          </button>

          <button
            type="button"
            data-testid="create-project-btn"
            onClick={() => setIsModalOpen(true)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '8px',
              padding: '12px 20px',
              borderRadius: '10px',
              border: 'none',
              backgroundColor: '#6366f1',
              color: '#ffffff',
              fontSize: '14px',
              fontWeight: 700,
              cursor: 'pointer',
              boxShadow: '0 4px 14px rgba(99, 102, 241, 0.4)',
              transition: 'transform 0.15s ease, background-color 0.15s ease',
            }}
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
            >
              <path d="M12 5v14M5 12h14" />
            </svg>
            Create Project
          </button>
        </div>

        {/* Filter & Search Bar */}
        <div style={{ marginBottom: '24px' }}>
          <input
            type="text"
            data-testid="project-search-input"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search projects..."
            style={{
              width: '100%',
              maxWidth: '360px',
              padding: '10px 16px',
              borderRadius: '10px',
              backgroundColor: 'rgba(30, 41, 59, 0.6)',
              border: '1px solid rgba(255, 255, 255, 0.1)',
              color: '#ffffff',
              fontSize: '14px',
              outline: 'none',
              boxSizing: 'border-box',
            }}
          />
        </div>

        {/* Projects Grid */}
        {isLoading ? (
          <div
            data-testid="projects-loading"
            style={{
              textAlign: 'center',
              padding: '60px 0',
              color: '#94a3b8',
              fontSize: '14px',
            }}
          >
            Loading projects...
          </div>
        ) : filteredProjects.length === 0 ? (
          <div
            data-testid="empty-projects-state"
            style={{
              textAlign: 'center',
              padding: '64px 24px',
              borderRadius: '16px',
              backgroundColor: 'rgba(30, 41, 59, 0.3)',
              border: '1px dashed rgba(255, 255, 255, 0.15)',
              color: '#94a3b8',
            }}
          >
            <div style={{ fontSize: '36px', marginBottom: '12px' }}>📁</div>
            <h3 style={{ margin: '0 0 8px 0', fontSize: '18px', color: '#e2e8f0' }}>
              {searchQuery ? 'No matching projects found' : 'No projects yet'}
            </h3>
            <p
              style={{
                margin: '0 0 20px 0',
                fontSize: '14px',
                maxWidth: '400px',
                marginInline: 'auto',
              }}
            >
              {searchQuery
                ? 'Try refining your search query or clear the filter.'
                : 'Create your first project to start coding with AI agents and real-time collaboration.'}
            </p>
            {!searchQuery && (
              <button
                type="button"
                onClick={() => setIsModalOpen(true)}
                style={{
                  padding: '10px 18px',
                  borderRadius: '8px',
                  border: 'none',
                  backgroundColor: '#6366f1',
                  color: '#ffffff',
                  fontSize: '14px',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Create Project
              </button>
            )}
          </div>
        ) : (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))',
              gap: '20px',
            }}
          >
            {filteredProjects.map((p) => (
              <ProjectCard
                key={p.id}
                project={p}
                onOpenWorkspace={async (projectId, wsId) => {
                  let targetWorkspaceId = wsId;
                  if (isValidUuid(projectId) && !isValidUuid(targetWorkspaceId)) {
                    try {
                      const resolved = await resolveProjectWorkspaceId(
                        projectId,
                        p.role,
                        session?.access_token
                      );
                      targetWorkspaceId = resolved.workspaceId;
                      if (targetWorkspaceId) {
                        setProjects((prev) => {
                          const next = prev.map((item) =>
                            item.id === projectId
                              ? {
                                  ...item,
                                  activeWorkspaceId: targetWorkspaceId,
                                  workspaceCount:
                                    resolved.workspaceCount ?? item.workspaceCount ?? 1,
                                }
                              : item
                          );
                          saveLocalCachedProjects(next);
                          return next;
                        });
                      }
                    } catch {
                      targetWorkspaceId = undefined;
                    }

                    if (!isValidUuid(targetWorkspaceId)) {
                      showNotification(
                        'Could not open workspace: unable to resolve a valid workspace ID.',
                        'error'
                      );
                      return;
                    }
                  }

                  onOpenWorkspaceMeta?.({
                    projectId,
                    workspaceId: targetWorkspaceId,
                    workspaceName: p.name,
                  });
                  return onOpenWorkspace ? onOpenWorkspace(projectId, targetWorkspaceId) : null;
                }}
              />
            ))}
          </div>
        )}
      </main>

      {/* Create Project Modal */}
      <CreateProjectModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onCreateProject={handleCreateProject}
      />

      {/* Join Project Modal */}
      <JoinProjectModal
        isOpen={isJoinModalOpen}
        onClose={() => setIsJoinModalOpen(false)}
        onJoin={handleJoinProject}
      />
    </div>
  );
};

export default ProjectsPage;
