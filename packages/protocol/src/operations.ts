import { z } from 'zod';
import { limitedRecord } from './limits.js';
import { normalizeWorkspaceId } from './workspaceId.js';

/**
 * Approval before sensitive agent tools (ADR-018). The runtime proposes one exact operation, the
 * Worker saves it, the person who started the run decides, and the runtime may run it once.
 */

/** Runtimes from before 2 run commands without asking, so the Worker refuses them. */
export const RUNTIME_PROTOCOL_VERSION = 2;
export const RUNTIME_PROTOCOL_HEADER = 'X-CoVibe-Runtime-Protocol';

/** Change it together with the rules below. It is part of every digest. */
export const OPERATION_POLICY_VERSION = 2;
export const OPERATION_DECISION_MS = 30 * 60_000;
export const OPERATION_START_MS = 2 * 60_000;
export const MAX_OPERATIONS_PER_RUN = 10;
export const MAX_OPERATION_OUTPUT = 20_000;

export type ToolPolicy = 'automatic' | 'approval' | 'refused';

/**
 * `read_file` and `list_dir` only read the copy that belongs to the run. `write_file` changes only
 * this copy, and the project files change after the review of the change. The others run code that
 * the model or the project can choose. Every other tool is refused.
 */
const TOOL_POLICY = new Map<string, ToolPolicy>([
  ['read_file', 'automatic'],
  ['list_dir', 'automatic'],
  ['write_file', 'automatic'],
  ['run_command', 'approval'],
  ['run_tests', 'approval'],
  ['automatic_tests', 'approval'],
]);

/** `tool` is the name of the tool that runs, not an alias that the model used for it. */
export const toolPolicy = (tool: string): ToolPolicy => TOOL_POLICY.get(tool) ?? 'refused';

export const OperationToolSchema = z.enum(['run_command', 'run_tests', 'automatic_tests']);
export type OperationTool = z.infer<typeof OperationToolSchema>;

export const OperationCategorySchema = z.enum([
  'code',
  'local_git',
  'shared_git',
  'network',
  'secrets',
  'deployment',
  'unknown',
]);
export type OperationCategory = z.infer<typeof OperationCategorySchema>;

export interface OperationPolicy {
  category: OperationCategory;
  policy: Exclude<ToolPolicy, 'automatic'>;
  /** Only for a refusal. Safe to show to the person and the model. */
  reason?: string;
}

const PROGRAMS = ['node', 'npm', 'pnpm', 'npx', 'vitest', 'git'];
/** Everything else of a package manager installs, publishes or changes settings. */
const SCRIPT_COMMANDS = ['test', 't', 'tst', 'run', 'run-script', 'start', 'exec', 'x'];
/** Options such as `--prefix` or `--filter` would run another script than the one that is shown. */
const SCRIPT_OPTIONS = ['--silent', '-s', '--if-present'];
/** npm and pnpm never read the next argument as the value of these. They do for `--if-present`. */
const QUIET = ['--silent', '-s'];

/**
 * The name of the `package.json` script that a command starts. It is `undefined` if the command
 * starts none, and empty if npm or pnpm could start another one than a person would read.
 */
export function scriptOf([program, action, ...args]: readonly string[]): string | undefined {
  if (program !== 'npm' && program !== 'pnpm') return undefined;
  if (action === 'start') return 'start';
  if (['test', 't', 'tst'].includes(action)) return 'test';
  if (action !== 'run' && action !== 'run-script') return undefined;
  const name = args.find((arg) => !QUIET.includes(arg)) ?? '';
  // After `--`, a name can look like an option. pnpm runs every script that matches `/…/`.
  return /^[-/]/.test(name) ? '' : name;
}

/** Whether a command starts a script that these do not include. Nobody may be asked about it. */
export function hidesScript(
  command: readonly string[],
  scripts: Readonly<Record<string, string>>
): boolean {
  const name = scriptOf(command);
  if (name === undefined) return false;
  return !name || !Object.hasOwn(scripts, name) || !scripts[name].trim();
}

