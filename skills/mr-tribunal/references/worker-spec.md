# Worker spec template

Fill every `<placeholder>`. The first paragraph is the reviewer line from Step 2 of SKILL.md. For state-audit, add the approved areas and budget after it.

```text
<reviewer line from SKILL.md Step 2>

First, in your own worktree: `git fetch origin` if <head_sha> is missing, then `git switch --detach <head_sha>`. Check `git rev-parse HEAD` prints <head_sha>. Read-only after that: do not edit, stage or commit.

- MR: <MR URL>, <source_branch> -> <target_branch>, ticket <ticket key or none>.
- Revisions: base <base_sha>, head <head_sha>, <commit count> commits, <file count> files:
    git diff --name-only <base_sha> <head_sha>
    git diff <base_sha> <head_sha>
- Rules: read <the rules files from the project table, in order> in the repo root first. REVIEW.md, when present, sets severity, always-check items, exclusions and the verification bar.

Triage before you report. For each finding:
1. Trace the failure scenario end to end at <head_sha>: callers, guards, generated types, GraphQL documents.
2. Verdict: CONFIRMED (you traced the failing path), PLAUSIBLE (the path exists but depends on an assumption you name), or REJECTED (a guard or fact disproves it; cite file:line).
3. Trace the same scenario at <base_sha>, following renames. Mark it new (does not fail on base), pre-existing (fails on base too) or worsened (fails on base, the MR makes the result worse; name the extra harm).
4. Check severity against the rules file. Merge duplicates.

Deliverable: write your report to <run folder>/<reviewer>.md first, then send its path and a one-line tally with worker_done.
The report starts with: `head: <head_sha>`, `dispatch: <your dispatch id>`.
Then CONFIRMED, then PLAUSIBLE, then REJECTED (one line each, with the disproving file:line).
Each CONFIRMED or PLAUSIBLE finding has: severity (blocker / major / minor / nit), file:line at <head_sha> and whether that line is on the new side, the old side or outside the diff, new / pre-existing / worsened, the defect, a concrete failure scenario (inputs and state -> wrong result), the smallest fix, and confidence (high / medium / low).
End with one line `checked: <what you verified, and what you did not run>`. A report without it counts as not reviewed. Zero findings is a valid result.
```
