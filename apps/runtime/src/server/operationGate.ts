import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import {
  classifyCommand,
  hidesScript,
  MAX_OPERATION_OUTPUT,
  OPERATION_DECISION_MS,
  OPERATION_POLICY_VERSION,
  OPERATION_START_MS,
  operationDigest,
  OperationProposalSchema,
  scriptOf,
  toolPolicy,
  type Operation,
  type OperationProposal,
  type OperationResult,
  type OperationTool,
} from '@co-vibe/protocol';
import { redactSecrets, validateCommandPolicy } from '@co-vibe/security';
import { SNAPSHOT_MEMORY_MB, type DockerManager } from '../docker/DockerManager.js';
import type { ProcessManager } from '../process/ProcessManager.js';
import { readRecord, writeRecord, type OperationRecord } from './operationJournal.js';
import { OperationRequestRefused, type OperationsClient } from './operationsClient.js';
import { fingerprintOf, removeSnapshots, takeSnapshot } from './snapshots.js';

/** Certain: nothing was run. The agent may continue without it. */
export class OperationNotRun extends Error {
  constructor(readonly reason: string) {
    super(`NOT_RUN: ${reason}`);
    this.name = 'OperationNotRun';
  }
}

/** It may have run, or its result is not saved. The run must not continue as if nothing happened. */
export class OperationUnresolved extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OperationUnresolved';
  }
}

/** It ran, and this computer ended it before it had a result. */
export class OperationStopped extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OperationStopped';
  }
}

export interface OperationRequest {
  tool: OperationTool;
  command: string[];
  /** Relative to the project, with `/`. */
  cwd: string;
  timeoutMs?: number;
}

export interface OperationOutcome {
  stdout: string;
  stderr: string;
  exitCode: number;
}

/**
 * All of Docker that the agent can cause to be used. The sandbox of a person's terminal, which can
 * change the project, is left out on purpose.
 */
export type AgentDocker = Pick<
  DockerManager,
  'sandboxImageId' | 'createSnapshotSandbox' | 'removeContainer'
>;

export interface OperationGateOptions {
  /** Missing if this computer was not paired by a person. Then no command can be approved. */
  client: OperationsClient | undefined;
  docker: AgentDocker;
  processes: ProcessManager;
  workspaceRoot: string;
  workspaceId: string;
  taskId: string;
  runId: string;
  /** The run's own copy of the project. */
  executionRoot: string;
  snapshotFolder: string;
  /** Marks every sandbox of the run, so a later process can remove it. */
  sandboxKey: string;
  /** Called before a sandbox exists. */
  noteSandbox: () => void;
  changedFiles: () => string[];
  /** Tells the website that there is something to decide or that it has changed. */
  report: (operation: Operation) => void;
  signal: AbortSignal;
  timing?: Partial<typeof DEFAULT_TIMING>;
}

const DEFAULT_TIMING = {
  pollMs: 3_000,
  /** How long an unreachable Worker is asked again. */
  registerMs: 30_000,
  saveMs: 60_000,
  /** For Docker to report that a command passed its own time limit. */
  graceMs: 10_000,
};
const DEFAULT_COMMAND_MS = 60_000;

/** Only `claim` makes one. The sandbox cannot be started without it. */
class ClaimedOperation {
  static readonly #issued = new WeakSet<ClaimedOperation>();
  private constructor(
    /** What the Worker saved. Only to report it. */
    readonly operation: Operation,
    /** What this computer asked for. Only this is run. */
    readonly proposal: OperationProposal,
    readonly snapshot: string
  ) {}

  static async claim(
    client: OperationsClient,
    { proposal, digest }: { proposal: OperationProposal; digest: string },
    claimId: string,
    snapshot: string,
    ask: <T>(request: () => Promise<T>) => Promise<T>
  ): Promise<ClaimedOperation> {
    const answer = await ask(() => client.claim(proposal.id, { claimId, digest }));
    if (answer.id !== proposal.id || answer.digest !== digest || answer.status !== 'executing')
      throw new OperationRequestRefused('NOT_APPROVED', 'The start was not confirmed.');
    const claimed = new ClaimedOperation(answer, proposal, snapshot);
    ClaimedOperation.#issued.add(claimed);
    return claimed;
  }

