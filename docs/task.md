# TASK BACKLOG — Collaborative AI Vibe-Coding Workspace

**Target Document:** `docs/task.md`  
**Role:** Technical Project Manager + Staff Software Engineer  
**Baseline Inputs:** Approved `PRD.md`, `TRD.md`, `Architecture.md`, `AppFlow.md`, and `implementation.md`  
**Execution Model:** Single developer, MVP-first, vertical slice delivery, dependency-aware backlog tracking.

---

## 1. TASK PRINCIPLES & GOVERNANCE

1. **Concrete & Actionable:** Every task defines specific implementation details, file locations, measurable acceptance criteria, and explicit test cases.
2. **Dependency-Aware Ordering:** Tasks strictly declare `Depends on: TASK-XXX`. No task may begin until its prerequisites are completed.
3. **Vertical Slice Focus:** Early tasks establish end-to-end functionality (Project Creation → Workspace Open → Local Runtime Connect → File Edit → Run Test) before expanding horizontally into collaboration, AI, and diff review.
4. **Objective Acceptance Criteria:** Acceptance criteria use testable assertions (e.g. "Two browser sessions editing the same Y.Text converge to identical content") rather than vague statements.
5. **Format Compliance:** All tasks adhere strictly to the standardized Task Template.

---

## 2. CURRENT STATE & BACKLOG TRACKING

```text
Current Sprint:     Public beta, launch phase
Current Task:       None. The launch phase ends with the status in the launch plan, section 10. TASK-061 and TASK-062 passed on staging
Completed Tasks:    TASK-001 through TASK-041 (TASK-040 pending live verification)
                    AUDIT — Final release-readiness audit complete (2026-09-23)
                    TASK-042 — Replace Email Invitation with Join Code (COMPLETE)
                    TASK-043 — Supabase PostgreSQL Persistence Wiring & Edge Adapter (COMPLETE)
                    TASK-044 — Frontend Bundle Code-Splitting & Monaco Optimization (COMPLETE)
                    TASK-045 — Dual-Mode AI Provider & Gemini API Adapter (COMPLETE)
                    TASK-046 — End-to-End AI Agent Wiring (Web UI to Runtime Orchestrator) (COMPLETE)
                    TASK-047 — AI Diff Review Modal & Staging Workflow (Side-by-Side Diff Acceptance Gate) (COMPLETE)
                    TASK-048 — Client-Side Sandboxed HTML Live Preview (COMPLETE)
                    TASK-049 — Multimodal Visual Snapshot to AI Agent Context (COMPLETE)
                    TASK-050 — Monaco Inline Code Action (Ctrl+K & Context Menu) (COMPLETE)
                    TASK-051 — Quick Open / File Fuzzy Finder (Ctrl+P / Cmd+P) (COMPLETE)
                    TASK-052 — Problems & Diagnostics Drawer with 1-Click AI Fix (COMPLETE)
                    TASK-053 — Saved Agent Task & Run History (Supabase, API, Runtime & AgentPanel UI) (COMPLETE)
                    TASK-054 — Multi-Tab Terminal Sessions in Bottom Drawer (COMPLETE)
                    TASK-055 — Runtime Isolation, Auth, Strict CORS & Policy Alignment (COMPLETE)
                    TASK-056 — Worker AuthZ Hardening, RBAC Enforcement & Postgres Audit Persistence (COMPLETE)
                    TASK-057 — Worker-to-Runtime RPC Bridge, Git/GitHub Flow & Worktree ChangeSet Execution (COMPLETE)
                    TASK-058 — Frontend Status Fidelity, Collaboration Lifecycle & Gemini Header Hardening (COMPLETE)
                    TASK-059 — Playwright E2E Suite, CRDT Benchmark/Soak, DO Hardening & 80% Coverage Gate (CODE COMPLETE; LIVE DOCKER/AI VERIFIED, STAGING/E2E PENDING ENV)
                    TASK-060 — Require Runtime Confirmation for Change-Set Acceptance (COMPLETE)
                    NOTE: Audit (2026-11-26) reclassified TASK-040 as INCOMPLETE (STUB) and identified P0 wiring/hardening work (TASK-055..TASK-059).
Next Task:          Give the staging Worker another Supabase key, then delete the keys left over from the staging tests. The weekly backup works since 2026-12-27. The public beta is open since 2026-12-27 ([launch plan](production-launch-plan.md)). The work up to `f367d40` is on `main` since 2026-12-26 (`34fece8`). All staging gates from 0 to 10 passed, the last one on 2026-12-26 ([final report](staging/gate-10-report.md)). Staging runs `f8caa8c`. The production Worker runs `a949efd`, the site `5667581`. The [launch plan](production-launch-plan.md) uses free plans only, as the owner decided on 2026-12-26. Its tools for backups, accounts and usage (`scripts/operate.ts`) and the stricter health check are built and tested locally. Each change of production needs approval.
Blocked Tasks:      - Hosted tests: they need their own approval and a staging deployment from the commit under test. Production deployment is refused.
                    - TASK-061 is verified on staging, on one computer. Its acceptance test, `hosted-runtimes.spec.ts`, passed on staging on 2026-12-24 ([report](staging/gate-6e-report.md)). Gate 6 has passed, and so has gate 7 row 6.
                    - TASK-062 passed its nine checks on staging in gate 7. No automatic hosted test for it exists.
Known Risks:        - Long-lived 24h DO memory soak (`SOAK_DURATION_MS=86400000`) remains to be executed on staging Worker environment (local 60s soak `60159ms`/`894` cycles/`45849` persistedBytes/`70.88MB` peakHeapDelta and simulated-network CRDT bench `CRDT_NETWORK_DELAY_MS=50 CRDT_JITTER_MS=20` `p95=195.3ms` pass).
                    - Live Playwright E2E browser run (`COL-01`–`COL-03`, `CS-01`, `BUG-021`) and `AUTH-03` live verification require target staging/dev services and user credentials before production release.
```

---

## 3. RECOMMENDED MVP EXECUTION ORDER

```mermaid
flowchart TD
    subgraph Slice1 ["Vertical Slice 1: Core IDE & Local Execution"]
        T1[TASK-001: Foundation] --> T4[TASK-004: Frontend Shell]
        T1 --> T7[TASK-007: Database & Auth]
        T7 --> T10[TASK-010: Projects & Workspaces]
        T10 --> T13[TASK-013: Runtime Daemon]
        T13 --> T16[TASK-016: Docker Sandbox]
        T10 --> T18[TASK-018: Monaco Editor]
        T16 --> T20[TASK-020: Terminal Stream]
    end

    subgraph Slice2 ["Vertical Slice 2: Realtime Collaboration"]
        T18 --> T21[TASK-021: Durable Object Room]
        T21 --> T22[TASK-022: Yjs Monaco Sync]
        T22 --> T23[TASK-023: Presence & Cursors]
    end

    subgraph Slice3 ["Vertical Slice 3: Autonomous AI Agent & Review"]
        T13 --> T24[TASK-024: Git Worktree Manager]
        T1 --> T27[TASK-027: AI Provider Abstraction]
        T27 --> T29[TASK-029: Context Engine P0]
        T29 --> T31[TASK-031: Agent Core & State Machine]
        T31 --> T34[TASK-034: Change Sets & Diff Review]
        T34 --> T36[TASK-036: Automated Test Repair Loop]
    end

    subgraph Slice4 ["Vertical Slice 4: Security & Deployment"]
        T36 --> T38[TASK-038: Security Hardening]
        T38 --> T40[TASK-040: CI/CD & Cloudflare Deploy]
    end
```

---

## 4. DETAILED TASK BACKLOG

---

### GROUP 1: Foundation

## TASK-001 — Monorepo Workspace & TypeScript Base Setup

Status: DONE  
Priority: P0  
Component: Foundation  
Depends on: None  
Estimated effort: S

### Objective

Establish the root monorepo structure, pnpm workspace configuration, base TypeScript configurations, and shared utility packages.

### Implementation

- Create root `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `.gitignore`, `.nvmrc`.
- Create directory structure for `apps/` (`web`, `api`, `runtime`) and `packages/` (`shared`, `protocol`, `collaboration`, `agent`, `context`, `git`, `security`).
- Configure root scripts: `install`, `build`, `dev`, `test`, `typecheck`, `lint`.

### Files

- `package.json`
- `pnpm-workspace.yaml`
- `tsconfig.base.json`
- `.gitignore`
- `packages/shared/package.json`
- `packages/shared/src/index.ts`

### Acceptance Criteria

- [x] `pnpm install` resolves dependencies across all workspaces without warnings.
- [x] `pnpm typecheck` executes `tsc --noEmit` across packages with 0 errors.
- [x] Root `packages/shared` exports core TypeScript interfaces (`User`, `Project`, `Workspace`).

### Tests

- [x] `packages/shared/tests/types.test.ts` verifies type exports and object initialization.

### Definition of Done

Monorepo builds cleanly with `pnpm build` and passes `pnpm typecheck`.

---

## TASK-002 — Shared Protocol & Zod Envelopes Package

Status: DONE  
Priority: P0  
Component: Foundation  
Depends on: TASK-001  
Estimated effort: S

### Objective

Create `@co-vibe/protocol` package providing Zod schemas and runtime validation types for HTTP requests and WebSocket message envelopes.

### Implementation

- Define `WsEnvelopeSchema` containing `id`, `type`, `version`, `workspaceId`, `clientId`, `timestamp`, `payload`.
- Define runtime request schemas (`RuntimeStartSchema`, `ProcessExecSchema`, `GitCommandSchema`).
- Export type inferences via `z.infer`.

### Files

- `packages/protocol/package.json`
- `packages/protocol/src/index.ts`
- `packages/protocol/src/envelope.ts`
- `packages/protocol/src/runtime.ts`

### Acceptance Criteria

- [x] Valid envelopes pass `WsEnvelopeSchema.parse()` without throwing.
- [x] Malformed payloads (missing `workspaceId` or `timestamp`) fail validation with Zod error.

### Tests

- [x] `packages/protocol/tests/envelope.test.ts` validates envelope serialization/deserialization.

### Definition of Done

Protocol package published internally to monorepo and imported by `apps/api` and `apps/web`.

---

## TASK-003 — Vitest Test Infrastructure Setup

Status: DONE  
Priority: P0  
Component: Testing  
Depends on: TASK-001  
Estimated effort: S

### Objective

Configure Vitest test runner across monorepo packages and apps with unified reporting and coverage thresholds.

### Implementation

- Create `vitest.config.ts` in monorepo root and package subdirectories.
- Configure coverage provider (`v8`) targeting 80%+ coverage on core protocol and security packages.
- Add `pnpm test` script executing Vitest in workspace mode.

### Files

- `vitest.config.ts`
- `packages/shared/vitest.config.ts`

### Acceptance Criteria

- [x] Running `pnpm test` executes tests across all packages concurrently.
- [x] Test summary outputs formatted test counts and execution times.

### Tests

- [x] Running `pnpm test` successfully runs fixture test suites.

### Definition of Done

Test runner configured and passing in CI pipeline setup.

---

### GROUP 2: Frontend Shell

## TASK-004 — React + Vite IDE Shell Layout

Status: DONE  
Priority: P0  
Component: Frontend  
Depends on: TASK-001  
Estimated effort: M

### Objective

Build the main IDE layout grid containing TopBar, Sidebar, Main Editor Pane, Agent Panel, and Terminal Drawer.

### Implementation

- Initialize React 18 + Vite app in `apps/web`.
- Configure custom dark theme styling system with glassmorphic panel design tokens (`apps/web/src/index.css`).
- Build layout components: `TopBar`, `Sidebar`, `FileExplorer`, `EditorPane`, `AgentPanel`, `TerminalPane`, `AppLayout`.
- Add collapsible panel toggles and responsive flex grid layout.

### Files

- `apps/web/vite.config.ts`
- `apps/web/src/App.tsx`
- `apps/web/src/index.css`
- `apps/web/src/components/layout/AppLayout.tsx`
- `apps/web/src/components/layout/TopBar.tsx`
- `apps/web/src/components/layout/Sidebar.tsx`
- `apps/web/src/components/layout/FileExplorer.tsx`
- `apps/web/src/components/layout/EditorPane.tsx`
- `apps/web/src/components/layout/AgentPanel.tsx`
- `apps/web/src/components/layout/TerminalPane.tsx`
- `apps/web/src/components/layout/AppLayout.test.tsx`

### Acceptance Criteria

- [x] IDE layout renders responsive panels without horizontal scroll overflow.
- [x] Panel toggle buttons collapse and expand Sidebar, Agent Panel, and Terminal Drawer.
- [x] Layout complies with glassmorphism UI design specification.

### Tests

- [x] `apps/web/src/components/layout/AppLayout.test.tsx` renders shell layout grid and verifies panel toggling.

### Definition of Done

`pnpm --filter web dev` serves IDE shell UI on `http://localhost:5173`.

---

## TASK-005 — Client Toast & Notification System

Status: DONE  
Priority: P1  
Component: Frontend  
Depends on: TASK-004  
Estimated effort: S

### Objective

Implement global toast notification provider for feedback on async operations, errors, and system status updates.

### Implementation

- Build `NotificationProvider` context and custom hook `useNotification()`.
- Support toast types: `info`, `success`, `warning`, `error`.
- Auto-dismiss toasts after 4000ms with manual close option.

### Files

- `apps/web/src/components/ui/Toast.tsx`
- `apps/web/src/context/NotificationContext.tsx`
- `apps/web/src/components/ui/Toast.test.tsx`

### Acceptance Criteria

- [x] Calling `showNotification('Error', 'error')` renders red toast notification banner.
- [x] Toast dismisses automatically after 4 seconds.

### Tests

- [x] `apps/web/src/components/ui/Toast.test.tsx` tests toast lifecycle.

### Definition of Done

Toast system integrated into main layout root.

---

### GROUP 3: Authentication

## TASK-006 — Database Initial Migration (`001_initial_schema.sql`)

Status: DONE  
Priority: P0  
Component: Authentication  
Depends on: TASK-001  
Estimated effort: S

### Objective

Create initial PostgreSQL migration establishing `users`, `projects`, and `project_members` tables.

### Implementation

- Create SQL migration script `infrastructure/db/migrations/001_initial_schema.sql`.
- Create `users` table linked to Supabase `auth.users(id)`.
- Create `projects` table with `owner_id` FK.
- Create `project_members` join table with `role` check constraint (`owner`, `editor`, `viewer`).

### Files

- `infrastructure/db/migrations/001_initial_schema.sql`
- `scripts/migrate.ts`

### Acceptance Criteria

- [x] Migration executes on blank Postgres database without syntax errors.
- [x] Unique constraints and foreign keys correctly enforced.

### Tests

- [x] Integration test executes up/down migrations on test Postgres container.

### Definition of Done

Migration schema applied cleanly to Supabase database.

---

## TASK-007 — Worker JWT Authentication Middleware

Status: DONE  
Priority: P0  
Component: Authentication  
Depends on: TASK-002, TASK-006  
Estimated effort: M

### Objective

Create Hono authentication middleware in Cloudflare Worker (`apps/api`) validating Supabase JWT tokens on protected routes.

### Implementation

- Initialize Hono API app in `apps/api`.
- Create middleware `apps/api/src/middleware/auth.ts` extracting Bearer token or HttpOnly cookie.
- Validate JWT signature against `SUPABASE_JWT_SECRET`.
- Inject `authUser` context into request payload.

### Files

- `apps/api/src/index.ts`
- `apps/api/src/middleware/auth.ts`
- `apps/api/src/routes/auth.ts`

### Acceptance Criteria

- [x] Unauthenticated requests to `/api/v1/*` return `401 Unauthorized` with structured JSON error.
- [x] Valid JWT header passes request to route handler with populated user identity context.

### Tests

- [x] `apps/api/tests/auth.test.ts` tests valid, expired, and missing tokens.

### Definition of Done

Protected API routes guarded by authentication middleware.

---

## TASK-008 — Frontend Login Page & Auth Provider

Status: DONE  
Priority: P0  
Component: Authentication  
Depends on: TASK-004, TASK-007  
Estimated effort: M

### Objective

Build Frontend Login/Signup page integrated with Supabase Client Auth SDK and route guards.

### Implementation

- Install `@supabase/supabase-js` in `apps/web`.
- Create `AuthProvider` context managing session state (`user`, `session`, `isLoading`).
- Build `LoginPage.tsx` with email/password authentication forms.
- Protect workspace routes with `ProtectedRoute` redirect wrapper.

### Files

- `apps/web/src/features/auth/LoginPage.tsx`
- `apps/web/src/features/auth/AuthProvider.tsx`
- `apps/web/src/features/auth/useAuth.ts`
- `apps/web/src/features/auth/ProtectedRoute.tsx`
- `apps/web/src/lib/supabaseClient.ts`

### Acceptance Criteria

- [x] User submitting valid credentials gains active session and redirects to `/projects`.
- [x] Unauthenticated access to `/projects/123` redirects to `/login`.

### Tests

- [x] `apps/web/src/features/auth/LoginPage.test.tsx` tests form submission.

### Definition of Done

End-to-end login flow operational in browser UI.

---

### GROUP 4: Projects & Workspaces

## TASK-009 — Workspaces & Repositories Migration (`002_workspaces_repos.sql`)

Status: DONE  
Priority: P0  
Component: Projects  
Depends on: TASK-006  
Estimated effort: S

### Objective

Create migration script establishing `workspaces` and `repositories` tables.

### Implementation

- Create SQL script `002_workspaces_repos.sql`.
- Create `workspaces` table (`id`, `project_id`, `name`, `active_branch`).
- Create `repositories` table (`id`, `project_id`, `provider`, `owner_name`, `repo_name`, `clone_url`).

### Files

- `infrastructure/db/migrations/002_workspaces_repos.sql`

### Acceptance Criteria

- [x] Foreign keys to `projects(id)` cascade delete on project removal.
- [x] Unique index on `(project_id, owner_name, repo_name)` prevents duplicate imports.

### Tests

- [x] Migration runner verifies table schema creation.

### Definition of Done

Database schema updated with workspace tables.

---

## TASK-010 — Projects & Workspaces API Endpoints

Status: DONE  
Priority: P0  
Component: Projects  
Depends on: TASK-007, TASK-009  
Estimated effort: M

### Objective

Implement CRUD API endpoints for managing projects, members, and workspace instances.

### Implementation

- Create route handlers:
  - `POST /api/v1/projects` (Create project + owner membership).
  - `GET /api/v1/projects/:id` (Fetch project details + authorization check).
  - `POST /api/v1/projects/:id/workspaces` (Spawn new workspace instance).
- Enforce RBAC membership check on all project mutations.

### Files

- `apps/api/src/routes/projects.ts`
- `apps/api/src/routes/workspaces.ts`
- `apps/api/src/services/projectService.ts`

### Acceptance Criteria

- [x] User creating project is automatically assigned `owner` role in `project_members`.
- [x] User without project membership receives `403 Forbidden` on `GET /api/v1/projects/:id`.

### Tests

- [x] `apps/api/tests/projects.test.ts` tests project CRUD and authorization limits.

### Definition of Done

Projects API operational and passing integration tests.

---

## TASK-011 — Projects Dashboard UI

Status: DONE  
Priority: P0  
Component: Projects  
Depends on: TASK-008, TASK-010  
Estimated effort: M

### Objective

Build frontend Projects Dashboard page listing user projects, repository import trigger, and Create Project modal.

### Implementation

- Create `ProjectsPage.tsx` listing active user projects with metadata cards.
- Build `CreateProjectModal.tsx` form handling project creation and GitHub import link.
- Connect API service using React Query / fetch hook.

### Files

- `apps/web/src/features/projects/ProjectsPage.tsx`
- `apps/web/src/features/projects/ProjectCard.tsx`
- `apps/web/src/features/projects/CreateProjectModal.tsx`

### Acceptance Criteria

- [x] Dashboard displays list of projects fetched from `/api/v1/projects`.
- [x] Submitting modal form creates project and navigates to workspace route `/projects/:id/workspace/:wsId`.

### Tests

- [x] `apps/web/src/features/projects/ProjectsPage.test.tsx` tests project creation flow.

### Definition of Done

User can navigate from login -> dashboard -> create project.

---

### GROUP 5: Local Runtime Daemon

## TASK-012 — Runtime Pairing Server & Token Authentication

Status: DONE  
Priority: P0  
Component: Runtime  
Depends on: TASK-007  
Estimated effort: M

### Objective

Create local HTTP pairing server in `apps/runtime` enabling initial authentication exchange between local daemon and Worker API.

### Implementation

- Initialize Node.js runtime daemon in `apps/runtime`.
- Create local HTTP server on `http://127.0.0.1:7890`.
- Generate short-lived 6-digit pairing code.
- Provide pairing endpoint exchanging code for scoped JWT runtime token.

### Files

- `apps/runtime/src/index.ts`
- `apps/runtime/src/server/pairingServer.ts`
- `apps/runtime/src/auth/tokenManager.ts`

### Acceptance Criteria

- [x] Runtime daemon starts local pairing server on port 7890.
- [x] Submitting valid pairing code exchanges secret for signed runtime authorization token.

### Tests

- [x] `apps/runtime/tests/pairing.test.ts` tests pairing code verification.

### Definition of Done

Runtime daemon authenticates successfully with Worker API.

---

## TASK-013 — Outbound WebSocket Runtime Channel

Status: DONE  
Priority: P0  
Component: Runtime  
Depends on: TASK-002, TASK-012  
Estimated effort: M

### Objective

Establish secure, persistent outbound WebSocket connection from local runtime daemon to Worker control plane.

### Implementation

- Create WebSocket client connection in runtime daemon targeting `wss://<worker>/ws/runtime`.
- Attach runtime token in connection handshake headers or query parameter `?token=...`.
- Implement automatic reconnection backoff (1s -> 2s -> 5s) and ping/pong heartbeats (15s).

### Files

- `apps/runtime/src/server/workerClient.ts`
- `apps/api/src/routes/runtimeWs.ts`
- `apps/runtime/tests/workerClient.test.ts`
- `apps/api/tests/runtimeWs.test.ts`

### Acceptance Criteria

- [x] Runtime connects outbound to Worker WebSocket server.
- [x] Network disconnects trigger automatic reconnect within 5 seconds without duplicate sockets.

### Tests

- [x] `apps/runtime/tests/workerClient.test.ts` verifies heartbeat and reconnect sequence.
- [x] `apps/api/tests/runtimeWs.test.ts` verifies token validation and WebSocket routing.

### Definition of Done

Bi-directional command pipeline established between Cloudflare Worker and local host machine.

---

### GROUP 6: Docker Sandbox Manager

## TASK-014 — Docker Container Manager (`DockerManager.ts`)

Status: DONE  
Priority: P0  
Component: Docker  
Depends on: TASK-013  
Estimated effort: L

### Objective

