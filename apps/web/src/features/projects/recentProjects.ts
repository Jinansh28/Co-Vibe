// Store only project IDs, scoped to this account and browser tab.
export const RECENT_PROJECTS_PREFIX = 'co-vibe.recent.';
export function recentProjectIds(userId?: string): string[] {
  if (!userId) return [];
  try {
    const ids: unknown = JSON.parse(
      sessionStorage.getItem(RECENT_PROJECTS_PREFIX + userId) || '[]'
    );
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

export function rememberOpenedProject(userId: string | undefined, projectId: string) {
  if (!userId) return;
  const ids = recentProjectIds(userId).filter((id) => id !== projectId);
  try {
    sessionStorage.setItem(
      RECENT_PROJECTS_PREFIX + userId,
      JSON.stringify([projectId, ...ids].slice(0, 20))
    );
  } catch {
    // Opening a workspace also works when browser storage is unavailable.
  }
}
