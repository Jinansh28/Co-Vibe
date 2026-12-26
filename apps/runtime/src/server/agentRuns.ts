import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AgentRunReport } from '@co-vibe/protocol';
import { GitWorktreeManager } from '@co-vibe/git';
import { redactSecrets } from '@co-vibe/security';
import type { DockerManager } from '../docker/DockerManager.js';
import { readRecord, writeRecord, type RunRecord } from './operationJournal.js';
import { removeSnapshots, snapshotsOf } from './snapshots.js';

/** Shorter than the Worker's limit for one request, so the person gets an answer. */
export const CANCEL_WAIT_MS = 10_000;
const MAX_MESSAGE_LENGTH = 20_000;
const NO_RESULT = 'The runtime stopped before this run had a result.';

/** Runs that this process is executing. The journal decides everything else. */
const activeRuns = new Map<string, AgentRun>();
const keyOf = (workspaceRoot: string, id: string) => `${workspaceRoot}\n${id}`;

export const isolationKey = (workspaceRoot: string, isolationId: string) =>
  `${path.basename(workspaceRoot)}-wt-${isolationId}`;
export const worktreePathOf = (workspaceRoot: string, isolationId: string) =>
  path.join(os.tmpdir(), 'co-vibe-worktrees', `${path.basename(workspaceRoot)}-${isolationId}`);

export class AgentRun {
  private readonly controller = new AbortController();
  /** Resolves when nothing of this run is active any more. */
  readonly ended: Promise<void>;
  private end!: () => void;

  private constructor(
    private readonly workspaceRoot: string,
    private record: RunRecord
  ) {
    this.ended = new Promise((resolve) => (this.end = resolve));
  }

  /** Returns nothing if this computer already knows the run, so it cannot start twice. */
  static start(workspaceRoot: string, id: string, isolationId: string): AgentRun | undefined {
    if (readRecord(workspaceRoot, 'runs', id)) return undefined;
    const run = new AgentRun(workspaceRoot, { id, state: 'running', isolationId });
    run.save({});
    activeRuns.set(keyOf(workspaceRoot, id), run);
    return run;
  }

  /** Ends when the person cancels. */
  get signal(): AbortSignal {
    return this.controller.signal;
  }

  get state() {
    return this.record.state;
  }

  private save(change: Partial<RunRecord>): void {
    const next = { ...this.record, ...change };
    writeRecord(this.workspaceRoot, 'runs', next);
    this.record = next;
  }

  /** Call it before the sandbox is created, so a restart knows what to remove. */
  noteSandbox(): void {
    if (!this.record.usesSandbox) this.save({ usesSandbox: true });
  }

  cancel(): void {
    try {
      if (this.record.state === 'running') this.save({ state: 'cancelling' });
    } finally {
      // Stopping is safe even if the request could not be written down.
      this.controller.abort(new Error('The run was cancelled.'));
    }
  }

  /** Call it once everything has stopped. Without a state, the run stays unfinished. */
  finish(state?: 'cancelled' | 'completed' | 'failed', message?: string): void {
    try {
      if (state)
        this.save({
          state,
          message: message && redactSecrets(message).slice(0, MAX_MESSAGE_LENGTH),
        });
    } catch (error) {
      console.error('[Runtime] The result of an agent run could not be saved:', error);
    } finally {
      activeRuns.delete(keyOf(this.workspaceRoot, this.record.id));
      this.end();
    }
  }
}

export const isRunActive = (workspaceRoot: string, id: string) =>
  activeRuns.has(keyOf(workspaceRoot, id));

const reportOf = ({ state, message }: RunRecord): AgentRunReport => ({
  state,
  ...(message ? { message } : {}),
});

/** Ends a run that an earlier process left behind. Its commands stop with its sandbox. */
async function settle(
  workspaceRoot: string,
  record: RunRecord,
  docker: DockerManager
): Promise<AgentRunReport> {
  const { isolationId } = record;
  if (isolationId) {
    try {
      if (record.usesSandbox)
        await docker.removeWorkspaceContainers(isolationKey(workspaceRoot, isolationId));
    } catch (error) {
      const reason = redactSecrets(error instanceof Error ? error.message : String(error));
      return {
        state: record.state,
        message: `Its sandbox could not be checked, so a command may still be running: ${reason}`,
      };
    }
    await removeWorktree(workspaceRoot, isolationId);
  }
  const latest = readRecord(workspaceRoot, 'runs', record.id) ?? record;
  if (latest.state !== 'running' && latest.state !== 'cancelling') return reportOf(latest);
  const settled: RunRecord = {
    ...latest,
    state: latest.state === 'cancelling' ? 'cancelled' : 'failed',
    message: NO_RESULT,
  };
  writeRecord(workspaceRoot, 'runs', settled);
  return reportOf(settled);
}

export async function removeWorktree(workspaceRoot: string, isolationId: string): Promise<void> {
  const worktreePath = worktreePathOf(workspaceRoot, isolationId);
  await new GitWorktreeManager(workspaceRoot).removeWorktree(worktreePath).catch(() => {});
  await fs.rm(worktreePath, { recursive: true, force: true }).catch(() => {});
  await removeSnapshots(snapshotsOf(workspaceRoot, isolationId));
}

/** Safe to repeat. `cancelled` means that nothing of the run is active any more. */
export async function cancelRun(
  workspaceRoot: string,
  id: string,
  docker: DockerManager,
  waitMs = CANCEL_WAIT_MS
): Promise<AgentRunReport> {
  const active = activeRuns.get(keyOf(workspaceRoot, id));
  if (active) {
    active.cancel();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<void>((resolve) => (timer = setTimeout(resolve, waitMs)));
    await Promise.race([active.ended, limit]);
    clearTimeout(timer);
    if (activeRuns.has(keyOf(workspaceRoot, id))) return { state: 'cancelling' };
  }
  let record = readRecord(workspaceRoot, 'runs', id);
  if (!record) {
    // The run may still be on its way here. This record makes the runtime refuse it.
    record = { id, state: 'not_started' };
    writeRecord(workspaceRoot, 'runs', record);
  } else if (record.state === 'running') {
    record = { ...record, state: 'cancelling' };
    writeRecord(workspaceRoot, 'runs', record);
  }
  return record.state === 'cancelling' ? settle(workspaceRoot, record, docker) : reportOf(record);
}

export async function reportRun(
  workspaceRoot: string,
  id: string,
  docker: DockerManager
): Promise<AgentRunReport> {
  const active = activeRuns.get(keyOf(workspaceRoot, id));
  if (active) return { state: active.state };
  const record = readRecord(workspaceRoot, 'runs', id);
  if (!record) return { state: 'unknown' };
  return record.state === 'running' || record.state === 'cancelling'
    ? settle(workspaceRoot, record, docker)
    : reportOf(record);
}
