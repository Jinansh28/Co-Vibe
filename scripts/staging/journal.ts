import fs from 'node:fs';
import path from 'node:path';
import { mismatch, rootDir } from '../lib/guard.ts';

/** Git ignores this folder. Each run has its own file, so parallel tests never share one. */
export const JOURNAL_DIR = path.join(rootDir, 'staging-results/test-resources');

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const RUN_ID = /^[0-9a-f]{12}$/;
const KINDS = ['user', 'project', 'workspace'] as const;
const EVENTS = ['planned', 'created', 'removed'] as const;
const FILE = /^\d{8}T\d{6}Z-[0-9a-f]{12}\.jsonl$/;

export type ResourceKind = (typeof KINDS)[number];
type EventType = (typeof EVENTS)[number];

export interface JournalResource {
  kind: ResourceKind;
  id: string;
  /** When the ID was first recorded. */
  at: string;
  /** False while only the plan to create it was recorded, so it may never have existed. */
  confirmed: boolean;
}

export interface JournalRun {
  file: string;
  runId: string;
  projectRef: string;
  startedAt: string;
  /** Every recorded resource, including removed ones. */
  resources: JournalResource[];
  /** Recorded, and not confirmed as removed. */
  leftovers: JournalResource[];
  /** Lines that could not be read, for example one cut off by a power loss. */
  damagedLines: number;
}

export const isResourceId = (value: string): boolean => UUID.test(value);

/** Synced to disk before returning, so a crash right after a remote call cannot lose the ID. */
function append(file: string, line: object, flag: 'a' | 'ax'): void {
  const handle = fs.openSync(file, flag, 0o600);
  try {
    // A line cut off by an earlier crash must not swallow this one.
    fs.writeSync(handle, `${flag === 'a' ? '\n' : ''}${JSON.stringify(line)}`);
    fs.fsyncSync(handle);
  } finally {
    fs.closeSync(handle);
  }
}

export interface Journal {
  file: string;
  runId: string;
  /** Call before creating a user whose ID the caller chose. */
  planned(kind: ResourceKind, id: string): void;
  /** Call as soon as the ID of a created resource is known. */
  created(kind: ResourceKind, id: string): void;
  /** Call only after a read confirmed that the resource is gone. */
  removed(kind: ResourceKind, id: string): void;
}

/** Records only a kind, an ID and a time. It has no field for a name, email, password or key. */
export function openJournal(file: string, runId: string): Journal {
  const write = (type: EventType) => (kind: ResourceKind, id: string) => {
    if (!KINDS.includes(kind) || !UUID.test(id)) {
      throw mismatch('The test journal records exact resource IDs only');
    }
    append(file, { type, kind, id, at: new Date().toISOString() }, 'a');
  };
  return {
    file,
    runId,
    planned: write('planned'),
    created: write('created'),
    removed: write('removed'),
  };
}

/** Creates the file before anything exists remotely. If that fails, the test cannot start. */
export function startJournal(projectRef: string, runId: string, dir = JOURNAL_DIR): Journal {
  if (!RUN_ID.test(runId)) throw mismatch('A test run ID has 12 hexadecimal characters');
  if (!/^[a-z]{20}$/.test(projectRef)) throw mismatch('The journal needs a project reference');
  fs.mkdirSync(dir, { recursive: true });
  const at = new Date().toISOString();
  const stamp = at.replace(/[-:]|\.\d+/g, '');
  const file = path.join(dir, `${stamp}-${runId}.jsonl`);
  append(file, { type: 'run', version: 1, runId, projectRef, at }, 'ax');
  return openJournal(file, runId);
}

function parseLine(line: string): any {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

export function readJournal(file: string): JournalRun {
  const lines = fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim());
  const header = parseLine(lines[0] ?? '');
  if (
    header?.type !== 'run' ||
    header.version !== 1 ||
    !RUN_ID.test(header.runId) ||
    !/^[a-z]{20}$/.test(header.projectRef)
  ) {
    throw mismatch(`This test journal has no valid first line: ${path.basename(file)}`);
  }
  const resources = new Map<string, JournalResource>();
  const removed = new Set<string>();
  let damagedLines = 0;
  for (const line of lines.slice(1)) {
    const event = parseLine(line);
    if (
      !EVENTS.includes(event?.type) ||
      !KINDS.includes(event.kind) ||
      typeof event.id !== 'string' ||
      !UUID.test(event.id)
    ) {
      damagedLines++;
      continue;
    }
    if (event.type === 'removed') {
      removed.add(event.id);
      continue;
    }
    const known = resources.get(event.id);
    resources.set(event.id, {
      kind: event.kind,
      id: event.id,
      at: known?.at ?? String(event.at),
      confirmed: known?.confirmed || event.type === 'created',
    });
  }
  const all = [...resources.values()];
  return {
    file,
    runId: header.runId,
    projectRef: header.projectRef,
    startedAt: String(header.at),
    resources: all,
    leftovers: all.filter(({ id }) => !removed.has(id)),
    damagedLines,
  };
}

/** Oldest first. A missing folder means that no hosted test has run on this computer. */
export function readJournals(dir = JOURNAL_DIR): { runs: JournalRun[]; unreadable: string[] } {
  const runs: JournalRun[] = [];
  const unreadable: string[] = [];
  const names = fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
  for (const name of names) {
    if (!name.endsWith('.jsonl')) continue;
    try {
      if (!FILE.test(name)) throw mismatch('Unexpected journal name');
      runs.push(readJournal(path.join(dir, name)));
    } catch {
      unreadable.push(name);
    }
  }
  return { runs, unreadable };
}
