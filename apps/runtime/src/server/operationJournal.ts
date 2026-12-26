import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { OperationResult } from '@co-vibe/protocol';

/** One agent run on this computer. `running` and `cancelling` are not final. */
export interface RunRecord {
  id: string;
  state: 'running' | 'cancelling' | 'cancelled' | 'completed' | 'failed' | 'not_started';
  /** The final answer or the reason for the end. */
  message?: string;
  /** Identifies the run's working copy and sandbox, so a later process can remove them. */
  isolationId?: string;
  /** Set before the sandbox is created. */
  usesSandbox?: boolean;
}

/** One change on this computer. `applying` is written before the first file changes. */
export interface ChangeRecord {
  id: string;
  state: 'applying' | 'accepted';
  acceptedHunks?: string[];
  filePath?: string;
}

/**
 * One approved command. `claiming` is written before the Worker is asked for the start and
 * `started` before the sandbox exists, so a restart knows whether it can have run. `reporting` has
 * a result that the Worker has not confirmed.
 */
export interface OperationRecord {
  id: string;
  runId: string;
  claimId: string;
  state: 'claiming' | 'started' | 'reporting' | 'done';
  result?: OperationResult;
}

interface Records {
  runs: RunRecord;
  changes: ChangeRecord;
  operations: OperationRecord;
}

/** The oldest finished records are removed, so a long life does not grow without limit. */
const KEPT_RECORDS = 1_000;
const UNFINISHED = ['running', 'cancelling', 'applying', 'claiming', 'started', 'reporting'];

/**
 * Beside the workspace folders, so that neither the file API, the agent nor Git reaches it. The
 * `~` is not allowed in a workspace ID, so no workspace can have this folder.
 */
function folder(workspaceRoot: string, kind: keyof Records): string {
  const root = path.resolve(workspaceRoot);
  return path.join(path.dirname(root), '~journal', path.basename(root), kind);
}

const file = (workspaceRoot: string, kind: keyof Records, id: string) =>
  path.join(
    folder(workspaceRoot, kind),
    `${crypto.createHash('sha256').update(id).digest('hex')}.json`
  );

/** Windows refuses to replace a file while a virus scanner reads it. */
function replace(from: string, to: string): void {
  for (let attempt = 1; ; attempt++) {
    try {
      return fs.renameSync(from, to);
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (attempt === 5 || !['EPERM', 'EACCES', 'EBUSY'].includes(code ?? '')) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * attempt);
    }
  }
}

/** Throws if a record exists but cannot be read, because guessing could repeat the operation. */
export function readRecord<K extends keyof Records>(
  workspaceRoot: string,
  kind: K,
  id: string
): Records[K] | undefined {
  let text: string;
  try {
    text = fs.readFileSync(file(workspaceRoot, kind, id), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  return JSON.parse(text) as Records[K];
}

/** Returns once the record is on the disk. A crash leaves the old record or the new one. */
export function writeRecord<K extends keyof Records>(
  workspaceRoot: string,
  kind: K,
  record: Records[K]
): void {
  const target = file(workspaceRoot, kind, record.id);
  const isNew = !fs.existsSync(target);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temporary = `${target}.${process.pid}.tmp`;
  const handle = fs.openSync(temporary, 'w');
  try {
    fs.writeSync(handle, JSON.stringify(record));
    fs.fsyncSync(handle);
  } finally {
    fs.closeSync(handle);
  }
  replace(temporary, target);
  if (isNew) prune(folder(workspaceRoot, kind));
}

export function removeRecord(workspaceRoot: string, kind: keyof Records, id: string): void {
  fs.rmSync(file(workspaceRoot, kind, id), { force: true, maxRetries: 5, retryDelay: 20 });
}

/** Failing to tidy up must not fail the operation that was just recorded. */
function prune(directory: string): void {
  try {
    const names = fs.readdirSync(directory).filter((name) => name.endsWith('.json'));
    if (names.length <= KEPT_RECORDS) return;
    const oldestFirst = names
      .map((name) => path.join(directory, name))
      .map((name) => ({ name, changed: fs.statSync(name).mtimeMs }))
      .sort((a, b) => a.changed - b.changed);
    for (const { name } of oldestFirst.slice(0, names.length - KEPT_RECORDS)) {
      const { state } = JSON.parse(fs.readFileSync(name, 'utf8')) as { state: string };
      if (!UNFINISHED.includes(state)) fs.rmSync(name, { force: true });
    }
  } catch (error) {
    console.warn('[Runtime] Could not remove old journal records:', error);
  }
}
