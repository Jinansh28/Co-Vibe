# Gate 9 report: rollback and return

**Result:** passed on 2026-12-26, with one limit: no connection was cut, so reconnecting after a sudden loss was not shown. Staging went back to `b2d1eaf` and then returned to `13e1d90` while two people typed. No text was lost. Production stays **NO-GO**.

## Setup

- **People:** two real test accounts in two isolated browsers on **one** Windows computer. One entered Cloudflare in Marseille, the other in Delhi. This does not replace two computers.
- **Document:** a shared file below 120,000 bytes. One person typed numbered lines at its start, the other at its end.
- **Changes:** the owner ran both commands, entered the token and typed the names. The database was not changed.

## What happened (UTC)

| Time     | Event                                                                                   |
| -------- | --------------------------------------------------------------------------------------- |
| 06:28:42 | Both people type                                                                        |
| 06:34:25 | The Worker answers with `b2d1eaf`. The site had gone back before it                     |
| 06:38:43 | The Worker answers with `13e1d90` again. It uses the same room storage as before        |
| 06:40:25 | Both people reload the page and join again without help. The runtime is still paired    |
| 06:41:30 | The site is `13e1d90` again. Health is `ok`, and requests without a sign-in are refused |

## Results

| Check                                      | Result                                                           |
| ------------------------------------------ | ---------------------------------------------------------------- |
| Lines typed                                | 126, of them 72 while the Worker answered with the older version |
| Missing, doubled or cut lines, both people | 0, before and after the reload                                   |
| Both texts are identical                   | Yes                                                              |
| A viewer types                             | Nothing arrived, also not later                                  |
| The same person becomes an editor again    | Could write again                                                |

## What this does not show

- **Neither connection was cut** when the Worker changed. So it is not known whether the open room itself changed its version at once, and reconnecting after a sudden loss was not seen here. It was checked separately afterwards, see [gate 7](gate-7-report.md#without-network-2026-12-26).
- The older version is close to the candidate. A return from a much older one was not tried.
