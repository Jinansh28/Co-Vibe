# Verification of the 37 fixes of 2026-12-27

**Result:** all 37 are verified locally and in Linux CI. **27 are verified on staging**, 15 of them by a direct check and 12 by hand. The other 10 are not verified there.

- **Local and CI:** the tests of these rows pass locally and in the [CI run of `257d6a9`](https://github.com/Jinansh28/Co-Vibe/actions/runs/52118677114). That is `172490e` with one later change to a workflow file. They passed again with the later fixes in the [run of `48a6b83`](https://github.com/Jinansh28/Co-Vibe/actions/runs/52142525824).
- **Two rows are different.** BUG-085 had no test of its own at first, only a measurement of the built files. Since then, the build fails if the first page would load the editor. For BUG-086, the tests check only the setting. The logs were read on staging on 2026-12-29: 1,539 entries of the last 24 hours contain `/room`, whose requests carry a token, and none of all entries contains `token=`. A full room entry has its address without the query.
- **Direct** means that the scenario of the bug itself was tried on staging. Gate 6 passed twice with all 37 fixes. Except for the new hosted test, that is only an indirect check: it shows that what these tests cover still works.
- **Runtime** fixes run on the computer of a person, not on the staging Worker. "On staging" then means the real runtime, connected to the staging Worker and used from the staging site.
- The descriptions and causes are in [bugs.md](../bugs.md#bug-058-to-bug-092--findings-of-2026-12-27).

| Bug     | How to reproduce                                                                | Commit               | Regression test                                                           | Local  | CI     | Staging                                     | Remaining risk                                     |
| ------- | ------------------------------------------------------------------------------- | -------------------- | ------------------------------------------------------------------------- | ------ | ------ | ------------------------------------------- | -------------------------------------------------- |
| BUG-052 | Take the editor role from a person whose runtime is connected, and give it back | `ffefa28`            | `pairing.test.ts`                                                         | Passed | Passed | **By hand**, 2026-12-29                     | Seen on staging before. Needs two people           |
| BUG-053 | Cancel a task while an approved command runs                                    | `ffefa28`            | `operationGate.test.ts`, `operations.test.ts`                             | Passed | Passed | **Direct**, 2026-12-29                      | Order of events is simulated                       |
| BUG-058 | Send the local runtime a request that is not valid                              | `ffefa28`            | `pairing.test.ts`                                                         | Passed | Passed | **Direct**, 2026-12-29                      | None known                                         |
| BUG-059 | Save a file of 600 KB with Hindi text                                           | `ffefa28`            | `pairing.test.ts`                                                         | Passed | Passed | **By hand**, 2026-12-28                     | A request above 32 MB is refused                   |
| BUG-060 | Create a file with a name that exists                                           | `ffefa28`            | `pairing.test.ts`                                                         | Passed | Passed | **By hand**, 2026-12-28                     | None known                                         |
| BUG-061 | Send file requests with unusual values                                          | `ffefa28`            | `pairing.test.ts`                                                         | Passed | Passed | **Direct**, 2026-12-29                      | None known                                         |
| BUG-062 | Run a command that prints for a long time                                       | `ffefa28`            | `streamBuffer.test.ts`                                                    | Passed | Passed | **By hand**, 2026-12-28                     | The middle of a very long output is dropped        |
| BUG-063 | Print a value that must be hidden, split over two pieces of output              | `ffefa28`            | `streamBuffer.test.ts`                                                    | Passed | Passed | **Direct**, 2026-12-29                      | Only known patterns are hidden                     |
| BUG-064 | Let every repair of the agent fail                                              | `ffefa28`            | `regressions.test.ts`                                                     | Passed | Passed | Open                                        | The AI is simulated                                |
| BUG-065 | Accept one part of a change in a file with Windows line ends                    | `ffefa28`            | `regressions.test.ts` with real Git                                       | Passed | Passed | **Direct**, 2026-12-29                      | None known                                         |
| BUG-066 | Two people open a new file at the same moment                                   | `226c6f1`            | `roomFill.test.ts`, `roomPersistence.test.ts`, `useCollaboration.test.ts` | Passed | Passed | **Direct**, 2026-12-28                      | A page from before the fix is not protected        |
| BUG-067 | Fill the browser storage with agent history, then type without a connection     | `048fdab`            | `unsavedCopy.test.ts`                                                     | Passed | Passed | Open                                        | The browser decides about its storage              |
| BUG-068 | Press Run on a C or Python file                                                 | `048fdab`, `8059860` | `AppLayout.test.tsx`                                                      | Passed | Passed | **By hand**, 2026-12-28                     | These languages are not supported. Run says so     |
| BUG-069 | Start two commands at once in a new workspace                                   | `ffefa28`            | `workspaceSandbox.test.ts` with real Docker, `dockerManager.test.ts`      | Passed | Passed | **Direct**, 2026-12-29                      | None known                                         |
| BUG-070 | Press Run while saving fails                                                    | `048fdab`            | `AppLayout.test.tsx`                                                      | Passed | Passed | Open                                        | None known                                         |
| BUG-071 | List more than 50 agent tasks                                                   | `bcc79a8`            | `databaseErrors.test.ts`                                                  | Passed | Passed | **Direct**, 2026-12-28                      | Older tasks are not listed                         |
| BUG-072 | Disconnect GitHub while the database fails                                      | `bcc79a8`            | `databaseErrors.test.ts`                                                  | Passed | Passed | Not possible: staging cannot fail on demand | The database is simulated                          |
| BUG-073 | Close the page while a command starts                                           | `ffefa28`            | `pairing.test.ts`                                                         | Passed | Passed | **Direct**, 2026-12-29                      | None known                                         |
| BUG-074 | Look at the avatar of a person with two names                                   | `048fdab`, `b76d8f5` | `PresencePanel.test.tsx`                                                  | Passed | Passed | Open                                        | Appearance only                                    |
| BUG-075 | Open the sign-in page on a slow connection                                      | `048fdab`            | `LoadBoundary.test.tsx`                                                   | Passed | Passed | **Direct**, 2026-12-27                      | The movement itself was not watched                |
| BUG-076 | Sign out while the service cannot be reached                                    | `048fdab`            | `ProjectsPage.test.tsx`                                                   | Passed | Passed | Open                                        | None known                                         |
| BUG-077 | List the files of a very large project                                          | `048fdab`            | `useFiles.test.ts`                                                        | Passed | Passed | Open                                        | The problem was never reproduced                   |
| BUG-078 | Join a project twice at the same moment                                         | `bcc79a8`            | `supabaseProjectService.test.ts`                                          | Passed | Passed | **Direct**, 2026-12-28                      | None known                                         |
| BUG-079 | Let an Ollama model send arguments that cannot be read                          | `ffefa28`            | `regressions.test.ts`                                                     | Passed | Passed | Not applicable: staging uses Gemini         | Not tried with a real Ollama                       |
| BUG-080 | Reconnect a browser that has nothing new                                        | `bcc79a8`            | `roomPersistence.test.ts`                                                 | Passed | Passed | Open                                        | Only a count of saved rows shows it                |
| BUG-081 | Send a normal request with the token in the address                             | `bcc79a8`            | `auth.test.ts`                                                            | Passed | Passed | **Direct**, 2026-12-28                      | WebSocket addresses of browsers still need it      |
| BUG-082 | Print more than 5,000 pieces of output                                          | `048fdab`            | `useTerminalStore.test.ts`                                                | Passed | Passed | **By hand**, 2026-12-28                     | Older output is dropped                            |
| BUG-083 | Ask the agent for a file in a new folder                                        | `ffefa28`            | `regressions.test.ts`                                                     | Passed | Passed | **By hand**, 2026-12-28                     | None known                                         |
| BUG-084 | Let the agent repair a file that it changed                                     | `ffefa28`            | `regressions.test.ts`, `retrieval.test.ts`                                | Passed | Passed | Open                                        | None known                                         |
| BUG-085 | Open the sign-in page and look at the downloads                                 | `048fdab`            | A check in `vite.config.ts` during each build                             | Passed | Passed | **Direct**, 2026-12-27                      | None known                                         |
| BUG-086 | Look at the logs of the hosted Worker                                           | `4418553`            | `staging.test.ts`, `production.test.ts`                                   | Passed | Passed | **By hand**, 2026-12-29                     | Only the last 24 hours were searched               |
| BUG-087 | Stop a command that is still starting                                           | `0cf2d66`            | `processManager.test.ts`                                                  | Passed | Passed | **By hand**, 2026-12-28                     | Docker is simulated for this moment                |
| BUG-088 | Use an e-mail address that belonged to another account                          | `9d83b28`            | `supabaseProjectService.test.ts`                                          | Passed | Passed | **Direct**, 2026-12-29                      | Needs an account whose address changes             |
| BUG-089 | Create a project and look at its code                                           | `9d83b28`            | `projectMembers.test.ts`                                                  | Passed | Passed | **Direct**, 2026-12-28                      | Old codes stay valid until the owner replaces them |
| BUG-090 | Two people with Windows and Linux edit one file                                 | `961ff67`            | `lineEndings.test.ts`                                                     | Passed | Passed | **By hand**, 2026-12-29                     | Needs two systems, or files with both line ends    |
| BUG-091 | Press Run on a TypeScript file                                                  | `172490e`            | `AppLayout.test.tsx`, `commandPolicy.test.ts`                             | Passed | Passed | **By hand**, 2026-12-28                     | Tried by hand in a real container                  |
| BUG-092 | Type a command that is not allowed                                              | `172490e`            | `executeCommand.test.ts`                                                  | Passed | Passed | **By hand**, 2026-12-28                     | None known                                         |

## Direct checks on staging

These two on 2026-12-27 with `172490e`, in the built-in browser, without signing in. The other five are in the next section.

- **BUG-085:** the sign-in page downloaded five files, together about 167 kB compressed. None of them contains the code editor.
- **BUG-075:** every animation that the style sheets of this page use is defined in them.

## The new hosted test

`hosted-recent-fixes` passed on staging on 2026-12-28 with `ba8f260`, see the [report](gate-6l-report.md). It tries the scenarios of BUG-066, BUG-071, BUG-078, BUG-081 and BUG-089 with disposable accounts, and the limit for wrong collaboration codes.

## Checks by hand on 2026-12-28

The owner did part A of the [checklist](gate-7-and-9-checklist.md) with the site, Worker and runtime of `fbfd77e`, on Windows with Brave. Nine of ten checks passed, as reported by the owner: BUG-059, BUG-060, BUG-062, BUG-068, BUG-082, BUG-083, BUG-087, BUG-091 and BUG-092.

- **BUG-074** was not tried, because the test account has no name.
- **BUG-062:** the runtime kept working after 3.7 MB of output. Its memory was not measured.
- **The first check for BUG-082 did not count.** Its command reached another limit first. A better command passed.
- **Found on the way:** [BUG-098](../bugs.md#bug-098--the-notice-about-too-much-output-is-repeated) and [BUG-099](../bugs.md#bug-099--the-runtime-is-shown-as-disconnected-on-a-slow-connection).

## Checks by hand in gate 7

On 2026-12-29, two people checked BUG-052 and BUG-090 with `2ca7be2`, and both passed. Still open: BUG-074 needs an account with a name, and BUG-088 an account that changes its address.

## The 18 open fixes, 2026-12-29

These tests try the scenario of the bug from outside, not only one function. "Real" means the shipped program. "Prepared" means that `hosted-runtime-fixes` tries it on staging as soon as the owner starts the hosted tests. BUG-064, BUG-079 and BUG-084 are not in it: they need a model that fails on purpose, and staging uses a real one. All of them passed in Linux CI with `35c8317` ([run](https://github.com/Jinansh28/Co-Vibe/actions/runs/52400289208)). Eight of them passed on staging on 2026-12-29, see the [report](final-check-report.md).

| Bug     | Test of the scenario                                    | On staging             | What stays open                                                |
| ------- | ------------------------------------------------------- | ---------------------- | -------------------------------------------------------------- |
| BUG-053 | `runtimeFixes.test.ts`, real runtime and Docker         | **Direct**, 2026-12-29 | The AI is scripted                                             |
| BUG-058 | `runtimeFixes.test.ts`, real runtime and Docker         | **Direct**, 2026-12-29 | None known                                                     |
| BUG-061 | `runtimeFixes.test.ts`, real runtime and Docker         | **Direct**, 2026-12-29 | None known                                                     |
| BUG-063 | `runtimeFixes.test.ts`, real runtime and Docker         | **Direct**, 2026-12-29 | Unusual timing of the output                                   |
| BUG-064 | `runtimeFixes.test.ts`, real runtime and Docker         | No                     | The AI is scripted                                             |
| BUG-065 | `runtimeFixes.test.ts`, real runtime and Docker         | **Direct**, 2026-12-29 | None known                                                     |
| BUG-067 | `failure-handling.spec.ts`, real browser                | No                     | The service is simulated                                       |
| BUG-069 | `runtimeFixes.test.ts`, real runtime and Docker         | **Direct**, 2026-12-29 | None known                                                     |
| BUG-070 | `failure-handling.spec.ts`, real browser                | No                     | The service is simulated                                       |
| BUG-072 | `faults.test.ts`, real Worker, simulated database       | Not possible           | A failure of the hosted database is not caused on purpose      |
| BUG-073 | `runtimeFixes.test.ts`, real runtime and Docker         | **Direct**, 2026-12-29 | None known                                                     |
| BUG-074 | Component test only                                     | No                     | Appearance only. Needs an account with two names               |
| BUG-076 | `failure-handling.spec.ts`, real browser                | No                     | The text is misleading, see BUG-102                            |
| BUG-077 | Unit test only                                          | No                     | The problem was never reproduced                               |
| BUG-079 | `runtimeFixes.test.ts`, real runtime and Docker         | No                     | A scripted model with the protocol of Ollama, not a real one   |
| BUG-080 | `faults.test.ts`, real Worker                           | No                     | Counted in the local room, not visible from outside on staging |
| BUG-084 | `runtimeFixes.test.ts`, real runtime and Docker         | No                     | The first fix did not work here. Fixed again in `2e2290e`      |
| BUG-088 | `runtimeFixes.test.ts`, real Worker, simulated database | **Direct**, 2026-12-29 | None known                                                     |

- **BUG-084 was not fixed in the product.** Only this kind of test could show it, see [bugs.md](../bugs.md#bug-084-second-part--the-fix-did-not-work-in-the-shipped-runtime).
- **BUG-074 and BUG-077** affect the appearance and very large projects only. They do not stop a release.
- **Way back to `a949efd`:** `rollback.test.ts` runs the exact production version and the new one in turns on the same stored rooms. Short texts, texts of 3 MB, edits without a connection and collaboration codes survive both directions. It is a simulation on one computer. The rehearsal on staging is prepared.
