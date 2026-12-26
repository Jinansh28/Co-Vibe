# Co-Vibe — Claude Code Handoff and Release Recovery Plan

**Handoff date:** 2026-12-22  
**Release decision at that date:** **NO-GO for production**. Newer: public beta since 2026-12-27, see the [final status](production-launch-plan.md#10-final-status-of-the-launch-phase)  
**Purpose:** Continue from the completed Codex work without repeating the UI refactor or losing release-audit context.

## 1. Product and implementation state

Co-Vibe is a browser-based collaborative AI coding workspace with local execution. The planned 11-section UI/UX refactor is complete:

1. Create Project
2. Join Project
3. Sign in / sign up
4. Workspace shell
5. File explorer and Monaco editor
6. Runtime connection and pairing
7. Collaboration and presence
8. Terminal, tests and problems
9. HTML preview and snapshot attachment
10. AI agent panel
11. Change review and approval

Task 12 fixed the shared-browser offline project-cache issue (BUG-024). Task 13 repeated the cache-isolation test with hosted Supabase authentication and two disposable identities and reported zero cross-account exposures. Treat BUG-024 as resolved according to the Task 13 evidence, but re-run its acceptance test if subsequent auth/cache changes could affect it.

Do not restart or redesign these completed areas. Fix regressions only when supported by evidence.

## 2. Task 13 release-readiness results

The final recommendation in `docs/release-readiness-task13.md` is **NO-GO**.

### Verified integrations

- Hosted Supabase authentication: passed.
- BUG-024 cache isolation: passed; zero cross-account exposures in the reported hosted test.
- Two-account Yjs collaboration: passed for the tested scenarios.
- Runtime pairing and terminal execution: passed.
- Runtime permission revocation: fixed and verified. This is distinct from active collaboration permission revocation (BUG-026), which still fails.
- Gemini responses and tool execution: passed.
- Actual vision inference: passed.
- Changeset approval, rejection and conflicts: passed locally.
- All three previously skipped Docker integration tests: passed in the isolated Docker suite.

### Failed or unresolved release gates

1. **BUG-026 — Active collaboration authorization revocation.** An already-connected editor WebSocket retains write permission after the account is downgraded to viewer. This requires an approved membership-revocation architecture. A frontend role change or reconnect-only workaround is not sufficient.
2. **TASK-061 — Worker runtime bridge.** Cross-request RPC through the Worker runtime bridge returns HTTP 503.
3. **TASK-062 — Changeset synchronization.** Direct runtime review decisions are not durably synchronized across clients.
4. **Dependency security.** One high-severity Zod advisory remains: `GHSA-mrhx-c7xc-m3w5`. Verify the affected package/version from the actual lockfile and advisory; remediate with a compatible, tested upgrade. Do not guess or force an unrelated dependency override.
5. **Dedicated deployed staging configuration.** Staging is unavailable, so final deployed staging verification cannot be completed.

### Task 13 regression results

- Workspace test suite: 594 passed, 2 skipped.
- Isolated Docker suite: 17 passed, including all three previously skipped cases.
- Browser and room acceptance: 12 passed, 2 failed, 1 skipped.
- Type checking, lint, formatting and production build: passed.

Do not describe the browser suite as fully passing: two tests failed and one was skipped. Inspect the exact failure names and logs in the release report and current repository before deciding whether they are direct manifestations of the listed blockers or additional regressions.

## 3. Recommended remediation order

Treat these as separate, reviewable work items. First reconcile this list with the current backlog and release report.

### Workstream A — BUG-026: active collaboration permission revocation

**Priority: security-critical; architecture proposal first.**

Required outcome: when a member is downgraded from editor to viewer or removed, an already-open WebSocket/Yjs session must stop accepting unauthorized writes within a clearly defined revocation window. The authoritative server-side membership/authorization state must govern writes. The solution must work across multiple workers/rooms/instances, not only within one process.

Investigate:

- Where membership/role is read and cached during WebSocket connection establishment.
- Where Yjs updates are accepted, validated and persisted/broadcast.
- How membership changes are committed and how revocation reaches existing live connections.
- Durable Objects/room ownership, worker boundaries, retries and race windows.
- Behavior when the revocation event is delayed, duplicated, lost, or races with an incoming update.
- Reconnection and token/session refresh behavior.

Before implementation, propose an architecture decision with trust boundaries, revocation propagation, consistency guarantees, failure behavior, race analysis, rollback strategy and tests. Do not implement until the design is reviewed.

Acceptance tests must include:

- Editor A and another member collaborate in the same room.
- Downgrade A to viewer while A's original socket remains open.
- A's next Yjs write is rejected by the authoritative server; it must not reach other members or durable document state.
- A can retain explicitly allowed read access.
- Removal/revocation also works, not only downgrade.
- Reconnect does not restore stale write permission.
- Multiple room/worker instances receive revocation.
- Race tests cover in-flight writes and delayed/duplicated revocation messages.
- A newly authorized editor can still write normally.

The already-fixed runtime permission-revocation path is a separate capability. Do not regress it or claim it solves BUG-026.

### Workstream B — Zod security advisory

**Priority: high-severity dependency remediation; can be a small isolated change.**

- Identify exact installed Zod versions and dependency paths from the lockfile.
- Confirm which package(s) are affected by `GHSA-mrhx-c7xc-m3w5` using the authoritative advisory.
- Upgrade to a compatible patched version, respecting the monorepo package manager and lockfile.
- Avoid broad dependency upgrades or unsafe overrides.
- Run affected package tests, full type checking, lint, build, and dependency/security audit.
- Record before/after dependency tree and advisory status.

### Workstream C — TASK-061: Worker runtime bridge HTTP 503

- Reproduce the failing cross-request RPC with exact request sequence and logs.
- Trace worker entry point, RPC transport, lifecycle assumptions, request correlation, serialization, timeout and error mapping.
- Verify behavior across separate requests and independent worker instances; do not rely only on a single-process local test.
- Determine whether the bridge depends on ephemeral process state or unsupported cross-request assumptions.
- Propose the smallest supported architecture fix before implementing.
- Add regression tests that reproduce the original HTTP 503 and prove successful cross-request behavior, including error and timeout cases.
- Preserve runtime authorization and project isolation.

### Workstream D — TASK-062: durable cross-client changeset synchronization

- Identify the authoritative persisted changeset state and current direct runtime decision path.
- Ensure approval/rejection/application decisions are durably recorded and observable by all authorized clients.
- Define source of truth, event delivery, replay/reconnect behavior, idempotency, ordering and conflict handling.
- Do not treat a client-side optimistic status or transient broadcast as durable confirmation.
- Verify two clients see the same pending/applying/applied/rejected/failed/conflict state after direct runtime decisions, reconnects and reloads.
- Preserve existing changeset approval semantics and server authorization.

### Workstream E — dedicated staging environment

Create/verify a dedicated staging configuration before final release sign-off:

- Separate hosted project/resources from production.
- Dedicated disposable test users and projects.
- Correct auth redirect allowlist, Worker deployment/configuration, runtime endpoints and callback URLs.
- Secrets stored only in the approved secret manager/environment; never in repo or logs.
- Reproducible deployment and teardown instructions.
- Explicit staging smoke tests and a clean test-data cleanup process.

Do not run destructive or synthetic tests against production.

## 4. Cross-cutting rules

- Start with `git status`, branch and recent commits. Preserve the user's uncommitted work.
- Read the repository's current `docs/release-readiness-task13.md`, `docs/bugs.md`, `docs/task.md`, `docs/audit.md`, `docs/testing.md`, `docs/ui-ux.md`, README, PRD and TRD. These repository files supersede stale handoff details.
- Identify exact failing browser test names and logs before coding.
- One blocker per task/branch/PR; keep diffs focused.
- Security checks must be server-side. UI state is never an authorization boundary.
- Do not replace real integrations with mocks to make checks green.
- Clearly label unit, integration, local multi-process, hosted staging and production evidence.
- Keep test failures and skipped tests visible; never report only passing subsets.
- Do not suppress warnings or lower test coverage to obtain a green run.
- Do not leak credentials, join codes, tokens, private environment variables or production data into reports.
- Update the bug tracker, task backlog, audit, testing documentation and release report after material changes.
- Do not mark NO-GO as GO until all blockers and staging gates pass.

## 5. First Claude Code session — audit only

Do not start implementation in the first session. First inspect and reconcile the repository state, then deliver:

1. `git status`, branch, recent commits and any uncommitted changes.
2. Current contents/status of the release report and all blocker records.
3. Exact names/logs for the two failed browser/room acceptance tests and the skipped test.
4. Reproduction steps and current code path for BUG-026, TASK-061 and TASK-062.
5. Exact affected Zod package/version/dependency path for the advisory.
6. What is missing for a dedicated staging environment.
7. Dependency map between the blockers, if any.
8. A proposed task sequence with one acceptance checklist per blocker.
9. For BUG-026, a separate architecture proposal and explicit decision points before code changes.

Do not edit source files or change dependencies during this first audit. It is acceptable to run read-only inspection commands and targeted non-destructive reproductions. Ask for approval before the first implementation task.

## 6. First prompt to Claude Code

Use the following prompt in the repository root:

> Read `CLAUDE.md` and `CLAUDE_CODE_HANDOFF.md`, then inspect the current repository source of truth. Co-Vibe's planned UI/UX work is complete; the current release decision is NO-GO. Do not restart UI refactoring and do not implement anything yet. Start with a read-only release-blocker audit: verify git state, reconcile the Task 13 report with `docs/bugs.md`, `docs/task.md`, `docs/audit.md` and `docs/testing.md`, identify the exact two failed browser tests and skipped test, trace BUG-026, TASK-061 and TASK-062 to their real code paths, verify the affected Zod dependency from the lockfile, and identify what's required to deploy dedicated staging. For BUG-026, prepare a server-side membership-revocation architecture proposal with race, multi-worker and failure analysis. Return a prioritized implementation plan and acceptance tests. Do not edit source files, package manifests, lockfiles or deployment configuration until I approve the plan.
