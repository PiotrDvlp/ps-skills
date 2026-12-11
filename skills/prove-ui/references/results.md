# prove-ui results

| Result | Meaning | Next |
|---|---|---|
| `BROWSER_CRASHED`, `BROWSER_TIMEOUT`, `BROWSER_SERVER_FAILED`, `BROWSER_PORT_BUSY` | infrastructure | doctor, then rerun; never a behaviour result |
| `BROWSER_START_FAILED` | the browser did not start (infrastructure) | for `webkit` and `firefox`, rerun with the sandbox off; for `chromium`, rerun once, then doctor |
| `BROWSER_INVALID` | the check's `browser` export is not `chromium`, `firefox` or `webkit` | fix the check's `browser` export (a literal), then rerun both phases |
| `BROWSER_RUNTIME_MISSING` | the Playwright runtime or the check's browser engine is not installed | install the engine with the command in the help line, then rerun |
| `BROWSER_SCRIPT_FAILED` | the check threw | read the phase manifest's `outcome`; no manifest means the check script itself errored (selector, timeout, syntax) |
| `DISTRO_NOT_IGNORED` | `.distro/` is not gitignored in this repo | ignore it first; manifests would otherwise change the tree fingerprint |
| `BASELINE_MISSING`, `CANDIDATE_MISSING` | a phase never wrote a manifest | run that phase |
| `MANIFEST_INVALID` | a manifest is unreadable or incomplete | rerun that phase; never edit manifests |
| `EVIDENCE_ROOT_INVALID` | `PROVE_UI_EVIDENCE_ROOT` is missing or not inside a git repo | pass the fix checkout's absolute path |
| `BASELINE_DIRTY` | the base checkout had uncommitted or untracked files when the baseline ran | rebuild the base checkout clean, rerun the baseline |
| `BASELINE_NOT_ANCESTOR` | the baseline commit is not an ancestor of the candidate commit | use `git merge-base` of the fix branch and its target as the base ref |
| `CHECK_MISSING` | wrong check path | pass the path to `$PROJECT/checks/<id>.mjs` |
| `NOT_A_REPO` | the harness or `attest` ran outside a checkout | run it from the checkout root |
| `PRECONDITION_UNMET` | wrong state, data or route | fix the setup, not the code |
| `BEHAVIOR_MISMATCH` (candidate) | the change does not do what the check declares | fix the code |
| `CRITERION_CHANGED` | check edited after the baseline | rerun both phases from the base code |
| `BROWSER_MISMATCH` | baseline and candidate ran in different browsers (or one recorded none) | keep the candidate; rerun only the baseline through the candidate's harness from a clean base checkout ("Verify an existing fix", steps 3 and 5; for an uncommitted fix the base ref is `git rev-parse HEAD`), then `attest` |
| `TREE_UNCHANGED` | both phases ran on the same code | the edit did not reach the tree |
| `CANDIDATE_STALE` | code changed after the candidate run | rerun the candidate, then `attest` |
