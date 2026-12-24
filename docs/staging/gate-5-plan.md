# Gate 5 plan: pair one computer

**Status:** Approved, run and passed on 2026-12-24, see the [report](gate-5-report.md). The text below is the plan as it was before. Gate 5 starts the runtime of the candidate `31c2316` on the owner's computer and connects it to one test workspace. Nothing is deployed, and production is not contacted.

## What it changes

| Where           | Change                                                                                                      |
| --------------- | ----------------------------------------------------------------------------------------------------------- |
| Staging sign-in | One test account. Public sign-up is off and there is no account yet, so the owner creates it in Supabase    |
| Staging data    | One project and one workspace, created on the site, and what the pairing saves                              |
| This computer   | Docker is started. The runtime listens on `127.0.0.1:7891` and may write only to its empty workspace folder |
| Costs           | None. No AI request belongs to this gate                                                                    |

## Ready

- [x] Worker, site and runtime are the same commit, and the runtime is built.
- [x] The guard accepts the runtime file. It names the staging Worker, the staging site and port 7891, and no `.env` file is near.
- [x] The AI setting names the free local model on this computer. **A Gemini key is not needed before gate 6.** When it is filled in, it takes priority and can cost money.
- [ ] Docker runs, and `node:22-bookworm-slim` is present. Checked at the start of the gate.
- [ ] Old `covibe-sandbox-…` containers are listed, and removed by exact name if there are any.
- [ ] The test account exists.

## Steps

1. Start Docker. List the containers, and check the image and the port.
2. The owner creates the account in the Supabase dashboard of `co-vibe-staging`: **Authentication**, **Users**, **Add user**. Address `covibe-staging-manual-1@example.invalid`, a new password from a password manager, and **Auto Confirm User** on. The password is given to nobody.
3. The owner starts `staging:runtime` in a terminal and waits for `Listening on http://127.0.0.1:7891`.
4. The owner opens the staging site, signs in, and creates a project and a workspace called `gate-5`.
5. The owner opens the runtime dialog and presses **Connect Runtime**. **Do not use the start command shown in that dialog.** It is for development and skips the staging checks.
6. If the browser asks whether the site may contact devices on this computer or network, allow it for the staging site only.
7. The terminal asks for the code. Compare the workspace, then type the six digits from the site. The code works once and for five minutes.

**Passes when** the site shows **Connected**, still does after a minute, and the terminal shows no error.

## Risks

| Risk                                                           | What limits it                                                                                                                              |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| The browser blocks the call from the HTTPS site to `127.0.0.1` | Not known yet, and **the main question of this gate**. All local features need it. If it fails, stop and record the browser and its message |
| A paired site can run commands in the sandbox on this computer | One account, one workspace, an empty folder, and the terminal must confirm. Agent commands need their own approval                          |
| The development runtime is paired by mistake                   | It uses another port, and the staging site calls only 7891                                                                                  |
| The hand-made account stays behind                             | Its address has the test prefix, so the leftover check lists it. No journal knows it, so it is removed by hand                              |

## Stop and undo

Stop if the runtime names another Worker, if the workspace in the terminal is not the one on the site, or if a secret appears.

1. Press **Disconnect** on the site, then Ctrl+C in the terminal. The keys of the runtime exist only in its memory, so the pairing cannot be used again. A grant ends after 24 hours at the latest.
2. Keep the account and project for gate 7. Delete them in gate 10, or earlier if the gates end here.

## What gate 5 does not prove

It shows that one person can sign in and pair on one computer. It verifies no bug fix. BUG-026 stays open, and production stays NO-GO.
