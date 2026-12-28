# Staging architecture

**Status:** Approved. Repository changes from TASK 15 Phase C are merged to `main`, 2026-12-23. The Cloudflare account, Pages project, Supabase project and GitHub environment exist. Migrations 001 to 012 are applied, the last two on 2026-12-24. The Worker and the site run commit `000f2e7` since 2026-12-24, see [step 6d](gate-6d-report.md). **The hosted tests have not passed**, see the [last report](gate-6e-report.md), so staging is not accepted yet. Every later migration, deployment and hosted test still needs separate approval.

**Release decision:** still NO-GO. BUG-026 stays open until its deployed-Worker tests and p95 target pass in staging.

| Document                                       | Covers                                                 |
| ---------------------------------------------- | ------------------------------------------------------ |
| This file                                      | Design, storage, runtime, acceptance, risks, decisions |
| [environment-matrix.md](environment-matrix.md) | Every setting and credential                           |
| [deployment-runbook.md](deployment-runbook.md) | Commands, manual setup, CI, rollback steps             |
| [migration-runbook.md](migration-runbook.md)   | Database setup, keys, test data, recovery              |
| [security-checklist.md](security-checklist.md) | Boundaries and checks                                  |
| [cost-and-capacity.md](cost-and-capacity.md)   | Prices, limits and expected load                       |
| [load-test-design.md](load-test-design.md)     | Proposal for measuring the authorization wait          |

## 1. What the analysis found

These findings change the plan from Phase A.

