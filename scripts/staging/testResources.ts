import {
  confirmTarget,
  GuardError,
  mismatch,
  missing,
  requireVar,
  showTarget,
} from '../lib/guard.ts';
import type { ConfirmDeps } from '../lib/guard.ts';
import type { StagingManifest } from '../lib/manifest.ts';
import { isResourceId, openJournal, readJournals, JOURNAL_DIR } from './journal.ts';
import type { JournalResource, JournalRun, ResourceKind } from './journal.ts';

type Vars = Record<string, string | undefined>;
type Fetch = typeof fetch;

/** The project that holds the test data, and the only names that test accounts may have. */
export interface TestProject {
  supabase: string;
  secretKey: string;
  identities: { prefix: string; domain: string };
  fetch?: Fetch;
}

/** Reads and nothing else. The inspection command only ever receives this. */
export type Read = (path: string) => Promise<Response>;

const TIMEOUT_MS = 30_000;

export function requireSecretKey(env: Vars): string {
  const secret = requireVar(env, 'STAGING_SUPABASE_SECRET_KEY');
  if (!/^sb_secret_[\w-]{10,}$/.test(secret)) {
    throw mismatch('STAGING_SUPABASE_SECRET_KEY must be a new sb_secret_ key');
  }
  return secret;
}

/** The address comes from the manifest. No environment variable can point this elsewhere. */
export function stagingProject(manifest: StagingManifest, env: Vars, fetchFn?: Fetch): TestProject {
  return {
    supabase: manifest.supabase.url,
    secretKey: requireSecretKey(env),
    identities: manifest.testIdentities,
    fetch: fetchFn,
  };
}

