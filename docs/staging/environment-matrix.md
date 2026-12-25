# Environment matrix

**Status:** The repository enforces these rules, 2026-12-23. Staging values exist for the database, Worker and site. The AI key and the GitHub environment values do not. No production value has been created. See [architecture.md](architecture.md) for the design and [the deployment runbook](deployment-runbook.md) for the commands.

This file lists names only. Never add a secret value to it.

## Environments

|                     | Development                                                      | Staging (proposed)                                   | Production                                                             |
| ------------------- | ---------------------------------------------------------------- | ---------------------------------------------------- | ---------------------------------------------------------------------- |
| Purpose             | Daily work on one computer                                       | Release acceptance                                   | Real users. **NO-GO**                                                  |
| Supabase            | One **hosted** project in Mumbai, development only               | New project `co-vibe-staging`, Mumbai (`ap-south-1`) | None found                                                             |
| Worker              | `wrangler dev` on `localhost:8787`                               | `co-vibe-api-staging`                                | `co-vibe-api` in `wrangler.toml`. Whether it was deployed is not known |
| Cloudflare account  | Not needed                                                       | New account used only for staging                    | Not known. Wrangler is not signed in                                   |
| Web                 | Vite on `localhost:5173`                                         | Pages project `co-vibe-web-staging`                  | `co-vibe-web` in `deploy-web.ts`. The address did not resolve          |
| Durable Objects     | Local Wrangler storage                                           | SQLite from the first deployment                     | `new_classes` (key-value) in configuration                             |
| Runtime             | `127.0.0.1:7890`, connects to the local Worker                   | `127.0.0.1:7891` on each tester's computer           | Each user's computer                                                   |
| Accounts            | Developer accounts                                               | Disposable, created per run                          | Real users                                                             |
| Changed by TASK 15? | Only the commands that could reach it by accident, after Phase C | Yes, after approval                                  | No                                                                     |

Two points differ from the task description:

