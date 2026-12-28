/**
 * Counts what one workspace or one owner uses in a day. The free limits of Cloudflare are shared by
 * everybody and start again at 00:00 UTC, so nobody must be able to use them up alone.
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
    private limit: number
  ) {}

  async load(): Promise<void> {
    const saved = await this.storage.get<{ day: string; counted: number }>(this.key);
    if (!saved) return;
    this.day = saved.day;
    this.used = this.counted = saved.counted;
  }

  /** For an object whose limit depends on what it counts. */
  limitTo(limit: number): this {
    this.limit = limit;
    return this;
  }

  /** What was used today. */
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

  /** For something that was counted today before it was known not to count. */
  async giveBack(amount: number): Promise<void> {
    if (!this.usedToday()) return;
    this.used = Math.max(0, this.used - amount);
    this.counted = this.used;
    await this.storage.put(this.key, { day: this.day, counted: this.counted });
  }
}

const today = () => new Date().toISOString().slice(0, 10);
