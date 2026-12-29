# Gate 8 report: load test after BUG-093

**Result:** **passed on 2026-12-28, at the second attempt with 20 people.** Production stays **NO-GO** for this update, because other gates are open.

- `five` passed in three of three runs with `ba8f260280730d8c23de5233544df13437c7dd75`.
- `twenty` was `not_conclusive` with `ba8f260`: two of three runs passed, and the worst run decides.
- `twenty` then passed in three of three runs with `fbfd77eef669a472279f7d75906586d72a0ceff8`. The app is the same in both commits. Only the load test measures more, with the same limit.
- **Nothing was fixed between the two attempts.** The delays of the first one did not come back, and their cause is not proven. They can happen again.

## Setup

- **Test:** `staging:load` of the commit that ran on staging, unchanged. The owner entered the key and typed the confirmation.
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

### First attempt, `ba8f260`: not passed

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

### Cause: not proven

- **Not reproduced locally.** With 20 people, the real room code and a simulated check of 60 ms, delivery p95 was 193 ms and the maximum 460 ms. When single checks took 900 ms, the maximum was 1,865 ms, as on staging.
- So slow permission checks (the database) would explain it. A slow network would look the same in this test, and the program itself was late once by 359 ms. The test could not tell these apart.
- **Changed for the next run:** the load test also measures cursor positions under load, which need no new check, and requests that Cloudflare answers without the room. It lists both for each slow part of 5 seconds. The verdict and its limit are unchanged.

### Second attempt, `fbfd77e`: passed

| Run | Verdict | Permission wait, p95 | Delivery, p95 | p99      | Maximum  | Slowest 30 seconds, p95 | Edits saved      |
| --- | ------- | -------------------- | ------------- | -------- | -------- | ----------------------- | ---------------- |
| 1   | `pass`  | at most 218.2 ms     | 302.2 ms      | 347.3 ms | 607.5 ms | 309.5 ms                | 36,030 of 36,030 |
| 2   | `pass`  | at most 204.1 ms     | 289.1 ms      | 308.2 ms | 478.4 ms | 298.3 ms                | 36,030 of 36,030 |
| 3   | `pass`  | at most 215.3 ms     | 301.3 ms      | 351.9 ms | 758.3 ms | 425.8 ms                | 36,030 of 36,030 |

The limit of 300 ms is for the permission wait. The whole delivery, with the network, was slightly above 300 ms in runs 1 and 3. Nothing recorded was left over. The computer stayed at or below 76 C.

**Where the slow parts come from.** In 53 of the 180 parts of 5 seconds, p95 of the edits was 300 ms or more, mostly just above it:

| Slow parts | Cursors and network at that time                       | Points to                             |
| ---------- | ------------------------------------------------------ | ------------------------------------- |
| 11         | Cursors at 160 ms or more, or network at 60 ms or more | The network, at least in part         |
| 42         | Both as usual, about 120 ms and 30 ms                  | The permission check, not the network |

- The slowest part had 617.7 ms for edits, with 119.2 ms for cursors and 27.7 ms for the network.
- Cursors use the same room and the same connections, but need no new check. So the room itself was not slow in these 42 parts. Whether the database, the way to it, or the order of the checks took the time was not measured.
- This explains the small delays of this attempt. It does not prove that the delays of more than a second in the first attempt had the same cause.

## What `five` shows

- With 5 people, edits no longer wait for the pause between two saves. That pause is 1 second or more in a busy project, and no delivery took that long.
- The test does not record when the pause was active. That it was active follows from the length of the runs and the number of edits, not from a measurement.
- The speed is about the same as in the [first report](gate-8-report.md#results), before the pause existed.
- It says nothing about real people in different networks.

## Where the slow run of the first attempt lost its time

Read on 2026-12-29 from the logs that Cloudflare kept of the staging Worker. Nothing was changed.

- **Second run of `ba8f260`, 09:16 to 09:22 UTC:** the time that the room needed for a message rose for about 30 seconds in the middle of the run, around 09:18:40. The highest value of p99 was about 280 ms, instead of about 30 ms.
- **All three runs of `fbfd77e`, 09:57 to 10:20 UTC:** p99 rose only while the people joined, never in the middle of a run.
- **So** the delay was inside the Worker or in what it waited for, not only in the network of the computer. In this time a message mostly waits for the permission query. That the database or the way to it was slow is likely, but not proven: its own logs were not read.
- **Not a cold start:** the first 60 seconds of each run are not measured.
- **No text was lost**, and no connection was closed. All edits were saved in all six runs.
