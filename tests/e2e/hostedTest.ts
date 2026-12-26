import { test, type Browser } from '@playwright/test';
import { createFixture } from '../acceptance/fixture.js';
import { hostedRequested, hostedTarget } from './hostedTarget.js';

type HostedFixture = Awaited<ReturnType<typeof createFixture<ReturnType<typeof hostedTarget>>>>;

/** Runs only through `pnpm staging:test`. Its result is hosted evidence, unlike a local rehearsal. */
export function hostedTest(
  title: string,
  timeoutMs: number,
  run: (fixture: HostedFixture, browser: Browser) => Promise<unknown>
): void {
  test(title, async ({ browser }) => {
    test.skip(!hostedRequested(), 'Dedicated hosted verification is opt-in.');
    test.setTimeout(timeoutMs);
    const fixture = await createFixture(hostedTarget());
    let passed = false;
    try {
      await run(fixture, browser);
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
