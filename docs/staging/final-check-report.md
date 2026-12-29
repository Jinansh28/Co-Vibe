# Last checks on staging before the production update

**2026-12-29, `d13484f`.** Gate 6 and the way back to `a949efd` passed. The repeated load test with 20 people did not pass, because the laptop became too hot. Production still runs `a949efd` and was not changed.

| Check                               | Result                                                                        |
| ----------------------------------- | ----------------------------------------------------------------------------- |
| Linux CI                            | Passed ([run](https://github.com/Jinansh28/Co-Vibe/actions/runs/52498959486)) |
| Hosted tests, gate 6                | Passed, 14 of 14 in one complete run                                          |
| Back to `a949efd` and forward again | Passed                                                                        |
| Load test with 20 people, repeated  | Stopped by heat: one run passed, one was not valid, one did not finish        |

## Hosted tests

All 12 tests of the [run before](gate-6m-report.md) passed again. The two new ones show BUG-053, 058, 061, 063, 065, 069, 073 and 088 fixed on staging. The first attempt had failed because of [a fault in the test](gate-6n-report.md).

## Back to production's version, and forward again

Two simulated people on one computer typed in one file during all of it.

| Time (UTC) | Event                                                            |
| ---------- | ---------------------------------------------------------------- |
| 11:34      | Both type on `d13484f`                                           |
| 11:57      | The Worker answers with `a949efd`, version `fa5b6175`            |
| 12:00      | The Worker answers with `d13484f` again, version `d2deccdc`      |
| 12:02      | 306 lines typed, 60 of them on `a949efd`. None missing or double |

The result was the same after both reloaded the page. A person who became a viewer could not write any more. The test accounts were deleted. The site was changed together with the Worker each time. Not tried: a new local runtime with the older Worker.

## Load test with 20 people

| Run | Verdict                               | Permission wait, p95 | Edits saved      |
| --- | ------------------------------------- | -------------------- | ---------------- |
| 1   | Not valid: the laptop itself was late | at most 246.8 ms     | 36,030 of 36,030 |
| 2   | `pass`                                | at most 193.7 ms     | 36,030 of 36,030 |
| 3   | Stopped at 91 C, no result            | -                    | -                |

- **This repetition does not count as passed.** Three valid runs are needed.
- In the slowest moments of run 1, cursors and the plain network were slow too, up to 2.4 and 1.2 seconds. So these delays came from the laptop or its connection, not from the permission check.
- **The result of `fbfd77e` still applies:** [three of three runs passed](gate-8b-report.md#second-attempt-fbfd77e-passed), and no file of the Worker or of its packages has changed since.
- **Decision of the owner, 2026-12-29:** the earlier result is accepted, and the test is not repeated on this laptop. The risk that stays: short delays like those of the first attempt can return.
- The stop left 20 test accounts and one project on staging. The owner deletes them with the guarded cleanup command.
