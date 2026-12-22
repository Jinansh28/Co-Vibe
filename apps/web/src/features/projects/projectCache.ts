import { ProjectMemberRoleSchema } from '@co-vibe/protocol';
import type { ProjectCardData } from './ProjectCard.js';
import { RECENT_PROJECTS_PREFIX } from './recentProjects.js';

const LEGACY_KEY = 'co_vibe_projects_cache';
const CACHE_PREFIX = 'co-vibe.projects.v2.';
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isValidUuid(id: unknown): id is string {
  return typeof id === 'string' && UUID_REGEX.test(id);
}

export function projectCacheKey(userId: string) {
  return CACHE_PREFIX + encodeURIComponent(userId);
}

// The scope is issued only by the authenticated account lifecycle. Its object identity
// changes on logout and account switch, including switching back to a former account.
export interface ProjectCacheScope {
  readonly userId: string;
}
let activeScope: ProjectCacheScope | null = null;

export function discardLegacyProjectCache() {
  try {
    localStorage.removeItem(LEGACY_KEY);
  } catch {
    /* Storage is optional. */
  }
}

export function setProjectCacheAccount(userId?: string) {
  if (activeScope?.userId !== userId) activeScope = userId ? { userId } : null;
  discardLegacyProjectCache();
  try {
    const keepProject = userId ? projectCacheKey(userId) : undefined;
    const keepRecent = userId ? RECENT_PROJECTS_PREFIX + userId : undefined;
    const keys = Array.from({ length: sessionStorage.length }, (_, index) =>
      sessionStorage.key(index)
    );
    for (const key of keys) {
      if (
        key &&
        ((key.startsWith(CACHE_PREFIX) && key !== keepProject) ||
          (key.startsWith(RECENT_PROJECTS_PREFIX) && key !== keepRecent) ||
          key === LEGACY_KEY)
      )
        sessionStorage.removeItem(key);
    }
  } catch {
    /* Storage is optional; the in-memory scope still invalidates late requests. */
  }
}

export function getProjectCacheScope(userId: string) {
  return activeScope?.userId === userId ? activeScope : null;
}

export function isCurrentProjectCacheScope(
  scope: ProjectCacheScope | null
): scope is ProjectCacheScope {
  return scope !== null && scope === activeScope;
}

// Retain only the dashboard fields. A non-owner never receives a cached collaboration code.
export function parseProjectCards(value: unknown): ProjectCardData[] | null {
  if (!Array.isArray(value)) return null;
  const projects: ProjectCardData[] = [];
  for (const raw of value as unknown[]) {
    if (!raw || typeof raw !== 'object') return null;
    const item = raw as Record<string, unknown>;
    if (typeof item.id !== 'string' || typeof item.name !== 'string') return null;
    const role = ProjectMemberRoleSchema.safeParse(item.role);
    const workspaceId = isValidUuid(item.activeWorkspaceId) ? item.activeWorkspaceId : undefined;
    projects.push({
      id: item.id,
      name: item.name,
      description: typeof item.description === 'string' ? item.description : undefined,
      createdAt: typeof item.createdAt === 'string' ? item.createdAt : '',
      role: role.success ? role.data : undefined,
      workspaceCount:
        typeof item.workspaceCount === 'number' &&
        Number.isInteger(item.workspaceCount) &&
        item.workspaceCount >= 0
          ? item.workspaceCount
          : workspaceId
            ? 1
            : 0,
      activeWorkspaceId: workspaceId,
      ...(role.success && role.data === 'owner' && typeof item.joinCode === 'string'
        ? { joinCode: item.joinCode }
        : {}),
    });
  }
  return projects;
}

export function readProjectCache(scope: ProjectCacheScope | null): ProjectCardData[] | null {
  if (!isCurrentProjectCacheScope(scope)) return null;
  try {
    const key = projectCacheKey(scope.userId);
    const raw = sessionStorage.getItem(key);
    if (raw === null) return null;
    const projects = parseProjectCards(JSON.parse(raw));
    if (projects === null) {
      sessionStorage.removeItem(key);
      return null;
    }
    const normalized = JSON.stringify(projects);
    if (raw !== normalized) sessionStorage.setItem(key, normalized);
    return projects;
  } catch {
    return null;
  }
}

export function writeProjectCache(scope: ProjectCacheScope | null, projects: ProjectCardData[]) {
  if (!isCurrentProjectCacheScope(scope)) return;
  try {
    const normalized = parseProjectCards(projects);
    if (normalized !== null)
      sessionStorage.setItem(projectCacheKey(scope.userId), JSON.stringify(normalized));
  } catch {
    /* The online dashboard works without browser storage. */
  }
}

export function clearProjectCache(scope: ProjectCacheScope | null) {
  if (!isCurrentProjectCacheScope(scope)) return;
  try {
    sessionStorage.removeItem(projectCacheKey(scope.userId));
  } catch {
    /* Storage is optional. */
  }
}
