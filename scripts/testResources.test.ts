import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFixture, type AcceptanceTarget, type Fixture } from '../tests/acceptance/fixture';
import {
  FAKE_PUBLISHABLE_KEY,
  FAKE_SECRET_KEY,
  startFakeSupabase,
  type FakeSupabase,
} from '../tests/acceptance/local/fakeSupabase';
import { EXIT, git, GuardError, rootDir } from './lib/guard';
import { loadManifest, type StagingManifest } from './lib/manifest';
import { main } from './staging';
import {
  JOURNAL_DIR,
  openJournal,
  readJournal,
  readJournals,
  startJournal,
} from './staging/journal';
import {
  cleanUp,
  inspectLeftovers,
  printLeftovers,
  reader,
  requireSecretKey,
  stagingProject,
  unfinishedSince,
} from './staging/testResources';
import { HOSTED_FILES, measurements } from './staging/tests';

const REF = 'abcdefghijklmnopqrst';
const OTHER_REF = 'zyxwvutsrqponmlkjihg';
const RUN = '0123456789ab';

let dir: string;
let supabase: FakeSupabase;
let manifest: StagingManifest;
let output: string;
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'covibe-journal-test-'));
  supabase = await startFakeSupabase();
  manifest = structuredClone(loadManifest());
  manifest.supabase.projectRef = REF;
  manifest.supabase.url = supabase.url;
  output = '';
  vi.spyOn(console, 'log').mockImplementation((line) => void (output += `${line}\n`));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await supabase.stop();
  fs.rmSync(dir, { recursive: true, force: true });
});

const target = (extra: Partial<AcceptanceTarget> = {}): AcceptanceTarget => ({
  evidence: 'SIMULATED',
  projectRef: REF,
  supabase: supabase.url,
  secretKey: FAKE_SECRET_KEY,
  publishableKey: FAKE_PUBLISHABLE_KEY,
  api: 'http://127.0.0.1:1',
  identities: manifest.testIdentities,
  journalDir: dir,
  // Stands in for the Worker, which this file does not test.
  apiFetch: async (url, init) => {
    const token = String(new Headers(init?.headers).get('Authorization')).split('.')[1];
    const { sub } = JSON.parse(Buffer.from(token, 'base64url').toString());
    const { name } = JSON.parse(String(init?.body));
    return Response.json({ project: insertProject(sub, name) }, { status: 201 });
  },
  ...extra,
});
function insertProject(accountId: string, name: string) {
  let user = supabase.tables.users.find((row) => row.auth_user_id === accountId);
  if (!user) supabase.tables.users.push((user = { id: randomUUID(), auth_user_id: accountId }));
  const project = { id: randomUUID(), name, owner_id: user.id, joinCode: 'JOIN01' };
  supabase.tables.projects.push(project);
  return project;
}
/** A run that stopped before its cleanup, like a closed terminal. */
async function interruptedRun(extra?: Partial<AcceptanceTarget>) {
  const fixture = await createFixture(target(extra));
  const actor = await fixture.identity('A');
  const project = await fixture.project(actor, 'left');
  return { fixture, userId: actor.id, projectId: project.id, password: actor.password };
}
const project = () => ({ ...target(), fetch: undefined });
const confirmed = (answer: string) => ({ env: {}, isTTY: true, ask: async () => answer, dir });
const exitCodeOf = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error) => (error instanceof GuardError ? error.exitCode : Promise.reject(error))
  );
const deletions = () => supabase.requests.filter((request) => request.startsWith('DELETE'));

