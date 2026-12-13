import { useCallback, useEffect, useState } from 'react';
import { ProjectMemberRoleSchema, type ProjectMemberRole } from '@co-vibe/protocol';
import { apiUrl } from '../../lib/apiConfig.js';

export type WorkspaceRole = ProjectMemberRole;
export type AccessState = 'checking' | 'verified' | 'denied' | 'unavailable' | 'local';
interface AccessSnapshot {
  state: AccessState;
  role?: WorkspaceRole;
  checkedScope: string;
}
export function useWorkspaceAccess(
  projectId?: string | null,
  workspaceId?: string | null,
  token?: string,
  userId?: string
) {
  const scope = JSON.stringify([projectId, workspaceId, userId]);
  const [access, setAccess] = useState<AccessSnapshot>({ state: 'checking', checkedScope: '' });
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  useEffect(() => {
    if (!projectId || !workspaceId) {
      setAccess({ state: 'local', checkedScope: scope });
      return;
    }
    if (!token) {
      setAccess({ state: 'denied', checkedScope: scope });
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    let current = true;
    setAccess((old) =>
      old.checkedScope === scope && old.state === 'verified'
        ? old
        : { state: 'checking', checkedScope: scope }
    );
    fetch(apiUrl('/api/v1/projects/' + encodeURIComponent(projectId)), {
      headers: { Authorization: 'Bearer ' + token },
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!current) return;
        if ([401, 403, 404].includes(res.status)) {
          setAccess({ state: 'denied', checkedScope: scope });
          return;
        }
        if (!res.ok) throw new Error('Access unavailable');
        const data = await res.json();
        if (!current) return;
        const role = ProjectMemberRoleSchema.safeParse(data?.role);
        if (
          data?.project?.id !== projectId ||
          !Array.isArray(data?.workspaces) ||
          !data.workspaces.some((item: { id?: string }) => item.id === workspaceId)
        ) {
          setAccess({ state: 'denied', checkedScope: scope });
          return;
        }
        if (!role.success) throw new Error('Access unavailable');
        setAccess({ state: 'verified', role: role.data, checkedScope: scope });
      })
      .catch(() => {
        if (current)
          setAccess((old) =>
            old.checkedScope === scope && old.state === 'verified'
              ? old
              : { state: 'unavailable', checkedScope: scope }
          );
      })
      .finally(() => clearTimeout(timer));
    return () => {
      current = false;
      controller.abort();
      clearTimeout(timer);
    };
  }, [projectId, workspaceId, token, scope, attempt]);
  const effective: AccessSnapshot =
    !projectId || !workspaceId
      ? { state: 'local', checkedScope: scope }
      : !token
        ? { state: 'denied', checkedScope: scope }
        : access.checkedScope !== scope
          ? { state: 'checking', checkedScope: scope }
          : access;
  return {
    ...effective,
    readOnly:
      effective.state !== 'local' &&
      (effective.state !== 'verified' || effective.role === 'viewer'),
    roomAllowed: effective.state === 'local' || effective.state === 'verified',
    retry,
  };
}
