# Step 6g report: `87a49a1` on staging

**Result:** passed on 2026-12-25. The owner approved and ran the publication. Staging runs `87a49a14fffd4d209b419a18364b725df7c508d7`, Worker and site. This step proves that the right version runs. It proves no fix.

| What                 | Before                                                       | After                                                        |
| -------------------- | ------------------------------------------------------------ | ------------------------------------------------------------ |
| Worker               | `000f2e7`, version `919f6f44-c925-439f-a89a-9abe8c2be14d`    | `87a49a1`, version `dec9f770-b188-4330-821f-96c97a6c5c76`    |
| Site                 | `000f2e7`, deployment `9a4fe483-1a08-48e5-b0f8-45e71ef1f32e` | `87a49a1`, deployment `9545dfbb-8774-49cc-8469-ade6e90168f4` |
| Storage of the rooms | `4843a81c6dba4825bdddf8369582a2da`                           | The same                                                     |
| Database             | Migrations 001 to 012                                        | Not changed                                                  |

**From the owner's reports** (`gate-6g-worker-report.json` and `gate-6g-site-report.json`, outside the repository, without secrets): both steps finished without a problem, the names of the three Worker secrets are the same, and all older versions are still listed.

**Checked again from outside,** without signing in and without the owner's token:

- Health reports `staging`, `ok`, a reachable database and the commit `87a49a1`.
- The build record of the site names the same commit and the same manifest. All 16 published files are identical to the build in the clean folder. The site contacts the staging Worker and the staging project only.
- Requests without a sign-in, and with an invalid one, get 401 on three protected addresses.
- The Worker allows the staging site, including `PATCH`, and does not allow `https://example.com`.
- The site sends `frame-ancestors 'none'`, `X-Frame-Options: DENY`, `nosniff` and its referrer policy.

**Not checked:** a sign-in, and anything behind it. No hosted test ran, no AI request was made, and production was not touched. The versions in Cloudflare come from the owner's reports.
