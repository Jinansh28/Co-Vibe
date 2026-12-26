/**
 * Counts what one room uses in a day. The free limits of Cloudflare are shared by all rooms and
 * start again at 00:00 UTC, so one room must not be able to use them up for everybody.
 *
 * The saved value runs ahead of the real use by up to one step. So the count survives when the
 * room leaves the memory, and only one write per step is needed.
 */
export class DailyBudget {
  private day = '';
  private used = 0;
  private counted = 0;

  constructor(
    private readonly storage: Pick<DurableObjectStorage, 'get' | 'put'>,
    private readonly key: string,
    private readonly step: number,
    private readonly limit: number
  ) {}

  async load(): Promise<void> {
    const saved = await this.storage.get<{ day: string; counted: number }>(this.key);
    if (!saved) return;
    this.day = saved.day;
    this.used = this.counted = saved.counted;
  }

  /** What was used today, for a room that slows down before the limit. */
  usedToday(): number {
    return this.day === today() ? this.used : 0;
  }

  /** Returns false, and counts nothing, if this would exceed the limit of the day. */
  async take(amount: number): Promise<boolean> {
    const used = this.usedToday() + amount;
    if (used > this.limit) return false;
    if (this.day !== today()) {
      this.day = today();
      this.counted = 0;
    }
    this.used = used;
    if (used > this.counted) {
      this.counted = used + this.step;
      await this.storage.put(this.key, { day: this.day, counted: this.counted });
    }
    return true;
  }
}

const today = () => new Date().toISOString().slice(0, 10);
