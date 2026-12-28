import { z } from 'zod';

/**
 * Room-to-client message reporting whether the shared document is stored on the server.
 * The payload is one varuint: 1 when saved, 0 when the latest save failed. A second one follows
 * only near the daily limit of the project owner: 1 when it is close, 2 when it refused the save.
 *
 * The room delivers edits before it saves them, so silence is no proof that they are saved. A
 * client can send this type without a payload. After the next save that contains everything the
 * client sent before, the room answers it with three varuints: both from above, the second one as
 * 0 without a limit, and 1. Older rooms do not answer.
 *
 * y-protocols uses types 0 to 3. Clients that do not know this type ignore it, and the room never
 * relays it.
 */
export const ROOM_SAVE_STATUS_MESSAGE = 64;

/** The room closed this socket because the user's current role does not allow the operation. */
export const ROOM_ACCESS_DENIED_CLOSE = 4403;

/**
 * Puts the text of a file into the shared document once, however many browsers open it (BUG-066).
 * The payload is JSON:
 * - Room to client, `[]`, at the end of its first message: this room can do it. Clients that do
 *   not know this read only the beginning of that message.
 * - Client to room, `[path, text]`: fill this file if it has no text yet.
 * - Room to client, `[path]`: the request was handled, and the text of the file is already sent.
 *
 * Clients that do not know this type ignore it. A client uses it only after the first message, so
 * it still works with an older room.
 */
export const ROOM_FILL_MESSAGE = 65;
export const ROOM_FILL_MAX_PATH = 4096;

const RoomFillSchema = z.union([
  z.tuple([]),
  z.tuple([z.string().min(1).max(ROOM_FILL_MAX_PATH)]),
  z.tuple([z.string().min(1).max(ROOM_FILL_MAX_PATH), z.string()]),
]);
export type RoomFill = z.infer<typeof RoomFillSchema>;

export function encodeRoomFill(fill: RoomFill): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify(fill));
  const frame = new Uint8Array(json.length + 1);
  // The type is below 128, so its varuint is one byte.
  frame[0] = ROOM_FILL_MESSAGE;
  frame.set(json, 1);
  return frame;
}

/** Reads a whole frame, with its type. Returns null if it is not valid. */
export function decodeRoomFill(frame: Uint8Array): RoomFill | null {
  if (frame[0] !== ROOM_FILL_MESSAGE) return null;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(frame.subarray(1));
    return RoomFillSchema.safeParse(JSON.parse(text)).data ?? null;
  } catch {
    return null;
  }
}
