/** Rooms saved before BUG-029 have only this value. Documents that fit still use it. */
const WHOLE = 'docState';
const INDEX = 'docParts';
const partKey = (part: number) => `docPart:${part}`;

/**
 * Below the 131,072 bytes that Cloudflare accepts for one value in a key-value-backed Durable
 * Object, with room for the encoding of the value. Production uses this storage type.
 */
export const DOCUMENT_PART_BYTES = 120_000;
/** One request can read or write 128 values. More would also strain the memory of a room. */
const MAX_PARTS = 64;
export const MAX_DOCUMENT_BYTES = MAX_PARTS * DOCUMENT_PART_BYTES;

interface DocumentIndex {
  parts: number;
  bytes: number;
}

/** How many rows one save writes, for a document of this size. */
export function rowsForSave(bytes: number): number {
  return bytes <= DOCUMENT_PART_BYTES ? 1 : Math.ceil(bytes / DOCUMENT_PART_BYTES) + 1;
}

type RoomStorage = Pick<DurableObjectStorage, 'get' | 'put' | 'transaction'>;

/** The saved document of a room, as one value or, if it is too large for that, in parts. */
export class RoomDocument {
  private parts = 0;

  constructor(private readonly storage: RoomStorage) {}

  /**
   * Returns every saved Yjs state. After a document grew, the older whole copy is still there, and
   * applying both gives the newest document, because Yjs merges states. An incomplete document
   * throws, so that nobody works on it and saves it over what is left.
   */
  async load(): Promise<Uint8Array[]> {
    const whole = await this.storage.get<Uint8Array | ArrayBuffer>(WHOLE);
    const index = await this.storage.get<DocumentIndex>(INDEX);
    const states = whole ? [new Uint8Array(whole)] : [];
    if (!index) return states;

    const keys = Array.from({ length: index.parts }, (_, part) => partKey(part));
    const saved = await this.storage.get<Uint8Array>(keys);
    const state = new Uint8Array(index.bytes);
    let offset = 0;
    for (const key of keys) {
      const part = saved.get(key);
      if (!part || offset + part.byteLength > index.bytes)
        throw new Error('The saved document of this room is incomplete');
      state.set(new Uint8Array(part), offset);
      offset += part.byteLength;
    }
    if (offset !== index.bytes) throw new Error('The saved document of this room is incomplete');
    this.parts = index.parts;
    return [...states, state];
  }

  /** Saves all of it or nothing. If it throws, the last saved document is unchanged. */
  async save(state: Uint8Array): Promise<void> {
    const parts =
      state.byteLength <= DOCUMENT_PART_BYTES
        ? 0
        : Math.ceil(state.byteLength / DOCUMENT_PART_BYTES);
    if (parts > MAX_PARTS)
      throw new RangeError(`Documents cannot be larger than ${MAX_DOCUMENT_BYTES} bytes.`);
    const before = this.parts;
    if (!parts && !before) return this.storage.put(WHOLE, state);

    const unused = Array.from({ length: Math.max(0, before - parts) }, (_, i) =>
      partKey(parts + i)
    );
    await this.storage.transaction(async (storage) => {
      if (parts) {
        const values: Record<string, unknown> = {
          [INDEX]: { parts, bytes: state.byteLength } satisfies DocumentIndex,
        };
        // Copies, because the storage would save the whole buffer behind a view.
        for (let part = 0; part < parts; part++)
          values[partKey(part)] = state.slice(
            part * DOCUMENT_PART_BYTES,
            (part + 1) * DOCUMENT_PART_BYTES
          );
        await storage.put(values);
      } else {
        await storage.put(WHOLE, state);
        await storage.delete(INDEX);
      }
      if (unused.length) await storage.delete(unused);
    });
    this.parts = parts;
  }
}
