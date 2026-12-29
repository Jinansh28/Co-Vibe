import { randomUUID } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import type { TerminalOutputPayload, WsEnvelope } from '@co-vibe/protocol';
import { redactSecrets } from '@co-vibe/security';

export interface StreamBufferOptions {
  processId: string;
  stream: 'stdout' | 'stderr';
  workspaceId?: string;
  clientId?: string;
  /** Max bytes allowed in sliding window (default: 1 MiB = 1,048,576 bytes) */
  maxBytesPerMinute?: number;
  /** Sliding window duration in milliseconds (default: 60,000 ms) */
  windowDurationMs?: number;
  /** Callback for formatted protocol envelope */
  onEnvelope?: (envelope: WsEnvelope<TerminalOutputPayload>) => void;
  /** Callback for raw payload */
  onPayload?: (payload: TerminalOutputPayload) => void;
  /** Callback for raw string chunk */
  onChunk?: (chunk: string) => void;
}

/** The complete output keeps this many characters of its start, and as many of its end. */
export const KEPT_CHARACTERS = 1024 * 1024;

/** Docker can cut output anywhere. The rest of a cut secret follows at once. */
const HOLD_MS = 100;
const MAX_HELD_CHARACTERS = 16 * 1024;

/** Matches a word at the end of the text of which only the first letters have arrived. */
const cutWord = (words: string[], before: string) =>
  new RegExp(
    `${before}(?:${words
      .map((word) => [...word].reduceRight((rest, letter) => `${letter}(?:${rest})?`, ''))
      .join('|')})$`,
    'i'
  );

/** The ends of a text that may be the first part of something that `redactSecrets` hides. */
const UNFINISHED_SECRETS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----(?:(?!-----END [A-Z ]*PRIVATE KEY-----)[\s\S])*$/,
  /(?<!-)-{1,4}$/,
  /(?<!KEY)-----(?:B(?:E(?:G(?:I(?:N(?: [A-Z ]*-{0,4})?)?)?)?)?)?$/,
  /(?<![A-Za-z0-9_])(?:g|gh|gh[opsur]|gh[opsur]_\w*|gi|git|gith|githu|github|github_\w*)$/,
  /(?<![A-Za-z0-9_])(?:A|AI|AIz|AIza[\w-]*)$/,
  /(?<![A-Za-z0-9_])(?:e|ey|eyJ[\w.-]*)$/,
  /(?<=^|\n)[ \t]*(?:export[ \t]+)?[A-Z0-9]*_[A-Z0-9_]*$/,
  /(?<=^|\n)[ \t]*(?:export[ \t]+)?(?:[A-Z0-9_]+_)?(?:TOKEN|API_KEY|SECRET|PASSWORD|PRIVATE_KEY|SERVICE_ROLE_KEY|DATABASE_URL|POSTGRES_URL)\s*=\s*(?:"[^"\r\n]*|'[^'\r\n]*|[^\s\r\n]*)$/i,
  cutWord(
    ['TOKEN', 'API_KEY', 'SECRET', 'PASSWORD', 'DATABASE_URL', 'POSTGRES_URL'],
    '(?<=^|\\n)[ \\t]*(?:export[ \\t]+)?'
  ),
  cutWord(['authorization'], '(?<![A-Za-z0-9_])'),
  /authorization['"]?\s*:\s*['"]?(?:(?:bearer|basic)\s+)?[^\s'"]*$/i,
];

function unfinishedSecretAt(text: string): number {
  const from = Math.max(0, text.length - MAX_HELD_CHARACTERS);
  const tail = text.slice(from);
  let at = tail.length;
  for (const pattern of UNFINISHED_SECRETS) {
    const found = tail.search(pattern);
    if (found !== -1) at = Math.min(at, found);
  }
  return from + at;
}

export class StreamBuffer {
  private processId: string;
  private stream: 'stdout' | 'stderr';
  private workspaceId: string;
  private clientId: string;
  private maxBytesPerMinute: number;
  private windowDurationMs: number;

  private onEnvelope?: (envelope: WsEnvelope<TerminalOutputPayload>) => void;
  private onPayload?: (payload: TerminalOutputPayload) => void;
  private onChunk?: (chunk: string) => void;

  private windowRecords: Array<{ timestamp: number; bytes: number }> = [];
  private windowBytes = 0;
  private decoder = new StringDecoder('utf8');
  /** The end of the output that may be a part of a secret. */
  private held = '';
  private heldTimer: NodeJS.Timeout | undefined;
  private head = '';
  private tail = '';
  private omitted = 0;
  private throttled: boolean = false;
  private totalBytesReceived: number = 0;

