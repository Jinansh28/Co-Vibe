# Production setup and launch plan, free of charge

**Status: public beta, open since 2026-12-27** by the decision of the owner. Everybody can register. The Worker runs `a949efd`, and the site runs `5667581`. Nothing was bought. The state at the end of the launch phase is in [section 10](#10-final-status-of-the-launch-phase).

**Evidence from production, 2026-12-27:**

- Health, refused requests without a sign-in, the address check and the 1 MB limit were checked from outside. All 16 files of the site are the same as the build.
- Two real accounts, reported by the owner: create a project, join with the code, edit one file together, and read both lines after both closed and opened it again.
- First backup: 18 rows and 1 document, restored and compared on this computer. The account for backups is a Viewer. The owner reports a copy outside the laptop.
- Sign-up is open, needs a confirmed e-mail, and refuses a program without the bot check.

**Not seen on production:** the daily save limit and its warning. They were tested locally only. The two accounts did not use the AI.

The owner decided: no recurring costs, a separate Supabase Free project, Cloudflare Workers and Pages Free, SQLite rooms, the default Cloudflare addresses, Gemini Free or local Ollama, and automatic backups on storage that exists already. **Changed by the owner on 2026-12-26:** instead of accounts made by hand, everybody can register with e-mail and password, and Brevo Free sends the e-mails.

## 1. Architecture

| Part           | Choice                                                                                                           | Kept apart from staging by                                                     |
| -------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Database       | Supabase Free project `co-vibe-production` in `ap-south-1`                                                       | Own project, keys and password. The Worker is unhealthy with any other project |
| Sign-in        | Supabase with e-mail and password, confirmed by e-mail. Brevo Free sends it, Cloudflare Turnstile keeps bots out | Own accounts, own Brevo key, own Turnstile widget                              |
| API and rooms  | Worker `co-vibe-api-production`, Durable Objects with SQLite                                                     | Own Worker, rooms and secrets                                                  |
| Site           | Pages project `co-vibe-web` on `pages.dev`                                                                       | Own address, the only one that the API accepts                                 |
| Runtime and AI | Each person's own computer with Docker, and their own key or Ollama                                              | A request reaches only the runtime of the person who sent it                   |
| Backups        | Encrypted files on the owner's computer and in a private GitHub repository                                       | Name and content say which environment they are from                           |

Nothing in the product changes for this, except that the health check becomes stricter (section 6).

**How nothing can be charged:** no payment card in the Supabase organization, the Cloudflare account and the Google project of the key. No tool in this repository can change a plan. Look at the billing page of each account once before the launch.

## 2. Decisions of the owner

| #   | Decision                      | Result                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | A free place for the database | **Pause development, not staging**, after its backup was checked. Supabase allows [two active free projects for each person](https://supabase.com/docs/guides/platform/billing-on-supabase), and a paused one does not count. It can be [restored for one year](https://supabase.com/docs/guides/platform/free-project-pausing). Staging stays for release tests. Local work that needs the hosted development database stops until then |
| 2   | Cloudflare account            | Prepared as recommended: the account that has staging. It has no card. Its daily limits are then **shared**, so no load tests while people work. The owner must have the only sign-in to it                                                                                                                                                                                                                                              |
| 3   | How many people at the start  | Planned as recommended: **five**, and ten only if the measured usage allows it                                                                                                                                                                                                                                                                                                                                                           |
| 4   | AI                            | **Ollama for confidential code**, Gemini Free only for code that Google may read. See section 3                                                                                                                                                                                                                                                                                                                                          |
| 5   | Second copy of the backups    | **Must leave this laptop.** Decided on 2026-12-27: a private GitHub repository. See section 5                                                                                                                                                                                                                                                                                                                                            |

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

## 4. Registration

**Sign-up stays off until the real registration e-mail was tested.** Without an own mail server, Supabase sends only to its team and only two e-mails an hour.

| Protection                                          | Setting in `co-vibe-production`         | State                                                                                                                                                                   |
| --------------------------------------------------- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Public sign-up                                      | Off, turned on as the last step         | **Set and checked on 2026-12-26**                                                                                                                                       |
| Confirm the e-mail address before the first sign-in | On                                      | **Checked on 2026-12-26**                                                                                                                                               |
| Shortest password                                   | 12 characters, and the site says so     | **Set and checked on 2026-12-26**                                                                                                                                       |
| Sign-ups and reset e-mails from one address         | 10 in 5 minutes each. The default is 30 | **Set and checked on 2026-12-26**                                                                                                                                       |
| Sign-ins and renewals from one address              | 60 in 5 minutes. The default is 150     | **Set and checked on 2026-12-26**                                                                                                                                       |
| E-mails to one person                               | One a minute                            | Default. It counts only with an own mail server                                                                                                                         |
| E-mails of the project                              | 30 an hour                              | **Set by Supabase on 2026-12-26**, with Brevo                                                                                                                           |
| Bot check for sign-up, sign-in and reset            | Turnstile, checked by Supabase          | Built in the site. **The widget exists since 2026-12-26**, for the production site only. **On in Supabase:** a sign-in without a token or with a made-up one is refused |

- **Turnstile is free** without a limit on checks. The site build for production stops without a real site key. Its secret key goes only into Supabase. Development and staging have no bot check.
- **Brevo Free** sends [300 e-mails a day](https://www.brevo.com/pricing/) after Brevo has approved the account. At the limit, sign-up and reset stop until the next day, and nothing is charged.
- **No own domain:** Brevo [replaces a Gmail sender](https://help.brevo.com/hc/en-us/articles/14925263522578) with an address of its own, and calls this a stopgap. E-mails can land in spam, so test Gmail and Outlook before sign-up is turned on.
- **First delivery test, 2026-12-26:** two invitations went through Brevo to a Gmail and a Hotmail address outside the Supabase team. Brevo reports both as delivered, and **one landed in spam**. That e-mail had the default text of Supabase, did not name Co-Vibe, and its link contained `localhost`. So test again with the final text and the real site before sign-up is turned on.
- **If it stays in spam:** Gmail itself can send, free of charge, [up to 500 e-mails a day](https://support.google.com/mail/answer/22839). It needs an [app password](https://support.google.com/accounts/answer/185833), which gives access to that whole mailbox, so only a separate account may be used for it.
- **First reset test on the real site, 2026-12-27:** both e-mails were delivered. With Gmail the reset is complete in the log: the link signed in, the new password was saved, and a later use of the link was refused. **With Hotmail it is not proven:** the link was clicked twice within a second, the second click was refused, and no new password was saved. Repeat it there with one click.
- **Registration test on the real site, 2026-12-27: passed.** Sign-up was open only for this test. Both e-mails were delivered and both addresses confirmed. The log shows sign-ins with a password, and with Hotmail the reset, the new password and a sign-in with it. One defect was found: the page refused a form that was sent before the bot check had finished. Now it waits and sends the form itself. The site has this fix since 2026-12-27.
- **Links work once.** A double click or a mail program that opens links to scan them can use one up. The site then says so. For a confirmation, signing in works anyway. A reset needs a new link.
- **Limits for each account**, checked by the server since the change after `edb7d6c`. Published on 2026-12-27:

  | What                                                       | Limit                               | At the limit                                                                                       |
  | ---------------------------------------------------------- | ----------------------------------- | -------------------------------------------------------------------------------------------------- |
  | Projects one person owns                                   | 5                                   | The site says so. Joining other projects still works                                               |
  | Workspaces in all projects of one owner                    | 5                                   | The same                                                                                           |
  | Rows saved in a day, all workspaces of one owner together  | 15,000 of the 100,000 for everybody | The site warns from 12,000 rows. At the limit it says that edits are not saved, and when that ends |
  | What a workspace adds to the database with the AI in a day | 5 MB                                | New messages and changes are refused until 05:30. A run can still report how it ended              |
  | One request                                                | 1 MB                                | Refused                                                                                            |

- **Busy owners save less often:** every second from 3,000 rows, every 5 seconds from 8,000. Others still see the text at once (from the version with BUG-093 on). If the room stops within that pause, the open browsers send the text again. If people type without a break, that starts after about 5 minutes, the warning comes after about 7 hours and the limit after about 11. A document above 120 KB needs several rows for each save, so it gets there sooner. Everybody in the owner's projects uses the same 15,000.
- **At the limit,** each editor's browser keeps a copy of the shared text, also when the page is closed. It sends the copy when the workspace is opened after 05:30, and deletes it once the server has it. The copy starts at the warning. It is lost if the browser data is deleted, and it stays on that computer after signing out. If the browser cannot keep it, it asks before the page closes.
- If the count is not available for a moment, text is saved without counting.
- **Still possible:** several accounts of one person, or programs that only send requests to the Worker, can use up the free limits of the day for everybody. The free plan has no complete protection against that. Then work stops until 05:30, and nothing is charged. Delete such accounts in the dashboard.
- To remove a person, delete the account in the Supabase dashboard. **This also deletes the projects that the person owns**, so make a backup first.
- `account:create` and `account:link` still work when no e-mail arrives. The server key is typed for each of these two.

**Order:** Brevo account and sender, Brevo key into Supabase, test e-mail to two outside addresses, site with Turnstile, bot check on in Supabase, sign-up on, one complete registration and reset.

## 5. Backups

`backup` saves all tables, the sign-in accounts and the document of each workspace in one file. The file is encrypted with a passphrase (AES-256-GCM), written into two folders and read back. The weekly task keeps the newest 7 files.

- **Documents without a new way in.** The Worker gets no export route and no master key. A normal account, for example "Backup", is a member with the role **Viewer** and reads each room like a browser. Its access follows the same rules as everybody's.
- **People must agree to it.** The owner of each project gives the join code to the owner of the backups, and then sets the role to Viewer. Tell everybody that this account can read their files. A project without it is **not saved completely**: the command names it, fails, and deletes no older backup.
- **Accepted limitation since registration is public:** the backup holds the accounts, projects, members and AI history of everybody, but the shared text only of projects where the backup account is a member. Strangers will not add it. If their room is lost, only the files on the computers of its people remain. As soon as such a project exists, `backup` ends with a warning that names it, and no longer deletes old files by itself. The file is still written with everything else, and ends with `.incomplete-backup`.
- **Server key:** the bot check stops programs that sign in with a password. In production, the backup therefore also needs a server key. Make one for backups only, so that it can be revoked alone.
- **Automatic, registered on 2026-12-27:** the Windows task `Co-Vibe weekly backup` makes one backup each week, on Sunday at 06:00 Indian time. It looks each day at 06:00 and five minutes after sign-in, and does nothing if the backup of this week is already good. So a missed or failed one is made up for. It runs only while the owner is signed in to Windows, because only this user can open the saved secrets. In the worst case, a week of changes is lost.
- **Each run** makes the backup, restores it into a throwaway database, compares the copies, and only then deletes files beyond the newest 7. If something is wrong, it shows a Windows message, writes `CO-VIBE BACKUP FAILED.txt` on the desktop and deletes nothing. If the computer stays off, nothing can report it. The script is on the computer of the owner, `weekly.ps1` next to the launch helper, and not in this repository.
- **Projects without the backup account** are named in the log and are not a failure of the weekly run. If the text of a project that an earlier backup held can no longer be read, that is a failure.
- **A second copy outside this laptop.** The owner chose a private GitHub repository, `co-vibe-backups`, on 2026-12-27. The weekly run uploads the encrypted files there with Git, asks GitHub for the result and compares each file. It uploads nothing if it cannot confirm that the repository is private. Its newest version holds 7 files, but the history also keeps older encrypted ones. Nobody else gets access to it, and the GitHub account needs two-step sign-in. If the laptop is lost, the file can be opened only with the passphrase.
- **The backup account stays restricted.** If it could write in a project, the command names the project and fails until the role is Viewer again.
- **Secrets:** `weekly.ps1 save` asks for them once, hidden. Windows encrypts them for this user. A program that runs as this user could still read them. The passphrase also belongs into a password manager, because **without it no backup can be opened**.
- **Proof:** `backup:verify` restores the file into a throwaway database on this computer and opens each document. The weekly run does it. Also run it after each change of the database.

**Development before the pause:** `backup` with `-Target development` saves only the database, because development has no hosted rooms. `backup:verify` restores it into a throwaway database. Its paused project can also be restored by Supabase for a year.

**Restore after a loss**, with the site closed to everybody else:

1. Create an empty project, and apply the same migrations. The file names the commit that knows them.
2. `restore:database`. It works only on empty tables, in one step, and compares each table.
3. Deploy the Worker, set the backup account to **Editor** in each project, and run `restore:documents`. It fills only empty rooms, and compares each document.
4. Set it back to Viewer, and let people in. They keep their passwords, but must sign in again.

If only a room was lost, step 3 is enough. Nobody may open the workspace before, because a room that has text is never overwritten.

## 6. What is built, and what waits for approval

| Part                                                                                          | State                                                                                                                                                                                                                                                   |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Backup, check and restore, accounts, usage (`scripts/operate.ts`)                             | Built, tested locally. Works for staging and production, with separate settings. A backup of one environment is never restored into another                                                                                                             |
| Strict health check: production also needs `EXPECTED_SUPABASE_REF` and `ALLOWED_ORIGINS`      | Built, tested locally. Not deployed. Before, a wrong database or a missing site address would not have been noticed                                                                                                                                     |
| `config/production.manifest.json` and its rules                                               | Built. It shares only the Cloudflare account and the region with staging. SQLite only                                                                                                                                                                   |
| `apps/api/wrangler.production.toml`                                                           | Built, compared with the manifest. `wrangler.toml` is now for local work only. The other name of the Worker stops a deployment of that file from replacing production                                                                                   |
| `pnpm production:…`: check, plan and carry out migrations, Worker and site, start the runtime | Built, tested locally. They use the code and guards of staging. No commands for tests, load or cleanup                                                                                                                                                  |
| **Lock**                                                                                      | **Removed on 2026-12-26** with the owner's approval: `changesApproved` is `true`. Each command still compares the real target, shows it and asks for the typed name. Each step still needs its own approval. Set it to `false` to lock production again |
| Registration: 12 characters, bot check, clear messages for limits and used links              | Built, tested locally, also in a browser with the public test keys of Turnstile. Brevo delivers, but one of two test e-mails was in spam                                                                                                                |
| Task in the Task Scheduler                                                                    | Registered on 2026-12-27. The same script, started by the owner, made the first real backup: 18 rows and 1 document, restored, compared and uploaded. The first full run by the scheduler itself passed on the same day at 06:00                        |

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

| Step | Who           | Action                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Go on only if                                                             | Way back                                                 |
| ---- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | -------------------------------------------------------- |
| 1    | Owner, Claude | **Done on 2026-12-26, read-only.** Cloudflare has only the Worker and the site of staging, and one kind of room, with SQLite. Supabase has only development and staging, both active. Both accounts are on the free plan without a card                                                                                                                                                                                                                                                                                                                                                                           | Passed. The usage fits five people                                        | Nothing changed                                          |
| 2    | Owner         | **Development: done on 2026-12-26.** Its backup of 26 rows was restored into a throwaway database and checked, and a copy is outside this laptop. Still open: `usage` with a real token. No backup of staging was made                                                                                                                                                                                                                                                                                                                                                                                            | The checks pass, and the file is visible in the cloud from another device | Nothing changed                                          |
| 3    | Owner         | Development was **paused on 2026-12-26** with the owner's approval. Supabase can resume it until 30 January 2028. A first production project was created in Ireland by mistake, was empty, and was deleted with approval. **`co-vibe-production` in Mumbai exists since 2026-12-26**, on the free plan and empty. Still open: the settings of section 4                                                                                                                                                                                                                                                           | The billing pages show Free and no card                                   | Delete the empty project, restore development            |
| 4    | Claude        | Parts of section 6 written, in PR #3. **Done on 2026-12-26:** the owner approved the removal of the lock and the merge. `main` is `6233cab`, CI passed on it                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Review, green CI on the exact commit                                      | Close the pull request                                   |
| 5    | Owner         | **Done on 2026-12-26.** Type new secrets into hidden prompts. **Reuse nothing** from development or staging                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | The three names exist on the Worker                                       | Replace them                                             |
| 6    | Owner         | **Done on 2026-12-26** by the owner: migrations 001 to 012 on the empty project. The final check passed, and seven tables refused a visitor without sign-in. Since 2026-12-27 the database refuses an unencrypted connection                                                                                                                                                                                                                                                                                                                                                                                      | Ledger and final check are correct                                        | Delete the empty project                                 |
| 7    | Owner, Claude | **Done on 2026-12-26:** the empty Pages project `co-vibe-web` with the address `co-vibe-web.pages.dev` and the branch `main`, this address and `/reset-password` in Supabase, the Turnstile widget with its key in Supabase, and the Worker with `6233cab`, version `192fd212`. `/health` is `ok`, requests without or with a forged sign-in get 401, only the production site is an allowed origin, and the rooms use SQLite. The site runs the same commit: all 16 published files equal the build, and it opens without an error. A browser that is controlled by a program is asked to prove that it is human | `/health` is `ok` with the commit, and a request without sign-in gets 401 | Remove both. No user exists yet                          |
| 8    | Owner, Claude | **Done on 2026-12-27** with two accounts: joining, both texts visible and still there after a reload. The AI was not used on production                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Every line passes                                                         | Invite nobody                                            |
| 9    | Owner         | **Sign-up is open since 2026-12-27.** The first backup, 18 rows and 1 document, was restored and checked, and the owner copied it off the laptop. The first run of the weekly script passed on the same day. Still open: `usage` with a real token                                                                                                                                                                                                                                                                                                                                                                | One complete backup was checked                                           | [Return to the version before](staging/gate-9-report.md) |

**Short check (step 8):**

- A new person registers with an address outside the team, gets the e-mail, confirms it, signs in and signs out.
- Before the confirmation, signing in is refused. A password with 11 characters and a request without the bot check are refused by Supabase, not only by the site.
- A reset e-mail arrives. Its link sets a password once, and a second use fails.
- Two people edit one file from two networks, and the text is there after a reload.
- A removed member cannot edit any more.
- The AI asks before a command, and the command runs once after an approval.
- Each person's requests reach only their own runtime.
- A backup of this data is complete. Before anybody is invited, empty the tables again with the owner's approval, restore the backup there, and sign in with the same passwords.

## 8. Go or no-go

**Go** needs all of these:

- [ ] The decisions in section 2 are made, and no older Worker with rooms exists.
- [x] CI is green on the exact commit, and the waiting parts are reviewed and merged.
- [x] Production shares no database, key or address with staging, and no account has a card.
- [x] E-mails reached Gmail and Outlook, one of them in spam, the bot check is on, and the owner decided about the rooms of strangers (section 5).
- [ ] The short check passed, with the restored backup.
- [ ] The newest backup is visible on GitHub from another device.
- [ ] The passphrase is in a password manager, and the test keys of staging are revoked. **Open:** two Supabase keys of staging, `staging_worker` and `staging_tests`. The staging Worker first needs another key. On 2026-12-29 the owner decided to keep `staging_tests` for later tests. It opens only the staging project. The owner keeps the Cloudflare token `production-launch` for later deployments (decision of 2026-12-27).
- [ ] The people know the limits, the backup account, and what Gemini Free means for their code.
- [ ] Somebody runs `usage` each day of the first two weeks.

**No-go** at once: data of one project is visible in another, a removed member can still edit, a command of the AI runs without an approval, or saved text is lost.

**If a free limit is reached often:** fewer people, or the owner decides about a paid plan. Nothing switches by itself.

## 9. Known limits at the launch

- No restore into a hosted database and no restore into a hosted room was tested yet. Both were tested locally.
- The backup reads the database first and the rooms after it, so a file can hold text that is some seconds newer than the tables.
- **Not in a backup: the shared text of projects that did not add the backup account** (section 5). Also not: files on people's own computers, Worker secrets, and the settings of Supabase.
- [BUG-052](bugs.md#bug-052--the-site-shows-a-connected-runtime-after-its-pairing-has-ended) and [BUG-053](bugs.md#bug-053--a-cancelled-command-is-saved-as-failed) are open. Both are small.
- Not tested: a real outage of the hosted database, a runtime on Linux connected to a hosted Worker, unsupported Docker setups, and macOS. Start with Windows. Each person needs Node, Docker and this repository, because the runtime has no installer.
- The GitHub connection stays off. It needs its own OAuth app and was not part of the staging tests.
- Ownership transfer, leaving a project and invitations by e-mail come later.

## 10. Final status of the launch phase

State of 2026-12-27. No new features are planned in this phase.

| Part       | State                                                                                                                                                         |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Production | Public beta. The Worker runs `a949efd`, the site `5667581`. All services are on free plans                                                                    |
| Staging    | Runs `f8caa8c`. It lacks the later changes, among them the daily limits and the fix for BUG-056                                                               |
| Backups    | Weekly, encrypted, restored as a test, and kept in a private GitHub repository. The first automatic run passed on 2026-12-27 at 06:00: 18 rows and 1 document |

**Known bugs:**

- **[BUG-052](bugs.md#bug-052--the-site-shows-a-connected-runtime-after-its-pairing-has-ended), open:** the site can show a connected runtime after its pairing has ended. Pair again.
- **[BUG-053](bugs.md#bug-053--a-cancelled-command-is-saved-as-failed), open:** a cancelled command is saved as `failed`. Cancellation, audit rows and replay protection work.
- **[BUG-056](bugs.md#bug-056--a-forgotten-tab-asks-its-room-all-night), fixed:** the fix is in production, but it was tested only locally.

- **[BUG-057](bugs.md#bug-057--the-message-that-a-file-cannot-be-edited-is-hidden-on-the-first-line), fixed and published:** on line 1, the message that a file cannot be edited was hidden behind the bars.

**Known limitations**, besides those in section 9:

- A backup is made once a week, so up to a week of changes can be lost, or more if the computer stays off. The free Supabase plan has no backups of its own.
- The free limits are shared by everybody, and by staging. The projects of one owner can save 15,000 rows a day together. This limit and its warning were never seen on production.
- The AI was tested on staging, not on production.
- Confirmation e-mails can land in spam.
- The dependency audit of 2026-12-26 showed 0 critical, 0 high, 7 moderate and 2 low findings.

**Still open for the owner:**

- Another Supabase key for the staging Worker. After that, delete `staging_worker`, `staging_tests` and the Cloudflare token `co-vibe-staging-deploy`.
- `usage` with a real token, and a look at the free limits in the first two weeks.
