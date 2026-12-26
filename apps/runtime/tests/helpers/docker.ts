/**
 * For tests that need a running Docker engine and a local sandbox image. A computer without them
 * skips these tests. CI sets `COVIBE_REQUIRE_DOCKER=1`, so there a missing image is a failure and
 * cannot pass for a tested sandbox.
 */
export function skipWithoutDocker(skip: () => void): void {
  if (process.env.COVIBE_REQUIRE_DOCKER === '1')
    throw new Error('This test needs Docker and a local sandbox image, and must not be skipped');
  skip();
}
