# Gate 6 report: hosted tests

**Result:** NOT PASSED, 2026-12-24. 5 of 9 hosted tests passed and 4 failed, none was skipped. Staging ran `84cfa9f`, and the tests ran from the same commit. Production stays NO-GO.

## Results of the complete run

| Hosted test                                                                       | Result     | Seconds |
| --------------------------------------------------------------------------------- | ---------- | ------- |
| hosted Worker reports writes that the database refused                            | Passed     | 31.9    |
| hosted room keeps the last saved version of a large document                      | Passed     | 113.3   |
| hosted room refuses a member who is removed while editing                         | Passed     | 30.0    |
| hosted Supabase same-browser BUG-024 acceptance with dedicated accounts           | Passed     | 20.0    |
| hosted identities, real Worker room and local runtime pairing                     | **Failed** | 51.6    |
| hosted membership downgrade revokes an existing issued runtime grant              | **Failed** | 14.2    |
| hosted room denies document writes from a connection opened before role downgrade | Passed     | 21.4    |
| hosted grants keep two runtimes, their AI tools and approvals apart               | **Failed** | 20.7    |
| hosted Worker sends Git and approvals to the right runtime                        | **Failed** | 45.4    |

What the passed tests reported:

- **Failed writes:** the database refused 6 writes, and the Worker reported each one correctly.
- **Large document:** saved up to 6,900,029 bytes, refused at 7,900,029 bytes with a warning, and the last saved version was restored.
- **Removed member:** 13 edits after the removal were refused. None was delivered or saved. The connection closed 197 ms after the removal was saved. This is one measurement, not the p95 that BUG-026 needs.
- **Changed role:** neither the open connection nor a new one of the viewer could write.

## Why four tests failed

All four stopped while pairing a runtime. The most likely cause is a defect of the product, [BUG-046](../bugs.md#bug-046--a-computer-with-a-slightly-slow-clock-cannot-pair): the runtime refuses a new grant if its own clock is slightly behind the clock of the Worker.

- The clock of the test computer was between 0.8 and 1.6 seconds behind, although Windows had synchronized it 6 hours before. It is set in whole seconds after each sleep.
- The real pairing code was run against a local stand-in Worker. With equal clocks it pairs. With a Worker that is 1 second ahead it refuses, although the Worker answered 200.
- It depends on the moment, which fits the last test: it paired twice and failed the third time.

The answer of the staging Worker was not recorded during the run, so this is proven locally, not on staging. Everything after the pairing in these four tests is **untested**, and could hide more defects.

## Runs, usage and test data

- **First start:** stopped before the first account, because Docker Desktop had put its engine to sleep and then did not find the image by its digest. The helper outside the repository now keeps it awake.
- **Second start:** ended during the seventh test, before it wrote a report. Its results are unknown and count for nothing. It left 2 accounts, 2 projects and 1 workspace. The owner deleted them afterwards by exact ID.
- **Third start:** the complete run above. It removed everything that it created.
- **AI:** 0 runs, 0 requests, 0 tokens. The test that uses Gemini failed before its first request.
- **Temperature:** at most 76 °C.
- The helper added a counter for the AI requests and kept a local copy of the error messages without keys. The tests and their assertions were not changed. The counter was checked separately and does not cause the failures.

## Next

1. BUG-046 is corrected in `000f2e7`, and staging runs that commit since 2026-12-24, see [step 6d](gate-6d-report.md).
2. All 9 hosted tests were started again on the same day, see [step 6e](gate-6e-report.md). The pairing worked, but gate 6 did not pass.
