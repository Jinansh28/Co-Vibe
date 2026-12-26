/**
 * Room-to-client message reporting whether the shared document is stored on the server.
 * The payload is one varuint: 1 when saved, 0 when the latest save failed. A second one follows
 * only near the daily limit of the project owner: 1 when it is close, 2 when it refused the save.
 * y-protocols uses types 0 to 3. Clients that do not know this type ignore it, and the room never
 * relays it.
 */
export const ROOM_SAVE_STATUS_MESSAGE = 64;

/** The room closed this socket because the user's current role does not allow the operation. */
export const ROOM_ACCESS_DENIED_CLOSE = 4403;
