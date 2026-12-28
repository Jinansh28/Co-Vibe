# Staging deployment runbook

**Latest:** on 2026-12-28 staging got `2ca7be2`, with BUG-098 and BUG-099 fixed. Gate 6 [passed](gate-6m-report.md) with it. Before, it ran `fbfd77e`, with the same app as `ba8f260`. All 12 hosted tests [passed](gate-6l-report.md) on `ba8f260`, and gate 8 [passed](gate-8b-report.md). Gates 7, 9 and 10 are open. For what is next, see the [task list](../task.md#bug-fixes--2026-12-27).

**Before:** on 2026-12-25 staging got `d6a74e7`, and all hosted tests passed, see the [report](gate-6j-report.md). The status below is older.

**Status:** The commands below exist unless marked otherwise, 2026-12-23. The owner ran the check, plan, migration, Worker and site commands against staging on that date. The hosted tests ran on 2026-12-24 and did not pass, neither in the [first](gate-6-report.md) nor in the [second](gate-6e-report.md) run. The CI workflow has not run there. The runtime command ran on 2026-12-24, see [gate 5](gate-5-report.md). On 2026-12-24 migrations 011 and 012 were applied, and the [Worker](gate-3-report.md) and the [site](gate-4-report.md) were updated to `31c2316`, and then to `84cfa9f`, which has the same product, see [step 6b](gate-6b-report.md), and then to `000f2e7` with the fix for BUG-046, see [step 6d](gate-6d-report.md). On 2026-12-25 both were updated to `87a49a1`, see [step 6g](gate-6g-report.md).

## Rules for every command

1. Load `config/staging.manifest.json`. Stop on a missing or `null` value.
2. Work out the effective target from what will really be used, and compare it with the manifest.
3. Print the target: environment, account, resource, project reference and commit. Never print a secret or connection string.
4. Refuse to run with uncommitted changes, except for `check`, the `plan` commands and the runtime.
5. For anything that changes a remote system, ask the operator to type the target name. In CI, the typed name is a workflow input. There is no option to skip this.
6. Use the installed Wrangler, never `npx`, which can download another version. Give it an empty settings file and require a token, so a stored sign-in or `.env` file is never used.
7. Stop with a different exit code for each reason: 2 for missing configuration, 3 for a mismatch, 4 for no confirmation. Any other failure is 1.
8. Name the environment. The `package.json` commands pass `--target=staging`. Calling a script without a target stops it, and only `scripts/production.ts` and `scripts/operate.ts` accept `production`. See the [launch plan](../production-launch-plan.md).

## Commands

| Command                                                                    | Changes something remote?  | Needs                                            | Confirmation                          |
| -------------------------------------------------------------------------- | -------------------------- | ------------------------------------------------ | ------------------------------------- |
| `pnpm staging:check`                                                       | No                         | Manifest                                         | No                                    |
| `pnpm staging:web:build`                                                   | No                         | Publishable key                                  | No                                    |
| `pnpm staging:worker:plan`                                                 | No                         | Cloudflare token, for the account check          | No                                    |
| `pnpm staging:worker:deploy`                                               | **Yes**                    | Cloudflare token                                 | Type `co-vibe-api-staging`            |
| `pnpm staging:web:deploy`                                                  | **Yes**                    | Cloudflare token, staging build                  | Type `co-vibe-web-staging`            |
| `pnpm staging:db:plan`                                                     | No                         | Staging database URL and certificate             | No                                    |
| `pnpm staging:db:migrate`                                                  | **Yes**                    | Staging database URL and certificate             | Type the project reference            |
| `pnpm staging:runtime`                                                     | Pairs when approved        | Staging runtime file, Docker                     | Pairing code in the terminal          |
| `pnpm staging:test`                                                        | **Yes**, test data         | Test keys                                        | Type `staging`                        |
| `pnpm staging:load` (**not built**, see the [design](load-test-design.md)) | **Yes**, test data         | Test keys                                        | Type `staging`                        |
| `pnpm staging:test:leftovers`                                              | No                         | Nothing, or the test secret key to check staging | No                                    |
| `pnpm staging:test:cleanup --id=<id>`                                      | **Yes**, deletes test data | Test secret key                                  | Type the number and project reference |

### Staging web build

1. Take the Supabase URL, Worker URL and runtime address from the manifest, and the publishable key from the staging settings.
2. Refuse a key that starts with `sb_secret_` or decodes to a service role.
3. Remove every other `VITE_*` value from the environment.
4. Point Vite at an empty settings directory. `--mode staging` alone is **not** enough, because `.env.local` is loaded in every mode. The staging build uses its own `apps/web/vite.staging.config.ts`, so `vite.config.ts` is unchanged.
5. Build into `apps/web/dist-staging`, so an older `dist` can never be uploaded.
6. Scan the result. Every `*.supabase.co` address must be the staging project. The staging Supabase and Worker URLs must both be present. `localhost:8787` and the placeholder Supabase address are fallback text in the source, so the scan reports them but cannot treat them as proof of a wrong build.
7. Write a build record with environment, commit, manifest checksum and a checksum of the files.

### Staging Worker deployment

1. Parse `apps/api/wrangler.staging.toml` and compare name, account, variables, bindings and tags with the manifest.
2. Refuse `new_classes`, `[env.*]` sections, custom routes, or a changed tag that was already deployed.
3. Confirm the account with `wrangler whoami`. Refuse if the token can see more than the staging account.
4. Show the target, then do a dry run.
5. Warn that a deployment with a new storage migration cannot be rolled back past it. The script does not look up the version that is running, so check that by hand.
6. After confirmation, deploy with `--strict` and the commit as the message.
7. Call the health check until it reports `staging`, `ok` and the new commit. Stop with an error after two minutes.

**First deployment only:** the Worker needs its secrets immediately. Set `STAGING_SECRETS_FILE` to a file outside the repository that holds exactly `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_JWT_SECRET` and `RUNTIME_JWT_SECRET`. The script checks the names and passes the file to Wrangler. It does not create or delete the file, so delete it yourself afterwards. Later changes use `wrangler secret put` with the staging configuration file.

### Staging Pages deployment

1. Check the build record. It must match the current commit, manifest and files.
2. Confirm the account and project name.
3. Deploy with `--branch` set to the Pages project's own main branch. Any other branch creates a preview address that is not an allowed origin.
4. Open the site and confirm that its build record is the one just deployed.

### Staging runtime

1. Read the staging runtime file named by `STAGING_RUNTIME_ENV_FILE`, from outside the repository. Refuse to start if the runtime could also find a `.env` file.
2. Check the Worker URL, port 7891, allowed origin and workspace folder.
3. Read the Worker's health check. Stop unless it reports `staging`.
4. Start in the foreground, so the tester can enter the pairing code.

### Staging hosted tests

1. Check the manifest, both keys and the provider key. A missing value is a failure, never a skip.
2. Check that Worker and web report the same expected commit.
3. Confirm the database can be reached. If not, say that the project may be paused.
4. Run the tests with the JSON reporter only, and print names, results and times. The default HTML reporter overwrites a tracked file.
5. Read the JSON report. Fail if any test was skipped or if fewer tests ran than expected.
6. Clean up by exact ID and check the result. A cleanup failure fails the run.

## Existing commands

| Command               | Before                                                  | Now                                                                                                                                 |
| --------------------- | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm deploy:api`     | Deployed `co-vibe-api` as production, ignored options   | Refuses every target. It names the staging command to use. Production needs a reviewed manifest first                               |
| `pnpm deploy:web`     | Built with development settings, deployed `co-vibe-web` | Same                                                                                                                                |
| `pnpm db:migrate`     | Used the root `.env` without asking                     | Needs `--target=local` or `--target=development --project-ref=<reference>`. Shows the plan and asks. Refuses staging and production |
| `pnpm verify:staging` | Skipped missing checks and passed                       | Checks the manifest and the Worker first. A missing setting or skipped check is a failure                                           |
| `pnpm test:e2e`       | Opened any address in `E2E_BASE_URL`                    | Opens this computer or the manifest's staging site only                                                                             |

This changes only repository scripts. It does not touch production resources.

## Manual setup by the owner

Do these only after Phase C is reviewed. I cannot create accounts, accept terms or enter secrets for you.

- [x] **Cloudflare:** create a separate account for staging. Done on 2026-12-23. Its ID is in the manifest. The owner reports that two-factor authentication is on. This could not be checked from here.
- [x] **Cloudflare:** create the empty Pages project `co-vibe-web-staging`. Done on 2026-12-23, with production branch `main`, no Git connection and no deployments. When an AI agent runs `wrangler pages project create`, Wrangler 4.133 redirects it to a Workers deployment. `--force` creates a plain Pages project instead.
- [x] **Cloudflare:** note the `workers.dev` name. It is `cicada3301`, confirmed from the owner's dashboard on 2026-12-23. The account held no Workers then.
- [x] **Cloudflare:** create an account API token for the staging account with Workers Scripts Edit, Cloudflare Pages Edit and Account Settings Read. The last one is read-only and is included because the guard looks up which account the token belongs to. On 2026-12-23 the owner ran `staging:worker:plan` with the token and reported that it passed, so the guard accepts it. The later Worker and site deployments used the two Edit permissions. Set an expiry date and replace the token before it passes. Cloudflare can limit a token to named Workers, but the first deployment creates the Worker, so consider a narrower token after that.
- [x] **Supabase:** create the project with [these settings](migration-runbook.md#project-setup). Created on 2026-12-23. Its name, reference, region and pooler host were verified, and it signs with ES256. The site address, both redirect addresses, sign-ups off and SSL enforcement were saved and checked on 2026-12-23: the public settings report sign-ups disabled, and the database refuses an unencrypted connection.
- [x] **Supabase:** the secret keys `staging_worker` and `staging_tests` exist and work. On 2026-12-23 the owner ran the disposable user check from the migration runbook and reported that it passed. The user list was empty afterwards. The `default` publishable key already exists. Save dashboard settings from one tab at a time, because a second open page can write back old values.
- [x] **Secrets:** generate `RUNTIME_JWT_SECRET` and, if the project uses ES256, a separate `SUPABASE_JWT_SECRET`. Set with the first deployment on 2026-12-23. The deployment refuses equal values, and the Worker reports its configuration as `ok`. The temporary secrets file is gone.
- [ ] **AI provider:** create a staging-only key with a spending limit.
- [x] **GitHub:** create the `staging` environment with the rules below. Created and verified on 2026-12-23, ID `31803401168`. Reviewer `Jinansh28`, `main` only, administrator bypass off. It has no secrets or variables yet.
- [x] **Manifest:** all values are filled in and verified, and `apps/api/wrangler.staging.toml` matches them. `staging:check` passes.

## Normal procedure

1. Merge or check out the exact commit to test. Record it.
2. Run `staging:check`, `staging:worker:plan` and `staging:db:plan`.
3. Run `staging:db:migrate` if anything is pending. Database first, because new code may need new columns. Migrations must therefore keep the running version working.
4. Run `staging:worker:deploy`, then `staging:web:build` and `staging:web:deploy`.
5. Check the browser's local-network prompt with one manual pairing. Done in [gate 5](gate-5-report.md) with Chromium: the permission is needed, and then it works.
6. Run `staging:test`. The deployment must include TASK-068 for the failed-writes test and the TASK-061 fix for the two runtime tests. The load test for p95 is [designed](load-test-design.md) but not built.
7. Record the results, commit, Worker version and approver in the release report.

## Rollback

**Decide first:** does the previous version predate Task 14? If so, rolling back reopens BUG-026. Do not run collaboration tests on it.

**Worker**

1. List versions with the staging configuration file, and choose the last good one.
2. Check whether a storage migration lies between them. If it does, stop and fix forward.
3. Confirm the target and roll back. Clients disconnect and reconnect.
4. Check health. It must report the older commit.
5. Open an existing test workspace and compare its content.

**Web:** check out the previous commit, build and deploy it.

**Database:** write a corrective migration. If the data is unusable, rebuild the project.

**Secret exposed:** create a replacement, deploy it, verify, then revoke the old one. Then check logs and reports for other values.

**Recovery drill (ST-16):** do a Worker rollback once while two people are editing, before release acceptance.

## CI

### What was checked

- `Jinansh28/Co-Vibe` is **public** and owned by a personal account. It had no environments before `staging` was created on 2026-12-23.
- The account's paid plan is not visible publicly. It does not matter while the repository is public: GitHub offers [required reviewers, wait timers and branch rules on public repositories](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments) with every plan.
- If the repository becomes private, required reviewers are lost on Free, Pro and Team. On Free, environment secrets are lost too. Staging deployment must then move back to the owner's computer.
- Repository variables and secrets could not be listed without a sign-in.

### `staging` environment

| Setting              | Value                                                                                                   |
| -------------------- | ------------------------------------------------------------------------------------------------------- |
| Required reviewer    | The owner, and a second person if there is one. "Prevent self-review" must be off if the owner is alone |
| Branches             | `main` only. Add a named release branch if a commit must be tested before merging                       |
| Administrator bypass | Off                                                                                                     |
| Secrets              | `CLOUDFLARE_API_TOKEN`, `STAGING_SUPABASE_SECRET_KEY`, `STAGING_GEMINI_API_KEY`                         |
| Variables            | `STAGING_SUPABASE_PUBLISHABLE_KEY`                                                                      |
| Not stored           | The database URL. Migrations stay on the owner's computer at first                                      |

### Workflow

[`.github/workflows/staging.yml`](../../.github/workflows/staging.yml). The file is on `main`, so GitHub shows its manual start button. **Do not start it until the secrets are set and the operation is approved.** It has not run yet.

| Operation       | Does                                                        | `confirm` input       |
| --------------- | ----------------------------------------------------------- | --------------------- |
| `plan`          | Checks the manifest and the staging Worker file             | Not needed            |
| `deploy-worker` | Deploys the Worker and waits for a healthy report           | `co-vibe-api-staging` |
| `deploy-web`    | Builds the site, deploys it and checks the published record | `co-vibe-web-staging` |
| `test`          | Runs the hosted tests with disposable accounts              | `staging`             |

- **Create the `staging` environment before the first run.** GitHub creates a missing environment without any protection. The run would still stop, because it would find no secrets.
- **Missing configuration fails.** `staging:check` stops with an error when the manifest is incomplete, and every later job depends on it.
- **A skipped job is not a pass.** `report` fails unless the requested operation has the result `success`.
- **Input is passed through the environment**, never placed directly in a shell command.
- **One run at a time.** A running deployment is never cancelled. GitHub keeps only the newest waiting run.
- **Each protected job asks for approval**, once the environment has a required reviewer.
- **Only `main` can deploy or test, and forks get nothing.** The workflow has no pull request trigger.
- **Actions are pinned** to exact commits. The job token can only read the repository.

### Reports

The repository is public, so assume anyone can read logs and download reports.

- Upload only a JSON summary: test names, results, timings, commit and Worker version. Keep it for 14 days.
- No traces, screenshots or videos from hosted tests. They can contain tokens and email addresses.
- GitHub masks the secrets. The scripts also remove tokens, keys, connection strings and email addresses from everything they print.
- The uploaded summary never contains error text. To investigate a failure, run the test locally against staging.

### What CI does not do

- **It does not provide p95 evidence.** The runner's location can place rooms far from Mumbai.
- **It cannot test two real computers.** ST-11 is a manual test with two people.
- **It does not enter pairing codes in a terminal.** The hosted tests already supply the code from the browser to the runtime in the same process. `workspace.spec.ts` needs a person, so do not run it in CI unchanged.

### `ci.yml`

- The `staging-e2e` job is gone. It would have run on every push to `main` once `E2E_BASE_URL` was set, without checking the target or asking for approval.
- It receives no secrets or variables, and its token can only read the repository. A test keeps it that way.
- It runs for `main`, for pull requests to `main`, and for pushes to `integration/**`.
- It now also typechecks the scripts and rehearses the migrations on a throwaway database.
- A second job opens the site of the commit in Chromium, with simulated answers. It contacts nothing hosted.
- It downloads the public sandbox image of the runtime. The Docker sandbox tests then fail if they cannot run, instead of being skipped.
- The coverage failure is fixed. CI passed on `main` on 2026-12-23.
