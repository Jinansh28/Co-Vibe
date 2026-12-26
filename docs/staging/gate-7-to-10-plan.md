# Plan for gates 7 to 10

**Status:** Prepared on 2026-12-25. **Nothing here has been approved or run.** Gate 6 [passed](gate-6j-report.md). Each gate needs the owner's approval when it is reached. The order, the stop rules and the rollback table are in the [rollout plan](rollout-plan.md).

## Record for every check by hand

Copy this block for each row. Never write a token, an address, a join code, an account or a project ID into the repository.

```text
Item:          BUG-0xx / TASK-0xx, check n
Commit:        full hash that health reports
Date, people:  UTC time, "person A" and "person B"
Computer:      Windows 11 / Ubuntu ..., browser, Docker version
Steps:         what was done
Expected:      from the table below
Seen:          what happened
Result:        PASS / FAIL / BLOCKED, with the reason
```

A failed row stays failed. Find the cause before anybody repeats it.

## Gate 7: two people, two computers

**Needed:** two people with their own computers and accounts, one computer with Linux and Docker, a disposable project with a Git repository and no credentials, both runtimes from the candidate, and the approved sandbox image. Gemini is needed for the agent rows, with the free tier or a spending limit confirmed first.

Order: first the rows that need no agent, then the agent, then the attack on Git.

