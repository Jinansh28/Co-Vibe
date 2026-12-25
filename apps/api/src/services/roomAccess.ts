import type { Env } from '../middleware/auth.js';
import { roomObject } from './roomObject.js';

/** Only the Worker can reach a room, and its public route never forwards this path. */
export const ROOM_MEMBER_CHANGED_PATH = '/internal/member-changed';

/**
 * Asks each room to close the connections of one person, so that their page reads the new role.
 * It protects nothing: the room checks membership for every operation. A failure is only logged.
 */
export async function closeMemberSockets(
  env: Env['Bindings'] | undefined,
  workspaceIds: string[],
  authUserId: string
): Promise<void> {
  const rooms = env?.WORKSPACE_ROOM;
  if (!rooms) return;
  await Promise.all(
    workspaceIds.map(async (id) => {
      try {
        await roomObject(rooms, id, env).fetch(
          new Request('https://room' + ROOM_MEMBER_CHANGED_PATH, {
            method: 'POST',
            body: JSON.stringify({ userId: authUserId }),
          })
        );
      } catch (err) {
        console.error('A room was not told about a changed member', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    })
  );
}
