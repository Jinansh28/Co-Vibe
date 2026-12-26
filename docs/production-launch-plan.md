# Production setup and launch plan

**Status:** PROPOSAL, 2026-12-26. The code that it starts from is on `main` since `34fece8`. The owner has chosen the storage (decision 2). The other decisions are open. Nothing here was carried out. No production environment, account, key or setting was created or changed. Production is **NO-GO** until the list in section 6 is complete and the owner approves the launch.

The plan copies what passed on [staging](staging/gate-10-report.md) and adds only what real users need.

## 1. Decisions for the owner

| #   | Decision                              | Recommendation                                                                                                                                                                                                                                                                                                                                                                                                 |
| --- | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Who may use the first version?        | A small group that you know. Each person needs Node, Docker and this repository, because the runtime has no installer                                                                                                                                                                                                                                                                                          |
| 2   | Storage of the rooms                  | **Decided on 2026-12-26: SQLite**, as verified on staging. The file still asks for key-value storage, which Cloudflare [no longer gives to accounts without it](https://developers.cloudflare.com/changelog/post/2026-07-09-restrict-new-kv-backed-namespaces/). Still to confirm in the dashboard: no Worker `co-vibe-api` with real rooms exists. If one exists, stop, because its rooms cannot be converted |
| 3   | Database plan                         | Supabase **Pro**, about $25 a month. [Daily backups](https://supabase.com/docs/guides/platform/backups) start with this plan, and a third free project does not fit                                                                                                                                                                                                                                            |
| 4   | Cloudflare account and plan           | The account that will own production. Start on Free, and move to Paid (from $5 a month) before more than a few rooms are active all day, see [costs](staging/cost-and-capacity.md)                                                                                                                                                                                                                             |
| 5   | Addresses                             | An own domain for site and API. On `workers.dev`, one Indian provider sent traffic through Marseille, which made edits slower. Whether an own domain avoids that was not tested                                                                                                                                                                                                                                |
| 6   | Sender of sign-up and password e-mail | An own SMTP service. Without one, Supabase [sends only to members of the project's own team, 2 messages an hour](https://supabase.com/docs/guides/auth/auth-smtp), so other people could not confirm an account                                                                                                                                                                                                |

The storage cannot be changed later without losing the rooms.

## 2. Small code change before the launch

One pull request, after the project and the account exist, because it needs their public identifiers. It changes production configuration, so the owner approves it before it is written and again before it is merged.

| #   | File                                        | Change                                                                                                                                                                                                                                                           |
| --- | ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `apps/api/wrangler.toml`                    | `new_sqlite_classes` in place of `new_classes`. Add the account, `SUPABASE_URL`, `EXPECTED_SUPABASE_REF`, `ALLOWED_ORIGINS`, `FRONTEND_URL`, `ROOM_LOCATION_HINT`, the names of the three required secrets, and logs. No secret goes into the file               |
| 2   | `config/production.manifest.json`           | The approved identifiers, like the staging manifest, but without test accounts                                                                                                                                                                                   |
| 3   | `scripts/lib/manifest.ts`                   | Rules for production: no name or address with `staging`, another project and other names than staging, SQLite only. The rules for staging stay as they are                                                                                                       |
| 4   | `scripts/` and `package.json`               | Production commands to plan and carry out the migrations, the Worker and the site. They use the guards of staging: compare the target, show it, and ask for a typed confirmation. No command for tests, load or cleanup, because these create or delete accounts |
| 5   | `apps/api/src/services/environmentCheck.ts` | Require `EXPECTED_SUPABASE_REF` and `ALLOWED_ORIGINS` in production too. **Today only staging is unhealthy without them**, so a wrong database or a missing site address would not be noticed                                                                    |
| 6   | The tests of these files                    | Each environment refuses the manifest, names and database of the other                                                                                                                                                                                           |

**Today every command refuses production.** It stays that way until this change is reviewed.

Only item 5 changes the product. It can only refuse more than today, and staging already follows the stricter rule.

## 3. Setup by the owner

1. Create the Supabase project in `ap-south-1`, on the paid plan. Turn on e-mail confirmation, set the SMTP service, and allow only the production address for redirects.
2. Create new values for `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_JWT_SECRET` and `RUNTIME_JWT_SECRET`. **Reuse nothing from development or staging.** Type them only into hidden prompts, and keep them in a password manager.
3. Create a Cloudflare token for this account only, with an end date.
4. Give each person of the first group the runtime settings: `RUNTIME_SERVER_URL` is the production Worker, and `RUNTIME_ALLOWED_ORIGINS` is the production site. Neither is a secret.
5. Leave the GitHub connection off for the first version. It needs its own OAuth app and was not part of the staging tests.

## 4. Launch, one approval for each step

| Step | Action                                                                      | Go on only if                                                               | Way back                                                               |
| ---- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| 1    | Choose one commit of `main` with green CI. Every later step uses it         | The commit is the same in all reports                                       | Nothing changed                                                        |
| 2    | Rehearse the migrations locally, then apply 001 to 012 to the empty project | Ledger and final check are correct                                          | Delete the empty project and start again                               |
| 3    | Deploy the Worker                                                           | `/health` is `ok`, shows the commit, and a request without sign-in gets 401 | Remove the Worker. No user exists yet                                  |
| 4    | Deploy the site                                                             | It loads, and calls only the production Worker                              | Remove the site                                                        |
| 5    | Short check with two own accounts, see below                                | Every line passes                                                           | Do not invite anybody                                                  |
| 6    | Invite the first group                                                      | One quiet day without errors, and the first daily backup exists             | Return to the version before, as in [gate 9](staging/gate-9-report.md) |

A return to an earlier Worker does not undo a migration. Later migrations must therefore keep working with the version before.

## 5. Short check (step 5)

- Register, confirm by e-mail, sign in, and reset a password.
- Two people edit one file from two networks, and the text is there after a reload.
- A removed member cannot edit any more.
- A document above 128 KB is complete after a reload (BUG-029).
- The AI asks before a command, the command runs once after an approval, and a cancelled command stops.
- Each person's requests reach only their own runtime.
- Restore a backup into a throwaway database, and compare the number of rows.

## 6. Go or no-go

**Go** needs all of these:

- [ ] The five open decisions are made, no older `co-vibe-api` with rooms exists, and the change in section 2 is reviewed and merged.
- [ ] CI is green on the exact commit.
- [ ] Production has its own database, keys and addresses, and shares nothing with staging.
- [ ] The short check passed, and a restored backup was compared.
- [ ] Somebody looks at `/health`, the Worker errors and the usage each day of the first week.
- [ ] The people of the first group know the limits below.

**No-go** at once: data of one project is visible in another, a removed member can still edit, a command of the AI runs without an approval, or saved text is lost.

**Next step:** decisions 1 and 3 to 6, and the look into the dashboard for decision 2. Then section 3, items 1 to 3, then the change in section 2.

## 7. Known limits at the launch

- [BUG-052](bugs.md#bug-052--the-site-shows-a-connected-runtime-after-its-pairing-has-ended) and [BUG-053](bugs.md#bug-053--a-cancelled-command-is-saved-as-failed) are open. Both are small.
- Not tested: a real outage of the hosted database, a runtime on a Linux computer connected to a hosted Worker, unsupported Docker setups, and macOS. Start with Windows.
- Ownership transfer, leaving a project and invitations by e-mail come later.
