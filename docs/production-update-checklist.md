# Checklist for the next production update

**Status:** used on 2026-12-29 for `72d9a9f`, see the [release report](production-release-2026-12-29.md). Update the versions below before the next use. Each publication needs the approval of the owner for the exact commit.

|                      | Now                                                         | After the update                             |
| -------------------- | ----------------------------------------------------------- | -------------------------------------------- |
| Worker               | `a949efd`                                                   | The approved merge commit on `main`          |
| Site                 | `5667581`                                                   | The same commit                              |
| Way back             | -                                                           | `a949efd` for the Worker and the site        |
| Database and storage | No migration in this update, so a rollback changes no data  | Read from the files between the two versions |
| Settings             | One new setting: the logs leave out the query of an address | No secret changes                            |

A rollback puts the site on `a949efd`, one step before `5667581`. In the app, only the position of the read-only message differs (BUG-057).

## 1. Before

1. CI has passed on `main` for this exact commit.
2. The [last checks on staging](staging/fix-verification-2026-12-27.md) have passed with the same product code: hosted tests, rollback to `a949efd` and back, and 20 people.
3. The last production backup is good and not older than two days. Otherwise, run the weekly backup again.
4. `update.ps1 check` says that production is healthy and runs `a949efd`.
5. The rollback folder is ready. It is built before the update, not when it is needed.
6. Tell the people who use the site. Open pages reconnect by themselves, but should be reloaded.

## 2. Update

1. `update.ps1 publish` builds the site first, so a failed build changes nothing.
2. The Worker is published after its typed name, then the site after its own.
3. Each person updates and restarts the local runtime, and pairs it again.

## 3. Smoke tests, about 15 minutes

Use two accounts of the owner and a new project. Do not use data of other people, and delete the project at the end.

| #   | Check                                                                                          | Expected                                                             |
| --- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| 1   | Open `/health` of the Worker                                                                   | `ok`, `production`, and the approved commit                          |
| 2   | Open the site in a private window, sign in, sign out                                           | Works, no error in the console                                       |
| 3   | Open a project that existed before the update                                                  | Its files and shared text are complete                               |
| 4   | Create a project, let the second account join it                                               | The code works once, the second person appears                       |
| 5   | Allow local network access for the site in the browser, pair the runtime and wait five minutes | It stays connected                                                   |
| 6   | Both type in one file, also at the same time                                                   | Both see all text at once. After a reload, nothing is missing        |
| 7   | Run a JavaScript file, then stop a long command before its limit of 60 seconds                 | Output appears, and the command ends                                 |
| 8   | In a project with one Git commit, tell the agent to run a command. Refuse it, then allow it    | Nothing runs without the approval. The change can be reviewed        |
| 9   | Open the Git panel of a project with a repository                                              | It shows whether there are changes. The site has no button to commit |
| 10  | Remove the second account while its page is open                                               | It loses access at once                                              |
| 11  | Search the new log entries of the Worker for `token=`                                          | None. Older entries are from before the update and expire soon       |

## 4. Watch

Look at the errors and the use of the free limits in the Cloudflare and Supabase pages after 15 minutes, 1 hour and 24 hours.

## 5. Roll back at once if

- `/health` is not `ok` for more than five minutes, and the providers report no outage.
- Text or files are missing, doubled or shown to the wrong person.
- Somebody without access can read or change something.
- An agent command runs without an approval.
- Most people cannot sign in, open a project or pair a runtime.
- More than 5 % of the requests end with a server error for ten minutes.

`update.ps1 rollback` publishes `a949efd` again. It also works while production is not healthy. Then repeat checks 1 to 6. Two things to expect after it: the bugs that this update fixes are back, and people keep the new runtime. From the code, it fits the older Worker, but this pair was not tried. If pairing fails, use the older runtime.

Slow text alone is no reason. Measure first: short delays of up to two seconds were also seen on staging, see the [load test](staging/gate-8b-report.md).
