import { createRequire } from 'node:module';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { rootDir } from '../../../scripts/lib/guard.ts';

// The same packages as the Worker, as in `roomClient.ts`.
const api = createRequire(path.join(rootDir, 'apps/api/package.json'));
const Y = api('yjs');
const encoding = api('lib0/encoding');
const decoding = api('lib0/decoding');

/** The agreed limit for BUG-026. A measured 299 ms is already too close, because clocks round. */
export const TARGET_MS = 300;
const ROUNDING_MS = 1;
/** Above this, the generator itself was late, so its figures say nothing about the room. */
const MAX_SCHEDULE_DELAY_MS = 20;
const PART_MS = 5000;
const FILE = 'src/shared.ts';
const MESSAGE_SYNC = 0;
const MESSAGE_AWARENESS = 1;
const SYNC_UPDATE = 2;

export interface LoadPlan {
  people: number;
  editsPerSecond: number;
  quietMs: number;
  warmupMs: number;
  measuredMs: number;
  /** How long edits may still arrive after the last one was sent. */
  settleMs: number;
  /** The slowest part of this length is reported, so a short bad period stays visible. */
  windowMs: number;
}
export interface Quantiles {
  count: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  /** How many took `TARGET_MS` or longer. */
  late: number;
}
export interface SlowPart {
  /** Seconds since the measurement began. */
  second: number;
  edits: number;
  cursors: number;
  route: number;
}
export type Verdict = 'pass' | 'not_conclusive' | 'failed' | 'invalid';
export interface LoadResult {
  verdict: Verdict;
  reasons: string[];
  people: number;
  edits: number;
  /**
   * The fastest way of a cursor position to another person, in the quiet phase. The room passes it
   * on without a new check, so this is the network alone. 0 if it was not measured.
   */
  networkMs: number;
  /** How often the network was measured. A network faster than 1 ms also gives 0 above. */
  networkSamples: number;
  /** p95 of the first delivery without the fastest network: no edit can have waited longer. */
  waitAtMostMs: number;
  /** One edit alone: from sending until the first other person has it. */
  quiet: Quantiles;
  /** The same under load. It contains the whole permission wait, so it can never be shorter. */
  firstDelivery: Quantiles;
  /** From sending until each other person has it. */
  everyDelivery: Quantiles;
  slowestWindowP95: number;
  scheduleDelay: Quantiles;
  /**
   * Cursor positions under load. They cross the network and the room, but need no new permission
   * check. If they stay fast while edits are slow, the check is slow. This never changes the verdict.
   */
  cursors: Quantiles;
  /** Requests that Cloudflare answers itself, under load. They show the network without the room. */
  route: Quantiles;
  /** Every `PART_MS` in which p95 of the edits reached `TARGET_MS`, with the others at that time. */
  slowParts: SlowPart[];
  /** Edits that at least one person never received, in any phase. */
  missing: number;
  closed: number[];
}

/** The smallest value that at least this share of all values does not exceed. */
export function quantile(sorted: ArrayLike<number>, share: number): number {
  if (!sorted.length) return Number.NaN;
  return sorted[Math.max(0, Math.ceil(share * sorted.length) - 1)];
}

export function quantiles(values: Iterable<number>): Quantiles {
  const sorted = Float64Array.from(values).sort();
  const round = (value: number) => Math.round(value * 10) / 10;
  return {
    count: sorted.length,
    p50: round(quantile(sorted, 0.5)),
    p95: round(quantile(sorted, 0.95)),
    p99: round(quantile(sorted, 0.99)),
    max: round(quantile(sorted, 1)),
    late: sorted.filter((value) => value >= TARGET_MS).length,
  };
}

type Judged = Pick<
  LoadResult,
  'missing' | 'closed' | 'firstDelivery' | 'scheduleDelay' | 'waitAtMostMs'
>;

/**
 * Every edit crosses the network and waits for its permission before the room sends it on. Its
 * delivery is therefore never shorter than the fastest network plus that wait. What is left without
 * the fastest network also contains saving and a slower network, so it can only be too high. A low
 * value proves a fast check. A high one decides nothing.
 */
export function judge(result: Judged): { verdict: Verdict; reasons: string[] } {
  const lost: string[] = [];
  if (result.closed.length) lost.push(`connections closed with ${result.closed.join(', ')}`);
  if (result.missing) lost.push(`${result.missing} edits did not reach everyone`);
  if (lost.length) return { verdict: 'failed', reasons: lost };
  if (!result.firstDelivery.count) return { verdict: 'invalid', reasons: ['nothing was measured'] };
  if (result.scheduleDelay.p99 > MAX_SCHEDULE_DELAY_MS)
    return {
      verdict: 'invalid',
      reasons: [`this computer was late by ${result.scheduleDelay.p99} ms at p99`],
    };
  if (result.waitAtMostMs < TARGET_MS - ROUNDING_MS) return { verdict: 'pass', reasons: [] };
  return {
    verdict: 'not_conclusive',
    reasons: [
      `p95 of the wait can be up to ${result.waitAtMostMs} ms. The room's own wait is unknown`,
    ],
  };
}