  constructor(options: StreamBufferOptions) {
    this.processId = options.processId;
    this.stream = options.stream;
    this.workspaceId = options.workspaceId || '00000000-0000-0000-0000-000000000000';
    this.clientId = options.clientId || 'daemon';
    this.maxBytesPerMinute = options.maxBytesPerMinute ?? 1024 * 1024; // 1 MiB
    this.windowDurationMs = options.windowDurationMs ?? 60000; // 1 minute
    this.onEnvelope = options.onEnvelope;
    this.onPayload = options.onPayload;
    this.onChunk = options.onChunk;
  }

  public write(chunk: Buffer | string): void {
    clearTimeout(this.heldTimer);
    const text = this.held + (typeof chunk === 'string' ? chunk : this.decoder.write(chunk));
    const at = unfinishedSecretAt(text);
    this.held = text.slice(at);
    if (this.held) this.heldTimer = setTimeout(() => this.release(), HOLD_MS);
    this.accept(text.slice(0, at));
  }

  /** Shows the held end. A question that waits for an answer may look like the start of a secret. */
  private release(): void {
    clearTimeout(this.heldTimer);
    const text = this.held;
    this.held = '';
    this.accept(text);
  }

  private accept(raw: string): void {
    if (!raw) return;
    const text = redactSecrets(raw);
    const bytes = Buffer.byteLength(text, 'utf-8');
    const now = Date.now();

    this.totalBytesReceived += bytes;
    this.keep(text);

    // Prune sliding window
    this.pruneWindow(now);

    const currentWindowBytes = this.getWindowBytes();

    // Once over the limit, wait until half of it is free. Otherwise single small pieces still fit,
    // and each of them is followed by another notice.
    const waiting = this.throttled && currentWindowBytes > this.maxBytesPerMinute / 2;
    if (waiting || currentWindowBytes + bytes > this.maxBytesPerMinute) {
      if (!this.throttled) {
        this.throttled = true;
        const throttleNotice = `\n[Stream throttled: output exceeded ${this.maxBytesPerMinute} bytes/min limit]\n`;
        this.emitChunk(throttleNotice, now);
      }
      return;
    }

    this.throttled = false;
    this.windowRecords.push({ timestamp: now, bytes });
    this.windowBytes += bytes;
    this.emitChunk(text, now);
  }

  /** Keeps memory bounded. The start and the end of a long output say the most. */
  private keep(text: string): void {
    const room = KEPT_CHARACTERS - this.head.length;
    if (room > 0) this.head += text.slice(0, room);
    if (text.length <= room) return;
    this.tail += text.slice(Math.max(0, room));
    if (this.tail.length <= 2 * KEPT_CHARACTERS) return;
    this.omitted += this.tail.length - KEPT_CHARACTERS;
    this.tail = this.tail.slice(-KEPT_CHARACTERS);
  }

  public flush(): void {
    this.held += this.decoder.end();
    this.release();
  }

  public end(): void {
    this.flush();
  }

  public getBufferedContent(): string {
    const gap = this.omitted
      ? `\n[${this.omitted} characters of the output were left out here]\n`
      : '';
    return this.head + gap + this.tail;
  }

  public getTotalBytes(): number {
    return this.totalBytesReceived;
  }

  public isThrottled(): boolean {
    return this.throttled;
  }

  public reset(): void {
    this.windowRecords = [];
    this.windowBytes = 0;
    clearTimeout(this.heldTimer);
    this.decoder = new StringDecoder('utf8');
    this.held = this.head = this.tail = '';
    this.omitted = 0;
    this.throttled = false;
    this.totalBytesReceived = 0;
  }

  private pruneWindow(now: number): void {
    const cutoff = now - this.windowDurationMs;
    while (this.windowRecords.length > 0 && this.windowRecords[0].timestamp < cutoff) {
      this.windowBytes -= this.windowRecords.shift()!.bytes;
    }
  }

  private getWindowBytes(): number {
    return this.windowBytes;
  }

  private emitChunk(text: string, timestamp: number): void {
    if (this.onChunk) {
      this.onChunk(text);
    }

    const payload: TerminalOutputPayload = {
      processId: this.processId,
      data: text,
      stream: this.stream,
      timestamp,
    };

    if (this.onPayload) {
      this.onPayload(payload);
    }

    if (this.onEnvelope) {
      const envelope: WsEnvelope<TerminalOutputPayload> = {
        id: randomUUID(),
        type: 'terminal.output',
        version: 1,
        workspaceId: this.workspaceId,
        clientId: this.clientId,
        timestamp,
        payload,
      };
      this.onEnvelope(envelope);
    }
  }
}
