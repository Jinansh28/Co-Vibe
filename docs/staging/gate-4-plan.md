# Gate 4 plan: publish the site

**Status:** Approved, run and passed on 2026-12-24, see the [report](gate-4-report.md). The text below is the plan as it was before. Gate 4 changes only the Pages project `co-vibe-web-staging`. The Worker, the database and production stay as they are.

|            | Now                                        | After                                                              |
| ---------- | ------------------------------------------ | ------------------------------------------------------------------ |
| Commit     | `78d75a7e7d4aa126a5a87c08bc3c1a2e81ce4419` | `31c2316cd97c3c60f5562cbb209fd88178d5b4c2`, the same as the Worker |
| Deployment | `4e57cdff-ef49-48ea-953d-34a0df1036d7`     | A new one. The report records it                                   |
| Frames     | Allowed for every website (BUG-036)        | Forbidden by two headers                                           |

## Compatibility

| Check                                                                                                                                                  | Result                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| Site, Worker and runtime come from one commit, with one version of the shared protocol                                                                 | Yes                                                                     |
| Every address that the new site calls exists in the Worker or in the runtime of that commit                                                            | Yes, compared in the source                                             |
| The Worker allows the site's address, also with `PATCH`                                                                                                | Yes, read on staging                                                    |
| The build was made with the guarded command. It names only the staging project, Worker and runtime address, and holds no secret key                    | Yes. The local fallback addresses in it are the same as on the site now |
| The build uses the same public key as the site now                                                                                                     | Yes                                                                     |
| The build starts in a browser on this computer: sign-in page, a deep link, no error in the console, no contact with another address before the sign-in | Yes                                                                     |
| The same site and Worker with a real sign-in                                                                                                           | **Not tested.** Gates 5 to 7                                            |

The build is finished: 18 files, checksum `89746050bd9536326bc5e12415187492996bc9081eeb58c5300c7c8f4c211774`. Gate 4 publishes exactly these files and builds nothing.

## Steps

The owner runs one local helper in a terminal. It has three modes, and each asks for the Cloudflare token without showing it.

1. **`check`** only reads. It confirms that the older Worker version and the older site are still listed, that the Worker of gate 3 runs and is healthy, and that the local build is unchanged. It can be run before the approval.
2. **`deploy`** repeats this check and starts the guarded `staging:web:deploy`. That command compares the build with its record, scans it and shows the target.
3. The owner types `co-vibe-web-staging`. **Nothing changes before this.**
4. The guarded command waits up to two minutes for the new build record.
5. The helper reads the site like a visitor and compares every public file with the local build. It checks the start page, a deep link and the two headers, and that the Worker did not change. It writes a report without secrets.

**Passes when** all of this is right. The helper was tested with simulated answers of Cloudflare, and its reading part also against the site that is published now.

## Risks

| Risk                                     | How likely and how bad                                   | What limits it                                                                               |
| ---------------------------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| The new site does not start for visitors | Unlikely. Nobody can use staging until it is rolled back | The same files start locally. Every published file is compared                               |
| Open pages of the old site miss files    | Certain for an open page, harmless                       | Close all staging pages before, and load them again after                                    |
| A header stops something that is needed  | Unlikely                                                 | The headers only forbid frames. Nothing in Co-Vibe shows the app in a frame                  |
| The upload goes to a preview address     | Unlikely. The Worker would refuse that address           | The guarded command names the production branch of the Pages project, and the check reads it |
| The site and the runtime do not fit      | Not visible in this gate                                 | Start only the runtime of the same commit, in gate 5                                         |

## Stop

Stop if the target or the account is not the expected one, if `check` fails, if a published file differs, or if a secret appears. Do not publish again before the report was read. The helper never rolls back by itself.

## Rollback

1. Start the helper with `rollback`. It needs the token and the typed project name.
2. It asks Cloudflare to publish deployment `4e57cdff-ef49-48ea-953d-34a0df1036d7` again. Nothing is built.
3. It waits until the site shows the record of `78d75a7`, and checks that the Worker did not change.
4. If the helper fails, use the Cloudflare dashboard: the Pages project, **Deployments**, that deployment, **Rollback**.

**Know before:** the older site does not know the approval card and was not tested with the Worker of gate 3. After a rollback of the site alone, use staging only to look at it. For a working older pair, also roll the Worker back, see the [gate 3 plan](gate-3-plan.md#rollback). The site could be framed again. **A rollback was never tried on Cloudflare.**

## What gate 4 does not prove

The headers on the published site are one part of BUG-036. The attempt to show it in a frame belongs to gate 7. No sign-in, room, runtime or agent is tested here.