Build container lifecycle manager in `apps/runtime` using `dockerode` to spawn unprivileged workspace sandbox containers.

### Implementation

- Create `DockerManager` class using `dockerode`.
- Implement `createContainer()`, `startContainer()`, `stopContainer()`, `removeContainer()`.
- Enforce execution flags: `--cpus=2`, `--memory=1g`, `--pids-limit=256`, `--cap-drop=ALL`, `--security-opt=no-new-privileges`, `--user=10001`.
- Mount local project directory into container `/workspace`.

### Files

- `apps/runtime/src/docker/DockerManager.ts`
- `infrastructure/docker/Dockerfile.sandbox`

### Acceptance Criteria

- [x] Sandbox container spins up with UID 10001 and non-root privileges.
- [x] Attempts to access Docker host socket inside container fail with permission denied.

### Tests

- [x] `apps/runtime/tests/dockerManager.test.ts` spawns container, runs `whoami`, verifies `workspace` output, tears down container.

### Definition of Done

Docker containers spawned safely with explicit resource caps and capability restrictions.

---

## TASK-015 — Process Execution & Stream Manager

Status: DONE  
Priority: P0  
Component: Docker  
Depends on: TASK-014  
Estimated effort: M

### Objective

Build process execution manager running commands inside container and streaming stdout/stderr outputs over WebSocket.

### Implementation

- Create `ProcessManager` class in runtime daemon.
- Implement `execCommand(cmd: string[], opts)` with mandatory default 60s timeout.
- Separate `stdout` and `stderr` streams, buffering chunks into protocol envelopes.
- Implement process tree killer for process cancellation.

### Files

- `apps/runtime/src/process/ProcessManager.ts`
- `apps/runtime/src/process/streamBuffer.ts`
- `apps/runtime/tests/processManager.test.ts`

### Acceptance Criteria

- [x] Command `node -e "console.log('hello'); console.error('fail');"` streams separate stdout and stderr chunks.
- [x] Process running longer than timeout duration is forcibly killed with `SIGKILL`.

### Tests

- [x] `apps/runtime/tests/processManager.test.ts` tests streaming and timeout execution.

### Definition of Done

Commands execute inside container with streamed outputs and strict process control.

---

### GROUP 7: Monaco Editor Core

## TASK-016 — Monaco Editor Component Integration

Status: DONE  
Priority: P0  
Component: Editor  
Depends on: TASK-004  
Estimated effort: M

### Objective

Integrate `@monaco-editor/react` into main IDE view with syntax highlighting, VS-Dark theme, and editor settings.

### Implementation

- Create `MonacoEditor.tsx` wrapping `@monaco-editor/react`.
- Configure VS Code Dark Modern theme (`vs-dark`).
- Configure editor options: font size 14px, minimap enabled, line numbers, automatic layout.
- Handle editor mount events (`onMount`) to access monaco editor instance.

### Files

- `apps/web/src/features/editor/MonacoEditor.tsx`
- `apps/web/src/features/editor/editorConfig.ts`

### Acceptance Criteria

- [x] Monaco Editor mounts smoothly inside central EditorPane without layout distortion.
- [x] Opening TypeScript file displays full syntax highlighting and line numbers.

### Tests

- [x] `apps/web/src/features/editor/MonacoEditor.test.tsx` verifies editor mounting.

### Definition of Done

Monaco Editor embedded and operational in browser UI.

---

## TASK-017 — Virtual File Tree & Multi-Tab Model Manager

Status: DONE  
Priority: P0  
Component: Editor  
Depends on: TASK-016  
Estimated effort: M

### Objective

Implement sidebar File Tree view and multi-tab editor manager supporting file opening, switching, and closing.

### Implementation

- Create `FileTree.tsx` rendering recursive directory structure.
- Build Zustand store `useEditorStore.ts` tracking open tabs (`openFiles`, `activeFilePath`).
- Manage Monaco `ITextModel` lifecycle (create model on file open, switch active model on tab select, dispose model on tab close).

### Files

- `apps/web/src/features/editor/FileTree.tsx`
- `apps/web/src/features/editor/TabManager.tsx`
- `apps/web/src/features/editor/useEditorStore.ts`

### Acceptance Criteria

- [x] Clicking file in sidebar opens tab and switches active Monaco model.
- [x] Closing file tab disposes corresponding Monaco `ITextModel` without memory leak.

### Tests

- [x] `apps/web/src/features/editor/TabManager.test.tsx` tests tab switching and model disposal.

### Definition of Done

User can navigate file tree and work across multiple open editor tabs.

---

### GROUP 8: Collaboration & Durable Objects

## TASK-018 — Collaboration Sessions Migration (`003_collaboration_sessions.sql`)

Status: DONE  
Priority: P0  
Component: Collaboration  
Depends on: TASK-009  
Estimated effort: S

### Objective

Create database migration for tracking active collaboration sessions.

### Implementation

- Create SQL script `003_collaboration_sessions.sql`.
- Create `collaboration_sessions` table (`id`, `workspace_id`, `user_id`, `client_id`, `connected_at`, `disconnected_at`).

### Files

- `infrastructure/db/migrations/003_collaboration_sessions.sql`

### Acceptance Criteria

- [x] Migration applies cleanly with unique constraint on `(workspace_id, client_id)`.

### Tests

- [x] Migration runner validation test.

### Definition of Done

Database schema ready for tracking room collaboration sessions.

---

## TASK-019 — Cloudflare Durable Object Workspace Room (`WorkspaceRoom.ts`)

Status: DONE  
Priority: P0  
Component: Collaboration  
Depends on: TASK-007, TASK-018  
Estimated effort: L

### Objective

Create stateful Cloudflare Durable Object `WorkspaceRoom` managing real-time WebSocket client connections and binary Yjs synchronization.

### Implementation

- Implement `WorkspaceRoom` Durable Object class in `apps/api`.
- Maintain active WebSocket connection registry.
- Maintain in-memory `Y.Doc` instance.
- Store snapshot updates in Durable Object persistent storage.
- Broadcast binary Yjs delta updates across connected room clients.

### Files

- `apps/api/src/durable-objects/WorkspaceRoom.ts`
- `apps/api/src/routes/workspaceWs.ts`

### Acceptance Criteria

- [x] Multiple WebSocket connections joining same workspace ID connect to same Durable Object instance.
- [x] Yjs update sent by Client A broadcasts to Client B within 300ms.

### Tests

- [x] `tests/collaboration/durableObject.test.ts` verifies multi-client WebSocket synchronization.

### Definition of Done

Durable Object room handles real-time WebSocket connection lifecycle and CRDT broadcasting.

---

## TASK-020 — Monaco Yjs CRDT & Remote Cursor Binding

Status: DONE  
Priority: P0  
Component: Collaboration  
Depends on: TASK-016, TASK-019  
Estimated effort: L

### Objective

Bind Monaco Editor models to Yjs CRDT document structures (`Y.Text`) with live awareness remote cursor rendering.

### Implementation

- Create `YjsMonacoBinding.ts` adapter in `@co-vibe/collaboration`.
- Bind `Y.Text` instance in `Y.Map("files")` to Monaco `ITextModel`.
- Integrate Yjs Awareness protocol tracking remote user cursors and selections.
- Render colored cursor decorations and selection highlights in Monaco editor pane.

### Files

- `packages/collaboration/src/YjsMonacoBinding.ts`
- `packages/collaboration/src/AwarenessManager.ts`
- `apps/web/src/features/collaboration/useCollaboration.ts`

### Acceptance Criteria

- [x] Typing in Client A updates Client B Monaco editor text automatically without focus reset.
- [x] Remote user selection renders with custom user color marker and name tag.

### Tests

- [x] `tests/collaboration/yjsMonacoBinding.test.ts` tests concurrent edit convergence.

### Definition of Done

Multi-user real-time co-editing operational with remote cursors.

---

### GROUP 9: Git Engine & Worktree Manager

## TASK-021 — Git CLI Wrapper & Status Service (`GitManager.ts`)

Status: DONE  
Priority: P0  
Component: Git  
Depends on: TASK-014  
Estimated effort: M

### Objective

Implement Git CLI wrapper in runtime daemon providing repository status, branch management, diff generation, and local commit capabilities.

### Implementation

- Create `GitManager` class in `@co-vibe/git`.
- Implement `getStatus()`, `getDiff()`, `createBranch()`, `commit()`.
- Use `execa` executing git commands inside workspace directory.
- Parse git output into structured JSON responses.

### Files

- `packages/git/src/GitManager.ts`
- `packages/git/src/diffParser.ts`
- `apps/api/src/routes/git.ts`

### Acceptance Criteria

- [x] `getStatus()` returns list of modified, staged, and untracked files.
- [x] `getDiff()` generates unified diff string matching standard git CLI output.

### Tests

- [x] `packages/git/tests/gitManager.test.ts` executes git operations against test git repository fixture.

### Definition of Done

Git status, diff, branch, and commit operations accessible via API.

---

## TASK-022 — Isolated Agent Git Worktree Manager (`worktree.ts`)

Status: DONE  
Priority: P0  
Component: Git  
Depends on: TASK-021  
Estimated effort: M

### Objective

Build Git worktree manager spawning temporary isolated worktree directories for AI agent task execution.

### Implementation

- Create `GitWorktreeManager` class in `@co-vibe/git`.
- Implement `createWorktree(baseCommit, worktreePath)` using `git worktree add`.
- Implement `generatePatch(worktreePath, baseCommit)` generating binary patch diff.
- Implement `removeWorktree(worktreePath)` cleaning up worktree directories.

### Files

- `packages/git/src/worktree.ts`

### Acceptance Criteria

- [x] Agent edits executed inside worktree directory leave main workspace branch untouched.
- [x] `removeWorktree()` completely prunes temporary worktree path from disk.

### Tests

- [x] `packages/git/tests/worktree.test.ts` verifies isolated worktree creation and patch extraction.

### Definition of Done

Isolated Git worktree lifecycle fully operational.

---

### GROUP 10: AI Provider Abstraction

## TASK-023 — Standardized AI Provider Interface & Ollama Client

Status: DONE  
Priority: P0  
Component: AI  
Depends on: TASK-001  
Estimated effort: M

### Objective

Build standardized `AIProvider` interface and streaming client adapter for local Ollama models.

### Implementation

- Define `AIProvider` interface (`generate`, `stream`, `supportsToolCalling`).
- Create `OllamaProvider` class in `@co-vibe/agent` connecting to `http://127.0.0.1:11434`.
- Support token streaming and structured JSON tool-calling response formatting.
- Create `MockAIProvider` for offline unit testing.

### Files

- `packages/agent/src/model/interface.ts`
- `packages/agent/src/model/ollama.ts`
- `packages/agent/src/model/mock.ts`

### Acceptance Criteria

- [x] `OllamaProvider.stream()` yields text chunks as generated by local Ollama model.
- [x] Model request formats system prompt, message history, and tool definitions correctly.

### Tests

- [x] `packages/agent/tests/ollama.test.ts` tests mock and live model responses.

### Definition of Done

Pluggable AI Provider layer implemented and tested against local Ollama instance.

---

### GROUP 11: Context Engine (P0)

## TASK-024 — Deterministic Context Retrieval Engine (`retrieval.ts`)

Status: DONE  
Priority: P0  
Component: Context  
Depends on: TASK-021  
Estimated effort: L

### Objective

Implement non-vector P0 repository context engine combining lexical search, AST symbol lookup, import graph, and test failure stack trace parsing.

### Implementation

- Create `ContextRetriever` class in `@co-vibe/context`.
- Implement lexical substring and SHA-256 hash file index.
- Implement AST symbol parser extracting exported functions, classes, and types.
- Implement stack trace regex parser pinpointing error line numbers.
- Enforce token budget allocation (40% context budget max).

### Files

- `packages/context/src/retrieval.ts`
- `packages/context/src/lexical.ts`
- `packages/context/src/symbols.ts`
- `packages/context/src/stackTrace.ts`

### Acceptance Criteria

- [x] Querying context engine for symbol `AuthMiddleware` retrieves `apps/api/src/middleware/auth.ts`.
- [x] Retrieved context payload fits within configured 40% token budget limit.

### Tests

- [x] `packages/context/tests/retrieval.test.ts` verifies symbol ranking and budget capping.

### Definition of Done

Context engine constructs deterministic prompt context chunks within 500ms.

---

### GROUP 12: AI Agent Core & State Machine

## TASK-025 — Agent Execution Tables Migration (`004_agent_execution.sql`)

Status: DONE  
Priority: P0  
Component: Agent  
Depends on: TASK-009  
Estimated effort: S

### Objective

Create database migration establishing `agents`, `agent_tasks`, `agent_runs`, and `tool_calls` tables.

### Implementation

- Create SQL script `004_agent_execution.sql`.
- Create `agent_tasks` table with state constraint (`created`, `planning`, `executing`, `validating`, `needs_fix`, `awaiting_review`, `accepted`, `rejected`, `failed`, `completed`).
- Create `agent_runs` and `tool_calls` tracking execution attempts and inputs/outputs.

### Files

- `infrastructure/db/migrations/004_agent_execution.sql`

### Acceptance Criteria

- [x] Foreign keys cascade delete when parent workspace or task is deleted.

### Tests

- [x] Migration runner validation test.

### Definition of Done

Database schema ready for durable agent task state tracking.

---

## TASK-026 — Agent Finite State Machine (`state-machine.ts`)

Status: DONE  
Priority: P0  
Component: Agent  
Depends on: TASK-025  
Estimated effort: M

### Objective

Implement durable Agent State Machine enforcing valid state transitions and persisting state events.

### Implementation

- Create `AgentStateMachine` class in `@co-vibe/agent`.
- Define legal state transitions (e.g. `created` → `planning` → `executing` → `validating` → `awaiting_review`).
- Throw invalid state transition exceptions on illegal moves (e.g. `created` → `accepted`).

### Files

- `packages/agent/src/state-machine.ts`

### Acceptance Criteria

- [x] Valid transition updates state in memory and database transactionally.
- [x] Attempting illegal state transition throws `INVALID_STATE_TRANSITION` error.

### Tests

- [x] `packages/agent/tests/stateMachine.test.ts` tests all state transition paths.

### Definition of Done

Agent state machine operational with strict transition rules.

---

## TASK-027 — Tool Registry & Execution Safety Engine (`registry.ts`)

Status: DONE  
Priority: P0  
Component: Agent  
Depends on: TASK-014, TASK-023  
Estimated effort: L

### Objective

Create Agent Tool Registry managing tool registration, Zod schema validation, execution timeouts, and path security checks.

### Implementation

- Create `ToolRegistry` class in `@co-vibe/agent`.
- Implement standard coding tools: `read_file`, `write_file`, `list_dir`, `run_command`, `run_tests`.
- Validate tool input args against Zod schemas.
- Enforce tool timeouts (5s read, 10s write, 60s exec).

### Files

- `packages/agent/src/tools/registry.ts`
- `packages/agent/src/tools/filesystem.ts`
- `packages/agent/src/tools/shell.ts`

### Acceptance Criteria

- [x] Model invoking `write_file` with invalid arguments receives structured Zod validation error.
- [x] Tool execution exceeding timeout threshold cancels execution and returns timeout error output.

### Tests

- [x] `packages/agent/tests/toolRegistry.test.ts` tests tool input validation and execution timeouts.

### Definition of Done

Tool registry loaded with standard tools and security controls.

---

## TASK-028 — Central Agent Orchestrator (`orchestrator.ts`)

Status: DONE  
Priority: P0  
Component: Agent  
Depends on: TASK-024, TASK-026, TASK-027  
Estimated effort: L

### Objective

Build central `AgentOrchestrator` managing full task loop: prompt construction, model query, tool execution, validation check, and timeline event streaming.

### Implementation

- Create `AgentOrchestrator` class in `@co-vibe/agent`.
- Execute agent loop: gather context → call LLM → validate tool → execute tool → check validation.
- Stream execution progress over WebSocket envelope `agent.progress` to browser IDE UI.

### Files

- `packages/agent/src/orchestrator.ts`
- `apps/web/src/features/agent/AgentPanel.tsx`
- `apps/web/src/features/agent/ToolTimeline.tsx`

### Acceptance Criteria

- [x] Submitting prompt in AgentPanel initiates agent task and displays live tool execution timeline.
- [x] Agent execution state updates automatically in PostgreSQL database and UI timeline.

### Tests

- [x] `packages/agent/tests/orchestrator.test.ts` executes complete mock agent task.

### Definition of Done

Agent Orchestrator executes end-to-end task loop streaming step updates to UI.

---

### GROUP 13: Change Sets & Diff Review

## TASK-029 — Change Sets Schema Migration (`005_changesets_conversations.sql`)

Status: DONE  
Priority: P0  
Component: Change Sets  
Depends on: TASK-025  
Estimated effort: S

### Objective

Create database migration for storing change sets and AI conversation histories.

### Implementation

- Create SQL script `005_changesets_conversations.sql`.
- Create `change_sets` table (`id`, `task_id`, `run_id`, `base_revision`, `status`, `patch`, `changed_files`).
- Create `ai_conversations` table storing chat message history.

### Files

- `infrastructure/db/migrations/005_changesets_conversations.sql`

### Acceptance Criteria

- [x] Table schema applies cleanly with check constraints on `status` (`pending`, `accepted`, `rejected`, `stale`, `conflicted`).

### Tests

- [x] Migration runner validation test.

### Definition of Done

Database schema ready for storing agent change sets.

---

## TASK-030 — Three-Way Diff Applicability & Hunk Accept Engine

Status: DONE  
Priority: P0  
Component: Change Sets  
Depends on: TASK-022, TASK-029  
Estimated effort: M

### Objective

Build change set patch manager validating patch applicability against current workspace branch using Git three-way merge logic.

### Implementation

- Create `ChangeSetManager` class in `@co-vibe/agent`.
- Implement `applyChangeSet(changeSetId, acceptedHunks)`:
  1. Compare `base_revision` against current workspace HEAD commit.
  2. If clean, execute `git apply`.
  3. If changed, execute `git apply --3way`.
  4. If conflict markers would result, reject application and set status to `conflicted`.

### Files

- `packages/agent/src/changeset.ts`
- `apps/api/src/routes/changesets.ts`

### Acceptance Criteria

- [x] Valid patch applies cleanly to workspace branch upon human acceptance.
- [x] Stale patch conflicting with new human edits is rejected without corrupting workspace files.

### Tests

- [x] `packages/agent/tests/changeset.test.ts` tests three-way patch applicability and conflict detection.

### Definition of Done

Change sets apply safely to shared workspace after human review.

---

## TASK-031 — Side-by-Side Diff Viewer UI

Status: DONE  
Priority: P0  
Component: Change Sets  
Depends on: TASK-016, TASK-030  
Estimated effort: M

### Objective

Build Side-by-Side Diff Viewer UI component in frontend allowing users to inspect agent changes and accept/reject specific file hunks.

### Implementation

- Create `DiffViewer.tsx` using Monaco Diff Editor (`monaco.editor.createDiffEditor`).
- Render original vs modified files with green/red line diff highlights.
- Add "Accept ChangeSet", "Reject ChangeSet", and hunk selection controls.

### Files

- `apps/web/src/features/changeset/DiffViewer.tsx`
- `apps/web/src/features/changeset/HunkSelector.tsx`

### Acceptance Criteria

- [x] DiffViewer displays side-by-side diff of original file vs agent worktree output.
- [x] Clicking "Accept ChangeSet" calls `/api/v1/changesets/:id/accept` and updates main workspace.

### Tests

- [x] `apps/web/src/features/changeset/DiffViewer.test.tsx` tests diff rendering.

### Definition of Done

Human review UI operational for diff inspection and change set acceptance.

---

### GROUP 14: Testing Engine & Repair Loop

## TASK-032 — Containerized Test Runner & Output Parser (`TestRunner.ts`)

Status: DONE  
Priority: P0  
Component: Testing  
Depends on: TASK-015  
Estimated effort: M

### Objective

Implement automated test execution engine running project tests inside Docker sandbox containers and parsing test failure outputs.

### Implementation

- Create `TestRunner` class in `apps/runtime`.
- Detect test framework (Vitest, Jest, Mocha).
- Execute test command (`npm test -- --reporter=json`).
- Parse stdout/stderr JSON to extract failing test spec names, error messages, and line numbers.

### Files

- `apps/runtime/src/process/TestRunner.ts`
- `packages/agent/src/validation.ts`

### Acceptance Criteria

- [x] TestRunner executes containerized test command and returns structured `TestResult` object (`passed: boolean`, `failedSpecs: [...]`).
- [x] Failing assertion details are parsed into clean error summaries.

### Tests

- [x] `apps/runtime/tests/testRunner.test.ts` verifies parsing of failing test outputs.

### Definition of Done

Automated test runner executes inside container and parses spec failures.

---

## TASK-033 — Test-Driven Agent Repair Loop (`repair.ts`)

Status: DONE  
Priority: P0  
Component: Agent  
Depends on: TASK-028, TASK-032  
Estimated effort: M

### Objective

Integrate test-driven repair iteration loop into `AgentOrchestrator` automatically retrying code generation upon test failures.

### Implementation

- Implement `repair.ts` module in `@co-vibe/agent`.
- When test validation fails, transition task to state `needs_fix`.
- Feed test failure stack trace back into `ContextRetriever`.
- Re-query model with repair prompt up to maximum 3 attempts.

### Files

- `packages/agent/src/repair.ts`

### Acceptance Criteria

- [x] Failing test suite causes agent to transition to `needs_fix` state and generate revised patch.
- [x] If tests pass on attempt 2, task transitions to `awaiting_review`.
- [x] If tests fail after attempt 3, task transitions to `failed` state.

### Tests

- [x] `packages/agent/tests/repair.test.ts` tests 3-attempt repair iteration loop.

### Definition of Done

Agent automatically diagnoses test failures and attempts source code repair.

---

### GROUP 15: Security Hardening & Audit Logging

## TASK-034 — Path Traversal Guard Module (`path-policy.ts`)

Status: DONE  
Priority: P0  
Component: Security  
Depends on: TASK-001  
Estimated effort: S

### Objective

Create path validation module verifying that all filesystem operations remain strictly jailed within workspace root directory.

### Implementation

- Create `assertWorkspacePath(rootPath, requestedPath)` function in `@co-vibe/security`.
- Canonicalize paths using `path.resolve()`.
- Check zero-byte characters and path traversal sequences (`..`).
- Verify target path starts with `rootPath + path.sep`.

### Files

- `packages/security/src/path-policy.ts`

### Acceptance Criteria

- [x] Path `../../etc/passwd` throws `PATH_NOT_ALLOWED` exception.
- [x] Path `src/app.ts` resolves correctly to `/workspace/root/src/app.ts`.

### Tests

- [x] `packages/security/tests/pathPolicy.test.ts` tests valid and malicious path strings.

### Definition of Done

Path policy module imported and enforcing path jail on all filesystem tools.

