# Step 1: the commit range

Part of dual-branch-finish. Read SKILL.md first: its Gotchas apply here.

## Step 1 — Establish the commit(s) to carry

Read the working tree and current branch:

```bash
git status --short
git branch --show-current
```

- **If the working tree has uncommitted changes**, invoke the `commit` skill to commit them
  in proper logical scope. Don't hand-roll the commit — the `commit` skill handles ticket-ID
  scoping, grouping, and message format. Let it finish before continuing.
- **If everything is already committed** (e.g. the user committed earlier in the session),
  skip straight to identifying the range.

Then identify exactly which commits are new on this branch relative to `main` — these are
what gets carried:

```bash
git fetch origin main develop --quiet
git log --oneline origin/main..HEAD
```

Confirm the list looks right (it should be only this task's commits, not unrelated history).
If the current branch isn't based on `main`, figure out the real merge-base first
(`git merge-base HEAD origin/main`) and use that — never assume.

When the branch is already pushed and the MR's review bot or an earlier session reviewed its
pushed commits, the ponytail pass below covers only what is not pushed yet: `origin/<name>..HEAD`
(`git diff origin/<name>...HEAD`). Re-reviewing the pushed range repeats findings the MR
threads already hold.

When a twin may already be pushed, refresh every remote ref first (the `git fetch origin main develop`
above does not update `origin/<name>_develop`), then test for it:

```bash
git fetch origin --quiet
git rev-parse --verify -q refs/remotes/origin/<name>_develop
```

When that prints a sha, the twin is pushed: prove that the two pushed branches carry the same
patches. The script reads pushed `origin/*` refs and never fetches:

```bash
node "${CLAUDE_SKILL_DIR}/scripts/twin-parity.mjs" --repo . --branch <name> --twin <name>_develop
```

Pass `--home-base` and `--twin-base` when the repo's bases are not `origin/main` and `origin/develop`,
and name the twin with the repo's own suffix (`_dev` or `_develop`; see the Gotchas on suffix and bases).
It compares `origin/main..origin/<name>` with `origin/develop..origin/<name>_develop` by stable
patch-id, as a set and in order, before anything new is carried; merge commits carry no patch and
are not compared. Exit 0 prints `parity ok, N patches`: the carry range is then `origin/<name>..HEAD`
while home is checked out, the unpushed commits only; Step 2 spells it `origin/<name>..<name>`. Exit 1
prints `parity mismatch` followed by `home-only` and `twin-only` lines, or an `order` line when the
same patches sit in a different order: stop the workflow and show the script's output, because
carrying only the new commits would leave the twin missing an earlier fix. Exit 2
means git failed or a range gave fewer patch-ids than commits with a diff; that also stops the
workflow. Exit 3 prints `parity context-only` and one `changed <i> home <sha> twin <sha> <subject>`
line per pair: every unmatched patch pairs by position with a twin patch of the same subject. The
patch-id includes context lines, so this is what a clean cherry-pick looks like when develop changed
lines near the hunk. Run and show

```bash
git range-diff <home-base>..origin/<name> <twin-base>..origin/<name>_develop
```

(`--home-base` and `--twin-base` hold full refs; the defaults are `origin/main` and `origin/develop`),
then continue only on the user's explicit yes;
otherwise stop. After a yes the carry range is the one for exit 0. Without a pushed twin, nothing
changes here and the range stays `origin/main..HEAD`.

Then, if the ponytail plugin is installed (`/ponytail-review` exists), run one `ponytail-review` pass on the full range (`git diff origin/main...HEAD`)
before anything is cherry-picked. This is the last point where a cut lands once instead of
twice: a `delete:`/`yagni:`/`shrink:` finding fixed here is carried to develop by Step 2 for
free, fixed after Step 2 it needs a second cherry-pick. Apply the findings you agree with via
the `commit` skill, then re-run `git log --oneline origin/main..HEAD` so the range includes
the fix. One pass only; never ask it for more findings. Without the plugin, skip the pass.
