import React, { useState, useEffect, useLayoutEffect, useRef } from 'react';
import type { Session, User } from '@supabase/supabase-js';
import { ProjectMemberRoleSchema, type CreateProjectInput } from '@co-vibe/protocol';
import { useAuth } from '../auth/useAuth.js';
import { useNotification } from '../../context/NotificationContext.js';
import type { ProjectCardData } from './ProjectCard.js';
import { ProjectDashboard } from './ProjectDashboard.js';
import { rememberOpenedProject } from './recentProjects.js';
import { CreateProjectModal } from './CreateProjectModal.js';
import { InvalidJoinCodeError, JoinProjectModal } from './JoinProjectModal.js';
import { MembersDialog } from './MembersDialog.js';
import { apiUrl } from '../../lib/apiConfig.js';
import {
  clearProjectCache,
  getProjectCacheScope,
  isCurrentProjectCacheScope,
  isValidUuid,
  parseProjectCards,
  readProjectCache,
  writeProjectCache,
  type ProjectCacheScope,
} from './projectCache.js';

async function resolveProjectWorkspaceId(
  projectId: string,
  role: 'owner' | 'editor' | 'viewer' | undefined,
  accessToken: string,
  isCurrent: () => boolean
): Promise<{ workspaceId?: string; workspaceCount?: number }> {
  if (!isCurrent() || !isValidUuid(projectId)) {
    return {};
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
  };

  const list = async (): Promise<Array<{ id?: string }> | null> => {
    const response = await fetch(
      apiUrl(`/api/v1/projects/${encodeURIComponent(projectId)}/workspaces`),
      { headers }
    ).catch(() => null);
    if (!isCurrent() || !response?.ok) return null;
    const data = await response.json().catch(() => null);
    return Array.isArray(data?.workspaces) ? data.workspaces : null;
  };
  const first = (workspaces: Array<{ id?: string }>) => ({
    workspaceId: workspaces.find((item) => isValidUuid(item?.id))?.id,
    workspaceCount: workspaces.length,
  });

  const workspaces = await list();
  if (!workspaces) return {};
  if (workspaces.length > 0) return first(workspaces);
  if (!isCurrent() || (role !== 'owner' && role !== 'editor')) return {};

  const createRes = await fetch(
    apiUrl(`/api/v1/projects/${encodeURIComponent(projectId)}/workspaces`),
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'Main Workspace',
        activeBranch: 'main',
        // Somebody else may have created one since the list was read (BUG-049).
        onlyIfNone: true,
      }),
    }
  ).catch(() => null);
  if (createRes?.ok) {
    const createdData = await createRes.json().catch(() => ({}));
    const createdId = createdData?.workspace?.id;
    if (isValidUuid(createdId)) {
      // The list decides which one is opened, so that everybody opens the same one.
      const current = await list();
      if (!current) return {};
      return current.length > 0 ? first(current) : { workspaceId: createdId, workspaceCount: 1 };
    }
  }

  return {};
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

export const ProjectsPage: React.FC<ProjectsPageProps> = (props) => {
  const { user, session, isLoading, signOut } = useAuth();
  if (isLoading || !user?.id || !session?.access_token || session.user?.id !== user.id) return null;
  return (
    <AccountProjectsPage key={user.id} {...props} user={user} session={session} signOut={signOut} />
  );
};

