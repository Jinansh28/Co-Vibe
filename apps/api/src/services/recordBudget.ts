import type { Context } from 'hono';
import type { Env } from '../middleware/auth.js';
import { roomObject } from './roomObject.js';

/** Only the Worker can reach a room, and its public route never forwards this path. */
export const ROOM_RECORD_PATH = '/internal/record';
/** The largest request the API reads. */
export const MAX_BODY_BYTES = 1024 * 1024;
/** What one workspace may add to the database in a day. The free database holds 500 MB. */
export const MAX_RECORD_BYTES_PER_DAY = 5 * 1024 * 1024;
/** Counted for each record in addition to its text, so that many small ones count too. */
const RECORD_OVERHEAD_BYTES = 1000;

/**
 * Counts a record that this request adds to the database. Returns the refusal if the workspace has
 * reached its limit of the day. This is no permission check: if the room does not answer, the
 * record is accepted.
 */
export async function refuseOverBudget(
  c: Context<Env>,
  workspaceId: string
): Promise<Response | null> {
  const rooms = c.env?.WORKSPACE_ROOM;
  if (!rooms) return null;
  const bytes = (await c.req.arrayBuffer()).byteLength + RECORD_OVERHEAD_BYTES;
  try {
    const answer = await roomObject(rooms, workspaceId, c.env).fetch(
      new Request('https://room' + ROOM_RECORD_PATH, {
        method: 'POST',
        body: JSON.stringify({ bytes }),
      })
    );
    if (answer.status !== 429) return null;
  } catch (err) {
    console.error('A room did not count a record', {
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
  return c.json(
    {
      error: 'Too Many Requests',
      code: 'DAILY_LIMIT',
      message:
        'This workspace has reached its storage limit for today. It starts again at 00:00 UTC.',
    },
    429
  );
}