| Finding                                                                                                   | Evidence                                                             | Effect                                                                             |
| --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| The current migrations would probably fail, or lock the Worker out, on a new Supabase project             | Supabase announcements and a local PostgreSQL test                   | Handle 001 and add 010 [first](migration-runbook.md#two-problems-on-a-new-project) |
| Pairing a second person's runtime silently and permanently disconnects the first person's from the Worker | Read in `runtimeBridge.ts` and `workerClient.ts`                     | New [runtime design](#8-runtime)                                                   |
| CI has failed on `main` for at least its last five runs                                                   | Public GitHub API. The latest failed at **Run Vitest with Coverage** | The staging job has been skipped. Fix CI before relying on it                      |
| The GitHub repository is public                                                                           | Public GitHub API                                                    | Protection rules are available, but logs and reports are public                    |
| A room created from a distant network stays there                                                         | Cloudflare documentation                                             | A room first opened by a CI runner could make p95 fail                             |
| Chrome asks permission before a public site contacts `127.0.0.1`                                          | Chrome documentation                                                 | Testers see a prompt. Browser tests must grant it                                  |

**CI cause, found in Phase C:** eight tests in `packages/git` create commits, but clean runners have no Git identity. Git refuses with "Author identity unknown". Running the failing commit `fd24335` without an identity reproduces it, and that commit passes with one. The fixtures now set their own identity. See [BUG-031](../bugs.md#bug-031--ci-fails-on-main-because-git-fixtures-need-a-global-git-identity).

## 2. Diagrams

### Environments

```mermaid
flowchart TB
  subgraph DEV["Development"]
    DW["Vite :5173"] --> DA["wrangler dev :8787"]
    DA --> DS[("Hosted development Supabase")]
    DR["Runtime :7890"] --> DA
  end
  subgraph STG["Staging: own Cloudflare account and Supabase project"]
    SW["Pages: co-vibe-web-staging"] --> SA["Worker: co-vibe-api-staging"]
    SA --> SD["Durable Objects: SQLite"]
    SA --> SS[("Supabase: co-vibe-staging, Mumbai")]
    SD --> SS
    SR["Runtime :7891 on each tester's computer"] --> SA
  end
  subgraph PRD["Production: unchanged, NO-GO"]
    PA["Worker: co-vibe-api, deployment not confirmed"]
  end
  M["config/staging.manifest.json"] -. "every staging command must match" .-> STG
```

There is no path between the groups. Each has separate credentials.

### An edit in staging

```mermaid
sequenceDiagram
  participant A as Editor's browser
  participant W as Worker
  participant R as WorkspaceRoom
  participant D as Supabase Mumbai
  participant B as Collaborator
  A->>W: Open room with user token
  W->>R: Verified user and workspace IDs
  R->>D: Read current roles
  D-->>R: Roles
  R-->>A: Document
  A->>R: Edit
  Note over R: Waits if a check is already running
  R->>D: Read current roles
  D-->>R: Roles
  R->>R: Apply and save
  R-->>B: Edit, if B is still a member
```

## 3. Resource inventory

Nothing in this table exists yet.

| Resource                 | Identifier                         | Owner creates | Deleted by                       |
| ------------------------ | ---------------------------------- | ------------- | -------------------------------- |
| Cloudflare account       | New, staging only                  | Yes           | Owner                            |
| Worker                   | `co-vibe-api-staging`              | By deployment | Owner                            |
| Durable Object namespace | `WorkspaceRoom` in that Worker     | By deployment | Deleting the class. Data is lost |
| Pages project            | `co-vibe-web-staging`              | Yes           | Owner                            |
| Supabase project         | `co-vibe-staging`, `ap-south-1`    | Yes           | Owner                            |
| GitHub environment       | `staging`                          | Yes           | Owner                            |
| Runtime workspace        | Folder outside the repository      | Each tester   | Tester                           |
| Test accounts            | `covibe-staging-*@example.invalid` | By test run   | The same run                     |

## 4. Staging manifest

One committed file, `config/staging.manifest.json`, says what staging is. It holds no secrets.

```json
{
  "schemaVersion": 1,
  "environment": "staging",
  "supabase": {
    "projectRef": null,
    "url": null,
    "region": "ap-south-1",
    "poolerHost": null
  },
  "cloudflare": {
    "accountId": null,
    "workerName": "co-vibe-api-staging",
    "workerUrl": null,
    "pagesProject": "co-vibe-web-staging",
    "pagesBranch": "main",
    "durableObjects": [
      { "binding": "WORKSPACE_ROOM", "class": "WorkspaceRoom", "storage": "sqlite" }
    ],
    "migrationTags": ["staging-v1"]
  },
  "web": {
    "origin": null,
    "allowedOrigins": []
  },
  "runtime": { "endpoint": "http://127.0.0.1:7891" },
  "testIdentities": { "prefix": "covibe-staging-", "domain": "example.invalid" }
}
```

`null` and an empty list mean "not created yet". Every command refuses them, so the file is safe to commit before the resources exist.

### Rules

1. One module reads and checks the manifest. Every staging command calls it first.
2. The check is an exact match. There is no list of forbidden values to keep up to date, and no default.
3. Internal consistency is checked: the Supabase URL must be the project reference plus `.supabase.co`, and names must end in `-staging`.
4. A variable name or label never proves the target. The command checks the **effective** value it is about to use:

| Command           | Compared with the manifest                                                                   |
| ----------------- | -------------------------------------------------------------------------------------------- |
| Web build         | Values passed to Vite, then every Supabase address found in the finished files               |
| Worker deployment | Parsed staging Wrangler file, account from `wrangler whoami`, and the dry-run output         |
| Pages deployment  | Account, project name, and the build record written by the staging build                     |
| Migration         | Host, user and project reference parsed from the connection string                           |
| Runtime           | Worker URL, port, allowed origins, and the environment reported by the Worker's health check |
| Hosted tests      | All three addresses, plus a health check that reports `staging` and the expected commit      |

5. New Supabase secret keys do not contain a project reference. The proof is a read-only request to the manifest URL. A key from another project is refused there.
6. Changing the manifest needs a reviewed commit. Commands do not accept overrides.

**The repository is public.** The manifest would publish the staging account ID, project reference and addresses. They are not secrets, and most are visible in the web build. If you prefer to keep them private, see [decision 8](#12-decisions-needed).

### Worker self-check

The deploy script cannot protect a Worker that is changed another way, so the Worker also checks itself (`apps/api/src/services/environmentCheck.ts`):

- **Settings.** Outside development and tests, every route except health returns 503 when the environment name, database URL or database key is missing or wrong. Staging and production also need `EXPECTED_SUPABASE_REF`, which must match the URL, and `ALLOWED_ORIGINS`. For production this rule is from 2026-12-26 and not deployed.
- **JWT secrets.** Routes that need a missing or development secret keep their existing 500 response. Health reports the problem too.
- **Memory.** The in-memory services work only in development and tests. Elsewhere, missing settings or a missing table return 503.
- **Origins.** Without `ALLOWED_ORIGINS`, no origin is allowed outside development and tests.

`GET /health` and `GET /api/v1/health` keep their fields and add `environment`, `commit` and `checks`:

| Situation                                        | Status     | HTTP | `checks.configuration` | `checks.database` |
| ------------------------------------------------ | ---------- | ---- | ---------------------- | ----------------- |
| Settings valid, all 14 tables answer             | `ok`       | 200  | `ok`                   | `ok`              |
| A setting is missing or wrong                    | `down`     | 503  | `failed`               | `not_checked`     |
| A table, checked column or permission is missing | `down`     | 503  | `ok`                   | `failed`          |
| The database does not answer                     | `degraded` | 503  | `ok`                   | `unavailable`     |
| Development or tests                             | `ok`       | 200  | `not_checked`          | `not_checked`     |

The check reads no rows. A good result is reused for 60 seconds and a bad one for 10. The public response never names a setting or table. The server log does.

## 5. Worker and Durable Objects

### Separate configuration file

`apps/api/wrangler.staging.toml`. Its account, Supabase and web values are copies of the manifest, and the target check requires an exact match:

```toml
name = "co-vibe-api-staging"
main = "src/index.ts"
account_id = "<manifest cloudflare.accountId>"
compatibility_date = "2024-11-06"
compatibility_flags = ["nodejs_compat"]
workers_dev = true
preview_urls = false

[observability]
enabled = true
redact_query_string = true

[secrets]
required = ["SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_JWT_SECRET", "RUNTIME_JWT_SECRET"]

[vars]
ENVIRONMENT = "staging"
SUPABASE_URL = "<manifest supabase.url>"
EXPECTED_SUPABASE_REF = "<manifest supabase.projectRef>"
ALLOWED_ORIGINS = "<manifest web.origin>"
FRONTEND_URL = "<manifest web.origin>"

[[durable_objects.bindings]]
name = "WORKSPACE_ROOM"
class_name = "WorkspaceRoom"

[[migrations]]
tag = "staging-v1"
new_sqlite_classes = ["WorkspaceRoom"]
```

**Checked locally:** Wrangler 4.133.0 bundled this file in a dry run with the expected name and variables. The dry run did not show the storage type or warn about missing secrets, so the deploy script must check both itself.

**Why not `[env.staging]`:** an environment section [inherits the production file's `migrations`](https://developers.cloudflare.com/workers/wrangler/configuration/), including `new_classes`. With no section at all, Wrangler only warns and continues with production variables. A separate file inherits nothing.

The compatibility date matches production on purpose, so staging tests the same runtime behaviour.

### Storage details

| Topic              | Design                                                                                                                                                                           |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Namespace creation | The first deployment creates it from `staging-v1`. Cloudflare assigns its ID. Record that ID in the deployment log                                                               |
| Class identifier   | `WorkspaceRoom`, the same source class as production                                                                                                                             |
| Binding            | `WORKSPACE_ROOM`, unchanged, so application code needs no change                                                                                                                 |
| Room name          | Canonical workspace UUID, unchanged                                                                                                                                              |
| Storage calls      | The existing `get`, `put`, `list`, `delete` and alarm calls [work on SQLite](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)                          |
| Migration tags     | Unique and never edited once deployed. Later tags are `staging-v2` and so on                                                                                                     |
| Storage type       | [Cannot be changed later](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/). The script refuses `new_classes` in a staging file           |
| Deployment         | A version that contains a new migration [cannot be deployed gradually](https://developers.cloudflare.com/durable-objects/reference/durable-object-class-migrations-legacy/)      |
| Rollback           | Wrangler [refuses to roll back past a class change](https://developers.cloudflare.com/workers/configuration/versions-and-deployments/rollbacks/). Stored data is not rolled back |
| Recovery           | SQLite objects can be restored to any point in the last 30 days, one object at a time and only through code                                                                      |

Cloudflare now recommends an `exports` setting instead of `migrations` for new Workers. Once a Worker uses it, it cannot go back. This proposal keeps `new_sqlite_classes`, as requested, so staging and production configuration can be compared directly.

### Location

Cloudflare creates a room [near the first request for it and does not move it](https://developers.cloudflare.com/durable-objects/reference/data-location/). The application gives no location hint today. If a runner in another continent opens a room first, every membership check then crosses to Mumbai and back.

- Run the p95 test from India, on new workspaces.
- Record where each test room was created.
- Consider an optional setting that passes the hint `apac` for new rooms. It covers Asia-Pacific, not Mumbai specifically, and is best effort.

### Production stays untouched

Existing key-value objects belong to the `co-vibe-api` Worker in whichever account holds it. The staging Worker has another name, account and token. It has no binding to that Worker. No file used by production is changed except the existing deploy scripts, which will refuse to run without an explicit target.

**Production deployment may not work as configured.** Since 9 July 2026, accounts without an existing key-value namespace [can no longer create one](https://developers.cloudflare.com/changelog/post/2026-07-09-restrict-new-kv-backed-namespaces/). If `co-vibe-api` was never deployed, its first deployment would fail.

## 6. BUG-029: production storage

**Staging does not fix this.** Staging rooms on SQLite accept a value up to [8 MB](https://developers.cloudflare.com/durable-objects/platform/limits/). Production rooms on key-value storage stop at 128 KiB. A large-document pass in staging says nothing about production until both use the same storage design. SQLite alone also only raises the limit, because the room still saves the whole document as one value.

### Options

|                  | A. Bounded chunks                                          | B. Incremental updates                                                               | C. SQLite production class                            | D. Versioned class migration                                 |
| ---------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------ | ----------------------------------------------------- | ------------------------------------------------------------ |
| Idea             | Split the saved document into pieces below 128 KiB         | Save each Yjs update, and a full snapshot from time to time                          | Same single value, larger limit                       | New class beside the old one, with rooms moved one at a time |
| Solves the limit | Yes, up to the number of pieces that can be saved together | Yes                                                                                  | Only up to 8 MB                                       | No. It is the way to reach C                                 |
| Cost per edit    | Rewrites the whole document                                | Writes only the edit                                                                 | Rewrites the whole document                           | Depends on the design it carries                             |
| Recovery         | Load the last complete set of pieces                       | Load the snapshot, then the later updates                                            | Load one value. 30-day point-in-time recovery         | The old copy is kept as a second recovery source             |
| Ordering         | None within a save                                         | Yjs accepts updates in any order. All must be present, so number them to detect gaps | None                                                  | A room must have one writer during the move                  |
| Atomicity        | Pieces and the pointer to them must be saved together      | Snapshot and removal of old updates must be one transaction                          | Single write                                          | Stop the old room before copying                             |
| Compatibility    | Must still read the old single value                       | Must still read the old single value                                                 | **Impossible in place.** The class type cannot change | Old and new code run together during rollout                 |

### Recommendation

Use **B on SQLite, delivered through D**. Track it separately from TASK 15.

**If production was never deployed**, D is unnecessary. Change the production file to `new_sqlite_classes` before its first deployment and use B from the start. Confirm this first, because it removes most of the risk.

**Storage format**

- `updates`: sequence number, part number, number of parts, data.
- `snapshots`: generation, part number, number of parts, checksum, data.
- Parts are at most 1 MiB. That stays below the limit even if an older, lower figure still applies.
- One transaction appends an edit. One transaction writes a snapshot and removes the updates it covers.
- When loading, a missing part or wrong checksum makes the room read-only with a visible warning. It must not start from an empty document.

**Moving existing rooms, if any exist**

1. Deploy `WorkspaceRoomV2` with `new_sqlite_classes` and its own binding. Traffic stays on the old class.
2. When a room is opened, the new object asks the old one to export. The old object first records that it is closed for writing, disconnects its clients with the retry code, then returns the document.
3. The new object saves and verifies the copy, then confirms. If it fails before confirming, it can ask again and get the same document.
4. The Worker sends new connections to the new class. An old Worker instance that still uses the old class is refused by step 2's record, and the client retries.
5. Keep old rooms, read-only, for an agreed period. Delete them only with separate approval.

**Risks**

- **Rooms already above 128 KiB:** their latest content is only in memory. Any deployment restarts rooms and loses it, unless a connected browser still has the document and sends it back. Find these rooms from the save-failure log before deploying.
- **Going back:** once the new class accepts edits, the old copy is out of date. Fix forward, or build an export in the other direction before starting.
- **Pairing codes:** they last five minutes and are not moved. Users retry.

## 7. Supabase

- A separate project in Mumbai with new keys, password and user list.
- Built from the numbered migrations, after the two fixes.
- New publishable and secret keys only. The Worker and the tests use different secret keys, so one can be revoked alone.
- No data is copied from development.

Details are in [migration-runbook.md](migration-runbook.md).

## 8. Runtime

### Today

| Action                         | Path                                                   | Whose computer runs it                    |
| ------------------------------ | ------------------------------------------------------ | ----------------------------------------- |
| Terminal, files, tests         | Browser to `127.0.0.1` on the same computer            | The user's own                            |
| AI agent task                  | Browser to `127.0.0.1` on the same computer            | The user's own, with its own provider key |
| Changeset review in the editor | Browser to `127.0.0.1` on the same computer            | The user's own                            |
| Git and changeset API          | Browser to Worker, then to **the workspace's** runtime | Whoever paired most recently              |

The Worker keeps one runtime per workspace. When a second one connects:

- the first is closed with code 1008;
- the first runtime treats 1008 as final and stops reconnecting;
- nobody is told, although the first user's terminal keeps working locally;
- Git and changeset requests from the first user would then run on the second user's computer.

**Changed in Phase C:** the Worker now keeps one runtime per user in each workspace. Pairing a second person's runtime no longer closes the first, and a Git or changeset request goes only to the runtime of the person who sent it. Someone without a runtime gets the existing offline response (503). This was fixed before TASK-061 on purpose, because a working bridge would otherwise have exposed the last point above.

**Changed by TASK-061:** each user's runtime connection in a workspace is now owned by its own Durable Object, so any request can use it. This is built and tested locally, and not deployed.

### Design

[ADR-016](../architecture.md#adr-016--one-durable-object-owns-each-runtime-connection) is the design that was built. It replaces the separate `RuntimeHub` class that this section first proposed. The objects use the existing namespace, so the staging configuration and manifest do not change. A slow Git request cannot delay editing, because a room is always a different object.

The table shows the original proposal. Four of its rules were not built, because TASK-061 did not need them:

- **Registration:** no stored list of runtimes with a label or connection times. The open connection is the only record.
- **Replacement:** the user's newest pairing wins without a question. There is no `RUNTIME_ALREADY_ACTIVE` answer and no separate close code.
- **Interface:** the two new messages were not added.
- **Changesets from another person:** a decision does not wait for the original runtime. TASK-062 kept this: each person decides on their own computer, and the saved decision is shared.

```mermaid
flowchart LR
  subgraph A["Alice's computer"]
    BA["Browser"]
    RA["Runtime A"]
  end
  subgraph B["Bob's computer"]
    BB["Browser"]
    RB["Runtime B"]
  end
  BA -- "terminal, files, AI" --> RA
  BB -- "terminal, files, AI" --> RB
  BA -- "Git as Alice" --> W["Worker"]
  BB -- "Git as Bob" --> W
  W --> HA["Object for Alice's runtime"]
  W --> HB["Object for Bob's runtime"]
  HA -- "Alice's requests only" --> RA
  HB -- "Bob's requests only" --> RB
```

| Topic             | Rule                                                                                                                                                                                            |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Registration**  | Existing pairing code and signed proof. The hub then records runtime ID, user ID, public key, label, and times connected and last seen                                                          |
| **Identity**      | The runtime ID and key created when the daemon starts. A restart is a new runtime and needs pairing again, as today                                                                             |
| **Ownership**     | The user who approved the pairing. Taken from the signed grant, never from a request field. It cannot be transferred                                                                            |
| **Selection**     | Each user has at most one active runtime per workspace. A request goes to the active runtime of the **user making it**                                                                          |
| **No substitute** | If that user has no runtime online, return 503 `RUNTIME_OFFLINE`. Never use another member's runtime                                                                                            |
| **AI tasks**      | Stay on the local path. The task runs on the computer of the person who started it. The database records the user and runtime ID                                                                |
| **Terminal**      | Stays on the local path. No terminal traffic passes through the Worker                                                                                                                          |
| **Disconnection** | Requests that never reached the runtime return 503. A write that was sent but not answered returns "outcome unknown". It is not retried automatically (TASK-062)                                |
| **Replacement**   | Only the same user can replace their own runtime, after confirming. Until then the second pairing gets 409 `RUNTIME_ALREADY_ACTIVE`. The replaced daemon gets its own close code and prints why |
| **Other users**   | A second user's runtime is added. It never affects the first                                                                                                                                    |
| **Permission**    | Fresh membership check at pairing, connection, each request and each heartbeat. Only owners and editors                                                                                         |
| **Revocation**    | Downgrade or removal closes that user's runtime connection and refuses its local grant, as today. Other users are unaffected                                                                    |
| **Outage**        | Close with the retry code and keep the pairing, as in Phase 1                                                                                                                                   |

**Changesets from another person.** A proposal is based on the files of the computer where it was created. Any editor may review it. The decision is saved in the database, and only the original runtime applies it. If that runtime is offline, the decision waits. Whether Bob's approval may change files on Alice's computer without Alice confirming is [decision 5](#12-decisions-needed). The proposed answer is no.

**Interface:** the pairing dialog already has the needed states. Two short messages are added: "You already have a runtime connected" and "Replaced by another of your runtimes". No layout changes.

**Compatibility:** `RuntimeGrant` already carries user, runtime and workspace IDs, so its format does not change. The new error and close codes are additions. An older daemon treats an unknown close code as a disconnect and reconnects, so it needs updating with the Worker.

The current staging deployment predates this change. Until it is redeployed, Git and changeset requests through the Worker return 503 there.

### Staging runtime setup

- Port 7891, so a development runtime on 7890 is never mistaken for it.
- Settings come from one staging file outside the repository. The launcher refuses to start if the runtime could also find a `.env` file.
- A new, empty workspace folder. The launcher refuses a folder inside the repository or one used by development.
- At startup, the runtime reads the Worker's health check and stops unless it reports `staging`.
- Each tester runs it on their own computer. Nothing is hosted.

**Browser permission:** Chrome 142 and later [ask before a public site contacts this computer](https://developer.chrome.com/blog/local-network-access). Testers must allow it for the staging site. The installed Playwright 1.63.0 has a `local-network-access` permission for tests. Chrome's page does not say clearly whether `http://127.0.0.1` from an HTTPS page is exempt from mixed-content blocking. [Gate 5](gate-5-report.md) answered it for Chromium 153: with the permission it works, without it the browser blocks the request. The local pages used so far could not show the problem.

## 9. Acceptance and performance

Every result records the commit, Worker version, project reference and time. A skipped test counts as a failure. Local results are not accepted.

| ID    | Scenario                  | Passes when                                                                                                                                                                 | Ready?                                                                            |
| ----- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| ST-01 | Isolation                 | Every command refuses a missing, development or production-named target. Staging credentials get no access elsewhere                                                        | Needs Phase C                                                                     |
| ST-02 | Supabase sign-in          | A valid user signs in. Wrong password, expired token and another project's token are refused                                                                                | After deployment                                                                  |
| ST-03 | BUG-024 cache isolation   | The existing hosted test passes: account B never sees account A's projects in the same browser, including offline                                                           | After deployment                                                                  |
| ST-04 | BUG-026 downgrade         | The existing hosted test passes unchanged except for its settings. A write after the downgrade is not delivered or saved                                                    | After deployment                                                                  |
| ST-05 | BUG-026 removal           | A removed member receives no later edits. An idle connection closes within about 30 seconds plus one check. Reconnection is refused                                         | Test written, not run on staging                                                  |
| ST-06 | BUG-026 outage            | With the database unreachable: no writes, retry code, pairing kept, and recovery without data loss. Needs a safe way to simulate it, see [decision 7](#12-decisions-needed) | Local tests only, accepted by the owner                                           |
| ST-07 | BUG-026 p95               | See below                                                                                                                                                                   | Designed, not built                                                               |
| ST-08 | Two-account collaboration | Edits converge both ways, survive reconnection, and match after a room restart                                                                                              | After deployment                                                                  |
| ST-09 | Runtime pairing           | Pairing, wrong code, reuse, expiry, viewer refusal and revocation                                                                                                           | After deployment                                                                  |
| ST-10 | TASK-061 bridge           | Git status, diff, branch and commit succeed when the runtime connected in an earlier request, and after reconnection                                                        | Rehearsed locally. Needs redeployment                                             |
| ST-11 | Several runtimes          | Two users on two computers pair with one project. Each request reaches its own user's runtime. Neither disconnects the other                                                | Rehearsed locally. Needs redeployment                                             |
| ST-12 | TASK-062 changesets       | A decision survives restart, applies once, detects a changed base, and reports a failed save                                                                                | Rehearsed locally. Migration 011 is applied. Needs redeployment and a hosted test |
| ST-13 | Agent approval and cancel | A sensitive tool cannot start without approval. Cancel stops the provider, tool and process                                                                                 | Cancel rehearsed locally. **Blocked:** approval is not built                      |
| ST-14 | Large documents           | 127 KiB, 129 KiB, 1 MiB and just above the storage limit. Each is restored exactly after restart, or shows the save warning                                                 | Test written, not run on staging. Staging storage only, not production evidence   |
| ST-15 | Failed database writes    | A failed insert or update never appears as success. Agent history and branch names were fixed locally in TASK-068                                                           | Test written. Needs a deployment with TASK-068                                    |
| ST-16 | Deployment recovery       | Redeploy during editing, then roll back one version without a class change. Clients reconnect and no confirmed edit is lost                                                 | After deployment                                                                  |

### p95 method

The [load-test design](load-test-design.md) from TASK 17 replaces the details below where they differ. In particular, it reads counters through a protected route instead of log lines.

Three times are recorded separately:

| Name                   | From                                  | To                               | Use                             |
| ---------------------- | ------------------------------------- | -------------------------------- | ------------------------------- |
| **Database check**     | Room sends the membership query       | Room has the roles               | Explains the result             |
| **Authorization wait** | Room receives an edit                 | Room allows or refuses it        | **Proposed gate: p95 < 300 ms** |
| **Delivery**           | Sender's browser client sends an edit | Each other client has applied it | Reported, no agreed limit yet   |

Authorization wait is the stricter measure, because an edit can arrive during a check and must wait for the next one. In the worst case it waits for almost two checks. A database check p95 above about 150 ms therefore puts the target at risk. This is an estimate.

- **People:** 5 and 20, each a separate account and connection.
- **Load:** 5 edits and 1 presence message per second per person. This matches the earlier local test.
- **Duration:** 1 minute warm-up, then 5 minutes measured. Three runs at each size, each on a new workspace. **Every run must pass**, not the average.
- **Client:** one process holds all connections, so sending and receiving share one clock. Its own CPU and event delay are recorded. A run where the client is saturated is invalid. The local 20-person test failed this way.
- **Location:** a computer in India. Record the round trip to the Worker, and where the room is.
- **Also recorded:** p50, p99, maximum, errors, retries, batch sizes and save time.
- **Server times:** the room keeps counts by time range and writes one summary log line every 30 seconds. It records no user, workspace or document data. This is a small source change.

Earlier local result for comparison, with 50 ms added database delay and 5 people: delivery p95 of 164 ms, maximum 694 ms. It is not acceptance evidence.

## 10. Rollback

| Change              | Roll back by                                                           | Limits                                                            |
| ------------------- | ---------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Worker code         | Wrangler rollback to the previous version, after the same target check | Refused past a class change. Going before Task 14 reopens BUG-026 |
| Web                 | Deploy the previous commit's build                                     | Must still match the Worker                                       |
| Database            | New corrective migration, or rebuild the project                       | No down migrations, no automatic backup                           |
| Durable Object data | Point-in-time recovery for one room, or a new workspace                | Recovery needs code that does not exist yet                       |
| Secrets             | Create the new key, deploy it, verify, then revoke the old one         | Changing `RUNTIME_JWT_SECRET` ends every pairing                  |
| Everything          | Delete the staging resources and set manifest values back to `null`    | Owner only                                                        |

Steps are in the [deployment runbook](deployment-runbook.md#rollback).

## 11. Risks

| Risk                                                                | Likelihood | Impact   | Response                                                                         |
| ------------------------------------------------------------------- | ---------- | -------- | -------------------------------------------------------------------------------- |
| p95 misses 300 ms because the room is far from Mumbai               | Medium     | High     | Record location, use new rooms, test the `apac` hint                             |
| Chrome blocks or prompts for the local runtime                      | Medium     | High     | Check in the first hour of staging, before other tests                           |
| Fixing TASK-061 routes one user's Git request to another's computer | High       | Critical | One object per user and workspace, compared again before sending. Tested locally |
| Free plan limits stop a load test partway                           | Medium     | Medium   | See [cost and capacity](cost-and-capacity.md)                                    |
| Public logs or reports expose test data                             | Medium     | High     | No traces or videos, short retention, output checked before upload               |
| Staging passes on SQLite while production uses key-value storage    | High       | High     | Label it, and settle section 6 before release                                    |
| Large rooms lose unsaved content when production is deployed        | Unknown    | High     | Find affected rooms before any production deployment                             |
| Free Supabase project pauses before a test                          | High       | Low      | Preflight check and restore                                                      |
| Supabase removes the old key format in early 2027                   | High       | Medium   | Staging uses new keys. Development needs its own change                          |
| One person approves their own deployments                           | High       | Medium   | Typed confirmation and a written record. A second reviewer is better             |

## 12. Decisions needed

| #   | Question                                                                     | Recommendation                                                                                                                             |
| --- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Was `co-vibe-api` ever deployed, and in which account?                       | **Still unknown.** Phase C found no sign of a deployment, but only the Cloudflare account can settle it. Production settings are unchanged |
| 2   | Does the 300 ms gate apply to authorization wait or only the database check? | **Decided:** the full authorization wait                                                                                                   |
| 3   | Is there a limit for end-to-end delivery?                                    | Record it first, then agree one                                                                                                            |
| 4   | Approve `RuntimeHub` and the ownership rules for TASK-061?                   | Replaced by ADR-016, with the same ownership rules. Waiting for review                                                                     |
| 5   | May another member's approval change files on the runtime owner's computer?  | **Decided:** no, not without the owner's explicit approval                                                                                 |
| 6   | Free or paid Cloudflare plan for the load test?                              | Start Free. Use Paid, from $5 a month, for the full p95 test                                                                               |
| 7   | How may staging simulate a database outage?                                  | Deploy a short-lived test version with an unreachable database address. Do not add an outage switch to the Worker                          |
| 8   | Is it acceptable to publish staging identifiers in a public repository?      | **Decided:** one committed, non-secret manifest                                                                                            |
| 9   | May migration 001 be edited?                                                 | **Not needed.** The file is unchanged. See the [migration runbook](migration-runbook.md#1-migration-001-creates-authusers)                 |
| 10  | Is there a second person who can approve deployments?                        | Preferred. If not, allow self-approval and record it                                                                                       |

## 13. Updates to existing documents

Phase C updated the tracking documents, `CLAUDE.md`, `README.md` and `.env.example`, and formatted `docs/CLAUDE.md` and `docs/CLAUDE_CODE_HANDOFF.md`. Still to do:

| File                     | Update                                                                                                             |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| `docs/CLAUDE.md`         | Remove, or replace with a link. It duplicates an older root file. Needs the owner's approval                       |
| `AGENTS.md`              | Correct `docs/app-flow.md` to `docs/appflow.md`. Add the staging documents to the reading table                    |
| `docs/architecture.md`   | Decision records for staging isolation, runtime ownership and production room storage, when each design is settled |
| `docs/implementation.md` | It places the Wrangler file in `infrastructure/cloudflare/`. It is in `apps/api/`                                  |

## 14. Order for Phase C

Steps 1 to 5 are implemented and merged to `main`. They created no cloud resource. The container rehearsal in step 4 passed on 2026-12-23. The hosted load test in step 5 is not built.

1. Find and fix the coverage failure in CI, and the two unformatted files.
2. Add the manifest, its checker, and refusal in the existing deploy and migrate commands.
3. Add the Worker self-check and health fields.
4. Handle migration 001 on a new project, add 010, and update the migration runner. Rehearse in a local container.
5. Add the staging build, runtime launcher, tests and workflow.
6. **Owner:** create the accounts and projects, and fill in the manifest.
7. **Separate approval:** run the migrations.
8. **Separate approval:** deploy the Worker, then Pages.
9. **Separate approval:** run hosted tests, then the load test.
10. Runtime ownership with TASK-061, then TASK-062, then production storage.
