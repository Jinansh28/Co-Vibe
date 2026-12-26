# Gate 10 and final report

**Result:** gate 10 passed on 2026-12-26. All gates from 0 to 10 have passed. **Recommendation: the MVP is ready for the final review and for use on staging. Production stays NO-GO**, because no production environment exists yet and nothing was tested there.

## 1. Gates

| Gate                               | Result                                                                       |
| ---------------------------------- | ---------------------------------------------------------------------------- |
| 0 to 5, preparation to one runtime | Passed, 2026-12-24                                                           |
| 6, hosted tests                    | Passed, 2026-12-25: 11 of 11, 0 skipped ([report](gate-6j-report.md))        |
| 7, two people                      | Passed, 2026-12-26. One check used two networks ([report](gate-7-report.md)) |
| 8, load                            | Passed, 2026-12-26 ([report](gate-8-report.md))                              |
| 9, rollback and return             | Passed, 2026-12-26 ([report](gate-9-report.md))                              |
| 10, cleanup                        | Passed, 2026-12-26, see below                                                |

The owner approved the gates, and ran the recorded publications, the migrations and the deletion. One exception was reported to the owner: during the night to 2026-12-26, the coding agent once typed the confirmation of a test itself. That was not repeated.

**The cleanup** removed exactly what was recorded: two test accounts, three projects, three workspaces, one stopped sandbox and the test folders on the computer. The command compared the lists before and after, and nothing else was missing. No other test account and no left-over of an automatic test was found. The owner ran it. Its report was read afterwards, and the computer and the health of staging were checked separately.

## 2. Open bugs

| Bug                                                                                           | Severity | Meaning                                                                                                 |
| --------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------- |
| [BUG-052](../bugs.md#bug-052--the-site-shows-a-connected-runtime-after-its-pairing-has-ended) | S3       | The site can say "Runtime Connected" after a lost and restored role. Access itself is right. Pair again |
| [BUG-053](../bugs.md#bug-053--a-cancelled-command-is-saved-as-failed)                         | S3       | A cancelled command is saved as `failed`. The task is saved as cancelled, and the sandbox is removed    |

Neither blocks a release. BUG-053 was checked again after gate 10: cancelling, the audit records and the protection against a second start are not affected. The [bug tracker](../bugs.md) has every other bug as fixed or verified.

## 3. Shown in the real application on staging

- Sign-in, projects, joining with a code, changing roles, removing a member, and a new code after a removal.
- Two people edit one file at the same time, also from two networks, and the text is still there after a reload.
- A person without a runtime opens shared files. A document of 142,999 bytes is complete for both.
- Terminal and programs in a sandbox, and Git through the Worker.
- The AI proposes a change, a person reviews and accepts it, and the other person sees it live.
- Every command of the AI waits for the person who started the run, and runs once.

## 4. Versions

- **Staging:** Worker and site run `f8caa8c`. The way back is `13e1d90` with the replaced secrets.
- **Repository:** later commits on `integration/bug039-bug040` change only documents. CI passed on `f8caa8c` and on every pushed commit after it up to `a5d6265`. It failed on `71e7d17`, see below.
- `main` and production were not changed when this report was written.

**The failure on `71e7d17`** was one of 1,652 tests, a check of the load test itself. The commit changed only documents. The check was meant to lose one edit, but it lost the 31st message, which sometimes is a cursor position. Nothing was lost then, and the load test rightly said so. In 40 repetitions, the lost message was an edit 34 times and a cursor position 6 times. The load test reported each lost edit, and no other. The check now always loses an edit, and still expects a failure.

**The results of gate 8 stay valid.** The way in which the load test counts and measures was not changed. In each run, it also compared the saved document with the number of edits.

## 5. Security and speed

- p95 of the permission wait was at most 210 ms with 5 people and 205 ms with 20. The limit is 300 ms. All 135,180 edits were saved.
- A removed or demoted person cannot write any more. If the database does not answer, nothing is allowed. This part was tested locally only.
- The dependency audit of the product shows 0 critical, 0 high, 7 moderate and 2 low findings.
- The secrets of the staging Worker and the passwords of the test accounts were replaced on 2026-12-26. **Correction of 2026-12-27:** the project still lists the Supabase keys `staging_worker` and `staging_tests`. It is not confirmed that the Worker uses another key, so both are to be replaced and deleted.

**Not verified:**

- A real outage of the hosted database.
- A runtime on a real Linux computer connected to staging, unsupported Docker setups, and macOS.
- TASK-061 and TASK-062 with runtimes on two real computers. Some parts of TASK-062 used small scripts in place of the runtimes.
- Speed on a slow route. Through Marseille, an edit needed 420 to 730 ms (median) to reach another person.

## 6. What only the owner can do

1. Revoke the Supabase key for the tests and the staging key of the AI provider, if no later test needs them.
2. Done on 2026-12-26: the owner approved the merge of `f367d40`, and it is on `main` as `34fece8`. A merge deploys nothing.
3. Decide about production, see the next section.

## 7. Before production

The [launch plan](../production-launch-plan.md) has the steps, the decisions and the conditions. In short:

1. **Create the environment.** No production database, manifest or secrets are recorded in this repository. The database needs backups, which the Free plan of Supabase does not have. The owner chose the Free plan on 2026-12-26, with own backups.
2. **Change the storage of the rooms.** The owner chose SQLite on 2026-12-26. `apps/api/wrangler.toml` asks for key-value storage. Staging uses SQLite. Cloudflare [no longer lets every account create key-value storage](architecture.md), so the first production deployment may fail as configured. If the Worker was never deployed, SQLite is the simple choice and equals what was tested. This changes production configuration and needs the owner's approval.
3. **Check a large document there** (BUG-029), if the storage is not SQLite.
4. **Publish in order:** migrations, Worker, site, runtimes. Then repeat a short check of sign-in, editing by two people and the way back.

Ownership transfer, leaving a project and invitations by email come after the MVP, as the owner decided.
