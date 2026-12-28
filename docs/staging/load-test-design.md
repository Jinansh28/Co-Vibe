# Authorization load test: design proposal

**Status:** 2026-12-25. A smaller version that needs no change to the live collaboration code is built and tested locally, see [section 12](#12-what-is-built). **Only the probe has run on staging.** Sections 3, 4 and 10 describe a recorder inside the room. It is not built, and is needed only if the smaller version gives no clear answer. Each hosted run needs its own approval.

**Question it answers:** with 5 and with 20 people editing one document on staging, does an edit wait less than 300 ms at p95 for its permission check, including time spent in the queue? BUG-026 stays open until it does.

## 1. What happens to one edit

| Step | Moment                                          | Name           | Clock  |
| ---- | ----------------------------------------------- | -------------- | ------ |
| 1    | The sender's client sends the edit              | `sent`         | Client |
| 2    | `submit()` puts it in the room's queue          | `arrived`      | Room   |
| 3    | The first membership query for its batch starts | `checkStarted` | Room   |
| 4    | The room knows the current roles                | `decided`      | Room   |
| 5    | The room applies the batch and saves it once    | –              | Room   |
| 6    | Another person's client receives the edit       | `delivered`    | Client |

An edit that arrives during a query waits for the next one (ADR-015). Its wait can therefore be close to two queries plus one save.

## 2. What is measured

| Measure                | Calculation              | Recorded for             | Use                                  |
| ---------------------- | ------------------------ | ------------------------ | ------------------------------------ |
| Queue time             | `checkStarted − arrived` | Each edit                | Explains the result                  |
| **Authorization wait** | `decided − arrived`      | Each edit                | **Gate: p95 below 300 ms**           |
| Database query         | End − start of one query | Each query, with retries | Explains the result                  |
| Edit delivery          | `delivered − sent`       | Each edit and recipient  | Reported separately, no limit agreed |

- For each edit, authorization wait is queue time plus the time of its check. The test verifies that the totals agree.
- A retry stays inside the authorization wait, and is also counted.
- An edit whose check never succeeded is counted as `unavailable`. **One is enough to fail the run.** It is never left out quietly.
- Joins, document reads and presence are kept apart, so that they cannot improve the edit figures. Presence usually needs no new check.
- Also counted: queries, retries, batches, saves, failed saves, largest batch, and the longest chain of batches without an empty queue (see [section 7](#7-check-this-first-the-request-limit)).

## 3. Where the timestamps go

All of them are in `RoomAuthorizationQueue`, the only path to a decision. The room cannot apply an edit without passing these lines.

- `submit()` already records `arrivedAt`. No change.
- `check()` already records when each query starts. It would also keep the first start and each query's duration.
- `run()` would read the clock once after `check()` returns, before `process()` is called, and pass the batch to the recorder.
- `WorkspaceRoom` creates the recorder and counts saves. When measuring is off there is no recorder, and each of these places does nothing.

The decision itself does not change: same order, same query, same rules. The recorder cannot throw into the queue, and nothing waits for it.

### What a clock inside the room cannot see

These come from Cloudflare's documentation and affect how the result may be read.

1. **The clock stands still while code runs.** It [moves only after I/O](https://developers.cloudflare.com/workers/runtime-apis/performance/). Time the room spends applying and encoding a batch appears in the next query's time instead of in queue time. The total is still right.
2. **An edit can wait before `arrived`.** While code runs or [a storage operation is in progress](https://blog.cloudflare.com/durable-objects-easy-fast-correct-choose-three/), new messages are held outside the room. No timestamp in the room can include that.
3. **An unconfirmed save holds back outgoing requests.** The next membership query can be one of them. "Database query" then includes the end of the previous save. The quiet phase below shows queries without this effect.

Because of point 2, the room's own figure could look better than reality. The test therefore also calculates an upper estimate from the clients:

> upper estimate = delivery p95 under load − (median delivery − median wait) in the quiet phase

The part in brackets is network, save and sending when nothing queues. What remains contains the wait and anything hidden before `arrived`.

| Room p95       | Upper estimate | Result                                             |
| -------------- | -------------- | -------------------------------------------------- |
| Below 300 ms   | Below 300 ms   | Pass                                               |
| Below 300 ms   | 300 ms or more | **Not conclusive.** Report both. The owner decides |
| 300 ms or more | Any            | Fail                                               |

## 4. Recording at low cost, without personal data

- Each measure is a fixed array of counters, one for each millisecond from 0 to 7,000, plus one for anything longer. Recording a value adds 1 to one counter. Nothing is stored for an individual edit.
- Six arrays use about 170 KB. On the development computer, recording one edit took less than 0.1 microseconds.
- The room's clock has a resolution of 1 ms, so finer values would add nothing. Each result can be wrong by 1 ms. A measured 299 ms is treated as a fail.
- It holds numbers only: no user, workspace, connection, address, document text, size of a single edit, or time of a single edit.
- Counters only grow. The reader takes a copy at the start and at the end of a phase and subtracts. No reset command is needed, so reading changes nothing.
- They live in memory only, and are lost when the room restarts. A random number created with the counters shows this. A run in which it changes is invalid.

### Reading the counters

**Proposed:** `GET /api/v1/workspaces/:id/measurements`, through the normal sign-in, for the owner of that project only. The Worker asks the room and returns the counters.

- It exists only when the setting `ROOM_MEASUREMENTS` is `on`. Otherwise it answers 404, like any unknown address.
- The setting is written in `wrangler.staging.toml` only. The Worker's self-check reports unhealthy if it is set in any environment except staging and development, so it cannot reach production unnoticed.
- The answer is checked against a strict schema that allows only the named numbers.

**Not proposed: log lines,** which an earlier note suggested. Every WebSocket message already creates its own log entry, about 162,000 for all six runs. The Free plan accepts 0.5 GB of logs a day, so a summary line could be lost at the worst moment.

## 5. The people

One Node process in India opens one real WebSocket for each person, through the normal route, each with its own disposable account. It reuses `createFixture` and the journal, so all accounts and projects have exact IDs and can be cleaned up.

| Setting     | Value                                                                                     |
| ----------- | ----------------------------------------------------------------------------------------- |
| People      | 5 or 20. All are editors, in one document                                                 |
| Each person | 5 edits and 1 presence message a second. Each edit types one character at an own position |
| Document    | About 20 KB at the start. Its size is recorded at the start and the end                   |
| Timing      | Fixed schedule with a random offset for each person                                       |

- **The schedule does not wait for answers.** If the room slows down, edits keep coming, as they would from real people. Waiting for each answer would hide exactly the delays that the test looks for.
- **Delivery uses one clock.** Sender and recipients are in the same process. Each recipient notes only the arrival time and the raw message. Matching messages to edits happens after the run, by Yjs client number and position, so it cannot slow the measurement.
- **The generator checks itself.** At 20 people it receives about 1,900 messages a second. A run is invalid if p99 of its own scheduling delay is above 20 ms. An earlier local test failed for this reason. Before staging is used, it must pass against a local echo server.
- Accounts sign in one after another and are reused for all runs of one command, to stay below Supabase's sign-in limit.

It simulates connections, not browsers. Rendering time in a browser is not included.

## 6. One run

| Phase    | Length | What happens                                                    |
| -------- | ------ | --------------------------------------------------------------- |
| Quiet    | 30 s   | One person sends one edit a second. Gives the comparison values |
| Warm-up  | 60 s   | Everyone edits. Not counted                                     |
| Measured | 300 s  | Everyone edits. Counters are copied every 30 s                  |
| Settle   | 15 s   | Nobody edits. All documents must become identical               |

Three runs with 5 people, then three with 20. Each run uses a new workspace, so each gets a new room.

**A run is valid only if** nobody was disconnected, the room did not restart, every edit reached everyone, all documents match the saved one, and the generator kept its schedule. An invalid run is reported and repeated. It is never dropped silently.

**The test passes only if each of the six runs passes.** Averages across runs are not used.

### Report

| Measure            | Edits or queries | p50 | p95 | p99 | Maximum | Above 300 ms |
| ------------------ | ---------------- | --- | --- | --- | ------- | ------------ |
| Queue time         |                  |     |     |     |         |              |
| Authorization wait |                  |     |     |     |         |              |
| Database query     |                  |     |     |     |         |              |
| Edit delivery      |                  |     |     |     |         |              |

- p95 is the smallest value that at least 95% of all measured values do not exceed, taken from the counters. It is not an average of partial results.
- One run gives about 7,500 edits with 5 people and 30,000 with 20.
- The slowest 30-second part is shown too, so a short bad period stays visible.
- Queries a second and in total, and the number of saves, are listed beside it.
- The file records commit, Worker version, number of people, document size, date, country and Cloudflare location of the caller, and the evidence label `HOSTED`. It contains no account or workspace ID, and stays in the ignored `staging-results/` folder.
- A run against the local fake is labelled `SIMULATED` and never shows pass or fail for the 300 ms target.

**Room location.** A room is [created near its first visitor and does not move](https://developers.cloudflare.com/durable-objects/reference/data-location/). Cloudflare documents no way to read where it is. The room could request Cloudflare's trace page once and keep the location code. That is indirect evidence, and the report would say so.

## 7. Check this first: the request limit

Cloudflare allows [50 outgoing requests for each invocation on Free and 10,000 on Paid](https://developers.cloudflare.com/workers/platform/limits/). It does not say how this is counted for a Durable Object that handles many messages.

The queue handles batches in one loop until it is empty. With 20 people there are 100 edits a second, so at 50 ms for each query about five edits arrive during every query and **the loop never ends**. If all its queries count towards the message that started it:

| Plan | Limit reached after about |
| ---- | ------------------------- |
| Free | 2.5 seconds               |
| Paid | 8 minutes                 |

Every connection would then close with the retry code. No edit would be accepted without permission, but editing would stop for everyone. **This is a risk, not an observed failure.** Local tests cannot show it, because the local engine does not apply the limit.

It affects real use, not only this test. So the first hosted step is a short probe with 20 people for 2 minutes. If the limit applies, the queue needs a small change before any p95 run, such as starting each batch from a new message. That would be a separate proposal, because it touches the approved design.

## 8. Cost

| Item          | Six runs                                     | Free limit for one day |
| ------------- | -------------------------------------------- | ---------------------- |
| Rows written  | About 43,000 at 50 ms a query, up to 135,000 | 100,000                |
| Requests      | About 8,200                                  | 100,000                |
| Test accounts | 20, deleted afterwards                       | –                      |

The probe and the 5-person runs fit in Free. For the final 20-person runs, Cloudflare Paid is recommended, from $5 for the month. See [cost and capacity](cost-and-capacity.md#load-test). Nothing is bought without approval.

## 9. Command and safety

`pnpm staging:load --plan=<probe|five|twenty>` follows the same rules as `staging:test`: a named staging target, addresses from the manifest, a clean commit that matches the deployed Worker, a typed confirmation, and journaled accounts. It refuses development and production, and never runs in CI, because a runner is not in India.

## 10. Work after approval

1. Add the recorder and the read-only route, with tests: known times give known counters, results are identical with measuring on and off, the answer contains only numbers, other roles are refused, and production configuration is refused. All BUG-026 tests must pass unchanged.
2. Build the generator and test it against a local echo server and the local fake.
3. **Separate approval:** deploy to staging.
4. **Separate approval:** the 20-person probe.
5. **Separate approval:** the six runs, and Cloudflare Paid if chosen.

## 11. Decisions needed

| #   | Question                                                    | Recommendation                                    |
| --- | ----------------------------------------------------------- | ------------------------------------------------- |
| 1   | May the recorder be added to the live collaboration code?   | Yes, as described in sections 3 and 4             |
| 2   | Measure on staging always, or only in a special deployment? | Always. The tested version is then the normal one |
| 3   | What if only the room's own figure is below 300 ms?         | Treat it as not conclusive, as in section 3       |
| 4   | Free or Paid for the final runs?                            | Free for the probe and 5 people. Paid for 20      |

## 12. What is built

**The idea.** The room sends an edit to others only after its permission check. So the time from sending an edit until somebody else receives it is never shorter than the authorization wait of that edit. If p95 of this delivery time is below 300 ms, p95 of the authorization wait is too. One clock measures both ends, because all simulated people run in one program.

**Taking the network out, since 2026-12-26.** The room passes a cursor position on without a new check. In the quiet phase, the program therefore measures how fast one reaches another person. The fastest of these is the least that any edit spends in the network. For the verdict, it is subtracted from the p95 of delivery:

> permission wait, p95 ≤ delivery, p95 − fastest network

What remains still contains saving, sending and every slower network, so the real wait can only be shorter. Below 299 ms, the run passes.

**What it cannot do.** At 299 ms or more, the result is `not_conclusive`: the check may still be fast enough. Only then is the recorder worth its risk.

**First probe on staging, 2026-12-25, with `b2d1eaf`:** 20 people, 12,030 edits, all delivered and saved, no connection closed. So the request limit does not cut off a busy room for two minutes. Delivery p95 was 808 ms. One check alone took about 150 to 165 ms, measured separately: the room was in Europe, because the first request came through Marseille, and the database is in Mumbai. An edit can wait for two checks and a save. The answer is `ROOM_LOCATION_HINT`: [Cloudflare then creates a new room near that place](https://developers.cloudflare.com/durable-objects/reference/data-location/), if it can. An existing room does not move.

| Plan     | People | Runs | Each run                                 | Decides BUG-026 |
| -------- | ------ | ---- | ---------------------------------------- | --------------- |
| `probe`  | 20     | 1    | 30 s quiet, 10 s warm-up, 110 s measured | Never           |
| `five`   | 5      | 3    | 30 s quiet, 60 s warm-up, 300 s measured | Yes             |
| `twenty` | 20     | 3    | 30 s quiet, 60 s warm-up, 300 s measured | Yes             |

- Everybody sends 5 edits per second. The worst run decides, and runs are never averaged.
- Since 2026-12-28, cursor positions and requests that Cloudflare answers itself are also measured under load, and listed for each slow part of 5 seconds. Cursors need no new check, so they tell a slow check from a slow network. They never change the verdict.
- The first delivery of each edit counts. Later ones are reported too.
- An edit that is lost, closed connections, or a person who joins afterwards and does not get every edit make the run `failed`.
- If the program sends more than 1 % of its edits over 20 ms late, the run is `invalid`.
- The report in `staging-results/` holds numbers only. Accounts are journaled, and removed by exact ID.

**Tested locally only.** A run with 20 people against a simulated database that answers in 50 ms gave a p95 of 152 ms, with all 1,805 edits delivered and saved. This shows that the program works. **It says nothing about staging.** The tests also check that 299 ms does not pass by rounding, and that lost edits, closed connections and late sending are noticed.

**Answers to section 11.** 1 and 2: not needed unless a run is `not_conclusive`. 3: unchanged. 4: still the owner's decision, after the probe.

The steps are in the [plan for gate 8](gate-7-to-10-plan.md#gate-8-bug-026-under-load).
