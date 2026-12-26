/** Codes that a WebSocket reports but that must not be sent. */
const RESERVED_CLOSE_CODES = [1005, 1006, 1015];

/** What to answer when the other side closed a connection with this code. */
export const closeReply = (code: number, reason: string): [code: number, reason: string] =>
  RESERVED_CLOSE_CODES.includes(code) ? [1000, ''] : [code, reason];
