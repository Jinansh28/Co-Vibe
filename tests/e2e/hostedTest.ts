import { test } from '@playwright/test';
import { createFixture } from '../acceptance/fixture.js';
import { hostedTarget } from './hostedTarget.js';

type HostedFixture = Awaited<ReturnType<typeof createFixture<ReturnType<typeof hostedTarget>>>>;

/** Runs only through `pnpm staging:test`. Its result is hosted evidence, unlike a local rehearsal. */
export function hostedTest(
  title: string,
  timeoutMs: number,
  run: (fixture: HostedFixture) => Promise<unknown>
): void {
  test(title, async () => {
    test.skip(
      process.env.COVIBE_HOSTED_RELEASE !== '1',
      'Dedicated hosted verification is opt-in.'
    );
    test.setTimeout(timeoutMs);
    const fixture = await createFixture(hostedTarget());
    let passed = false;
    try {
      await run(fixture);
      passed = true;
    } finally {
      await fixture.cleanup().catch((error: Error) => {
        // A failed cleanup must not hide why the test itself failed.
        if (passed) throw error;
        console.log(error.message);
      });
    }
  });
}