function AccountProjectsPage({
  onOpenWorkspace: navigateToWorkspace,
  onOpenWorkspaceMeta,
  initialProjects,
  user,
  session,
  signOut,
}: ProjectsPageProps & {
  user: User;
  session: Session;
  signOut: ReturnType<typeof useAuth>['signOut'];
}) {
  const { showNotification } = useNotification();
  const [projects, setProjects] = useState<ProjectCardData[]>(
    () => initialProjects ?? readProjectCache(getProjectCacheScope(user.id)) ?? []
  );
  const projectsRef = useRef(projects);
  const mounted = useRef(false);
  const [isLoading, setIsLoading] = useState(!initialProjects);
  const [listError, setListError] = useState<'offline' | 'denied' | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isJoinModalOpen, setIsJoinModalOpen] = useState(false);
  const [membersOf, setMembersOf] = useState<string | null>(null);
  const shownProject = projects.find((project) => project.id === membersOf);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  function isCurrent(scope: ProjectCacheScope | null) {
    return mounted.current && isCurrentProjectCacheScope(scope);
  }

  function publishProjects(
    scope: ProjectCacheScope | null,
    next: ProjectCardData[],
    persist = true
  ) {
    if (!isCurrent(scope)) return;
    projectsRef.current = next;
    if (persist) writeProjectCache(scope, next);
    setProjects(next);
  }

  useEffect(() => {
    if (initialProjects) return;
    const scope = getProjectCacheScope(user.id);
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && isCurrent(scope);
    const fetchProjects = async () => {
      if (!current()) return;
      setIsLoading(true);
      try {
        const res = await fetch(apiUrl('/api/v1/projects'), {
          cache: 'no-store',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${session.access_token}`,
          },
          signal: controller.signal,
        });
        if (!current()) return;
        if (res.status === 401 || res.status === 403) {
          clearProjectCache(scope);
          publishProjects(scope, [], false);
          setListError('denied');
          return;
        }
        if (!res.ok) throw new Error('Project service unavailable');
        const data = await res.json();
        if (!current()) return;
        const listed = parseProjectCards(data?.projects);
        if (listed === null) throw new Error('Invalid project list');
        publishProjects(scope, listed);
        setListError(null);
      } catch {
        if (current()) {
          setListError('offline');
          publishProjects(scope, readProjectCache(scope) ?? projectsRef.current, false);
        }
      } finally {
        if (current()) setIsLoading(false);
      }
    };
    void fetchProjects();
    return () => controller.abort();
  }, [initialProjects, user.id, session.access_token, refresh]);

  function onOpenWorkspace(projectId: string, workspaceId?: string) {
    if (navigateToWorkspace) {
      rememberOpenedProject(user.id, projectId);
      navigateToWorkspace(projectId, workspaceId);
    }
  }

  const handleCreateProject = async (data: CreateProjectInput) => {
    const scope = getProjectCacheScope(user.id);
    if (!isCurrent(scope)) throw new Error('Your account changed. Sign in to continue.');
    const res = await fetch(apiUrl('/api/v1/projects'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify(data),
    });
    const response = await res.json().catch(() => null);
    if (!isCurrent(scope)) throw new Error('Your account changed. Sign in to continue.');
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
      ...(response.member?.role === 'owner' ? { joinCode: created.joinCode } : {}),
      activeWorkspaceId: workspaceId,
      workspaceCount: workspaceId ? 1 : 0,
    };
    publishProjects(scope, [
      project,
      ...projectsRef.current.filter((item) => item.id !== project.id),
    ]);
    return async () => {
      if (!(await handleOpen(project, false))) {
        throw new Error(
          'Project created, but its workspace could not be opened. Retry here or open it from your dashboard.'
        );
      }
    };
  };

  const handleJoinProject = async (joinCode: string) => {
    const scope = getProjectCacheScope(user.id);
    if (!isCurrent(scope)) throw new Error('Your account changed. Sign in to continue.');
    const token = session.access_token;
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
    if (!isCurrent(scope)) throw new Error('Your account changed. Sign in to continue.');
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
    publishProjects(scope, [
      joined,
      ...projectsRef.current.filter((item) => item.id !== joined.id),
    ]);
    return async () => {
      if (!(await handleOpen(joined, false))) {
        throw new Error(
          'You joined this project, but its workspace could not be opened. Retry here or open it from your dashboard.'
        );
      }
    };
  };

  const handleOpen = async (project: ProjectCardData, notifyFailure = true) => {
    const scope = getProjectCacheScope(user.id);
    if (!isCurrent(scope)) return false;
    const projectId = project.id;
    let targetWorkspaceId = project.activeWorkspaceId;
    if (isValidUuid(projectId) && !isValidUuid(targetWorkspaceId)) {
      try {
        const resolved = await resolveProjectWorkspaceId(
          projectId,
          project.role,
          session.access_token,
          () => isCurrent(scope)
        );
        if (!isCurrent(scope)) return false;
        targetWorkspaceId = resolved.workspaceId;
        if (targetWorkspaceId) {
          publishProjects(
            scope,
            projectsRef.current.map((item) =>
              item.id === projectId
                ? {
                    ...item,
                    activeWorkspaceId: targetWorkspaceId,
                    workspaceCount: resolved.workspaceCount ?? item.workspaceCount ?? 1,
                  }
                : item
            )
          );
        }
      } catch {
        targetWorkspaceId = undefined;
      }

      if (!isCurrent(scope)) return false;
      if (!isValidUuid(targetWorkspaceId)) {
        if (notifyFailure)
          showNotification(
            'Could not open workspace: unable to resolve a valid workspace ID.',
            'error'
          );
        return false;
      }
    }

    if (!isCurrent(scope)) return false;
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
        listError={listError}
        dialogOpen={isModalOpen || isJoinModalOpen || Boolean(shownProject)}
        onRetry={() => setRefresh((value) => value + 1)}
        onCreate={() => setIsModalOpen(true)}
        onJoin={() => setIsJoinModalOpen(true)}
        onOpen={handleOpen}
        onShowMembers={setMembersOf}
        onSignOut={async () => {
          const { error, signedOut } = await signOut();
          if (error && signedOut)
            showNotification(
              `You are signed out in this browser, but other devices may still be signed in. The sign-in service did not confirm it: ${error.message}`,
              'warning'
            );
          else if (error) showNotification('Could not sign out: ' + error.message, 'error');
        }}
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

      {shownProject && (
        <MembersDialog
          project={shownProject}
          accessToken={session.access_token}
          onClose={() => setMembersOf(null)}
          onCodeReplaced={(joinCode) =>
            publishProjects(
              getProjectCacheScope(user.id),
              projectsRef.current.map((item) =>
                item.id === shownProject.id ? { ...item, joinCode } : item
              )
            )
          }
          onUncertain={() => setRefresh((value) => value + 1)}
        />
      )}
    </>
  );
}

export default ProjectsPage;
