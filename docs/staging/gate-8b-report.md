# Gate 8 report: load test after BUG-093

**Result:** **not passed.** On 2026-12-28 with `ba8f260280730d8c23de5233544df13437c7dd75`, `five` passed in three of three runs, but `twenty` only in two of three. The worst run decides, so `twenty` is `not_conclusive` and gate 8 stays open. Production stays **NO-GO** for this update.

## Setup

- **Test:** `staging:load` of the same commit, unchanged. The owner entered the key and typed the confirmation.
- **People:** simulated connections from one computer in India, each with its own disposable account. Every run used a new room, and all three runs one owner.
- **Route:** the test entered Cloudflare in Delhi. The usual route of this computer to `*.workers.dev` goes through Marseille, see the [first report](gate-8-report.md#the-first-attempt-did-not-pass).

## Results

"At most" is the p95 of the first delivery without the fastest network, see the [design](load-test-design.md#12-what-is-built).

| Plan | Run | Permission wait, p95 | Delivery, p95 | Fastest network | Slowest 30 seconds, p95 | Edits saved    |
| ---- | --- | -------------------- | ------------- | --------------- | ----------------------- | -------------- |
| five | 1   | at most 186.9 ms     | 272.9 ms      | 86 ms           | 293.3 ms                | 9,030 of 9,030 |
| five | 2   | at most 170.9 ms     | 271.9 ms      | 101 ms          | 280.3 ms                | 9,030 of 9,030 |
| five | 3   | at most 192.8 ms     | 279.8 ms      | 87 ms           | 361.9 ms                | 9,030 of 9,030 |

- The slowest delivery to a first other person took 734.4 ms. No edit was lost.
- Nothing recorded was left over on staging. The computer stayed at or below 78 C.

## Twenty people

| Run | Verdict          | Permission wait, p95 | Delivery, p95 | p99      | Maximum    | Slowest 30 seconds, p95 | Edits saved      |
| --- | ---------------- | -------------------- | ------------- | -------- | ---------- | ----------------------- | ---------------- |
| 1   | `pass`           | at most 216.6 ms     | 304.6 ms      | 727.8 ms | 1,418.9 ms | 1,140.2 ms              | 36,030 of 36,030 |
| 2   | `not_conclusive` | at most 381.7 ms     | 481.7 ms      | 936.6 ms | 1,751.8 ms | 1,203.2 ms              | 36,030 of 36,030 |
| 3   | `pass`           | at most 212.3 ms     | 304.3 ms      | 552.3 ms | 1,539.5 ms | 822.2 ms                | 36,030 of 36,030 |

No edit was lost and nobody was disconnected. Nothing recorded was left over. The computer stayed at or below 68 C.

### Compared with 2026-12-26

| Measure                            | 2026-12-26, `13e1d90` | 2026-12-28, `ba8f260` |
| ---------------------------------- | --------------------- | --------------------- |
| Delivery under load, median        | 237 to 241 ms         | 236 to 254 ms         |
| Delivery under load, maximum       | 482 to 566 ms         | 1,419 to 1,752 ms     |
| Slowest 30 seconds, p95            | 308 to 316 ms         | 822 to 1,203 ms       |
| One person alone, before load, p95 | 196 to 237 ms         | 301 to 367 ms         |

- The usual speed is the same. New are short periods in which edits took about a second.
- Single edits were already slower before the load began.

### Cause: not known yet

- **Not reproduced locally.** With 20 people, the real room code and a simulated check of 60 ms, delivery p95 was 193 ms and the maximum 460 ms. When single checks took 900 ms, the maximum was 1,865 ms, as on staging.
- So slow permission checks (the database) would explain it. A slow network would look the same in this test, and the program itself was late once by 359 ms. The test could not tell these apart.
- **Changed for the next run:** the load test also measures cursor positions under load, which need no new check, and requests that Cloudflare answers without the room. It lists both for each slow part of 5 seconds. The verdict and its limit are unchanged.

## What `five` shows

- With 5 people, edits no longer wait for the pause between two saves. That pause is 1 second or more in a busy project, and no delivery took that long.
- The test does not record when the pause was active. That it was active follows from the length of the runs and the number of edits, not from a measurement.
- The speed is about the same as in the [first report](gate-8-report.md#results), before the pause existed.
- It says nothing about real people in different networks.
