# Gate 6 plan: hosted tests

**Passed on 2026-12-25 with `d6a74e7`:** steps 6i and 6j are done, 11 of 11 tests passed, see the [report](gate-6j-report.md). Everything below is the plan and the history before that.

**Status:** 2026-12-24. Step 6a was approved and is done: the defect of the tests, [BUG-045](../bugs.md#bug-045--the-hosted-tests-cannot-reach-the-local-runtime), is corrected in `84cfa9f`. Step 6b was approved, run and passed, see the [report](gate-6b-report.md): staging runs that commit. **Step 6c, the hosted tests, was approved and run, and did not pass:** 5 of 9 passed, see the [report](gate-6-report.md). Four failed while pairing, most likely because of [BUG-046](../bugs.md#bug-046--a-computer-with-a-slightly-slow-clock-cannot-pair). It is fixed in `000f2e7`. **Step 6d was approved, run and passed**, see the [report](gate-6d-report.md): staging runs that commit. **Step 6e, all 9 tests again, was approved and run, and did not pass:** 6 passed, 1 failed because of an outdated line in the test ([BUG-047](../bugs.md#bug-047--a-hosted-test-expects-the-former-answer-to-a-repeated-approval)), and 2 did not run, see the [report](gate-6e-report.md). Every pairing succeeded. Step 6f was approved: the test is corrected, and its review steps now also run locally. **2026-12-25:** the owner chose `87a49a1` for step 6g instead of `279a12b`, and it was run and passed, see the [report](gate-6g-report.md). The owner then decided that no hosted test runs before BUG-049 is fixed completely and that version is on staging. So step 6h was never run, and steps 6i and 6j replace it, see [below](#steps-6i-and-6j-with-d6a74e7). Neither is approved.

## Order

| Step | What happens                                                                                    | Changes something remote?                  | Approval     |
| ---- | ----------------------------------------------------------------------------------------------- | ------------------------------------------ | ------------ |
| 6a   | Correct the tests, run the local checks, push, and wait for Linux CI. This is the new candidate | Only the branch and the draft pull request | Done         |
| 6b   | Publish the Worker and the site from the new candidate, with the steps of gates 3 and 4         | **Yes**                                    | Done         |
| 6c   | `staging:test:leftovers`, then `staging:test`, then `staging:test:leftovers`                    | **Yes**, test data                         | Run, failed  |
| 6d   | Publish the Worker and the site from the commit with the fix for BUG-046                        | **Yes**                                    | Done         |
| 6e   | Repeat 6c completely, with the runtime of the new commit                                        | **Yes**, test data                         | Run, failed  |
| 6f   | Correct the test and the stop rule of the helper, run the checks, push, and wait for Linux CI   | Only the branch and the draft pull request | Done         |
| 6g   | Publish the Worker and the site from `87a49a1`, with BUG-048 and the first fix for BUG-049      | **Yes**                                    | Done         |
| 6h   | Hosted tests with `87a49a1`                                                                     | –                                          | Replaced     |
| 6i   | Publish the Worker and the site from `d6a74e7`, with the complete fix for BUG-049               | **Yes**                                    | Done         |
| 6j   | All 11 hosted tests                                                                             | **Yes**, test data                         | Done, passed |

## Steps 6i and 6j with `d6a74e7`

**Reviewed against `87a49a1`, which staging runs.** Product changes: how the Worker creates and lists workspaces, one optional field of that request, and the website that sends it. Nothing changed in the migrations, the Worker's configuration, the Durable Objects, the runtime, the dependencies, the headers or the workflows. So the database stays as it is, and going back to `87a49a1` stays possible.

- Linux CI passed for exactly this commit: [run](https://github.com/Jinansh28/Co-Vibe/actions/runs/51743973612).
- A clean folder has exactly this commit. **Its dependencies, packages and site are not built yet:** on 2026-12-25 the computer stopped the installation at 92 °C, and had 96 °C at 15 % load afterwards. The owner's command does all of it with cooling pauses, repeats the rehearsal, and changes nothing on staging before the names are typed. If the computer stays too hot, it stops and says so.
- A rehearsal of the publication with a simulated Cloudflare gave all 19 expected results, 4 of them for going back to `87a49a1`. It used the same commit in another folder, and a stand-in for the site.
- **Not tested:** the website of `87a49a1` together with the new Worker, see below. The temperature did not allow it. What is written there follows from the code and from the tests of requests without the new field.

**In between, two versions meet.** The Worker is published first, so the website of `87a49a1` talks to the new Worker for a few minutes. That website does not send the new field, so two first visits at the same moment can add an empty second workspace. Both people still open the first one. Going back puts the site back first, so the same pair meets again. An older Worker would ignore the new field.

**11 tests instead of 9.** The checks for [BUG-048](../bugs.md#bug-048--an-unfinished-ai-answer-is-reported-as-a-completed-task) and [BUG-049](../bugs.md#bug-049--two-people-can-end-up-in-different-workspaces-of-one-project) belong to this commit, so `staging:test` runs them itself. They make no AI request.

**What they do not show.** Gemini's answers are scripted, and the two people are two browsers on one computer. Gate 7 stays necessary for both.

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

- [x] A staging-only Gemini key with a spending limit.
- [x] The `sb_secret_` key for tests, made on 2026-12-23. It is typed into a hidden prompt.
- [x] The word `staging`, typed when the target is shown.

## Passes when

11 of 11 tests pass, none is skipped or repeated, and the leftover check names nothing except the account of gate 5.

## Risks

| Risk                                            | What limits it                                                                                                                      |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| The AI model does not follow the instruction    | Three attempts. After that the test fails, and it is reported as failed                                                             |
| Test data stays behind after a crash            | The journal names it. Cleanup deletes exact IDs only, after a typed confirmation                                                    |
| The computer gets too hot or runs out of memory | One test at a time, nothing else running. Stop above 90 °C. On 2026-12-24, small checks already reached 96 °C, so start below 65 °C |
| A key appears in a report                       | The report keeps only names, results and times                                                                                      |

A failed test is not repeated until it passes. Find the cause first.
