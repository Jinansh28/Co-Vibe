import type { WorkspaceRole } from './useWorkspaceAccess.js';
import { presenceColorIndex, presenceName, presenceColors } from '@co-vibe/collaboration';

export type CollaborationState = 'connecting' | 'reconnecting' | 'connected' | 'offline' | 'failed';
export interface Participant {
  clientId: number;
  userId?: string;
  name: string;
  color: number;
  local: boolean;
  activeFile?: string;
  role?: WorkspaceRole;
}
export interface CollaborationSnapshot {
  state: CollaborationState;
  participants: Participant[];
  sharedFiles: string[];
  /** The room reported that its latest save failed. */
  saveFailed?: boolean;
  /** The daily limit of the project owner is close, or it refused the latest save. */
  saveLimit?: 'near' | 'reached';
  /** This browser keeps what is not saved, and sends it later. */
  copyKept?: boolean;
  /** The room refused this connection because of the current role. */
  accessDenied?: boolean;
}
export const emptyCollaboration: CollaborationSnapshot = {
  state: 'offline',
  participants: [],
  sharedFiles: [],
};
export const collaborationLabels: Record<CollaborationState, string> = {
  connecting: 'Connecting',
  reconnecting: 'Reconnecting',
  connected: 'Synchronized',
  offline: 'Offline',
  failed: 'Connection failed',
};
export const collaborationDescriptions: Record<CollaborationState, string> = {
  connecting: 'Establishing the workspace connection and synchronizing documents.',
  reconnecting: 'Reconnecting to the room. Your current editor remains open.',
  connected: 'The collaboration room has synchronized.',
  offline: 'The collaboration room is offline. This is a connection state.',
  failed: 'Could not establish collaboration. Check your connection or retry.',
};

export interface PresenceProfile {
  name: string;
  color: string;
  userId?: string;
  role?: WorkspaceRole;
}
function safeRole(role: unknown): WorkspaceRole | undefined {
  return role === 'owner' || role === 'editor' || role === 'viewer' ? role : undefined;
}
export function validSharedPath(path: unknown): path is string {
  return (
    typeof path === 'string' &&
    path.length > 0 &&
    path.length <= 512 &&
    !path.startsWith('/') &&
    !/^[A-Za-z]:/.test(path) &&
    !Array.from(path).some(
      (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127
    ) &&
    !path.includes('\\') &&
    path.split('/').every((part) => part && part !== '.' && part !== '..')
  );
}

export function readParticipants(
  states: Map<number, unknown>,
  localClientId: number,
  profile: PresenceProfile
): Participant[] {
  const participants = new Map<string, Participant>();
  const colors = presenceColors(states, { clientId: localClientId, user: profile });
  const local = states.get(localClientId) as { activeFile?: unknown } | undefined;
  const own: Participant = {
    clientId: localClientId,
    userId: profile.userId,
    name: presenceName(profile.name),
    color: colors.get(localClientId) ?? presenceColorIndex(profile.userId || profile.name),
    local: true,
    role: profile.role,
    activeFile: validSharedPath(local?.activeFile) ? local.activeFile : undefined,
  };
  participants.set('local', own);
  for (const [clientId, raw] of states) {
    if (clientId === localClientId || !raw || typeof raw !== 'object') continue;
    const state = raw as {
      user?: { name?: unknown; userId?: unknown; role?: unknown };
      activeFile?: unknown;
    };
    if (typeof state.user?.name !== 'string' || !state.user.name.trim()) continue;
    const userId =
      typeof state.user.userId === 'string' && state.user.userId.length <= 128
        ? state.user.userId
        : undefined;
    if (userId && userId === profile.userId) continue;
    const key = userId ? 'user:' + userId : 'client:' + clientId;
    if (participants.has(key)) continue;
    const name = presenceName(state.user.name);
    participants.set(key, {
      clientId,
      userId,
      name,
      color: colors.get(clientId) ?? presenceColorIndex(userId || name),
      local: false,
      role: safeRole(state.user.role),
      activeFile: validSharedPath(state.activeFile) ? state.activeFile : undefined,
    });
  }
  return [...participants.values()].sort(
    (a, b) =>
      Number(b.local) - Number(a.local) || a.name.localeCompare(b.name) || a.clientId - b.clientId
  );
}

export interface SharedFolder {
  id: string;
  name: string;
  type: 'folder';
  children: SharedEntry[];
}
export type SharedEntry = SharedFolder | { id: string; name: string; type: 'file' };
export function sharedFileTree(paths: string[]): SharedEntry[] {
  const root: SharedEntry[] = [];
  for (const path of [...new Set(paths)].sort()) {
    if (!validSharedPath(path)) continue;
    const parts = path.split('/');
    let children = root;
    for (let i = 0; i < parts.length; i++) {
      const id = parts.slice(0, i + 1).join('/');
      const existing = children.find((item) => item.id === id);
      if (i === parts.length - 1) {
        if (!existing) children.push({ id, name: parts[i], type: 'file' });
        break;
      }
      if (existing?.type === 'file') break;
      if (existing?.type === 'folder') {
        children = existing.children;
        continue;
      }
      const folder: SharedFolder = { id, name: parts[i], type: 'folder', children: [] };
      children.push(folder);
      children = folder.children;
    }
  }
  return root;
}