const LOCAL_GIT = [
  ...['add', 'apply', 'blame', 'branch', 'checkout', 'cherry-pick', 'clean', 'commit', 'describe'],
  ...['diff', 'grep', 'init', 'log', 'ls-files', 'merge', 'mv', 'rebase', 'reset', 'restore'],
  ...['rev-parse', 'revert', 'rm', 'shortlog', 'show', 'stash', 'status', 'switch', 'tag'],
];
const DEPLOYMENT_PROGRAM =
  /^(?:wrangler|vercel|netlify(?:-cli)?|firebase(?:-tools)?|serverless|sls|sst|cdk|aws-cdk|pulumi|terraform|aws|gcloud|az|kubectl|helm|docker|podman|supabase|heroku|fly(?:ctl)?|railway|gh|semantic-release|release-it|np)(?:@.*)?$/i;
const DEPLOYMENT_SCRIPT = /^(?:pre|post)?(?:deploy|publish|release)(?![a-z])/i;
const SECRET_FILE = /^(?:\.env(?:\..*)?|\.npmrc|\.ssh|\.aws|id_rsa|id_ed25519|.*\.(?:pem|key))$/i;

/**
 * What an operation can affect, from its exact arguments. It decides whether a person may be asked
 * at all. It is not what keeps code inside the sandbox: a harmless name can run anything, so the
 * sandbox has no network, no secrets and no writable folder of the computer for every operation.
 */
export function classifyCommand(command: readonly string[]): OperationPolicy {
  const refuse = (category: OperationCategory, reason: string): OperationPolicy => ({
    category,
    policy: 'refused',
    reason,
  });
  const [program, ...args] = command;
  if (!PROGRAMS.includes(program)) return refuse('unknown', 'This program is not supported.');
  if (args.some((arg) => arg.split(/[\\/=:]/).some((part) => SECRET_FILE.test(part))))
    return refuse('secrets', 'Commands cannot name files that may contain secrets.');
  if (args.some((arg) => /^--env-file/i.test(arg)))
    return refuse('secrets', 'Commands cannot load environment files.');
  if (args.some((arg) => /(?:^|[=\s])(?:[a-z][a-z0-9+.-]*:\/\/|git@)/i.test(arg)))
    return refuse('network', 'Commands cannot use network addresses.');

  const [first = ''] = args;
  if (program === 'git') {
    if (LOCAL_GIT.includes(first)) return { category: 'local_git', policy: 'approval' };
    return refuse('shared_git', 'Only Git commands that work on local files are supported.');
  }
  if (program === 'npm' || program === 'pnpm') {
    if (!SCRIPT_COMMANDS.includes(first))
      return refuse(
        'network',
        'Only scripts can run. Installing and publishing packages is not supported.'
      );
    const end = args.includes('--') ? args.indexOf('--') : args.length;
    const options = args.slice(1, end).filter((arg) => arg.startsWith('-'));
    if (first !== 'exec' && first !== 'x' && !options.every((arg) => SCRIPT_OPTIONS.includes(arg)))
      return refuse(
        'unknown',
        'Options for a script must come after "--". No others are supported.'
      );
    const script = scriptOf(command);
    if (script === '')
      return refuse(
        'unknown',
        'The name of the script must follow "run" and cannot start with "-" or "/".'
      );
    if (script && DEPLOYMENT_SCRIPT.test(script))
      return refuse('deployment', 'Deployment and release scripts are not supported.');
  }
  if (program === 'node' && args.some((arg) => /^--run(?:=|$)/.test(arg)))
    return refuse('unknown', 'Use "npm run", so that the script can be shown.');
  // Any position, because the value of an option looks like a program.
  if (program !== 'node' && args.some((arg) => DEPLOYMENT_PROGRAM.test(arg)))
    return refuse('deployment', 'Deployment tools are not supported.');
  return { category: 'code', policy: 'approval' };
}

const Sha256Schema = z.string().regex(/^[0-9a-f]{64}$/);
const ArgumentSchema = z
  .string()
  .max(4_000)
  .refine((value) => !value.includes('\0'));

/** Everything that the sandbox is given. A person approves exactly this. */
export const OperationEnvironmentSchema = z.object({
  /** The ID of the image, because its name can later mean another image. */
  image: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  network: z.literal('none'),
  /** The project is a read-only snapshot. The operation works on a copy in the sandbox's memory. */
  files: z.literal('disposable-copy'),
  memoryMb: z.number().int().positive(),
  timeoutMs: z.number().int().positive().max(300_000),
});
export type OperationEnvironment = z.infer<typeof OperationEnvironmentSchema>;

