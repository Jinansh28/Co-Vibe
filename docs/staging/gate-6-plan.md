# Gate 6 plan: hosted tests

**Status:** 2026-12-24. Step 6a was approved and is done: the defect of the tests, [BUG-045](../bugs.md#bug-045--the-hosted-tests-cannot-reach-the-local-runtime), is corrected in `84cfa9f`. Step 6b was approved, run and passed, see the [report](gate-6b-report.md): staging runs that commit. **Step 6c, the hosted tests, was approved and run, and did not pass:** 5 of 9 passed, see the [report](gate-6-report.md). Four failed while pairing, most likely because of [BUG-046](../bugs.md#bug-046--a-computer-with-a-slightly-slow-clock-cannot-pair). It is fixed in `000f2e7`. **Step 6d was approved, run and passed**, see the [report](gate-6d-report.md): staging runs that commit. **Step 6e, all 9 tests again, was approved and run, and did not pass:** 6 passed, 1 failed because of an outdated line in the test ([BUG-047](../bugs.md#bug-047--a-hosted-test-expects-the-former-answer-to-a-repeated-approval)), and 2 did not run, see the [report](gate-6e-report.md). Every pairing succeeded. Step 6f was approved: the test is corrected, and its review steps now also run locally. **2026-12-25:** the owner chose `87a49a1` for step 6g instead of `279a12b`. It is prepared, see [below](#steps-6g-and-6h-with-87a49a1). Publishing it and step 6h are not approved.

## Order

| Step | What happens                                                                                    | Changes something remote?                  | Approval    |
| ---- | ----------------------------------------------------------------------------------------------- | ------------------------------------------ | ----------- |
| 6a   | Correct the tests, run the local checks, push, and wait for Linux CI. This is the new candidate | Only the branch and the draft pull request | Done        |
| 6b   | Publish the Worker and the site from the new candidate, with the steps of gates 3 and 4         | **Yes**                                    | Done        |
| 6c   | `staging:test:leftovers`, then `staging:test`, then `staging:test:leftovers`                    | **Yes**, test data                         | Run, failed |
| 6d   | Publish the Worker and the site from the commit with the fix for BUG-046                        | **Yes**                                    | Done        |
| 6e   | Repeat 6c completely, with the runtime of the new commit                                        | **Yes**, test data                         | Run, failed |
| 6f   | Correct the test and the stop rule of the helper, run the checks, push, and wait for Linux CI   | Only the branch and the draft pull request | Done        |
| 6g   | Publish the Worker and the site from `87a49a1`, with BUG-048 and BUG-049                        | **Yes**                                    | **Needed**  |
| 6h   | Repeat all 9 tests, then two more checks for BUG-048 and BUG-049                                | **Yes**, test data                         | **Needed**  |

## Steps 6g and 6h with `87a49a1`

**Reviewed against `000f2e7`, which staging runs.** Product changes: the order of the workspace list (Worker), opening a project (site), and the handling of unfinished AI answers (runtime). Nothing changed in the migrations, the Worker's configuration, the Durable Objects, the protocol, the dependencies, the headers or the workflows. So the database stays as it is, and going back to `000f2e7` stays possible.

- Linux CI passed for exactly this commit: [run](https://github.com/Jinansh28/Co-Vibe/actions/runs/51704856294).
- The clean folder has the locked dependencies and the compiled packages. The site is not built yet, because of the temperature. The owner's command builds it with cooling pauses, and changes nothing on staging before the names are typed.
- A rehearsal of that command with a simulated Cloudflare gave all 19 expected results, 4 of them for going back.

**Two more checks.** `staging:test` runs only the tests of the deployed commit, and `87a49a1` has 9. The checks for BUG-048 and BUG-049 are newer. For this commit, the owner's helper runs copies of them after the 9 tests, against the code of `87a49a1`. From the next candidate on, they are tests 10 and 11. They make no AI request.

**What they do not show.** Gemini's answers are scripted, and the two people are two browsers on one computer. The [gap of BUG-049](../bugs.md#bug-049--two-people-can-end-up-in-different-workspaces-of-one-project) cannot be forced there. Gate 7 stays necessary for both.

## Why 6b was needed

**The product does not need it. The proof of the tested commit does.**

- **The product is the same.** Compared with the deployed `31c2316`, Git has identical content for `apps`, `packages`, `config`, `infrastructure`, the dependencies, and the scripts that build and publish the Worker and the site. Only documents, tests, the code of `staging:test` and the hosted-test job of `staging.yml` differ.
- **The check refuses it anyway.** `staging:test` demands that the Worker and the site report exactly the commit of the tests. Tried read-only against staging: `31c2316` is accepted, a newer commit is refused with exit code 3 for both.
- **There is no way around it without a weaker rule.** The corrected tests are not in `31c2316`. The check would have to accept a different commit if the "relevant" files are the same. Somebody would have to maintain that list, and a missing entry would go unnoticed.

So the exact check stayed, and the same product was published once more under the new commit.

**Start the tests from the clean folder at `000f2e7`, not from the branch.** Later commits change only documents, but the check refuses them too.

## What 6c and 6e do

- 9 tests in 5 files, one after the other. They create their own accounts, projects and workspaces, write each one to a journal before creating it, and delete them by exact ID.
- **It makes real AI requests.** One test asks `gemini-3.5-flash-lite` for three small file changes and allows three attempts for each, so 3 to 9 short agent runs. Each run needs several requests. Google decides what they cost, so use a key with a low spending limit. The free local model does not replace it: the test asks for Gemini by name.
- It needs port 7891, so the runtime of gate 5 must be stopped. The command checks this first, together with Docker, the digest of the image and the test browser. If one is missing, it stops before it creates an account.

## Needed from the owner

- [ ] A staging-only Gemini key with a spending limit.
- [ ] The `sb_secret_` key for tests, made on 2026-12-23. It is typed into a hidden prompt.
- [ ] The word `staging`, typed when the target is shown.

## Passes when

9 of 9 tests pass, none is skipped or repeated, both checks for BUG-048 and BUG-049 pass, and the leftover check names nothing except the account of gate 5.

## Risks

| Risk                                            | What limits it                                                                                                                      |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| The AI model does not follow the instruction    | Three attempts. After that the test fails, and it is reported as failed                                                             |
| Test data stays behind after a crash            | The journal names it. Cleanup deletes exact IDs only, after a typed confirmation                                                    |
| The computer gets too hot or runs out of memory | One test at a time, nothing else running. Stop above 90 °C. On 2026-12-24, small checks already reached 96 °C, so start below 65 °C |
| A key appears in a report                       | The report keeps only names, results and times                                                                                      |

A failed test is not repeated until it passes. Find the cause first.
