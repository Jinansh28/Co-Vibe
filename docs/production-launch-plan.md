# Production setup and launch plan, free of charge

**Status:** PROPOSAL, 2026-12-26. It replaces the earlier proposal with paid plans. Only the empty Supabase project exists. Nothing was bought or deployed. Production is **NO-GO** until section 8 is complete and the owner approves the launch.

The owner decided: no recurring costs, a separate Supabase Free project, Cloudflare Workers and Pages Free, SQLite rooms, the default Cloudflare addresses, Gemini Free or local Ollama, 5 to 10 trusted people, accounts made by hand, and automatic backups on storage that exists already.

## 1. Architecture

| Part           | Choice                                                              | Kept apart from staging by                                                     |
| -------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Database       | Supabase Free project `co-vibe-production` in `ap-south-1`          | Own project, keys and password. The Worker is unhealthy with any other project |
| Sign-in        | Supabase, public sign-up off, accounts made by the owner            | Own accounts                                                                   |
| API and rooms  | Worker `co-vibe-api-production`, Durable Objects with SQLite        | Own Worker, rooms and secrets                                                  |
| Site           | Pages project `co-vibe-web` on `pages.dev`                          | Own address, the only one that the API accepts                                 |
| Runtime and AI | Each person's own computer with Docker, and their own key or Ollama | A request reaches only the runtime of the person who sent it                   |
| Backups        | Encrypted files on the owner's computer and in a cloud folder       | Name and content say which environment they are from                           |

Nothing in the product changes for this, except that the health check becomes stricter (section 6).

**How nothing can be charged:** no payment card in the Supabase organization, the Cloudflare account and the Google project of the key. No tool in this repository can change a plan. Look at the billing page of each account once before the launch.

## 2. Decisions of the owner

| #   | Decision                      | Result                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | A free place for the database | **Pause development, not staging**, after its backup was checked. Supabase allows [two active free projects for each person](https://supabase.com/docs/guides/platform/billing-on-supabase), and a paused one does not count. It can be [restored for one year](https://supabase.com/docs/guides/platform/free-project-pausing). Staging stays for release tests. Local work that needs the hosted development database stops until then |
| 2   | Cloudflare account            | Prepared as recommended: the account that has staging. It has no card. Its daily limits are then **shared**, so no load tests while people work. The owner must have the only sign-in to it                                                                                                                                                                                                                                              |
| 3   | How many people at the start  | Planned as recommended: **five**, and ten only if the measured usage allows it                                                                                                                                                                                                                                                                                                                                                           |
| 4   | AI                            | **Ollama for confidential code**, Gemini Free only for code that Google may read. See section 3                                                                                                                                                                                                                                                                                                                                          |
| 5   | Second copy of the backups    | **Must leave this laptop.** OneDrive is not ready: on 2026-12-26 it was not running here and had no account. See section 5                                                                                                                                                                                                                                                                                                               |

## 3. Free limits

