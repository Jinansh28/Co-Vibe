# Step 6b report: staging moved to the tested commit

**Date:** 2026-12-24, 11:42 to 11:46 UTC. **Plan:** [gate 6 plan](gate-6-plan.md). **Result:** passed. The staging Worker and site run `84cfa9f337c041cde151501657168d228ff90188`. **No hosted test ran, and no AI request was made.**

The owner approved this step on the condition that Linux CI passes, ran one local helper, and typed the token and both names.

|                               | Before, now the way back                   | After                                      |
| ----------------------------- | ------------------------------------------ | ------------------------------------------ |
| Commit                        | `31c2316cd97c3c60f5562cbb209fd88178d5b4c2` | `84cfa9f337c041cde151501657168d228ff90188` |
| Worker version                | `4e273ed9-8700-4023-9926-8063b6988e17`     | `e270ad67-09c6-4e5b-9beb-f618083d2fb6`     |
| Site deployment               | `d4e4f2f8-90de-45d0-ba19-b701ef4490d6`     | `5e73324e-381d-40e6-9fff-996bbb8cbd9b`     |
| Database                      | Migrations 001 to 012                      | The same. Nothing was applied              |
| Storage, names of the secrets | One SQLite class, three names              | The same                                   |

## Before

| Question                                | Result                                                                                                                                                                    |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Did Linux CI pass on this commit?       | Yes. Run 51571546772: 1,523 passed, 0 failed, 1 skipped (Windows only)                                                                                                    |
| Is the product the same?                | Yes. `apps`, `packages`, `config`, `infrastructure`, the dependencies and the scripts that build and publish are identical in Git                                         |
| Does `staging.yml` deploy anything new? | No. One line of the hosted-test job changed. The deploy jobs, the triggers and the permissions are identical. The workflow starts only by hand and has never been started |
| Is the build the same?                  | Yes. Every file equals the published build of `31c2316`, except the record that names the commit                                                                          |

A first build had Windows line endings in three files, because the new clean folder used another Git setting. It was corrected and built again before anything was published.

## Checked again afterwards, from outside

| Question                            | Result                                                                                                      |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Which commit runs?                  | `84cfa9f`, for the Worker and the site                                                                      |
| Is the Worker healthy?              | `ok` for configuration and database                                                                         |
| Are strangers refused?              | 401 without a sign-in and with an invalid token, on three addresses                                         |
| Does a signed-in person get in?     | Yes. The test account of gate 5 was still signed in and saw its project. No new sign-in was made            |
| Which websites may call the Worker? | Only the staging site. `example.com`, a local address and a preview address of the site are not allowed     |
| Are the security headers there?     | Yes, on three pages: `frame-ancestors 'none'`, `DENY`, `nosniff` and a referrer policy                      |
| Is the site exactly the build?      | Yes, 16 of 16 public files                                                                                  |
| Can both parts be rolled back?      | The Worker version and the site of `31c2316` are still listed. **A rollback was never tried on Cloudflare** |
| Was production touched?             | No sign of it. The token sees only the staging account, and `main` is unchanged at `3a902c0`                |

## Way back

The same local helper has a `rollback` mode. It publishes the older site, then sends all traffic to the older Worker version, and checks both. An unhealthy Worker does not stop it. If the helper fails, use **Deployments** and **Rollback** in the Cloudflare dashboard, for the Pages project and for the Worker. The product is the same in both commits, so a rollback does not remove a fix.

The helper was tested with 19 cases with simulated answers of Cloudflare.

## Limits

- **No fix is verified by this step**, also not BUG-045. That needs the hosted tests, step 6c.
- The computer is still too hot under load. It reached 94 °C while it built the site.
