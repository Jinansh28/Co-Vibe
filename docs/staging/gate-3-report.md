# Gate 3 report

**Date:** 2026-12-24, 09:32 to 09:35 UTC. **Plan:** [gate 3 plan](gate-3-plan.md). **Result:** passed. The staging Worker runs the candidate `31c2316cd97c3c60f5562cbb209fd88178d5b4c2`.

The owner approved this gate, ran it and typed the Worker name.

|                      | Before                                     | After                                               |
| -------------------- | ------------------------------------------ | --------------------------------------------------- |
| Commit               | `78d75a7e7d4aa126a5a87c08bc3c1a2e81ce4419` | `31c2316cd97c3c60f5562cbb209fd88178d5b4c2`          |
| Worker version       | `28a96ed5-9f0d-41df-acfb-f6b56141afed`     | `4e273ed9-8700-4023-9926-8063b6988e17`, all traffic |
| Storage of the rooms | `4843a81c6dba4825bdddf8369582a2da`         | The same                                            |
| Secret names         | The three expected ones                    | The same                                            |

## Checked again afterwards, from outside

| Question                          | Result                                                                                                                                                                               |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Which commit runs?                | Health reports `staging` and the candidate                                                                                                                                           |
| Does it reach its database?       | Health is `ok` for configuration and database. This version also needs the table and columns of 011 and 012                                                                          |
| Are strangers refused?            | 11 requests to projects, workspaces, agent tasks, cancellation, change sets, Git and an unknown address got 401 without a sign-in. A made-up token got 401 too                       |
| Which websites may call it?       | Only the staging site, now also with `PATCH`. `example.com`, `localhost:5173` and a preview address of the site are refused                                                          |
| Is the older version still there? | **Not confirmed yet.** The gate read it before the deployment and did not delete it. Reading the list needs the token, so `check` of gate 4 does it                                  |
| Was production touched?           | No sign of it. The token sees only the staging account, which holds one Worker and one site, both staging. `main` is unchanged at `3a902c0`, and nothing was deployed through GitHub |

## Limits

- This shows that the Worker starts, reaches its database and refuses strangers. **It verifies no bug fix.** That `PATCH` is allowed is one part of BUG-037. A saved task status in a real browser is still missing.
- No signed-in request, room, runtime or agent has been tried on staging.
- A production deployment in another account would not be visible with this token. None is known.
