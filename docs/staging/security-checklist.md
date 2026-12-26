# Staging security checklist

**Status:** Local tests cover the items marked "local" below, 2026-12-23. Tick the others only with evidence from the real staging system. The items ticked on 2026-12-23 without the "local" mark were checked on the deployed Worker, site and database.

## Boundaries

| Boundary                          | Enforced by                                                  | Not enforced by                                  |
| --------------------------------- | ------------------------------------------------------------ | ------------------------------------------------ |
| Staging and production Cloudflare | Separate accounts and tokens                                 | Resource names                                   |
| Staging and development database  | Separate projects, keys and passwords                        | Variable names                                   |
| Wrong target in a command         | Exact match with the manifest, then typed confirmation       | An `ENVIRONMENT` label                           |
| Wrong database in the Worker      | Worker refuses to serve when the project reference differs   | The deploy script alone                          |
| Between users                     | Worker and room membership checks                            | Row-level security. The Worker's key bypasses it |
| Direct database access            | Row-level security with no policies, and no public grants    | Hiding the publishable key                       |
| Between runtimes                  | Signed grant, and runtime owner equal to the requesting user | The workspace ID alone                           |
| Browser and local runtime         | Allowed origin, local grant and Chrome's permission          | The Worker                                       |
| AI output                         | Schema, authorization and policy checks before a tool runs   | The model                                        |
| CI                                | Protected environment, branch rule and approval              | A job condition alone                            |

## Before creating anything

- [ ] Phase C is reviewed by the owner.
- [x] Local: `pnpm db:rehearse` passes.
- [x] Local: every staging command refuses an incomplete manifest. The checks refuse one wrong value at a time, including another project, account or resource name.
- [x] Local: `deploy:api`, `deploy:web` and `db:migrate` refuse to run without an explicit target.
- [x] Local: a staging web build contains neither the development address nor its key from `.env.local`.
- [ ] The repository and its history contain no secrets. It is public.

## Accounts and access

- [ ] The Cloudflare staging account holds no other resources.
- [ ] Two-factor authentication is on for Cloudflare, Supabase and GitHub.
- [ ] The Cloudflare token has only the needed permissions and an expiry date.
- [x] That token cannot list any other account. Read in [gate 1](gate-1-report.md).
- [ ] Collaborators with write access to the repository are known. They can edit workflows.

## Secrets

- [ ] Every staging secret is new. None is reused from development.
- [ ] `RUNTIME_JWT_SECRET` and `SUPABASE_JWT_SECRET` differ from each other and from development.
- [ ] The Worker and the tests use different Supabase secret keys.
- [ ] Legacy `anon` and `service_role` keys are disabled in the staging project.
- [ ] Secrets are entered at a prompt, not as command arguments. Arguments stay in shell history.
- [x] The finished web build contains no `sb_secret_` value or service-role token.
- [ ] Replacing each secret has been tried once. Done on 2026-12-26 for the three secrets of the Worker. Older Worker versions keep the old values.

## Worker

- [ ] With `SUPABASE_URL` missing or wrong, all routes except health return 503 and nothing is stored in memory.
- [ ] With a table missing, requests return 503.
- [x] Health reports `staging` and the right commit, and reveals no secret or connection detail.
- [x] Only the staging web origin is allowed. `localhost` is refused.
- [ ] Preview addresses are off.
- [ ] A development user token is refused by staging, and a staging token by development.

**Known issue:** collaboration and runtime connections carry a token in the URL. Browsers cannot add headers to a WebSocket, and the runtime uses the same method. Cloudflare request logs may record those URLs. Before turning on Workers Logs, confirm what is recorded and turn off request logging or remove the query if needed. Treat staging logs as sensitive until then.

## Database

- [x] TLS is verified with the project's certificate. The migration, the backup and the gate checks all required it.
- [x] The publishable key can read and write no table. Reads were refused from outside. For writes, the migration's final check confirmed that public roles have no permission.
- [ ] Only the Worker's role has grants on application tables.
- [ ] Data came only from tests. Nothing was copied from development.
- [x] Public sign-up is off, or its effect is understood.

## Runtime

- [ ] The staging runtime listens only on `127.0.0.1`.
- [ ] Its workspace folder is new and holds no personal files.
- [ ] It refuses to start against a Worker that does not report `staging`.
- [ ] Two users on two computers: neither can reach, replace or disconnect the other's runtime.
- [ ] A downgraded user's runtime stops accepting work. Another user's runtime is not affected.
- [ ] A database outage keeps the pairing and allows no new protected action.
- [ ] Test repositories are disposable and contain no credentials.

## BUG-026 on the deployed Worker

- [ ] A write after a downgrade is not delivered and is not saved after a room restart.
- [ ] A removed member receives nothing after the removal is recognized.
- [ ] Reconnecting does not restore access.
- [x] A promoted viewer can write. See the [gate 9 report](gate-9-report.md).
- [ ] Two people connected through different networks share one room.
- [x] An outage gives a retry, not a denial. Shown by local tests only, which the owner accepted on 2026-12-26. See [BUG-026](../bugs.md#bug-026--an-already-open-collaboration-socket-retains-its-former-editing-role).
- [x] p95 authorization wait is below 300 ms with 5 and with 20 people. See the [gate 8 report](gate-8-report.md).

BUG-026 stays open until every item in this section has recorded evidence.

## CI and public output

- [ ] The `staging` environment has a reviewer, a branch rule and no administrator bypass.
- [ ] A pull request from a fork cannot start the workflow or read its secrets.
- [ ] No staging secret is stored at repository level.
- [x] Local: the old staging job is removed from `ci.yml`, and a test refuses secrets there.
- [ ] Reports contain no tokens, email addresses, file content or screenshots.
- [ ] A missing secret, skipped test or failed cleanup makes the run fail. Each was tried once.

## Test data

- [ ] Accounts use the staging prefix and `example.invalid`.
- [ ] Cleanup removes exact IDs and confirms they are gone.
- [ ] `staging:test:leftovers` shows nothing after each run.
- [ ] Leftover room storage is known and accepted.

## If something goes wrong

| Event                                   | First action                                                                                             |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| A command reached the wrong environment | Stop. Do not try to undo it with another command. Record the target, time and output, and tell the owner |
| A secret appeared in a log or report    | Revoke it first. Then delete the log or report and create a new secret                                   |
| A user saw another user's data          | Take the staging Worker offline, keep the logs, and record a bug                                         |
| Test accounts remain after a run        | `staging:test:leftovers`, then `staging:test:cleanup` with the exact IDs                                 |
| Unexpected usage or cost                | Stop the load test and revoke the test key                                                               |
