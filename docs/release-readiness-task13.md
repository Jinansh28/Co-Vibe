# Co-Vibe Task 13 release-readiness report

**Newer decision, 2026-12-27:** the blockers below were resolved and accepted on staging, and the owner opened a free public beta. See the [launch plan](production-launch-plan.md). The rest of this report is the state of 2026-12-22.

**Date:** 2026-12-22

**Recommendation:** **NO-GO for production release** while active-room membership revocation (BUG-026), the Worker/runtime bridge, durable review outcome reconciliation, remaining dependency advisory and deployed staging acceptance are unresolved.

## 1. Verification environment

- Windows development machine, production web bundle served locally and Chromium Playwright browser sessions with independent browser contexts.
- Actual hosted Supabase development Auth and PostgreSQL, local Cloudflare Wrangler Worker and local Durable Objects. No deployed staging Worker URL or dedicated staged account credentials were configured. The staging verification command stopped on the missing `STAGING_API_URL`.
- Local Node runtime, Docker Desktop Linux engine 29.7.2, and the existing `co-vibe-sandbox:latest` image. A disposable PostgreSQL 17 container tested schema provisioning independently.
- Actual Gemini provider, actual local Ollama `qwen3.5:4b`, and a deterministic provider only for the separately identified browser regression scenario.
- Hosted test users and projects were uniquely named disposable fixtures. The checks queried only exact fixture identifiers. Fixture identities were deleted and project deletion was confirmed. No production account data or credential values were included in this report.

## 2. Integration acceptance

| Integration                                  | Result and evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hosted authentication and BUG-024            | **Passed.** Distinct A/B users authenticated against hosted Supabase in the same browser document. A's real project and join code were cached, removed at logout, and absent from both DOM and browser storage throughout B's forced HTTP 503 project-list failure. A mutation observer reported zero exposure events. Retry restored B's own list, and A signed back in and retrieved its own projects. The Worker returned 403 for B's access to A's private project. |
| Hosted database access                       | **Passed.** Direct Supabase REST queries for an exact A fixture project returned zero rows for both B and an anonymous request, including the join code. The service-role query confirmed persistence.                                                                                                                                                                                                                                                                  |
| Collaboration                                | **Passed with a local Worker.** Two independent contexts signed in with separate hosted accounts, joined the same actual project, synchronized bidirectional Yjs edits, showed remote cursor presence, disconnected/reconnected, removed disconnected participants and denied B access to A's private project. A newly connected viewer was read-only.                                                                                                                  |
| Active collaboration role revocation         | **Failed.** An existing editor socket delivered a document update to A after B was downgraded. A newly opened viewer socket could not write. BUG-026 tracks this active-socket defect.                                                                                                                                                                                                                                                                                  |
| Local runtime connection                     | **Passed.** Genuine Worker challenge, signed runtime proof, scoped local grant and outbound runtime registration were exercised. Missing and mismatched local grants were denied. An actual Docker command used a real paired grant, and an allowlist violation returned 403.                                                                                                                                                                                           |
| Runtime grant revocation                     | **Passed after remediation.** B's existing local grant returned 403 after a real hosted membership downgrade. Replay returned 401, B's Worker runtime registration returned 403 and A retained access.                                                                                                                                                                                                                                                                  |
| Worker cross-request runtime RPC             | **Failed.** An authorized Git status request returned 503 while the runtime registration was connected. This reconfirms TASK-061. The test now treats 503 as a failed acceptance assertion.                                                                                                                                                                                                                                                                             |
| Local terminal                               | **Passed in the local regression harness.** Actual Docker streams, multiple terminal sessions, stdin, tests and problems, and process preservation during runtime UI disconnect/reconnect were exercised. The pairing grants in this browser regression are controlled fixtures.                                                                                                                                                                                        |
| Actual AI model and tools                    | Gemini generated a real response, called `read_file` and `write_file`, and produced pending proposals without modifying the original file prior to approval. An invalid model produced HTTP 404 and a retry against the configured model succeeded. One later run stopped after a read tool. The release test permits up to three attempts and reports incomplete tool sequences. The final hosted run completed the requested tools and review decisions.              |
| Actual AI shell tool                         | **Passed.** Gemini called the real runtime `run_command` tool with the fixture request `node --version`. It reported the actual Node 22 version from Docker, and no isolated agent container remained after the run. The authorization callback for this separate synthetic fixture was controlled.                                                                                                                                                                     |
| Actual vision inference                      | **Passed.** Gemini correctly identified red on the left and blue on the right of a synthetic PNG sent to Co-Vibe's actual runtime agent endpoint. The runtime returned HTTP 200, emitted visual-context progress and reported the correct colors in its final response. This was separate from the browser snapshot attachment regression.                                                                                                                              |
| Ollama integration                           | A genuine local model response contained tool-call arguments as an object and `done_reason: stop`. The first probe timed out and a retry returned HTTP 200 after 117 seconds. The adapter now normalizes tool arguments and marks nonempty tool calls for execution. Automated regression covers the observed shape. A complete real Ollama change-review operation remains unverified.                                                                                 |
| Changeset review with two authorized clients | Direct runtime GET returned the same pending proposal to both real paired accounts. Rejection removed availability without modifying the file. Approval wrote the expected file, and a second approval returned 404. A further proposal conflicted after a human edit; HTTP 409 preserved the actual human-edited file. Durable cross-client decision-status synchronization remains incomplete (TASK-062), even though runtime state is authoritative.                 |
| Docker                                       | All three previously skipped live tests executed and passed in an isolated run. They verified separate stdout/stderr, timeout/process-tree cleanup (1218 ms in the final isolated run), and non-root/no-network/capability-drop/no-Docker-socket configuration.                                                                                                                                                                                                         |
| Fresh database provisioning                  | **Passed.** The complete migration SQL ran in a disposable real PostgreSQL 17 instance. All 15 application tables had RLS enabled. The fixture project count was 0 as `anon`, 0 as `authenticated`, and 1 as the service role. The migration is prepared in the repository; the hosted schema was not modified.                                                                                                                                                         |

