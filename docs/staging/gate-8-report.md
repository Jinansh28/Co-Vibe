# Gate 8 report: BUG-026 under load

**Result:** passed on 2026-12-26. In each of the six deciding runs, p95 of the permission wait was below 300 ms, with 5 and with 20 people. No edit was lost and nobody was disconnected. The two checks of BUG-026 that were open then are settled since, see [gate 7](gate-7-report.md). Production stays **NO-GO**.

## Setup

- **Staging:** Worker and site of `13e1d90`, published by the owner on 2026-12-26 and compared from outside. The way back is `b2d1eaf`.
- **Test:** `staging:load` of the same commit, unchanged. The owner entered the key and typed the confirmation.
- **People:** simulated connections from one computer in India, each with its own disposable account. Every run used a new room.

## Results

"At most" is the p95 of the first delivery without the fastest network, see the [design](load-test-design.md#12-what-is-built). The real wait can only be shorter.

| Plan   | Run | Permission wait, p95 | Delivery, p95 | Fastest network | Edits saved      |
| ------ | --- | -------------------- | ------------- | --------------- | ---------------- |
| five   | 1   | at most 176.6 ms     | 276.6 ms      | 100 ms          | 9,030 of 9,030   |
| five   | 2   | at most 210.3 ms     | 308.3 ms      | 98 ms           | 9,030 of 9,030   |
| five   | 3   | at most 180.1 ms     | 269.1 ms      | 89 ms           | 9,030 of 9,030   |
| twenty | 1   | at most 193.3 ms     | 287.3 ms      | 94 ms           | 36,030 of 36,030 |
| twenty | 2   | at most 199.3 ms     | 298.3 ms      | 99 ms           | 36,030 of 36,030 |
| twenty | 3   | at most 204.5 ms     | 292.5 ms      | 88 ms           | 36,030 of 36,030 |

All test accounts of these runs were removed. The computer stayed below 65 C.

## The first attempt did not pass

`five` ran once before, and was `not_conclusive`: at most 207, 359.6 and 516.2 ms, with a fastest network of 268 to 334 ms. All 27,090 edits arrived and were saved.

The internet provider of this computer sends `*.workers.dev` to Cloudflare in **Marseille**, but `*.pages.dev` to Delhi. The test can only subtract the fastest trip, so a slow and changing route counts as waiting. For the runs above, the test connected to the address of the staging site instead. The hostname, the certificate check, the Worker, the test and its limit were the same. The cause of the rise from run to run was not measured separately.

**For real users:** the permission check is fast enough, but the route still counts for them. Through Marseille, an edit needed 420 to 730 ms (median) to reach another person, and 220 to 250 ms through Delhi. An own domain for the API may help. That was not tested.

## Still needed for BUG-026

1. Two people on two computers in different networks.
2. An outage of the database gives a retry, not a denial. This is tested locally only, because it would stop staging for everyone. The owner accepted that on 2026-12-26.
