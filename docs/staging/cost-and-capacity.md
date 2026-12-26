# Staging cost and capacity

**Status:** Estimate from TASK 15 Phase B, 2026-12-23. The load test it describes is not built yet. Prices and limits were read from public pages on that date, in US dollars before tax. Load figures are calculations. The [launch plan](../production-launch-plan.md#3-free-limits) has the numbers measured on 2026-12-26.

## Summary

| Setup                     | Monthly cost              | Enough for                                                         |
| ------------------------- | ------------------------- | ------------------------------------------------------------------ |
| **Free start (proposed)** | $0                        | Setup, functional tests, and probably shorter load tests           |
| **Load-test month**       | $5 minimum for Cloudflare | The full p95 test without the daily write limit                    |
| **Always available**      | About $30                 | The above, plus Supabase Pro at $25: no pausing, and daily backups |

AI provider use is extra. Set a spending limit on the staging key.

**Recommendation:** start free. Move Cloudflare to Paid for the full p95 test. Leave Supabase on Free unless pausing causes real delay.

## Supabase

[Pricing page](https://supabase.com/pricing)

| Item                 | Free                                  | Expected staging use                                                      |
| -------------------- | ------------------------------------- | ------------------------------------------------------------------------- |
| Active projects      | 2                                     | Development is one. **Staging uses the last**                             |
| Database size        | 500 MB                                | A few MB                                                                  |
| Outgoing data        | 5 GB                                  | At most about 0.3 GB for one full load test, assuming 2 KB for each check |
| Monthly active users | 50,000                                | Hundreds at most                                                          |
| Pausing              | After about one week without activity | Likely between test periods                                               |
| Backups              | None                                  | Rebuild from migrations                                                   |

- **A production project does not fit** beside development and staging while both are active. A paused project does not count, so the [launch plan](../production-launch-plan.md) pauses development. Free has no backups, so the plan brings its own.
- Pro is $25 a month for each organization and includes $10 of compute credit, which covers one small project. Each further project adds about $10. Moving the current organization to Pro with both projects would cost about $35. Creating a separate paid organization for staging alone would cost about $25.
- Free projects share processing power, so p95 may vary between runs. If results are unstable, repeat on a paid project before blaming the design.

## Cloudflare

[Workers](https://developers.cloudflare.com/workers/platform/pricing/), [Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/), [Pages](https://developers.cloudflare.com/pages/platform/limits/)

| Item                      | Free                                   | Paid, from $5 a month                   |
| ------------------------- | -------------------------------------- | --------------------------------------- |
| Worker requests           | 100,000 a day                          | 10 million a month included             |
| Worker CPU time           | 10 ms for each request                 | 30 seconds by default                   |
| Outside requests per call | 50                                     | 10,000                                  |
| Durable Object requests   | 100,000 a day                          | 1 million a month included              |
| Durable Object duration   | 13,000 GB-s a day                      | 400,000 GB-s a month included           |
| SQLite rows written       | **100,000 a day**                      | 50 million a month included             |
| SQLite storage            | 5 GB in total                          | 5 GB a month included                   |
| Key-value Durable Objects | Not available                          | Only for accounts that already have one |
| Pages                     | 500 builds a month, files up to 25 MiB | Higher limits                           |

- Twenty incoming WebSocket messages count as one Durable Object request. Outgoing messages are free.
- On Free, going over a daily limit causes errors until 00:00 UTC, which is 05:30 in India. A load test that reaches it is invalid.
- The Worker bundle is about 1.4 MB, well below the 64 MiB limit.
- The build uploads finished files, so it does not use the Pages build allowance. Confirm this in the account.

## Load test

Three runs with 5 people and three with 20. Each run is 6 minutes including warm-up. Each person sends 5 edits and 1 presence message a second.

| For each run                        | 5 people  | 20 people   |
| ----------------------------------- | --------- | ----------- |
| Incoming messages                   | 10,800    | 43,200      |
| Durable Object requests charged     | about 545 | about 2,180 |
| Edits, the most saves possible      | 9,000     | 36,000      |
| Saves if each check takes 20 ms     | 9,000     | 18,000      |
| Saves if each check takes 50 ms     | 7,200     | 7,200       |
| Active time                         | 45 GB-s   | 45 GB-s     |
| Messages sent to others each second | 100       | 1,900       |

The room saves once per batch, and checks one batch at a time. Faster checks therefore mean **more** saves.

| All six runs            | Estimate                                | Free daily limit | Fits?              |
| ----------------------- | --------------------------------------- | ---------------- | ------------------ |
| Durable Object requests | about 8,200                             | 100,000          | Yes                |
| Duration                | 270 GB-s                                | 13,000           | Yes                |
| **Rows written**        | 43,200 at 50 ms, up to 135,000 at worst | 100,000          | **Not guaranteed** |

These estimates assume that one save writes one row. If Cloudflare counts more, for example for an index, Free is not enough even at 20 ms. Measure one short run first, read the account's usage page, then decide.

**Splitting runs over several days** keeps the test free, but mixes different conditions. Paid is better for the final result.

### Saving cost grows with document size

Each save writes the whole document. That still counts as one row, but takes longer as the document grows. Run p95 with a normal test document, about 20 KB, and record its size. Test large documents separately.

## Normal use

- A room with constant activity uses 450 GB-s an hour. The Free limit allows about 29 room-hours a day.
- Idle rooms can hibernate and then cost no duration. An open room wakes every 30 seconds to check access. Each wake is one request and one row written, about 2,900 of each per day for one room that stays open.
- Each connected runtime sends a heartbeat every 15 seconds, and the Worker checks the database each time. That is 5,760 checks a day for each runtime. By calculation, not measurement, one runtime connected all day also uses about 290 charged Durable Object requests and about 150 GB-s of duration. It is small for staging, but should be reviewed for production.
- Functional tests are far below every limit.

## Runtime and people

| Item            | Cost        | Note                                                                                |
| --------------- | ----------- | ----------------------------------------------------------------------------------- |
| Runtime hosting | $0          | Runs on testers' computers with Docker                                              |
| Second computer | $0          | A second person or machine is **required** for ST-11                                |
| Load generator  | $0          | A computer in India with spare CPU. The first local test was limited by its machine |
| AI provider     | Varies      | Set a limit. The local Ollama option costs nothing                                  |
| GitHub Actions  | $0 expected | Standard runners are free for public repositories. Confirm in the account           |

## Must be checked in real accounts

- [ ] The second free Supabase project can be created. The limit may count projects in other organizations.
- [ ] Mumbai is offered for a new free project.
- [ ] Which kind of signing key and API keys the new project has.
- [ ] A new Cloudflare account can use Workers, Durable Objects and Pages without a payment card.
- [x] Rows written by the load tests: 32,550 for 162,270 edits in 54 minutes, on 2026-12-26.
- [ ] Whether 10 ms of CPU is enough for a request that verifies a token.
- [ ] Whether the limit of 50 outside requests applies to each message or to a longer chain of checks in one room. A busy room could reach it in a long chain.
- [ ] Where rooms are created when opened from India.
- [ ] The real response time from a Cloudflare room to Supabase in Mumbai.
- [ ] Whether the AI provider's free tier permits this use.

The items about rows, CPU time, outside requests, room location and response time can change the plan or the p95 result. Check them on the first day, before writing the load test report.
