/** Only the Worker can reach a room, and its public route never forwards this path. */
export const OWNER_ROWS_PATH = '/internal/owner-rows';
/**
 * What the rooms of all projects of one owner may save in a day, together. All rooms of everybody
 * may write 100,000 rows a day on the free plan, and nobody can save after that.
 */
export const MAX_OWNER_ROWS_PER_DAY = 15_000;
/** From here on, people are told that the limit is near. */
export const NEAR_LIMIT_ROWS = 12_000;
/**
 * A busy owner's rooms save less often. Edits reach other people without this pause (BUG-093).
 * Until the next save, the newest text is only in the room and in the browsers, which send it again
 * if the room starts again. So the pauses stay short.
 */
const SAVE_PAUSES = [
  { fromRows: 8_000, ms: 5000 },
  { fromRows: 3_000, ms: 1000 },
];
const FIRST_BLOCK = 5;
const LARGEST_BLOCK = 50;

export interface OwnerRowsRequest {
  /** Less than this is of no use. */
  need: number;
  wanted: number;
}
export interface OwnerRowsAnswer {
  granted: number;
  /** What all rooms of the owner took today. */
  used: number;
}

/**
 * The part of the owner's allowance that this room holds. It asks for a few rows at first and for
 * more while people keep typing, because what it holds is lost when it leaves the memory.
 */
export class OwnerRows {
  private day = '';
  private left = 0;
  private block = FIRST_BLOCK;
  private used = 0;

  /** `ask` returns null if nobody could count. Then text is saved without counting. */
  constructor(private readonly ask: (body: OwnerRowsRequest) => Promise<OwnerRowsAnswer | null>) {}

  private startDay(): void {
    const today = new Date().toISOString().slice(0, 10);
    if (this.day === today) return;
    this.day = today;
    this.left = this.used = 0;
    this.block = FIRST_BLOCK;
  }

  get nearLimit(): boolean {
    this.startDay();
    return this.used >= NEAR_LIMIT_ROWS;
  }

  get pauseMs(): number {
    this.startDay();
    return SAVE_PAUSES.find(({ fromRows }) => this.used >= fromRows)?.ms ?? 0;
  }

  /** Returns false if the allowance of the day does not cover this save. */
  async take(rows: number): Promise<boolean> {
    this.startDay();
    if (this.left < rows) {
      const need = rows - this.left;
      const answer = await this.ask({ need, wanted: Math.max(need, this.block) });
      if (!answer) return true;
      this.used = answer.used;
      if (!answer.granted) return false;
      this.left += answer.granted;
      this.block = Math.min(this.block * 2, LARGEST_BLOCK);
    }
    this.left -= rows;
    return true;
  }
}
