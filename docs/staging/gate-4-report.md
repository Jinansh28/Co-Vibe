# Gate 4 report

**Date:** 2026-12-24, 09:45 to 09:47 UTC. **Plan:** [gate 4 plan](gate-4-plan.md). **Result:** passed. The staging site serves the candidate `31c2316cd97c3c60f5562cbb209fd88178d5b4c2`, the same commit as the Worker.

The owner first ran the read-only check, then the deployment, and typed the project name.

|                | Before                                     | After                                      |
| -------------- | ------------------------------------------ | ------------------------------------------ |
| Commit         | `78d75a7e7d4aa126a5a87c08bc3c1a2e81ce4419` | `31c2316cd97c3c60f5562cbb209fd88178d5b4c2` |
| Deployment     | `4e57cdff-ef49-48ea-953d-34a0df1036d7`     | `d4e4f2f8-90de-45d0-ba19-b701ef4490d6`     |
| Frame headers  | None                                       | `frame-ancestors 'none'` and `DENY`        |
| Worker version | `4e273ed9-8700-4023-9926-8063b6988e17`     | The same                                   |

## Checked again afterwards, from outside

| Question                        | Result                                                                                               |
| ------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Is it exactly the tested build? | Yes. 16 of 16 public files are equal to the local build                                              |
| Are frames forbidden?           | Both headers are sent for the start page, a deep link and a script                                   |
| Is the Worker still healthy?    | `ok` for configuration and database, commit `31c2316`, and 401 without a sign-in                     |
| Is the preview address usable?  | The Worker refuses it, as intended. Use only `https://co-vibe-web-staging.pages.dev`                 |
| Can both parts be rolled back?  | The older Worker version `28a96ed5…` and the older site are still listed. A rollback was never tried |
| Was production touched?         | No sign of it. The token sees only the staging account, and `main` is unchanged at `3a902c0`         |

Wrangler printed a warning about `apps/api/wrangler.toml`, the production file of the Worker. It looked for Pages settings there, found none and ignored the file.

## Limits

- **No fix is verified by this gate.** The headers are one part of BUG-036. The attempt to show the site in a frame belongs to gate 7.
- Nobody has signed in on staging, and no room, runtime or agent was tried.
