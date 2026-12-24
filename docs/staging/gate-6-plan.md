# Gate 6 plan: hosted tests

**Status:** Prepared on 2026-12-24. **Not approved and not run. It cannot pass on the candidate `31c2316`,** because the tests themselves have a defect, [BUG-045](../bugs.md#bug-045--the-hosted-tests-cannot-reach-the-local-runtime). The product is not affected.

## Order

| Step | What happens                                                                                    | Changes something remote?                  | Approval |
| ---- | ----------------------------------------------------------------------------------------------- | ------------------------------------------ | -------- |
| 6a   | Correct the tests, run the local checks, push, and wait for Linux CI. This is the new candidate | Only the branch and the draft pull request | Needed   |
| 6b   | Publish the Worker and the site from the new candidate, with the steps of gates 3 and 4         | **Yes**                                    | Needed   |
| 6c   | `staging:test:leftovers`, then `staging:test`, then `staging:test:leftovers`                    | **Yes**, test data                         | Needed   |

6b is needed although the product code stays the same: the tests refuse a Worker or site from another commit than their own. That rule is not weakened.

## What 6c does

- 9 tests in 5 files, one after the other. They create their own accounts, projects and workspaces, write each one to a journal before creating it, and delete them by exact ID.
- **It makes real AI requests.** One test asks `gemini-3.5-flash-lite` for three small file changes and allows three attempts for each, so 3 to 9 short agent runs. Each run needs several requests. Google decides what they cost, so use a key with a low spending limit. The free local model does not replace it: the test asks for Gemini by name.
- It needs port 7891, so the runtime of gate 5 must be stopped.

## Needed from the owner

- [ ] A staging-only Gemini key with a spending limit.
- [ ] The `sb_secret_` key for tests, made on 2026-12-23. It is typed into a hidden prompt.
- [ ] The word `staging`, typed when the target is shown.

## Passes when

9 of 9 tests pass, none is skipped or repeated, and the leftover check names nothing except the account of gate 5.

## Risks

| Risk                                            | What limits it                                                                   |
| ----------------------------------------------- | -------------------------------------------------------------------------------- |
| The AI model does not follow the instruction    | Three attempts. After that the test fails, and it is reported as failed          |
| Test data stays behind after a crash            | The journal names it. Cleanup deletes exact IDs only, after a typed confirmation |
| The computer gets too hot or runs out of memory | One test at a time, nothing else running. Stop above 90 °C                       |
| A key appears in a report                       | The report keeps only names, results and times                                   |

A failed test is not repeated until it passes. Find the cause first.
