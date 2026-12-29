# Production release, 2026-12-29

**Result: released, and all 11 smoke tests passed.** Production runs `72d9a9f`, the Worker and the site. No rollback was needed.

|          | Before                            | Now                                                                                 |
| -------- | --------------------------------- | ----------------------------------------------------------------------------------- |
| Worker   | `a949efd`                         | `72d9a9f`, version `fbe3c9ca-05f9-435e-9f3d-8e1c8011c62c`, since 13:14:40 UTC       |
| Site     | `5667581`                         | `72d9a9f`                                                                           |
| Database | No migration in this release      | Unchanged                                                                           |
| Settings | Logs kept the query of an address | The query is left out (`redact_query_string`)                                       |
| Way back | -                                 | `a949efd` for both parts, with the older runtime. Practised on staging the same day |

The owner approved exactly this commit after CI had passed on `main` ([run](https://github.com/Jinansh28/Co-Vibe/actions/runs/52521773035)). Its code is the same as `d13484f`, which was [tested on staging](staging/final-check-report.md). The backup was about 16 hours old, restored and compared.

## Smoke tests in production

By the owner with two accounts, on Windows with Brave. "Record" means that logs or files confirm the result.

| #   | Check                             | Result | Evidence                                                                                                   |
| --- | --------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------- |
| 1   | Health and version                | Passed | Record: `ok` on `72d9a9f`. The files of the first page and the editor view are those of the approved build |
| 2   | Sign in and out                   | Passed | Owner                                                                                                      |
| 3   | Project from before the update    | Passed | Owner: files and shared text complete                                                                      |
| 4   | New project, second person joins  | Passed | Owner                                                                                                      |
| 5   | Runtime stays connected           | Passed | Owner. At first, the browser had to allow access to the local network for this site                        |
| 6   | Two people type at the same time  | Passed | Owner: nothing missing or doubled after a reload                                                           |
| 7   | Run a program and stop it         | Passed | Record: ended after 9 seconds by Stop. Another run ended at the limit of 60 seconds                        |
| 8   | The agent asks before it runs     | Passed | Record: refused, and no sandbox started. Approved, and the command ran once, exit code 0                   |
| 9   | Git panel                         | Passed | Record: a repository with new files. The site has no button to commit, see below                           |
| 10  | Remove a person with an open page | Passed | Owner. Record: the runtime that this person had paired was cut off too                                     |
| 11  | No sign-in token in the logs      | Passed | Record: no entry since the update contains one, although rooms were opened                                 |

Test 8 used Gemini, because the model of the local setup was not installed and the computer had too little memory for one. An accepted new file was gone one minute later. Only the delete function of the site can do that, but the owner did not confirm it.

## Watching, 13:15 to 15:54 UTC

- **Errors:** 17, all from the Git status while no runtime was connected or the project had no repository. No crash. None after 15:31 UTC.
- **Access:** eight requests without a valid sign-in were all refused with 401.
- **Speed:** `/health` took 1.9 seconds on average from the computer of the owner. The connection reached Cloudflare through Paris, and a page of Cloudflare without code of Co-Vibe took up to 3 seconds too. The time that edits need was not measured in production.
- **Not looked at:** the error and usage pages of Supabase, and the looks after 24 hours.

## Known and accepted

- **Performance:** the owner accepted the load test of `fbfd77e`, three of three runs, for this release. The repetition with `d13484f` was stopped by heat after one passed and one invalid run. Short delays of up to about two seconds can return.
- **Ten fixes without a direct check on staging:** BUG-064, 067, 070, 072, 076, 079, 080 and 084 were tested on a computer and in CI only. BUG-074 and BUG-077 have only a component or unit test.
- **Open, both S4:** [BUG-100](bugs.md), a removed person reads that the file is not shared. [BUG-102](bugs.md), a failed sign-out sounds as if the person were still signed in.
- **Not tried:** the new runtime with the older Worker, macOS and Linux as the computer of a user, and a real outage of the database.

## Found during the release, not changed

1. In a new project, the agent can write files but cannot run commands until the project has a Git repository with one commit. The site explains it, but cannot create either of them.
2. The site shows the Git status only. Committing exists in the API, without a button.
3. If the browser blocks access to the local network, the site says only that it cannot reach the runtime. It does not name the permission.

These are ideas for a later version. The older version behaved the same.

## Everybody with a local runtime

Update it and restart it, then pair again. Several fixes are in the runtime, so the older one still has these bugs.