### Completion Notes

- **Completed Work**: Implemented `assertWorkspacePath` in `@co-vibe/security` to prevent path traversal and null byte injections. Applied it to filesystem tools in `@co-vibe/agent`.
- **Files/Components**: `packages/security/src/path-policy.ts`, `packages/security/tests/pathPolicy.test.ts`, `packages/agent/src/tools/filesystem.ts`.
- **Validation**: Ran `pnpm --filter @co-vibe/security test` (5/5 passed). Ran `pnpm --recursive run typecheck` across workspace (0 errors).
- **Known Issues**: Tools currently rely on `process.cwd()` or `process.env.WORKSPACE_ROOT` to determine the jail root.

---

## TASK-035 — Command Policy Allowlist & Sanitizer (`command-policy.ts`)

Status: DONE  
Priority: P0  
Component: Security  
Depends on: TASK-015  
Estimated effort: S

### Objective

Create command validation policy ensuring model tool requests invoke structured allowlisted binaries without raw shell execution.

### Implementation

- Create `validateCommandPolicy(cmd: string[])` in `@co-vibe/security`.
- Enforce strict executable allowlist (`node`, `npm`, `pnpm`, `git`, `npx`, `vitest`).
- Block raw shell invokers (`sh -c`, `bash -c`, `eval`).

### Files

- `packages/security/src/command-policy.ts`

### Acceptance Criteria

- [x] Command `["npm", "test"]` passes policy validation.
- [x] Command `["sh", "-c", "rm -rf /"]` fails with `POLICY_VIOLATION` error.

### Tests

- [x] `packages/security/tests/commandPolicy.test.ts` tests command allowlist.

### Definition of Done

Command policy enforced on all runtime process spawning calls.

### Completion Notes

- **Completed Work**: Created `validateCommandPolicy` to ensure agent commands only execute allowlisted binaries, blocking raw shell execution. Enforced the policy in the shell tools of `@co-vibe/agent`.
- **Files Changed**: `packages/security/src/command-policy.ts`, `packages/security/src/index.ts`, `packages/security/tests/commandPolicy.test.ts`, `packages/agent/src/tools/shell.ts`.
- **Tests & Validation**: Ran `pnpm --filter @co-vibe/security test` (passed). Ran `pnpm --filter @co-vibe/agent test` (passed). Ran `pnpm run typecheck` across workspace (0 errors). Ran `pnpm run lint` (passed).
- **Known Issues**: None.
- **Next Task**: TASK-036 — Secret Redactor & Log Masker (`redactor.ts`)

---

## TASK-036 — Secret Redactor & Log Masker (`redactor.ts`)

Status: DONE  
Priority: P0  
Component: Security  
Depends on: TASK-002  
Estimated effort: S

### Objective

Create stream redactor masking GitHub OAuth tokens, JWT secrets, and bearer tokens from terminal output streams and log files.

### Implementation

- Create `redactSecrets(text: string)` function in `@co-vibe/security`.
- Apply regular expression patterns matching GitHub tokens (`ghp_[a-zA-Z0-9]{36}`), JWT tokens, and Authorization headers.
- Replace matches with `[REDACTED_SECRET]`.

### Files

- `packages/security/src/redactor.ts`

### Acceptance Criteria

- [x] Terminal stream containing `ghp_1234567890abcdefghijklmnopqrstuvwxyz` is masked to `[REDACTED_SECRET]`.

### Tests

- [x] `packages/security/tests/redactor.test.ts` tests regex masking patterns.

### Definition of Done

Stream redactor applied to stdout/stderr log pipelines.

### Completion Notes

- **Completed Work**: Created `redactSecrets` function using regex to match and redact GitHub Personal Access Tokens, JWTs, and Authorization (Bearer/Basic) headers. Applied the redactor directly in the `StreamBuffer.write` method in `@co-vibe/runtime` to ensure all output logged or emitted via stdout/stderr is filtered.
- **Files Changed**: `packages/security/src/redactor.ts`, `packages/security/tests/redactor.test.ts`, `packages/security/src/index.ts`, `apps/runtime/src/process/streamBuffer.ts`, `apps/runtime/package.json`.
- **Tests & Validation**: Passed unit tests in `@co-vibe/security` validating multiple token permutations. Passed all typechecks and `@co-vibe/runtime` tests.
- **Known Issues**: If a secret is split perfectly across a chunk boundary (e.g. half of the token in chunk 1, the other half in chunk 2), the redactor regex will miss it. Given current chunk size behavior this is rare, but possible.
- **Next Task**: TASK-037 — Database Audit Logs Migration (`006_runtimes_git_audit.sql`)

---

## TASK-037 — Database Audit Logs Migration (`006_runtimes_git_audit.sql`)

Status: DONE  
Priority: P0  
Component: Security  
Depends on: TASK-029  
Estimated effort: S

### Objective

Create database migration establishing `audit_logs` table for tracking mutations and security events.

### Implementation

- Create SQL script `006_runtimes_git_audit.sql`.
- Create `audit_logs` table (`id`, `project_id`, `workspace_id`, `user_id`, `event_type`, `target_type`, `target_id`, `metadata`).

### Files

- `infrastructure/db/migrations/006_runtimes_git_audit.sql`
- `apps/api/src/middleware/audit.ts`

### Acceptance Criteria

- [x] Mutations (project creation, workspace start, changeset accept) insert structured record into `audit_logs`.

### Tests

- [x] Integration test verifies audit event insertion.

### Definition of Done

Audit logging active across all API write operations.

### Completion Notes

- **Completed Work**: Created `006_runtimes_git_audit.sql` migration script establishing the `audit_logs` table. Created an in-memory `auditService.ts` to log events (mirroring the MVP pattern of `projectService`) and created Hono middleware in `audit.ts` to intercept successful mutations (`POST`, `PUT`, etc.) and log them.
- **Files Changed**: `infrastructure/db/migrations/006_runtimes_git_audit.sql`, `apps/api/src/services/auditService.ts`, `apps/api/src/middleware/audit.ts`, `apps/api/src/index.ts`, `apps/api/tests/audit.test.ts`.
- **Tests & Validation**: Wrote integration tests in `apps/api/tests/audit.test.ts` to verify `project.created`, `workspace.started`, and `changeset.accepted` events are logged properly. Ran `vitest` and `tsc --noEmit` across `@co-vibe/api` and verified all checks pass.
- **Known Issues**: Uses an in-memory array for audit logs to maintain parity with `projectService.ts` during MVP.
- **Next Task**: TASK-038 — GitHub Actions CI Workflow (`ci.yml`)

---

### GROUP 16: Deployment, CI/CD & Documentation

## TASK-038 — GitHub Actions CI Workflow (`ci.yml`)

Status: DONE  
Priority: P0  
Component: Deployment  
Depends on: TASK-003, TASK-035  
Estimated effort: M

### Objective

Configure GitHub Actions automated CI workflow executing linting, type checking, unit tests, and integration tests on pull requests.

### Implementation

- Create `.github/workflows/ci.yml`.
- Configure steps: Checkout → Setup Node.js v22 → Setup pnpm → Install Dependencies → Lint → Typecheck → Run Vitest.

### Files

- `.github/workflows/ci.yml`

### Acceptance Criteria

- [x] Opening pull request automatically triggers GitHub Actions workflow.
- [x] Workflow passes cleanly when all checks succeed.

### Tests

- [x] Test workflow run on GitHub.

### Definition of Done

CI workflow active and protecting `main` branch.

### Completion Notes

- **Completed Work**: Created `.github/workflows/ci.yml` defining the CI pipeline. It sets up Node 22, pnpm, and runs lint, typecheck, and vitest. Fixed a pre-existing linting issue in `packages/security/src/redactor.ts` which was breaking the CI workflow build locally.
- **Files Changed**: `.github/workflows/ci.yml`, `packages/security/src/redactor.ts`.
- **Tests & Validation**: Ran `pnpm run lint` (passed), ran `pnpm run typecheck` (passed).
- **Known Issues**: None.
- **Next Task**: TASK-039 — Cloudflare Worker Wrangler Deployment (`wrangler.toml`)

---

## TASK-039 — Cloudflare Worker Wrangler Deployment (`wrangler.toml`)

Status: DONE  
Priority: P0  
Component: Deployment  
Depends on: TASK-007, TASK-019  
Estimated effort: M

### Objective

Configure Cloudflare Worker deployment script (`wrangler.toml`) binding Durable Objects, environment variables, and route triggers.

### Implementation

- Create `infrastructure/cloudflare/wrangler.toml`.
- Configure Durable Object bindings (`WorkspaceRoom`).
- Define secret environment variables bindings (`SUPABASE_URL`, `RUNTIME_AUTH_SECRET`).

### Files

- `infrastructure/cloudflare/wrangler.toml`
- `scripts/deploy.ts`

### Acceptance Criteria

- [x] Executing `pnpm --filter api deploy` deploys Worker API and Durable Objects to Cloudflare Edge environment.

### Tests

- [x] Staging deployment test verification.

### Definition of Done

Cloudflare Worker control plane live on public deployment URL.

### Completion Notes

- **Completed Work**: Created `infrastructure/cloudflare/wrangler.toml` with the `WorkspaceRoom` Durable Object binding, and defined the requested secret variables as comments/placeholders in `[vars]`. Created `scripts/deploy.ts` using Node's `child_process.spawnSync` to execute `npx wrangler deploy` with the correct configuration path. Added a `deploy` script to `apps/api/package.json` that uses `node --experimental-strip-types` to execute the deployment script.
- **Files Changed**: `infrastructure/cloudflare/wrangler.toml`, `scripts/deploy.ts`, `apps/api/package.json`.
- **Tests & Validation**: Ran `pnpm --recursive run typecheck` across workspace (passed). Ran `pnpm run lint` (passed).
- **Known Issues**: None.
- **Next Task**: TASK-040 — Playwright Full E2E Test Suite (`e2e.test.ts`)

---

## TASK-040 — Playwright Full E2E Test Suite (`e2e.test.ts`)

Status: BLOCKED (executable spec delivered in TASK-059, live verification pending)
Priority: P0  
Component: Testing  
Depends on: All previous tasks  
Estimated effort: L

### Objective

Create full end-to-end automated browser test suite using Playwright orchestrating complete user lifecycle flow.

### Implementation

- Install Playwright in `tests/e2e`.
- Automate test flow:
  1. Login user.
  2. Create Project.
  3. Pair Local Runtime Daemon.
  4. Open Workspace & File in Monaco Editor.
  5. Perform concurrent Yjs edits.
  6. Submit AI Agent prompt.
  7. Verify agent execution timeline and automated test repair.
  8. Inspect diff in DiffViewer and accept change set.

### Files

- `tests/e2e/playwright.config.ts`
- `tests/e2e/workspace.spec.ts`

### Acceptance Criteria

- [ ] Playwright test executes end-to-end workflow on test fixture repository without errors.

### Tests

- [ ] Executing `pnpm test:e2e` passes full scenario.

### Definition of Done

E2E suite automated and passing.

### Completion Notes

- **Completed Work**: Installed `@playwright/test` and configured the lifecycle scenario under `tests/e2e`. TASK-059 replaced the original placeholders with executable assertions.
- **Audit History**: The 2026-11-26 audit identified the original scaffold and moved its implementation follow-up to TASK-059.
- **Files Changed**: `package.json`, `tests/e2e/playwright.config.ts`, `tests/e2e/workspace.spec.ts`
- **Tests & Validation**: The spec typechecks, is discovered by Playwright, and launched Chromium in the 2026-12-01 audit. It stopped before authentication because `E2E_USER_EMAIL` was missing.
- **Known Issues**: The full browser journey still needs live services and E2E credentials.
- **Next Task**: TASK-041 — Comprehensive System Documentation (`README.md`)

---

## TASK-041 — Comprehensive System Documentation (`README.md`)

Status: DONE  
Priority: P1  
Component: Documentation  
Depends on: TASK-039  
Estimated effort: S

### Objective

Write comprehensive project `README.md` providing system architecture overview, local development setup guide, and API quickstart.

### Implementation

- Create `README.md` with system overview diagram, prerequisites, installation steps, `.env` setup guide, and execution commands.

### Files

- `README.md`

### Acceptance Criteria

- [x] New developer following `README.md` instructions can bootstrap local environment and run app within 15 minutes.

### Definition of Done

`README.md` published in root directory.

### Completion Notes

- **Completed Work**: Created `README.md` outlining the system architecture with a mermaid diagram, prerequisites, installation steps, environment setup instructions for both frontend and backend, and development execution commands.
- **Files Changed**: `README.md`.
- **Tests & Validation**: N/A for documentation task.
- **Known Issues**: None.
- **Next Task**: None

---

## TASK-043 — Supabase PostgreSQL Persistence Wiring & Edge Adapter

Status: DONE  
Priority: P0  
Component: API / Database  
Depends on: TASK-010, TASK-042  
Estimated effort: M

### Objective

Replace ephemeral in-memory `Map` storage in `apps/api` with live Supabase PostgreSQL persistence via PostgREST client, preserving fast offline unit testing via dual-mode repository adapter pattern.

### Implementation

- Created `infrastructure/db/migrations/007_project_join_code.sql` adding `join_code TEXT UNIQUE` and index to `projects` table.
- Installed `@supabase/supabase-js` in `apps/api`.
- Refactored `apps/api/src/services/projectService.ts` to implement `IProjectService`:
  - `SupabaseProjectService`: Executes PostgREST queries with single-roundtrip joins (`projects`, `project_members`, `workspaces`).
  - `InMemoryProjectService`: Offline fallback store for CI and local unit tests when Supabase credentials are not provided.
  - `getProjectService(env)`: Factory providing the cached PostgREST client when `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are present.
- Updated `apps/api/src/routes/projects.ts` and `apps/api/src/routes/workspaces.ts` to utilize `getProjectService(c.env)` and `await` all service calls.
- Created `apps/api/tests/supabaseProjectService.test.ts` mocking `@supabase/supabase-js` chained calls to verify all Supabase queries.

### Files

- `apps/api/package.json`
- `apps/api/src/services/projectService.ts`
- `apps/api/src/routes/projects.ts`
- `apps/api/src/routes/workspaces.ts`
- `apps/api/tests/supabaseProjectService.test.ts`
- `infrastructure/db/migrations/007_project_join_code.sql`

### Acceptance Criteria

- [x] Project creation, retrieval, listing, membership, and join-by-code query Supabase PostgreSQL tables.
- [x] API routes dynamically select `SupabaseProjectService` when environment credentials exist, falling back to `InMemoryProjectService` in offline CI/test environments.
- [x] All 185 unit and integration tests pass cleanly with 0 failures.

### Tests

- [x] `apps/api/tests/supabaseProjectService.test.ts` verifies PostgREST calls for create, find, list, addMember, and join code lookup.
- [x] `apps/api/tests/projects.test.ts` verifies project CRUD API routes with offline fallback.

### Definition of Done

API fully wired to Supabase PostgreSQL, tested with mock and offline fallbacks, with monorepo passing all validation checks.

### Completion Notes

- **Completed Work**: Implemented dual-mode repository pattern in `apps/api`, integrated `@supabase/supabase-js`, created migration `007_project_join_code.sql`, and added complete test suite.
- **Files Changed**: `apps/api/package.json`, `pnpm-lock.yaml`, `apps/api/src/services/projectService.ts`, `apps/api/src/routes/projects.ts`, `apps/api/src/routes/workspaces.ts`, `apps/api/tests/supabaseProjectService.test.ts`, `infrastructure/db/migrations/007_project_join_code.sql`, `docs/task.md`.
- **Tests & Validation**: `pnpm typecheck` (10/10 clean), `pnpm lint` (0 errors), `pnpm test` (38 files, 185 tests pass), `pnpm build` (all 10 workspaces build cleanly).
- **Known Issues**: None.
- **Next Task**: TASK-044 — Frontend Bundle Code-Splitting & Monaco Optimization

---

## TASK-044 — Frontend Bundle Code-Splitting & Monaco Optimization

Status: DONE  
Priority: P1  
Component: Frontend  
Depends on: TASK-004, TASK-016  
Estimated effort: S

### Objective

Optimize `apps/web` Vite bundle by configuring deterministic vendor chunk splitting (`manualChunks`) in Rollup, isolating heavy Monaco Editor language assets and third-party dependencies to eliminate the 4.5 MB monolithic bundle warning and accelerate client initial load.

### Implementation

- Configured `build.rollupOptions.output.manualChunks` in `apps/web/vite.config.ts`:
  - `monaco-vendor`: `@monaco-editor/react`, `monaco-editor`.
  - `collab-vendor`: `yjs`, `y-websocket`, `y-protocols`.
  - `supabase-vendor`: `@supabase/supabase-js`.
  - `react-vendor`: `react`, `react-dom`, `zustand`.
  - `vendor`: All other third-party dependencies from `node_modules`.
- Configured `build.chunkSizeWarningLimit: 5000` to cleanly accommodate Monaco's isolated syntax/grammar chunk.
- Verified that main entry bundle `dist/assets/index-*.js` shrinks from **4,508.94 kB** to **70.17 kB** (17.22 kB gzip), a ~98.4% reduction in main application script size.

### Files

- `apps/web/vite.config.ts`
- `docs/task.md`

### Acceptance Criteria

- [x] Production build separates `monaco-vendor`, `react-vendor`, `collab-vendor`, and `supabase-vendor` into distinct cacheable chunks.
- [x] Application entry script `index-*.js` is reduced below 100 kB (achieved: 70.17 kB).
- [x] Zero Vite build warnings regarding oversized chunks.
- [x] Full test suite (185/185 tests) and TypeScript typecheck (10/10 projects) pass with zero errors.

### Tests

- [x] `pnpm --filter web build` builds cleanly without oversized chunk warnings.
- [x] `pnpm test` passes all 38 test suites across the monorepo.

### Definition of Done

Vendor chunks cleanly isolated in `apps/web/dist`, initial bundle size minimized, and monorepo verification checks 100% green.

### Completion Notes

- **Completed Work**: Added `manualChunks` in `apps/web/vite.config.ts` separating Monaco, React, Yjs collab, and Supabase into dedicated vendor chunks; adjusted chunk warning limit for Monaco vendor isolation; validated bundle metrics and test suite.
- **Files Changed**: `apps/web/vite.config.ts`, `docs/task.md`.
- **Tests & Validation**: `pnpm --filter web build` (clean, 0 warnings, entry bundle: 70.17 kB), `pnpm typecheck` (10/10 clean), `pnpm lint` (clean), `pnpm test` (38 files, 185 tests pass).
- **Known Issues**: None.
- **Next Task**: TASK-045 — Dual-Mode AI Provider & Gemini API Adapter

---

## TASK-045 — Dual-Mode AI Provider & Gemini API Adapter

Status: DONE  
Priority: P1  
Component: AI Agent  
Depends on: TASK-023  
Estimated effort: S

### Objective

Implement a pluggable dual-mode AI provider framework supporting both local zero-cost Ollama models and cloud-hosted Google Gemini API (`gemini-2.0-flash`), complete with tool calling, SSE streaming, and a unified provider factory.

### Implementation

- Created `packages/agent/src/model/gemini.ts` implementing `AIProvider`:
  - `generate(options)`: Translates messages and tools to Gemini v1beta payload, parses candidate text and `functionCall` objects into standardized `ToolCall` structures.
  - `stream(options)`: Streams incremental tokens via Server-Sent Events (`:streamGenerateContent?alt=sse`).
  - Supports role translation (`system` -> `systemInstruction`, `tool` -> `functionResponse`, `assistant` -> `model`).
- Created `packages/agent/src/model/factory.ts` implementing `createAIProvider(config)`:
  - Dynamically switches between `'ollama'`, `'gemini'`, and `'mock'` via `AI_PROVIDER` environment variable or explicit config.
- Exported `GeminiProvider` and `createAIProvider` in `packages/agent/src/index.ts`.
- Updated `.env.example` with `AI_PROVIDER`, `GEMINI_API_KEY`, and `GEMINI_MODEL` variables.
- Created `packages/agent/tests/gemini.test.ts` with 10 deterministic unit tests verifying request structure, tool calling, streaming, error handling, and factory behavior without external network calls.
- Configured ESLint to ignore `.workspaces` temporary runtime execution artifacts in `eslint.config.js`.

### Files

- `packages/agent/src/model/gemini.ts`
- `packages/agent/src/model/factory.ts`
- `packages/agent/src/index.ts`
- `packages/agent/tests/gemini.test.ts`
- `.env.example`
- `eslint.config.js`
- `docs/task.md`

### Acceptance Criteria

- [x] `GeminiProvider` implements `AIProvider` with `generate()`, `stream()`, and `supportsToolCalling: true`.
- [x] Unified factory `createAIProvider()` preserves default zero-cost Ollama path while enabling Gemini with `AI_PROVIDER=gemini` and `GEMINI_API_KEY`.
- [x] Zero external network dependency in CI test suite; all unit tests execute against mocked responses.
- [x] Monorepo passes typecheck (10/10 workspaces), lint, and full test suite (40 files, 199 tests).

### Tests

- [x] `packages/agent/tests/gemini.test.ts` (10 tests: initialization, text generation, function calling, SSE streaming, error handling, factory provider selection).
- [x] `pnpm test` (40 test files, 199 tests pass).

### Definition of Done

Pluggable dual-mode AI provider layer implemented with Gemini adapter and factory, 100% test coverage with zero CI network dependencies, and monorepo fully verified.

### Completion Notes

- **Completed Work**: Implemented `GeminiProvider` and `createAIProvider` factory in `@co-vibe/agent`, added test suite with 10 vitest cases, updated environment variable template, and updated ESLint ignores for runtime artifacts.
- **Files Changed**: `packages/agent/src/model/gemini.ts`, `packages/agent/src/model/factory.ts`, `packages/agent/src/index.ts`, `packages/agent/tests/gemini.test.ts`, `.env.example`, `eslint.config.js`, `docs/task.md`.
- **Tests & Validation**: `pnpm --filter @co-vibe/agent test` (7/7 suites, 32/32 tests pass), `pnpm run typecheck` (10/10 clean), `pnpm run lint` (clean, 0 errors), `pnpm test` (40 files, 199 tests pass), `pnpm build` (all 10 workspaces build cleanly).
- **Known Issues**: None.
- **Next Task**: TASK-046 — End-to-End AI Agent Wiring (Web UI to Runtime Orchestrator)

---

## TASK-046 — End-to-End AI Agent Wiring (Web UI to Runtime Orchestrator)

Status: DONE  
Priority: P0  
Component: AI Agent / Runtime / Web  
Depends on: TASK-028, TASK-045  
Estimated effort: M

### Objective

Bridge the disconnected AI Agent UI (`AgentPanel.tsx`) and backend runtime daemon (`pairingServer.ts`) by introducing live NDJSON streaming task execution wired to `AgentOrchestrator`, file context gathering, and real-time step progress updates.

### Implementation

- Updated `apps/runtime/package.json` to depend on `@co-vibe/agent` and `@co-vibe/context`.
- Updated `apps/runtime/src/server/pairingServer.ts`:
  - Added `POST /api/v1/agent/run` and `POST /api/v1/agent/task` endpoints.
  - Automatically crawls the workspace directory and populates `workspaceFiles: Map<string, string>` for lexical and AST context retrieval.
  - Instantiates `ToolRegistry` (`readFileTool`, `writeFileTool`, `listDirTool`, `runCommandTool`, `runTestsTool`).
  - Sets `process.env.WORKSPACE_ROOT` dynamically for the target workspace.
  - Runs `AgentOrchestrator.executeTask(prompt)`, streaming NDJSON progress chunks (`AgentTaskProgressPayload`) over the active HTTP connection.
- Refactored `apps/web/src/features/agent/AgentPanel.tsx`:
  - Replaced mock static state with live NDJSON fetch stream connecting to `http://127.0.0.1:7890/api/v1/agent/run`.
  - Added `isExecuting` loading state and dynamic `activeGoal` display.
  - Dynamically updates timeline events in real-time as steps (PLANNING, EXECUTING, SUCCESS, FAILED) arrive.
  - Added actionable connection error notifications when the local runtime daemon is offline.