describe('test resource journal', () => {
  it('stores IDs, kinds and times, and nothing that could sign in or name a person', async () => {
    const { fixture, userId, projectId, password } = await interruptedRun();
    const text = fs.readFileSync(fixture.journalFile, 'utf8');
    const lines = text.split('\n').map((line) => JSON.parse(line));
    expect(lines[0]).toMatchObject({ type: 'run', runId: fixture.runId, projectRef: REF });
    expect(lines.slice(1).map(({ type, kind, id }) => [type, kind, id])).toEqual([
      ['planned', 'user', userId],
      ['created', 'user', userId],
      ['created', 'project', projectId],
    ]);
    for (const line of lines.slice(1)) {
      expect(Object.keys(line).sort()).toEqual(['at', 'id', 'kind', 'type']);
      expect(Date.now() - Date.parse(line.at)).toBeLessThan(60_000);
    }
    for (const secret of [password, FAKE_SECRET_KEY, FAKE_PUBLISHABLE_KEY, '@', 'eyJ']) {
      expect(text).not.toContain(secret);
    }
  });

  it('refuses a value that is not an exact ID', () => {
    const journal = startJournal(REF, RUN, dir);
    for (const value of ['', '*', 'someone@example.invalid', FAKE_SECRET_KEY, `${randomUUID()}x`]) {
      expect(() => journal.created('user', value)).toThrow(GuardError);
    }
    expect(() => journal.created('password' as never, randomUUID())).toThrow(GuardError);
    expect(readJournal(journal.file).resources).toEqual([]);
  });

  it('is ignored by Git', () => {
    const file = path.relative(rootDir, path.join(JOURNAL_DIR, `x-${RUN}.jsonl`));
    expect(git(['check-ignore', file.replaceAll('\\', '/')])).not.toBe('');
  });

  it('creates no account that cleanup would later refuse to recognize', async () => {
    const fixture = await createFixture(target());
    for (const label of ['', 'a-b', 'a@b', 'a b']) {
      await expect(fixture.identity(label)).rejects.toThrow(GuardError);
    }
    expect(supabase.accounts.size).toBe(0);
  });

  it('creates no account when the journal cannot be written', async () => {
    const blocked = path.join(dir, 'file');
    fs.writeFileSync(blocked, '');
    await expect(createFixture(target({ journalDir: blocked }))).rejects.toThrow();
    const fixture = await createFixture(target());
    fs.rmSync(fixture.journalFile);
    fs.mkdirSync(fixture.journalFile);
    await expect(fixture.identity('A')).rejects.toThrow();
    expect(supabase.accounts.size).toBe(0);
  });

  it('keeps earlier and later records when a power loss cut a line off', () => {
    const journal = startJournal(REF, RUN, dir);
    const [first, second] = [randomUUID(), randomUUID()];
    journal.created('user', first);
    fs.appendFileSync(
      journal.file,
      `\n{"type":"created","kind":"user","id":"${second.slice(0, 9)}`
    );
    openJournal(journal.file, RUN).created('user', second);
    const run = readJournal(journal.file);
    expect(run.leftovers.map(({ id }) => id)).toEqual([first, second]);
    expect(run.damagedLines).toBe(1);
  });

  it('reports a file it cannot read, and still reads the others', () => {
    startJournal(REF, RUN, dir);
    fs.writeFileSync(path.join(dir, '20260101T000000Z-aaaaaaaaaaaa.jsonl'), 'not a journal');
    const { runs, unreadable } = readJournals(dir);
    expect(runs).toHaveLength(1);
    expect(unreadable).toEqual(['20260101T000000Z-aaaaaaaaaaaa.jsonl']);
  });

  it('still knows an account when the answer to its creation was lost', async () => {
    const fixture = await createFixture(
      target({
        fetch: async (url, init) => {
          const response = await fetch(url, init);
          if (init?.method === 'POST') throw new Error('connection lost');
          return response;
        },
      })
    );
    await expect(fixture.identity('A')).rejects.toThrow('connection lost');
    const [id] = supabase.accounts.keys();
    const report = await inspectLeftovers(manifest, reader(project()), dir);
    expect(report.resources).toMatchObject([{ id, confirmed: false, state: 'exists' }]);
    await cleanUp(manifest, project(), [id], confirmed(`delete 1 from ${REF}`));
    expect(supabase.accounts.size).toBe(0);
  });

  it('counts what a run left behind, and nothing after its own cleanup', async () => {
    const since = Date.now() - 1;
    const { fixture } = await interruptedRun();
    expect(unfinishedSince(REF, since, dir)).toBe(2);
    expect(unfinishedSince(OTHER_REF, since, dir)).toBe(0);
    await fixture.cleanup();
    expect(unfinishedSince(REF, since, dir)).toBe(0);
    expect(supabase.accounts.size + supabase.tables.projects.length).toBe(0);
  });

  it('fails the test run when its cleanup is not confirmed', async () => {
    const { fixture, userId } = await interruptedRun();
    supabase.fail('auth', ['DELETE']);
    await expect(fixture.cleanup()).rejects.toThrow('Cleanup was not confirmed');
    expect(readJournal(fixture.journalFile).leftovers.map(({ id }) => id)).toContain(userId);
  });
});

