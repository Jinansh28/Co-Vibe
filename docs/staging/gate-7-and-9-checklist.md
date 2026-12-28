# Checklist for gates 7 and 9

**Status:** part A was done on 2026-12-28 with `fbfd77e`: A1 to A8 and A10 passed, A9 is blocked ([details](fix-verification-2026-12-27.md#checks-by-hand-on-2026-12-28)). **Parts B and C have not been run.** They need the version with BUG-099 fixed. Gate 7 [passed](gate-7-report.md) with `f8caa8c` and gate 9 [passed](gate-9-report.md) with `13e1d90`. This list repeats what the changes since then can affect, and tries fixes that were never tried on staging. The full rows are in the [plan](gate-7-to-10-plan.md). Leaving out the others is a proposal, and the owner decides.

- Use a new project without private files, and test accounts on **staging** only.
- Write down PASS, FAIL or BLOCKED for each row. A failed row stays failed: do not repeat it before the cause is known.
- Never copy a code, address, token or account into the repository.

## Accounts

Registration on staging is closed on purpose, and accounts of production do not work there. Gate 10 deleted the earlier test accounts. The owner creates new ones, one for part A and a second one for parts B and C:

1. In the Supabase dashboard, open the project `co-vibe-staging` and compare its reference with `config/staging.manifest.json`.
2. **Authentication**, **Users**, **Add user**, **Create new user**.
3. Address `covibe-staging-manual-1@example.invalid`, for the second person with `2`. A new password from a password manager, used nowhere else. **Auto Confirm User** on.
4. Sign in on the staging site with it. Leave the setting for sign-ups as it is.

These accounts are in no journal. Gate 10 deletes them by hand.

## Part A: one person, about 20 minutes

**Preparation:** start the staging runtime, open the staging site, create a project and connect the runtime. Create the file `check.js` with this text:

```js
import fs from 'node:fs';
const line = 'नमस्ते दुनिया, यह एक जाँच है';
const step = process.argv[2];
if (step === 'make') {
  fs.writeFileSync('hindi.txt', (line + '\n').repeat(9000));
  console.log('made', fs.statSync('hindi.txt').size, 'bytes');
} else if (step === 'verify') {
  const text = fs.readFileSync('hindi.txt', 'utf8');
  const right = text.split(/\r?\n/).filter((l) => l === line).length;
  console.log(
    'broken characters:',
    text.split('\uFFFD').length - 1,
    '| right lines:',
    right,
    'of 9000'
  );
} else if (step === 'long') {
  for (let i = 1; i <= 60000; i++) console.log('line', i, '.'.repeat(50));
} else if (step === 'many') {
  let i = 0;
  const timer = setInterval(() => {
    console.log('piece', ++i);
    if (i === 7000) clearInterval(timer);
  }, 2);
} else if (step === 'ends') {
  fs.writeFileSync('ends.txt', 'one\r\ntwo\nthree\r\nfour\nfive\r\nsix\n');
  console.log('made ends.txt');
} else if (step === 'wait') {
  setInterval(() => console.log('still running'), 1000);
}
```

| #   | Bug     | Steps                                                                                                                 | Passes when                                                                              |
| --- | ------- | --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| A1  | BUG-060 | Create a new file, again with the name `check.js`                                                                     | It is refused, and the text of the first file is still there                             |
| A2  | BUG-059 | Type `node check.js make` in the terminal. Open `hindi.txt`, add a word at the end, save. Type `node check.js verify` | `broken characters: 0` and `right lines: 9000 of 9000`                                   |
| A3  | BUG-082 | Type `node check.js many`, about 20 seconds                                                                           | The page stays usable, and says `[Earlier output is not shown.]` above the newest lines  |
| A4  | BUG-062 | Type `node check.js long`, then `node check.js verify`                                                                | The runtime is still connected and answers                                               |
| A5  | BUG-087 | Type `node check.js wait` and press Stop at once. Do it three times. Then type `node check.js verify`                 | Each one ends, the runtime window shows no crash, and the last command answers           |
| A6  | BUG-068 | Create `main.py` with `print(1)` and press Run                                                                        | The page says that Python files cannot run here. Nothing starts                          |
| A7  | BUG-091 | Create `hello.ts` with `const n: number = 42; console.log(n)` and press Run                                           | `42` appears within a few seconds                                                        |
| A8  | BUG-092 | Type `python --version`                                                                                               | The terminal says that the runtime does not allow it, and names what it allows           |
| A9  | BUG-074 | Look at the avatar of an account whose name has two words                                                             | It shows two letters. BLOCKED with an account from the dashboard, because it has no name |
| A10 | BUG-083 | Ask the agent: "Create the file notes/today.md with one line of text." Accept the change. Needs the Gemini key        | The folder and the file exist                                                            |

## Part B: gate 7, two people, about 30 minutes

**Preparation:** A and B use different accounts and, for B1, different networks. A owns a new project and gives B the code. Both open it.

| #   | Row, bug        | Steps                                                                                                                            | Passes when                                                                   |
| --- | --------------- | -------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| B1  | Rows 5 and 17   | Both open the new project at the same moment and type                                                                            | Both are in one room and see each other's text at once                        |
| B2  | Row 18          | Only A has a runtime. B opens A's file under "Shared, not on this computer". Both type                                           | Both see each other's text                                                    |
| B3  | BUG-090         | A types `node check.js ends` and opens `ends.txt`. B opens it too. A writes at the end of line 2, B at the end of line 5. Reload | Both words are at the right place, and both texts are equal                   |
| B4  | Row 4, BUG-093  | While B types, A makes B a viewer in "Members"                                                                                   | B's later edits reach nobody, also not after both reload                      |
| B5  | BUG-052         | Before B4, connect a runtime for B as an editor. After B4, A makes B an editor again                                             | B's page does not claim a connected runtime. After a new pairing it works     |
| B6  | Row 4           | A removes B. B tries the old code, then the new one                                                                              | B loses access at once. The old code is refused, the new one works            |
| B7  | Row 7           | Turn A's network off for two minutes, then on. Both type meanwhile                                                               | Both texts are equal and complete, and A's runtime answers again without help |
| B8  | BUG-093, saving | Both type. Both close the page at the same moment, wait two minutes and open it again                                            | The last words of both are there                                              |

BUG-088 needs an account that changes its e-mail address, and is not in this list.

## Part C: gate 9, recovery drill, about 15 minutes

Two people and the owner's Cloudflare token are needed. Follow the [steps of the plan](gate-7-to-10-plan.md#gate-9-recovery-drill).

- **Older version:** `172490e`. The version directly before the candidate has the same app, so going back to it would show nothing.
- There is no new database migration or storage migration between them.
- With `172490e`, text can arrive late in a busy project (BUG-093). That is expected during the drill.
- The commands are prepared when parts A and B have passed.

## Not verified on staging after this list

BUG-053, BUG-058, BUG-061, BUG-063 to BUG-065, BUG-067, BUG-069, BUG-070, BUG-072, BUG-073, BUG-076, BUG-077, BUG-079, BUG-080, BUG-084, BUG-086 and BUG-088. They are verified locally and in CI, see the [table](fix-verification-2026-12-27.md). BUG-086 needs a look at the logs in gate 10. BUG-072 and BUG-079 cannot be tried on staging.