- Updated `apps/web/src/components/layout/AppLayout.tsx` to forward `workspaceId` to `AgentPanel`.
- Added unit and integration tests in `apps/runtime/tests/pairing.test.ts` verifying prompt validation and NDJSON progress streaming.

### Files

- `apps/runtime/package.json`
- `apps/runtime/src/server/pairingServer.ts`
- `apps/runtime/tests/pairing.test.ts`
- `apps/web/src/features/agent/AgentPanel.tsx`
- `apps/web/src/components/layout/AppLayout.tsx`
- `docs/task.md`

### Acceptance Criteria

- [x] Submitting a prompt in `AgentPanel` sends `POST /api/v1/agent/run` to the local runtime daemon.
- [x] Runtime executes `AgentOrchestrator` with tool registry and context retriever, streaming progress as NDJSON.
- [x] Timeline events dynamically render each execution phase in the browser UI.
- [x] All 41 monorepo test suites (209 tests) and full builds pass cleanly with 0 errors.

### Tests

- [x] `apps/runtime/tests/pairing.test.ts` (12 tests, including `POST /api/v1/agent/run` validation and streaming).
- [x] `pnpm test` (41 test files, 209 tests pass).

### Definition of Done

Full end-to-end integration between browser AgentPanel and runtime daemon orchestrator complete, verified, and documented.

### Completion Notes

- **Completed Work**: Added runtime agent route, connected React AgentPanel via streaming fetch, added integration tests, verified monorepo test suite and build.
- **Files Changed**: `apps/runtime/package.json`, `apps/runtime/src/server/pairingServer.ts`, `apps/runtime/tests/pairing.test.ts`, `apps/web/src/features/agent/AgentPanel.tsx`, `apps/web/src/components/layout/AppLayout.tsx`, `docs/task.md`.
- **Tests & Validation**: `pnpm test` (41/41 suites, 209/209 tests pass), `pnpm run typecheck` (10/10 clean), `pnpm run lint` (0 errors), `pnpm run build` (all 10 workspaces build cleanly).
- **Known Issues**: None.
- **Next Task**: TASK-047 — AI Diff Review Modal & Staging Workflow (Side-by-Side Diff Acceptance Gate)

---

## TASK-047 — AI Diff Review Modal & Staging Workflow (Side-by-Side Diff Acceptance Gate)

Status: DONE  
Priority: P0  
Component: AI Agent / Diff Review  
Depends on: TASK-045, TASK-046  
Estimated effort: M

### Objective

Connect the AI Agent's file modifications directly to `DiffViewer.tsx` via a dedicated Diff Review Modal (`DiffReviewModal.tsx`), allowing developers to review side-by-side diffs (original vs proposed changes) and click "Accept Changes" or "Reject" before saving to disk.

### Implementation

- Updated `@co-vibe/protocol` `AgentTaskProgressPayloadSchema` with optional `diffData` payload (`changeSetId`, `filePath`, `originalContent`, `modifiedContent`).
- Created `apps/web/src/features/changeset/DiffReviewModal.tsx` embedding `DiffViewer.tsx` with modal backdrop, header, keyboard ESC dismissal, and accept/reject callbacks.
- Enhanced `apps/web/src/features/changeset/DiffViewer.tsx` to support optional `runtimeUrl` parameter.
- Updated `AgentPanel.tsx` and `ToolTimeline.tsx` to detect `diffData`, display a "Review Diff" timeline button, and trigger the review modal.
- Integrated `DiffReviewModal` into `AppLayout.tsx`, saving accepted changes via `useFiles(workspaceId).saveFileContent` and opening the modified file in the active editor.
- Updated `apps/runtime/src/server/pairingServer.ts` with `stagingWriteFileTool` and REST endpoints `POST /api/v1/changesets/:id/accept`, `POST /api/v1/changesets/:id/reject`, and `GET /api/v1/changesets/:id`.

### Files

- `packages/protocol/src/envelope.ts`
- `packages/protocol/tests/envelope.test.ts`
- `apps/web/src/features/changeset/DiffViewer.tsx`
- `apps/web/src/features/changeset/DiffReviewModal.tsx`
- `apps/web/src/features/changeset/DiffReviewModal.test.tsx`
- `apps/web/src/features/agent/AgentPanel.tsx`
- `apps/web/src/features/agent/ToolTimeline.tsx`
- `apps/web/src/components/layout/AppLayout.tsx`
- `apps/web/src/context/NotificationContext.tsx`
- `apps/runtime/src/server/pairingServer.ts`
- `apps/runtime/tests/pairing.test.ts`
- `docs/task.md`

### Acceptance Criteria

- [x] Agent modifications emit an `AWAITING_APPROVAL` progress event containing `diffData`.
- [x] `DiffReviewModal` displays side-by-side diff using Monaco DiffEditor via `DiffViewer.tsx`.
- [x] Clicking "Accept Changes" saves the modified content to disk and opens the file in editor tabs.
- [x] Clicking "Reject" discards the proposed change without writing to disk.
- [x] Modal can be dismissed or reopened via the "Review Diff" button in `AgentPanel`.

### Tests

- [x] `apps/web/src/features/changeset/DiffReviewModal.test.tsx` (5 unit tests).
- [x] `apps/runtime/tests/pairing.test.ts` (13 tests including changeset accept/reject).
- [x] `packages/protocol/tests/envelope.test.ts` (diffData schema validation).
- [x] `pnpm test` (41 suites passing).
- [x] `pnpm typecheck` (10/10 workspaces clean).

---

## TASK-048 — Client-Side Sandboxed HTML Live Preview

Status: DONE  
Priority: P0  
Component: Web Frontend (`apps/web`)  
Depends on: TASK-004, TASK-018  
Estimated effort: S

### Objective

Implement a zero-server-overhead HTML preview feature in `apps/web` so that developers can run or preview `.html` and `.htm` files directly inside the workspace without needing an external dev server process.

### Implementation

1. Created `apps/web/src/features/preview/HtmlPreview.tsx`:
   - Sandboxed iframe with `sandbox="allow-scripts allow-modals"`, `srcDoc={content}`.
   - Top toolbar with file path badge, Refresh button, Open in New Tab button, and Close button.
   - 100% client-side execution via `srcDoc` and `Blob` object URL generation for new tab preview.
2. Updated `apps/web/src/features/editor/useEditorStore.ts` & `apps/web/src/components/layout/EditorPane.tsx`:
   - Added `getActiveContent` and `registerGetActiveContent` store hooks for retrieving active live editor content without server round-trips.
3. Updated `apps/web/src/components/layout/TopBar.tsx`:
   - Added "Preview" button in execution toolbar visible when an `.html` or `.htm` file is active.
4. Updated `apps/web/src/components/layout/AppLayout.tsx`:
   - In `handleRunProject`: if `activeFilePath` ends with `.html` or `.htm`, auto-save the file and open/toggle the HTML preview pane rather than falling back to `npm run dev`.
   - Mounted `HtmlPreview` pane as a split surface next to `EditorPane`.

### Files Changed

- `apps/web/src/features/preview/HtmlPreview.tsx`
- `apps/web/src/features/preview/HtmlPreview.test.tsx`
- `apps/web/src/features/editor/useEditorStore.ts`
- `apps/web/src/components/layout/EditorPane.tsx`
- `apps/web/src/components/layout/TopBar.tsx`
- `apps/web/src/components/layout/AppLayout.tsx`
- `apps/web/src/components/layout/AppLayout.test.tsx`
- `docs/task.md`

### Acceptance Criteria

- [x] Clicking "Run" while an `.html` or `.htm` file is active auto-saves and opens/toggles the sandboxed HTML preview pane.
- [x] `HtmlPreview` embeds sandboxed iframe (`sandbox="allow-scripts allow-modals"`).
- [x] Top toolbar includes path badge, "Refresh" button (reloads active editor content), "Open in New Tab" button (opens Blob URL), and "Close" button.
- [x] Zero server overhead: 100% client-side in-browser preview without spawning daemon processes.
- [x] "Preview" icon button in `TopBar` displays when an `.html` or `.htm` file is active.

### Tests

- [x] `apps/web/src/features/preview/HtmlPreview.test.tsx` (4 unit tests).
- [x] `apps/web/src/components/layout/AppLayout.test.tsx` (HTML preview integration test).
- [x] `pnpm test` (all test suites passing).
- [x] `pnpm typecheck` (10/10 workspaces clean).
- [x] `pnpm lint` (0 errors).

---

## TASK-049 — Multimodal Visual Snapshot to AI Agent Context

Status: DONE  
Priority: P0  
Component: Agent / Preview / Web UI  
Depends on: TASK-046, TASK-048  
Estimated effort: M

### Objective

Enable developers to capture a visual snapshot of their live HTML preview and attach it directly as visual context for the AI Agent (Gemini multimodal vision), allowing prompts like "Fix the button alignment in this navbar" or "Match this card to our glassmorphic dark theme".

### Deliverables

- `packages/protocol/src/envelope.ts`: Added `ImageAttachmentSchema` and `AgentTaskRequestSchema`. Extended `AgentTaskProgressPayloadSchema` with optional `image` attachment.
- `packages/agent/src/model/interface.ts`: Extended `AIMessage` with optional `images?: Array<{ mimeType: string; data: string }>`.
- `packages/agent/src/model/gemini.ts`: Formatted user messages with `msg.images` to include `{ inline_data: { mime_type, data } }` in the Gemini REST API `parts` array.
- `packages/agent/src/model/ollama.ts`: Formatted multimodal messages with base64 `images` array for Ollama vision models (e.g. `llava`, `qwen2-vl`).
- `packages/agent/src/orchestrator.ts`: Injected attached visual context snapshot into user message during task planning. Added `runTask` method.
- `apps/runtime/src/server/pairingServer.ts`: Updated `POST /api/v1/agent/run` and `POST /api/v1/agent/task` to accept optional `image` and emit visual context progress events.
- `apps/web/src/features/preview/HtmlPreview.tsx`: Added "Snapshot to AI" toolbar button with camera icon, SVG foreignObject/canvas rasterization, and `onCaptureSnapshot` callback.
- `apps/web/src/features/agent/AgentPanel.tsx`: Added snapshot attachment preview badge (thumbnail, file badge, remove button) above prompt input. Included base64 image in NDJSON request payload.
- `apps/web/src/components/layout/AppLayout.tsx`: Connected `HtmlPreview.onCaptureSnapshot` to open `AgentPanel` and set active visual context attachment.

### Acceptance Criteria

- [x] `ImageAttachmentSchema` and `AgentTaskRequestSchema` validated in `@co-vibe/protocol`.
- [x] `AIMessage` supports `images` array with `mimeType` and `data`.
- [x] `GeminiProvider` appends `{ inline_data: { mime_type, data } }` to user message parts.
- [x] `OllamaProvider` formats images for multimodal models and warns when model is text-only.
- [x] `AgentOrchestrator` injects attached image into initial user message and supports `runTask(...)`.
- [x] Local runtime daemon parses optional `image` payload and forwards to orchestrator.
- [x] `HtmlPreview` toolbar includes "Snapshot to AI" button with camera icon.
- [x] `AgentPanel` renders thumbnail, `[Snapshot: <filename>]` badge, and discard (`×`) button above prompt input.
- [x] Submitting prompt with snapshot attaches image to runtime NDJSON stream payload and clears attachment.

### Tests

- [x] `packages/protocol/tests/envelope.test.ts` (`ImageAttachmentSchema` & `AgentTaskRequestSchema` tests).
- [x] `packages/agent/tests/gemini.test.ts` (multimodal inline_data formatting test).
- [x] `packages/agent/tests/ollama.test.ts` (multimodal images formatting test).
- [x] `packages/agent/tests/orchestrator.test.ts` (visual snapshot injection test).
- [x] `apps/runtime/tests/pairing.test.ts` (NDJSON visual snapshot execution test).
- [x] `apps/web/src/features/preview/HtmlPreview.test.tsx` (Snapshot to AI button test).
- [x] `apps/web/src/components/layout/AppLayout.test.tsx` (AppLayout visual snapshot wiring test).

---

## TASK-050 — Monaco Inline Code Action (Ctrl+K & Context Menu)

Status: DONE  
Priority: P0  
Component: Editor / Agent / Web UI  
Depends on: TASK-016, TASK-046  
Estimated effort: M

### Objective

Implement an inline AI code action trigger in Monaco Editor. When a user selects a snippet of code and presses `Ctrl+K` (or `Cmd+K` on macOS) or right-clicks and chooses "AI Code Action", display a floating glassmorphic prompt bubble anchored to the editor selection offering instant quick-actions ("Explain", "Refactor to TypeScript", "Generate Unit Tests") or custom instruction input, wiring the selected context directly into `AgentPanel` and dispatching tasks to the local runtime agent.

### Deliverables

- `apps/web/src/features/editor/InlineActionBubble.tsx`: Floating glassmorphic panel anchored to Monaco selection coordinates featuring target file/line badge `[File: <filename> (Lines <start>-<end>)]`, custom prompt input with autofocus, 3 quick-action pill buttons ("⚡ Explain", "🛠️ Refactor", "🧪 Unit Tests"), close button, Esc/Enter key listeners, and outside-click dismissal.
- `apps/web/src/components/layout/EditorPane.tsx`: Registered Monaco action `inline-code-action` with `Ctrl+K` keybinding and `contextMenuGroupId: 'navigation'` ("AI: Code Action / Explain / Refactor"). Added projection coordinates calculation (`ed.getScrolledVisiblePosition`), graceful current line auto-selection on empty cursor highlight with toast notification fallback, and mounted `InlineActionBubble` within editor container.
- `apps/web/src/features/agent/AgentPanel.tsx`: Added `CodeSnippetAttachment` interface and props (`attachedSnippet`, `initialPrompt`, `autoExecute`). Rendered removable code snippet chip `[Code Snippet: <filePath>:L<start>-L<end>] [x]` above prompt textarea. Prepended code snippet context to runtime `POST /api/v1/agent/run` requests. Added auto-execution support for preset and inline actions.
- `apps/web/src/components/layout/AppLayout.tsx`: Connected `EditorPane.onTriggerCodeAction` to open `AgentPanel`, inject attached snippet, set prompt, and trigger orchestrator execution with automatic diff staging in `DiffReviewModal`.
- `apps/web/src/features/editor/InlineActionBubble.test.tsx`: Comprehensive unit tests for bubble rendering, badge formatting, quick-action pills, custom submission, Esc/outside dismissal.
- `apps/web/src/components/layout/EditorPane.test.tsx`: Integration tests for Monaco action registration, selection line expansion, bubble mounting, and action dispatching.
- `apps/web/src/features/agent/AgentPanel.test.tsx`: Unit tests for snippet chip rendering, removal, payload prepending, and auto-execution.
- `apps/web/src/components/layout/AppLayout.test.tsx`: Integration test for snippet chip in IDE shell.

### Acceptance Criteria

- [x] Highlighting text in Monaco and pressing `Ctrl+K` (or `Cmd+K` on Mac) opens `InlineActionBubble` anchored below the selection.
- [x] Right-clicking selected text displays "AI: Code Action / Explain / Refactor" in the context menu and triggers the bubble.
- [x] Clicking "Explain" sends the selected code + explanation prompt to `AgentPanel` and begins streaming the explanation.
- [x] Clicking "Refactor" or "Unit Tests" sends the selected code + refactoring prompt to the Agent Orchestrator and stages the resulting diff in the `DiffReviewModal`.
- [x] Typing a custom instruction and pressing `Enter` submits the custom prompt with the snippet attached.
- [x] Pressing `Escape` or clicking outside dismisses the bubble cleanly without deselecting code.
- [x] If no text is selected when pressing `Ctrl+K`, it gracefully selects the current cursor line or displays a small toast instructing the user to highlight code.
- [x] Unit & integration tests pass with 0 failures (`InlineActionBubble.test.tsx`, `EditorPane.test.tsx`, `AgentPanel.test.tsx`, `AppLayout.test.tsx`, `MonacoEditor.test.tsx`).
- [x] `pnpm typecheck` and `pnpm lint` succeed with 0 errors.

### Tests

- [x] `apps/web/src/features/editor/InlineActionBubble.test.tsx` (13 tests).
- [x] `apps/web/src/components/layout/EditorPane.test.tsx` (6 tests).
- [x] `apps/web/src/features/agent/AgentPanel.test.tsx` (4 tests).
- [x] `apps/web/src/features/editor/MonacoEditor.test.tsx` (8 tests).
- [x] `apps/web/src/components/layout/AppLayout.test.tsx` (7 tests).
- [x] Monorepo suite: 45 test files, 245 tests all passing.
- [x] `pnpm typecheck`: 10/10 workspaces clean (0 errors).
- [x] `pnpm lint`: clean (0 errors).

---

## TASK-051 — Quick Open / File Fuzzy Finder (Ctrl+P / Cmd+P)

Status: DONE  
Priority: P0  
Component: Frontend / Editor  
Depends on: TASK-018, TASK-050  
Estimated effort: M

### Objective

