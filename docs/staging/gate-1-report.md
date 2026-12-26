# Gate 1 report

**Date:** 2026-12-24. **Plan:** [rollout plan](rollout-plan.md). **Commit:** `31c2316cd97c3c60f5562cbb209fd88178d5b4c2`. **Result:** passed. Gate 1 only reads, and nothing was changed.

The owner ran the check, because it needs the Cloudflare token and the database password. It uses the guarded `worker:plan` and `db:plan` commands and adds read-only questions. Its report was then read in full, and it holds no secret.

| Check                  | Result                                                                                                                               |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Cloudflare account     | The token sees only the staging account. That account has one Worker, `co-vibe-api-staging`, and one site, `co-vibe-web-staging`     |
| Cloudflare token       | Active until 2027-03-23                                                                                                              |
| Running Worker         | One version exists, from `78d75a7`. It takes all traffic                                                                             |
| Storage of the rooms   | One class, `WorkspaceRoom`, with SQLite                                                                                              |
| Secrets of the Worker  | Exactly the three expected names                                                                                                     |
| Database               | Project `nygyfveaqipwnwsnsxsa`, PostgreSQL 17.12, TLS 1.3. The certificate was accepted against Supabase's root certificate          |
| Migrations             | 001 to 010 applied, all with a checksum. Exactly 011 and 012 pending                                                                 |
| Data                   | No application row and no sign-in account. Only the 10 migration records                                                             |
| Separation             | The production file names no staging resource. The published site names only the staging project and Worker, and holds no secret key |
| Commit after candidate | `2df575d` changes four files under `docs/` and nothing else                                                                          |

**Not shown:** whether a production deployment exists in another account, and the kinds of Cloudflare resources that the check does not list, such as KV or R2.
