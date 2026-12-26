# Gate 7 report: two people on staging

**Result: passed**, 2026-12-26. Two people on two computers in two networks worked in one room, and the other checks passed on one computer. Row 10 was accepted with the Linux results of CI. Production stays **NO-GO**, because [gate 10](gate-7-to-10-plan.md#gate-10-clean-up-and-report) and the owner's decision are still due.

## Setup

- **Staging:** Worker and site of `b2d1eaf`, published by the owner on 2026-12-25. Database with migrations 001 to 012.
- **People:** two real accounts in two isolated browser sessions on **one** Windows computer. Only row 5 used two computers.
- **Runtime:** `b2d1eaf` on 2026-12-25. From 2026-12-26 on, `13e1d90` with the same Worker. The last checks, named below, ran with `f8caa8c` everywhere. The runtime of `13e1d90` differs only in the messages of [BUG-051](../bugs.md#bug-051--the-site-does-not-say-why-files-access-or-agent-commands-are-missing).
- **AI:** 24 of at most 45 Gemini requests, with `gemini-3.5-flash-lite`.

## Results

The numbers are those of the [plan](gate-7-to-10-plan.md#gate-7-two-people-two-computers).

| Row  | Item     | Result                                                                                                                                                                                                                                                                                                                                         |
| ---- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | BUG-036  | **Passed.** Both headers are sent. A local page that shows the site in a frame stayed empty, and the browser named `frame-ancestors 'none'` as the reason                                                                                                                                                                                      |
| 2    | BUG-029  | **Passed.** 142,999 bytes were identical for both, and complete after 125 seconds without anybody in the room                                                                                                                                                                                                                                  |
| 3    | BUG-038  | **Passed** with `f8caa8c`. The room answered three ways of closing in at most 382 ms, each time with the expected code                                                                                                                                                                                                                         |
| 4    | BUG-026  | **Passed, functions only.** A changed role and a removal worked at once. The old join code was refused, the new one worked, and an outsider was refused everywhere. The speed is gate 8                                                                                                                                                        |
| 5    | BUG-026  | **Passed** with `f8caa8c`. The owner used two computers in two different networks: both people were in one room, saw each other's edits, and had the same text after a reload. The networks and the reload are the owner's statement. A screenshot shows both people and the text                                                              |
| 6    | TASK-061 | **Passed, on one computer.** With only B's runtime connected, A got `RUNTIME_OFFLINE` 12 of 12 times, and B got the right answer 12 of 12 times. With `f8caa8c` and only A's runtime connected, five reloads each cut off a Git request of A. A then got the answer of A's own computer 5 of 5 times, and B got `RUNTIME_OFFLINE` 7 of 7 times |
| 7    | BUG-040  | **Passed**, see below. The network was cut for the programs only. With `f8caa8c`, a removed member's runtime says why it stops                                                                                                                                                                                                                 |
| 8    | BUG-041  | **Passed.** Stopping a program in the terminal also ended its two children                                                                                                                                                                                                                                                                     |
| 9    | BUG-044  | **Passed.** With a paused sandbox, the terminal said "It may still be running". That was true                                                                                                                                                                                                                                                  |
| 10   | BUG-043  | **Accepted with the Linux results of CI**, by the owner on 2026-12-26. They show the rights of files with real Docker on Ubuntu. Not verified: a runtime on a real Linux computer connected to staging, and Docker setups that are not supported                                                                                               |
| 11   | BUG-037  | **Passed.** After a reload, both saw the same history and the same end state                                                                                                                                                                                                                                                                   |
| 12   | BUG-048  | **Passed.** A run at its step limit said so. No run claimed success without an answer or a tool                                                                                                                                                                                                                                                |
| 13   | BUG-042  | **Passed.** The model called the command tool with `npm run __proto__`. No question appeared, and nothing ran                                                                                                                                                                                                                                  |
| 14   | BUG-044  | **Passed.** A program without an end was saved as `stopped` after 60 seconds, and its container was removed                                                                                                                                                                                                                                    |
| 15   | TASK-062 | **Passed**, see below                                                                                                                                                                                                                                                                                                                          |
| 16   | BUG-039  | **Passed on Windows.** From the terminal, a program tried to change `.git/config`, to add a hook, to replace `.git` and to lock the index. All four were refused, because `.git` is read-only there. No marker file appeared, and Git in Co-Vibe answered rightly                                                                              |
| 17   | BUG-049  | **Passed.** Both opened a new project for the first time, 19 ms apart. They were in one workspace, saw each other, and typed at the same time with identical text. It took more than 5 seconds until they were shown as connected                                                                                                              |
| 18   | BUG-050  | **Passed.** A person without a runtime opened a shared file, and both saw each other's text                                                                                                                                                                                                                                                    |
| None | AI       | **Passed.** The AI proposed a change, the review showed the right difference, accepting it changed the file, and the other person saw it live                                                                                                                                                                                                  |

### Approval checks for TASK-062

| Check                                 | Result                                                                                                                                                                                                                       |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. A command waits                    | Passed                                                                                                                                                                                                                       |
| 2. Deny, and an expired question      | Passed. A question without an answer expired after 30 minutes. A late approval and a start both got 409                                                                                                                      |
| 3. Approve runs it once               | Passed. A second approval did not run it again                                                                                                                                                                               |
| 4. A later change of the file         | Passed. The approved copy ran                                                                                                                                                                                                |
| 5. Nobody else can decide             | Passed. The second member got 403. Another runtime of the same person could not approve (401), and could not start or read the command (404)                                                                                 |
| 6. The editor role is lost            | Passed. The approval got 403, and no container started                                                                                                                                                                       |
| 7. Cancelling                         | Passed for the sandbox, which was gone after 2.6 seconds, and for the task. The command itself was saved as `failed`, see BUG-053. The audit log had one row for each step of a finished, a cancelled and an expired command |
| 8. The runtime stops during a command | Passed. After the restart, opening the task saved `unknown` and removed the container. The command was not repeated                                                                                                          |
| 9. An older runtime                   | Passed. It could not pair (426) or ask for a command (403), and was told to update                                                                                                                                           |

The last parts of checks 2, 5, 7 and 9 ran on 2026-12-26 with `f8caa8c`. Small scripts on the same computer took the place of the runtimes and asked the deployed Worker. They used neither the AI nor Docker. A runtime on a second real computer was not used.

The first attempt at the reload check of row 6 did not count: the page was reloaded before the request had left the browser. The check was corrected and repeated, without a change of the product.

### Without network, 2026-12-26

With the Worker, the site and the runtime of `13e1d90`. The network was cut for the test programs only, not for the whole computer. The last two rows ran later that day with `f8caa8c`.

| Check                                      | Result                                                                                                                                                           |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Both browsers and the runtime, two minutes | **Passed.** Both people typed one line while they were offline. 3.1 seconds after the network was back, both texts were equal and complete, without a click      |
| The runtime alone, two minutes             | **Passed.** The Worker said `RUNTIME_OFFLINE` all that time. The runtime answered again after 4.3 seconds, without a new pairing                                 |
| B is removed while B's runtime runs        | **Partly.** B got 403 after 0.9 seconds, and the runtime stayed disconnected, also after B came back. It gave no reason (BUG-055)                                |
| The same with `f8caa8c`                    | **Passed.** B got 403 after 0.9 seconds. After 8.8 seconds the runtime said that the access was revoked and what to do. It stayed disconnected after B came back |
| One person alone, 101 seconds              | **Passed.** No disconnection, and all 24 lines were there after a reload (BUG-054)                                                                               |

## Found here

- [BUG-051](../bugs.md#bug-051--the-site-does-not-say-why-files-access-or-agent-commands-are-missing): fixed in `095d2b1`, and passed on staging with `13e1d90`. All three reasons and the notice after a removal were seen.
- [BUG-052](../bugs.md#bug-052--the-site-shows-a-connected-runtime-after-its-pairing-has-ended) and [BUG-053](../bugs.md#bug-053--a-cancelled-command-is-saved-as-failed): small, open, no release blockers.
- [BUG-054](../bugs.md#bug-054--a-person-who-is-alone-in-a-room-is-reconnected-about-every-33-seconds): fixed, and passed on staging with `f8caa8c`.
- [BUG-055](../bugs.md#bug-055--the-runtime-of-a-removed-member-stops-without-saying-why): fixed, and passed on staging with `f8caa8c`.

One letter was missing in the shared file between two screenshots of the owner. The owner said that it was deleted by hand. In the code, no path was found that removes a single letter by itself.

## Still needed

Gate 10 deletes the test accounts and projects. Gates [8](gate-8-report.md) and [9](gate-9-report.md) passed.