describe('listing leftover test resources', () => {
  it('reads only, here and in the project', async () => {
    const { fixture, userId, projectId } = await interruptedRun();
    const journal = fs.readFileSync(fixture.journalFile, 'utf8');
    // Another computer's test account, and a person who is not part of any test.
    const { prefix, domain } = manifest.testIdentities;
    const foreign = randomUUID();
    supabase.accounts.set(foreign, { id: foreign, email: `${prefix}ffffffffffff-a@${domain}` });
    supabase.accounts.set('person', { id: 'person', email: 'person@example.com' });
    supabase.requests.length = 0;

    const report = await inspectLeftovers(manifest, reader(project()), dir);
    expect(report.resources.map(({ id, state }) => [id, state])).toEqual([
      [userId, 'exists'],
      [projectId, 'exists'],
    ]);
    expect(report.unrecorded.map(({ id }) => id)).toEqual([foreign]);
    expect(supabase.requests.length).toBeGreaterThan(0);
    expect(supabase.requests.every((request) => request.startsWith('GET '))).toBe(true);
    expect(fs.readFileSync(fixture.journalFile, 'utf8')).toBe(journal);

    printLeftovers(report);
    expect(output).toContain(userId);
    expect(output).not.toContain('@');
    expect(output).not.toContain('person');
  });

  it('works without a key, contacts nothing and says so', async () => {
    const { userId } = await interruptedRun();
    supabase.requests.length = 0;
    const report = await inspectLeftovers(manifest, null, dir);
    printLeftovers(report);
    expect(report.resources.map(({ state }) => state)).toEqual(['not checked', 'not checked']);
    expect(output).toContain('local journal only');
    expect(output).toContain(userId);
    expect(supabase.requests).toEqual([]);
  });

  it('finds an unrecorded account beyond the first page', async () => {
    const { prefix, domain } = manifest.testIdentities;
    for (let i = 0; i < 450; i++) {
      const id = randomUUID();
      const email = i === 449 ? `${prefix}ffffffffffff-a@${domain}` : `person${i}@example.com`;
      supabase.accounts.set(id, { id, email });
    }
    const report = await inspectLeftovers(manifest, reader(project()), dir);
    expect(report.unrecorded).toHaveLength(1);
  });

  it('shows an account that appeared after its run had recorded it as gone', async () => {
    const { fixture, userId } = await interruptedRun();
    const account = supabase.accounts.get(userId)!;
    await fixture.cleanup();
    supabase.accounts.set(userId, account);
    const report = await inspectLeftovers(manifest, reader(project()), dir);
    expect(report.unrecorded).toEqual([]);
    expect(report.resources).toMatchObject([
      { id: userId, state: 'exists, although recorded as removed' },
    ]);
    await cleanUp(manifest, project(), [userId], confirmed(`delete 1 from ${REF}`));
    expect(supabase.accounts.size).toBe(0);
  });

  it('does not list another project', async () => {
    await interruptedRun({ projectRef: OTHER_REF });
    const report = await inspectLeftovers(manifest, null, dir);
    expect(report.resources).toEqual([]);
    expect(report.otherProjects).toBe(1);
  });
});

