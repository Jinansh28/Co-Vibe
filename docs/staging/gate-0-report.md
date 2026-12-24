# Gate 0 report

**Date:** 2026-12-24. **Plan:** [rollout plan](rollout-plan.md). **Result:** the technical preparation is done. Gate 1 can start when it is approved. Before gate 5, the owner must still provide the items under "Needed from the owner".

Nothing was deployed or migrated, no paid AI request was made, and production was not contacted. The only contact with staging was reading its public health check, build record and start page.

## Candidate

|                     | Commit                                     | Status                                                                                        |
| ------------------- | ------------------------------------------ | --------------------------------------------------------------------------------------------- |
| Approved for gate 0 | `bcd70b18b165b966c5a77ddf6b9968f1c4dfcaa1` | Checked out and built. **Replaced**, because it could report an unconfirmed stop as confirmed |
| **Candidate now**   | `31c2316cd97c3c60f5562cbb209fd88178d5b4c2` | The same plus the second part of [BUG-044](../bugs.md). CI passed                             |

Later commits on the branch that change only documents are not part of the candidate. Every staging command must run in the clean folder of the candidate, because the scripts take the commit from there.

## What was checked

| Check                       | Result                                                                                           | Kind of evidence                               |
| --------------------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------- |
| Clean checkout              | Both commits have the expected full hash and no changed file                                     | Local                                          |
| Install and build           | `pnpm install --frozen-lockfile` and the build passed for both. The lockfile is unchanged        | Local                                          |
| Linux CI, run 51546446424   | 1,518 passed, 0 failed, 1 skipped (Windows only)                                                 | CI with real Docker, fake database and sign-in |
| Runtime and security suites | 255 passed, 0 failed, 3 skipped (Linux only)                                                     | Local, real Docker on Windows                  |
| Script and guard tests      | 144 passed                                                                                       | Local                                          |
| `staging:check`             | Worker file and manifest agree                                                                   | Local files only                               |
| Worker bundle               | The dry run passed without a key. It shows only staging addresses and one Durable Object binding | Local, nothing uploaded                        |
| Migration rehearsal         | 001 to 012 pass on plain PostgreSQL and on a copy of Supabase's limits, with 15 approval checks  | Local throwaway database                       |
| Migrations 001 to 010       | Checksums are the same as in `78d75a7`, the commit that staging runs                             | Local                                          |
| Staging now                 | Worker and site both run `78d75a7`. Health is `ok`, so the database is not paused                | Read from the public addresses                 |

**Sandbox image:** `node:22-bookworm-slim`, `linux/amd64`, Node 22.24.0, `sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e`. The digest is the same as on Docker Hub. The digest that CI used could not be read, because GitHub shortens that log. The tag can move later, so record the digest again at gate 5.

## BUG-044

A command is reported as stopped only if all processes that were found are gone and Docker says that it ended. In every other case the text says that it may still be running. A command of the agent is saved as `stopped` only after its sandbox was removed, and as `unknown` if that fails. All 9 cases without a confirmation failed on `bcd70b1` and pass now. A test with real Docker covers a command that ignores the signal and a paused sandbox. The limits are in [the bug report](../bugs.md).

## Migrations

- **Order:** 011, then 012, then the Worker, the site and the runtimes.
- **011** adds allowed states and columns that may be empty. It replaces two rules by wider ones, so every value of the running Worker stays valid.
- **012** adds one table with its triggers and permissions. It changes no existing table.
- What is really pending on staging is known only after `staging:db:plan` in gate 1.

## Backup

- The Free plan has no automatic backup, and there are no down migrations.
- 011 and 012 change or delete no existing data, so our own rule does not demand a backup.
- **Recommendation:** still take one just before gate 2. The Supabase command line tool is not installed, but the local `postgres:17-alpine` image has `pg_dump` 17.12. Compare the version of the staging database first: `pg_dump` refuses a newer server. Store the file outside the repository.

## Rollback

- **Worker:** possible to `78d75a7`. Both use the same storage tag and class name. The known loss: that Worker shows an older state or nothing for documents above 120,000 bytes, until it is rolled forward.
- **Site:** build and deploy `78d75a7` again.
- **Database:** leave 011 and 012 in place.
- **Runtime:** do not go back to the old one. It runs agent commands without asking.
- **Not tested:** a rollback on Cloudflare. That is gate 9.

## Settings

Names only. None of them is set on this computer, which is right: enter each one only for the command that needs it.

| Needed at  | Name                                               | Status                                                                         |
| ---------- | -------------------------------------------------- | ------------------------------------------------------------------------------ |
| Gate 1     | `CLOUDFLARE_API_TOKEN`                             | Exists. The owner must check that it has not expired                           |
| Gates 1, 2 | `STAGING_DATABASE_URL`, `STAGING_DATABASE_CA_FILE` | Used by the owner on 2026-12-23. The certificate file must still be there      |
| Gates 4, 6 | `STAGING_SUPABASE_PUBLISHABLE_KEY`                 | Exists in the dashboard                                                        |
| Gate 5     | `STAGING_RUNTIME_ENV_FILE`                         | Prepared outside the repository. Everything except the AI key passes the check |
| Gate 6     | `STAGING_SUPABASE_SECRET_KEY`                      | Exists as `staging_tests`                                                      |
| Gates 5, 6 | `GEMINI_API_KEY`, `STAGING_GEMINI_API_KEY`         | **Missing**                                                                    |

The Worker needs no new secret.

## Needed from the owner

1. **Before gate 1:** the expiry date of the Cloudflare token, and the database address and certificate at hand.
2. **Before gate 5:** a Gemini key only for staging, with a spending limit. Put it into the prepared file yourself, never into the chat.
3. **Before gate 6:** run `staging:test:leftovers` with the test key. This computer has no journal of an earlier run, and the hosted tests never ran, so nothing is expected.
4. **Before gate 7:** a second person with their own computer and account, and a Linux computer for BUG-043.

## Findings that do not block gate 1

- On Windows, Git can change line endings at checkout. Then 3 of the 144 script tests fail, because they compare the text of the workflow files. With the exact files from Git, all 144 pass. The migration checksums ignore line endings.
- The production audit still has 7 moderate and 2 low findings, as before.
- The latency test for BUG-026 does not exist yet. BUG-026 stays **OPEN**, and production stays **NO-GO**.