- **Development uses a hosted Supabase project, not a local one.** The owner confirmed on 2026-12-23 that it is development only. A mistake in development therefore reaches a real remote database.
- **No production deployment has been confirmed.** This task leaves production alone either way. The answer matters for [BUG-029](architecture.md#6-bug-029-production-storage), because an undeployed Worker can start on SQLite without a migration.

## Settings by component

**Type:** S is a secret. C is configuration that may be committed. **Staging source** is where the value must come from. "Refuse" means the command or service stops.

### API Worker

| Name                                                                      | Type | Development          | Staging source                                                | If missing in staging                               |
| ------------------------------------------------------------------------- | ---- | -------------------- | ------------------------------------------------------------- | --------------------------------------------------- |
| `ENVIRONMENT`                                                             | C    | `development`        | Staging Wrangler file, `staging`                              | Refuse                                              |
| `SUPABASE_URL`                                                            | C    | `apps/api/.dev.vars` | Staging Wrangler file, checked against the manifest           | Refuse. Today it falls back to memory               |
| `EXPECTED_SUPABASE_REF` (new)                                             | C    | Optional             | Staging Wrangler file, checked against the manifest           | Refuse                                              |
| `DEPLOY_COMMIT` (new)                                                     | C    | Not set              | Set by the deploy script                                      | Refuse to deploy                                    |
| `ROOM_LOCATION_HINT` (new)                                                | C    | Not set              | Staging Wrangler file, always `apac`, near the database       | Refuse to deploy                                    |
| `ALLOWED_ORIGINS`, `FRONTEND_URL`                                         | C    | `localhost:5173`     | Staging Wrangler file, checked against the manifest           | Refuse. Today it falls back to `localhost`          |
| `SUPABASE_SERVICE_ROLE_KEY`                                               | S    | `apps/api/.dev.vars` | Worker secret holding a new `sb_secret_` key                  | Refuse. Today it falls back to memory               |
| `SUPABASE_JWT_SECRET`                                                     | S    | `apps/api/.dev.vars` | Worker secret, see below                                      | Already refused outside development                 |
| `RUNTIME_JWT_SECRET`                                                      | S    | `apps/api/.dev.vars` | Worker secret, newly generated                                | Already refused outside development                 |
| `GITHUB_TOKEN_ENCRYPTION_KEY`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | S    | `apps/api/.dev.vars` | Not set at first. Later needs a staging-only GitHub OAuth app | GitHub connection is out of the first staging scope |

`SUPABASE_SERVICE_ROLE_KEY` keeps its name because four services read it. Only the kind of key changes.

`SUPABASE_JWT_SECRET` is still required even when Supabase signs user tokens with ES256, because the Worker keeps an HS256 fallback. If the new project signs with ES256, use a new random value that is stored only in the Worker. No HS256 token can then match. If the project signs with HS256, use that project's own secret. Check which applies during setup. It must differ from `RUNTIME_JWT_SECRET`, and the Worker already enforces that.

### Web build

These values are built into public JavaScript. None may be a secret.

| Name                     | Development             | Staging source                       | Note                                                                      |
| ------------------------ | ----------------------- | ------------------------------------ | ------------------------------------------------------------------------- |
| `VITE_SUPABASE_URL`      | `apps/web/.env.local`   | Manifest                             | Missing today means a placeholder address                                 |
| `VITE_SUPABASE_ANON_KEY` | `apps/web/.env.local`   | Staging settings file or CI variable | Holds the `sb_publishable_` key                                           |
| `VITE_API_URL`           | Not set                 | Manifest Worker URL                  | `VITE_API_BASE_URL` is the fallback name and must be empty in staging     |
| `VITE_WS_URL`            | Not set                 | Leave empty                          | Derived from `VITE_API_URL`                                               |
| `VITE_RUNTIME_URL`       | Not set, uses port 7890 | Manifest runtime endpoint            | The local file sets `VITE_RUNTIME_BASE_URL`, which the source never reads |

Vite loads `apps/web/.env.local` in every mode, including `staging`. The staging build must use its own settings directory. See [the build command](deployment-runbook.md#staging-web-build).

### Local runtime

| Name                                                             | Type | Development         | Staging source                                                                                            | If missing in staging                             |
| ---------------------------------------------------------------- | ---- | ------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `RUNTIME_SERVER_URL`                                             | C    | `apps/runtime/.env` | Manifest Worker URL                                                                                       | Refuse. Today it falls back to `localhost:8787`   |
| `WORKER_WS_URL`                                                  | C    | Fallback name       | Must be empty                                                                                             | Refuse if set                                     |
| `RUNTIME_PORT`                                                   | C    | 7890                | Manifest, 7891                                                                                            | Refuse                                            |
| `RUNTIME_ALLOWED_ORIGINS`                                        | C    | `localhost:5173`    | Manifest web origin                                                                                       | Refuse                                            |
| `BASE_WORKSPACE_ROOT`                                            | C    | Current folder      | New folder used only for staging                                                                          | Refuse. Today it falls back to the current folder |
| `SANDBOX_DOCKER_IMAGE`                                           | C    | `co-vibe-sandbox`   | `node:22-bookworm-slim`, the image that CI tests. `staging:test` sets it itself, with the approved digest | Refuse                                            |
| `GEMINI_API_KEY`                                                 | S    | `apps/runtime/.env` | Tester's staging-only key, in the staging file                                                            | Allowed only with a local Ollama model            |
| `GEMINI_MODEL`, `OLLAMA_BASE_URL`, `OLLAMA_MODEL`, `AI_PROVIDER` | C    | `apps/runtime/.env` | Staging runtime file                                                                                      | Refuse if no provider is chosen                   |

The runtime reads `.env` files again whenever agent information is requested, and fills any name that is still empty. `RUNTIME_ID` and `RUNTIME_AUTH_SECRET` appear in the local files, but the source no longer reads them.

### Migrations and deployment

| Name                             | Type | Development | Staging source                                | If missing in staging                   |
| -------------------------------- | ---- | ----------- | --------------------------------------------- | --------------------------------------- |
| `STAGING_DATABASE_URL` (new)     | S    | Never read  | Entered in the owner's shell for one command  | Refuse. No fallback to any other name   |
| `STAGING_DATABASE_CA_FILE` (new) | C    | Never read  | Certificate downloaded from the dashboard     | Refuse                                  |
| `DATABASE_URL`, `POSTGRES_URL`   | S    | Root `.env` | Never read                                    | Ignored                                 |
| `STAGING_SECRETS_FILE` (new)     | C    | Never read  | First deployment only, outside the repository | Optional. Refused inside the repository |
| `CONFIRM`                        | C    | Never read  | Workflow input, used only in GitHub Actions   | Refuse                                  |
| `CLOUDFLARE_API_TOKEN`           | S    | Not needed  | Token from the staging account                | Refuse                                  |
| `CLOUDFLARE_ACCOUNT_ID`          | C    | Not needed  | Manifest                                      | Refuse if set to anything else          |
| `CF_PAGES_PROJECT_NAME`          | C    | Not needed  | Manifest                                      | Refuse if set to anything else          |

### Hosted tests

| Name                                                                                      | Type | Staging source                                                                     | Replaces                                         |
| ----------------------------------------------------------------------------------------- | ---- | ---------------------------------------------------------------------------------- | ------------------------------------------------ |
| `STAGING_SUPABASE_SECRET_KEY` (new)                                                       | S    | A second `sb_secret_` key used only by tests                                       | `TASK13_SUPABASE_SERVICE_ROLE_KEY`               |
| `STAGING_SUPABASE_PUBLISHABLE_KEY` (new)                                                  | C    | Staging settings file or CI variable                                               | `TASK13_SUPABASE_ANON_KEY`                       |
| `STAGING_GEMINI_API_KEY` (new)                                                            | S    | Staging-only provider key with a spending limit                                    | `TASK13_GEMINI_API_KEY`                          |
| Supabase URL, Worker URL, web URL                                                         | C    | Manifest only                                                                      | `TASK13_*`, `STAGING_API_URL`, `E2E_BASE_URL`    |
| `STAGING_TOKEN`, `STAGING_NON_MEMBER_TOKEN`, `STAGING_PROJECT_ID`, `STAGING_WORKSPACE_ID` | S/C  | Only for `verify:staging`. Prefer `staging:test`, which creates its own identities | Unchanged. Stored tokens expire                  |
| `E2E_USER_EMAIL`, `E2E_USER_PASSWORD`, `E2E_USER_B_EMAIL`, `E2E_USER_B_PASSWORD`          | S    | Not used in staging. Only the manual local browser test reads them                 | Unchanged                                        |
| `COVIBE_HOSTED_RELEASE`, `COVIBE_HOSTED_TARGET`                                           | C    | Set by the staging test command                                                    | The first one alone, which any project could use |

## Where secrets may be stored

| Secret                      | Allowed                                                                    | Not allowed                                         |
| --------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------- |
| Worker secrets              | Cloudflare secret storage in the staging account, owner's password manager | Any Wrangler file, `.dev.vars`, chat, documentation |
| Staging database password   | Owner's password manager, the shell for one command                        | `.env`, CI at first                                 |
| Cloudflare token, test keys | GitHub `staging` environment, owner's password manager                     | Repository-level GitHub secrets                     |
| Runtime provider key        | The tester's staging runtime file, outside the repository                  | Worker, web build, shared files                     |

No secret may be shared between environments, including `RUNTIME_JWT_SECRET`.
