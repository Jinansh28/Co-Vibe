# Step 6d report: staging moved to the fix for BUG-046

**Date:** 2026-12-24, 17:43 to 17:51 UTC. **Plan:** [gate 6 plan](gate-6-plan.md). **Result:** passed. The staging Worker and site run `000f2e79a6bde28d84d2ff0b77260c641d98fcf5`. **No hosted test ran, no migration was applied, and no AI request was made.**

The owner approved this step, ran one local helper, and typed the token and both names.

|                               | Before, now the way back                   | After                                      |
| ----------------------------- | ------------------------------------------ | ------------------------------------------ |
| Commit                        | `84cfa9f337c041cde151501657168d228ff90188` | `000f2e79a6bde28d84d2ff0b77260c641d98fcf5` |
| Worker version                | `e270ad67-09c6-4e5b-9beb-f618083d2fb6`     | `919f6f44-c925-439f-a89a-9abe8c2be14d`     |
| Site deployment               | `5e73324e-381d-40e6-9fff-996bbb8cbd9b`     | `9a4fe483-1a08-48e5-b0f8-45e71ef1f32e`     |
| Database                      | Migrations 001 to 012                      | The same. Nothing was applied              |
| Storage, names of the secrets | One SQLite class, three names              | The same                                   |

## Before

| Question                                                | Result                                                                                                                                                                                                                                                  |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Did Linux CI pass on this commit?                       | Yes. Run 51632216515: 1,556 passed, 0 failed, 1 skipped (Windows only)                                                                                                                                                                                  |
| What changed in the product?                            | Two files: `packages/protocol/src/runtime.ts` and `apps/runtime/src/server/runtimePairing.ts`. The sources of the Worker and the site, the configuration, the dependencies and the scripts that publish are identical in Git                            |
| Are authentication, membership and single use the same? | Yes. Their code is in the source of the Worker, which did not change                                                                                                                                                                                    |
| Is the expiry the same?                                 | Yes. The old and the new compiled check gave the same answer for the Worker in 4,851 combinations of times and fields. The runtime newly accepts only unexpired grants from 1 to 30 seconds ahead, in 31 of these combinations, and refuses nothing new |
| Is the build what was expected?                         | Yes. Compared with `84cfa9f`, only the main script, the start page and the build record differ. It contains no secret key and only staging addresses                                                                                                    |
| Do the next hosted tests use the new runtime?           | Yes. The programs of the clean folder load its own compiled package, which has the fix. The local helper checks this before it asks for a key, and refuses the folder of `84cfa9f`                                                                      |

## Checked again afterwards, from outside

| Question                            | Result                                                                                                                        |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Which commit runs?                  | `000f2e7`, for the Worker and the site                                                                                        |
| Is the Worker healthy?              | `ok` for configuration and database, three times                                                                              |
| Are strangers refused?              | 401 without a sign-in and with an invalid token, on three addresses, one of them the pairing. The site shows the sign-in page |
| Does a signed-in person get in?     | **Not checked.** The session of the gate 5 account was gone. The hosted tests sign in with their own accounts                 |
| Which websites may call the Worker? | Only the staging site. `example.com`, a local address and a preview address of the site are not allowed                       |
| Are the security headers there?     | Yes, on three pages: `frame-ancestors 'none'`, `DENY`, `nosniff` and a referrer policy                                        |
| Is the site exactly the build?      | Yes, 16 of 16 public files                                                                                                    |
| Can both parts be rolled back?      | The Worker version and the site of `84cfa9f` are still listed. **A rollback was never tried on Cloudflare**                   |
| Was production touched?             | No sign of it. The token sees only the staging account, and `main` is unchanged at `3a902c0`                                  |

## Way back

The local helper has a `rollback` mode. It publishes the site of `84cfa9f`, then sends all traffic to its Worker version, and checks both. If it fails, use **Deployments** and **Rollback** in the Cloudflare dashboard. A runtime from `000f2e7` should also work with the older Worker, because the messages between them did not change. That was not tried. A rollback of the Worker and the site does not remove the fix, which is in the runtime.

The helper was tested with 19 cases with simulated answers of Cloudflare.

## Limits

- **BUG-046 is not verified by this step.** That needs the hosted tests.
- The computer still gets too hot. Two builds of the site stopped themselves at 93 °C. The third paused ten times to cool down and finished after 6 minutes, with a short peak of 93 °C. The deployment itself stayed cool: 61 °C afterwards.
