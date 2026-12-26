# Gate 2 report

**Date:** 2026-12-24, 09:14 to 09:18 UTC. **Plan:** [rollout plan](rollout-plan.md). **Commit:** `31c2316cd97c3c60f5562cbb209fd88178d5b4c2`. **Result:** passed. Migrations 011 and 012 are applied to the **staging** database.

The owner approved this gate, ran it and typed the project reference. Nothing was deployed, and production was not contacted.

## What happened

| Step | Result                                                                                                                                     |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 1    | The database was project `nygyfveaqipwnwsnsxsa`, with exactly 011 and 012 pending                                                          |
| 2    | Backup of schema `public`: 15 tables, 10 rows, 53,559 bytes, SHA-256 `fdb715d9a7ead50de228e3eb0bb1b48355abbb2f35fcc4c41c34273f43c81a9d`    |
| 3    | The backup was restored into a throwaway local database. Rows, columns, rules, indexes, functions and triggers were equal to staging       |
| 4    | 011 and 012 ran on that copy first                                                                                                         |
| 5    | 011 was applied to staging. The structure was equal to the copy, existing rows were unchanged, and the Worker was healthy one minute later |
| 6    | 012 was applied with the same checks and the same result                                                                                   |
| 7    | Nothing is pending. 12 migrations are recorded                                                                                             |

## Checked again afterwards, in another way

These checks did not use the tool that ran the gate.

| Question                               | Evidence                                                                                                                                                           | Where                     |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------- |
| Is the backup file intact?             | Its checksum is still the recorded one                                                                                                                             | Local file                |
| Can it be restored?                    | Plain `pg_restore` finished without an error: 15 tables, 10 rows. The records match the fingerprint taken before the gate                                          | Local copy                |
| Are they the right migrations?         | All 10 checksums in the backup equal the files of `78d75a7` and of the candidate. The checksums of 011 and 012 in the report equal the files of the candidate      | Local copy and Git        |
| Do 011 and 012 exist on staging?       | With the public key, `agent_operations` and the three new columns answer "permission denied" (`42501`). An invented table and an invented column give other errors | **Staging, from outside** |
| Can the public key read the new table? | No, see above                                                                                                                                                      | **Staging, from outside** |
| Is the running Worker healthy?         | Health is `ok` for `78d75a7`, with configuration and database `ok`. A request without sign-in gets 401                                                             | **Staging, from outside** |
| Does the older Worker still fit?       | After 011 and 012, the Worker's database role can read all 14 tables with the columns that `78d75a7` checks. The only new triggers are on the new table            | Local copy                |

## Limits

- **"Existing data unchanged" proves little on staging.** It held only the 10 migration records. Local tests with invented rows also showed no change.
- The new rules and triggers were compared with the tested copy during the gate. They were not read again afterwards, because that needs the database password.
- The older Worker's health check only reads. Local tests showed that the database still accepts its 10 task states. No write through the deployed Worker has been tested.
- The backup does not hold sign-in accounts. There were none.
- **No bug is verified on staging by this gate.** The Worker and the site still run the old code, and no staging runtime has ever been started.

## Backup and way back

The file is outside the repository, on the owner's computer, in a folder that only the owner's account can open. Keep it until gate 10. There is no down migration: 011 and 012 stay, also if the Worker is rolled back. A restore into staging was not tested and needs its own approval. It would be needed only if the data became unusable.
