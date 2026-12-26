# Co-Vibe — Claude Code Project Instructions

@AGENTS.md

The line above imports the repository-wide agent rules (task discipline, architecture boundaries, coding standards, security and completion reports). They apply together with everything below. Where the two overlap, follow the stricter rule. Report a genuine conflict to the developer instead of choosing silently.

## Project identity

Co-Vibe is a browser-based collaborative AI coding workspace with local execution capabilities. Its core product areas are project management, a Monaco-based IDE, real-time collaboration, a local runtime, terminal/tests/diagnostics, HTML preview, an AI coding agent, and human-reviewed changesets.

## Current engineering posture

The planned 11-section UI/UX refactor is complete. The product is **NO-GO for production release** until every blocker in `docs/release-readiness-task13.md` is resolved and verified in a dedicated staging environment.

Read `docs/CLAUDE_CODE_HANDOFF.md` at the start of work. It records the current state and exact remaining release blockers.

## Source-of-truth documents

Before making changes, inspect the current repository versions of:

- `docs/release-readiness-task13.md` — latest release decision and verification matrix.
- `docs/bugs.md` — tracked bugs and security findings.
- `docs/task.md` — implementation backlog and task history.
- `docs/audit.md` — architecture/security audit trail.
- `docs/testing.md` — test strategy and commands.
- `docs/ui-ux.md` — completed UI/UX specification; preserve it unless a real defect requires a change.
- `README.md`, `prd.md`, `trd.md` (or their actual repository locations) — product and architecture context.

If document names or paths differ, locate the actual files. Do not assume the handoff is newer than the repository: reconcile it with the current code and reports, and call out discrepancies.

## Repository facts to reconcile against

- The user-flow document is `docs/appflow.md`. `AGENTS.md` refers to it as `docs/app-flow.md`.
- The product and technical documents are `docs/prd.md` and `docs/trd.md`.
- Detailed handoff material stays under `docs/`. This file holds standing rules only, not current status. Current status lives in `docs/task.md` and `docs/bugs.md`.
- Workspace packages are consumed from their `dist` builds. Run `pnpm --filter @co-vibe/protocol build` after changing `packages/protocol`, before running dependent suites.
- Workspace IDs have one canonical form. Use the helpers in `packages/protocol/src/workspaceId.ts` and never key a room, grant, cache or runtime connection on a raw request value.

## Architecture context

The known architecture includes React + TypeScript, Monaco, a web/API monorepo, Cloudflare Workers/Hono, Supabase authentication and data services, WebSockets/Durable Objects and Yjs collaboration, a local runtime daemon with Docker execution, and AI/changeset packages. Verify current implementation and package boundaries before relying on this summary.

## Environments

| Environment | What it is                                                                                                                                                                                  |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Development | Local Worker, web app and runtime, with a **hosted** Supabase development project                                                                                                           |
| Staging     | Separate Supabase project and Cloudflare account, described only by `config/staging.manifest.json`                                                                                          |
| Production  | Own Supabase project, Worker and site, described only by `config/production.manifest.json`. While `changesApproved` in it is `false`, every repository command refuses to change production |

- Every command that can change a remote system names its environment, compares the real target with the approved one, shows it, and asks. Never add a default target or a way to skip the confirmation.
- A variable name or an `ENVIRONMENT` label never proves which environment something is.
- Deploying, running remote migrations and running hosted tests each need the developer's approval every time.
- Read `docs/staging/` before changing deployment, migrations, CI or the staging Worker file.
- In-memory services are for development and tests only. The Worker must report unhealthy instead of using them elsewhere.
- Do not edit a migration that has been applied. Add a new one, repeat it in `all_migrations.sql`, and grant access to each new table by name.
- The repository is public. CI logs, reports and committed files must hold no secrets or test-user data. `ci.yml` runs pull request code and must never receive a secret.
- A request may reach only the runtime of the user who sent it.

## Non-negotiable engineering rules

1. Preserve existing working product behavior and API/protocol contracts unless a documented blocker requires a deliberate change.
2. Do not perform another broad UI redesign. The 11 planned UI/UX sections are complete.
3. Do not rewrite the backend, runtime, collaboration protocol, or state architecture as a shortcut. Propose the smallest safe design first.
4. Never use frontend-only checks as authorization. Security and permission decisions must be enforced at the authoritative server/runtime boundary.
5. Never claim a mock, unit test, controlled response, local-only test, or screenshot proves hosted behavior.
6. Separate local, integration, hosted-staging, and production evidence in every report.
7. Do not mark a blocker fixed until its specific acceptance scenario passes and evidence is recorded.
8. Do not use production user data or credentials for tests. Use dedicated disposable staging identities and projects.
9. Never print, commit, or place secrets in documentation. Refer to environment-variable names only.
10. Do not silently weaken authorization, cache isolation, preview isolation, approval semantics, or test coverage.
11. Do not suppress warnings or tests to obtain a green run. Fix root causes or document precise remaining warnings.
12. Keep changes scoped to one release blocker at a time. Avoid unrelated refactors and dependency churn.
13. Preserve unsaved editor content, running processes, Yjs/WebSocket lifecycle, agent execution, and changeset state when changing UI visibility or navigation.
14. Update `docs/bugs.md`, `docs/task.md`, `docs/audit.md`, `docs/testing.md`, and the release-readiness report when findings or status materially change.

## Required workflow for each blocker

1. Inspect `git status`, current branch, recent history, and uncommitted changes. Do not overwrite or discard user work.
2. Read the relevant source, tests, logs, and source-of-truth documentation.
3. Reproduce the failure before editing code. Record the exact command, environment, and observed behavior.
4. Identify the root cause and trust boundary. For security or distributed-state changes, write a short architecture proposal and threat/race analysis before implementation.
5. Define explicit acceptance tests, including negative cases and multi-client/multi-worker cases where relevant.
6. Wait for approval before architecture-changing work. For small, clearly scoped fixes, still state the intended files and approach before editing.
7. Implement the smallest safe change with regression tests.
8. Run focused tests first, then relevant package suites, type-check, lint, formatting, and build.
9. Run real integration tests where possible. Clearly label anything skipped or mocked.
10. Update documentation and produce a concise completion report with evidence, limitations, and remaining blockers.
11. Stop after the agreed task. Do not automatically start the next blocker.

## Release gate

The NO-GO decision remains in force until all release blockers are resolved, dedicated staging is available, and the full release acceptance matrix passes. A green build alone is not release approval.
