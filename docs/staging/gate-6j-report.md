# Gate 6 report: all hosted tests passed with `d6a74e7`

**Result:** passed on 2026-12-25. The owner approved and ran both steps. All 11 hosted tests passed in one complete run. None was skipped or repeated. This counts for `d6a74e74f6f206aa6eb2b02fbf5de314edbbdfb1` only. Production stays **NO-GO**.

## Step 6i: publication

| What                 | Before                                                       | After                                                        |
| -------------------- | ------------------------------------------------------------ | ------------------------------------------------------------ |
| Worker               | `87a49a1`, version `dec9f770-b188-4330-821f-96c97a6c5c76`    | `d6a74e7`, version `c4dd5dc2-674d-4de5-b188-b454166b3fda`    |
| Site                 | `87a49a1`, deployment `9545dfbb-8774-49cc-8469-ade6e90168f4` | `d6a74e7`, deployment `c05a1c23-b781-4ca6-91df-724fae6667fc` |
| Storage of the rooms | `4843a81c6dba4825bdddf8369582a2da`                           | The same                                                     |
| Database             | Migrations 001 to 012                                        | Not changed                                                  |

The site was built by [GitHub](https://github.com/Jinansh28/Co-Vibe/actions/runs/51748181040), not on the hot test computer. Checked from outside: health, database and commit are right, all 16 site files match that build, requests without a valid sign-in get 401, and only the staging site is allowed. `87a49a1` is still available as the way back.

## Step 6j: hosted tests

2026-12-25, 15:21 to 15:31 UTC, on one Windows computer with real Supabase, Cloudflare, Docker and Gemini.

| Test                                                           | Item              | Seconds |
| -------------------------------------------------------------- | ----------------- | ------- |
| Refused database writes are reported                           | BUG-030           | 32.5    |
| Two first visits at the same moment open one workspace         | BUG-049           | 44.1    |
| A large document is restored                                   | BUG-029           | 130.5   |
| A member who is removed while editing is refused               | BUG-026           | 29.3    |
| A second account in the same browser sees nothing of the first | BUG-024           | 20.5    |
| Two identities, room, pairing, AI proposals and their review   | BUG-046, BUG-047  | 111.6   |
| A reduced role ends an issued runtime permission               | BUG-047           | 19.3    |
| A connection opened before the reduced role cannot write       | BUG-026           | 21.4    |
| Two runtimes and their approvals stay apart                    | TASK-061, BUG-032 | 41.4    |
| Git requests and approvals reach the right runtime             | TASK-061          | 48.8    |
| An unfinished AI answer is saved as failed, scripted answers   | BUG-048           | 46.6    |

- **AI use:** 3 runs, 9 requests, 4,554 input and 237 output tokens, at most 0.002 USD.
- **Test data:** every created account, project and workspace was deleted by its exact ID. Only the known account of gate 5 is left.
- **Temperature:** at most 75 °C.
- **An earlier start** at 15:19 UTC ended before the first test. It created nothing and made no AI request. The most likely reason is that the confirmation was not typed.

## What this changes

- **Verified on staging:** BUG-030, BUG-045, BUG-046 and BUG-047. Their acceptance was exactly these tests.
- **Still pending:** everything with a row in [gate 7](gate-7-to-10-plan.md), also BUG-029, BUG-048, BUG-049, TASK-061 and TASK-062.
- **Still open:** BUG-026, until gate 8 has measured a p95 below 300 ms.

**Not shown:** two people on two computers. Both "people" were browsers on one computer, and each opened files through a runtime. That is why [BUG-050](../bugs.md#bug-050--an-editor-does-not-see-files-that-only-other-people-have) was found only afterwards.