/** Client and clock of the first item in an edit. The room passes on each frame unchanged. */
function readEdit(frame: Uint8Array): { client: number; clock: number } | null {
  const decoder = decoding.createDecoder(frame);
  if (decoding.readVarUint(decoder) !== MESSAGE_SYNC) return null;
  if (decoding.readVarUint(decoder) !== SYNC_UPDATE) return null;
  const update = decoding.createDecoder(decoding.readVarUint8Array(decoder));
  if (decoding.readVarUint(update) !== 1) return null; // people in this update
  decoding.readVarUint(update); // items
  return { client: decoding.readVarUint(update), clock: decoding.readVarUint(update) };
}

/** The number of a measured cursor position, or 0. */
function readPresence(frame: Uint8Array): number {
  const decoder = decoding.createDecoder(frame);
  if (decoding.readVarUint(decoder) !== MESSAGE_AWARENESS) return 0;
  const position = decoding.readVarUint8Array(decoder);
  return position.length < 4 ? 0 : new DataView(position.slice(0, 4).buffer).getUint32(0);
}

class Person {
  readonly doc = new Y.Doc();
  readonly sentAt: number[] = [];
  /** How often each of this person's edits arrived, and when it arrived first. */
  readonly arrivals: number[] = [];
  readonly firstAt: number[] = [];
  closedWith: number | undefined;
  private frame: Uint8Array | undefined;

  readonly socket: WebSocket;