export function adminRequest(
  project: TestProject,
  path: string,
  init: RequestInit = {}
): Promise<Response> {
  return (project.fetch ?? fetch)(project.supabase + path, {
    ...init,
    // A new secret key is not a JWT, so it must not be sent as a bearer token.
    headers: {
      apikey: project.secretKey,
      'Content-Type': 'application/json',
      ...(init.headers as Record<string, string>),
    },
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
}

export const reader =
  (project: TestProject): Read =>
  (path) =>
    adminRequest(project, path, { method: 'GET' });

async function readJson(read: Read, path: string): Promise<any> {
  let response: Response;
  try {
    response = await read(path);
  } catch {
    throw new GuardError('failed', 'The staging project did not answer. It may be paused');
  }
  if (response.status === 404) return null;
  if (response.status === 401 || response.status === 403) {
    throw mismatch('The staging project refused this key. It may belong to another project');
  }
  if (!response.ok) {
    throw new GuardError('failed', `The staging project answered with HTTP ${response.status}`);
  }
  return response.json();
}

const eq = (id: string) => `eq.${encodeURIComponent(id)}`;

async function readUser(read: Read, id: string): Promise<{ email: string } | null> {
  const user = await readJson(read, `/auth/v1/admin/users/${encodeURIComponent(id)}`);
  if (!user) return null;
  if (user.id !== id) throw mismatch('The project answered with another account');
  return { email: String(user.email ?? '') };
}

async function readRow(read: Read, table: string, id: string, columns: string): Promise<any> {
  const rows = await readJson(read, `/rest/v1/${table}?select=${columns}&id=${eq(id)}`);
  return rows?.[0] ?? null;
}

export async function resourceExists(read: Read, kind: ResourceKind, id: string): Promise<boolean> {
  if (kind === 'user') return Boolean(await readUser(read, id));
  return Boolean(await readRow(read, kind === 'project' ? 'projects' : 'workspaces', id, 'id'));
}

const LABEL = /^[a-z0-9]+$/;

export function testEmail(
  { prefix, domain }: TestProject['identities'],
  runId: string,
  label: string
): string {
  // Cleanup accepts these names only, so an account with another name must never be created.
  if (!LABEL.test(label.toLowerCase()))
    throw mismatch('A test account label has letters and digits only');
  return `${prefix}${runId}-${label.toLowerCase()}@${domain}`;
}

/** True only for the exact names that this run gave its accounts. */
export function isRunAccount(
  { prefix, domain }: TestProject['identities'],
  runId: string,
  email: string
): boolean {
  const start = `${prefix}${runId}-`;
  const end = `@${domain}`;
  return (
    email.startsWith(start) &&
    email.endsWith(end) &&
    LABEL.test(email.slice(start.length, -end.length))
  );
}

export const projectName = (runId: string, label: string) => `Release ${runId} ${label}`;
const isRunProject = (runId: string, name: unknown) =>
  typeof name === 'string' && name.startsWith(projectName(runId, ''));

/**
 * Checks one recorded resource against what the project really holds. A recorded ID that turns
 * out to be anything other than this run's own test data stops the whole command.
 */
async function verifyOwnership(
  read: Read,
  identities: TestProject['identities'],
  run: Pick<JournalRun, 'runId' | 'resources'>,
  { kind, id }: Pick<JournalResource, 'kind' | 'id'>
): Promise<{ present: boolean; projects: string[] }> {
  if (kind === 'user') {
    const user = await readUser(read, id);
    if (!user) return { present: false, projects: [] };
    if (!isRunAccount(identities, run.runId, user.email)) {
      throw mismatch(
        `Account ${id} is not a test account of run ${run.runId}. Nothing was deleted`
      );
    }
    // Deleting an account also deletes the projects it owns, so all of them must be test data.
    const profiles = await readJson(read, `/rest/v1/users?select=id&auth_user_id=${eq(id)}`);
    const profile = profiles?.[0]?.id;
    const owned: Array<{ id: string; name: string }> = profile
      ? await readJson(read, `/rest/v1/projects?select=id,name&owner_id=${eq(profile)}`)
      : [];
    if (owned.some((project) => !isRunProject(run.runId, project.name))) {
      throw mismatch(`Account ${id} owns a project that no test created. Nothing was deleted`);
    }
    return { present: true, projects: owned.map((project) => project.id) };
  }
  const project = await readRow(read, 'projects', id, 'id,name,owner_id');
  if (!project) return { present: false, projects: [] };
  const owner = await readRow(read, 'users', project.owner_id, 'auth_user_id');
  const ownedByRun = run.resources.some(
    (item) => item.kind === 'user' && item.id === owner?.auth_user_id
  );
  if (!ownedByRun || !isRunProject(run.runId, project.name)) {
    throw mismatch(`Project ${id} is not test data of run ${run.runId}. Nothing was deleted`);
  }
  return { present: true, projects: [id] };
}

/** Deletes one exact ID after checking what it is, then confirms that it is gone. */
export async function deleteResource(
  project: TestProject,
  run: Pick<JournalRun, 'runId' | 'resources'>,
  target: Pick<JournalResource, 'kind' | 'id'>
): Promise<void> {
  if (target.kind === 'workspace') throw mismatch('A workspace is deleted with its project');
  const read = reader(project);
  if (!(await verifyOwnership(read, project.identities, run, target)).present) return;
  const response =
    target.kind === 'user'
      ? await adminRequest(project, `/auth/v1/admin/users/${encodeURIComponent(target.id)}`, {
          method: 'DELETE',
          body: JSON.stringify({ should_soft_delete: false }),
        })
      : await adminRequest(project, `/rest/v1/projects?id=${eq(target.id)}`, { method: 'DELETE' });
  if (
    (!response.ok && response.status !== 404) ||
    (await resourceExists(read, target.kind, target.id))
  ) {
    throw new GuardError('failed', `Deletion of ${target.kind} ${target.id} was not confirmed`);
  }
}

/** Marks everything in the run that the project no longer holds. Returns what is still there. */
export async function recordRemovals(read: Read, run: JournalRun): Promise<JournalResource[]> {
  const journal = openJournal(run.file, run.runId);
  const remaining: JournalResource[] = [];
  for (const item of run.leftovers) {
    if (await resourceExists(read, item.kind, item.id)) remaining.push(item);
    else journal.removed(item.kind, item.id);
  }
  return remaining;
}

const ageOf = (at: string, now: number) => {
  const hours = (now - Date.parse(at)) / 3_600_000;
  if (!Number.isFinite(hours)) return 'unknown age';
  return hours < 48
    ? `${Math.max(0, hours).toFixed(1)} h old`
    : `${Math.floor(hours / 24)} days old`;
};

export interface LeftoverReport {
  /** Null when no key was given, so nothing was compared with the project. */
  checkedRemotely: boolean;
  resources: Array<JournalResource & { runId: string; state: string }>;
  /** Accounts with the test prefix that this computer's journals do not contain. */
  unrecorded: Array<{ id: string; createdAt: string }>;
  otherProjects: number;
  unreadable: string[];
  damagedLines: number;
}

/** Lists only. It writes nothing, here or in the project, and is never given a way to delete. */
export async function inspectLeftovers(
  manifest: StagingManifest,
  read: Read | null,
  dir = JOURNAL_DIR
): Promise<LeftoverReport> {
  const { runs, unreadable } = readJournals(dir);
  const mine = runs.filter((run) => run.projectRef === manifest.supabase.projectRef);
  const report: LeftoverReport = {
    checkedRemotely: Boolean(read),
    resources: [],
    unrecorded: [],
    otherProjects: runs.length - mine.length,
    unreadable,
    damagedLines: mine.reduce((sum, run) => sum + run.damagedLines, 0),
  };
  for (const run of mine) {
    for (const item of run.leftovers) {
      const state = !read
        ? 'not checked'
        : (await resourceExists(read, item.kind, item.id))
          ? 'exists'
          : 'already gone';
      report.resources.push({ ...item, runId: run.runId, state });
    }
  }
  if (read) {
    const { prefix, domain } = manifest.testIdentities;
    const listed = new Set(report.resources.map((item) => item.id));
    const recorded = new Map(
      mine.flatMap((run) =>
        run.resources.map((item) => [item.id, { ...item, runId: run.runId }] as const)
      )
    );
    for (let page = 1; ; page++) {
      const body = await readJson(read, `/auth/v1/admin/users?page=${page}&per_page=200`);
      const users: any[] = body?.users ?? [];
      if (!users.length) break;
      for (const user of users) {
        const email = String(user.email ?? '');
        if (!email.startsWith(prefix) || !email.endsWith(`@${domain}`)) continue;
        const known = recorded.get(user.id);
        if (!known) {
          report.unrecorded.push({ id: String(user.id), createdAt: String(user.created_at) });
        } else if (!listed.has(user.id)) {
          // A creation request that timed out can still succeed after the run cleaned up.
          report.resources.push({ ...known, state: 'exists, although recorded as removed' });
        }
      }
    }
  }
  return report;
}

export function printLeftovers(report: LeftoverReport, now = Date.now()): void {
  console.log(
    report.checkedRemotely
      ? 'Compared with the staging project. Nothing was changed.'
      : 'Read from the local journal only. Set STAGING_SUPABASE_SECRET_KEY to compare with staging.'
  );
  if (!report.resources.length) console.log('No recorded test resource is left over.');
  for (const item of report.resources) {
    const plan = item.confirmed ? '' : ', creation was not confirmed';
    console.log(
      `  ${item.kind.padEnd(9)} ${item.id}  run ${item.runId}  ${ageOf(item.at, now)}  ${item.state}${plan}`
    );
  }
  if (report.unrecorded.length) {
    console.log('Test accounts that this computer did not record. Cleanup refuses them:');
    for (const user of report.unrecorded) {
      console.log(`  user      ${user.id}  ${ageOf(user.createdAt, now)}`);
    }
  }
  if (report.otherProjects) {
    console.log(`Ignored ${report.otherProjects} journal files of another project.`);
  }
  if (report.unreadable.length) {
    console.log(`Could not read these journal files: ${report.unreadable.join(', ')}`);
  }
  if (report.damagedLines) {
    console.log(`${report.damagedLines} journal lines are damaged. Check the account list above.`);
  }
}

export interface CleanupDeps extends ConfirmDeps {
  dir?: string;
}

/** Deletes exactly the IDs that were typed, and only if this computer recorded them. */
export async function cleanUp(
  manifest: StagingManifest,
  project: TestProject,
  ids: string[],
  deps: CleanupDeps = {}
): Promise<void> {
  if (!ids.length) throw missing('Name each resource with --id=<id>. Separate several with commas');
  if (ids.some((id) => !isResourceId(id))) {
    throw mismatch('Only complete IDs are accepted. Patterns and prefixes are refused');
  }
  if (new Set(ids).size !== ids.length) throw mismatch('An ID was given more than once');
  if (project.supabase !== manifest.supabase.url) throw mismatch('This is not the staging project');

  const { runs } = readJournals(deps.dir);
  const targets = ids.map((id) => {
    const run = runs.find((item) => item.resources.some((resource) => resource.id === id));
    if (!run) throw mismatch(`${id} is not in this computer's test journal`);
    if (run.projectRef !== manifest.supabase.projectRef) {
      throw mismatch(`${id} was recorded for another project`);
    }
    const resource = run.resources.find((item) => item.id === id)!;
    if (resource.kind === 'workspace') {
      throw mismatch(`${id} is a workspace. It is deleted with its project`);
    }
    return { run, resource };
  });

  // Everything is checked before anything is deleted.
  const read = reader(project);
  const present: typeof targets = [];
  const alsoDeleted = new Set<string>();
  for (const target of targets) {
    const found = await verifyOwnership(read, project.identities, target.run, target.resource);
    if (!found.present) continue;
    present.push(target);
    for (const id of found.projects) if (!ids.includes(id)) alsoDeleted.add(id);
  }
  showTarget('Delete staging test resources', {
    environment: manifest.environment,
    project: manifest.supabase.projectRef,
    ...Object.fromEntries(
      targets.map((target, index) => [
        `${index + 1}`,
        `${target.resource.kind} ${target.resource.id}, run ${target.run.runId}` +
          (present.includes(target) ? '' : ', already gone'),
      ])
    ),
  });
  for (const id of alsoDeleted) console.log(`  Its owner's deletion also deletes project ${id}`);
  if (present.length) {
    console.log('This is permanent. Staging has no backups.');
    await confirmTarget(`delete ${present.length} from ${manifest.supabase.projectRef}`, deps);
  }
  // Projects first, because deleting an account also deletes the projects it owns.
  const order = [...present].sort((a, b) => a.resource.kind.localeCompare(b.resource.kind));
  for (const { run, resource } of order) {
    await deleteResource(project, run, resource);
    console.log(`Deleted ${resource.kind} ${resource.id}`);
  }
  let remaining = 0;
  for (const run of new Set(targets.map((target) => target.run))) {
    remaining += (await recordRemovals(read, run)).length;
  }
  console.log(
    remaining
      ? `${remaining} other recorded resources of these runs still exist`
      : 'No recorded resource of these runs is left'
  );
}

/** Resources that runs since the given time recorded and did not confirm as removed. */
export function unfinishedSince(projectRef: string, since: number, dir = JOURNAL_DIR): number {
  return readJournals(dir)
    .runs.filter((run) => run.projectRef === projectRef && Date.parse(run.startedAt) >= since)
    .reduce((sum, run) => sum + run.leftovers.length + run.damagedLines, 0);
}
