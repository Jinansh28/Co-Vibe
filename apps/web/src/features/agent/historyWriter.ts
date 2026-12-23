export interface HistoryWrite {
  path: string;
  body: unknown;
  /** PATCH sets a status. A new run replaces it, so an unsaved one is not worth keeping. */
  method?: 'POST' | 'PATCH';
  /** Called with true once the server confirmed it, or false if it will never be saved. */
  onSettled?: (saved: boolean) => void;
}

/** `retry` means that the server is unavailable or gave no answer, so the result is unknown. */
export type WriteResult = 'saved' | 'refused' | 'retry';

const RETRY_DELAYS_MS = [1_000, 3_000];

/** What a history request achieved. Only an explicit success counts as saved. */
export function writeResult(status: number): WriteResult {
  if (status >= 200 && status < 300) return 'saved';
  return status >= 500 || status === 408 || status === 429 ? 'retry' : 'refused';
}

/**
 * Saves the history of one conversation, strictly in order. Nothing is sent after a write that is
 * still missing, so the server never shows a finished task without the records it depends on.
 * Every write carries its own IDs, so sending it again never saves it twice.
 */
export class HistoryWriter {
  private waiting: HistoryWrite[] = [];
  private sending?: Promise<void>;
  private paused = false;
  private incomplete = false;

  constructor(private readonly send: (write: HistoryWrite) => Promise<WriteResult>) {}

  /** True once the server refused a write. Repeating it is pointless, so the rest is dropped. */
  get refused() {
    return this.incomplete;
  }

  refuse() {
    this.incomplete = true;
    const dropped = this.waiting;
    this.waiting = [];
    for (const write of dropped) write.onSettled?.(false);
  }

  add(write: HistoryWrite) {
    if (this.incomplete) return write.onSettled?.(false);
    this.waiting.push(write);
    if (!this.paused) void this.drain(RETRY_DELAYS_MS);
  }

  /** Prepares for a further run, whose own status replaces an unsaved older one. */
  startRun() {
    this.waiting = this.waiting.filter((write) => write.method !== 'PATCH');
  }

  /** Tries whatever is still missing. Returns true only if the server confirmed all of it. */
  async finish(retryDelays = RETRY_DELAYS_MS): Promise<boolean> {
    this.paused = false;
    await this.drain(retryDelays);
    return !this.incomplete && !this.waiting.length;
  }

  private async drain(retryDelays: number[]): Promise<void> {
    if (this.waiting.length) await (this.sending ??= this.sendAll(retryDelays));
  }

  private async sendAll(retryDelays: number[]) {
    while (this.waiting.length && !this.paused) {
      const write = this.waiting[0];
      const result = await this.sendWithRetries(write, retryDelays);
      if (!this.waiting.includes(write)) continue;
      if (result === 'refused') this.refuse();
      else if (result === 'retry') this.paused = true;
      else {
        this.waiting = this.waiting.filter((item) => item !== write);
        write.onSettled?.(true);
      }
    }
    this.sending = undefined;
  }

  private async sendWithRetries(write: HistoryWrite, retryDelays: number[]): Promise<WriteResult> {
    let result = await this.send(write);
    for (const delay of retryDelays) {
      if (result !== 'retry') break;
      await new Promise((resolve) => setTimeout(resolve, delay));
      if (!this.waiting.includes(write)) break;
      result = await this.send(write);
    }
    return result;
  }
}
