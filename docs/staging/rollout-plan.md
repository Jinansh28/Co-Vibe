# Staging rollout and acceptance plan

**Status:** 2026-12-24. **Gates [0](gate-0-report.md), [1](gate-1-report.md), [2](gate-2-report.md), [3](gate-3-report.md), [4](gate-4-report.md) and [5](gate-5-report.md) were approved, run and passed. For [gate 6](gate-6-plan.md), the defect of the tests ([BUG-045](../bugs.md#bug-045--the-hosted-tests-cannot-reach-the-local-runtime)) was corrected first, in a commit with the same product ([step 6b](gate-6b-report.md)). The hosted tests were approved and run, and **gate 6 did not pass**: 5 of 9 passed, see the [report](gate-6-report.md). [BUG-046](../bugs.md#bug-046--a-computer-with-a-slightly-slow-clock-cannot-pair) is fixed in a new candidate, and [staging runs it](gate-6d-report.md). The tests were [repeated](gate-6e-report.md): every pairing worked, 6 of 9 passed, 1 failed because of the test itself ([BUG-047](../bugs.md#bug-047--a-hosted-test-expects-the-former-answer-to-a-repeated-approval)), and 2 did not run. **Gate 6 still has not passed.** No later gate has been approved or run.** Each gate needs the owner's approval when it is reached. Approval of one gate is not approval of the next. Production stays NO-GO, also if every gate passes.

**Gate 6 passed on 2026-12-25** with `d6a74e7`, 11 of 11 hosted tests, see the [report](gate-6j-report.md). The status above is older.

**Candidate:** `f8caa8cf99c5d512ca1d809d2e308521cf5a7c5d` on `integration/bug039-bug040` ([pull request 2](https://github.com/Jinansh28/Co-Vibe/pull/2)). Staging runs it since 2026-12-26. Compared with `13e1d90`, it adds the fixes for [BUG-054](../bugs.md#bug-054--a-person-who-is-alone-in-a-room-is-reconnected-about-every-33-seconds) in the Worker and [BUG-055](../bugs.md#bug-055--the-runtime-of-a-removed-member-stops-without-saying-why) in the runtime. No migration, dependency or site change. The way back is `13e1d90`, and only its version with the replaced secrets. Older versions hold secrets that are no longer valid.

**Staging now:** the Worker and the site run `f8caa8c` since 2026-12-26. Gates [8](gate-8-report.md) and [9](gate-9-report.md) passed with `13e1d90`. The database has migrations 001 to 012.

## What changes on staging

| Part      | Change                                                                                                                       | Can it be undone?                                                  |
| --------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Database  | Migration 011 adds states and nullable columns. Migration 012 adds the table `agent_operations`, its triggers and its grants | No down migration. The running Worker keeps working with both      |
| Worker    | All fixes since `78d75a7`                                                                                                    | Yes. The Durable Object classes and their storage tag are the same |
| Site      | New build, with headers that forbid frames on other sites                                                                    | Yes, by deploying the older commit                                 |
| Runtimes  | Must be updated right after the Worker. The new Worker refuses older ones with 426                                           | Yes                                                                |
| CI, plans | Nothing. No secret is added to GitHub, and the staging workflow is not used                                                  | –                                                                  |

## Gates

The owner runs every command that needs a key, and types the confirmation. No key belongs in the chat, in a file of the repository or in a command argument.

| Gate | What happens                                                                                              | Changes something remote? | Passes when                                                                                      |
| ---- | --------------------------------------------------------------------------------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------ |
| 0 ✓  | Preparation, see below                                                                                    | No                        | Every item is done                                                                               |
| 1 ✓  | `staging:check`, `staging:worker:plan`, `staging:db:plan`                                                 | No                        | The target is right, and exactly 011 and 012 are pending                                         |
| 2 ✓  | `staging:db:migrate`                                                                                      | **Yes**                   | The final check passes, nothing is pending, and the Worker that is running still reports `ok`    |
| 3 ✓  | `staging:worker:deploy`                                                                                   | **Yes**                   | Health reports `staging`, `ok` and the candidate commit                                          |
| 4 ✓  | `staging:web:build`, `staging:web:deploy`                                                                 | **Yes**                   | The published build record is the candidate, and the site sends its new headers                  |
| 5 ✓  | Remove old `covibe-sandbox-…` containers, create one test account, then `staging:runtime` and one pairing | Pairs one computer        | The runtime is shown as connected                                                                |
| 6 ✓  | New candidate for BUG-045 ✓, gates 3 and 4 again for it ✓, then `staging:test`, all 11 hosted tests       | **Yes**, test data        | 11 of 11 pass, none is skipped, and cleanup leaves nothing                                       |
| 7    | The checks by hand below, with two people on two computers                                                | **Yes**, test data        | Every row has recorded evidence                                                                  |
| 8 ✓  | BUG-026 latency: a probe with 20 people, then six runs                                                    | **Yes**, test data        | p95 is below 300 ms in each of the six runs                                                      |
| 9 ✓  | Recovery drill: roll the Worker back while two people edit, then forward again                            | **Yes**                   | Everyone reconnects, and no text is lost after rolling forward                                   |
| 10   | `staging:test:leftovers`, exact cleanup if needed, and the report                                         | Only the cleanup          | No test account, project or workspace is left, and the report names commit, results and approver |

### Gate 0: preparation

- [x] Linux CI is green on the candidate commit. It includes a migration rehearsal and all Docker tests.
- [x] The candidate is checked out in a clean folder, and `pnpm build` passed there.
- [x] A staging-only key for the AI provider exists, with a spending limit. `staging:test` stops without it.
- [x] A new, empty workspace folder and the staging runtime file exist outside the repository. The file names a free local model.
- [x] Docker runs on the test computer and has `node:22-bookworm-slim`. The report records its digest.
- [x] The Supabase project is not paused.
- [x] The Cloudflare token has not expired. It is valid until 2027-03-23, read in gate 1.
- [ ] `staging:test:leftovers` shows nothing.
- [x] A second computer on another network is available for gate 7. A Linux computer is no longer needed for BUG-043.

## What proves each item

"Hosted test" means part of `staging:test`. "By hand" belongs to gate 7 and needs a written record: date, commit, steps and result, without tokens, addresses or test data.

| Item     | Hosted test                                                         | Still by hand or missing                                                                                                                                                                       |
| -------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| BUG-026  | `hosted-member-removal`, and the role change in `hosted-release`    | The other rows of the [security checklist](security-checklist.md#bug-026-on-the-deployed-worker), and gate 8                                                                                   |
| BUG-029  | `hosted-large-documents`, on SQLite storage                         | Close and reopen a large document. **Production uses key-value storage and needs its own check**                                                                                               |
| BUG-030  | `hosted-failed-writes`                                              | –                                                                                                                                                                                              |
| BUG-036  | None                                                                | Read the headers, and try to show the site in a frame on another address                                                                                                                       |
| BUG-037  | None                                                                | Finish an agent task in a real browser, reload, and compare the saved status                                                                                                                   |
| BUG-038  | None                                                                | Close a connection and see the answer. Cloudflare may answer by itself, so record who did                                                                                                      |
| BUG-039  | None                                                                | Repeat the attack in a disposable project with the staging runtime. Use the harmless marker file of the bug report                                                                             |
| BUG-040  | None                                                                | Disconnect the network of the runtime for 2 minutes. It must reconnect alone. A removed member's runtime must stop trying                                                                      |
| BUG-041  | None                                                                | Stop a command that started child processes, and look for them in the sandbox                                                                                                                  |
| BUG-042  | None                                                                | Ask for `npm run __proto__`. No approval may be offered, and nothing may run                                                                                                                   |
| BUG-043  | None                                                                | On Linux: create, edit and delete a file in the terminal, and compare its owner. Start the runtime with `sudo`: it refuses                                                                     |
| BUG-044  | None                                                                | Let an approved command pass its time limit. It must be saved as `stopped`, not as `failed`. Pause the sandbox and stop a terminal command: the terminal must say that it may still be running |
| TASK-061 | `hosted-runtimes`, 2 tests                                          | One person reloads the site several times during a Git request                                                                                                                                 |
| TASK-062 | The review decisions in `hosted-release`, without command approvals | The approval checks below. Consider a hosted test for them later                                                                                                                               |

### Approval checks for TASK-062

1. A command waits. It does not run before the decision, and the card shows the exact command, folder and script.
2. **Deny** and an expired question each run nothing.
3. **Approve** runs it once. Reloading the site or pressing twice does not run it again.
4. A file that changes after the question does not reach the approved copy.
5. The second member, a viewer and the same person's other computer cannot decide.
6. A person who loses the editor role while a question waits can no longer approve.
7. Cancelling the task removes the sandbox. The database shows the end state and one audit row for each step.
8. The runtime is stopped during a command. The result is `unknown`, and the command is not repeated.
9. An older runtime is refused with a message that asks for an update.

## Before gate 8

Gate 8 [passed](gate-8-report.md) on 2026-12-26. `staging:load` exists since `7ef3b5c`. It leaves the live collaboration code alone, see the [design](load-test-design.md#12-what-is-built). It refuses a Worker from another commit, so the deployed candidate must contain it. The [plan for gates 7 to 10](gate-7-to-10-plan.md) has every step.

The probe comes first, because Cloudflare may count all queries of a busy room as one request. If it does, the room closes its connections under load, and the queue needs a change before any measurement.

## When to stop

Stop, change nothing more, and tell the owner if:

- a target, project reference, account or commit is not the expected one;
- `staging:db:plan` lists anything as pending. Since gate 2, nothing is;
- health is not `ok` after two minutes;
- a user sees another user's data, or a command runs without approval. Then also roll the Worker back;
- a secret appears in a log or report. Revoke it first;
- cleanup leaves anything that its journal does not name.

A failed test is recorded as failed. It is not repeated until it passes. Find the cause first.

## Rollback

| Part     | How                                                                                                     | Know before                                                                                                                                                                                                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Worker   | First to `84cfa9f`, see the [step 6d report](gate-6d-report.md#way-back). `78d75a7` is the older choice | `84cfa9f` has the same Worker source. With `78d75a7`, BUG-026 stays enforced, but the fixes since then are gone. That Worker does not know documents saved in parts, so a document above 120,000 bytes shows an older state or nothing. The parts stay saved, and rolling forward merges them |
| Site     | Publish the older deployment again, see the [gate 4 plan](gate-4-plan.md#rollback)                      | Only the site of `78d75a7` can be framed again                                                                                                                                                                                                                                                |
| Database | Leave 011 and 012 in place, or correct them with a new migration                                        | The older Worker ignores what they add                                                                                                                                                                                                                                                        |
| Runtime  | Start the older version, only together with the older Worker                                            | **It runs agent commands without asking, and has BUG-039.** Prefer to keep the new runtime stopped                                                                                                                                                                                            |

## Decisions for the owner

| #   | Question                                            | Recommendation                                                                             |
| --- | --------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| 1   | Deploy the branch, or merge it into `main` first?   | The branch, from the owner's computer. Merge after gate 7, so `main` gets only tested code |
| 2   | Approve gates one by one, or 1 to 6 together?       | One by one for 2, 3 and 4. They change staging                                             |
| 3   | Build the latency measurement now, or after gate 7? | After gate 7. A functional problem would make the measurement worthless                    |
| 4   | Cloudflare Paid, from $5 for the month, for gate 8? | Decide after the probe. The 5-person runs fit in Free                                      |

**After all gates:** the items above can become "verified on staging". Production still needs its own manifest, the key-value check for BUG-029, and the rest of the [release report](../release-readiness-task13.md).
