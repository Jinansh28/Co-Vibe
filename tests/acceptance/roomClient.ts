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
  let answers = 0;
  let failed = false;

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

  const ask = () => send((encoder) => sync.writeSyncStep1(encoder, doc));
  socket.addEventListener('open', ask);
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
    if (type === MESSAGE_SAVE_STATUS) saves.push(decoding.readVarUint(decoder) === 1);
    if (type !== MESSAGE_SYNC) return;
    receivedBytes += frame.byteLength;
    frames.push(Buffer.from(frame));
    const reply = encoding.createEncoder();
    encoding.writeVarUint(reply, MESSAGE_SYNC);
    const kind = sync.readSyncMessage(decoder, reply, doc, socket);
    if (encoding.length(reply) > 1 && socket.readyState === WebSocket.OPEN)
      socket.send(encoding.toUint8Array(reply));
    if (kind === sync.messageYjsSyncStep2) answers++;
  });

  await until('the room to send its document', () => {
    if (failed || (closed && !answers)) throw new Error('The room refused the connection');
    return answers;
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
    shortenTo: (length) => {
      const target = doc.getText(FILE);
      target.delete(length, target.length - length);
    },
    async settled() {
      // The room handles one batch at a time and answers only after it saved that batch.
      const before = answers;
      ask();
      await until('the room to answer', () => closed || answers > before, 60_000);
    },
    received: (text) => frames.some((frame) => frame.includes(text)),
    reconnect: () => openRoom(fixture, actor, workspaceId, doc),
    close() {
      // The room does not answer a close frame, so waiting for one takes Node ten seconds.
      closed ??= { code: 1000, at: Date.now() };
      doc.off('update', onUpdate);
      socket.close(1000);
    },
  };
}
