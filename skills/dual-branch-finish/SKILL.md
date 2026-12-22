---
name: dual-branch-finish
description: 'Use when a change must land on both `main` and `origin/develop` so an MR can be opened against each — "create both branches", "finish on both branches", "open MRs to main and develop", or an afterthought like "...and develop also". Skip if the work lands on a single branch.'
---

# Dual-Branch Finish

Land one logical change on two sibling branches — one off `main`, one off `origin/develop` —
so the same fix/feature can be merged into both integration branches via separate MRs.

This exists because some repos keep `main` and `develop` as parallel
integration branches that don't fast-forward into each other. A change that belongs in
both has to be carried to each independently. Doing it by hand is fiddly and easy to get
subtly wrong (wrong base, forgotten cherry-pick, divergent content), so this skill makes
the steps explicit and repeatable.

## The shape of the workflow

```
work committed on a main-based branch  ─┐
                                         ├─→  <name>          (off main,           → MR to main)
                                         └─→  <name>_develop  (off origin/develop, → MR to develop)
                  same commit(s), cherry-picked
```

The **main-based branch is home** — work happens there, and you end there. The develop
branch is a sibling that carries a cherry-pick of the same commit(s).

## Steps and references

Run the steps in order. Read each file before the step named in its row.

| Step | Read before it |
|---|---|
| Step 1 — Establish the commit(s) to carry | `references/commit-range.md` |
| Step 2 — Create the develop sibling and cherry-pick | `references/develop-sibling.md` |
| Step 3 — Handle cherry-pick conflicts with judgment | `references/develop-sibling.md` |
| Step 4 — Confirm the patch, then return home | `references/develop-sibling.md` |
| Step 5 — Draft both MR descriptions | `references/mr-handoff.md` |
| Step 6 — Hand over the push commands | `references/mr-handoff.md` |
| Step 7 — Confirm the MRs on GitLab | `references/mr-handoff.md` |
| The session starts on the develop twin (see Gotchas) | `references/reverse-flow.md`, before you carry to home |

## Gotchas

- **The develop sibling may already exist.** Run `git fetch origin`, then check
  `git rev-parse --verify -q refs/remotes/origin/<name>_develop` and
  `git rev-parse --verify -q refs/heads/<name>_develop`. When the twin is pushed, follow the parity
  paragraph in Step 1 and the twin pair in Step 2, whose local-branch check covers a local copy:
  `checkout -b` exits 128 on an existing branch, and forcing it discards the pushed sibling. A local
  sibling with no pushed twin: `git worktree add <path> <name>_develop` (or check it out where it is
  not already checked out) instead of `git checkout -b`.
- **The Bash sandbox denies writes to `.git/config`, and a plain `git checkout -b <name>
origin/<branch>` needs one.** `.git/index`, refs and objects are writable, so commits work.
  `.git/worktrees` is read-only apart from the session's own worktrees, so `git worktree add`
  fails halfway inside the sandbox: run it outside the sandbox.
  Also denied: `.git/config` and `.git/hooks/**`, which are git's arbitrary-code surface
  (`core.hooksPath`, `core.fsmonitor`, aliases). Do not try to allowlist them.
  `checkout -b` from a remote-tracking start point writes `[branch "<name>"] remote/merge`, so
  it hits the deny and **fails partially**: exit 1, `error: could not lock config file
.git/config`, the branch ref created, HEAD left on the old branch (reproduced). Exit 1 is
  real — read it; the state it leaves is not one a clean failure would produce. `--no-track`
  on `checkout -b` avoids the config write entirely and exits 0. On `worktree add -b` it avoids
  only the config write; the `.git/worktrees` limit above still applies.
- **Step 6's `git config branch.<name>.mr` write hits the same deny.** It is a convenience, not
  part of the change: if it fails, say so in one line and hand the two commands to the user with
  the push commands, rather than treating the workflow as blocked. They run outside the sandbox
  (prefix a shell line with `!`), where it succeeds.
