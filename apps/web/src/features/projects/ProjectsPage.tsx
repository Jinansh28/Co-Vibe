import React, { useState, useEffect } from 'react';
import { ProjectMemberRoleSchema, type CreateProjectInput } from '@co-vibe/protocol';
import { useAuth } from '../auth/useAuth.js';
import { useNotification } from '../../context/NotificationContext.js';
import type { ProjectCardData } from './ProjectCard.js';
import { ProjectDashboard } from './ProjectDashboard.js';
import { rememberOpenedProject } from './recentProjects.js';
import { CreateProjectModal } from './CreateProjectModal.js';
import { InvalidJoinCodeError, JoinProjectModal } from './JoinProjectModal.js';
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
  onOpenWorkspace: navigateToWorkspace,
  onOpenWorkspaceMeta,
  initialProjects,
}) => {
  const { user, session, signOut } = useAuth();
  const { showNotification } = useNotification();

  const [projects, setProjects] = useState<ProjectCardData[]>(
    () => initialProjects || getLocalCachedProjects()
  );
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [offline, setOffline] = useState(false);
  const [refresh, setRefresh] = useState(0);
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
            setOffline(false);
            setProjects(mappedProjects);
            saveLocalCachedProjects(mappedProjects);
          }
        } else {
          // If API fails or backend offline, retain local cached projects
          if (isMounted) {
            setOffline(true);
            const cached = getLocalCachedProjects();
            setProjects(cached);
          }
        }
      } catch (err) {
        if (isMounted) {
          setOffline(true);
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
  }, [initialProjects, session?.access_token, refresh]);

  function onOpenWorkspace(projectId: string, workspaceId?: string) {
    if (navigateToWorkspace) {
      rememberOpenedProject(user?.id, projectId);
      navigateToWorkspace(projectId, workspaceId);
    }
  }

  const handleCreateProject = async (data: CreateProjectInput) => {
    const res = await fetch(apiUrl('/api/v1/projects'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
      },
      body: JSON.stringify(data),
    });
    const response = await res.json().catch(() => null);
    if (!res.ok)
      throw new Error(response?.message || response?.error || 'Failed to create project.');
    if (!isValidUuid(response?.project?.id))
      throw new Error(
        'The server did not confirm a project ID. Check your dashboard before trying again.'
      );
    const created = response.project;
    const workspaceId = isValidUuid(response.workspace?.id)
      ? response.workspace.id
      : isValidUuid(created.activeWorkspaceId)
        ? created.activeWorkspaceId
        : undefined;
    const project: ProjectCardData = {
      id: created.id,
      name: created.name || data.name,
      description: created.description ?? data.description,
      createdAt: created.createdAt,
      role: response.member?.role,
      joinCode: created.joinCode,
      activeWorkspaceId: workspaceId,
      workspaceCount: workspaceId ? 1 : 0,
    };
    setProjects((prev) => {
      const next = [project, ...prev.filter((item) => item.id !== project.id)];
      saveLocalCachedProjects(next);
      return next;
    });
    return async () => {
      if (!(await handleOpen(project, false))) {
        throw new Error(
          'Project created, but its workspace could not be opened. Retry here or open it from your dashboard.'
        );
      }
    };
  };

  const handleJoinProject = async (joinCode: string) => {
    const token = session?.access_token;
    if (!token) throw new Error('Sign in to join a project.');
    let res: Response;
    try {
      res = await fetch(apiUrl('/api/v1/projects/join'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ joinCode }),
      });
    } catch {
      throw new Error('Could not reach the project service. Check your connection and try again.');
    }
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      if (res.status === 404)
        throw new InvalidJoinCodeError('Invalid or expired collaboration code.');
      if (res.status === 409)
        throw new Error('You are already a member of this project. Open it from your dashboard.');
      throw new Error(
        typeof data?.message === 'string'
          ? data.message
          : 'Could not join the project. Please try again.'
      );
    }
    const project = data?.project;
    const member = data?.member;
    const role = ProjectMemberRoleSchema.safeParse(member?.role);
    if (
      !isValidUuid(project?.id) ||
      typeof project.name !== 'string' ||
      !project.name.trim() ||
      !isValidUuid(member?.id) ||
      !isValidUuid(member?.userId) ||
      member.projectId !== project.id ||
      !role.success
    ) {
      throw new Error(
        'The server did not confirm your project membership. Check your dashboard before trying again.'
      );
    }
    const workspaceId = isValidUuid(data.activeWorkspaceId)
      ? data.activeWorkspaceId
      : isValidUuid(project.activeWorkspaceId)
        ? project.activeWorkspaceId
        : undefined;
    const joined: ProjectCardData = {
      id: project.id,
      name: project.name,
      description: project.description,
      createdAt: project.createdAt,
      role: role.data,
      activeWorkspaceId: workspaceId,
      workspaceCount: workspaceId ? 1 : 0,
      ...(role.data === 'owner' ? { joinCode: project.joinCode } : {}),
    };
    setProjects((prev) => {
      const next = [joined, ...prev.filter((item) => item.id !== joined.id)];
      saveLocalCachedProjects(next);
      return next;
    });
    return async () => {
      if (!(await handleOpen(joined, false))) {
        throw new Error(
          'You joined this project, but its workspace could not be opened. Retry here or open it from your dashboard.'
        );
      }
    };
  };

  const handleOpen = async (project: ProjectCardData, notifyFailure = true) => {
    const projectId = project.id;
    let targetWorkspaceId = project.activeWorkspaceId;
    if (isValidUuid(projectId) && !isValidUuid(targetWorkspaceId)) {
      try {
        const resolved = await resolveProjectWorkspaceId(
          projectId,
          project.role,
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
                    workspaceCount: resolved.workspaceCount ?? item.workspaceCount ?? 1,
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
        if (notifyFailure)
          showNotification(
            'Could not open workspace: unable to resolve a valid workspace ID.',
            'error'
          );
        return false;
      }
    }

    onOpenWorkspaceMeta?.({
      projectId,
      workspaceId: targetWorkspaceId,
      workspaceName: project.name,
    });
    onOpenWorkspace(projectId, targetWorkspaceId);
    return true;
  };

  const metadataName = user?.user_metadata?.full_name || user?.user_metadata?.name;
  const displayName =
    typeof metadataName === 'string' && metadataName.trim()
      ? metadataName.trim()
      : user?.email?.split('@')[0] || 'Developer';

  return (
    <>
      <ProjectDashboard
        name={displayName}
        userId={user?.id}
        email={user?.email}
        projects={projects}
        loading={isLoading}
        offline={offline}
        dialogOpen={isModalOpen || isJoinModalOpen}
        onRetry={() => setRefresh((value) => value + 1)}
        onCreate={() => setIsModalOpen(true)}
        onJoin={() => setIsJoinModalOpen(true)}
        onOpen={handleOpen}
        onSignOut={() => void signOut()}
      />
      {/* Create Project Modal */}
      {isModalOpen && (
        <CreateProjectModal
          onClose={() => setIsModalOpen(false)}
          onCreateProject={handleCreateProject}
        />
      )}

      {/* Join Project Modal */}
      {isJoinModalOpen && (
        <JoinProjectModal onClose={() => setIsJoinModalOpen(false)} onJoin={handleJoinProject} />
      )}
    </>
  );
};

export default ProjectsPage;