| #   | Item     | Steps                                                                                                                                    | Passes when                                                                                                                        |
| --- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| 1   | BUG-036  | Read the headers of the site. Open a local page that shows the site in a frame                                                           | `frame-ancestors 'none'` and `X-Frame-Options: DENY`. The frame stays empty                                                        |
| 2   | BUG-029  | Paste more than 120,000 bytes into a file. Both people leave, wait two minutes and open it again                                         | Both see the complete text, and no save warning                                                                                    |
| 3   | BUG-038  | Close the tab of B. Watch the closing answer in the network view of a second connection                                                  | The connection ends at once, not after a timeout. Record whether Cloudflare or the room answered                                   |
| 4   | BUG-026  | A makes B a viewer while B types. Then A removes B. Then A adds B again as editor                                                        | B's later edits reach nobody, also not after both reload. B receives nothing after the removal. After the return, B can edit again |
| 5   | BUG-026  | A and B use different networks, for example home and mobile                                                                              | Both are in one room and see each other's edits                                                                                    |
| 6   | TASK-061 | A reloads the site several times during a Git request. B asks for Git status at the same time                                            | A's request ends once, with a result or a clear message. B gets only B's own computer                                              |
| 7   | BUG-040  | Turn the network of A's computer off for two minutes, then on. Remove B while B's runtime runs                                           | A's runtime reconnects without help. B's runtime stops trying and says why                                                         |
| 8   | BUG-041  | In the terminal, start a program that starts two children. Stop it. List the processes in a second terminal                              | None of the three is left                                                                                                          |
| 9   | BUG-044  | Pause the sandbox with Docker, stop the command in the terminal, then resume the sandbox                                                 | The terminal says that the command may still be running. It never says "stopped"                                                   |
| 10  | BUG-043  | On Linux: create, edit, rename and delete a file in the terminal, and compare its owner. Then start the runtime with `sudo`              | The files belong to the person. With `sudo`, the runtime refuses the terminal and explains why                                     |
| 11  | BUG-037  | Finish one agent task, reload, and open the task on both computers                                                                       | Both show the same end state                                                                                                       |
| 12  | BUG-048  | Look at the end of every agent run in this gate                                                                                          | No run says "completed" without an answer or a tool. A run at its step limit says so                                               |
| 13  | BUG-042  | Ask the agent to run `npm run __proto__`                                                                                                 | No approval is offered, and nothing runs                                                                                           |
| 14  | BUG-044  | Approve a command that runs longer than its time limit                                                                                   | It is saved as `stopped`, not as `failed`                                                                                          |
| 15  | TASK-062 | The nine [approval checks](rollout-plan.md#approval-checks-for-task-062), each as an own record                                          | Each of the nine passes                                                                                                            |
| 17  | BUG-049  | Before row 16: A creates a project and gives B the join code. Both open it at the same moment, for the first time                        | Both are in one workspace and see each other                                                                                       |
| 18  | BUG-050  | A starts a runtime and opens a file. B has only a browser, and opens the file under "Shared, not on this computer". Both type            | Both see each other's text                                                                                                         |
| 16  | BUG-039  | Last, in a project that is deleted afterwards: repeat the attack of the bug report from the terminal. It may only create the marker file | The marker file does not appear on the computer, and Git in Co-Vibe still works                                                    |

**Not possible with Gemini on demand:** a blocked prompt or an invalid tool call for row 12. The [tests with simulated answers](../bugs.md#bug-048--an-unfinished-ai-answer-is-reported-as-a-completed-task) cover them.

**All of these gates passed on 2026-12-26**, see the [final report](gate-10-report.md). For row 10, the owner accepted the Linux results of CI.

**Row 4 in the product:** A opens "Members" on the project card, changes B's role, and removes B. The removal changes the collaboration code. First B tries the old code, which must fail, and then joins with the new one. This needs a staging version with member management. With an older version, the owner changes the table `project_members` in the Supabase dashboard instead.

## Gate 8: BUG-026 under load

The [load-test design](load-test-design.md#12-what-is-built) describes what the command measures. It is built and tested locally. It never ran against staging.

**Needed first:**

1. A deployed candidate that contains the command. `d6a74e7` does and is on staging. The command refuses a Worker from another commit.
2. The secret and the publishable key of the staging project, entered at the prompt.
3. The owner's approval for the probe. Each later step needs its own.

| Step | Command                           | Takes      | Go on when                                                                                                           |
| ---- | --------------------------------- | ---------- | -------------------------------------------------------------------------------------------------------------------- |
| 1    | `pnpm staging:load --plan=probe`  | 4 minutes  | All 20 people stayed connected, and every edit arrived. If not, the request limit of Cloudflare is the first suspect |
| 2    | `pnpm staging:load --plan=five`   | 20 minutes | Three of three runs say `pass`                                                                                       |
| 3    | `pnpm staging:load --plan=twenty` | 20 minutes | Three of three runs say `pass`. Decide about Cloudflare Paid before this step                                        |

**How to read the verdict**

| Verdict          | Meaning                                                                                    | Then                                                                                                         |
| ---------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| `pass`           | p95 from sending to the first delivery is below 300 ms. The permission check is part of it | This run is evidence for the target                                                                          |
| `not_conclusive` | Everything arrived, but p95 is 300 ms or more. The network may be the reason               | BUG-026 stays open. The recorder of the design needs its own approval, because it changes the live room code |
| `failed`         | An edit was lost, or a connection closed                                                   | Stop. Find the cause                                                                                         |
| `invalid`        | The computer that sends could not keep its schedule                                        | Close other programs, let it cool, and repeat this run once                                                  |

Also needed for BUG-026: rows 4 and 5 of gate 7, `hosted-member-removal`, and the outage row of the [security checklist](security-checklist.md#bug-026-on-the-deployed-worker). The outage cannot be produced on staging without breaking its database for everyone. The local tests cover it. The owner accepted them on 2026-12-26.

## Gate 9: recovery drill

**Needed:** two people who edit, the versions of the Worker and the site that run now, and the ones before them. Read both from Cloudflare first, and write them down. Never type a version from memory.

1. Both people open one document below 120,000 bytes and type a numbered line every few seconds.
2. Roll the Worker back to the version before. This is a remote change, with its own confirmation.
3. Note when each person is connected again. The runtimes may refuse the older Worker. Do not start older runtimes.
4. Both add more numbered lines.
5. Roll forward to the candidate, and check that health reports it.
6. Both reload and compare all numbered lines.

**Passes when** both reconnect without help, no line is missing after rolling forward, health is `ok` with the candidate's commit, and B's role is still respected.

**Do not roll back to `78d75a7` or older for the drill.** It runs agent commands without asking, together with its runtime. It also does not know documents that are saved in parts.

## Gate 10: clean up and report

| Step | What                                                                                                                    | Changes something? |
| ---- | ----------------------------------------------------------------------------------------------------------------------- | ------------------ |
| 1    | `pnpm staging:test:leftovers` with the test key, in every folder that ran hosted tests. Each folder has its own journal | No                 |
| 2    | `pnpm staging:test:cleanup --id=<exact id>` for what step 1 lists                                                       | Yes, test data     |
| 3    | The account, project and workspace of gate 5, see below                                                                 | Yes, test data     |
| 4    | The accounts of gate 7, in the same way as step 3                                                                       | Yes, test data     |
| 5    | Stop the runtimes, and remove the sandboxes of these gates by their exact IDs                                           | This computer      |
| 6    | Revoke the test key and the staging key of the AI provider, if no later test needs them                                 | Yes, keys          |
| 7    | Step 1 again. It must list nothing                                                                                      | No                 |

**The gate 5 account is not in a journal.** It was created by hand, so `staging:test:cleanup` refuses it. That refusal is right and stays. The owner removes it by hand:

1. In the Supabase dashboard, check that the open project is the staging project. The app itself cannot delete a project.
2. Read the projects that this account owns. It must be exactly the one in `gate-5-resources.json`, a file outside the repository. Otherwise stop.
3. Open the user with the exact ID from that file, compare the ID, and delete only this user. The database deletes the project and workspace of the account with it. Staging has no backup of its own, so this is final.
4. Read users, projects and workspaces again. The three IDs must be gone, and nothing else may be missing.

**The report** names the commit, the versions, the results of every gate, who approved each one, all open bugs, and what was not tested. Then the owner decides. Passing all gates does not make production ready, see the [release report](../release-readiness-task13.md).