- **Home may itself be a linked worktree.** Compare `git rev-parse --path-format=absolute
--git-dir --git-common-dir` before Step 2; when they differ, `git worktree add` replaces
  `git checkout -b`. Skipping this check once left a half-applied `checkout -b` (branch ref
  created, index and working tree rewritten, HEAD still on the old branch) that needed a
  `reset --hard` to undo and pushed an empty branch to origin.
- **The session may start on the develop twin, with home checked out in another worktree.**
  Then the flow runs in reverse: commit on the twin you are on, carry that commit to home,
  and end there. The parity script needs both `origin/<name>` and `origin/<name>_develop` (it exits 2
  on a missing ref). When both are pushed, first run the Step 1 `twin-parity.mjs` command with
  unchanged `--branch <name> --twin <name>_develop` arguments (it is symmetric and reads only
  `origin/*`); on exit 0, or exit 3 with the user's yes, the carry range is
  `origin/<name>_develop..<name>_develop`, and Step 4 compares that range with `origin/<name>..<name>`.
  When either ref is missing, skip parity: there is nothing pushed to prove against, and the carry
  range is the whole twin range `origin/develop..<name>_develop`, the mirror of the forward no-twin
  range `origin/main..HEAD`; Step 4 then compares `origin/develop..<name>_develop` with
  `origin/main..<name>`.
  Then get `<name>` and carry `<range>` to it: read `references/reverse-flow.md` first.
- **Vitest in a fresh worktree needs three symlinks, not two.** `node_modules`, `generated`
  and `.nuxt`. Without `.nuxt` the `tsconfig.json` extends chain is unresolvable and every
  spec reports "no tests". Symlink `.nuxt` for vitest only — never run `nuxt prepare`,
  `npm run dev` or `npm run typecheck` from a worktree while `.nuxt` is a symlink; they
  rewrite the main repo's `.nuxt/eslint.config.mjs` and break `npx eslint` in every checkout.
- **A Step 4 patch-id mismatch is not proof of a bad pick.** It also fires when only the
  context lines around a hunk differ on develop, even after a clean cherry-pick. That false
  alarm costs one extra review and is accepted; a match lets only the Step 1 review carry
  over, never the checks. Step 1's parity check on a pushed twin has the same false alarm, and
  there it is exit 3: the range-diff and the user's yes in Step 1 are the way forward.
- **`_develop` is a repo majority, not a rule.** Repos differ (one runs about 75 `*_develop` to 50 `*_dev`, another 1 to 2). Check with `git branch -r | grep -oE '_develop$|_dev$' | sort | uniq -c` and match the winner.
- **Bases are configurable.** `main` + `origin/develop` are the defaults when the user names none. If a repo uses different integration branches (or the user names different ones), use those and keep the same two-sibling shape.
- **Never push and never offer to push; never `--no-verify`, never force-push.** Branch creation and cherry-pick are local and safe; pushing is the outward-facing action and the user runs it from the Step 6 commands. If the user reports a rejected push, stop.
- **A cherry-pick conflict means `develop` diverged on the touched files — don't guess the resolution.** Resolve only when it's unambiguous (contextual/whitespace). If the change interacts with develop-only logic, stop and show the hunks; a wrong cherry-pick resolution is worse than a pause.
- **Don't assume the branch is based on `main`.** If it isn't, find the real merge-base (`git merge-base HEAD origin/main`) before identifying the commit range — a wrong base carries unrelated history.
- **End on the home (main-based) branch, not the develop sibling.** That's where the user was working and expects to land.
- **Opening the MRs with `glab mr create` instead of the pushed URLs? Run `glab auth status` first.** A token without the `api` scope blocked MR creation once (2026-08); the pushed `merge_requests/new` URLs need no token.
- **The push output's MR link has no target.** GitLab then defaults it to the project's default branch; the Step 6 links carry `target_branch` explicitly, so always end with those.
- **This skill carries one logical change verbatim across two bases** — it's not the place to add branch-specific edits. If the branches genuinely need different content, flag it as separate work.
