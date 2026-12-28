# Gate 9 report: rollback and return with `2ca7be2`

**Result:** passed on 2026-12-29 (local time), with one limit: neither connection was cut by the switches. Staging went back to `172490e` and returned to `2ca7be2` while two simulated people typed. No text was lost. Production stays **NO-GO** for this update.

## Setup

- **People:** a program played both, with two real test accounts in two separate browsers on **one** Windows computer. The owner asked for this. It does not replace two people on two computers, who did [gate 7](gate-7-and-9-checklist.md) on the same day.
- **Document:** a shared text file. A typed numbered lines at its end, B at its start.
- **Changes:** the owner ran both commands, entered the token and typed the name. Only the Worker changed. The site and the database stayed.
- **Attempts:** the program stopped several times before the drill, because of sign-in problems, the wrong second account, and a project without the shared file. Nothing was switched in those attempts.

## What happened (UTC, 2026-12-28)

| Time     | Event                                                                                      |
| -------- | ------------------------------------------------------------------------------------------ |
| 20:52:12 | Rehearsal passed: 12 lines, all there for both                                             |
| 20:54:14 | The Worker answers with `172490e`                                                          |
| 20:57:15 | The Worker answers with `2ca7be2` again. The older version answered once more, at 20:57:21 |
| 20:59:24 | Both reloaded the page and joined again without help                                       |
| 20:59:48 | The check of B's role is complete, and health is `ok` with `2ca7be2`                       |

## Results

| Check                                   | Result                                                           |
| --------------------------------------- | ---------------------------------------------------------------- |
| Lines typed                             | 120, of them 58 while the Worker answered with the older version |
| Missing or doubled lines, both people   | 0, before and after the reload                                   |
| Both texts are identical                | Yes                                                              |
| A viewer types                          | Nothing arrived, also not later                                  |
| The same person becomes an editor again | Could write again                                                |
| Worker version after the return         | `527bdac9-6f64-42a5-a826-3efeb1a07fe3`                           |

## What this does not show

- **Neither connection was cut** when the Worker changed. So it is not known whether the open room itself ran the older version. Reconnecting after a loss was checked in gate 7 (B7), by turning a network off for two minutes.
- The runtime was not part of the drill, and the site was not rolled back.
