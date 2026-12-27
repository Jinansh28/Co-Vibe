# Gate 6 report: all hosted tests passed with `172490e`

**Result:** passed on 2026-12-27. The owner published the candidate and ran the tests. All 11 hosted tests passed in one complete run. None was skipped or repeated. This counts for `172490ef70209d411c3a20e5c1b664cac51101d5` only. Production stays **NO-GO** for this update.

## Publication

| What     | Now                                                       | Way back  |
| -------- | --------------------------------------------------------- | --------- |
| Worker   | `172490e`, version `a37c2972-d5dd-4fe0-9bb9-d38b5a200ccd` | `f8caa8c` |
| Site     | `172490e`, all 18 files match the build                   | `f8caa8c` |
| Database | Migrations not changed                                    | None      |

## Hosted tests

2026-12-27, 14:56 to 15:07 UTC, on one Windows computer with real Supabase, Cloudflare, Docker and Gemini. Two tests use scripted AI answers.

| Test                                                           | Item              | Seconds |
| -------------------------------------------------------------- | ----------------- | ------- |
| Refused database writes are reported                           | BUG-030           | 41.1    |
| Two first visits at the same moment open one workspace         | BUG-049           | 41.4    |
| A large document is restored                                   | BUG-029           | 153.2   |
| A member who is removed while editing is refused               | BUG-026           | 32.1    |
| A second account in the same browser sees nothing of the first | BUG-024           | 21.1    |
| Two identities, room, pairing, AI proposals and their review   | BUG-046, BUG-047  | 130.1   |
| A reduced role ends an issued runtime permission               | BUG-047           | 23.3    |
| A connection opened before the reduced role cannot write       | BUG-026           | 24.6    |
| Two runtimes and their approvals stay apart                    | TASK-061, BUG-032 | 44.3    |
| Git requests and approvals reach the right runtime             | TASK-061          | 84.9    |
| An unfinished AI answer is saved as failed                     | BUG-048           | 50.9    |

- **Test data:** the journal of each test marks every created account, project and workspace as removed.
- **Not recorded:** the AI requests and the temperature during the run.

## What this shows

- The fixes of 2026-12-27 did not break what these tests cover.
- **It verifies none of BUG-052, BUG-053 and BUG-058 to BUG-092.** No hosted test was written for them. They stay "staging pending".
- Both "people" were browsers on one computer.

## Next

Gate 8 waits for a decision about [BUG-093](../bugs.md#bug-093--a-busy-room-delivers-text-late). Its fix would change the room, so gates 6 to 9 should run on the version that contains it.
