# Gate 6 report: all hosted tests passed with `2ca7be2`

**Result:** passed on 2026-12-29 (local time). The owner published the candidate and ran the tests. All 12 hosted tests passed in one complete run. None was skipped. This counts for `2ca7be2ca6a80dc858976784f8700a3beda94b10` only. Production stays **NO-GO** for this update.

## Publication

| What     | Now                                                       | Way back  |
| -------- | --------------------------------------------------------- | --------- |
| Worker   | `2ca7be2`, version `1d6df0b7-30dd-4b6e-860a-397872916b64` | `fbfd77e` |
| Site     | `2ca7be2`, all 18 files match the build                   | `fbfd77e` |
| Database | Migrations not changed                                    | None      |

New since the last run of gate 6 with `ba8f260`: only the fixes for BUG-098 and BUG-099, and the load test.

## Hosted tests

From 2026-12-28 18:56 UTC, about 10 minutes, on one Windows computer with real Supabase, Cloudflare, Docker and Gemini. Two tests use scripted AI answers.

| Test                                                           | Item                               | Seconds |
| -------------------------------------------------------------- | ---------------------------------- | ------- |
| Refused database writes are reported                           | BUG-030                            | 22.1    |
| Two first visits at the same moment open one workspace         | BUG-049                            | 29.3    |
| A large document is restored                                   | BUG-029                            | 135.3   |
| A member who is removed while editing is refused               | BUG-026                            | 21.4    |
| Fixes of 2026-12-27                                            | BUG-066, 071, 078, 081, 089, codes | 70.5    |
| A second account in the same browser sees nothing of the first | BUG-024                            | 13.7    |
| Two identities, room, pairing, AI proposals and their review   | BUG-046, BUG-047                   | 150.3   |
| A reduced role ends an issued runtime permission               | BUG-047                            | 14      |
| A connection opened before the reduced role cannot write       | BUG-026                            | 17      |
| Two runtimes and their approvals stay apart                    | TASK-061, BUG-032                  | 33.4    |
| Git requests and approvals reach the right runtime             | TASK-061                           | 46.8    |
| An unfinished AI answer is saved as failed                     | BUG-048                            | 30.3    |

- **A removed member cannot write, also after BUG-093:** 15 edits typed after the removal were refused, none was delivered or saved, and the connection closed 274 ms after the removal. The saving pause was not active in this test.
- **Test data:** the journals of the 12 tests mark all 47 created accounts, projects and workspaces as removed.
- **Before the run:** the command stopped three times before any test, because Docker did not find the approved image by its full name. The image was there with the right digest. Pulling it again by that name helped. Why Docker had lost the name is not known.
- **Not recorded:** the AI requests and the temperature during the run.

## What this does not show

- BUG-094 to BUG-097 have no hosted test.
- Both "people" were on one computer.
- The load test of gate 8 ran with `fbfd77e`. The Worker has the same code in `2ca7be2`, so it was not repeated.

## Next

[Gates 7 and 9](gate-7-and-9-checklist.md) with two people, then gate 10.
