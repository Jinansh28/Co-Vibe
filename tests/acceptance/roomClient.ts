import { createHash } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { createRequire } from 'node:module';
import path from 'node:path';
import { rootDir } from '../../scripts/lib/guard.ts';
import { until, type Fixture, type Identity } from './fixture.ts';

// The same packages as the Worker, loaded the same way by Vitest and Playwright.
const api = createRequire(path.join(rootDir, 'apps/api/package.json'));
const Y = api('yjs');
const sync = api('y-protocols/sync');
const encoding = api('lib0/encoding');
const decoding = api('lib0/decoding');

const FILE = 'src/shared.ts';
const MESSAGE_SYNC = 0;
const MESSAGE_SAVE_STATUS = 64;
const MESSAGE_FILL = 65;
/** The user lost access. Clients must not retry. */
export const ACCESS_DENIED = 4403;
/** The service could not answer. Clients keep their work and retry. */
export const TRY_AGAIN = 1013;

const roomUrl = (fixture: Fixture, actor: Identity, workspaceId: string) => {
  const url = new URL(`/api/v1/workspaces/${workspaceId}/room`, fixture.api);
  url.searchParams.set('token', actor.token);
  return url;
};

/** A browser hides why a connection was refused. This reads the HTTP status of the attempt. */
export function connectionStatus(fixture: Fixture, actor: Identity, workspaceId: string) {
  const url = roomUrl(fixture, actor, workspaceId);
  const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise<number>((resolve, reject) => {
    const attempt = send(url, {
      timeout: 30000,
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': Buffer.from('covibe-test-key!').toString('base64'),
      },
    });
    attempt.once('response', (response) => {
      response.resume();
      resolve(response.statusCode ?? 0);
    });
    attempt.once('upgrade', (_response, socket) => {
      socket.destroy();
      resolve(101);
    });
    attempt.once('timeout', () => attempt.destroy(new Error('Connection attempt timed out')));
    attempt.once('error', reject);
    attempt.end();
  });
}

export interface RoomClient {
  readonly closed: { code: number; at: number } | undefined;
  /** Save warnings received from the room: false means that the document is not saved. */
  readonly saves: boolean[];
  /** Bytes of document data received so far. */
  readonly receivedBytes: number;
  text(): string;
  hash(): string;
  /** Size of the document as the room would store it. */
  storedBytes(): number;
  insert(text: string): void;
  /** Asks the room to fill the file if it is new, like the web editor, and waits for the answer. */
  fill(text: string): Promise<void>;
  /** Deletes from the end until this many characters are left. */
  shortenTo(length: number): void;
  /** Waits until the room has handled, and tried to save, everything sent before this call. */
  settled(): Promise<void>;
  /** True if any received frame contains this text, even one the document did not apply. */
  received(text: string): boolean;
  /** Connects again with the same local document, like a browser that kept its edits. */
  reconnect(): Promise<RoomClient>;
  close(): void;
}

/** An awaited answer of the room, and the position that identifies it. */
interface Answer {
  author: number | undefined;
  start: number;
  received: boolean;
}