## 3. Security findings and changes

| Finding                                                                                                                        | Remediation                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| An editor's previously issued 24-hour runtime grant remained usable after downgrade to viewer; live reproduction returned 200. | Bound Worker grants to the pairing account and made protected runtime HTTP operations revalidate current write membership. Invalidated revoked local grants, blocked new operations with 503 when authorization is unavailable, and rechecked the outbound WebSocket on registration and heartbeat. The Worker and runtime must be released together and paired again. Hosted retest confirmed 403, replay 401 and continued A access. |
| An existing editor WebSocket can write after the account becomes a viewer (BUG-026).                                           | **Open.** The room serializes only the role at upgrade; it has no account-bound membership revocation mechanism for active sockets. The live regression fails on this behavior. A coordinated authorization design is required for both incoming changes and recipients without exceeding the collaboration latency target.                                                                                                            |
| Project invitation code in non-owner API responses.                                                                            | Omitted it from non-owner listing, detail and join responses. The owner can still retrieve and copy their code.                                                                                                                                                                                                                                                                                                                        |
| Model-accessible protected workspace paths, dangling symlink escape and recognized secret content.                             | Protected common credential and Git-metadata paths, checked canonical paths and dangling links, removed protected files from automatic model context, redacted recognized credentials/private-key blocks and tool outputs, and blocked known sensitive review content.                                                                                                                                                                 |
| Agent shell operations against original non-Git workspace and client-derived worktree naming.                                  | Required isolated Git worktrees for model commands/tests, rejected execution against snapshots containing protected paths or recognized credentials, generated internal isolation identifiers, and removed disposable agent containers after execution. File proposals in non-Git workspaces remain available for human review.                                                                                                        |
| RLS was absent from the versioned schema setup.                                                                                | Added migration 009 and updated the consolidated schema. The configured hosted database already denied the tested direct client project access.                                                                                                                                                                                                                                                                                        |
| Critical/high production dependency findings.                                                                                  | Pinned compatible corrected `cross-spawn` 7.1.1, `@grpc/grpc-js` 1.14.5 and `dompurify` 3.5.0, installed the resolved lockfile, rebuilt and reran the production audit. Critical findings fell from 1 to 0, high from 5 to 1, moderate from 10 to 7, low from 8 to 1.                                                                                                                                                                  |