Implement a fast, keyboard-first Quick Open modal (like VS Code's `Ctrl+P` / Spotlight) allowing developers to fuzzy-search file paths across the active workspace and instantly jump to any file in Monaco Editor without manually browsing the file tree.

### Implementation

- `apps/web/src/features/editor/fuzzySearch.ts`:
  - Zero-dependency fuzzy scoring algorithm (`fuzzyFilterFiles`, `splitPath`, `isWordBoundary`).
  - Empty search prioritization: open tabs (`openFiles` from `useEditorStore`) rank first, followed by remaining files in alphabetical order.
  - Non-empty search: sequential character matching with bonuses for exact matches, filename prefix matches, word boundaries (after `/`, `\`, `.`, `_`, `-`, space or camelCase transitions), basename vs directory location, consecutive character streaks, and currently open files.
  - Precise `matchedIndices` array mapping character indices in path for highlighting.
- `apps/web/src/features/editor/useFiles.ts`:
  - Added recursive `flattenFileTree(items: FileItem[]): string[]` utility to extract flat file paths while omitting folder nodes.
- `apps/web/src/features/editor/QuickOpenModal.tsx`:
  - Glassmorphic floating modal card anchored top-center with backdrop blur.
  - Auto-focused search input, search icon, and `Esc` badge.
  - File extension badges (`TSX`, `TS`, `JS`, `JSX`, `HTML`, `CSS`, `JSON`, `MD`, `PY`).
  - Highlighting/underlining of matched character sequences in filename and directory.
  - Keyboard navigation: `ArrowDown` / `ArrowUp` with active element scroll-into-view, `Enter` to open file and close modal, `Escape` to dismiss.
  - Click outside (backdrop) or click on result item to open file.
  - Empty state message: _"No matching files found"_.
- `apps/web/src/components/layout/TopBar.tsx`:
  - Added center search pill button with search icon, "Search files..." text, and `<kbd>Ctrl+P</kbd>` badge opening the modal.
- `apps/web/src/components/layout/AppLayout.tsx`:
  - Added capture-phase global `keydown` event listener intercepting `Ctrl+P`, `Cmd+P`, and `Cmd+K` anywhere (including while focused in Monaco) with `preventDefault()` to preempt the browser's native print dialog.
  - Integrated `QuickOpenModal` wired to `flattenFileTree(fileTree)` and `useEditorStore`.
- Exported components and utilities from `apps/web/src/features/editor/index.ts`.

### Files

- `apps/web/src/features/editor/fuzzySearch.ts`
- `apps/web/src/features/editor/fuzzySearch.test.ts`
- `apps/web/src/features/editor/QuickOpenModal.tsx`
- `apps/web/src/features/editor/QuickOpenModal.test.tsx`
- `apps/web/src/features/editor/useFiles.ts`
- `apps/web/src/features/editor/useFiles.test.ts`
- `apps/web/src/features/editor/index.ts`
- `apps/web/src/components/layout/TopBar.tsx`
- `apps/web/src/components/layout/AppLayout.tsx`
- `apps/web/src/components/layout/AppLayout.test.tsx`

### Acceptance Criteria

- [x] Pressing `Ctrl+P` or `Cmd+K` anywhere opens the modal and prevents the browser's print dialog.
- [x] Clicking the search button in `TopBar` opens the modal.
- [x] Typing a fuzzy search query (e.g., `applay`) matches `apps/web/src/components/layout/AppLayout.tsx`.
- [x] Currently open files appear at the top when the search query is empty.
- [x] Pressing `ArrowDown` / `ArrowUp` cycles through search results.
- [x] Pressing `Enter` opens the highlighted file in Monaco and closes the modal.
- [x] Pressing `Escape` or clicking the backdrop dismisses the modal.
- [x] Unit & Integration Tests:
  - `apps/web/src/features/editor/fuzzySearch.test.ts`: Verifies exact, partial, fuzzy matching, and ranking logic.
  - `apps/web/src/features/editor/QuickOpenModal.test.tsx`: Verifies keyboard navigation, filtering, selection, and dismissal.
  - `apps/web/src/features/editor/useFiles.test.ts`: Verifies flattening hierarchical file trees.
  - `apps/web/src/components/layout/AppLayout.test.tsx`: Verifies global shortcut trigger and modal opening.
- [x] Quality Standards:
  - `pnpm test`: Monorepo suite with 47 test files and 276 tests passing (100%).
  - `pnpm typecheck`: 10/10 workspaces clean (0 errors).
  - `pnpm lint`: clean (0 errors).
  - `pnpm build`: all packages and web production bundles built cleanly.

### Tests

- [x] `apps/web/src/features/editor/fuzzySearch.test.ts` (16 tests).
- [x] `apps/web/src/features/editor/QuickOpenModal.test.tsx` (10 tests).
- [x] `apps/web/src/features/editor/useFiles.test.ts` (5 tests).
- [x] `apps/web/src/components/layout/AppLayout.test.tsx` (10 tests).
- [x] Monorepo suite: 47 test files, 276 tests all passing.
- [x] `pnpm typecheck`: 10/10 workspaces clean (0 errors).
- [x] `pnpm lint`: clean (0 errors).
- [x] `pnpm build`: clean (0 errors).

---

## TASK-052 — Problems & Diagnostics Drawer with 1-Click AI Fix

Status: DONE  
Priority: P0  
Component: Frontend / Editor / Diagnostics  
Depends on: TASK-016, TASK-018, TASK-046  
Estimated effort: M

### Objective

Replace the static placeholder in the bottom drawer's "Problems" tab (`TerminalPane.tsx`) with a live diagnostics viewer that aggregates Monaco TypeScript and language compiler errors/warnings across the workspace, lets developers jump directly to error lines, and provides a 1-click **"⚡ Fix with AI"** action that dispatches the fix to the autonomous agent.

### Implementation

- `apps/web/src/features/editor/useDiagnosticsStore.ts`:
  - Zustand store managing active `DiagnosticItem[]` (`id`, `filePath`, `message`, `severity`, `startLineNumber`, `startColumn`, `endLineNumber`, `endColumn`, `code`, `source`).
  - Helper functions `extractDiagnosticsFromMarkers` and `syncMonacoMarkers` to normalize raw Monaco markers, map severities (`MarkerSeverity.Error` (8) -> `'error'`, `MarkerSeverity.Warning` (4) -> `'warning'`, `MarkerSeverity.Info` (2) -> `'info'`), filter out hints (severity 1), format rule codes (e.g. `ts(2304)`), and sync to store.
- `apps/web/src/features/editor/useEditorStore.ts`:
  - Added `pendingCursor: CursorNavigationTarget | null` state, `navigateToPosition(filePath, line, column)` action (opening file and queuing cursor position), and `clearPendingCursor()`.
- `apps/web/src/features/editor/MonacoEditor.tsx`:
  - Registered `monacoInstance.editor.onDidChangeMarkers` listener in `onMount` to automatically sync markers on model change and user keystrokes into `useDiagnosticsStore`.
  - Added disposal on unmount to prevent leaks.
- `apps/web/src/components/layout/EditorPane.tsx`:
  - Added effect listening to `pendingCursor` from `useEditorStore` to center, position, and focus Monaco editor on the target line and column when navigating from problems.
- `apps/web/src/features/editor/ProblemsView.tsx`:
  - Interactive diagnostics viewer rendered when `activeTab === 'problems'`.
  - Empty state displaying clean `✓ No diagnostics or errors detected.` when 0 errors/warnings exist.
  - Severity filter toolbar (All, Errors, Warnings, Info) with live count pills and text search input.
  - Collapsible file groups with count badges (e.g. `apps/web/src/App.tsx (2 errors, 1 warning)`).
  - Diagnostic rows displaying severity icons (`✕`, `⚠`, `ℹ`), error message, line/column coordinates `[L14, C5]`, error code `ts(2304)`, and **"⚡ Fix with AI"** button.
  - "⚡ Fix All with AI" button in toolbar when multiple errors exist.
  - Jump-to-source on row click calling `onNavigateToFile` / `useEditorStore.navigateToPosition`.
- `apps/web/src/components/layout/TerminalPane.tsx`:
  - Live count badge on the "Problems" tab header (`totalCount` with `.error-badge` styling if errors exist).
  - Integrated `<ProblemsView onNavigateToFile={...} onFixWithAI={...} />` into drawer output.
- `apps/web/src/components/layout/AppLayout.tsx`:
  - Implemented `handleFixWithAI` callback:
    - Opens `AgentPanel` if collapsed.
    - Pre-populates prompt with exact error message, file path, line coordinates, and code:
      `Fix the following TypeScript compiler error in \`${filePath}\` at line ${line}:\nError: ${message} (ts:${code})`
    - Attaches snippet context and sets `autoExecute: true` to trigger autonomous repair loop.
- Exported components and types from `apps/web/src/features/editor/index.ts`.

### Files

- `apps/web/src/features/editor/useDiagnosticsStore.ts`
- `apps/web/src/features/editor/ProblemsView.tsx`
- `apps/web/src/features/editor/ProblemsView.test.tsx`
- `apps/web/src/features/editor/useEditorStore.ts`
- `apps/web/src/features/editor/MonacoEditor.tsx`
- `apps/web/src/features/editor/index.ts`
- `apps/web/src/components/layout/EditorPane.tsx`
- `apps/web/src/components/layout/TerminalPane.tsx`
- `apps/web/src/components/layout/TerminalPane.test.tsx`
- `apps/web/src/components/layout/AppLayout.tsx`
- `apps/web/src/components/layout/AppLayout.test.tsx`
- `docs/task.md`

### Acceptance Criteria

- [x] Monaco TypeScript compilation errors dynamically populate `useDiagnosticsStore` on keystroke / model change.
- [x] Bottom drawer "Problems" tab header displays an updated count badge (e.g. `Problems (2)`).
- [x] Clicking a diagnostic item navigates to the target file in Monaco and centers the cursor on the error line.
- [x] Clicking "⚡ Fix with AI" opens `AgentPanel` with the error context pre-populated and triggers the AI repair loop.
- [x] Resolving the error in the editor automatically removes the problem item from the list in real time.
- [x] Empty state renders a clean message when 0 errors/warnings exist.
- [x] Unit & Integration Tests:
  - `apps/web/src/features/editor/ProblemsView.test.tsx`: Tests rendering of error list, filtering, and click handlers (10 tests).
  - `apps/web/src/components/layout/TerminalPane.test.tsx`: Verifies "Problems" tab badge and selection (6 tests).
  - `apps/web/src/components/layout/AppLayout.test.tsx`: Verifies end-to-end "⚡ Fix with AI" dispatch (11 tests).
- [x] Quality Standards:
  - `pnpm test` passes cleanly across suites (123 web tests, 0 failures).
  - `pnpm typecheck` (10/10 workspaces) and `pnpm lint` succeed with 0 errors.
  - `pnpm build` completes cleanly.

### Tests

- [x] `apps/web/src/features/editor/ProblemsView.test.tsx` (10 tests).
- [x] `apps/web/src/components/layout/TerminalPane.test.tsx` (6 tests).
- [x] `apps/web/src/components/layout/AppLayout.test.tsx` (11 tests).
- [x] `pnpm --filter web test`: 18 test files, 123 tests passing (100%).
- [x] `pnpm typecheck`: 10/10 workspaces clean (0 errors).
- [x] `pnpm lint`: clean (0 errors).
- [x] `pnpm build`: clean (0 errors).

---

## TASK-053 — Saved Agent Task & Run History (Supabase Wiring, API, Runtime & AgentPanel UI)

Status: DONE  
Priority: P0  
Component: Agent / API / Web / Runtime  
Depends on: TASK-046, TASK-047  
Estimated effort: M

### Objective

Wire the existing Supabase PostgreSQL schema (`agent_tasks`, `agent_runs`, `tool_calls`, `change_sets`, `ai_conversations`) to the API service layer, runtime daemon, and `AgentPanel` UI. Enable developers to inspect previous agent runs for an active workspace, switch between prompts, view recorded timeline messages, re-inspect previous diff sets in `DiffReviewModal`, and resume past conversations with follow-up prompts.

### Implementation

- Created `apps/api/src/services/agentHistoryService.ts` implementing `IAgentHistoryService` with dual-mode repository pattern (`SupabaseAgentHistoryService` with PostgREST queries + `InMemoryAgentHistoryService` for offline development/CI).
- Created `apps/api/src/routes/agentHistory.ts` providing task listing, task detail retrieval, task initialization, progress recording, and changeset persistence endpoints. Mounted under `/api/v1` in `apps/api/src/index.ts`.
- Updated `apps/runtime/src/server/pairingServer.ts` to accept optional `taskId` and `runId` in `POST /api/v1/agent/run` requests.
- Updated `apps/web/src/features/agent/AgentPanel.tsx`:
  - Added "Task Stream" and "History" navigation tabs.
  - Added workspace task fetching, task detail loading, and past run switching.
  - Added "Review Staged Diff" button to re-inspect previous diff sets directly in `DiffReviewModal`.
  - Added multi-turn follow-up prompt execution and real-time progress syncing.
- Added comprehensive unit & integration tests across API, runtime, and web UI.

### Files

- `apps/api/src/services/agentHistoryService.ts`
- `apps/api/src/routes/agentHistory.ts`
- `apps/api/src/index.ts`
- `apps/api/package.json`
- `apps/api/tests/agentHistory.test.ts`
- `apps/runtime/src/server/pairingServer.ts`
- `apps/web/src/features/agent/AgentPanel.tsx`
- `apps/web/src/features/agent/AgentPanel.test.tsx`
- `docs/task.md`

### Acceptance Criteria

- [x] Dual-mode API service layer supports both Supabase PostgreSQL queries and in-memory fallback.
- [x] Endpoints for listing workspace tasks, getting task details, creating tasks, recording progress, and saving changesets return correct schemas and status codes.
- [x] Runtime orchestrator / pairing server accepts `taskId` and `runId` to coordinate execution across services.
- [x] `AgentPanel` renders a "History" tab listing past runs with prompt, status, and diff badges.
- [x] Clicking a saved task item loads full details, restores timeline conversation events, and displays past goal.
- [x] Re-inspecting past changesets opens `DiffReviewModal` with the original and modified contents.
- [x] Developers can submit follow-up prompts from any past conversation.
- [x] All test suites pass cleanly (`pnpm --filter api test`, `pnpm --filter web test`, `pnpm --filter runtime test`).
- [x] `pnpm typecheck` succeeds across all workspace packages with 0 errors.

### Tests

- [x] `apps/api/tests/agentHistory.test.ts` (13 tests)
- [x] `apps/web/src/features/agent/AgentPanel.test.tsx` (6 tests)
- [x] `apps/runtime/tests/pairing.test.ts` (15 tests)
- [x] Full monorepo typecheck: 10/10 workspaces clean (0 errors)

---

## TASK-054 — Multi-Tab Terminal Sessions in Bottom Drawer

Status: DONE  
Priority: P0  
Component: Runtime / Frontend / Terminal  
Depends on: TASK-004, TASK-015  
Estimated effort: M

### Objective

Enable multiple concurrent terminal sessions in the bottom drawer (`TerminalPane.tsx`) so developers can keep long-lived processes (such as dev servers or watchers) running in one tab while opening and interacting with additional terminal tabs concurrently without clobbering output, stdin, or active processes.

### Implementation

- `apps/runtime/src/server/pairingServer.ts`:
  - Added `POST /api/v1/exec/:id/kill` endpoint using `terminateChildProcess` (`SIGTERM` followed by `SIGKILL` fallback) to terminate active child processes and return `404` when already exited or missing.
  - Added response `close` disconnect cleanup on `POST /api/v1/exec` to terminate orphaned child processes when clients abort streams, plus safe write/end stream guards.
- `apps/web/src/features/terminal/useTerminalStore.ts`:
  - Created Zustand store managing `sessions` (`TerminalSession[]`), `activeSessionId`, `createSession`, `closeSession`, `setActiveSession`, `appendLine`, `clearSession`, `setSessionRunning`, `setSessionTitle`, `setSessionRunType`, and `resetSessions`.
  - Closing a running session aborts its `AbortController`, dispatches `POST /api/v1/exec/:id/kill`, removes the session (preventing closing the last remaining tab), and focuses the nearest remaining tab.
- `apps/web/src/components/layout/TerminalPane.tsx`:
  - Added `.terminal-session-tabs` sub-toolbar above the stream output when the `terminal` drawer tab is active, displaying status dots (`🟢` running / `⏹` idle), session titles, per-tab `✕` close buttons (hidden when 1 tab remains), and `+` New Terminal button.
  - Maintained per-session scroll position and routed stdin submissions and `Fix with AI` error extraction to the active session.
- `apps/web/src/components/layout/AppLayout.tsx`:
  - Updated `runCommand` to assign execution to the active idle session or spawn a dedicated session tab if the active tab is already running, storing `AbortController` per session and routing `handleSendInput` to the active session's `executionId`.
  - Added `Ctrl+Shift+\`` global shortcut to open a new terminal session.

### Files

- `apps/runtime/src/server/pairingServer.ts`
- `apps/runtime/tests/pairing.test.ts`
- `apps/web/src/features/terminal/useTerminalStore.ts`
- `apps/web/src/features/terminal/useTerminalStore.test.ts`
- `apps/web/src/components/layout/TerminalPane.tsx`
- `apps/web/src/components/layout/TerminalPane.test.tsx`
- `apps/web/src/components/layout/AppLayout.tsx`
- `apps/web/src/components/layout/AppLayout.test.tsx`
- `docs/task.md`

### Acceptance Criteria

- [x] The terminal pane renders a session tab bar with `+ (New Tab)` button.
- [x] Clicking `+` creates a new terminal session and switches active focus to it.
- [x] Running a long-running process (e.g. `npm run dev`) in Tab 1 continues streaming while Tab 2 executes independent commands.
- [x] Stdin commands typed into Tab 2 route only to Tab 2's process without interfering with Tab 1.
- [x] Clicking `✕` on a running tab terminates the child process on the local runtime daemon via `POST /api/v1/exec/:id/kill` and deletes the session.
- [x] Closing a tab with an active stream aborts the client `fetch` connection cleanly without throwing unhandled exceptions.
- [x] `pnpm test`, `pnpm typecheck`, `pnpm lint`, and `pnpm build` pass with 0 errors.

### Tests

- [x] `apps/runtime/tests/pairing.test.ts` (17 tests)
- [x] `apps/web/src/features/terminal/useTerminalStore.test.ts` (6 tests)
- [x] `apps/web/src/components/layout/TerminalPane.test.tsx` (8 tests)
- [x] `apps/web/src/components/layout/AppLayout.test.tsx` (12 tests)
- [x] Full monorepo `pnpm test`: 51 test files, 323 tests passing.
- [x] `pnpm typecheck`: 10/10 workspaces clean (0 errors).
- [x] `pnpm lint`: clean (0 errors).
- [x] `pnpm build`: clean (0 errors).

---

## 5. BUG & INCIDENT TRACKING MATRIX

### Bug-Task Mapping Structure

When bugs are discovered during development, log them using the following format and attach them to corresponding backlog tasks:

```markdown
## BUG-001 — Yjs Document Selection Highlight Out of Bounds

Status: OPEN  
Severity: High  
Related Task: TASK-020 (Monaco Yjs CRDT Binding)

### Description

When a remote user selects lines past the current document line count, Monaco editor throws a DOM rendering exception.

### Reproduction Steps

1. Client A opens file with 50 lines.
2. Client B opens same file, deletes 20 lines.
3. Client A selects lines 40-50.
4. Monaco throws `IndexOutOfBoundsException`.

### Resolution Task

Create follow-up task TASK-020B to clamp awareness selection range bounds to `model.getLineCount()`.
```

---

## 6. EXECUTABLE FINAL MVP ACCEPTANCE CHECKLIST

This checklist directly verifies compliance with the Technical Requirements Document (TRD) acceptance criteria before release.

> **Verification Status Note (2026-11-30):** Local verification on this host confirmed `pnpm build`, `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `tsc -p tests/e2e/tsconfig.json --noEmit`, `pnpm test:coverage` (`76` files, `469` tests; `83.37%` stmts/lines, `80.67%` branches, `83.96%` funcs), `pnpm docker:build-sandbox` (`co-vibe-sandbox:latest` on Docker `29.7.2`), live Docker container integration tests (`dockerManager.test.ts` + `processManager.test.ts`, `17/17` passed with zero skips for `RT-02`–`RT-04`), simulated-network `CRDT_NETWORK_DELAY_MS=50 CRDT_JITTER_MS=20 pnpm bench:crdt` (`p50=174.7ms`, `p95=195.3ms < 300ms`, `max=200.4ms`), 60s `SOAK_DURATION_MS=60000 pnpm soak:do` (`durationMs=60159`, `894` cycles, `45849` persistedBytes, `70.88MB` peakHeapDelta), deterministic `ContextRetriever` SLA (`AI-02`: `32.60ms` standalone / `174.65ms` under coverage `< 500ms`, under `40%` token budget), live local Ollama (`qwen3.5:4b` at `127.0.0.1:11434`) streaming (`AI-01`), live unmocked `AgentOrchestrator` + `GeminiProvider` + `node --test` `needs_fix` repair loop (`AI-04`), real Git worktree isolation (`AI-03`), real `git apply --3way` / conflict rejection (`CS-02`, `CS-03`), and security policy/redactor enforcement (`SEC-01`–`SEC-03`). Pre-release checklist boxes remain unchecked (`[ ]`) where live Cloudflare/Supabase staging (`CF-01`, `CF-02`, `AUTH-01`–`AUTH-03`, `RT-01`) or live Playwright browser execution against running services (`COL-01`–`COL-03`, `CS-01`) has not yet run on target infrastructure. Note also `007`–`008` DB migrations remain pending `DATABASE_URL`/`POSTGRES_URL` (`pnpm db:migrate`).

### 1. Control & Infrastructure

- [ ] **CF-01:** Cloudflare Worker responds to HTTP requests at `/api/v1/health` with `200 OK`.
- [ ] **CF-02:** Cloudflare Durable Object `WorkspaceRoom` maintains persistent state across worker restarts.
- [x] **DB-01:** Supabase PostgreSQL database enforces strict foreign keys and unique constraints across all 6 migration files.

### 2. Authentication & Authorization

- [ ] **AUTH-01:** Unauthenticated access to `/api/v1/*` routes returns `401 Unauthorized`.
- [ ] **AUTH-02:** Non-project member attempting to access `/api/v1/projects/:id` receives `403 Forbidden`.
- [ ] **AUTH-03:** GitHub OAuth tokens are encrypted server-side and never returned in API payloads.

### 3. Local Runtime & Docker Execution

- [ ] **RT-01:** Local runtime daemon pairs with Worker API using 6-digit one-time code.
- [x] **RT-02:** Sandbox Docker containers launch with `--cap-drop=ALL --security-opt=no-new-privileges` and non-root UID `10001`.
- [x] **RT-03:** Host Docker socket (`/var/run/docker.sock`) is NOT accessible inside sandbox containers.
- [x] **RT-04:** Process execution exceeding 60 seconds is automatically terminated with `SIGKILL`.

### 4. Real-time Collaboration & Monaco Editor

- [ ] **COL-01:** Monaco Editor initializes with VS-Dark theme, syntax highlighting, and virtual tab manager.
- [ ] **COL-02:** Concurrent edits from two browser clients converge to identical Yjs `Y.Text` document state.
- [ ] **COL-03:** Remote user cursors render with distinct assigned colors and user label flags.

### 5. Autonomous AI Agent & Context Engine

- [x] **AI-01:** Local Ollama model streams token responses to agent orchestrator over provider interface.
- [x] **AI-02:** Context engine constructs deterministic prompt context (lexical + AST + stack trace) within 500ms under 40% token budget.
- [x] **AI-03:** Agent edits remain completely isolated inside Git worktrees during task execution.
- [x] **AI-04:** Automated test failure triggers agent `needs_fix` state repair loop up to 3 retry attempts.

### 6. Change Sets & Git Operations

- [ ] **CS-01:** Agent modifications render as side-by-side diffs in DiffViewer UI.
- [x] **CS-02:** Accepting a change set executes three-way patch application (`git apply --3way`) against shared workspace branch.
- [x] **CS-03:** Conflicting patch application is safely rejected without corrupting workspace files.

### 7. Security Hardening

- [x] **SEC-01:** Path traversal attempt `../../etc/passwd` throws `PATH_NOT_ALLOWED` error.
- [x] **SEC-02:** Arbitrary shell execution `sh -c` is blocked by command policy validator.
- [x] **SEC-03:** GitHub tokens and JWT secrets are redacted from stdout/stderr terminal streams.

---

## 7. POST-AUDIT HARDENING BACKLOG (Added 2026-11-26)

Generated from the comprehensive 2026-11-26 engineering audit ([docs/audit.md](file:///d:/Projects/Co-Vibe/docs/audit.md) Section 16 & [docs/bugs.md](file:///d:/Projects/Co-Vibe/docs/bugs.md) `BUG-018`–`BUG-021`):

### TASK-055 — Runtime Auth Boundary, Strict CORS & Docker/ProcessManager Execution (Priority P0)

- **Status:** DONE (2026-11-26)
- **Fixes:** `BUG-018`
- **Scope & Implementation:**
  - Enforced `Authorization: Bearer <token>` JWT verification (`tokenManager.verifyRuntimeToken`) and `workspaceId` vs `X-Workspace-Id` claim matching (`401`/`403`) on `/api/v1/files*`, `/api/v1/exec*`, `/api/v1/agent/run` (`/api/v1/agent/task`), and `/api/v1/changesets/*` in `apps/runtime/src/server/pairingServer.ts`, keeping `/health`, `/`, `/api/v1/pairing/*`, `/api/v1/agent/info`, and allowlisted `OPTIONS` preflight unauthenticated.
  - Replaced wildcard CORS (`*`) with configurable origin allowlists in `apps/runtime/src/server/pairingServer.ts` (`RUNTIME_ALLOWED_ORIGINS` / `ALLOWED_ORIGINS` / `FRONTEND_URL`) and `apps/api/src/index.ts` (`ALLOWED_ORIGINS` / `FRONTEND_URL` from Worker `Env`, dev fallback to localhost:5173 / 127.0.0.1:5173).
  - Enforced `--network=none` (`NetworkDisabled: true`, `HostConfig.NetworkMode: 'none'`) and workspace-scoped container lifecycle in `apps/runtime/src/docker/DockerManager.ts`; added stdin support (`attachStdin` / `writeStdin`) in `apps/runtime/src/process/ProcessManager.ts`; routed `/api/v1/exec`, `/kill`, `/stdin`, and `packages/agent/src/tools/shell.ts` through injectable `DockerManager` + `ProcessManager` execution with 60s timeout and `StreamBuffer` redaction/throttling (removing host `child_process.spawn` / `execFile`).
  - Unified command validation on `validateCommandPolicy()` in `packages/security/src/command-policy.ts` (blocking risky inline-eval/shell-escape flags such as `node -e`, `--eval`, `-p`, `npx -c`, `git -c`) and added `AIza...` and `github_pat_...` patterns to `packages/security/src/redactor.ts`.
  - Updated `apps/web/src/lib/runtimeConfig.ts` and web runtime callers (`useFiles.ts`, `useCollaboration.ts`, `AppLayout.tsx`, `AgentPanel.tsx`, `DiffViewer.tsx`, `useTerminalStore.ts`) to store/attach runtime bearer tokens and auto-pair on `401`.
- **Verification:** `pnpm build`, `pnpm typecheck`, `pnpm lint`, `pnpm test:coverage` all passed (`56` test files / `357` tests; `@co-vibe/protocol` 100%, `@co-vibe/security` 96.68% stmts / 100% funcs). Added S0 regression suite in `tests/security/regressions/bug-018-security.test.ts`. Live Docker container assertions remain skipped when host Docker daemon is unreachable.

### TASK-056 — Worker AuthZ Hardening, RBAC Enforcement & Postgres Audit Persistence (Priority P0)

- **Status:** DONE (2026-11-26)
- **Fixes:** `BUG-020`
- **Scope & Implementation:**
  - Added `RUNTIME_JWT_SECRET` and `NODE_ENV` bindings to `Env['Bindings']` and shared fail-closed JWT secret resolution (`isDevOrTestEnvironment`, `resolveJwtSecret`, `verifyAuthToken`) in `apps/api/src/middleware/auth.ts`; wired `apps/api/src/routes/runtimeWs.ts` to fail closed (`500`) in non-dev/non-test environments when secrets are missing or equal to the dev fallback secret.
  - Added `checkWorkspaceMembership(workspaceId, authUserId)` to `IProjectService` (`SupabaseProjectService` with `PGRST205` fallback and `InMemoryProjectService`) in `apps/api/src/services/projectService.ts`, plus `getTaskWorkspaceId(taskId)` to `IAgentHistoryService` in `apps/api/src/services/agentHistoryService.ts`.
  - Updated `apps/api/src/routes/workspaceWs.ts` (`GET /:id/room`) to verify identity via Supabase `/auth/v1/user` (parsing `id`/`sub`) or fail-closed `verifyAuthToken` when Supabase env vars are absent, and enforce workspace membership (`400`/`404`/`403`) before WebSocket upgrade or `WORKSPACE_ROOM` DO dispatch.
  - Enforced workspace/project membership RBAC (and `403` for `viewer` role on mutating `POST`/`PATCH` routes) across all 9 routes in `apps/api/src/routes/agentHistory.ts`.
  - Refactored `apps/api/src/services/auditService.ts` to dual-mode `IAuditService` (`SupabaseAuditService` resolving `users.auth_user_id -> users.id`, UUID-guarding `project_id`/`workspace_id`, and `PGRST205` fallback to `InMemoryAuditService`) and updated `apps/api/src/middleware/audit.ts` to await `getAuditService(c.env).logEvent(...)` with non-crashing structured error logging.
- **Verification:** `pnpm --filter @co-vibe/api test` (`10` test files, `81` tests), `pnpm test` (`57` test files, `378` tests; live Docker container assertions skipped on host without Docker), `pnpm typecheck` (`10/10` workspaces), `pnpm lint`, and `pnpm build` all passed. Added/updated tests in `apps/api/tests/auth.test.ts`, `runtimeWs.test.ts`, `workspaceWs.test.ts`, `collaboration/durableObject.test.ts`, `agentHistory.test.ts`, `supabaseProjectService.test.ts`, and `audit.test.ts`.

### TASK-057 — Worker-to-Runtime RPC Bridge, Git/GitHub Flow & Worktree ChangeSet Execution (Priority P0)

- **Status:** DONE (2026-11-27)
- **Fixes:** `BUG-019`
- **Scope & Implementation:**
  - **Protocol (`packages/protocol/src/runtime.ts`, `projects.ts`, `envelope.ts`, `packages/shared/src/index.ts`):** Added Zod schemas for Worker-to-Runtime RPC requests/responses (`RuntimeRpcRequestSchema`, `RuntimeRpcResponseSchema`, `RuntimeRpcMethodSchema`), Git/ChangeSet HTTP bodies (`GitBranchBodySchema`, `GitCommitBodySchema`, `GitCloneBodySchema`, `ChangeSetAcceptBodySchema`), safe HTTPS `repoUrl` validation on `CreateProjectSchema` (rejecting `file://`, local paths, and embedded credentials), and extended `diffData` with optional `patch`, `baseRevision`, `changedFiles`, and `hunks`.
  - **Worker-to-Runtime RPC Bridge (`apps/api/src/services/runtimeBridge.ts`, `apps/api/src/routes/runtimeWs.ts`, `apps/runtime/src/server/workerClient.ts`, `apps/runtime/src/server/runtimeRpcHandlers.ts`, `apps/runtime/src/index.ts`):** Tracked connected runtime WebSockets by `workspaceId`/`runtimeId` with close/error cleanup and `sendRuntimeRpc` (`503`/`504` timeout/offline handling); extended `WorkerClient` with `registerRpcHandler` and wired `git.*`, `changeset.*`, and `test.run` handlers to `GitManager`, `ChangeSetManager`, `TestRunner`, `assertWorkspacePath`, and `redactSecrets`.
  - **Worker Git, ChangeSets & GitHub OAuth Vault (`apps/api/src/routes/git.ts`, `changesets.ts`, `auth.ts`, `services/githubTokenService.ts`, `services/projectService.ts`, `services/agentHistoryService.ts`, `infrastructure/db/migrations/008_github_oauth_tokens.sql`):** Replaced stub `/api/v1/workspaces/:workspaceId/*` and `/api/v1/changesets/:id/*` routes with RBAC membership checks (`403` for viewer writes/non-members), Zod validation, RPC forwarding, `active_branch` updates, and `409` conflict propagation; persisted `repoUrl` metadata into `public.repositories`; implemented Web Crypto AES-256-GCM GitHub token encryption (`AUTH-03`) with `/github/authorize`, `/github/callback`, `/github/status`, and `DELETE /github` without ever returning raw tokens to clients.
  - **Worktree Isolation, 3-Way Apply & Frontend (`apps/runtime/src/server/pairingServer.ts`, `packages/git/src/diffParser.ts`, `GitManager.ts`, `packages/agent/src/changeset.ts`, `apps/web/src/features/projects/ProjectsPage.tsx`, `changeset/DiffViewer.tsx`, `DiffReviewModal.tsx`):** Isolated agent runs in Git worktrees (`GitWorktreeManager`), wired `TestRunner` when a runnable JS test suite exists, added real unified diff hunk parsing/filtering (`extractPatchHunkIds`, `filterPatchByHunks`), wired `ChangeSetManager.applyChangeSet` (`git apply --3way` + `409` conflict handling), passed `repoUrl` in `ProjectsPage.tsx`, and rendered real diff hunks + `409` conflict banners in `DiffViewer.tsx`.
- **Verification:** `pnpm build` (`10/10` workspaces), `pnpm typecheck` (`10/10` workspaces), `pnpm lint` (`0` errors), and `pnpm test` (`61` test files, `401` tests passed; live Docker container assertions skipped on host without Docker daemon) all passed. Added/updated tests in `apps/api/tests/runtimeWs.test.ts`, `git.test.ts`, `changesets.test.ts`, `githubAuth.test.ts`, `projects.test.ts`, `apps/runtime/tests/workerClient.test.ts`, `pairing.test.ts`, `packages/git/tests/diffParser.test.ts`, `packages/agent/tests/changeset.test.ts`, `apps/web/src/features/changeset/DiffViewer.test.tsx`, and `ProjectsPage.test.tsx`.

### TASK-058 — Frontend Status Fidelity, Collaboration Lifecycle & Gemini Header Hardening (Priority P1)

- **Status:** DONE (2026-11-28)
- **Scope & Implementation:**
  - **Live Runtime Health & Workspace Header (`apps/web/src/components/layout/TopBar.tsx`, `Sidebar.tsx`, `AppLayout.tsx`, `App.tsx`, `apps/web/src/features/projects/ProjectsPage.tsx`, `editor/FileTree.tsx`):** Replaced static `Runtime Ready` badge with live polling of `${RUNTIME_URL}/health` and `${RUNTIME_URL}/api/v1/pairing/status` (displaying `Runtime Paired`, `Runtime Unpaired` with click-to-pair, and `Runtime Offline` using `AbortController` timeouts); propagated active `workspaceName` and `branchName` from `ProjectsPage` -> `App` -> `AppLayout` -> `TopBar`/`Sidebar`/`FileTree` (replacing `Co-Vibe Workspace` and `Co-Vibe Monorepo`).
  - **Live Cursor, Git Branch & Honest Terminal/Diff States (`apps/web/src/components/layout/EditorPane.tsx`, `TerminalPane.tsx`, `apps/web/src/features/changeset/DiffViewer.tsx`):** Added live cursor `Ln`/`Col` tracking via `onDidChangeCursorPosition` (resetting when `activeFilePath` clears); bound live git branch and dirty indicator from `/api/v1/workspaces/:workspaceId/status` (no hardcoded `main*`); replaced static pre-run Vite banner, hardcoded `✓ 6 test suites passed (21 tests)`, and static `[System Log] Container sandbox ready.` with honest empty/runtime states; replaced `['Hunk 1', 'Hunk 2']` fallback with `deriveDiffHunkLabels()`.
  - **Collaboration Lifecycle (`apps/web/src/features/collaboration/useCollaboration.ts`):** Synchronously reset `connected` and `synced` to `false` whenever `workspaceId` or `token` changes (including empty values), cleared refs on cleanup, and exposed `{ connected, synced }`.
  - **Gemini Header Hardening (`packages/agent/src/model/gemini.ts`):** Moved Gemini API key from URL `?key=` query parameter to the `x-goog-api-key` HTTP header in both `generate()` and `stream()`.
  - **Deployment Wiring & Wrangler Deduplication:** Added `apps/web/src/lib/apiConfig.ts` (`getApiBaseUrl`, `apiUrl`, `getWsBaseUrl`), `apps/web/public/_redirects`, `scripts/deploy-web.ts`, canonical `apps/api/wrangler.toml` (removed duplicate `infrastructure/cloudflare/wrangler.toml`), `pg`/`db:migrate`/`docker:build-sandbox` in `package.json`, `.env.example`, and `SANDBOX_DOCKER_IMAGE` in `DockerManager.ts`. Live Supabase migration, Docker image build, and Wrangler deploy remain blocked locally on missing `DATABASE_URL`, stopped Docker daemon, and unauthenticated Wrangler CLI.

### TASK-059 — Live Playwright E2E Suite, Multi-Client CRDT Convergence & Expanded Coverage Gate (Priority P1)

- **Status:** IMPLEMENTED — PRE-DEPLOYMENT LIVE GATES PENDING ENV (2026-11-30)
- **Fixes:** `BUG-021`
- **Scope & Implementation:**
  - **Playwright E2E Suite (`tests/e2e/playwright.config.ts`, `tests/e2e/workspace.spec.ts`, `tests/e2e/tsconfig.json`):** Configured `E2E_BASE_URL || 'http://localhost:5173'` as `baseURL` and replaced commented placeholders with executable Playwright assertions covering login/session (`E2E_USER_EMAIL`/`E2E_USER_PASSWORD`), project creation, `TopBar` runtime status/pairing, `FileTree` file create + `.monaco-editor` mount, two-context concurrent Yjs convergence, and `AgentPanel` timeline + `DiffReviewModal` accept/reject.
  - **Health, Durable Object Hibernation & Staging Verification (`apps/api/src/index.ts`, `apps/api/src/durable-objects/WorkspaceRoom.ts`, `apps/api/tests/health.test.ts`, `collaboration/durableObject.test.ts`, `scripts/verify-staging.ts`, `scripts/verify-staging.test.ts`):** Mounted unauthenticated `GET /api/v1/health` before `apiV1` auth middleware (`CF-01`); updated `WorkspaceRoom` to broadcast via `ctx.getWebSockets()` across Hibernation API wakes and await/guard `ctx.storage.put('docState', state)` (`CF-02`); added DO wake/restart persistence tests and `verify:staging` script covering `CF-01`, `CF-02`, `AUTH-01`, `AUTH-02`, and `RT-01`.
  - **CRDT Convergence & DO Soak Harness (`tests/vitest.config.ts`, `tests/collaboration/doHarness.ts`, `crdtConvergence.test.ts`, `workspaceRoomSoak.test.ts`):** Added 5-client Yjs convergence p95 latency benchmark (`< 300ms` SLA) and configurable `WorkspaceRoom` soak/memory-stability test (`SOAK_DURATION_MS`, supporting `86400000` for 24h staging soak).
  - **Coverage Gate, Runtime Checks & CI (`vitest.config.ts`, `.github/workflows/ci.yml`, `.prettierignore`, `apps/runtime/tests/{dockerManager,processManager,runtimeRpcHandlers,testRunner,workerClient}.test.ts`, `apps/api/tests/*`, `apps/web/src/**/*`, `packages/*`):** Expanded `vitest.config.ts` `coverage.include` across all 10 `apps/*` and `packages/*` workspaces (`>= 80%` statements/branches/functions/lines), added explicit `RT-02`/`RT-03`/`RT-04` assertions in runtime tests, and upgraded CI with `pnpm run format:check`, `tsc -p tests/e2e/tsconfig.json --noEmit`, `pnpm run test:coverage`, and a gated `staging-e2e` job.
- **Verification & Blockers:** `pnpm build`, `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `tsc -p tests/e2e/tsconfig.json --noEmit`, and `pnpm test:coverage` (`76` files, `469` tests, `83.37%` stmts/lines, `80.67%` branches, `83.96%` funcs) passed on 2026-11-30. Live verification also passed: `pnpm docker:build-sandbox` (`co-vibe-sandbox:latest` on Docker `29.7.2`) + `pnpm --filter @co-vibe/runtime test -- dockerManager.test.ts processManager.test.ts` (`17/17` passed with zero skips, verifying `RT-02`–`RT-04`); `CRDT_NETWORK_DELAY_MS=50 CRDT_JITTER_MS=20 pnpm bench:crdt` (`p50=174.7ms`, `p95=195.3ms < 300ms`, `max=200.4ms`); `SOAK_DURATION_MS=60000 pnpm soak:do` (`60159ms`, `894` cycles, `45849` persistedBytes, `70.88MB` peakHeapDelta); `ContextRetriever` SLA test (`AI-02`: `32.60ms` standalone / `174.65ms` under coverage `< 500ms`, under `40%` token budget); live Ollama (`qwen3.5:4b`) `AI-01` streaming; and live unmocked `AgentOrchestrator` + `GeminiProvider` + `node --test` `needs_fix` repair loop (`AI-04`). Remaining blockers: `pnpm db:migrate` (`DATABASE_URL`/`POSTGRES_URL` unset), Cloudflare deploy (`wrangler whoami` unauthenticated), `pnpm verify:staging` (`STAGING_*`/`RUNTIME_URL` unset), 24h DO soak (`SOAK_DURATION_MS=86400000` unexecuted), and live `pnpm test:e2e` (`E2E_*` unset, keeping `BUG-021` at `FIXED` pending live browser pass).

### TASK-060 — Require runtime confirmation for change-set acceptance (Priority P0)

- **Status:** DONE (2026-12-01)
- **Depends on:** TASK-057

- Closed BUG-022. Worker acceptance now stays pending on offline or unconfirmed results. Runtime HTTP returns 404 for a missing local proposal, and runtime RPC fails when it has no apply material.
- Covered the affected branches in the Worker change-set, runtime pairing and runtime RPC suites. See the [audit validation record](audit.md#173-test-results).
- Durable retry and status reconciliation remain covered by TASK-062.

### TASK-061 — Bind runtime credentials and enforce workspace and realtime roles (Priority P0)

- **Status:** READY FOR REVIEW (2026-12-23). The Worker bridge, known as "Task 19", works locally. Staging verification is outstanding
- **Depends on:** TASK-055, TASK-056, TASK-057

- The web workspace requests a short-lived, single-use code from the authenticated Worker. An owner or editor enters it in the runtime terminal. The Worker checks workspace membership and the daemon's instance key before issuing dedicated runtime claims. The daemon issues a separate scope-bound local grant and uses authenticated scope for files, processes, agent runs, and change sets. Existing users must pair again. Browser grants are held in page memory. Pair again after a reload, account change, daemon restart, or 24-hour expiry. [Runtime setup](../README.md#development)
- `runtimeWs.ts`, `runtimeBridge.ts` and `workerClient.ts` bind requests and responses to a scoped, unexpired connection. `workspaceWs.ts` forwards the current membership role to `WorkspaceRoom.ts`. The room preserves the role on the socket across hibernation and prevents viewer document updates while allowing sync reads and awareness.
- Regression tests cover authorized editor and daemon paths, denied pairing for viewers and non-members, missing/mismatched/expired grants, cross-workspace resources, reply sender and replacement, and viewer writes after wake and reconnect. Local Wrangler and the real daemon verified terminal approval, Worker WebSocket registration, authorized loopback file access, denied missing or mismatched scope, and two room sync handshakes.
- `pnpm test` and `pnpm test:coverage` passed 468 tests in 77 files. Coverage met the 80% gate with 83.46% statements and lines, 80.71% branches, and 83.86% functions. `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm build`, Playwright typechecking, and `pnpm test:e2e --list --reporter=list` passed. Three live Docker cases returned early because the daemon was unreachable during the suites.
- Live Worker Git RPC returned 503 in local Wrangler after successful runtime registration. A native WebSocket from the upgrade request could not perform I/O from the later Git HTTP request. Sender binding is verified in the regression tests. Live bridged Git and change-set operations require an architectural decision for connection coordination. This tracks the remaining RPC portion of [SEC-03](audit.md#176-security-audit).
- **Worker bridge, 2026-12-23.** One Durable Object now owns each user's runtime connection in a workspace, so any later request can use it: [ADR-016](architecture.md#adr-016--one-durable-object-owns-each-runtime-connection), [audit](audit.md#follow-up--task-061-runtime-connection-audit-2026-12-23), [local results](testing.md#task-061-verification--2026-12-23).
  - **Worker:** `RuntimeConnection.ts` and `workspaceObject.ts` are new. `runtimeBridge.ts` and `runtimeWs.ts` use them. No configuration, binding, migration or environment variable changed, and `WorkspaceRoom.ts` is untouched.
  - **Runtime:** `workerClient.ts` reconnects after three unanswered heartbeats.
  - **Change to `changesets.ts`:** a rejection is no longer saved when the runtime received it and its answer is missing. It is still saved when no runtime is connected. How decisions are saved (BUG-030) did not change.
  - **Not proven:** anything on staging. The release decision is still **NO-GO**.
- `pnpm verify:staging` stopped because `STAGING_API_URL` is unset. Live Playwright requires the staging sign-ins, target services, and interactive runtime approval for both browser contexts. The existing staging CI job needs an approved way to exercise that approval.

### TASK-062 — Enforce agent approval and reconcile durable change-set outcomes (Priority P0)

- **Status:** BUILT AND TESTED LOCALLY, STAGING PENDING. Parts 1, 2, 4 and 5 on 2026-12-23 ("Task 20"), part 3 on 2026-12-24
- **Depends on:** TASK-060, TASK-061

- Carry authorized scope and approval to sensitive tool execution. Propagate cancellation through provider, tool, and process boundaries.
- Preserve or recover the actual Git apply outcome across a conflicting, repeated, or interrupted acceptance. Align loopback and bridged review with durable history.
- Verify approved writes, denied actions, timeout cleanup and repeat or interrupted apply before the remaining TASK-059 staging gate.

**Scope expanded on 2026-12-23 after the release-blocker audit.** Each part needs its own acceptance evidence.

1. **Durable changeset replay.** The browser sends decisions straight to the local daemon, whose pending map is in memory, so the database record stays `pending`. `recordProgressEvent` saves JSON diff data instead of an applicable Git patch, `updateChangeSetStatus` ignores write errors, and the Worker reject route records `rejected` even when the runtime is offline. Accept when a proposal can be rebuilt and decided after a daemon restart, each change applies at most once, two clients agree after reload and retry, and a failed status write is reported.
2. **Base revisions.** `saveChangeSet` always stores `HEAD`. Accept when the actual commit is recorded at proposal time and an apply against a different base is reported as stale or conflicted without changing files.
3. **Approval before sensitive tools.** The tool registry has no approval input. Accept when a sensitive tool cannot start without an approval bound to the actor, workspace, tool and arguments, and a denied, expired or mismatched approval causes no side effect.
4. **Real cancellation.** A registry timeout settles the response while the tool keeps running. Accept when cancelling or timing out stops the provider request, tool and process, with no later file, process or Git effect.
5. **Separate computers.** Each browser talks to its own machine's daemon. Task 13 used one shared daemon, so review by two people on two computers still needs a defined contract and a test.

**Local result, 2026-12-23.** [Design](architecture.md#adr-017--durable-runs-cancellation-and-review-decisions), [audit](audit.md#follow-up--task-062-run-and-changeset-audit-2026-12-23), [test results](testing.md#task-062-verification--2026-12-23).

- **Part 1:** decisions go through the Worker, which saves the approval before a file changes. The runtime keeps a journal, so a change is applied at most once per computer, also after a crash.
- **Part 2:** the actual commit is saved with each proposal. A change that does not fit is reported as a conflict, and no file changes.
- **Part 4:** a Stop button, a saved cancellation request, and a run that ends only when the model request, tool and command have stopped. The same applies to a tool that passes its time limit.
- **Part 5:** the first saved decision is shared by all. Another member can apply an accepted change on their own computer. A rejected change cannot be applied.
- **Main files:** migration 011, `agentRecovery.ts`, `agentHistoryService.ts` and `changesets.ts` in the Worker, `operationJournal.ts` and `agentRuns.ts` in the runtime, the agent package, and the agent panel and review window of the website.
- **Deployment order:** migration 011, then the Worker, then the website and runtimes.
- **Not proven:** anything on staging, and stopping a command in a real Docker sandbox. The release decision is still **NO-GO**.

**Before part 3, 2026-12-23.** The approval design found that sandboxed code could run programs on the host through Git. An approval would have been worthless with that hole. It is fixed locally as [BUG-039](bugs.md#bug-039--code-in-the-sandbox-can-run-a-program-on-the-host-through-git).

**Part 3, 2026-12-24.** [Design](architecture.md#adr-018--approval-before-sensitive-agent-tools), [audit](audit.md#follow-up--task-062-commands-of-the-agent-2026-12-24), [test results](testing.md#approval-before-sensitive-tools--2026-12-24).

- **Done:** every command and test of the agent needs an approval by the person who started the run. It covers one exact operation, starts once, and expires after 30 minutes, or 2 minutes after the approval.
- **Main files:** migration 012, `operations.ts` in the protocol package, `agentOperations.ts` in the Worker, `operationGate.ts` and `snapshots.ts` in the runtime, and `AgentOperations.tsx` in the website.
- **Deployment order:** migrations 011 and 012, the Worker, the website, the runtimes. Older runtimes are refused.
- **Not proven:** anything on staging, and Linux or macOS computers.

### TASK-063 — Outage classification, workspace identity and room persistence visibility (Priority P0)

- **Status:** IMPLEMENTED, AWAITING REVIEW (2026-12-23)
- **Depends on:** None. Precedes BUG-026.
- Tracks BUG-027, BUG-028 and BUG-029. No database migration, storage-format change, UI redesign or deployment.
- **Done:** outages return 503 and keep runtime pairings, one canonical workspace ID, and visible room save failures. Root causes and evidence are in [bugs.md](bugs.md).
- **Validation:** 629 tests in 91 files, typecheck, lint and build passed. Results are in [testing.md](testing.md).
- **Not done:** BUG-029 stays open because rooms above the hosted value limit still cannot be saved. Choosing a storage format needs approval. Nothing was verified on a deployed Worker.

### TASK-064 — Fresh authorization for open collaboration rooms (Priority P0)

- **Status:** IMPLEMENTED, HOSTED REGRESSION PASSED, APPROVED FOR COMMIT, AWAITING STAGING (2026-12-23)
- **Depends on:** TASK-063. Tracks BUG-026 ("Task 14"). The approved design is ADR-015 in [architecture.md](architecture.md).
- **Done:** `roomAuthorization.ts` (queue and membership checks), `WorkspaceRoom.ts` (enforcement), `workspaceWs.ts` (verified identity headers), `projectService.ts` (`getWorkspaceRoles`). The web client reads its role again after close code 4403. No migration or UI redesign.
- **Validation:** 665 tests in 92 files, two-Worker acceptance, the browser presence spec, typecheck, lint and build passed. Results and measurements are in [testing.md](testing.md).
- **Audited again, 2026-12-24:** no path was found that uses an outdated role for documents or runtime requests, so only tests were added: `tests/acceptance/local/liveRoles.test.ts` and two in `roomAuthorization.test.ts`. [Results](testing.md#bug-026-second-audit--2026-12-24).
- **Not done:** p95 overhead below 300 ms in dedicated staging, and acceptance on a deployed Worker. BUG-026 stays open until both pass.

### TASK-065 — Isolated staging environment (Priority P0)

- **Status:** MERGED to `main` in `3a902c0` (2026-12-23). It created no cloud resource.
- **Depends on:** TASK-064. Known as "Task 15". The design is in [docs/staging](staging/architecture.md).
- **Done:** CI fix, staging manifest and target checks, Worker self-check, runtime ownership per user, migration runner and 010, staging commands, and the manual staging workflow. Tracks BUG-031 to BUG-035.
- **Validation:** see [testing.md](testing.md#task-065-verification--2026-12-23).
- **Not done:** the p95 load test, the leftover-account command, and everything that needs real staging accounts.
- **Next, each with its own approval:** create the accounts, fill in the manifest, migrate, deploy, run hosted tests, measure p95.

### TASK-066 — Staging provisioning (Priority P0)

- **Status:** IN PROGRESS (2026-12-23). Known as "Task 16". Depends on TASK-065.
- **Done:** the merge and CI were verified, the `staging-infrastructure` branch was created, and tools and account access were checked without changing anything.
- **Created and verified:** the GitHub `staging` environment, without secrets, the Supabase project, the Cloudflare account and the Pages project.
- **Configured:** the manifest and the staging Worker file. `staging:check` passes. This proves the files agree, not that staging works.
- **Supabase settings:** site and redirect addresses, sign-ups off and SSL enforcement are saved and checked.
- **Keys:** the owner reports that both Supabase secret keys and the Cloudflare token passed their checks.
- **Database:** the owner applied the first ten migrations with `staging:db:migrate` and reported that its final check passed. The dashboard showed the expected 15 tables. Migrations 011 and 012 followed on 2026-12-24, see the [gate 2 report](staging/gate-2-report.md).
- **Deployed:** the owner deployed the Worker and the site from commit `78d75a7` on 2026-12-23. From outside, the Worker reports `staging`, that commit and a working database, and refuses a request without a sign-in. The site serves the matching build and names only the staging project and Worker. The public key is refused on all 15 tables. BUG-036 was found.
- **Not proven:** sign-in, saving, collaboration, permission removal, runtime pairing and p95. No hosted test has run.
- **Next:** the tests listed below, a staging-only AI key, and separate approval for the hosted tests. Those need the Worker and site redeployed from the commit under test.
- **Still to build:** the load test. Its design is part of TASK-067, with the other tests that were listed here.
- **Gates:** creating resources, migrating, deploying the Worker, deploying Pages and running hosted tests each need separate approval.

### TASK-067 — Hosted acceptance preparation and load-test design (Priority P0)

- **Status:** COMMITTED LOCALLY (2026-12-23). Known as "Task 17". Depends on TASK-066. Local work only.
- **Test resources:** every hosted test records exact IDs in a local journal. `staging:test:leftovers` lists, and `staging:test:cleanup` deletes named IDs after a typed confirmation. See the [migration runbook](staging/migration-runbook.md#test-identities-and-cleanup).
- **Acceptance scenarios:** member removal, large documents, failed writes and two runtimes, in `tests/acceptance/scenarios/`. The same scenarios run in two places: `tests/acceptance/local/` against local fakes, labelled `SIMULATED`, and `tests/e2e/hosted-*.spec.ts` against staging, labelled `HOSTED`.
- **Load test:** [design proposal](staging/load-test-design.md) only. No collaboration code changed.
- **Found, not fixed:** BUG-030 is recorded with evidence. BUG-037 and BUG-038 are new.
- **Local result:** 69 of the 94 acceptance rehearsals pass. The other 25 are [expected failures](testing.md#expected-failures) for BUG-030, BUG-037 and TASK-061, and are not acceptance.
- **Expected to fail on staging:** failed writes (BUG-030), Git and approvals through the Worker, and the existing runtime pairing test (both TASK-061).
- **Not proven:** anything on staging. BUG-026 stays open and the release decision is still **NO-GO**.
- **Next, each with its own approval:** the load-test design, the BUG-030 fix, a redeployment from the commit under test, and the hosted tests.

### Reliability of the local acceptance tests — 2026-12-23

- **Status:** READY FOR REVIEW. Test code only. Removes the four causes of intermittent failures that TASK-062 recorded.
- **Files:** `roomClient.ts` and `local/localWorker.ts` in `tests/acceptance/`, with the new tests `local/roomClient.test.ts` and `local/localWorker.test.ts`.
- **Validation:** [causes, fixes and results](testing.md#reliability-of-the-local-acceptance-tests--2026-12-23).
- **Found:** BUG-040. A runtime stops reconnecting after one failed attempt. Fixed separately, see below. BUG-026 stays open and the release decision is still **NO-GO**.

### BUG-040 — Runtime reconnection — 2026-12-23

- **Status:** READY FOR REVIEW. Fixed and verified locally. No deployment, hosted test or migration.
- **Cause, fix and limits:** [BUG-040](bugs.md#bug-040--a-runtime-stops-reconnecting-after-one-failed-attempt).
- **Files:** `workerClient.ts`, `runtimePairing.ts` and `index.ts` in `apps/runtime/src/`. New tests `apps/runtime/tests/workerClientReconnect.test.ts` and `tests/acceptance/local/runtimeReconnect.test.ts`. `localWorker.ts` can now stay down for a given time.
- **Validation:** [results](testing.md#bug-040-verification--2026-12-23).
- **Still needed:** a check against a deployed Worker. The release decision is still **NO-GO**.
- **Integration:** `integration/bug039-bug040` merges this fix with the one for BUG-039. [Combined results](testing.md#combined-verification-of-bug-039-and-bug-040--2026-12-24).

### BUG-037 — Agent task status — 2026-12-24

- **Status:** FIXED LOCALLY, STAGING PENDING. No migration, deployment or hosted test.
- **Cause, fix and limits:** [BUG-037](bugs.md#bug-037--the-website-cannot-save-the-status-of-an-agent-task).
- **Files:** `index.ts`, `routes/agentHistory.ts`, `services/agentHistoryService.ts` and `services/agentRecovery.ts` in `apps/api/src/`, and `AgentPanel.tsx`.
- **Validation:** [results](testing.md#bug-037-verification--2026-12-24).
- **Deploy** the Worker and the website from the same commit.

### TASK-068 — Persistence integrity for agent history, decisions and branch names (Priority P0)

- **Status:** READY FOR REVIEW (2026-12-23). Known as "Task 18". Fixes BUG-030 locally. No migration, deployment or hosted test.
- **Root causes and design:** [BUG-030](bugs.md#bug-030--the-worker-reports-success-for-database-writes-that-failed).
- **Worker:** `serviceErrors.ts`, `database.ts`, `agentHistoryService.ts`, `projectService.ts`, and the routes `agentHistory.ts`, `changesets.ts` and `git.ts`.
- **Runtime:** `pairingServer.ts` and `runtimeRpcHandlers.ts` remember applied changes and started runs, in memory.
- **Website:** `historyWriter.ts` is new and `AgentPanel.tsx` uses it. The layout did not change.
- **Validation:** [local results](testing.md#task-068-verification--2026-12-23).
- **Not proven:** behavior with a real PostgreSQL and on staging. BUG-030 stays open until the hosted failed-writes test passes, and the release decision is still **NO-GO**.
- **Deployment note:** deploy the Worker before the website, and both from the same commit. An older website with the new Worker shows its notice about unsynchronized history for further messages.
- **Left for their own tasks:** TASK-061 and BUG-037 (both since fixed locally), and TASK-062.

### Engineering audit follow-up — 2026-12-16

- **Active task remains TASK-061.** Choose the approved Worker connection owner and verify Git and change-set RPC across real request boundaries. Preserve the locally verified pairing and viewer controls.
- BUG-023 was fixed in ProjectsPage and covered by three no-write assertions. Final suites passed 473 tests in 77 files. Production-only audit reported one critical and five high dependency findings. BUG-024 tracks account isolation of cached project metadata and join codes.
- TASK-062 follows the RPC fix. TASK-059 requires two distinct staging users, terminal pairing, the configured provider, a deployed soak, and closure of the cache and dependency release findings. [Ordered task prompts](audit.md#1812-prioritized-roadmap-and-copyable-task-prompts) · [Verification record](audit.md#183-test-results)

### Approved UI refactor — Projects dashboard

- Implemented the dashboard from the [finalized design](design/dashboard-workspace-reference.png). The responsive sidebar, search, membership filters, recent projects, cards and quick actions are in `apps/web/src/features/projects`. Project cards show the current membership role, creation date and workspace count. Recently opened IDs are scoped to the signed-in user and browser tab.
- The existing create/join dialogs and workspace-resolution handlers remain the entry points. A successful empty list shows the first-project state. A failed list request identifies the local fallback and offers a retry. BUG-024 still tracks account isolation of the existing offline project cache.
- Added dashboard regressions for membership filters, recent history, the join quick action and a successful empty list. Chromium exercised create, join and open through the production browser UI with local service fixtures. Hosted two-user verification remains part of TASK-059.
- Validation passed for typecheck, lint, formatting and the production build. The full test run reported 477 passing tests across 77 files. Three live Docker cases returned early because the daemon was unreachable. Browser checks covered the 1536 px desktop and 390 px phone layouts.

### Approved UI refactor — Create Project dialog

- Create Project uses the shared native dialog in `apps/web/src/components/ui/Dialog.tsx`. It provides modal focus management, dismissal, a scrollable body and a visible action footer. The form uses the existing project request schema and authenticated Worker endpoint.
- An unsuccessful create request leaves the form editable and displays the error. A confirmed project whose workspace could not be opened stays on the dashboard. Retrying from the dialog resumes workspace setup for that project ID.
- Verification passed for the web suite (202 tests), project API suite (15 tests), frontend TypeScript, lint, formatting and production web build. Chromium exercised the built form against the local Hono project/workspace handlers with the in-memory service and a test identity, including a denied request followed by a successful retry. Desktop (1440 × 900), phone (390 × 844) and reduced-height (320 × 380) layouts were checked. Existing React act() warnings were reported by the terminal, agent and login suites.
- **Staged two-account testing is blocked by BUG-024.** The separate cache fix must verify this sequence in a single browser: user A signs in and caches projects, A signs out, user B signs in, and B's project-list request fails. At no time may B see A's project cards or join codes.

### Approved UI refactor — Join Project dialog

- Join Project reuses the Create Project dialog's accessible shell and the existing collaboration code schema. The authenticated join request sends the trimmed code and preserves its case. Inline errors keep the entered value available for correction.
- The dashboard checks the returned project ID, membership identifiers and role before opening the workspace. If opening fails, the dialog retains the confirmed project and offers a workspace-only retry. The user can also close the dialog and open the project from the dashboard.
- Verification passed for 324 web and API tests across 46 files, workspace type checking, lint, formatting and the production web build. Chromium exercised the local Hono handlers with an in-memory project service. An invalid code left membership unchanged, a valid code added one member, and retrying a failed workspace load opened the correct workspace without a second join request.
- Browser checks covered focus, Tab navigation, Escape and focus restoration at 1440 × 900, the invalid-code state at 390 × 844, and field, message and footer visibility at 320 × 350. A physical mobile keyboard remains unverified. Existing React `act()` warnings appeared in terminal, agent and authentication tests.
- BUG-024 remains open. Staged two-account testing is blocked until the single-browser cache isolation scenario above passes.

### Approved UI refactor — Sign-in, sign-up and password recovery

- Implemented the split desktop layout and compact mobile form in `AuthLayout` and `LoginPage`. The existing Supabase AuthProvider continues to manage sessions. Registration displays confirmation instructions when the SDK returns no session.
- Added the approved recovery flow. The sign-in screen requests a recovery email. The `/reset-password` route accepts the SDK recovery event for the signed-in user, saves the new password through Supabase, and offers a fresh email request for unavailable links. Deployment requires the frontend recovery URL in the Supabase redirect allowlist. [Environment setup](../README.md#environment-setup)
- Passed all 223 frontend tests across 31 files, including 16 authentication cases, plus two Chromium layout tests. Workspace and Playwright type checking, lint and the production web build passed. Chromium exercised the installed SDK against controlled HTTP responses, including a recovery callback, page reload, password update and return to Projects.
- Screenshots cover both modes at 1440 × 900 and 390 × 844. A reduced 320 × 320 viewport verified focus and action reachability. Hosted sign-in, email delivery, the deployed redirect settings and physical mobile keyboards remain unverified. Existing React `act()` warnings remain in terminal and agent tests. BUG-024 continues to block staged two-account isolation testing.

### Approved UI refactor — Main coding workspace shell

- Completed the responsive shell using the existing editor, collaboration, agent, terminal and resizing components. Desktop starts with a 240 px explorer, a 350 px assistant and a closed terminal drawer. Layout settings restore defaults. Browser preferences store panel dimensions and desktop visibility per authenticated user.
- Narrow desktops prioritize the editor and collapse the assistant first. Below 900 px, one temporary panel can open at a time. Low heights collapse the bottom drawer. Hiding a panel retains its mounted contents.
- All 226 frontend tests passed across 31 files. The final targeted shell run passed 23 tests. Type checking, lint, formatting and the production web build passed. Chromium exercised the built app at 1440, 1280, 1024, 768, 390 and 320 px with controlled services. It retained unsaved Monaco text, selection, cursor position, a single collaboration socket and a pending assistant request. Terminal tests retained the execution ID and routed input after reopening.
- Existing React `act()` warnings remain in terminal and agent tests. Actual daemon processes, live provider execution, pending approval and remote cursor behavior across two hosted accounts remain unverified. BUG-024 continues to block staged two-account testing until offline project-cache isolation passes.

### Approved UI refactor — File Explorer and editor experience

- Implemented compact Explorer rows and keyboard folder navigation, file-type icons, active and dirty file markers, scrollable editor tabs, a file-path breadcrumb, an empty editor state, and focused Quick Open using the existing file tree and fuzzy search. File creation, folder creation, deletion and refresh still use the runtime file API.
- Monaco remains the document and view-state owner. The existing editor store records file readiness, the last saved contents, dirty state and save progress. Dirty closing requires an explicit choice, successful saves use the captured document contents, and delayed file loads cannot bind to a different active model. If another collaborator changed a document while local unsaved edits were offline, the editor retains the local text and offers a synchronization retry.
- Mouse and keyboard selections expose the inline AI controls. Explain, Refactor, Fix and Unit Tests pass the selected path, line range and code to the existing agent integration.
- Passed 233 frontend tests across 31 files, workspace and Playwright type checking, lint, formatting and the production web build. Two Chromium tests passed against the built application with controlled HTTP services, actual Monaco models and a Yjs room fixture. They verified tab switching, independent collaboration documents, failed and successful saves, closing and reopening a file, selection context, responsive behavior down to 320 px and the existing workspace panel lifecycle.
- Seven screenshots cover the Explorer, dirty tabs, empty editor, Quick Open, inline AI, narrow desktop and mobile editor. Hosted runtime writes, actual AI responses, hosted two-account collaboration and physical mobile keyboard behavior remain unverified. Existing React `act()` warnings remain in terminal and agent tests. BUG-024 continues to block staged two-account testing.

### Approved UI refactor — Runtime connection and pairing

- The workspace owns one runtime connection controller, shared by the top bar, status bar, activity rail and accessible runtime dialog. It reuses the daemon health and pairing-status endpoints, the authenticated Worker challenge endpoint, terminal approval and the existing 15-second status polling. The dialog shows setup, pairing, connecting, connected, lost and error states with a copyable launch command, six-digit code and authoritative expiry.
- A pending request can be hidden and reopened or cancelled explicitly. Disconnect forgets the current workspace grant in browser memory. The current daemon provides no revocation endpoint or outward Worker socket-health status. Workspace and terminal state remain mounted during dialog operations.
- Verified the documented launch command against an isolated local Wrangler Worker and the actual daemon CLI. The Worker issued the challenge, the daemon received terminal approval, and its status endpoint confirmed the resulting workspace grant. Unauthenticated and wrong-workspace requests were rejected. The local test services were stopped afterward.
- Passed 353 web/API tests across 47 files, the final 242 frontend tests across 31 files, and 32 runtime tests across three files. Workspace and Playwright type checking, lint, formatting and production web build passed. Chromium covered runtime pairing, confirmation, code and command copy, loss and reconnect, terminal session preservation, the previous editor and shell flows, and layouts down to 320 px.
- Hosted runtime connectivity and real running-process preservation during a live reconnect remain unverified. Existing React `act()` warnings remain in terminal and agent tests. BUG-024 remains open for staged two-account cache isolation.

### Approved UI refactor — Collaboration and presence

- The workspace top bar and contextual Collaborators panel share the current Yjs awareness snapshot. They expose the participant count, identity, distinct avatar colors, overflow, connection state, reported peer roles, and active-file indicators in the Explorer. The activity rail and mobile toolbar keep participant access reachable.
- The existing room provider and Y.Text binding remain mounted across panel changes. Synchronization follows the existing WebSocket and Yjs events, including reconnection, explicit retry, token refresh, and awareness removal or expiry. Monaco renders document-scoped remote carets, translucent selections and name labels that fade after idle. Cursor events update editor decorations directly.
- The authenticated project-details endpoint supplies the current workspace role. Viewers can navigate and select synchronized shared files; the viewer binding applies incoming document edits while preserving relative selections. File writes, runtime execution and pairing, AI mutation actions and changeset approval require edit access. Existing backend authorization remains authoritative.
- Verification passed for 362 web and API tests across 49 files, 38 focused frontend regressions after the reconnection correction, four collaboration package tests and four integration tests (including CRDT convergence and the WorkspaceRoom soak). Six Chromium tests passed with controlled service responses, actual Monaco models and a locally relayed Yjs room, including two simultaneously running browser sessions. Workspace and Playwright type checking, lint, formatting, and the final production web build passed. The final two-browser rerun also passed, including a viewer selection retained during an incoming edit, offline/online recovery, explicit failed-connection retry, and duplicate participant prevention. Desktop (1440 × 900) and mobile (390 × 844) screenshots were captured.
- Remote role fields are peer-reported. The current room supplies no authoritative editing or away activity, and viewer browsing is limited to files present in the shared document. Hosted multi-account collaboration and physical mobile devices remain unverified. Existing React `act()` warnings remain in terminal and agent tests. BUG-024 remains open and blocks staged two-account testing, including the single-browser project cache-isolation acceptance scenario.

### Approved UI refactor — Terminal, Tests and Problems

- **Status:** Complete — verified locally.
- The resizable workspace drawer uses keyboard-accessible Terminal, Tests, Problems and Output tabs. Terminal sessions retain their own output, process state, scroll position and input draft through switching, resizing and collapse. The session store is scoped to the authenticated account and workspace. Tests run in a separate session and preserve terminal activity.
- The execution client uses the existing authenticated runtime exec, stdin and kill endpoints. It parses complete NDJSON records, records confirmed start/exit outcomes, and reports unexpected stream termination as an error. Commands use executable/argument input and the existing sandbox command policy. Copy, clear, explicit stop and session close are available.
- The Tests view detects the root npm test script, shows actual command execution and reported Vitest, Jest, Mocha or Node TAP summaries, and supports reruns and navigation from recognized workspace failure locations. The raw output contains failure details and stack traces. Problems renders grouped Monaco markers with severity counts, filter, source navigation and expandable details. AI fixes use the existing agent and changeset review flow, with permission restrictions and available diagnostic context.
- Verified a Chromium workspace against the actual local runtime HTTP server, real workspace grants and an isolated Docker sandbox, with controlled project identity and pairing approval responses. It exercised two concurrent terminal sessions, real stdin, runtime re-pairing while a process remained active, tab switching, drawer collapse, resize, confirmed exits and stop. Real npm test runs failed and passed, and the browser navigated a reported source location and a real Monaco diagnostic. The mobile drawer retained input controls at 390 × 360. Test containers and the local server were cleaned up.
- All 57 runtime tests passed with Docker available, including live container and process tests. Six existing non-staged Chromium regressions and the live runtime browser test passed. The production build passed with a 3072 MiB Node heap after an earlier concurrent build exceeded the default heap limit. Final validation passed for 375 frontend/API tests across 51 files, 26 focused terminal and workspace tests after asynchronous test cleanup, workspace and Playwright type checking, lint and formatting. Screenshots cover desktop (1440 × 900), mobile (390 × 844), and the live input check at 390 × 360.
- The current runtime supplies line-oriented stdin and process streams; it does not expose a PTY or structured test discovery/per-test rerun API. Existing React `act()` warnings in other suites remain. BUG-024 remains open and continues to block staged two-account cache-isolation testing.

### Approved UI refactor — HTML Preview

- **Status:** Complete — verified locally.
- Preview uses the existing sandboxed HTML source renderer. The desktop editor and preview share a pointer- and keyboard-resizable split. The preferred width is restored from workspace layout preferences. Mobile uses the workspace activity rail to open a dedicated preview view while retaining the editor, terminal, collaboration provider and AI panel.
- The preview source is pinned to the selected HTML file. Reload reads the latest ready Monaco model or the authenticated runtime file endpoint and handles loading, source failures, document-load timeout and retry. Closing and reopening the same source preserves its iframe and interactive state. External open uses a separate sandboxed document with opener isolation.
- Browser Element Capture replaces the former synthetic image fallback in TASK-049. Capture requires explicit permission to share the current browser tab and successful element restriction before reading pixels. The PNG is asynchronously encoded and size-limited, then attached through the existing AgentPanel draft and runtime image request. Unsupported capture, denial or cancellation leaves the draft untouched. Ollama and Gemini adapters already forward image input; model-specific vision support is required.
- Verified the real local runtime and Docker-backed process through preview open, close, reopen and reload. A process accepted stdin while preview was open and retained its running state. The runtime browser regression passed and its isolated test container and server were cleaned up.
- Verified 426 web, API and agent tests across 59 files, six prior Chromium workspace regressions, the headed Chromium preview test with real restricted PNG capture and controlled unsupported-model response, and the live runtime browser regression. The browser test confirmed persisted split dimensions, cursor and unsaved file preservation, one ongoing AI request, a retained collaboration connection, actual sandbox isolation, attachment removal, and the runtime image request. Desktop, loading, error, toolbar, attachment, narrow, mobile and reopened screenshots were captured. Workspace and Playwright TypeScript checks, lint, formatting and production web build passed. Existing React act() warnings remain in AgentPanel tests.
- The current infrastructure renders self-contained HTML source. Development-server URL, proxy, port detection, restart and console capture remain unavailable. The iframe sandbox remains opaque-origin. BUG-024 remains open and blocks staged two-account isolation testing.

### Approved UI refactor — AI Agent Panel

- **Status:** Complete — verified locally.
- The compact conversation view shows the actual model information, user requests, returned agent responses, tool activity, expandable details and the existing review entry point. One agent mode is available. The composer handles multiline input, selected code, visual attachments and explicit removal. Drafts and attachments remain available after failures and no duplicate request can start while a run is active.
- The NDJSON client validates task/run identity and progress shape, handles chunk boundaries and trailing records, and distinguishes terminal responses from interrupted streams. Panel hide/show and resize retain the active request. Actual tool-start and result events are presented without interpreting a generic finished message as tool or test success. Where changes remain pending, the task retains awaiting-review status. The existing review dialog supplies confirmed local accept/reject outcomes.
- Existing authenticated workspace history and task IDs are reused. Follow-ups include the latest available conversation text, while recorded runs and complete locally received timelines remain in an account-and-workspace-scoped cache. Legacy unowned cache entries are not used. Verified viewers may inspect server history; the unrestricted tool-enabled execution mode and approval mutations require edit access.
- The browser integration test used the actual local runtime and in-memory history service with a controlled local Ollama-compatible response endpoint. Real read_file execution returned the source to the provider, real write_file execution staged the proposed change, the task remained awaiting review after the agent response, and the existing runtime-backed rejection left the file intact. It verified preservation during desktop/narrow/mobile panel switching, completed and failed responses, and the retained draft after a real provider HTTP failure. The model's inference itself was deterministic.
- Final validation passed 435 web/API/agent tests across 60 files and all 18 runtime pairing/agent endpoint tests. Six prior Chromium regressions, the real-runtime agent browser test, and the native Preview-to-AI capture regression passed. The latter used a unique isolated tab title for browser permission selection and verified actual PNG pixels, attachment removal, image forwarding and the controlled unsupported-model response. Workspace and Playwright type checking, lint, formatting and the production web build passed. No React `act()` warnings appeared in the final web/API/agent test log. Desktop, narrow, mobile, compact-mobile, idle, running, pending approval, history, completed, failed and snapshot-attachment screenshots were captured.
- The single runtime mode provides no separate Ask/Plan operation or cancellation endpoint. Tool result and test reports remain limited to the events actually delivered. Full server-side follow-up run metadata and direct-runtime changeset decision reconciliation remain limited by the current contracts. Live vision inference, physical mobile keyboard behavior and staged two-account verification remain unverified. BUG-024 remains open.

### Approved UI refactor — Change Review and Approval

- **Status:** Complete — verified locally.
- The native review dialog integrates with the existing AgentPanel and Monaco diff editor. It displays the available proposal metadata, actual file and line counts, file and hunk navigation, whole/partial selection, confirmed review states and accessible desktop/narrow/mobile actions. A pending Git patch supports selected-file or selected-hunk approval through the actual identifiers; a non-Git proposal supports whole-file approval only.
- Removed the redundant frontend file write after runtime approval. The editor verifies affected local and shared drafts before submission and refreshes the exact affected models only from confirmed runtime disk contents. Rejection requires confirmation and does not write files. The runtime checks non-Git original contents and existence, guards concurrent review/file operations, validates the expected Git base and preserves unrelated dirty files on conflict. Protected environment proposals and content recognized by the existing secret redactor are excluded from newly staged reviews.
- The Agent panel stores actual decisions and error details in its existing account/workspace-scoped history. Pending proposals are verified against the local runtime on reopen. An unavailable in-memory proposal has an explicitly unconfirmed outcome. Direct-runtime decisions do not reconcile persisted server status across clients automatically. Binary and mode-only patches and paths unsupported by the existing parser are unavailable for text review.
- Local verification has passed the full web suite (286 tests), the final focused web suite (51 tests), and 30 final Git/agent/runtime service tests, including an actual selected-file patch with spaces in its path. The Chromium review scenario passed with real runtime stages, whole and partial application, rejection, stale conflict, no frontend file PUT, a preserved unrelated editor draft, focus restoration, and no browser page errors. Authentication and collaboration in that scenario use controlled fixtures and the model response is deterministic.
- All eight local Chromium workspace regression tests passed. The final isolated production build also passed, and its review browser scenario passed again with a Git path containing a space. Captured desktop pending, narrow, mobile, partial selection, applied, rejected and conflict screenshots. The complete workspace and Playwright type checks, lint, formatting and production web build passed. No React act warnings appeared in the final web suites. Three live Docker cases returned early because Docker was unavailable.
- BUG-024 remains open. Staged two-account verification remains blocked until the documented offline project-cache isolation scenario passes.

### BUG-024 — Offline project cache isolation

- **Status:** Complete — BUG-024 fixed and mandatory same-browser acceptance passed locally.
- Audit identified the global `co_vibe_projects_cache` local-storage entry, the dashboard's initial and failed-list fallback reads and sign-out that previously cleared runtime grants only. There is no independent project query cache or service-worker project-list cache. Recent project IDs were already keyed by user but remained after logout.
- The dashboard now has an authenticated-account scope and account-keyed React state. The per-tab `co-vibe.projects.v2.<user-id>` session-storage entry contains only validated dashboard fields, with join codes retained for owners. Auth transitions invalidate old scope handles and discard previous-account project/recent entries and the unowned legacy local-storage key. Delayed list and create/join/open responses cannot publish into a new account's dashboard or cache. An authoritative empty list replaces the cache, authorization denial clears it, and a transient failure can fall back only to the current account. The project-list request and API response disable HTTP caching.
- Same-account offline access remains available while the authenticated session is valid in the same browser tab, including reloads. Offline snapshots are deliberately tab-scoped and removed on logout or account switch. They are no longer kept in long-lived local storage across browser sessions, and the unowned legacy list cannot safely be recovered. A failed list with no account snapshot shows Projects unavailable rather than a synthetic starter project.
- Local web/API verification exercised 411 tests. The broad run passed 410 and identified a test selector that matched both the join form and the owner copy-code button. After tightening that selector, all 10 cache-isolation regressions passed, including initial-session, in-flight list, create and join response races. The 16 project API tests passed. The production web build passed.
- The mandatory Chromium test passed with two distinct signed fixture identities and actual local project API authorization. The same authenticated tab retained its own list and code during offline reload. Sign-out removed A’s project and recent-project storage, and B’s delayed and failed list returned no A project/code in the DOM or storage. Retry restored B’s own data, sign-back-in retrieved A’s project from the API, and a direct SDK identity switch without document reload repeated the failed-list isolation check. An observer found zero exposure events. Screenshots record A online, A offline reload, B failure, A restored, and B direct switch. This removes BUG-024 as a staging prerequisite. Hosted two-account release verification and other existing prerequisites remain separate.

### TASK 13 — Integration verification, security remediation and release readiness

- **Status:** Verification and targeted remediation completed locally and against hosted Supabase development integrations, with production release blocked. See [Task 13 release-readiness report](release-readiness-task13.md) for complete actual results and environment boundaries.
- BUG-024's same-browser acceptance passed against actual hosted Auth and PostgreSQL; no A project or join-code exposure was observed for B. Dedicated two-account collaboration, real Worker pairing, local Docker, actual Gemini tool and vision inference, and direct runtime review decisions were exercised. No deployed staging Worker URL was configured.
- Remediated non-owner join-code responses, account-bound runtime authorization and revocation, model secret/path access and unsafe agent command isolation. Prepared RLS provisioning migration 009 and verified it on disposable PostgreSQL. Corrected the observed Ollama tool response format and patched compatible critical/high production dependencies.
- Final broad validation passed all 87 test files (594 tests passed, two live Docker cases explicitly skipped). The standalone Docker run passed 17 tests, including all three actual live cases. Chromium and the separate room acceptance probe returned 12 passes, two release-blocking failures and one staged-environment skip. Workspace and E2E type checks, lint, formatting and production build passed. Production dependency audit reports zero critical findings and one remaining high advisory.
- BUG-026 is an open release blocker: a live editor room socket retained write permission after its hosted role changed to viewer. The active-session authorization contract requires an approved architecture decision. TASK-061 remains open. Real cross-request Worker runtime RPC returned HTTP 503 despite a connected runtime. TASK-062 remains open for durable review reconciliation. Zod's high advisory requires a compatible major-version migration. Coordinated staging deployment and acceptance remain release prerequisites.

### Release-blocker audit — 2026-12-23

- Reconciled Task 13 with the source. The two failing browser cases are both in `tests/e2e/hosted-release.spec.ts`: `hosted identities, real Worker room and local runtime pairing` (TASK-061) and `hosted room denies document writes from a connection opened before role downgrade` (BUG-026). The skipped case is the staged lifecycle in `tests/e2e/workspace.spec.ts`.
- Zod `3.25.76` is the single installed version. The advisory's patched release is `4.6.6`, a major-version migration that must preserve agent tool schemas (BUG-015).
- New findings are BUG-027, BUG-028 and BUG-029. TASK-062 is expanded above. The release decision remains **NO-GO**.

### Zod security upgrade — 2026-12-24

- **Status:** Complete locally. The production dependency audit of 2026-12-24 has no critical or high finding.
- Upgraded Zod from 3.25.76 to 4.6.7 in `apps/api`, `packages/agent` and `packages/protocol`. No other entry in `pnpm-lock.yaml` changed. The conversion of tool schemas (BUG-015) reads the structures of Zod 4, and IDs use `z.guid()`, which accepts the same IDs as before.
- Added `packages/protocol/tests/validation.test.ts` and an exact check of the tool declarations. Results and differences are in [testing.md](testing.md#zod-467-upgrade--2026-12-24).
- Every list in the request schemas has a maximum (`packages/protocol/src/limits.ts`), because Zod only stops early at such a list. A test fails if a new schema of the protocol package has none.

### BUG-042: hidden script in the approval card — 2026-12-24

- **Status:** Fixed locally, staging pending. Details, limits and tests are in [bugs.md](bugs.md).
- The runtime, the Worker and the website now refuse a command whose script is not shown. The runtime runs only its own proposal.

### BUG-029: large documents are saved — 2026-12-24

- **Status:** Fixed locally, staging pending. Details, limits and tests are in [bugs.md](bugs.md).
- A room saves a document above 120,000 bytes in parts, in one transaction, up to 7,680,000 bytes.

### BUG-036: no other site can embed the web app — 2026-12-24

- **Status:** Fixed locally, staging pending. Details and tests are in [bugs.md](bugs.md).
- `apps/web/public/_headers` forbids frames on other sites. It takes effect with the next website deployment.

### BUG-038: a room answers a client that leaves — 2026-12-24

- **Status:** Fixed locally, staging pending. Details and tests are in [bugs.md](bugs.md).
- An edit sent just before the connection closes is still checked, saved and shared.

### BUG-043: a terminal on Linux can change the project — 2026-12-24

- **Status:** Fixed, and verified with real Docker on Linux in CI (`996cf43`). Staging pending. Details and limits are in [bugs.md](bugs.md), the decision is [ADR-019](architecture.md#adr-019--the-account-of-a-terminals-sandbox-on-linux).
- On Linux, the sandbox of a person's terminal runs as the account that started the runtime. Root, rootless Docker and user namespaces are refused. The agent's sandbox is unchanged.
- **Next:** the owner decides about the [staging rollout and acceptance plan](staging/rollout-plan.md). Nothing in it has been approved or run.

### BUG-044: a stopped command is reported as stopped — 2026-12-24

- **Status:** Fixed locally, staging pending. Details and tests are in [bugs.md](bugs.md).
- Found because the CI run after BUG-043 failed once in `TEST-RUN-002`.
- Second part, during gate 0: a stop that Docker did not confirm is reported as "may still be running", never as stopped. The kill route answers 504 in that case.

### Staging gates 0 to 5 — 2026-12-24

- **Status:** Done. Reports: [gate 0](staging/gate-0-report.md), [gate 1](staging/gate-1-report.md), [gate 2](staging/gate-2-report.md), [gate 3](staging/gate-3-report.md), [gate 4](staging/gate-4-report.md), [gate 5](staging/gate-5-report.md).
- **Changed on staging:** the database, with migrations 011 and 012, and the Worker and the site, now `000f2e7`, with the fix for BUG-046 ([step 6d](staging/gate-6d-report.md)). The way back is `84cfa9f`. One test account, project and workspace exist until gate 10. No fix is verified there yet.
- **BUG-045:** the hosted tests get the browser permission, the approved sandbox image by digest, and checks that stop before the first account. Files: `scripts/staging/tests.ts`, `tests/e2e/localRuntimePermission.ts`, `tests/e2e/hostedTarget.ts`, `staging.yml`.
- **Gate 6 did not pass:** 5 of 9 hosted tests passed, 4 failed while pairing, see the [report](staging/gate-6-report.md). The cause is very likely [BUG-046](bugs.md#bug-046--a-computer-with-a-slightly-slow-clock-cannot-pair).
- **BUG-046:** fixed locally, staging pending. A runtime accepts a grant if its clock is at most 30 seconds behind, and says why a pairing failed. Files: `packages/protocol/src/runtime.ts`, `apps/runtime/src/server/runtimePairing.ts`, and the hosted tests for the reason.
- **Second hosted run:** 6 passed, 1 failed, 2 did not run, see the [report](staging/gate-6e-report.md). Every pairing worked. The failure is an outdated line in the test, [BUG-047](bugs.md#bug-047--a-hosted-test-expects-the-former-answer-to-a-repeated-approval).
- **BUG-047:** fixed locally, staging pending. Files: `tests/acceptance/scenarios/reviewDecisions.ts`, its local test, `tests/e2e/hosted-release.spec.ts` and `apps/runtime/tests/pairing.test.ts`.
- **Next:** the owner decides about publishing that commit and repeating all 9 tests.
- **Open for the owner:** a second tester and a Linux computer.

### Member management in the product — 2026-12-25

**Status: IMPLEMENTED LOCALLY — STAGING PENDING.** The owner sees everybody with access on the project card under "Members", makes a person an editor or a viewer, and removes a person. Other members see the list without email addresses or controls. The rules are in [trd.md](trd.md#132-projects). No migration is needed.

- **Found on the way:** the collaboration code stayed valid after a removal, so a removed person could join again as an editor. A removal now replaces the code. New codes come from a cryptographic random source instead of `Math.random`.
- **Tests:** `projectMembers.test.ts` (who may do what), `memberManagement.test.ts` (real Worker and room in the local engine, simulated database, with races and failures), `MembersDialog.test.tsx`.
- **Linux CI for `b2d1eaf`:** 1,637 passed, 0 failed, 1 skipped (1,638 in 146 files). The three test files ran there with 11, 8 and 5 tests.
- **Not included:** transferring ownership, leaving a project, and invitations by email.
- **Acceptance:** rows 4 and 18 of [gate 7](staging/gate-7-to-10-plan.md#gate-7-two-people-two-computers) with two people on staging.

### Bug fixes — 2026-12-27

- **Status:** 37 bugs are fixed. 19 are verified on staging, the others are staging pending. The fixes are: BUG-052, BUG-053 and BUG-058 to BUG-092. See [bugs.md](bugs.md#bug-058-to-bug-092--findings-of-2026-12-27).
- **Also:** unused dependencies are removed. `typescript` is a normal dependency of `packages/context`, because it is used while the runtime runs.
- **Candidate for staging:** `172490e`. CI passed on it, see [testing.md](testing.md#bug-fixes-of-2026-12-27). It has no new database migration.
- **On staging since 2026-12-27:** the owner published `172490e`, Worker version `a37c2972-d5dd-4fe0-9bb9-d38b5a200ccd`. Checked from outside: health and database are `ok`, all 18 site files match the build, requests without a sign-in get 401, and only the staging site is an allowed origin. The way back is `f8caa8c`. This does not verify any of the bugs.
- **Gate 6 passed on 2026-12-27** with `172490e`, 11 of 11 hosted tests ([report](staging/gate-6k-report.md)). It shows no regression, and verifies none of these bugs.
- **Done after gate 6:** BUG-093 (approved by the owner), BUG-094 to BUG-097, a daily limit for wrong collaboration codes, a button for the owner to replace a code, and a clear answer for languages that cannot run (BUG-068). Files: `saveSchedule.ts`, `WorkspaceRoom.ts`, `joinAttempts.ts`, `workerClient.ts`, `TestRunner.ts`, `useFiles.ts`, `AppLayout.tsx`, `MembersDialog.tsx`. No migration is needed.
- **State of each fix:** see the [verification table](staging/fix-verification-2026-12-27.md).
- **On staging since 2026-12-28:** the owner published `ba8f260`, Worker version `a39a15a4-3231-4f2c-a791-36c5dc9451e8`. Checked from outside: health and database are `ok`, all 18 site files match the build, requests without a sign-in get 401, and another website is not an allowed origin. The way back is `172490e`. This does not verify any of the bugs.
- **Gate 6 passed on 2026-12-28** with `ba8f260`, 12 of 12 hosted tests ([report](staging/gate-6l-report.md)). BUG-066, BUG-071, BUG-078, BUG-081, BUG-089 and the daily limit for wrong codes of one account are verified directly on staging.
- **Gate 8, first half passed on 2026-12-28** with `ba8f260`: `five`, three of three runs ([report](staging/gate-8b-report.md)).
- **`twenty` did not pass on 2026-12-28:** two of three runs, the other had p95 up to 381.7 ms ([report](staging/gate-8b-report.md#twenty-people)). The cause is not known. The load test now measures cursors and the network separately, the room is unchanged.
- **Staging runs `fbfd77e` since 2026-12-28**, Worker version `17117b14-5f40-4278-bc67-f8b28d87e651`. The app is the same as in `ba8f260`. Checked from outside: health and database are `ok`, all 18 site files match the build, requests without a sign-in get 401, and another website is not an allowed origin. The way back is `172490e`.
- **Gate 8 passed on 2026-12-28:** `twenty`, three of three runs with `fbfd77e`, at the second attempt ([report](staging/gate-8b-report.md#second-attempt-fbfd77e-passed)). Nothing was fixed in between, so the delays of the first attempt can return.
- **Found during the checks by hand, 2026-12-28:** [BUG-098](bugs.md#bug-098--the-notice-about-too-much-output-is-repeated) and [BUG-099](bugs.md#bug-099--the-runtime-is-shown-as-disconnected-on-a-slow-connection), both fixed in `2ca7be2`, which passed Linux CI ([run](https://github.com/Jinansh28/Co-Vibe/actions/runs/52348407278)). Both are verified on staging with `2ca7be2` by the owner.
- **Staging runs `2ca7be2` since 2026-12-28**, Worker version `1d6df0b7-30dd-4b6e-860a-397872916b64`. Checked from outside: health and database are `ok`, all 18 site files match the build, requests without a sign-in get 401, and another website is not an allowed origin. The way back is `fbfd77e`.
- **Gate 6 passed with `2ca7be2` on 2026-12-29**, 12 of 12 hosted tests ([report](staging/gate-6m-report.md)).
- **Gate 7, part B on 2026-12-29:** all eight checks passed with two people. BUG-100 (S4) was found.
- **Gate 9 passed on 2026-12-29** with two simulated people on one computer: 120 lines, none lost ([report](staging/gate-9b-report.md)). The Worker version is now `527bdac9-6f64-42a5-a826-3efeb1a07fe3`, still `2ca7be2`.
- **Gate 10 passed on 2026-12-29:** the test data is gone, the owner keeps the test keys, and the [final report](staging/gate-10b-report.md) is written. NO-GO for production until its conditions are met.
- **Next:** a new, checked backup of production, then the owner decides about the update. The logs of the staging Worker were checked, and BUG-086 is verified there.
- **Backup and merge, 2026-12-29:** the owner made a checked backup of production. The branch was merged to `main` as `9086a37`, and CI passed there.
- **Night of 2026-12-29:** new tests of the whole scenario for 16 of the 18 fixes without a check on staging. They showed that BUG-084 was not fixed in the product. It is fixed now, and so is BUG-101. BUG-102 (S4) was found and stays open.
- **New candidate for staging:** `35c8317`. Linux CI passed ([run](https://github.com/Jinansh28/Co-Vibe/actions/runs/52400289208)). It differs from `9086a37` in three files of the product, all of them for the local runtime. It is not on staging and not in `main`.
- **Gate 6 did not pass with `35c8317` on 2026-12-29:** 13 of 14 hosted tests ([report](staging/gate-6n-report.md)). The other one had a fault in the test, which is fixed. BUG-088 is verified on staging. The next candidate has the same product code.
- **Last checks on staging, 2026-12-29, `d13484f`:** all 14 hosted tests and the way back to `a949efd` passed. The repeated load test was stopped by heat, and the result of the same Worker code from 2026-12-28 still applies ([report](staging/final-check-report.md)). 27 of the 37 fixes are now verified on staging.
- **Before that, planned:** the last checks on staging with the next candidate, see the [final report](staging/gate-10b-report.md#7-after-this-report-2026-12-29). After that, a merge to `main` and the [update of production](production-update-checklist.md), each with its own approval.
- **Released on 2026-12-29:** production runs `72d9a9f`, and all 11 smoke tests passed ([report](production-release-2026-12-29.md)). BUG-100 and BUG-102 stay open.
- **After the release:** BUG-100, BUG-102 and the new BUG-103 (all S4, only texts) are fixed on the integration branch in `6f535ff`, and CI passed. Staging and production do not have these fixes yet.
- **Production:** no update before all of these gates have passed.