/** Speaks the room protocol like the web editor: it syncs, sends every edit and never retries. */
export async function openRoom(
  fixture: Fixture,
  actor: Identity,
  workspaceId: string,
  doc = new Y.Doc()
): Promise<RoomClient> {
  const url = roomUrl(fixture, actor, workspaceId);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = new WebSocket(url);
  socket.binaryType = 'arraybuffer';
  const frames: Buffer[] = [];
  const saves: boolean[] = [];
  let receivedBytes = 0;
  let closed: { code: number; at: number } | undefined;
  let failed = false;
  let joined: Answer | undefined;
  const awaited: Answer[] = [];
  let canFill = false;
  let filled = 0;
  let receipts = 0;

  const send = (write: (encoder: any) => void) => {
    if (socket.readyState !== WebSocket.OPEN) return;
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_SYNC);
    write(encoder);
    socket.send(encoding.toUint8Array(encoder));
  };
  const onUpdate = (update: Uint8Array, origin: unknown) => {
    if (origin !== socket) send((encoder) => sync.writeUpdate(encoder, update));
  };
  doc.on('update', onUpdate);

  /**
   * Asks for everything that `doc` lacks. The room also passes on the replies of other members,
   * which have the same type as its answer. To tell them apart, the request names a position just
   * before the end of a text in `known`, a state that the room has reached. Only the answer to
   * this request starts there. An empty room has no such text, and nothing to wait for either.
   */
  const ask = (known: Map<number, number>) => {
    const vector: Map<number, number> = Y.decodeStateVector(Y.encodeStateVector(doc));
    const author = known.has(doc.clientID) ? doc.clientID : [...known.keys()][0];
    const start = Math.min(vector.get(author) ?? 0, (known.get(author) ?? 0) - 1);
    if (known.size) vector.set(author, start);
    const answer: Answer = { author, start, received: false };
    awaited.push(answer);
    send((encoder) => {
      encoding.writeVarUint(encoder, sync.messageYjsSyncStep1);
      encoding.writeVarUint8Array(encoder, Y.encodeStateVector(vector));
    });
    return answer;
  };
  socket.addEventListener('error', () => (failed = true));
  socket.addEventListener('close', (event) => {
    closed ??= { code: event.code, at: Date.now() };
    doc.off('update', onUpdate);
  });
  socket.addEventListener('message', (event) => {
    if (!(event.data instanceof ArrayBuffer)) return;
    const frame = new Uint8Array(event.data);
    const decoder = decoding.createDecoder(frame);
    const type = decoding.readVarUint(decoder);
    if (type === MESSAGE_SAVE_STATUS) {
      const [saved, , answer] = frame.subarray(1);
      if (answer) receipts++;
      else saves.push(saved === 1);
    }
    if (type === MESSAGE_FILL) {
      filled++;
    }
    if (type !== MESSAGE_SYNC) return;
    receivedBytes += frame.byteLength;
    frames.push(Buffer.from(frame));
    const reply = encoding.createEncoder();
    encoding.writeVarUint(reply, MESSAGE_SYNC);
    const content = decoding.clone(decoder);
    const kind = sync.readSyncMessage(decoder, reply, doc, socket);
    if (decoding.hasContent(decoder)) canFill = decoding.readVarUint(decoder) === MESSAGE_FILL;
    if (encoding.length(reply) > 1 && socket.readyState === WebSocket.OPEN)
      socket.send(encoding.toUint8Array(reply));
    decoding.readVarUint(content);
    const payload = decoding.readVarUint8Array(content);
    // The room greets with its state. Asking after the reply to that greeting means that the room
    // has handled the reply too when it answers.
    if (kind === sync.messageYjsSyncStep1) joined ??= ask(Y.decodeStateVector(payload));
    if (kind !== sync.messageYjsSyncStep2) return;
    const { from } = Y.parseUpdateMeta(payload);
    const index = awaited.findIndex(
      ({ author, start }) => author === undefined || from.get(author) === start
    );
    if (index >= 0) awaited.splice(index, 1)[0].received = true;
  });

  await until('the room to send its document', () => {
    if (failed || (closed && !joined?.received)) throw new Error('The room refused the connection');
    return joined?.received;
  });
  const content = () => doc.getText(FILE).toString() as string;
  return {
    get closed() {
      return closed;
    },
    saves,
    get receivedBytes() {
      return receivedBytes;
    },
    text: content,
    hash: () => createHash('sha256').update(content()).digest('hex'),
    storedBytes: () => Y.encodeStateAsUpdate(doc).byteLength,
    insert: (text) => {
      const target = doc.getText(FILE);
      target.insert(target.length, text);
    },
    async fill(text) {
      if (!canFill) throw new Error('The room did not say that it can fill files');
      const before = filled;
      socket.send(
        Buffer.concat([Buffer.from([MESSAGE_FILL]), Buffer.from(JSON.stringify([FILE, text]))])
      );
      await until('the room to fill the file', () => closed || filled > before);
    },
    shortenTo: (length) => {
      const target = doc.getText(FILE);
      target.delete(length, target.length - length);
    },
    async settled() {
      const answer = ask(Y.decodeStateVector(Y.encodeStateVector(doc)));
      await until('the room to answer', () => closed || answer.received, 60_000);
      // The room delivers before it saves, so it is asked for the save separately.
      const before = receipts;
      if (socket.readyState === WebSocket.OPEN) socket.send(Uint8Array.of(MESSAGE_SAVE_STATUS));
      await until('the room to save', () => closed || receipts > before, 60_000);
    },
    received: (text) => frames.some((frame) => frame.includes(text)),
    reconnect: () => openRoom(fixture, actor, workspaceId, doc),
    close() {
      // Does not wait for the answer of the room. `roomClose.test.ts` checks it (BUG-038).
      closed ??= { code: 1000, at: Date.now() };
      doc.off('update', onUpdate);
      socket.close(1000);
    },
  };
}