  constructor(socket: WebSocket) {
    this.socket = socket;
    socket.binaryType = 'arraybuffer';
    socket.addEventListener('close', (event) => (this.closedWith ??= event.code));
    this.doc.on('update', (update: Uint8Array) => {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_SYNC);
      encoding.writeVarUint(encoder, SYNC_UPDATE);
      encoding.writeVarUint8Array(encoder, update);
      this.frame = encoding.toUint8Array(encoder);
    });
  }

  /** Types one character after the person's own last one. */
  edit(): void {
    const text = this.doc.getText(FILE);
    text.insert(text.length, 'x');
    this.sentAt.push(performance.now());
    this.arrivals.push(0);
    this.firstAt.push(Number.NaN);
    // A closed connection keeps its edits as missing. They are not left out.
    if (this.socket.readyState === WebSocket.OPEN) this.socket.send(this.frame!);
  }

  /** A number above 0 marks a position whose way is measured. */
  presence(number = 0): void {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
    const position = new Uint8Array(60);
    new DataView(position.buffer).setUint32(0, number);
    encoding.writeVarUint8Array(encoder, position);
    if (this.socket.readyState === WebSocket.OPEN) this.socket.send(encoding.toUint8Array(encoder));
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

/** Calls `act` at fixed times. A slow room does not slow it down, as it would not slow people. */
async function onSchedule(
  from: number,
  until: number,
  everyMs: number,
  act: () => void,
  delays?: number[]
): Promise<void> {
  for (let next = from; next < until; next += everyMs) {
    await sleep(next - performance.now());
    delays?.push(performance.now() - next);
    act();
  }
}

interface Timed {
  sentAt: number;
  took: number;
}

/** The parts with slow edits, and how fast cursor positions and the network were in them. */
export function slowParts(edits: Timed[], cursors: Timed[], route: Timed[], from: number) {
  const parts = [edits, cursors, route].map((values) => {
    const byPart: number[][] = [];
    for (const { sentAt, took } of values)
      (byPart[Math.floor((sentAt - from) / PART_MS)] ??= []).push(took);
    return byPart;
  });
  const p95 = (kind: number, part: number) => quantiles(parts[kind][part] ?? []).p95;
  return parts[0].flatMap((_values, part): SlowPart[] => {
    const slow = { edits: p95(0, part), cursors: p95(1, part), route: p95(2, part) };
    return slow.edits >= TARGET_MS ? [{ second: (part * PART_MS) / 1000, ...slow }] : [];
  });
}

/**
 * Opens one connection for each person, types on a fixed schedule and measures how long every edit
 * takes to reach the others. All people are in this process, so there is only one clock.
 */
export async function runLoad(
  plan: LoadPlan,
  connect: (index: number) => string | URL,
  onProgress: (text: string) => void = () => {},
  /** One request over the same network that does not reach the room. */
  ping?: () => Promise<unknown>
): Promise<LoadResult> {
  const people: Person[] = [];
  const byClient = new Map<number, Person>();
  const delays: number[] = [];
  const every: number[] = [];
  let measuredFrom = Infinity;
  const presenceSent: number[] = [];
  const network: number[] = [];
  let quietPositions = Infinity;
  const positionBy: number[] = [];
  const cursors: Timed[] = [];
  const route: Timed[] = [];
  const closed = () => people.flatMap(({ closedWith }) => closedWith ?? []);
  try {
    for (let index = 0; index < plan.people; index++) {
      const person = new Person(new WebSocket(connect(index)));
      people.push(person);
      byClient.set(person.doc.clientID, person);
      person.socket.addEventListener('message', ({ data }) => {
        const now = performance.now();
        if (!(data instanceof ArrayBuffer)) return;
        const position = readPresence(new Uint8Array(data));
        // The room also returns a position to the person who sent it. That copy does not count.
        if (position && position < quietPositions) {
          if (index > 0) network.push(now - presenceSent[position]);
        } else if (position && positionBy[position] !== index) {
          const sentAt = presenceSent[position];
          if (sentAt >= measuredFrom) cursors.push({ sentAt, took: now - sentAt });
        }
        const edit = readEdit(new Uint8Array(data));
        const sender = edit && byClient.get(edit.client);
        // Each edit is one character, so its number is its clock.
        if (!sender || sender.arrivals[edit.clock] === undefined) return;
        if (sender.arrivals[edit.clock]++ === 0) sender.firstAt[edit.clock] = now;
        const sentAt = sender.sentAt[edit.clock];
        if (sentAt >= measuredFrom) every.push(now - sentAt);
      });
      await new Promise<void>((resolve, reject) => {
        person.socket.addEventListener('open', () => resolve(), { once: true });
        person.socket.addEventListener(
          'error',
          () => reject(new Error(`Person ${index + 1} could not connect`)),
          { once: true }
        );
      });
    }

    const quietFrom = performance.now();
    await Promise.all([
      onSchedule(quietFrom, quietFrom + plan.quietMs, 1000, () => people[0].edit()),
      // Between two edits, so that nothing else is on its way.
      onSchedule(quietFrom + 500, quietFrom + Math.min(plan.quietMs, 200_000), 1000, () => {
        const number = Math.max(1, presenceSent.length);
        presenceSent[number] = performance.now();
        people[0].presence(number);
      }),
    ]);
    await sleep(quietFrom + plan.quietMs - performance.now());
    const quietEdits = people[0].sentAt.length;
    quietPositions = Math.max(1, presenceSent.length);

    const from = performance.now();
    measuredFrom = from + plan.warmupMs;
    const until = measuredFrom + plan.measuredMs;
    const interval = 1000 / plan.editsPerSecond;
    onProgress(`everyone edits for ${Math.round((until - from) / 1000)} s`);
    // A lost connection already decides the result, so the rest would only cost requests.
    const stopped = () => closed().length > 0;
    const pinged = onSchedule(from, ping ? until : from, 500, () => {
      const sentAt = performance.now();
      const done = () => {
        if (sentAt >= measuredFrom) route.push({ sentAt, took: performance.now() - sentAt });
      };
      // A failed request also took its time, and must not end the test.
      if (!stopped()) void ping!().then(done, done);
    });
    await Promise.all(
      people.flatMap((person, index) => {
        const offset = Math.random() * interval;
        return [
          onSchedule(
            from + offset,
            until,
            interval,
            () => void (stopped() || person.edit()),
            delays
          ),
          onSchedule(from + Math.random() * 1000, until, 1000, () => {
            if (stopped()) return;
            const number = Math.max(quietPositions, presenceSent.length);
            positionBy[number] = index;
            presenceSent[number] = performance.now();
            person.presence(number);
          }),
        ];
      })
    );
    await pinged;

    const complete = (person: Person) =>
      person.arrivals.every((arrivals) => arrivals >= plan.people - 1);
    const deadline = performance.now() + plan.settleMs;
    while (!people.every(complete) && !stopped() && performance.now() < deadline) await sleep(50);

    const quiet: number[] = [];
    const first: Timed[] = [];
    const windows: number[][] = [];
    let missing = 0;
    people.forEach((person, index) =>
      person.sentAt.forEach((sentAt, number) => {
        if (person.arrivals[number] < plan.people - 1) missing++;
        const took = person.firstAt[number] - sentAt;
        if (Number.isNaN(took)) return;
        if (index === 0 && number < quietEdits) quiet.push(took);
        else if (sentAt >= measuredFrom) {
          first.push({ sentAt, took });
          (windows[Math.floor((sentAt - measuredFrom) / plan.windowMs)] ??= []).push(took);
        }
      })
    );
    const firstDelivery = quantiles(first.map(({ took }) => took));
    // Rounded down, so that rounding never makes the wait look shorter.
    const networkMs = network.length ? Math.floor(Math.min(...network)) : 0;
    const measured = {
      people: plan.people,
      edits: people.reduce((sum, person) => sum + person.sentAt.length, 0),
      networkMs,
      networkSamples: network.length,
      waitAtMostMs: Math.round((firstDelivery.p95 - networkMs) * 10) / 10,
      quiet: quantiles(quiet),
      firstDelivery,
      everyDelivery: quantiles(every),
      slowestWindowP95: Math.max(...windows.filter(Boolean).map((part) => quantiles(part).p95)),
      scheduleDelay: quantiles(delays),
      cursors: quantiles(cursors.map(({ took }) => took)),
      route: quantiles(route.map(({ took }) => took)),
      slowParts: slowParts(first, cursors, route, measuredFrom),
      missing,
      closed: closed(),
    };
    return { ...measured, ...judge(measured) };
  } finally {
    for (const { socket, doc } of people) {
      socket.close(1000);
      doc.destroy();
    }
  }
}
