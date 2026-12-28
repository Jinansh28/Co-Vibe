import { pause, type Fixture, type Identity } from '../fixture.ts';
import { openRoom } from '../roomClient.ts';
import { overall, type LoadRun } from './plans.ts';
import { runLoad, type LoadPlan } from './roomLoad.ts';

/**
 * Uses the same accounts for all runs, because staging limits sign-ins. Each run has its own
 * workspace, and so its own room. It stops at the first run that failed.
 */
export async function loadScenario(
  fixture: Fixture,
  plan: LoadPlan,
  runs: number,
  onRun: (run: LoadRun) => void = () => {}
) {
  const people: Identity[] = [];
  for (let index = 0; index < plan.people; index++)
    people.push(await fixture.identity(`P${index + 1}`));
  const project = await fixture.project(people[0], 'load');
  for (const person of people.slice(1)) await fixture.join(person, project.joinCode);

  const results: LoadRun[] = [];
  while (results.length < runs) {
    const workspace = await fixture.workspace(people[0], project.id);
    const result = await runLoad(
      plan,
      (index) => {
        const url = new URL(`/api/v1/workspaces/${workspace}/room`, fixture.api);
        url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
        url.searchParams.set('token', people[index].token);
        return url;
      },
      (text) => console.log(`Run ${results.length + 1} of ${runs}: ${text}`),
      // Cloudflare answers this address itself, on the way to the Worker.
      async () => {
        const signal = AbortSignal.timeout(10_000);
        await (await fetch(new URL('/cdn-cgi/trace', fixture.api), { signal })).text();
      }
    );
    await pause(500);
    const reader = await openRoom(fixture, people[0], workspace);
    const savedCharacters = reader.text().length;
    reader.close();
    const run: LoadRun = { ...result, savedCharacters };
    if (savedCharacters !== result.edits) {
      run.verdict = 'failed';
      run.reasons = [...result.reasons, `the document has ${savedCharacters} of the edits`];
    }
    results.push(run);
    onRun(run);
    if (run.verdict === 'failed') break;
  }
  return { verdict: overall(results, runs), runs: results };
}
