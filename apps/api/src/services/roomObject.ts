import type { Env } from '../middleware/auth.js';

/**
 * The object with this name. `ROOM_LOCATION_HINT` asks Cloudflare to create a new object near the
 * database, because a room checks permissions there for every edit. Cloudflare reads it only when
 * an object is created, so it never moves an existing room.
 */
export function roomObject(
  namespace: DurableObjectNamespace,
  name: string,
  env: Env['Bindings'] | undefined
): DurableObjectStub {
  const id = namespace.idFromName(name);
  const locationHint = env?.ROOM_LOCATION_HINT;
  return locationHint ? namespace.get(id, { locationHint }) : namespace.get(id);
}
