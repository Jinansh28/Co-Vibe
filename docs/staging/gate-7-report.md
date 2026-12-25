# Gate 7 report: two people on staging, one computer

**Result:** partly passed on 2026-12-25 and 2026-12-26. Every check that one computer can cover was tried, except those listed as open. **Gate 7 is not complete**, because two computers on two networks and a Linux computer are still missing. Production stays **NO-GO**.

## Setup

- **Staging:** Worker and site of `b2d1eaf`, published by the owner on 2026-12-25. Database with migrations 001 to 012.
- **People:** two real accounts in two isolated browser sessions on **one** Windows computer. This does not replace two computers.
- **Runtime:** `b2d1eaf` on 2026-12-25. From 2026-12-26 on, `13e1d90` with the same Worker. The runtime differs only in the messages of [BUG-051](../bugs.md#bug-051--the-site-does-not-say-why-files-access-or-agent-commands-are-missing).
- **AI:** 22 of at most 45 Gemini requests, with `gemini-3.5-flash-lite`.

## Results

The numbers are those of the [plan](gate-7-to-10-plan.md#gate-7-two-people-two-computers).

| Row  | Item     | Result                                                                                                                                                                                                                                                            |
| ---- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | BUG-036  | **Partly.** Both headers are sent. The local page with a frame was not opened                                                                                                                                                                                     |
| 2    | BUG-029  | **Passed.** 142,999 bytes were identical for both, and complete after 125 seconds without anybody in the room                                                                                                                                                     |
| 3    | BUG-038  | Open                                                                                                                                                                                                                                                              |
| 4    | BUG-026  | **Passed, functions only.** A changed role and a removal worked at once. The old join code was refused, the new one worked, and an outsider was refused everywhere. The speed is gate 8                                                                           |
| 5    | BUG-026  | **Open.** Needs two computers on two networks                                                                                                                                                                                                                     |
| 6    | TASK-061 | **Partly.** With only B's runtime connected, A got `RUNTIME_OFFLINE` 12 of 12 times, and B got the right answer 12 of 12 times. A reload in the middle of the same request was not tested                                                                         |
| 7    | BUG-040  | Open. Turning the network off would also have ended this session                                                                                                                                                                                                  |
| 8    | BUG-041  | **Passed.** Stopping a program in the terminal also ended its two children                                                                                                                                                                                        |
| 9    | BUG-044  | **Passed.** With a paused sandbox, the terminal said "It may still be running". That was true                                                                                                                                                                     |
| 10   | BUG-043  | **Open.** Needs a Linux computer                                                                                                                                                                                                                                  |
| 11   | BUG-037  | **Passed.** After a reload, both saw the same history and the same end state                                                                                                                                                                                      |
| 12   | BUG-048  | **Passed.** A run at its step limit said so. No run claimed success without an answer or a tool                                                                                                                                                                   |
| 13   | BUG-042  | **Passed.** The model called the command tool with `npm run __proto__`. No question appeared, and nothing ran                                                                                                                                                     |
| 14   | BUG-044  | **Passed.** A program without an end was saved as `stopped` after 60 seconds, and its container was removed                                                                                                                                                       |
| 15   | TASK-062 | **Mostly passed**, see below                                                                                                                                                                                                                                      |
| 16   | BUG-039  | **Passed on Windows.** From the terminal, a program tried to change `.git/config`, to add a hook, to replace `.git` and to lock the index. All four were refused, because `.git` is read-only there. No marker file appeared, and Git in Co-Vibe answered rightly |
| 17   | BUG-049  | **Passed.** Both opened a new project for the first time, 19 ms apart. They were in one workspace, saw each other, and typed at the same time with identical text. It took more than 5 seconds until they were shown as connected                                 |
| 18   | BUG-050  | **Passed.** A person without a runtime opened a shared file, and both saw each other's text                                                                                                                                                                       |
| None | AI       | **Passed.** The AI proposed a change, the review showed the right difference, accepting it changed the file, and the other person saw it live                                                                                                                     |

### Approval checks for TASK-062

| Check                                 | Result                                                                                                                                                          |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. A command waits                    | Passed                                                                                                                                                          |
| 2. Deny, and an expired question      | Deny passed. The expired question is open: it takes 30 minutes                                                                                                  |
| 3. Approve runs it once               | Passed. A second approval did not run it again                                                                                                                  |
| 4. A later change of the file         | Passed. The approved copy ran                                                                                                                                   |
| 5. Nobody else can decide             | Passed for the second member (403). Another computer of the same person is open                                                                                 |
| 6. The editor role is lost            | Passed. The approval got 403, and no container started                                                                                                          |
| 7. Cancelling                         | Passed for the sandbox, which was gone after 2.6 seconds, and for the task. The command itself was saved as `failed`, see BUG-053. The audit rows were not read |
| 8. The runtime stops during a command | Passed. After the restart, opening the task saved `unknown` and removed the container. The command was not repeated                                             |
| 9. An older runtime                   | Open                                                                                                                                                            |

## Found here

- [BUG-051](../bugs.md#bug-051--the-site-does-not-say-why-files-access-or-agent-commands-are-missing): fixed in `095d2b1`, not published.
- [BUG-052](../bugs.md#bug-052--the-site-shows-a-connected-runtime-after-its-pairing-has-ended) and [BUG-053](../bugs.md#bug-053--a-cancelled-command-is-saved-as-failed): small, open, no release blockers.

## Gate 8 so far

The [probe](load-test-design.md) ran once with `b2d1eaf`: 12,030 edits, none lost, nobody disconnected, but too slow for the target. `13e1d90` creates new rooms near the database. Whether that is enough is **not known** before it is published and measured. The plans `five` and `twenty` have not run.

The confirmation of the probe was typed by the assistant's script, on the owner's instruction, after it had checked the shown target.

## Still needed

1. The owner publishes `13e1d90` to staging. The token and the names are typed by the owner.
2. Gate 8 with that version: a new measurement, then 5 and 20 people.
3. Rows 5, 7 and 10, and the parts marked as open.
4. Gate 9. It rolls the staging Worker back and forward, so it needs the owner's token too.
5. Gate 10. The two test accounts and three test projects stay until then.
