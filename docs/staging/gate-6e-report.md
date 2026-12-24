# Step 6e report: hosted tests with the fix for BUG-046

**Result:** NOT PASSED, 2026-12-24, 18:07 to 18:13 UTC. Of 9 hosted tests, 6 passed, 1 failed and 2 did not run. Staging runs `000f2e7`, and the tests and the runtime came from the same commit. Production stays NO-GO.

**The failure is in the test, not in the product** ([BUG-047](../bugs.md#bug-047--a-hosted-test-expects-the-former-answer-to-a-repeated-approval)). **BUG-046 did not appear again:** every pairing succeeded, on a computer that was 0.86 seconds behind before the run and 0.83 seconds after it.

## Results

| Hosted test                                                                       | First run (`84cfa9f`) | This run (`000f2e7`) | Seconds |
| --------------------------------------------------------------------------------- | --------------------- | -------------------- | ------- |
| hosted Worker reports writes that the database refused                            | Passed                | Passed               | 34.5    |
| hosted room keeps the last saved version of a large document                      | Passed                | Passed               | 120.8   |
| hosted room refuses a member who is removed while editing                         | Passed                | Passed               | 29.3    |
| hosted Supabase same-browser BUG-024 acceptance with dedicated accounts           | Passed                | Passed               | 30.4    |
| hosted grants keep two runtimes, their AI tools and approvals apart               | Failed, pairing       | **Passed**           | 43.8    |
| hosted Worker sends Git and approvals to the right runtime                        | Failed, pairing       | **Passed**           | 50.6    |
| hosted identities, real Worker room and local runtime pairing                     | Failed, pairing       | **Failed**, later    | 91.2    |
| hosted membership downgrade revokes an existing issued runtime grant              | Failed, pairing       | **Did not run**      | –       |
| hosted room denies document writes from a connection opened before role downgrade | Passed                | **Did not run**      | –       |

No test was repeated, and no assertion was changed.

## The four scenarios that failed before

- **Two runtimes apart:** passed completely. Grants, codes, AI tools, proposals and approvals of two people stayed apart, also after one runtime restarted and paired again. The AI model in this test is scripted.
- **Git and approvals to the right runtime:** passed completely. This is the acceptance test that TASK-061 names.
- **Identities, room and pairing:** passed the pairing of both people through the website, a command in the sandbox, the refusal of a command that is not allowed, a Git status through the Worker (200), editing by two people, reconnecting, and a private project that stayed private. With the real Gemini model, a proposal was made, reviewed by a second person and rejected, and another one was approved and written to the file. It then failed at the repeated approval. The last AI step, a proposal that became outdated, was **not reached**. The checks after it passed: a viewer cannot pair or write, and an old grant is refused with 403.
- **Downgrade revokes a grant:** did not run. The check at the end of the test above shows the same rule for one grant, but does not replace this test.

## Why one test failed

Person A approved a change. Person B approved the same change again. The test expected 404, and the runtime answered 200.

- **This answer is a decision.** Since `0455582` ([ADR-017](../architecture.md)), the runtime remembers an applied change and answers a repeated approval with the known result. The local tests expect that. This line of the hosted test is older, and nobody had reached it since.
- **Checked with the code of `000f2e7`,** with a Git repository and two people, for a patch and for a whole file:

| After the first approval                     | Answer      | The file                  |
| -------------------------------------------- | ----------- | ------------------------- |
| The other person approves again              | 200         | Unchanged                 |
| Again, after somebody edited the file        | 200         | Keeps the later edit      |
| Again, after the file was put back           | 200         | Not applied a second time |
| Both approve another change at the same time | 200 and 200 | Applied once              |
| The other person rejects it afterwards       | 409         | Unchanged                 |
| A person without access approves again       | 403, 401    | Unchanged                 |

This was a local check with a throwaway test. The hosted run shows only the answer 200.

## Why two tests did not run

The owner asked to stop at a security failure. The local helper outside the repository stops when something was allowed that had to be refused. It took "expected 404, received 200" for that. **This was a false alarm of the helper.** The stop itself worked: the failed test removed its accounts first, no other test started, and the report was written.

## What the tests measured

- **Failed writes:** 6 writes refused by the database, all reported.
- **Large document:** saved up to 6,900,029 bytes, refused at 7,900,029 bytes with a warning, and restored.
- **Removed member:** 13 edits after the removal were refused, and the connection closed after 192 ms. One measurement, not the p95 that BUG-026 needs.

## AI, test data and temperature

| Item           | Result                                                                                                                                                                        |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Spending limit | Given by the owner before the start: 1 US dollar a month. The helper did not check it with Google                                                                             |
| Gemini         | 2 agent runs of at most 9, 6 requests of at most 45, all answered with 200. 3,030 input and 144 output tokens, at most $0.0013. Both proposals succeeded at the first attempt |
| Test data      | 13 accounts, 9 projects and 6 workspaces were recorded and removed by exact ID. The check afterwards found nothing except the account of gate 5, which stays until gate 10    |
| Temperature    | At most 84 °C. The run waited until the computer was below 65 °C                                                                                                              |

## Next

1. Correct the check of the repeated approval, so that it demands more than before: the same answer, an unchanged file after a later edit, and 409 for a rejection. Correct the rule of the helper.
2. That is a new commit, so staging must get it too, although the product is the same.
3. Run all 9 hosted tests again. Each step needs the owner's approval.
