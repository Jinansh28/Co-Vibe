import type { ProjectMemberRole } from '@co-vibe/protocol';

/** How long an operation may wait for an unavailable database before its socket must retry. */
export const AUTHORIZATION_HOLD_MS = 5000;
const ATTEMPT_TIMEOUT_MS = 2000;
const FIRST_RETRY_DELAY_MS = 250;
const MAX_RETRY_DELAY_MS = 1000;

export type MemberRoles = ReadonlyMap<string, ProjectMemberRole>;

/** One database snapshot. Users in `users` but not in `roles` are confirmed non-members. */
export interface MembershipCheck {
  startedAt: number;
  users: ReadonlySet<string>;
  roles: MemberRoles;
}

interface QueueOptions<T> {
  /** Must read current roles from the primary database and throw when it cannot. */
  loadRoles(userIds: string[], signal: AbortSignal): Promise<MemberRoles>;
  /** Users whose sockets are open now. Every check covers them as recipients. */
  connectedUsers(): Iterable<string>;
  process(batch: T[], check: MembershipCheck): Promise<void>;
  /** Membership could not be read. Nothing in the batch may be applied or answered. */
  unavailable(batch: T[]): void;
  /** How long to collect operations before the next batch. The next check starts after that. */
  pauseMs?(): number;
}

export function canWrite(role: ProjectMemberRole | undefined): boolean {
  return role === 'owner' || role === 'editor';
}

/**
 * Authorizes room operations in arrival order. Each batch is judged by a query that started
 * after everything in the batch arrived, and only one batch is in progress at a time. An
 * operation that arrives during a query therefore waits for the next one. See ADR-015.
 */
export class RoomAuthorizationQueue<T extends { userId?: string }> {
  private waiting: Array<{ item: T; arrivedAt: number; done: () => void }> = [];
  private running = false;
  /** Waiting for the end of a pause is not waiting for the database. */
  private pausedUntil = 0;

  constructor(private readonly options: QueueOptions<T>) {}

  /** Resolves when the item has been processed or refused. */
  submit(item: T): Promise<void> {
    return new Promise((done) => {
      this.waiting.push({ item, arrivedAt: Date.now(), done });
      if (!this.running) void this.run();
    });
  }

  private async run(): Promise<void> {
    this.running = true;
    while (this.waiting.length > 0) {
      const entries = this.waiting;
      this.waiting = [];
      const batch = entries.map((entry) => entry.item);
      try {
        const check = await this.check(batch, Math.max(entries[0].arrivedAt, this.pausedUntil));
        if (check) await this.options.process(batch, check);
        else this.options.unavailable(batch);
      } catch (err) {
        console.error('Room operation failed', err);
        this.options.unavailable(batch);
      }
      for (const entry of entries) entry.done();
      const pause = this.options.pauseMs?.() ?? 0;
      if (pause) {
        await new Promise((resolve) => setTimeout(resolve, pause));
        this.pausedUntil = Date.now();
      }
    }
    this.running = false;
  }

  private async check(batch: T[], oldestArrival: number): Promise<MembershipCheck | null> {
    const deadline = Math.max(oldestArrival + AUTHORIZATION_HOLD_MS, Date.now() + 1000);
    let delay = FIRST_RETRY_DELAY_MS;
    for (;;) {
      const startedAt = Date.now();
      const users = new Set(this.options.connectedUsers());
      for (const { userId } of batch) if (userId) users.add(userId);
      try {
        const timeout = Math.min(ATTEMPT_TIMEOUT_MS, deadline - startedAt);
        return { startedAt, users, roles: await this.attempt([...users], timeout) };
      } catch (err) {
        if (Date.now() + delay >= deadline) {
          console.error('Room membership is unavailable', {
            error: err instanceof Error ? err.message : String(err),
          });
          return null;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, delay));
      delay = Math.min(delay * 2, MAX_RETRY_DELAY_MS);
    }
  }

  /** A result that arrives after the timeout is discarded, never used for a later batch. */
  private async attempt(userIds: string[], timeoutMs: number): Promise<MemberRoles> {
    if (userIds.length === 0) return new Map();
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new Error('Membership query timed out'));
        controller.abort();
      }, timeoutMs);
    });
    try {
      return await Promise.race([this.options.loadRoles(userIds, controller.signal), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}