Read on 2026-12-26 from the pages of [Supabase](https://supabase.com/pricing), [Workers](https://developers.cloudflare.com/workers/platform/limits/), [Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/) and [Gemini](https://ai.google.dev/gemini-api/terms). The use of ten people is **calculated**. The measured numbers are below the table.

| Limit                           | Free               | Ten people, four hours a day                                                                                                                                                                             | At the limit                                  |
| ------------------------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| **Rows written in rooms**       | **100,000 a day**  | Each save is at least one row. A room where people type without a break makes up to about 36,000 an hour (measured), so **less than three hours of typing without a break a day for everybody together** | Rooms cannot save until 05:30 in India        |
| Duration of rooms               | 13,000 GB-s a day  | 450 for each hour of a busy room. Five busy rooms for four hours: 9,000                                                                                                                                  | Rooms do not start until 05:30                |
| Requests to rooms               | 100,000 a day      | Below 20,000                                                                                                                                                                                             | The same                                      |
| Requests to the Worker          | 100,000 a day      | A few thousand                                                                                                                                                                                           | The API answers with an error until 05:30     |
| CPU time of a request           | 10 ms              | Was enough on staging                                                                                                                                                                                    | That request fails                            |
| Database size                   | 500 MB             | Far below                                                                                                                                                                                                | Not stated clearly. Export and tidy up before |
| **Traffic out of the database** | 5 GB a month       | Possibly **several GB**, because each save and each heartbeat checks the membership                                                                                                                      | Not stated clearly. Look at it each week      |
| Inactivity                      | One week           | The project is paused after a week of low activity                                                                                                                                                       | The owner restores it in the dashboard        |
| Backups by Supabase             | None               | Section 5 replaces them                                                                                                                                                                                  |                                               |
| Pages                           | 500 builds a month | A few                                                                                                                                                                                                    | No new version. The site stays online         |

- The first line decides how many people fit. A document above 120 KB can need more than one row for each save.
- **Measured on 2026-12-26**, read in both dashboards. All load tests of gate 8 ran on that UTC day, 54 minutes with 162,270 edits, and so did checks of gate 7:

  | What                    | Used that day                                    | Of the free limit |
  | ----------------------- | ------------------------------------------------ | ----------------- |
  | Rows written            | 32,550                                           | 33 %              |
  | Requests to rooms       | 204,400 messages, charged 20 to 1: about 10,000  | about 10 %        |
  | Duration of rooms       | 444 GB-s                                         | 3 %               |
  | Requests to the Worker  | 4,774                                            | 5 %               |
  | Traffic out of Supabase | About 111 MB. 141 MB in the week from 2026-12-19 | 3 % of the month  |
  | Size of each database   | About 27 MB                                      | 5 %               |

  Five people who write and pause like in normal work fit. Load tests and work do not fit on the same day.

- **CPU time is close:** the slowest 1 % of the requests needed 13 ms or more, above the 10 ms. Cloudflare stopped none of them for it. Look at it in the first week.
- **Logs:** the load tests used up the free logs of the day. Then new logs are missing until 05:30, and nothing is charged.
- **Forgotten tabs** cost about 500 requests an hour each, see [BUG-056](bugs.md#bug-056--a-forgotten-tab-asks-its-room-all-night). Fixed in the code, and needed before the launch.
- If rooms cannot save, the site says so. People should then keep the tab open and copy new text into a local file. The limit is never raised automatically.
- `workers.dev` was slow for one Indian provider, which sent the traffic through Marseille. An own domain costs money, so this stays a known limit.
- **Confidential code: Ollama only.** The runtime uses Ollama when no `GEMINI_API_KEY` is set, so such a person sets none. The AI panel names the provider. Check it before the first request.
- **Gemini Free:** Google may use what is sent to improve its products, and people may read it. Users must be 18 or older. It may not serve users in the European Economic Area, Switzerland or the United Kingdom. Google does not publish fixed request limits for it. Each person uses an own key in the own runtime, so the Worker never sees one.

## 4. Accounts by hand

1. In Supabase, turn off **Allow new users to sign up**, set the shortest password to 12 characters, and allow only `<site>/reset-password` as a redirect address.
2. For each person, the owner runs `account:create`. It makes an account with a random password that nobody sees, and prints a link that works once.
3. The owner sends the link over a private channel. The person opens it and chooses the password. **Whoever has the link can take the account**, so it goes to nobody else. Some chat apps open links for a preview and use them up. Then make a new one.
4. A forgotten password: `account:link` makes a new link. The button on the site cannot send e-mail to outsiders without an e-mail service.
5. To remove a person, delete the account in the Supabase dashboard. **This also deletes the projects that the person owns**, so make a backup first.

The server key is typed for each of these commands and never saved.

## 5. Backups

`backup` saves all tables, the sign-in accounts and the document of each workspace in one file. The file is encrypted with a passphrase (AES-256-GCM), written into two folders and read back. The newest 14 complete files stay.

- **Documents without a new way in.** The Worker gets no export route and no master key. A normal account, for example "Backup", is a member with the role **Viewer** and reads each room like a browser. Its access follows the same rules as everybody's.
- **People must agree to it.** The owner of each project gives the join code to the owner of the backups, and then sets the role to Viewer. Tell everybody that this account can read their files. A project without it is **not saved completely**: the command names it, fails, and deletes no older backup.
- **Automatic:** Windows Task Scheduler runs it each day at 06:00, or as soon as the computer is on again. A day without the computer has no backup.
- **A second copy outside this laptop.** A folder of OneDrive counts only while OneDrive is signed in and has uploaded the file. The command warns if it is not running, but it cannot see the upload. So open the cloud on a phone after the first backup and once a week, and look for the newest file. Protect that cloud account with two-step sign-in. The file is encrypted before it gets there. A USB drive that is kept elsewhere also works, but then somebody must do it by hand.
- **The backup account stays restricted.** If it could write in a project, the command names the project and fails until the role is Viewer again.
- **Secrets:** `operate.ps1 -Save` asks for them once. Windows encrypts them for this user. A program that runs as this user could still read them. The passphrase also belongs into a password manager, because **without it no backup can be opened**.
- **Proof:** `backup:verify` restores the file into a throwaway database on this computer and opens each document. Run it each week, and after each change of the database.

**Development before the pause:** `backup` with `-Target development` saves only the database, because development has no hosted rooms. `backup:verify` restores it into a throwaway database. Its paused project can also be restored by Supabase for a year.

**Restore after a loss**, with the site closed to everybody else:

1. Create an empty project, and apply the same migrations. The file names the commit that knows them.
2. `restore:database`. It works only on empty tables, in one step, and compares each table.
3. Deploy the Worker, set the backup account to **Editor** in each project, and run `restore:documents`. It fills only empty rooms, and compares each document.
4. Set it back to Viewer, and let people in. They keep their passwords, but must sign in again.

If only a room was lost, step 3 is enough. Nobody may open the workspace before, because a room that has text is never overwritten.

## 6. What is built, and what waits for approval

| Part                                                                                          | State                                                                                                                                                                 |
| --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Backup, check and restore, accounts, usage (`scripts/operate.ts`)                             | Built, tested locally. Works for staging and production, with separate settings. A backup of one environment is never restored into another                           |
| Strict health check: production also needs `EXPECTED_SUPABASE_REF` and `ALLOWED_ORIGINS`      | Built, tested locally. Not deployed. Before, a wrong database or a missing site address would not have been noticed                                                   |
| `config/production.manifest.json` and its rules                                               | Built. It shares only the Cloudflare account and the region with staging. SQLite only                                                                                 |
| `apps/api/wrangler.production.toml`                                                           | Built, compared with the manifest. `wrangler.toml` is now for local work only. The other name of the Worker stops a deployment of that file from replacing production |
| `pnpm production:…`: check, plan and carry out migrations, Worker and site, start the runtime | Built, tested locally. They use the code and guards of staging. No commands for tests, load or cleanup                                                                |
| **Lock**                                                                                      | `changesApproved` is `false`. Every command that changes production stops before it asks for the name. A reviewed commit must set it to `true`                        |
| Task in the Task Scheduler                                                                    | Waits for approval                                                                                                                                                    |

The storage of the rooms cannot be changed later without losing them.

### Usage

`usage` reads the limits of the Cloudflare account, the size of the database, `/health` and the age of the backups. It warns from 70 %, and shows a value that it could not read as unknown. It needs a Cloudflare token with **Account Analytics: Read** only. It cannot change or buy anything. Cloudflare documents only some of the names it asks for, so **the first run with a real token shows whether all lines work**. The traffic out of the database is visible only in the dashboard.

```powershell
.\scripts\operate.ps1 -Target development -Save
.\scripts\operate.ps1 -Target development backup -ProjectRef <reference>
.\scripts\operate.ps1 -Target development backup:verify -File <file>
.\scripts\operate.ps1 -Target staging -Save
.\scripts\operate.ps1 -Target staging backup
.\scripts\operate.ps1 -Target staging backup:verify -File <file>
.\scripts\operate.ps1 -Target staging usage
.\scripts\operate.ps1 -Target staging account:create
```

## 7. Steps, one approval for each

| Step | Who           | Action                                                                                                                                                                                                                                                                                                                                                  | Go on only if                                                             | Way back                                                 |
| ---- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | -------------------------------------------------------- |
| 1    | Owner, Claude | **Done on 2026-12-26, read-only.** Cloudflare has only the Worker and the site of staging, and one kind of room, with SQLite. Supabase has only development and staging, both active. Both accounts are on the free plan without a card                                                                                                                 | Passed. The usage fits five people                                        | Nothing changed                                          |
| 2    | Owner         | **Development: done on 2026-12-26.** Its backup of 26 rows was restored into a throwaway database and checked, and a copy is outside this laptop. Still open: a place that receives the daily backups by itself, and one backup and `usage` on staging                                                                                                  | The checks pass, and the file is visible in the cloud from another device | Nothing changed                                          |
| 3    | Owner         | Development was **paused on 2026-12-26** with the owner's approval. Supabase can resume it until 30 January 2028. A first production project was created in Ireland by mistake, was empty, and was deleted with approval. **`co-vibe-production` in Mumbai exists since 2026-12-26**, on the free plan and empty. Still open: the settings of section 4 | The billing pages show Free and no card                                   | Delete the empty project, restore development            |
| 4    | Claude        | Parts of section 6 written, in PR #3. After the review and the approval, one commit removes the lock                                                                                                                                                                                                                                                    | Review, green CI on the exact commit                                      | Close the pull request                                   |
| 5    | Owner         | Type new secrets into hidden prompts. **Reuse nothing** from development or staging                                                                                                                                                                                                                                                                     | The three names exist on the Worker                                       | Replace them                                             |
| 6    | Owner         | Migrations 001 to 012 on the empty project                                                                                                                                                                                                                                                                                                              | Ledger and final check are correct                                        | Delete the empty project                                 |
| 7    | Owner         | Create the empty Pages project `co-vibe-web` first and check that its address is exactly `co-vibe-web.pages.dev`. Then the Worker, then the site                                                                                                                                                                                                        | `/health` is `ok` with the commit, and a request without sign-in gets 401 | Remove both. No user exists yet                          |
| 8    | Owner, Claude | Short check with two own accounts, below                                                                                                                                                                                                                                                                                                                | Every line passes                                                         | Invite nobody                                            |
| 9    | Owner         | Start the daily backup and look at the usage. Invite the first five                                                                                                                                                                                                                                                                                     | One complete backup was checked                                           | [Return to the version before](staging/gate-9-report.md) |

**Short check (step 8):**

- A public sign-up is refused, and `account:create` still works. Whether Supabase allows this with sign-up off was **not found in its documentation**.
- The link sets a password once. A second use fails.
- Two people edit one file from two networks, and the text is there after a reload.
- A removed member cannot edit any more.
- The AI asks before a command, and the command runs once after an approval.
- Each person's requests reach only their own runtime.
- A backup of this data is complete. Before anybody is invited, empty the tables again with the owner's approval, restore the backup there, and sign in with the same passwords.

## 8. Go or no-go

**Go** needs all of these:

- [ ] The decisions in section 2 are made, and no older Worker with rooms exists.
- [ ] CI is green on the exact commit, and the waiting parts are reviewed and merged.
- [ ] Production shares no database, key or address with staging, and no account has a card.
- [ ] The short check passed, with the restored backup.
- [ ] The newest backup is visible in the cloud from another device.
- [ ] The passphrase is in a password manager, and the test keys of staging are revoked.
- [ ] The people know the limits, the backup account, and what Gemini Free means for their code.
- [ ] Somebody runs `usage` each day of the first two weeks.

**No-go** at once: data of one project is visible in another, a removed member can still edit, a command of the AI runs without an approval, or saved text is lost.

**If a free limit is reached often:** fewer people, or the owner decides about a paid plan. Nothing switches by itself.

## 9. Known limits at the launch

- No restore into a hosted database and no restore into a hosted room was tested yet. Both were tested locally.
- The backup reads the database first and the rooms after it, so a file can hold text that is some seconds newer than the tables.
- Not in a backup: files on people's own computers, Worker secrets, and the settings of Supabase.
- [BUG-052](bugs.md#bug-052--the-site-shows-a-connected-runtime-after-its-pairing-has-ended) and [BUG-053](bugs.md#bug-053--a-cancelled-command-is-saved-as-failed) are open. Both are small.
- Not tested: a real outage of the hosted database, a runtime on Linux connected to a hosted Worker, unsupported Docker setups, and macOS. Start with Windows. Each person needs Node, Docker and this repository, because the runtime has no installer.
- The GitHub connection stays off. It needs its own OAuth app and was not part of the staging tests.
- Ownership transfer, leaving a project and invitations by e-mail come later.
