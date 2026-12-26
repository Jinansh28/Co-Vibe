import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

type Call = (route: string, body?: unknown) => Promise<Response>;

/** Two people who are paired with the same runtime. Git has `review.txt` with the text `before`. */
export interface Review {
  root: string;
  /** Lets the agent propose this text plus a newline for `review.txt`. Returns the change's ID. */
  propose(text: string): Promise<string>;
  first: Call;
  second: Call;
}

/** What each decision about a proposal answers, and that only one approval ever changes the file. */
export async function reviewDecisionsScenario({ root, propose, first, second }: Review) {
  const file = path.join(root, 'review.txt');
  const write = (text: string) => writeFile(file, text);
  const holds = async (text: string, otherwise: string) =>
    assert.equal(await readFile(file, 'utf8'), text, otherwise);
  const answers = async (call: Call, route: string, expected: number, body?: unknown) => {
    const response = await call(`/api/v1/changesets/${route}`, body);
    const action = route.split('/')[1] ?? 'read';
    assert.equal(
      response.status,
      expected,
      `Review decision: ${action} returned HTTP ${response.status} instead of ${expected}`
    );
    return (await response.json()) as { status?: string };
  };

  const rejected = await propose('rejected');
  await holds('before\n', 'A proposal changed the file before its approval');
  await answers(first, rejected, 200);
  await answers(second, rejected, 200);
  await answers(second, `${rejected}/reject`, 200, {});
  await answers(first, rejected, 404);
  await answers(first, `${rejected}/accept`, 404, {});
  await holds('before\n', 'A rejected change was applied');

  const approved = await propose('approved');
  await holds('before\n', 'A proposal changed the file before its approval');
  await answers(second, approved, 200);
  await answers(first, `${approved}/accept`, 200, {});
  await holds('approved\n', 'An approved change was not applied');
  await answers(second, approved, 404);
  // A repeated approval gets the known result (ADR-017). `before` is the text that the change was
  // made for, so applying it a second time would work there.
  for (const text of ['approved\n', 'later edit\n', 'before\n']) {
    await write(text);
    for (const person of [second, first]) {
      const { status } = await answers(person, `${approved}/accept`, 200, {});
      assert.equal(status, 'accepted', 'A repeated approval did not return the known result');
      await holds(text, 'A repeated approval changed the file');
    }
    await answers(second, `${approved}/reject`, 409, {});
    await holds(text, 'A rejection after the approval changed the file');
  }

  await write('approved\n');
  const git = promisify(execFile);
  await git('git', ['add', 'review.txt'], { cwd: root });
  await git('git', ['commit', '-m', 'Approved fixture'], { cwd: root });
  const outdated = await propose('stale-proposal');
  await write('human edit\n');
  await answers(second, `${outdated}/accept`, 409, {});
  await holds('human edit\n', 'An outdated change was applied');
}
