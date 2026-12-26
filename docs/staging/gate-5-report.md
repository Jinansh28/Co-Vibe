# Gate 5 report

**Date:** 2026-12-24, 09:55 to 10:35 UTC. **Plan:** [gate 5 plan](gate-5-plan.md). **Result:** passed. One person signed in on staging, paired one Windows computer with the runtime of the candidate `31c2316`, and real requests went through in both directions.

The owner created the test account, signed in and typed the pairing code. The rest was done by the agent in the browser of its desktop app.

## Before the pairing

| Check              | Result                                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------------------------ |
| Docker             | 29.7.2. No container existed, so none was removed                                                      |
| Sandbox image      | `node:22-bookworm-slim`, the digest recorded in [gate 0](gate-0-report.md)                             |
| Runtime            | From the clean folder at `31c2316`, with the guarded command. It listens only on `127.0.0.1:7891`      |
| Strangers          | Another website got 403. Files and commands without a pairing got 401                                  |
| Created on staging | Exactly one account, one project and one workspace. The site itself names the workspace Main Workspace |

The exact IDs are in a file outside the repository, for the cleanup in gate 10. No journal of the hosted tests knows them.

Docker first refused to start, because it could not delete five empty socket files of its last run. Their two folders were renamed, not deleted.

## The connection, by real requests

| Request                                        | Before the pairing | After the pairing                                                                 |
| ---------------------------------------------- | ------------------ | --------------------------------------------------------------------------------- |
| Site to runtime: list the files                | 401                | 200, and 401 again after **Disconnect**                                           |
| Site to runtime to Docker: `node --version`    | –                  | `v22.24.0`, exit code 0. Docker's own event log shows the sandbox and the command |
| Site to Worker to runtime and back: Git status | 503, no runtime    | The answer of the runtime: "the project is not a Git repository"                  |
| Site to runtime: `node -p 6*7`                 | –                  | 403. The command rules forbid inline code, as intended                            |

The Git status has the HTTP status 502, because the new workspace has no repository. The text exists only in the runtime, so it proves the complete way.

**Stable:** the runtime kept the same connection to the Worker from 10:27:41 to 10:31:12 UTC, more than three minutes. The command and the Git status were repeated at the end, with the same results.

**Sandbox:** user 10001, no network, 1 GiB of memory, 256 processes, no capabilities, not privileged. Only the folder of this workspace is mounted.

**No AI request was made.** The processor had 49 °C before Docker, and between 56 and 73 °C during the gate.

## The browser question

The plan asked whether a browser lets the HTTPS site reach `http://127.0.0.1`. **Yes, after a permission.** This was read with Chromium 153 on the published site:

| Permission for local network access | Result                                                      |
| ----------------------------------- | ----------------------------------------------------------- |
| Not given                           | Blocked by the browser. No request reaches the runtime      |
| Given                               | Health 200, pairing status 200, files 401 without a pairing |

So it is not blocked as mixed content. The browser of the desktop app blocked the first requests too, and allowed them after a reload.

## Limits

- **No bug fix is verified by this gate.** BUG-026 stays open.
- One person, one Windows computer. The prompt of an ordinary Chrome, Brave or Firefox was not tried.
- The first start of a sandbox took about 14 seconds, with 619 MB of free memory. Later commands took about one second.
- The runtime dialog of the site shows the start command for development. On staging, only `staging:runtime` may be used.
- The check of the test browser found that gate 6 cannot pass yet, see [BUG-045](../bugs.md#bug-045--the-hosted-tests-cannot-reach-the-local-runtime) and the [gate 6 plan](gate-6-plan.md).