describe('cleaning up test resources', () => {
  it('deletes only the exact IDs that were named', async () => {
    const [first, second] = [await interruptedRun(), await interruptedRun()];
    await cleanUp(manifest, project(), [first.userId], confirmed(`delete 1 from ${REF}`));
    expect([...supabase.accounts.keys()]).toEqual([second.userId]);
    expect(supabase.tables.projects.map(({ id }) => id)).toEqual([second.projectId]);
    expect(deletions()).toEqual([`DELETE /auth/v1/admin/users/${first.userId}`]);
    // The project went with its owner, and the operator was told before confirming.
    expect(output).toContain(`also deletes project ${first.projectId}`);
    expect(readJournal(first.fixture.journalFile).leftovers).toEqual([]);
    expect(readJournal(second.fixture.journalFile).leftovers).toHaveLength(2);
  });

  it('can delete one project and leave its owner', async () => {
    const { userId, projectId } = await interruptedRun();
    await cleanUp(manifest, project(), [projectId], confirmed(`delete 1 from ${REF}`));
    expect(supabase.tables.projects).toEqual([]);
    expect([...supabase.accounts.keys()]).toEqual([userId]);
  });

  it('records resources that are already gone without asking or deleting', async () => {
    const { fixture, userId, projectId } = await interruptedRun();
    supabase.accounts.clear();
    supabase.tables.projects = [];
    const ask = vi.fn();
    await cleanUp(manifest, project(), [userId, projectId], { ...confirmed(''), ask });
    expect(ask).not.toHaveBeenCalled();
    expect(deletions()).toEqual([]);
    expect(readJournal(fixture.journalFile).leftovers).toEqual([]);
  });

  describe('refuses before it deletes anything', () => {
    let run: Awaited<ReturnType<typeof interruptedRun>>;
    beforeEach(async () => {
      run = await interruptedRun();
    });
    afterEach(() => {
      expect(deletions()).toEqual([]);
      expect(supabase.accounts.has(run.userId)).toBe(true);
    });
    const attempt = (ids: string[], answer = `delete ${ids.length} from ${REF}`) =>
      exitCodeOf(cleanUp(manifest, project(), ids, confirmed(answer)));

    it.each(['', 'yes', 'staging', REF, `delete 2 from ${REF}`, `delete 1 from ${OTHER_REF}`])(
      'without the exact confirmation (%s)',
      async (answer) => {
        expect(await attempt([run.userId], answer)).toBe(EXIT.unconfirmed);
      }
    );

    it('without a terminal to confirm in', async () => {
      const deps = { env: {}, isTTY: false, dir };
      expect(await exitCodeOf(cleanUp(manifest, project(), [run.userId], deps))).toBe(
        EXIT.unconfirmed
      );
    });

    it('a missing ID, a pattern, a prefix or a duplicate', async () => {
      expect(await attempt([])).toBe(EXIT.missing);
      for (const id of ['*', '%', 'all', run.userId.slice(0, 8), `${run.userId}*`, '']) {
        expect(await attempt([id])).toBe(EXIT.mismatch);
      }
      expect(await attempt([run.userId, run.userId])).toBe(EXIT.mismatch);
    });

    it('an ID that this computer did not record, even with the test prefix', async () => {
      const id = randomUUID();
      const { prefix, domain } = manifest.testIdentities;
      supabase.accounts.set(id, { id, email: `${prefix}${run.fixture.runId}-z@${domain}` });
      expect(await attempt([run.userId, id])).toBe(EXIT.mismatch);
    });

    it('a recorded ID that belongs to a person', async () => {
      const id = randomUUID();
      supabase.accounts.set(id, { id, email: 'person@example.com' });
      openJournal(run.fixture.journalFile, run.fixture.runId).created('user', id);
      expect(await attempt([run.userId, id])).toBe(EXIT.mismatch);
    });

    it('a test account that owns a project no test created', async () => {
      insertProject(run.userId, 'Real work');
      expect(await attempt([run.userId])).toBe(EXIT.mismatch);
    });

    it('a recorded project that this run did not create', async () => {
      const other = randomUUID();
      const { id } = insertProject(other, `Release ${run.fixture.runId} copied name`);
      openJournal(run.fixture.journalFile, run.fixture.runId).created('project', id);
      expect(await attempt([id])).toBe(EXIT.mismatch);
    });

    it('a workspace, which is deleted with its project', async () => {
      const id = randomUUID();
      openJournal(run.fixture.journalFile, run.fixture.runId).created('workspace', id);
      expect(await attempt([id])).toBe(EXIT.mismatch);
    });

    it('a run of another project, another address or a key of another project', async () => {
      const foreign = await interruptedRun({ projectRef: OTHER_REF });
      expect(await attempt([foreign.userId])).toBe(EXIT.mismatch);
      const elsewhere = { ...project(), supabase: 'https://elsewhere.supabase.co' };
      const wrongKey = { ...project(), secretKey: 'sb_secret_of_another_project' };
      for (const wrong of [elsewhere, wrongKey]) {
        const attemptWith = cleanUp(
          manifest,
          wrong,
          [run.userId],
          confirmed(`delete 1 from ${REF}`)
        );
        expect(await exitCodeOf(attemptWith)).toBe(EXIT.mismatch);
      }
    });
  });

  it('fails and keeps the record when a deletion is not confirmed', async () => {
    const { fixture, userId } = await interruptedRun();
    supabase.fail('auth', ['DELETE']);
    const result = cleanUp(manifest, project(), [userId], confirmed(`delete 1 from ${REF}`));
    expect(await exitCodeOf(result)).toBe(EXIT.failed);
    expect(readJournal(fixture.journalFile).leftovers.map(({ id }) => id)).toContain(userId);
  });
});

