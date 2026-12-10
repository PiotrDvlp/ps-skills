# Steps 2 to 4: the develop sibling

Part of dual-branch-finish. Read SKILL.md first: its Gotchas apply here.

## Step 2 — Create the develop sibling and cherry-pick

Derive the develop branch name from the current (main-based) branch by appending the repo's
develop suffix (`_develop` below; see Gotchas for how to check): `fix/foo_bar` →
`fix/foo_bar_develop`. (Underscores in the descriptive segment, per repo convention.) Create
it off the freshly-fetched `origin/develop`, or off `origin/<name>_develop` when that exists (the
twin pair below), and cherry-pick the range.

When `origin/<name>_develop` exists, skip the next block and use the twin pair after it (Step 1's
parity check must have passed). In that case, a local `<name>_develop` is handled by that pair's local-branch check.

First check whether home is itself a linked worktree, because that changes the primitive:

```bash
git rev-parse --path-format=absolute --git-dir --git-common-dir
```

Two identical paths — an ordinary checkout, `git checkout -b` is right. Two different paths —
home is a linked worktree, and `git checkout -b` is the wrong primitive there: it rewrites
this worktree's index and working tree onto the new branch instead of creating a sibling.
Use `git worktree add`:

```bash
# ordinary checkout (--git-dir == --git-common-dir)
git checkout --no-track -b <name>_develop origin/develop
git cherry-pick <oldest>^..<newest>   # or just `git cherry-pick <sha>` for a single commit

# home is a linked worktree (--git-dir != --git-common-dir)
git worktree add --no-track -b <name>_develop ../<name>_develop origin/develop
git -C ../<name>_develop cherry-pick <oldest>^..<newest>
```

When `origin/<name>_develop` exists and Step 1's parity check passed (exit 0, or exit 3 with the
user's yes), this pair replaces the block above; run the creation commands only when no local
sibling exists. Local branch refs are shared by all worktrees, so an earlier run may have left one,
and `checkout -b` exits 128 on it. Check first:

```bash
git rev-parse --verify -q refs/heads/<name>_develop
```

- **No output, exit 1: no local sibling.** Create it from the pushed twin and cherry-pick only the
  new commits:

  ```bash
  # ordinary checkout (--git-dir == --git-common-dir)
  git checkout --no-track -b <name>_develop origin/<name>_develop
  git cherry-pick origin/<name>..<name>

  # home is a linked worktree (--git-dir != --git-common-dir)
  git worktree add --no-track -b <name>_develop ../<name>_develop origin/<name>_develop
  git -C ../<name>_develop cherry-pick origin/<name>..<name>
  ```

- **A sha: a local sibling exists.** Require
  `git rev-parse refs/heads/<name>_develop` to equal `git rev-parse refs/remotes/origin/<name>_develop`.
  When they differ, stop and name the mismatch (the local sibling holds commits that are not pushed,
  or is behind the push): do not reset it or force anything. When they match, reuse it. Run
  `git worktree list --porcelain`; if it shows `branch refs/heads/<name>_develop` checked out at
  `<path>`, confirm `git -C <path> status --porcelain` is empty and use `git -C <path>` for the
  cherry-pick. Otherwise check it out where you are, or add a worktree for it:

  ```bash
  # ordinary checkout (--git-dir == --git-common-dir)
  git checkout <name>_develop
  git cherry-pick origin/<name>..<name>

  # home is a linked worktree (--git-dir != --git-common-dir)
  git worktree add ../<name>_develop <name>_develop
  git -C ../<name>_develop cherry-pick origin/<name>..<name>

  # the sibling is already checked out at <path>
  git -C <path> cherry-pick origin/<name>..<name>
  ```

A cherry-pick that fails with an empty commit set means home has no unpushed commits: nothing is left to carry, so stop.

`--no-track` is load-bearing under the Bash sandbox, not a style choice — see the
`.git/config` Gotcha. Step 6's `git push --set-upstream` sets the tracking config anyway, so
nothing is lost by not setting it here.

In the worktree case Step 4's "return home" is a no-op — you never left — and every later
command against the sibling takes `-C ../<name>_develop`.

A clean cherry-pick means `develop`'s version of the touched files matched — good.

## Step 3 — Handle cherry-pick conflicts with judgment

If the cherry-pick conflicts, `develop` has diverged on the touched files. Don't blindly
abort and don't blindly force it. Look at the conflict:

```bash
git status --short
git diff   # inspect the conflict hunks
```

- **If the resolution is unambiguous** — e.g. the conflict is only contextual (surrounding
  lines moved) and your change clearly still applies, or it's a doc/whitespace overlap you
  can confidently reconcile — resolve it, `git add` the files, and `git cherry-pick --continue`.
  State plainly what you resolved and why.
- **If you're unsure** — the change interacts with develop-only logic, the intent is
  ambiguous, or resolving would mean guessing at someone else's edit — stop and ask. Show the
  conflicting files and the competing hunks, and let the user decide. Do **not** invent a
  resolution to keep the workflow moving; a wrong cherry-pick resolution is worse than a pause.

If the user wants out entirely, `git cherry-pick --abort` leaves the develop branch clean
at `origin/develop` (at `origin/<name>_develop` in the twin case).

## Step 4 — Confirm the patch, then return home

SHAs differ because the parents differ — expected for a cherry-pick. A matching subject proves
nothing about content, so compare per-commit patch-ids (line numbers and whitespace are
normalised out, hunk content is not):

```bash
git log -p --reverse origin/main..<name> | git patch-id --stable | cut -d' ' -f1
git log -p --reverse origin/develop..<name>_develop | git patch-id --stable | cut -d' ' -f1
```

When Step 1's parity check passed (exit 0, or exit 3 with the user's yes), compare
`origin/<name>..<name>` with `origin/<name>_develop..<name>_develop` instead, so both lists cover
only the new commits.

- **Lists identical** — the sibling carries the exact patch, so the Step 1 review covers it; do
  not review the sibling again. Home's checks do not carry over: the same patch on develop's
  base can still fail (a typecheck error once appeared only on the develop twin).
- **Lists differ** — a Step 3 resolution or develop's surrounding code changed the hunks. With the
  ponytail plugin installed, run the Step 1 ponytail pass on the sibling range (`git diff origin/develop...<name>_develop`;
  `origin/<name>_develop...<name>_develop` in the twin case).

In both cases run the sibling's own checks on the files the range touches:
`npx vitest related --run <files>` and `npx eslint <files>`, plus the repo's typecheck script
(`npm run typecheck` when `package.json` has one) in an ordinary checkout. In an ordinary
checkout you are still on the sibling after Step 2, so run them before going home; in the
worktree case run them in `../<name>_develop` without typecheck (see the `.nuxt` Gotcha) and
list typecheck under "Not verified". Quote the decisive line. A failure stops the workflow —
report it, no push offer.

Then go back to the main-based branch (home) and show both tips:

```bash
git checkout <name>
git log --oneline -1 <name>
git log --oneline -1 <name>_develop
```
