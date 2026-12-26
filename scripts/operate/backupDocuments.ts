import { createRequire } from 'node:module';
import path from 'node:path';
import { GuardError, mismatch, rootDir, sha256 } from '../lib/guard.ts';

// The same packages as the Worker.
const api = createRequire(path.join(rootDir, 'apps/api/package.json'));
const Y = api('yjs');
const encoding = api('lib0/encoding');
const decoding = api('lib0/decoding');

const MESSAGE_SYNC = 0;
const MESSAGE_SAVE_STATUS = 64;
const ASK = 0;
const ANSWER = 1;
const UPDATE = 2;
const TIMEOUT_MS = 60_000;

/** A person who signed in as usual. The room decides what this person may read or write. */
export interface RoomAccess {
  api: string;
  token: string;
}
export interface SavedDocument {
  /** The Yjs state of the room, in base64. */
  state: string;
  files: number;
  /** Names and texts of all files. */
  fingerprint: string;
}

/** Opens a saved state without a room. An incomplete state is an error. */
export function describeDocument(state: Uint8Array): Omit<SavedDocument, 'state'> {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  if (doc.store.pendingStructs || doc.store.pendingDs)
    throw new GuardError('failed', 'A saved document is incomplete');
  const files = [...doc.share.keys()].sort().map((name) => [name, doc.getText(name).toString()]);
  return { files: files.length, fingerprint: sha256(JSON.stringify(files)) };
}

const clocks = (state: Uint8Array): Map<number, number> =>
  Y.decodeStateVector(Y.encodeStateVectorFromUpdate(state));

/** Runs `work` with one connection to a room, after the room sent its greeting. */
async function withRoom<T>(
  access: RoomAccess,
  workspaceId: string,
  work: (room: {
    /** What the room holds: the length of the history of each author. */
    holds: Map<number, number>;
    send(kind: number, content: Uint8Array): void;
    /** The whole document, once it contains `expected`. */
    read(expected: Map<number, number>): Promise<Uint8Array>;
  }) => Promise<T>
): Promise<T> {
  const url = new URL(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/room`, access.api);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.searchParams.set('token', access.token);
  const socket = new WebSocket(url);
  socket.binaryType = 'arraybuffer';
  let fail: (reason: Error) => void = () => {};
  const failed = new Promise<never>((_resolve, reject) => (fail = reject));
  failed.catch(() => {});
  const stop = (message: string) => fail(new GuardError('failed', message));
  const timer = setTimeout(() => stop('The room did not answer in time'), TIMEOUT_MS);
  let greet: (holds: Map<number, number>) => void = () => {};
  const greeting = new Promise<Map<number, number>>((resolve) => (greet = resolve));
  let onAnswer: (state: Uint8Array) => void = () => {};
  let wrote = false;

  socket.addEventListener('error', () => stop('The room refused the connection'));
  socket.addEventListener('close', ({ code }) => stop(`The room ended the connection (${code})`));
  socket.addEventListener('message', ({ data }) => {
    if (!(data instanceof ArrayBuffer)) return;
    const decoder = decoding.createDecoder(new Uint8Array(data));
    const type = decoding.readVarUint(decoder);
    // Reading goes on if the room cannot save, because then a copy matters most.
    if (type === MESSAGE_SAVE_STATUS && decoding.readVarUint(decoder) !== 1 && wrote)
      stop('The room could not save the document');
    if (type !== MESSAGE_SYNC) return;
    const kind = decoding.readVarUint(decoder);
    const content = decoding.readVarUint8Array(decoder);
    if (kind === ASK) greet(Y.decodeStateVector(content));
    if (kind === ANSWER) onAnswer(content);
  });

  const send = (kind: number, content: Uint8Array) => {
    wrote ||= kind === UPDATE;
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_SYNC);
    encoding.writeVarUint(encoder, kind);
    encoding.writeVarUint8Array(encoder, content);
    socket.send(encoding.toUint8Array(encoder));
  };
  const read = (expected: Map<number, number>) =>
    Promise.race([
      failed,
      new Promise<Uint8Array>((resolve) => {
        // The room also passes on answers of other people. They hold only what the room lacked,
        // so only the answer to this question has every history from its beginning.
        onAnswer = (state) => {
          const { from, to } = Y.parseUpdateMeta(state);
          const complete = [...expected].every(
            ([author, length]) => from.get(author) === 0 && to.get(author) >= length
          );
          if (complete) resolve(state);
        };
        send(ASK, Y.encodeStateVector(new Y.Doc()));
      }),
    ]);
  try {
    return await work({ holds: await Promise.race([failed, greeting]), send, read });
  } finally {
    clearTimeout(timer);
    socket.close(1000);
  }
}

/** Reads one room and writes nothing. The role Viewer is enough. `null`: the room is empty. */
export function readDocument(access: RoomAccess, workspaceId: string) {
  return withRoom(access, workspaceId, async ({ holds, read }): Promise<SavedDocument | null> => {
    if (!holds.size) return null;
    const state = await read(holds);
    return { state: Buffer.from(state).toString('base64'), ...describeDocument(state) };
  });
}

/** Fills an empty room and compares what the room then holds. Needs the role Editor. */
export async function restoreDocument(
  access: RoomAccess,
  workspaceId: string,
  saved: SavedDocument
): Promise<void> {
  const state = Buffer.from(saved.state, 'base64');
  if (describeDocument(state).fingerprint !== saved.fingerprint)
    throw mismatch('A saved document does not match its fingerprint');
  await withRoom(access, workspaceId, async ({ holds, send, read }) => {
    if (holds.size) throw mismatch('The room is not empty. A backup never replaces a document');
    send(UPDATE, state);
    // The room answers only after it has saved everything before the question.
    const restored = await read(clocks(state));
    if (describeDocument(restored).fingerprint !== saved.fingerprint)
      throw new GuardError('failed', 'The restored document differs from the backup');
  });
}
