# Co-Vibe — Collaborative AI Vibe-Coding Workspace

Co-Vibe is a realtime collaborative IDE designed for AI agent integration, featuring a local runtime daemon and a durable cloud architecture.

## System Architecture

```mermaid
flowchart TD
    subgraph Frontend ["Frontend Shell (React/Vite)"]
        UI[IDE Layout]
        Editor[Monaco Editor]
        State[Zustand Store]
        Yjs[Yjs CRDT Docs]

        UI <--> Editor
        Editor <--> State
        State <--> Yjs
    end

    subgraph API ["Cloudflare Worker API"]
        Router[Hono API]
        Auth[JWT Middleware]
        Room[Durable Object: WorkspaceRoom]

        Router -- Auth --> Room
    end

    subgraph Local ["Local Runtime Daemon (Node.js)"]
        Pairing[Pairing Server]
        WsClient[WebSocket Client]
        DockerMgr[Docker Sandbox Manager]
        ProcMgr[Process & Stream Manager]

        Pairing --> WsClient
        WsClient --> DockerMgr
        DockerMgr --> ProcMgr
    end

    subgraph DB ["Supabase (PostgreSQL)"]
        Users[(users)]
        Projects[(projects)]
        Sessions[(collaboration_sessions)]
    end

    Frontend -- REST (API) --> API
    Frontend -- WebSocket (Sync) --> Room
    Local -- WebSocket (Control) --> Room
    API -- SQL --> DB
```

## Prerequisites

- **Node.js**: v22+
- **pnpm**: 11.24+
- **Docker**: Engine running locally (for the runtime sandbox)
- **Supabase**: Account for database and auth
- **Cloudflare (Optional)**: Wrangler for deployment

## Installation

1. **Clone the repository:**

   ```bash
   git clone <repository_url>
   cd co-vibe-monorepo
   ```

2. **Install dependencies:**

   ```bash
   pnpm install
   ```

3. **Install Playwright Browsers (for E2E tests):**
   ```bash
   npx playwright install
   ```

## Environment Setup

Create the appropriate `.env` files for the web and runtime apps based on their configurations.

### Frontend (`apps/web/.env.local`)

Create an `.env.local` file in `apps/web/`:

```env
VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_ANON_KEY=your-supabase-anon-key
```

For password recovery, add each frontend origin's exact `/reset-password` URL to the Supabase Auth redirect allowlist. For local Vite development this is usually `http://localhost:5173/reset-password`. The recovery email template must direct the user through Supabase's confirmation link. [Supabase redirect settings](https://supabase.com/docs/guides/auth/redirect-urls)

### API Worker Secrets

For local development with Wrangler, or to deploy, you need to set these secrets via `wrangler secret put <NAME>` or in a `.dev.vars` file in `apps/api/`:

```env
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_SERVICE_ROLE_KEY=your-supabase-service-role-key
SUPABASE_JWT_SECRET=your-supabase-jwt-secret
RUNTIME_JWT_SECRET=your-runtime-jwt-secret
```

### Database

Set `DATABASE_URL` in `.env` or your shell, then name the database you mean:

```bash
# A database on this computer
pnpm db:migrate --target=local

# The hosted development project. The reference must match DATABASE_URL.
pnpm db:migrate --target=development --project-ref=your-project-reference
```

The command shows the target and the pending migrations, and asks before it changes anything. `pnpm db:rehearse` runs every migration on a throwaway Docker database instead.

### Staging

Staging has its own commands, all named `staging:*`. See the [staging deployment runbook](docs/staging/deployment-runbook.md). `pnpm deploy:api` and `pnpm deploy:web` refuse to run. Production has its own commands, all named `production:*`, and each change needs approval. See the [launch plan](docs/production-launch-plan.md).

## Execution Commands

### Development

Start each service in a separate terminal so the runtime can read pairing approval:

```bash
pnpm dev:api
pnpm --filter @co-vibe/web dev
pnpm --filter @co-vibe/runtime exec tsx src/index.ts
```

Set `RUNTIME_SERVER_URL` to the same Worker used by the web app. It defaults to `http://localhost:8787` for local development. Configure `RUNTIME_JWT_SECRET` on the Worker only, with a value distinct from `SUPABASE_JWT_SECRET`.

Open a workspace as an owner or editor, select the runtime indicator and choose **Connect Runtime**. Enter the six-digit code from the browser in the runtime terminal. The code expires after five minutes and can be redeemed once. Browser grants are kept in page memory and expire within 24 hours. Pair again after a browser reload, account change, runtime restart, or grant expiry. Disconnect removes the current workspace grant from the browser while the daemon and running processes continue.

### Testing & Validation

**Unit & Integration Tests:**

```bash
pnpm test
pnpm test:coverage
```

**End-to-End Tests:**

```bash
pnpm test:e2e --headed
```

Approve each browser context's runtime pairing in the local terminal during the workspace E2E.
**Code Quality:**

```bash
pnpm lint
pnpm typecheck
pnpm format:check
```

### Deployment

Deploy the Cloudflare Worker API:

```bash
pnpm --filter @co-vibe/api run deploy
```