describe('the two commands', () => {
  beforeEach(() => {
    vi.stubEnv('STAGING_SUPABASE_SECRET_KEY', '');
    vi.stubGlobal('fetch', () => {
      throw new Error('This test must not use the network');
    });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it.each(['development', 'production', 'local', ''])('refuse --target=%s', async (name) => {
    for (const command of ['test:leftovers', 'test:cleanup']) {
      const code = await exitCodeOf(main([command, `--target=${name}`, `--id=${randomUUID()}`]));
      expect(code).toBe(name ? EXIT.mismatch : EXIT.missing);
    }
  });

  it('give the listing command no way to name something to delete', async () => {
    const args = ['test:leftovers', '--target=staging', `--id=${randomUUID()}`];
    expect(await exitCodeOf(main(args))).toBe(EXIT.mismatch);
  });

  it('need a new secret key before cleanup contacts anything', async () => {
    const args = ['test:cleanup', '--target=staging', `--id=${randomUUID()}`];
    expect(await exitCodeOf(main(args))).toBe(EXIT.missing);
    for (const key of ['eyJhbGciOiJIUzI1NiJ9.e30.x', FAKE_PUBLISHABLE_KEY]) {
      expect(() => requireSecretKey({ STAGING_SUPABASE_SECRET_KEY: key })).toThrow(GuardError);
    }
  });

  it('take the address from the manifest, whatever the environment says', () => {
    const real = loadManifest();
    const env = {
      STAGING_SUPABASE_SECRET_KEY: FAKE_SECRET_KEY,
      SUPABASE_URL: 'https://other.supabase.co',
      STAGING_SUPABASE_URL: 'https://other.supabase.co',
    };
    expect(stagingProject(real, env).supabase).toBe(real.supabase.url);
  });
});

describe('hosted test files', () => {
  const e2e = path.join(rootDir, 'tests/e2e');

  it('are all counted, so a skipped or missing test fails the run', () => {
    const files = fs.readdirSync(e2e).filter((name) => /^hosted-.*\.spec\.ts$/.test(name));
    const counted = Object.fromEntries(
      files.map((name) => [
        name.replace('.spec.ts', ''),
        fs.readFileSync(path.join(e2e, name), 'utf8').match(/^(?:test|hostedTest)\(/gm)?.length,
      ])
    );
    expect(counted).toEqual(HOSTED_FILES);
  });

  it('report measurements without tokens, addresses or other output', () => {
    const text = `HOSTED_A: 5 ms for person@example.com with ${FAKE_SECRET_KEY}\nother output\n`;
    const report = { suites: [{ specs: [{ tests: [{ results: [{ stdout: [{ text }] }] }] }] }] };
    expect(measurements(report)).toEqual([
      'HOSTED_A: 5 ms for [redacted-email] with [redacted-key]',
    ]);
  });
});