The remaining high production advisory is [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) for Zod (installed 3.25.76, patched at 4.6.6). The v4 transition affects validation contracts and the agent tool-schema conversion. It remains a release prerequisite. A production exploit was not demonstrated. The review also inspected session handling, project membership, runtime request scopes, WebSocket authorization, changeset conflict handling, the opaque-origin sandboxed HTML preview and sensitive output logging. Pattern-based redaction cannot recognize every arbitrary secret or private item inside a user-supplied file/image.

**Update, 2026-12-24.** Resolved on `integration/bug039-bug040`, not deployed. Zod is now 4.6.7. The advisory names every version below 4.6.6 as affected. A new `pnpm audit --prod` reports 0 critical, 0 high, 7 moderate and 2 low findings, and none for Zod. The upgrade alone was not enough: Zod stops early only at a list with a maximum, so every list in the request schemas now has one. See [testing.md](testing.md#zod-467-upgrade--2026-12-24).

## 4. Regression and test accounting

| Command or check                                                         | Actual final result                                                                                                                                                                                                               |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm test --maxWorkers=2 --minWorkers=1`                                | Exit 0. All 87 files passed; 594 tests passed and 2 live Docker tests explicitly skipped due to the concurrent environment.                                                                                                       |
| Isolated runtime Docker/ProcessManager suites (`--maxWorkers=1`)         | Exit 0. All 17 tests passed, including all three actual live Docker cases. The skipped cases from the broad suite were executed here. All 596 distinct workspace tests therefore passed across the final broad and isolated runs. |
| Full Chromium E2E and additional active-room probe                       | 12 passed, 2 failed, 1 skipped across 15 distinct cases. Failures were the real Worker/runtime bridge and stale editor socket.                                                                                                    |
| `pnpm typecheck` and `pnpm exec tsc --noEmit -p tests/e2e/tsconfig.json` | Exit 0.                                                                                                                                                                                                                           |
| `pnpm lint`, `pnpm format:check`, `git diff --check`                     | Exit 0.                                                                                                                                                                                                                           |
| `pnpm build`                                                             | Exit 0 for all workspace packages and applications.                                                                                                                                                                               |
| `pnpm audit --prod --json`                                               | Findings remain: 0 critical, 1 high, 7 moderate and 1 low. Audit is non-green.                                                                                                                                                    |
| `pnpm verify:staging`                                                    | Exit 1 before any requests, missing `STAGING_API_URL`.                                                                                                                                                                            |

- Browser E2E: 12 passed, 1 failed and 1 skipped in the final full Playwright run (14 cases). The failure was the real runtime-bridge HTTP 503. The legacy staged lifecycle skipped because dedicated staged credentials were absent. The additional targeted active-room revocation test failed, for an aggregate of 12 passes, 2 failures and 1 skip across 15 distinct browser/room cases. An earlier broad run had a Docker setup timeout. The subsequent serial run executed all live Docker cases but caught an old BUG-018 controlled grant fixture missing the new membership callback. The fixture was corrected and its two focused regressions passed. Live cases now use explicit Vitest skip accounting when the Docker environment is unavailable. No React `act()` warnings were observed in the final full run.
- Full production build (`pnpm build`) completed for all workspace packages and applications, including the production web bundle (Vite transformed 1,467 modules).
- Runtime vision inference, provider failure/retry, hosted acceptance and disposable PostgreSQL verification used actual integrations as described above.
- `pnpm verify:staging` failed before requests because `STAGING_API_URL` was not configured. This is an environment prerequisite, and deployed staging acceptance is outstanding.

## 5. Modified files and regression coverage

- API project, runtime pairing and runtime WebSocket routes with the associated API tests. Runtime local grant management, pairing server, Docker cleanup and runtime permission/agent tests. The signed credential schema is in `packages/protocol/src/runtime.ts`.
- Model context, filesystem tools, tool registry, repair and Ollama provider in `packages/agent`, and canonical path checking and secret redaction in `packages/security`. Focused tests cover these security and provider behaviors.
- Migration `infrastructure/db/migrations/009_enable_row_level_security.sql`, consolidated migration SQL, migration tests and the production dependency lockfile/overrides.
- The hosted acceptance spec, updated local runtime browser fixtures, legacy staged two-account prerequisites and the older BUG-018 security fixture now cover the account-bound grant, real pairing, actual providers, shared review, cache isolation and the unresolved room-revocation defect.
- `docs/architecture.md`, `docs/trd.md`, `docs/bugs.md` and `docs/task.md` record the actual behavior and release blockers.

## 6. Remaining limitations and release blockers

1. BUG-026. Establish an authoritative active-room membership revocation contract. The current role snapshot has no user identity or revocation mechanism. Fresh database checks for every Yjs frame and broadcast recipient would materially alter the documented p95 collaboration latency and database load, so the authorization strategy requires an approved architecture decision. The regression must deny stale editors and prevent removed members from receiving subsequent data.
2. TASK-061. Select the approved Worker/Durable Object connection ownership architecture and demonstrate real cross-request runtime RPC, including Git and changeset operations, without HTTP 503.
3. TASK-062. Reconcile direct runtime decisions with durable Worker review records, ensure simultaneous review clients see confirmed decisions, and verify restart/retry behavior. The direct runtime pending map is ephemeral.
4. Done on the integration branch: Zod is upgraded and the production audit has no critical or high finding. Triage remaining moderate and low findings.
5. Deploy the coordinated Worker/runtime credentials change and migration to an authorized staging environment, then run the real two-account suite and staging checks. The new local grant revalidation intentionally denies new runtime operations during Worker authorization outages. Previously started processes follow existing process lifetime/cancellation behavior.
6. Full hosted registration confirmation, password-reset email delivery, actual deployed browser/WebSocket/runtime paths, and physical mobile devices remain unverified. The local browser auth and recovery component behavior has separate automated coverage.

## 7. Reproduce the release checks

**Superseded by section 10.** During Task 13, the opt-in `tests/e2e/hosted-release.spec.ts` expected `COVIBE_HOSTED_RELEASE=1`, `TASK13_SUPABASE_URL`, `TASK13_SUPABASE_SERVICE_ROLE_KEY`, `TASK13_SUPABASE_ANON_KEY`, `TASK13_API_URL`, `TASK13_GEMINI_API_KEY`, `TASK13_GEMINI_MODEL` and `E2E_BASE_URL` scoped to an authorized development or staging environment. The test creates disposable identities and projects and checks cleanup. `COVIBE_LIVE_TERMINAL=1` and `COVIBE_LIVE_AGENT=1` enable the real local Docker and deterministic-model browser regression cases. The legacy staged lifecycle requires two explicitly distinct dedicated account credentials and skips when they are absent.

On Windows, this run selected `DOCKER_HOST=npipe:////./pipe/dockerDesktopLinuxEngine` and `SANDBOX_DOCKER_IMAGE=co-vibe-sandbox:latest` for actual Docker verification.

## 8. Addendum — TASK-063, 2026-12-23

BUG-027 (outages reported as denials) and BUG-028 (workspace ID spelling) are fixed locally. BUG-029 (room documents above the hosted storage limit) is fixed locally: they are saved in parts. None has been verified on a deployed Worker. The blockers in section 6 are unchanged and the recommendation remains **NO-GO**.

## 9. Addendum — TASK-064, 2026-12-23

BUG-026 is implemented. The unchanged hosted regression passes against the hosted development Supabase project with a local Worker. Against a local stand-in it also passes, and fails on the previous commit. No deployed Worker has been tested, and authorization overhead has not been measured in staging. BUG-026 therefore remains a blocker and the recommendation remains **NO-GO**.

## 10. Addendum — TASK-065, 2026-12-23

An isolated staging environment exists since 2026-12-23, with the Worker and site deployed from commit `78d75a7`. No hosted test has run there. No blocker in section 6 is closed.

Hosted tests no longer read `TASK13_*` names. They start only with `pnpm staging:test` and use only the project in `config/staging.manifest.json`, so they can no longer run against the development project. The recommendation remains **NO-GO**.

## 11. Addendum — TASK-067, 2026-12-23

Hosted tests now exist for member removal, large documents, failed writes and two runtimes. They have only been rehearsed locally. A measurement design for the 300 ms target is ready for review.

BUG-030 is recorded with evidence and blocks release: the Worker can report that agent history or a branch name was saved when it was not. BUG-037 stops the website from saving an agent task's status. Three of the nine hosted tests are expected to fail until BUG-030 and TASK-061 are fixed. The recommendation remains **NO-GO**.

## 12. Addendum — TASK-068, 2026-12-23

BUG-030 is fixed and tested locally: a failed write is no longer reported as saved, and repeating a request does not save or apply anything twice. It still blocks release until the hosted failed-writes test passes on a deployed Worker. Two hosted tests are still expected to fail because of TASK-061. The recommendation remains **NO-GO**.

## 13. Addendum — TASK-061, 2026-12-23

The Worker-to-runtime bridge works in the local Workers engine with real runtime processes. Git and changeset requests reach the runtime from any later request, and a lost connection is reported as an unknown outcome instead of a false "offline". TASK-061 still blocks release until `hosted-runtimes.spec.ts` and the hosted pairing test pass on a deployed Worker. The recommendation remains **NO-GO**.

## 14. Addendum — TASK-062, 2026-12-23

Review decisions, the results of runs and cancellations are now saved before they are shown as fact, and they survive restarts of the Worker, the runtime and the browser. This works locally with real runtime processes and a fake database. Migration 011 ran only on a throwaway PostgreSQL.

TASK-062 still blocks release for two reasons: approval before sensitive tools is not built, and nothing was checked on a deployed Worker. The recommendation remains **NO-GO**.

## 15. Addendum — BUG-039, 2026-12-23

Code in the sandbox could run programs on the host through Git. This was a critical defect that no earlier report contained. It was reproduced in real Docker, and the fix was checked there on Windows. It is not released or checked on Linux, so it is also a release blocker. Approval before sensitive tools is still not built. The recommendation remains **NO-GO**.

## 16. Addendum — BUG-026 and BUG-037, 2026-12-24

BUG-037 is fixed locally: the website can save the status of an agent task, and only the person who started a run can report about it. It is not verified on staging. A second audit of BUG-026 found no remaining path with an outdated role, and added tests. BUG-026 stays open until staging shows the p95 below 300 ms and passes the acceptance tests. The recommendation remains **NO-GO**.

## 17. Addendum — TASK-062 part 3, 2026-12-24

The agent now asks before it runs a command or a test. The person who started the run approves one exact operation, and the runtime runs it once, on a read-only copy in a new sandbox. This is built and tested locally. It needs migrations 011 and 012, a new Worker, a new website and new runtimes, and no hosted test for it exists yet. TASK-062 still blocks release until staging shows it. The recommendation remains **NO-GO**. BUG-041, found by its live tests, is also fixed locally. [The combined local regression](testing.md#combined-regression--2026-12-24) passes. It changes nothing about the open blockers: staging evidence for BUG-026, TASK-061, TASK-062, BUG-039 and BUG-040, and the Zod advisory.

## 18. Addendum — fixes and Linux CI, 2026-12-24

BUG-029, BUG-036, BUG-038, BUG-042 and BUG-043 are fixed, and Zod is upgraded. The complete CI job passed on Linux at `996cf43` with 1,500 tests and 1 skipped, for the first time with real Docker. None of this is staging evidence. A [staging rollout and acceptance plan](staging/rollout-plan.md) waits for the owner's approval. The recommendation remains **NO-GO**.

## 19. Addendum — staging database, 2026-12-24

BUG-044 is also fixed locally, and `31c2316` is the commit to test on staging. Its CI run passed with 1,518 tests and 1 skipped. Gates 0 to 2 of the [rollout plan](staging/rollout-plan.md) passed. Migrations 011 and 012 are applied to the staging database, after a backup that was restored and compared, see the [gate 2 report](staging/gate-2-report.md). The Worker and the site on staging are still the old ones, and no staging runtime has ever been started, so this is no evidence for any fix. BUG-026 stays open. The recommendation remains **NO-GO**.

## 20. Addendum — staging Worker and site, 2026-12-24

Gate 3 passed: the staging Worker runs `31c2316`, reaches the migrated database and refuses requests without a sign-in, see the [report](staging/gate-3-report.md). Gate 4 passed too: the site is the same commit, equal to the tested build, and forbids frames, see the [report](staging/gate-4-report.md). Nobody has signed in there, and no hosted test has run. No fix is verified on staging, and BUG-026 stays open. The recommendation remains **NO-GO**.

## 21. Addendum — first runtime on staging, 2026-12-24

Gate 5 passed: one person signed in on staging and paired one computer. Files, a command in the sandbox and a Git request through the Worker worked, and the connection stayed open for more than three minutes, see the [report](staging/gate-5-report.md). The hosted tests had a defect of their own (BUG-045), which is corrected locally. They have not run. Since then the staging Worker and site run `84cfa9f`, the commit of the corrected tests with the same product, see the [report](staging/gate-6b-report.md). No fix is verified on staging, and BUG-026 stays open. The recommendation remains **NO-GO**.

## 22. Addendum — hosted tests, 2026-12-24

The hosted tests ran for the first time: 5 of 9 passed, 4 failed while pairing a runtime, see the [report](staging/gate-6-report.md). A removed member and a member with a reduced role could no longer write, refused database writes were reported, and a large document was restored. The failures very likely come from [BUG-046](bugs.md#bug-046--a-computer-with-a-slightly-slow-clock-cannot-pair), a new defect that also affects real users. It is fixed since then, and staging runs the fix (`000f2e7`, see the [report](staging/gate-6d-report.md)), and the tests ran [again](staging/gate-6e-report.md). Every pairing worked and 6 of 9 tests passed, among them the acceptance test of TASK-061. One failed because of an outdated line in the test (BUG-047, corrected since, not repeated on staging), and 2 did not run. Gate 6 did not pass, no bug changes its status, and BUG-026 still has no p95. The recommendation remains **NO-GO**.

## Update, 2026-12-25

**The recommendation remains NO-GO.** Nothing was deployed, and nothing hosted ran.

- BUG-048 was found and fixed locally: an unfinished answer of the AI was reported as a completed task.
- The load test for BUG-026 is built and tested locally. The bug stays open until gates 6 to 8 pass.
- BUG-049 was found and fixed locally: two people who open a new project at the same moment could work in separate workspaces. The first fix left a small gap. The complete one is `d6a74e7`: the database accepts only one first workspace per project, without a migration. Staging runs the first fix since [step 6g](staging/gate-6g-report.md), and no hosted test ran there since.
- Five older bugs got the regression tests that they lacked. Every bug now has its [criterion and tests](bug-traceability.md).
- Gates 7 to 10 have a [plan](staging/gate-7-to-10-plan.md). Gate 7 needs a second person and a Linux computer.
- The dependency audit of the product shows 0 critical, 0 high, 7 moderate and 2 low findings. The moderate finding about skipped sign-in checks in Hono does not apply to the present routes: every protected route answered 401 for each unusual spelling. Updating Hono within version 4 is still recommended.
- Not verified: macOS, Docker without root rights on a real Linux computer, and two people on two computers.

## Update after gate 6, 2026-12-25

**The recommendation remains NO-GO.** All 11 hosted tests passed on staging with `d6a74e7`, see the [report](staging/gate-6j-report.md). BUG-030, 045, 046 and 047 are verified there. Still due: gate 7 with two people, gate 8 with the speed of BUG-026, gates 9 and 10, and [BUG-050](bugs.md#bug-050--an-editor-does-not-see-files-that-only-other-people-have), which was found afterwards and is fixed locally only.

## Update after gate 8, 2026-12-26

**The recommendation remains NO-GO.** Staging ran `13e1d90`. [Gate 7](staging/gate-7-report.md) passed as far as one Windows computer can show, and [gate 8](staging/gate-8-report.md) passed: the permission wait is below 300 ms at p95 with 5 and with 20 people. The open parts of gate 7, among them the approval of commands, passed later with `f8caa8c`. Still due: two computers in different networks, and gate 10. The owner accepted the Linux results of CI for BUG-043. A Linux runtime connected to staging was not verified. Later that day the owner replaced the secrets of the staging Worker and published `f8caa8c`. BUG-054 and BUG-055 are verified with it. [Gate 9](staging/gate-9-report.md) passed: staging went back one version and returned while two people typed, and no text was lost.

## Update after gate 7, 2026-12-26

**The recommendation remains NO-GO.** [Gate 7](staging/gate-7-report.md) passed. The last check used two computers in two networks. BUG-026, BUG-038, TASK-061 and TASK-062 are verified on staging with `f8caa8c`. Gates 0 to 9 have passed. [Gate 10](staging/gate-10-report.md) passed later that day, and its report is the final one. Production has no environment yet, and that is why it stays NO-GO. Not verified: a real outage of the hosted database, a Linux runtime connected to staging, and macOS.

## Update before the next staging version, 2026-12-27

**The recommendation is NO-GO for updating production** with the fixes BUG-052, BUG-053 and BUG-058 to BUG-097. Production is unchanged.

- Staging runs `2ca7be2` since 2026-12-28. Gate 6 passed with it, 12 of 12 tests ([report](staging/gate-6m-report.md)). Of the 37 fixes of 2026-12-27, 19 are verified on staging, see the [table](staging/fix-verification-2026-12-27.md).
- BUG-093 to BUG-097 are fixed and pass in Linux CI. They are on staging. Only the speed of BUG-093 is verified there.
- Gate 8 passed on 2026-12-28 with 5 and 20 people. With 20 people, the first attempt did not pass and the second did, without a change of the app ([report](staging/gate-8b-report.md)). **Risk:** the delays of the first attempt have no proven cause and can return.
- Two bugs were found by hand on staging: BUG-098 (S4) and BUG-099 (S2, also in production). Both are fixed in `2ca7be2` and verified on staging by the owner.
- Gate 7 passed with two people ([checklist](staging/gate-7-and-9-checklist.md)), and gate 9 with two simulated people on one computer ([report](staging/gate-9b-report.md)), both on 2026-12-29.
- Gate 10 passed on 2026-12-29. The owner keeps the test keys for later tests. The [final report](staging/gate-10b-report.md) has the conditions for production.

## Update before the production update, 2026-12-29

**The recommendation remains NO-GO.** Production runs `a949efd` and staging `2ca7be2`, both healthy. Nothing was published.

- Two bugs were fixed since: BUG-084, second part (S2), and BUG-101 (S3). Two texts are wrong and stay open: BUG-100 and BUG-102 (S4).
- Still due on staging with the new version: the hosted tests, the way back to `a949efd` and forward again, and the load test with 20 people. See the [final report](staging/gate-10b-report.md#7-after-this-report-2026-12-29) and the [update checklist](production-update-checklist.md).

**Later that day:** gate 6 (14 of 14) and the way back to `a949efd` passed on staging with `d13484f`. The repeated load test did not finish because of heat, see the [report](staging/final-check-report.md). What is left: the owner's decision about the load test, the clean-up of its accounts, the merge to `main` with green CI, and the approval of the update.

## Released, 2026-12-29

**All conditions were met or accepted by the owner, and `72d9a9f` was published to production.** The owner accepted the load test of `fbfd77e` instead of a repetition. All 11 smoke tests passed, see the [release report](production-release-2026-12-29.md). This decision covers only this commit.
