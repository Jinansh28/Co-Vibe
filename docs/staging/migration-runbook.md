# Staging database runbook

**Status:** The runner and commands exist, 2026-12-23. On 2026-12-23 the owner ran `staging:db:migrate` on the staging project and reported that all ten migrations were applied and its final check passed. The container rehearsal passed first, on the same files. Repeat it before the next migration.

**Do not use `pnpm db:migrate` for staging.** It serves local databases and the development project, and refuses the staging project.

## Two problems on a new project

Run unchanged, migrations 001 to 009 would probably fail, or leave the Worker locked out, on a new Supabase project. Existing databases are not affected.

### 1. Migration 001 creates `auth.users`

[001_initial_schema.sql](../../infrastructure/db/migrations/001_initial_schema.sql) runs `CREATE TABLE IF NOT EXISTS auth.users`. Supabase [stopped allowing new tables in the `auth` schema](https://github.com/orgs/supabase/discussions/34270) in April 2025. PostgreSQL checks that permission before it checks whether the table exists.

**Evidence:** in a throwaway local PostgreSQL 17 container, a role without create permission on `auth` got `permission denied for schema auth`, although the table existed. A foreign key to `auth.users` still worked, and Supabase still allows those. This has not been tried on a hosted project.

**Fix: the runner handles it, and file 001 is unchanged.** When `auth.users` already exists, the runner leaves out the exact statements in 001 that create the `auth` schema and table. Everything else in the file runs as written. On plain PostgreSQL the whole file runs.

**Why the file was not edited.** The development project's ledger was read on 2026-12-23. It lists 001 to 007, all recorded at the same moment, so someone pasted `all_migrations.sql`. 008 and 009 are not recorded, and the `github_oauth_tokens` table from 008 does not exist there. File 001 has had one version in Git. Keeping it avoids two histories for one name, and a test pins its checksum.

**Development is behind.** It still needs 008, 009 and 010. Until 008 runs, saved GitHub connections use memory in development and are lost on restart. Applying them needs separate approval.

### 2. New tables have no Data API permissions

Since 30 May 2026, new Supabase projects [no longer grant table access automatically](https://supabase.com/changelog/45329-breaking-change-tables-not-exposed-to-data-and-graphql-api-automatically) to `anon`, `authenticated` or `service_role`. The migrations contain no grants, so the Worker's key would be refused on every table.

**Evidence:** in the same container, a role that bypasses row-level security still got `permission denied for table`.

**Fix:** `010_data_api_grants.sql`:

- grants `USAGE` on schema `public` to `service_role`;
- grants `SELECT, INSERT, UPDATE, DELETE` to `service_role` on each application table by name;
- revokes everything on those tables from `anon` and `authenticated`;
- grants nothing on `schema_migrations`;
- does nothing when those roles do not exist, so plain PostgreSQL tests keep working.

No sequence grant is needed. Every application table uses UUID keys.

Listing tables by name means each later migration that adds a table must add its own grant. A test compares the table list with the grants.

## Project setup

The owner does this in the Supabase dashboard, after approval.

| Setting                         | Value                                                                                                              |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Name                            | `co-vibe-staging`                                                                                                  |
| Region                          | Mumbai, `ap-south-1`                                                                                               |
| Database password               | New, generated, stored in a password manager                                                                       |
| Automatically expose new tables | Off                                                                                                                |
| API keys                        | One `sb_publishable_` key. Two `sb_secret_` keys: one for the Worker, one for tests                                |
| Legacy keys                     | Disable `anon` and `service_role` after the new keys pass verification                                             |
| JWT signing                     | ES256. Check what the project uses at creation                                                                     |
| Auth site URL                   | The staging web origin                                                                                             |
| Auth redirect URLs              | Only the staging web origin and its `/reset-password` page                                                         |
| Sign-ups                        | Off. Supabase's auth code applies it only to public sign-up. Still confirm it with the disposable user check below |
| SSL enforcement                 | On                                                                                                                 |

**Extensions:** none need to be enabled. `gen_random_uuid()` is built into PostgreSQL 13 and later, and no migration creates an extension.

## Row-level security

- Migration 009 turns on row-level security for all application tables and `schema_migrations`. There are no policies, so `anon` and `authenticated` can read nothing.
- The browser uses Supabase only for sign-in. No web source file reads a table directly.
- The Worker's key bypasses row-level security. The Worker's own membership checks are therefore the only control between users. RLS protects against direct database access with the public key, not against a Worker mistake.

## New API keys

- Supabase says to send new keys [in the `apikey` header, not as a bearer token](https://supabase.com/docs/guides/getting-started/api-keys). A secret key acts as the `service_role` database role.
- **Worker:** installed `@supabase/supabase-js` 2.116.0 recognizes the new keys. For database requests it still also sends the key as a bearer token, so Supabase presumably accepts that. Confirm it during setup.
- **Hosted tests:** their admin requests now send the secret key only in the `apikey` header. This has not run against a real project.
- **Correction to Phase A:** the report said the new keys do not support the way the tests send them. The documentation advises against it, but the client library does the same. Treat it as unverified.
- **Check before use:** with the new secret key, create one disposable user through `/auth/v1/admin/users`, read it, delete it, and confirm it is gone. The documentation does not say outright that the Auth admin routes accept secret keys. The owner ran this for both keys on 2026-12-23, with sign-ups off, and reported that it passed.

## Commands

### `pnpm staging:db:plan`

Read-only. It connects, checks the target and lists applied, pending and unknown migrations. It does not create `schema_migrations`.

### `pnpm staging:db:migrate`

1. Load the manifest. Stop on any missing value.
2. Read only `STAGING_DATABASE_URL`. Never load a `.env` file.
3. Check the target:
   - the host is the manifest's pooler host, port 5432, with user `postgres.<project reference>`; or
   - the host is `db.<project reference>.supabase.co` with user `postgres`.
4. Connect with `sslmode=verify-full` and the project's certificate.
5. Confirm it is a Supabase database: `auth.users` exists.
6. Compare recorded migrations with the files. Stop if the database has an unknown migration, or if a file changed after it was applied.
7. Print the project reference, region, and pending files. Never print the connection string.
8. Ask the operator to type the project reference. There is no `--yes` option.
9. Take an advisory lock. Run each file and its record in one transaction.
10. Check the result: tables, row-level security, and grants.

The old runner executed a migration and recorded it in two separate steps, so a failure between them left the change applied but unrecorded. Checksums are kept in a new nullable column of `schema_migrations`. Rows from before that column have no checksum, so a changed file cannot be detected for them.

Use the session pooler on port 5432 from networks without IPv6. Supabase's direct host is IPv6 only on the Free plan. The transaction pooler on port 6543 is not suitable for session locks.

## Order

| Step | File                                                               | Creates                                                                  |
| ---- | ------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| 1    | `001_initial_schema.sql`                                           | `users`, `projects`, `project_members`, update trigger                   |
| 2    | `002_workspaces_repos.sql`                                         | `workspaces`, `repositories`                                             |
| 3    | `003_collaboration_sessions.sql`                                   | `collaboration_sessions`                                                 |
| 4    | `004_agent_execution.sql`                                          | `agents`, `agent_tasks`, `agent_runs`, `tool_calls`                      |
| 5    | `005_changesets_conversations.sql`                                 | `change_sets`, `ai_conversations`                                        |
| 6    | `006_runtimes_git_audit.sql`                                       | `audit_logs`                                                             |
| 7    | `007_project_join_code.sql`                                        | `projects.join_code`                                                     |
| 8    | `008_github_oauth_tokens.sql`                                      | `github_oauth_tokens`                                                    |
| 9    | `009_enable_row_level_security.sql`                                | Row-level security                                                       |
| 10   | `010_data_api_grants.sql`                                          | Worker permissions                                                       |
| 11   | `011_durable_runs_and_decisions.sql` (new, not applied to staging) | Run and change states, `started_by`, `cancel_requested_at`, `decided_by` |
| 12   | `012_agent_operations.sql` (new, not applied to staging)           | `agent_operations`, its rules and its audit rows                         |

Use the numbered files for staging. Do not paste `all_migrations.sql` into the SQL editor. That skips target checks and does not test the runner.

**Migration 012** adds the table `agent_operations` with its triggers and permissions, and changes no existing table. Apply it after 011 and before the Worker that needs it. That Worker refuses runtimes that run commands without asking, so update every runtime right after the Worker.

**Migration 011** only adds values and nullable columns, so the Worker that is running keeps working. Apply it before the Worker that needs it. That Worker reports itself unhealthy without it.

The runner needs no separate step for its ledger. It takes a lock, creates `schema_migrations` if it is missing, and refuses an unknown or edited file. Then it runs each file and its ledger entry in one transaction. On 2026-12-23 an isolated local PostgreSQL 17 with 001 to 010 and 95 existing rows was upgraded this way, see [testing](../testing.md#migration-011). **That was not the staging database.** An upgrade test with staging's own data needs separate approval.

**Rehearse first** with `pnpm db:rehearse`. It starts a throwaway local PostgreSQL container that copies Supabase's restrictions: a separate owner for `auth`, no create permission there, and no default grants. It also runs every migration on plain PostgreSQL. It needs Docker and touches no other database.

## Verification after migrating

- [x] Nothing is pending. On 2026-12-23 the dashboard listed the same 15 tables and column counts as the rehearsal, and an estimated ten rows in `schema_migrations`.
- [x] Every application table has row-level security on. The final check of `staging:db:migrate` covers this and the permissions of each role. The owner reported that it passed. Supabase's Security Advisor then showed no errors. Its one warning is that `set_updated_at` has no fixed `search_path`. The risk is low, because the function runs with the caller's own rights and only sets a timestamp. Fix it in a later migration. Its suggestions about tables without policies are expected.
- [x] The publishable key gets no rows from any table. On 2026-12-23 a read of each of the 15 tables was refused with `42501`, permission denied.
- [ ] The Worker's key can read and write each application table. Reading works: the Worker's health check reads all 14 tables it needs and reports `ok`. Writing is not tested.
- [ ] Creating and deleting a disposable auth user works, and its profile, project and workspace are removed with it.
- [ ] Creating a project through the Worker stores a row in this database. This proves the Worker is not using its in-memory fallback.

## Test identities and cleanup

- Emails use `covibe-staging-<run id>-<label>@example.invalid`. Passwords are random, stay in memory and are never logged.
- Each run writes the exact IDs it creates to a journal in `staging-results/test-resources/`, which Git ignores. An account's ID is chosen and written down before the account is created. Project and workspace IDs are written as soon as the Worker returns them. The journal holds IDs, kinds, times, the run ID and the project reference. It holds no email, password or key.
- Each run deletes its own exact IDs and then checks that users, projects and workspaces are gone. It never deletes by pattern. A run that leaves anything behind fails.
- **Interrupted runs:** `pnpm staging:test:leftovers` lists what the journals say is left. With `STAGING_SUPABASE_SECRET_KEY` set, it also checks each ID on staging and shows test accounts that no journal here knows. It never changes anything.
- **Deleting leftovers:** `pnpm staging:test:cleanup --id=<id>,<id>` deletes only IDs that this computer recorded for the staging project. It refuses patterns, unknown IDs, accounts without the matching test address, and accounts that own a project no test created. It checks everything before the first deletion, then asks you to type the number and the project reference.
- **Unknown test accounts,** for example from another computer, are only listed. Delete them on the computer that created them, or by hand in the dashboard.
- **Not covered:** deleting a workspace does not delete its Durable Object storage. No code does that today. Leftover rooms stay in the staging account until the namespace is deleted.

Supabase limits password sign-ins to [150 per five minutes per address, with bursts of 30](https://supabase.com/docs/guides/auth/rate-limits). A 20-person run fits. Several runs started together from one network may not.

## Backup and recovery

- The Free plan has [no automatic backups](https://supabase.com/docs/guides/platform/backups).
- Staging holds only disposable data. Recovery means deleting the test data or creating a new project, then running the migrations again.
- Take a `supabase db dump` before a migration that changes or deletes existing columns. Store it outside the repository.
- **Forward fixes only.** There are no down migrations. Correct a bad migration with a new one.
- A new project has a new reference and new keys. Update the manifest through review before using it.

**Recovery drill:** once, before release acceptance, rebuild an empty project from the numbered files and run the verification list.

## Paused project

Free projects [pause after about a week without activity](https://supabase.com/docs/guides/platform/free-project-pausing). While paused, the Worker returns 503 and rooms close with the retry code. That looks like an outage, so the preflight checks the database first and says when it cannot be reached.

The owner restores it from the dashboard. Do not keep it awake with a scheduled job. That hides the difference between real activity and none, and needs a stored credential.
