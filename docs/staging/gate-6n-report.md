# Gate 6 report: 13 of 14 hosted tests passed with `35c8317`

**Result, 2026-12-29: not passed.** The owner published the candidate and ran the tests. One new test failed because of a fault in the test itself. Gate 6 has to be repeated in one complete run. Production stays **NO-GO** and was not changed.

## Publication

| What     | Now                                                       | Way back  |
| -------- | --------------------------------------------------------- | --------- |
| Worker   | `35c8317`, version `310ab8f8-26d6-4a1e-bd1f-f2b942975128` | `2ca7be2` |
| Site     | `35c8317`                                                 | `2ca7be2` |
| Database | Migrations not changed                                    | None      |

## Hosted tests

- **Passed:** all 12 tests of the [last run](gate-6m-report.md), and the new one for BUG-088, which is now verified on staging.
- **Failed:** `hosted runtime has the fixes of 2026-12-27`. It stopped at BUG-073, so it says nothing about BUG-063, 065, 069 and 053, which come after it. BUG-058 and BUG-061 come before it. Their checks passed, but they count only after a complete run.
- **Clean-up:** all 55 recorded test resources were removed.

## Cause of the failure

The test closes a page while its first command waits for the sandbox. It did so after a fixed 30 ms. The runtime first asks the Worker for permission, and that takes longer with staging than with a Worker on the same computer. So the page was closed before the permission arrived, and the runtime started nothing, as it should. The test then waited 60 seconds for a sandbox.

- **Evidence:** the log of Docker shows no new sandbox during this test. With 150 ms of delay in each direction, the same test also fails on this computer, after about the same time.
- **Fix, in the test only:** the page is closed when the sandbox is being created. With the delay, all seven checks pass. Without the protection of BUG-073 in the runtime, the test fails with "the command of a closed page ran".
- **New in CI:** the same scenario also runs with this delay.

## An earlier start that ran no test

Docker Desktop stops its engine after five minutes without a container. Until it runs again, it answers that the approved image does not exist. The script of the owner now wakes Docker directly before the tests and keeps it awake.