  /** Works once. */
  use(): void {
    if (!ClaimedOperation.#issued.delete(this))
      throw new Error('This operation has no unused approval');
  }
}

/** Waits, and ends with the reason of the signal if that comes first. */
async function pause(ms: number, signal?: AbortSignal): Promise<void> {
  await sleep(ms, undefined, { signal }).catch(() => {});
  signal?.throwIfAborted();
}

/** Replaces half characters, which no database accepts. */
const wellFormed = (text: string) => Buffer.from(text).toString();

/** The end of a long output says more than its middle. PostgreSQL cannot save the character 0. */
function savedOutput(text: string): string {
  const clean = wellFormed(redactSecrets(text).replaceAll('\0', '\uFFFD'));
  if (clean.length <= MAX_OPERATION_OUTPUT) return clean;
  const half = MAX_OPERATION_OUTPUT / 2 - 50;
  return wellFormed(`${clean.slice(0, half)}\n[… shortened …]\n${clean.slice(-half)}`);
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The scripts that a package manager would run for this command, or nothing if one is not found. */
export function scriptsOf(
  command: string[],
  packageJson: unknown
): Record<string, string> | undefined {
  const name = scriptOf(command);
  if (name === undefined) return {};
  const scripts = (packageJson as { scripts?: Record<string, unknown> } | null)?.scripts;
  if (!scripts || typeof scripts !== 'object') return undefined;
  const shown = Object.fromEntries(
    [`pre${name}`, name, `post${name}`]
      .filter((key) => Object.hasOwn(scripts, key) && typeof scripts[key] === 'string')
      .map((key) => [key, scripts[key] as string])
  );
  return hidesScript(command, shown) ? undefined : shown;
}

/** Reads a normal file. A link could lead to another file here than in the sandbox. */
async function readPlainFile(file: string): Promise<string | undefined> {
  const stat = await fs.lstat(file).catch(() => undefined);
  if (!stat) return undefined;
  if (!stat.isFile()) throw new Error(`${path.basename(file)} is not a normal file`);
  return fs.readFile(file, 'utf8');
}

/** Settings of pnpm that only matter for an installation. */
const INSTALL_SETTINGS =
  /^(?:packages|catalogs?|overrides|allowBuilds|onlyBuiltDependencies|ignoredBuiltDependencies|neverBuiltDependencies|patchedDependencies|packageExtensions|peerDependencyRules|minimumReleaseAge(?:Exclude)?|linkWorkspacePackages|saveWorkspaceProtocol|autoInstallPeers|strictPeerDependencies|nodeLinker|hoist|shamefullyHoist|publicHoistPattern|hoistPattern):(?:\s|$)/;

/**
 * Other settings, such as `scriptShell`, can replace the program that runs the script. Every line
 * that does not clearly belong to a harmless setting counts as such a one.
 */
export function hasOnlyInstallSettings(yaml: string): boolean {
  const lines = yaml
    .split(/\r\n|[\n\r\x85\u2028\u2029]/)
    .filter((line) => !/^\s*(?:#.*)?$/.test(line));
  // An indented line belongs to the setting above it, so the first line must be a setting.
  return lines.every(
    (line, index) => INSTALL_SETTINGS.test(line) || (index > 0 && /^(?:\s|- )/.test(line))
  );
}

/**
 * The only way for the agent to run code. It asks for one exact operation, waits for the person
 * who started the run, and runs it once in a new sandbox.
 */
export class OperationGate {
  private readonly refused = new Set<string>();
  private readonly timing: typeof DEFAULT_TIMING;

  constructor(private readonly options: OperationGateOptions) {
    this.timing = { ...DEFAULT_TIMING, ...options.timing };
  }

  async run(request: OperationRequest): Promise<OperationOutcome> {
    const { client, signal, snapshotFolder } = this.options;
    signal.throwIfAborted();
    if (toolPolicy(request.tool) !== 'approval')
      throw new OperationNotRun('This tool is not allowed.');
    try {
      validateCommandPolicy(request.command);
    } catch {
      throw new OperationNotRun('POLICY_VIOLATION: this command is not allowed.');
    }
    if (!client) throw new OperationNotRun('Commands need a paired computer.');
    const key = JSON.stringify([request.command, request.cwd]);
    if (this.refused.has(key))
      throw new OperationNotRun('The person already decided not to run this. Do not ask again.');

    const id = crypto.randomUUID();
    let snapshot: Awaited<ReturnType<typeof takeSnapshot>> | undefined;
    try {
      const image = await this.options.docker.sandboxImageId().catch(() => {
        throw new OperationNotRun('Docker is not running, or its sandbox image is missing.');
      });
      try {
        snapshot = await takeSnapshot(this.options.executionRoot, snapshotFolder, id);
      } catch (error) {
        throw new OperationNotRun(`The code could not be prepared: ${messageOf(error)}`);
      }
      const proposal = await this.propose(id, request, image, client.runtimeId, snapshot);
      const approved = await this.decision(client, proposal, key);
      return await this.execute(client, approved, snapshot);
    } finally {
      if (snapshot) await removeSnapshots(snapshot.folder);
    }
  }

  private async propose(
    id: string,
    { tool, command, cwd, timeoutMs = DEFAULT_COMMAND_MS }: OperationRequest,
    image: string,
    runtimeId: string,
    snapshot: { folder: string; fingerprint: string }
  ): Promise<OperationProposal> {
    const { policy } = classifyCommand(command);
    const packageJson = await readPlainFile(path.join(snapshot.folder, 'package.json'))
      .then((text) => (text === undefined ? null : (JSON.parse(text) as unknown)))
      .catch(() => null);
    // The package manager may read the file differently, and then run what nobody was shown.
    const scripts = scriptsOf(command, packageJson);
    if (policy === 'approval' && scriptOf(command) !== undefined) {
      if (cwd) throw new OperationNotRun('Scripts can only run in the main folder.');
      if (!scripts)
        throw new OperationNotRun('The package.json in the main folder has no such script.');
      if (command[0] === 'pnpm') {
        const settings = await readPlainFile(
          path.join(snapshot.folder, 'pnpm-workspace.yaml')
        ).catch(() => '?');
        if (!hasOnlyInstallSettings(settings ?? ''))
          throw new OperationNotRun(
            'pnpm-workspace.yaml has settings that may change how a script runs. Use npm instead.'
          );
      }
    }
    const changed = this.options.changedFiles();
    const proposal = OperationProposalSchema.safeParse({
      id,
      workspaceId: this.options.workspaceId,
      taskId: this.options.taskId,
      runId: this.options.runId,
      runtimeId,
      tool,
      command,
      cwd,
      policyVersion: OPERATION_POLICY_VERSION,
      environment: {
        image,
        network: 'none',
        files: 'disposable-copy',
        memoryMb: SNAPSHOT_MEMORY_MB,
        timeoutMs,
      },
      codeFingerprint: snapshot.fingerprint,
      preview: {
        scripts: scripts ?? {},
        changedFiles: changed.slice(0, 200),
        moreChangedFiles: Math.max(0, changed.length - 200),
      },
    });
    if (!proposal.success)
      throw new OperationNotRun(
        'The command is too long, or this conversation is not saved on the server.'
      );
    // A name such as `__proto__` does not survive the validation.
    if (!isDeepStrictEqual(proposal.data.preview.scripts, scripts ?? {}))
      throw new OperationNotRun('A script of this command cannot be shown.');
    // Hiding a part would let a person approve something that they cannot see.
    const shown = [...command, cwd, ...Object.values(proposal.data.preview.scripts)];
    if ([...shown, shown.join('\n')].some((text) => redactSecrets(text) !== text))
      throw new OperationNotRun('The command contains something that looks like a secret.');
    return proposal.data;
  }

  /** Repeats a request while the Worker cannot be reached. A clear answer is never repeated. */
  private async ask<T>(request: () => Promise<T>, limitMs: number, signal?: AbortSignal) {
    const end = Date.now() + limitMs;
    for (let wait = Math.min(500, this.timing.pollMs); ; wait = Math.min(wait * 2, 5_000)) {
      signal?.throwIfAborted();
      try {
        return await request();
      } catch (error) {
        if (error instanceof OperationRequestRefused || Date.now() + wait > end) throw error;
      }
      await pause(wait, signal);
    }
  }

  private async decision(client: OperationsClient, proposal: OperationProposal, key: string) {
    const { signal, report } = this.options;
    let operation: Operation;
    try {
      operation = await this.ask(() => client.register(proposal), this.timing.registerMs, signal);
    } catch (error) {
      signal.throwIfAborted();
      throw new OperationNotRun(
        error instanceof OperationRequestRefused
          ? error.message
          : 'The request for approval could not be saved, so nothing was run.'
      );
    }
    const local = classifyCommand(proposal.command);
    report(operation);
    if (operation.status === 'denied' || local.policy !== 'approval')
      throw new OperationNotRun(operation.reason ?? local.reason ?? 'This is not allowed.');

    // The Worker enforces both limits. This only ends the waiting if it can never be reached.
    const end = Date.now() + OPERATION_DECISION_MS + OPERATION_START_MS;
    while (operation.status === 'pending') {
      if (Date.now() > end) throw new OperationNotRun('No decision could be read in time.');
      await pause(this.timing.pollMs, signal);
      try {
        operation = await client.read(proposal.id);
      } catch (error) {
        if (error instanceof OperationRequestRefused)
          throw new OperationNotRun(`The approval is not available any more: ${error.message}`);
      }
    }
    if (operation.status !== 'approved') {
      report(operation);
      if (operation.status === 'rejected') this.refused.add(key);
      throw new OperationNotRun(
        operation.status === 'rejected'
          ? 'The person decided not to run this. Do not ask again. Continue without it.'
          : operation.status === 'expired'
            ? 'Nobody decided about this in time.'
            : `The request has ended: ${operation.status}.`
      );
    }
    // The person approved what the digest names, so it has to be this proposal.
    const digest = await operationDigest(proposal);
    if (operation.digest !== digest)
      throw new OperationNotRun('The approval belongs to something else.');
    report(operation);
    return { proposal, digest };
  }

  private journal(record: OperationRecord): void {
    writeRecord(this.options.workspaceRoot, 'operations', record);
  }

  private async execute(
    client: OperationsClient,
    approved: { proposal: OperationProposal; digest: string },
    snapshot: { folder: string; fingerprint: string }
  ): Promise<OperationOutcome> {
    const { signal, report, runId } = this.options;
    const { id } = approved.proposal;
    signal.throwIfAborted();
    if ((await fingerprintOf(snapshot.folder)) !== snapshot.fingerprint)
      throw new OperationNotRun('The code changed after it was shown, so it was not run.');

    // From here on, a restart can tell whether the command may have started.
    const claimId = crypto.randomUUID();
    const base = { id, runId, claimId };
    this.journal({ ...base, state: 'claiming' });
    let claimed: ClaimedOperation;
    try {
      claimed = await ClaimedOperation.claim(
        client,
        approved,
        claimId,
        snapshot.folder,
        (request) => this.ask(request, OPERATION_START_MS, signal)
      );
      signal.throwIfAborted();
      this.journal({ ...base, state: 'started' });
    } catch (error) {
      // The claim may be saved without an answer. This says that nothing came of it.
      const stopped = { status: 'stopped', exitCode: null, output: 'It did not start.' } as const;
      this.journal({ ...base, state: 'reporting', result: stopped });
      await this.save(client, base, stopped, 5_000).then(report, () => {});
      signal.throwIfAborted();
      throw new OperationNotRun(`The start was not confirmed: ${messageOf(error)}`);
    }
    report(claimed.operation);

    const { result, outcome } = await this.inSandbox(claimed);
    this.journal({ ...base, state: 'reporting', result });
    try {
      report(await this.save(client, base, result, signal.aborted ? 5_000 : this.timing.saveMs));
    } catch (error) {
      signal.throwIfAborted();
      throw new OperationUnresolved(
        `A command ended, but its result could not be saved: ${messageOf(error)}`
      );
    }
    signal.throwIfAborted();
    if (outcome) return outcome;
    if (result.status === 'unknown')
      throw new OperationUnresolved('Nobody can tell how a command ended. It was not repeated.');
    throw new OperationStopped(result.output);
  }

  /** Runs the command in a new sandbox that has only the snapshot, and removes the sandbox. */
  private async inSandbox(
    claimed: ClaimedOperation
  ): Promise<{ result: OperationResult; outcome?: OperationOutcome }> {
    claimed.use();
    const { docker, processes, sandboxKey, signal } = this.options;
    const { command, cwd, environment } = claimed.proposal;
    const stopped = (output: string): OperationResult => ({
      status: 'stopped',
      exitCode: null,
      output: savedOutput(output),
    });

    let container: string | undefined;
    let removal: Promise<void> | undefined;
    /** Without its sandbox, nothing of the command can continue. */
    const remove = () =>
      (removal ??= (async () => {
        if (!container) return;
        const id = container;
        for (let attempt = 1; ; attempt++) {
          try {
            await docker.removeContainer(id);
            break;
          } catch (error) {
            if (attempt === 3) throw error;
            await sleep(500 * attempt);
          }
        }
        for (const active of processes.getActiveProcesses())
          if (active.containerId === id) await active.kill().catch(() => {});
      })());
    // Docker may never answer. Once the sandbox is gone, there is nothing left to wait for.
    let giveUp!: (reason: Error) => void;
    const gone = new Promise<never>((_resolve, reject) => (giveUp = reject));
    gone.catch(() => {});
    const onAbort = () => void remove().then(() => giveUp(new Error('Cancelled')), giveUp);
    let limit: NodeJS.Timeout | undefined;

    let ended: { result: OperationResult; outcome?: OperationOutcome };
    let started = false;
    try {
      this.options.noteSandbox();
      container = await docker.createSnapshotSandbox({
        key: sandboxKey,
        snapshot: claimed.snapshot,
        image: environment.image,
      });
      signal.addEventListener('abort', onAbort, { once: true });
      signal.throwIfAborted();
      started = true;
      limit = setTimeout(
        () => giveUp(Object.assign(new Error('No answer'), { code: 'TIMEOUT' })),
        environment.timeoutMs + this.timing.graceMs
      );
      const execution = processes.execCommand(container, command, {
        workspaceId: sandboxKey,
        cwd: cwd ? path.posix.join('/workspace', cwd) : '/workspace',
        timeoutMs: environment.timeoutMs,
      });
      const { stdout, stderr, exitCode } = await Promise.race([execution, gone]);
      const outcome = { stdout, stderr, exitCode };
      const output = savedOutput([stdout, stderr].filter(Boolean).join('\n'));
      // Removing the sandbox also gives an exit code. The command did not fail by itself.
      if (signal.aborted && exitCode !== 0) throw signal.reason;
      ended = {
        result: { status: exitCode === 0 ? 'succeeded' : 'failed', exitCode, output },
        outcome,
      };
    } catch (error) {
      const { code } = error as { code?: string };
      if (signal.aborted)
        ended = { result: stopped('It was stopped, because the run was cancelled.') };
      // This is reported only after the sandbox is gone, which also proves an unconfirmed stop.
      else if (code === 'TIMEOUT' || code === 'STOP_UNCONFIRMED')
        ended = {
          result: stopped(`It was stopped after ${environment.timeoutMs / 1000} seconds.`),
        };
      else if (!started)
        ended = { result: stopped(`The sandbox could not be started: ${messageOf(error)}`) };
      else
        ended = {
          result: {
            status: 'unknown',
            exitCode: null,
            output: savedOutput(`The connection to the sandbox was lost: ${messageOf(error)}`),
          },
        };
    } finally {
      clearTimeout(limit);
      signal.removeEventListener('abort', onAbort);
    }
    try {
      await remove();
    } catch (error) {
      // Something of it may still be running, so it has not ended.
      return {
        result: {
          status: 'unknown',
          exitCode: null,
          output: savedOutput(`Its sandbox could not be removed: ${messageOf(error)}`),
        },
      };
    }
    return ended;
  }

  /** The agent continues only after its result is saved. */
  private async save(
    client: OperationsClient,
    { id, runId, claimId }: Omit<OperationRecord, 'state'>,
    result: OperationResult,
    limitMs: number
  ): Promise<Operation> {
    const saved = await this.ask(() => client.finish(id, { ...result, claimId }), limitMs);
    // An unknown result can still be completed later.
    if (result.status !== 'unknown') this.journal({ id, runId, claimId, state: 'done', result });
    return saved;
  }
}

/** What this computer can prove about an operation that has no confirmed result. */
export function reportOperation(
  workspaceRoot: string,
  { operationId, claimId }: { operationId: string; claimId: string },
  isRunActive: (runId: string) => boolean
): OperationResult | 'running' {
  const unknown = (output: string): OperationResult => ({
    status: 'unknown',
    exitCode: null,
    output,
  });
  const record = readRecord(workspaceRoot, 'operations', operationId);
  if (record?.claimId !== claimId)
    return unknown('The connected computer does not know this command.');
  if (record.result && record.result.status !== 'unknown') return record.result;
  if (isRunActive(record.runId)) return 'running';
  if (record.state === 'claiming')
    return {
      status: 'stopped',
      exitCode: null,
      output: 'The runtime stopped before the command started.',
    };
  return record.result ?? unknown('The runtime stopped while the command was running.');
}
