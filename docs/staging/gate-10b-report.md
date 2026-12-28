# Gate 10 and final report for `2ca7be2`

**Result, 2026-12-29:** gate 10 passed. Gates 6 to 9 passed with this version or with the same Worker code. **Recommendation: NO-GO for production until the conditions in section 6 are met.** Production runs `a949efd` and was not changed.

## 1. Gates

| Gate                   | Result                                                                                                                                  |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| 6, hosted tests        | Passed, 12 of 12, 0 skipped ([report](gate-6m-report.md))                                                                               |
| 7, two people          | Passed. The owner and a second person did all eight checks, and the owner reported the results ([checklist](gate-7-and-9-checklist.md)) |
| 8, load                | Passed with `fbfd77e`, which has the same Worker code. With 20 people, the first attempt did not pass ([report](gate-8b-report.md))     |
| 9, rollback and return | Passed with two simulated people on one computer. No connection was cut ([report](gate-9b-report.md))                                   |
| 10, cleanup            | Passed, see section 5                                                                                                                   |

## 2. The fixes of 2026-12-27

- **37 fixes (BUG-052 to BUG-092):** all pass locally and in Linux CI. 19 are verified on staging, 7 by a direct check and 12 by hand. 18 are not, see the [table](fix-verification-2026-12-27.md).
- **BUG-093, BUG-098 and BUG-099** are verified on staging. BUG-094 to BUG-097 pass locally and in CI only.

## 3. Open bug

[BUG-100](../bugs.md#bug-100--a-removed-person-reads-that-the-file-is-not-shared), S4: a removed person reads the wrong reason. Access ends as it should.

## 4. What an update of production would change

- **Database and room storage:** no migration. This was read from the files between `a949efd` and `2ca7be2`.
- **Settings of the Worker:** one more, for its logs (BUG-086).
- **Way back:** the Worker and the site of `a949efd`. Going back was tried on staging between `172490e` and `2ca7be2` only, not with `a949efd`.
- **Local runtimes:** they come from the same version and have to be updated by each person. An older runtime with the new Worker was not tested.

## 5. Clean-up

| Step                                             | State                                                                                  |
| ------------------------------------------------ | -------------------------------------------------------------------------------------- |
| Data of the automatic tests                      | Done. The comparison with the staging project found nothing left over                  |
| Accounts made by hand, with their projects       | Done. The owner deleted them and reported an empty list                                |
| Runtime and sandboxes of these gates             | Done. The runtime is closed, and no sandbox of staging is left                         |
| Look at the logs of the staging Worker (BUG-086) | Done on 2026-12-29. No entry of the last 24 hours contains a sign-in token             |
| Keys for the tests                               | Kept. The owner decided on 2026-12-29 to keep them for later tests, as the plan allows |

## 6. Conditions for production

1. Met: the logs of the staging Worker show no sign-in token.
2. Met: a new backup of production was made on 2026-12-29, restored, compared and copied outside the laptop, as the owner reported. Make another one if the update waits longer than a day or two.
3. The owner approves the update. A merge to `main` and a deployment are two separate approvals.

**Risks that stay, and that the owner has to accept:**

- 18 of the 37 fixes were never seen working on staging. BUG-058 and BUG-063 among them are S1.
- The delays in the first load test with 20 people have no proven cause and can return.
- Not verified: a real outage of the hosted database, a runtime on a real Linux computer connected to staging, and macOS.