/** Helps the person to decide. It is part of the digest, so it cannot differ from what they saw. */
export const OperationPreviewSchema = z.object({
  /** Scripts of `package.json` that the command names. */
  scripts: limitedRecord(z.string().max(4_000), 10).default({}),
  /** Files that this run changed, compared with the project. */
  changedFiles: z.array(z.string().max(1_000)).max(200).default([]),
  moreChangedFiles: z.number().int().nonnegative().default(0),
});
export type OperationPreview = z.infer<typeof OperationPreviewSchema>;

/** The fixed part of an operation. Nothing in it can change after it was saved. */
export const OperationProposalSchema = z.object({
  id: z.guid(),
  workspaceId: z.guid().transform(normalizeWorkspaceId),
  taskId: z.guid(),
  runId: z.guid(),
  runtimeId: z.string().min(1).max(128),
  tool: OperationToolSchema,
  command: z
    .array(ArgumentSchema)
    .min(1)
    .max(100)
    .refine((command) => command.join('').length <= 16_000, 'The command is too long'),
  /** Relative to the project. */
  cwd: z.string().max(1_000),
  policyVersion: z.number().int(),
  environment: OperationEnvironmentSchema,
  /** Covers the name, kind and content of every file in the snapshot. */
  codeFingerprint: Sha256Schema,
  preview: OperationPreviewSchema,
});
export type OperationProposal = z.infer<typeof OperationProposalSchema>;

/** The same text for equal values. A database does not keep the order of keys. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`)
      .join(',')}}`;
  return JSON.stringify(value);
}

/** Identifies one exact operation. A decision and a start both name it. */
export async function operationDigest(proposal: OperationProposal): Promise<string> {
  const text = canonicalJson(OperationProposalSchema.parse(proposal));
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export const OperationStatusSchema = z.enum([
  'pending',
  'denied',
  'approved',
  'rejected',
  'expired',
  'cancelled',
  'executing',
  'succeeded',
  'failed',
  'stopped',
  'unknown',
]);
export type OperationStatus = z.infer<typeof OperationStatusSchema>;

/**
 * Every allowed change. `approved` and `executing` can each be reached once, from one status, so an
 * approval cannot be used twice. The database enforces the same table.
 */
export const OPERATION_TRANSITIONS: Record<OperationStatus, readonly OperationStatus[]> = {
  pending: ['approved', 'rejected', 'expired', 'cancelled'],
  approved: ['executing', 'expired', 'cancelled'],
  executing: ['succeeded', 'failed', 'stopped', 'unknown'],
  // Only with evidence from the computer that ran it.
  unknown: ['succeeded', 'failed', 'stopped'],
  denied: [],
  rejected: [],
  expired: [],
  cancelled: [],
  succeeded: [],
  failed: [],
  stopped: [],
};

/** `stopped` means that it was ended, or that it certainly did not start. */
export const OperationResultSchema = z.object({
  status: z.enum(['succeeded', 'failed', 'stopped', 'unknown']),
  exitCode: z.number().int().nullable().default(null),
  output: z.string().max(MAX_OPERATION_OUTPUT).default(''),
});
export type OperationResult = z.infer<typeof OperationResultSchema>;

export const OperationClaimSchema = z.object({ claimId: z.guid(), digest: Sha256Schema });
export const OperationResultBodySchema = OperationResultSchema.extend({
  claimId: z.guid(),
});
export const OperationDecisionSchema = z.object({ digest: Sha256Schema });

/** An operation as the Worker reports it. */
export const OperationSchema = OperationProposalSchema.extend({
  digest: Sha256Schema,
  category: OperationCategorySchema,
  status: OperationStatusSchema,
  /** Why it was refused by the policy. */
  reason: z.string().nullable().default(null),
  createdAt: z.string(),
  /** Of the decision while it is `pending`, and of the start while it is `approved`. */
  expiresAt: z.string(),
  decidedAt: z.string().nullable().default(null),
  exitCode: z.number().int().nullable().default(null),
  output: z.string().default(''),
});
export type Operation = z.infer<typeof OperationSchema>;

/** The website also learns whether the signed-in person may decide. */
export const OperationViewSchema = OperationSchema.extend({ yours: z.boolean() });
export type OperationView = z.infer<typeof OperationViewSchema>;
