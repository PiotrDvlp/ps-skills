# prove-ui results

| Result | Meaning | Next |
|---|---|---|
| `BROWSER_CRASHED`, `BROWSER_TIMEOUT`, `BROWSER_SERVER_FAILED`, `BROWSER_PORT_BUSY` | infrastructure | doctor, then rerun; for `webkit` and `firefox`, rerun with the sandbox off (inside it they never start, so a sandboxed rerun fails again); never a behaviour result |
| `BROWSER_START_FAILED` | the browser did not start (infrastructure) | for `webkit` and `firefox`, rerun with the sandbox off; for `chromium`, rerun once, then doctor |
| `BROWSER_INVALID` | the check's `browser` export is not `chromium`, `firefox` or `webkit` (the harness refuses it before the run; `attest` refuses a literal one) | fix the check's `browser` export (a literal), then rerun both phases |
| `BROWSER_RUNTIME_MISSING` | the Playwright runtime or the check's browser engine is not installed | install the engine with the command in the help line, then rerun |
| `BROWSER_SCRIPT_FAILED` | the check threw | read the error after `threw:`. `PRECONDITION_UNMET` or `BEHAVIOR_MISMATCH`: read that phase manifest's `outcome`. Anything else: this run wrote no manifest, and one on disk is from an earlier run (`createProof` refuses some codes, such as `ID_MISMATCH`, before it deletes the old one); fix what the message names (no code means the check script itself errored: selector, timeout, syntax), then rerun that phase |
| `BROWSER_UNVERIFIED` | the check declares `webkit` or `firefox` (or a `browser` export that is not a literal), but a manifest does not record that engine: a repo's own harness ran it, most likely in Chromium | rerun both phases through the skill's harness (`bin/browser.mjs run`) with the sandbox off, the baseline from base code ("Verify an existing fix"); if the repo cannot run on that harness, stop and report the fix as not verified in that engine |
| `DISTRO_NOT_IGNORED` | `.distro/` is not gitignored in this repo | ignore it first; manifests would otherwise change the tree fingerprint |
| `BASELINE_MISSING`, `CANDIDATE_MISSING` | a phase never wrote a manifest | run that phase |
| `MANIFEST_INVALID` | a manifest is unreadable or incomplete | rerun that phase; never edit manifests |
| `EVIDENCE_ROOT_INVALID` | `PROVE_UI_EVIDENCE_ROOT` is missing or not inside a git repo | pass the fix checkout's absolute path |
| `BASELINE_DIRTY` | the base checkout had uncommitted or untracked files when the baseline ran | rebuild the base checkout clean, rerun the baseline |
| `BASELINE_NOT_ANCESTOR` | the baseline commit is not an ancestor of the candidate commit (a base checkout, or both phases on a detached HEAD in this checkout) | use `git merge-base` of the fix branch and its target as the base ref |
| `BASELINE_BRANCH_CHANGED` | both phases ran in this checkout, but on different branches (or one on a detached HEAD), so the baseline did not see this branch's unedited code | keep the candidate; rerun only the baseline from a clean base checkout of this branch ("Verify an existing fix", steps 2, 3 and 5; for an uncommitted fix the base ref is `git rev-parse HEAD`), then `attest`. To keep the other branch's proof, do this with a copy of the check under this branch's own id (`<id>-develop`), and run that copy's candidate here first |
| `CHECK_MISSING` | wrong check path | pass the path to `$PROJECT/checks/<id>.mjs` |
| `NOT_A_REPO` | the harness or `attest` ran outside a checkout | run it from the checkout root |
| `PRECONDITION_UNMET` | wrong state, data or route | fix the setup, not the code |
| `BEHAVIOR_MISMATCH` (candidate) | the change does not do what the check declares | fix the code |
| `CRITERION_CHANGED` | check edited after the baseline | rerun both phases from the base code |
| `BROWSER_MISMATCH` | baseline and candidate ran in different browsers (or one recorded none) | keep the candidate; rerun only the baseline through the candidate's harness from a clean base checkout ("Verify an existing fix", steps 3 and 5; for an uncommitted fix the base ref is `git rev-parse HEAD`), then `attest` |
| `TREE_UNCHANGED` | both phases ran on the same code | the edit did not reach the tree |
| `CANDIDATE_STALE` | code changed after the candidate run | rerun the candidate, then `attest` |
