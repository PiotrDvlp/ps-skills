# Reverse flow: carry from the develop twin to home

Part of dual-branch-finish. Read the Gotcha "The session may start on the develop twin" in SKILL.md first: it sets `<range>`.

  Get `<name>` first. If no local `<name>` exists, create it, off `origin/<name>` when that is
  pushed, else off `origin/main`: `git checkout --no-track -b <name> origin/<name>` (or `git worktree
  add --no-track -b <name> ../<name> origin/<name>`). If it exists, require `git rev-parse
  refs/heads/<name>` to equal `git rev-parse refs/remotes/origin/<name>` (skip this check when
  `origin/<name>` is not pushed), else stop and name the mismatch. Then reuse it; `git worktree list
  --porcelain` shows where it is checked out. Carry with the range chosen above (`<range>`):

  ```bash
  # ordinary checkout, <name> not checked out anywhere
  git checkout <name>
  git cherry-pick <range>

  # linked worktree, <name> not checked out anywhere
  git worktree add ../<name> <name>
  git -C ../<name> cherry-pick <range>

  # <name> already checked out at <path>
  git -C <path> cherry-pick <range>
  ```

  A `<name>` just created above is already checked out, so only the cherry-pick line applies. With
  both branches pushed, `<range>` is `origin/<name>_develop..<name>_develop`, so after
  `git worktree add --no-track -b <name> ../<name> origin/<name>` the carry is
  `git -C ../<name> cherry-pick origin/<name>_develop..<name>_develop`. When the session's
  worktree guard refuses git in the other worktree, switch the session with `EnterWorktree` (`path` =
  that worktree), confirm `git status --porcelain` is empty, cherry-pick, and compare patch-ids.
  Never hand the cherry-pick to the user; only the push is theirs. Handing it over once had to be
  corrected with "you always cherrypick yourself".
