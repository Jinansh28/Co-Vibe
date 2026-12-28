# Gate 8 report: load test after BUG-093

**Result so far:** `five` passed on 2026-12-28 with `ba8f260280730d8c23de5233544df13437c7dd75`, three of three runs. `twenty` has not run yet, so **gate 8 is still open** for this version. Production stays **NO-GO** for this update.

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

## What this shows

- With 5 people, edits no longer wait for the pause between two saves. That pause is 1 second or more in a busy project, and no delivery took that long.
- The test does not record when the pause was active. That it was active follows from the length of the runs and the number of edits, not from a measurement.
- The speed is about the same as in the [first report](gate-8-report.md#results), before the pause existed.
- It says nothing about 20 people, or about real people in different networks.
