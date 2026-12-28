/**
 * Saves apart from the delivery of edits, so that a pause between two saves delays nobody (BUG-093).
 * Only one save runs at a time, and one that is asked for meanwhile starts after it. So the last
 * save always has the newest text.
 */
export class SaveSchedule {
  private running?: Promise<void>;
  private wanted = false;
  private urgent = false;
  private notBefore = 0;
  /** Resolved by the save in progress, and by the one after it. */
  private readonly current: Array<() => void> = [];
  private readonly next: Array<() => void> = [];
  /** Ends the pause that is in progress. */
  private wake?: () => void;

  constructor(
    /** Must not throw. */
    private readonly save: () => Promise<void>,
    /** How long to wait after a save. The timer also keeps the room in memory until then. */
    private readonly pauseMs: () => number
  ) {}

  request(): void {
    this.wanted = true;
    this.running ??= this.run();
  }

  /** Saves what is waiting without the rest of the pause. */
  flush(): Promise<void> {
    if (this.running) {
      this.urgent = true;
      this.wake?.();
    }
    return this.settled();
  }

  /** Resolves after a save that contains everything from before this call. It may have failed. */
  settled(): Promise<void> {
    if (!this.running) return Promise.resolve();
    // In a busy room there is always another save, so this must not wait for the last one.
    return new Promise((resolve) => (this.wanted ? this.next : this.current).push(resolve));
  }

  private async run(): Promise<void> {
    while (this.wanted) {
      const wait = this.notBefore - Date.now();
      if (wait > 0 && !this.urgent) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, wait);
          this.wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
        this.wake = undefined;
      }
      this.wanted = false;
      this.current.push(...this.next.splice(0));
      await this.save();
      for (const done of this.current.splice(0)) done();
      this.notBefore = Date.now() + this.pauseMs();
    }
    this.urgent = false;
    this.running = undefined;
  }
}
