# Gate 6 report: all hosted tests passed with `ba8f260`

**Result:** passed on 2026-12-28. The owner published the candidate and ran the tests. All 12 hosted tests passed in one complete run. None was skipped or repeated. This counts for `ba8f260280730d8c23de5233544df13437c7dd75` only. Production stays **NO-GO** for this update.

## Publication

| What     | Now                                                       | Way back  |
| -------- | --------------------------------------------------------- | --------- |
| Worker   | `ba8f260`, version `a39a15a4-3231-4f2c-a791-36c5dc9451e8` | `172490e` |
| Site     | `ba8f260`, all 18 files match the build                   | `172490e` |
| Database | Migrations not changed                                    | None      |

## Hosted tests

2026-12-28, from 08:23 UTC, about 14 minutes, on one Windows computer with real Supabase, Cloudflare, Docker and Gemini. Two tests use scripted AI answers.

| Test                                                           | Item                 | Seconds |
| -------------------------------------------------------------- | -------------------- | ------- |
| Refused database writes are reported                           | BUG-030              | 43      |
| Two first visits at the same moment open one workspace         | BUG-049              | 54.6    |
| A large document is restored                                   | BUG-029              | 153.5   |
| A member who is removed while editing is refused               | BUG-026              | 34.6    |
| **New:** fixes of 2026-12-27                                   | See the next section | 105.6   |
| A second account in the same browser sees nothing of the first | BUG-024              | 20.7    |
| Two identities, room, pairing, AI proposals and their review   | BUG-046, BUG-047     | 155.8   |
| A reduced role ends an issued runtime permission               | BUG-047              | 20.8    |
| A connection opened before the reduced role cannot write       | BUG-026              | 25.3    |
| Two runtimes and their approvals stay apart                    | TASK-061, BUG-032    | 56.1    |
| Git requests and approvals reach the right runtime             | TASK-061             | 72.4    |
| An unfinished AI answer is saved as failed                     | BUG-048              | 47.4    |

- **Test data:** the journals of the 12 tests mark all 47 created accounts, projects and workspaces as removed.
- **Not recorded:** the AI requests and the temperature during the run.

## Verified directly by the new test

| Item       | What happened on staging                                                                             |
| ---------- | ---------------------------------------------------------------------------------------------------- |
| BUG-066    | Two connections filled the same new file at once. Both had its text exactly once, and it was saved   |
| BUG-071    | With 51 tasks, the list had 50, without patches                                                      |
| BUG-078    | Joining twice at once gave one success and one "already a member"                                    |
| BUG-081    | A normal request with the token only in its address got 401                                          |
| BUG-089    | A new code has 10 characters                                                                         |
| Join codes | An editor cannot replace the code, the owner can. After 20 wrong codes, even the right code gets 429 |

The new test uses connections of the test program, not the site in a browser. The limit for one network (200 a day) was not tried.

## What this does not show

- BUG-093 to BUG-097 have no hosted test. [Gate 8](gate-7-to-10-plan.md#gate-8-bug-026-under-load) checks the speed after BUG-093.
- Of the 37 fixes of 2026-12-27, 7 are now verified directly on staging. The state of the others is in the [table](fix-verification-2026-12-27.md).
- Both "people" were on one computer.

## Next

Gate 8 (`five`, then `twenty`), then gates 7 and 9 with two people, then gate 10.
