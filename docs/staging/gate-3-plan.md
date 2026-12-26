# Gate 3 plan: deploy the Worker

**Status:** Approved, run and passed on 2026-12-24, see the [report](gate-3-report.md). The text below is the plan as it was before. Gate 3 changes only the Worker `co-vibe-api-staging`. The site, the database and production stay as they are.

|                | Now                                                     | After                                                                   |
| -------------- | ------------------------------------------------------- | ----------------------------------------------------------------------- |
| Commit         | `78d75a7e7d4aa126a5a87c08bc3c1a2e81ce4419`              | `31c2316cd97c3c60f5562cbb209fd88178d5b4c2`                              |
| Worker version | `28a96ed5-9f0d-41df-acfb-f6b56141afed`                  | A new one. The report records it                                        |
| Storage        | `WorkspaceRoom`, SQLite, tag `staging-v1`               | The same. No storage migration, so a rollback stays possible            |
| Settings       | Three secrets and the values of `wrangler.staging.toml` | The same. The file did not change, and no secret is entered or replaced |

## Before

- [x] Gate 2 passed, and nothing is pending.
- [x] Linux CI is green on the candidate, and its Worker bundle passed a dry run.
- [x] The Cloudflare token is valid until 2027-03-23.
- [ ] The owner approves gate 3.
- [ ] Nobody uses staging, and no old runtime is running.

## Steps

The owner runs one local helper in a terminal. It asks for the Cloudflare token without showing it, and does this:

1. Checks that the clean folder is at the candidate commit without changes.
2. Reads Cloudflare: one account, one Worker, one site, one storage, three secret names. The running version must be the one above, and nobody may have changed it in the dashboard.
3. Reads the running Worker: healthy, `78d75a7`, 401 without sign-in, and only the staging site is allowed.
4. Starts the guarded `staging:worker:deploy`. This shows the target and does a dry run.
5. The owner types `co-vibe-api-staging`. **Nothing changes before this.**
6. Cloudflare activates the new version. The command waits up to two minutes for health `ok` with the new commit.
7. After one more minute it checks everything again, and writes a report without secrets.

**Passes when:** the new version takes all traffic, health is `ok` with the candidate commit, the storage and the secret names are the same, a request without sign-in gets 401, other websites are refused, and the staging site may send `PATCH`.

The checks and the stops of the helper were tested with simulated answers of Cloudflare. A second deployment of this Worker has never been done.

## Risks

| Risk                                                       | How likely and how bad                                              | What limits it                                                                                         |
| ---------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| The new Worker is unhealthy                                | Unlikely. Staging answers with errors until it is rolled back       | The database already has what it needs. The command stops after two minutes                            |
| The old site does not fit the new Worker                   | Likely for agent tasks, because the old site has no approval card   | **Do not use the site between gate 3 and gate 4.** Do gate 4 soon after                                |
| Old runtimes stop working                                  | Certain, and intended: they run agent commands without asking       | The Worker answers 426. No staging runtime has ever been started                                       |
| Open connections are cut                                   | Certain, for a moment                                               | Nobody uses staging, and it holds no project                                                           |
| Somebody changed the Worker in the dashboard               | Unlikely                                                            | The helper and Wrangler's strict mode both stop                                                        |
| The new Worker saves states that the old one does not know | Only after somebody uses it. Examples are `applying` or `cancelled` | A rollback directly after gate 3 meets no such rows. Later, check them first. This case was not tested |

## Stop

Stop and change nothing more if the target, account, commit or version is not the expected one, if a check fails, or if a secret appears. **Do not start the deployment again before the report was read.** The helper never rolls back by itself.

## Rollback

**When:** health is not `ok` after two minutes, a wrong person sees data, or the storage is not the same.

1. Start the same helper with `rollback`. It needs the token and the typed Worker name.
2. It sends all traffic to version `28a96ed5-9f0d-41df-acfb-f6b56141afed`. Cloudflare keeps that version, so nothing is built again.
3. It waits until health reports `78d75a7`, and checks the version and the storage.
4. If the helper fails, use the Cloudflare dashboard: the Worker, **Deployments**, that version, **Rollback**.

**Know before:**

- 011 and 012 stay in the database. The old Worker works with them.
- The old Worker does not know documents saved in parts. A document above 120,000 bytes shows an older state or nothing until the new Worker runs again. No document exists now.
- BUG-026 stays enforced, but all fixes since `78d75a7` are gone. Do not start an old runtime: it has BUG-039 and runs agent commands without asking.
- **A rollback was never tried on Cloudflare.** Gate 9 is the drill for it.

## What gate 3 does not prove

It shows that the Worker starts, reaches its database and refuses strangers. It does not verify sign-in, saving, collaboration, runtimes, approvals or the latency for BUG-026. Those are gates 5 to 8.
