# Steps 5 to 7: the MR handoff

Part of dual-branch-finish. Read SKILL.md first: its Gotchas apply here.

## Step 5 — Draft both MR descriptions

When the repo has `.gitlab/merge_request_templates/Default.md`, fill it in once per branch and
write each draft to the scratchpad as `mr-<branch, slashes as underscores>.md`. The repo's
`AGENTS.md` "Merge Request Descriptions" section, when present, is the authority on content.

- Choose each title from the repo's `AGENTS.md` MR title convention; when absent, derive the
  shape from `git log --oneline -20`. A one-commit range uses its conforming subject; a longer
  range uses a summary in the same shape. Keep this exact title for the link and verification.
- Why and What come from `git log origin/main..<name>` and the range diff, not from memory of the
  session.
- Verification quotes only output produced in this session: home's checks in the main draft,
  the sibling's Step 4 checks in the develop draft, and the patch-id result in both. A check
  that did not run goes under "Not verified" with the reason.
- The first line of each draft names its twin branch (`twin MR: <name>_develop` and the reverse);
  MR numbers do not exist before the push.
- When Step 3 resolved a conflict or Step 4 patch-ids differed, say so in the develop draft's
  Review notes.

No template in the repo: write a concise description of the change and the checks actually
run. Keep both non-empty drafts until remote verification succeeds. The drafts are not the
deliverable on their own: Step 6 encodes each one into its branch's MR creation link, so the
form opens with the description already filled in.

## Step 6 — Hand over the push commands

Never push and never offer to push: the user pushes. Before handing over the commands, prove
there is something to push and nothing left behind:

```bash
git status --porcelain                      # must be empty: a staged revert that never got committed pushed a branch identical to main once
git rev-list --count origin/main..<name>    # must be > 0
git rev-list --count origin/develop..<name>_develop   # must be > 0
```

In the twin case the two counts are `origin/<name>..<name>` and
`origin/<name>_develop..<name>_develop`: the pushed range is not new, and the full-range counts
would pass on a branch with nothing new to push.

A non-empty status or a zero count stops the workflow: commit (via the `commit` skill) or
explain, never push. Also stop when the branch's upstream shows `[gone]` in `git branch -vv`:
it was merged and deleted on the remote, and a push would re-create it.

Then run the read-only MR state check for **both** branches, from the target repo. It discovers
MRs by source branch, including merged/closed history; no MR number from the user is needed:

```bash
node "${CLAUDE_SKILL_DIR}/scripts/verify-mr.mjs" --repo . --branch <name> --phase before-push --title '<Step 5 title>'
node "${CLAUDE_SKILL_DIR}/scripts/verify-mr.mjs" --repo . --branch <name>_develop --phase before-push --title '<Step 5 twin title>'
```

Requires Node 22+, git and authenticated `glab`. Exit 1 blocks pushing an inactive or ambiguous
MR branch; use a fresh branch for follow-up work after merge. Exit 1 with `title-format` means
the Step 5 title breaks the default convention `type(scope)[PROJ-123]: subject` (scope, ticket
and `!` optional; `Revert "..."` and `Reapply "..."` also pass): fix the title and rerun. When
Step 5 took a different shape from the repo's `AGENTS.md` or, without one, from its git log, pass
that shape as `--title-pattern '<regex>'` instead. Exit 2 means unavailable or invalid
input: report unverified and stop. Exit 0 with `ready-to-push` only permits handing over the
push commands; it does not mean an MR exists or the handoff is complete.

Print the push commands for the user to run, one per branch:

```bash
git push --set-upstream origin <name>
git push --set-upstream origin <name>_develop
```

Once the user has pushed, store whichever `merge_requests` URL each push output prints on the
branch itself, so a later session can find it without `glab` or a network call:

```bash
git config branch.<name>.mr "<merge_requests url from push output>"
git config branch.<name>_develop.mr "<merge_requests url from push output>"
```

A branch's **first** push prints `merge_requests/new?...` — no MR exists yet, so there is no
number. A push to a branch that already has one prints
`View merge request for <name>: .../merge_requests/<n>`. Store either. When what you stored is
the `new?...` link, say so in one line, and once the MR is actually opened overwrite it with
the numbered URL via the same `git config branch.<name>.mr <url>` command.

Reverse lookup needs no network and no new file:

```bash
git config --get-regexp 'branch\..*\.mr'
```

Skip the `git config` write only when the push output carries no merge_requests URL at all
(the remote suppressed the banner), and say so in one line rather than storing a guess.

Under the Bash sandbox this write fails with `could not lock config file .../.git/config:
Operation not permitted`. That is the deny described in Gotchas, not a broken workflow. Report
it in one line and hand both `git config` commands to the user alongside the push commands;
they succeed from a shell outside the sandbox.

When the user reports a successful push, run Step 7. End with the verified MR URLs or pending
MR creation links, one line per branch, with source, target, title and the Step 5
description all encoded in the URL, so the user opens a form that is already filled in. Never
relay the push output's `merge_requests/new` link, which omits the target and lets GitLab
default it to the project's default branch, and never leave the description only in the draft
file or in chat. Build each line with:

```bash
b=<branch> t=<target> title='<MR title>' desc='<absolute path of the Step 5 draft>'; python3 -c 'import sys, urllib.parse as u; b, t, title, desc, base = sys.argv[1:]; q = {"merge_request[source_branch]": b, "merge_request[target_branch]": t, "merge_request[title]": title, "merge_request[description]": open(desc).read()}; print(f"- {b}, target {t}: {base}/-/merge_requests/new?{u.urlencode(q)}")' "$b" "$t" "$title" "$desc" "$(git remote get-url origin | sed -E 's#^git@([^:]+):#https://\1/#; s#\.git$##')"
```

Use Step 5's exact title and draft; keep the title single-quoted, since a subject like
`fix(tests): ...` is a shell syntax error unquoted. Each link carries its non-empty draft.

Run it for `<name>` with `main` and `<name>_develop` with `develop` (or the bases in use), and
print both lines verbatim as the last thing in the reply (shortened here):

```
- chore/remove_vacuous_unit_tests, target main: https://gitlab.example.com/group/repo/-/merge_requests/new?merge_request%5Bsource_branch%5D=chore%2Fremove_vacuous_unit_tests&merge_request%5Btarget_branch%5D=main&merge_request%5Btitle%5D=...&merge_request%5Bdescription%5D=...
- chore/remove_vacuous_unit_tests_develop, target develop: https://gitlab.example.com/group/repo/-/merge_requests/new?merge_request%5Bsource_branch%5D=chore%2Fremove_vacuous_unit_tests_develop&merge_request%5Btarget_branch%5D=develop&merge_request%5Btitle%5D=...&merge_request%5Bdescription%5D=...
```

When Step 7 discovers an open MR, print its URL rather than a duplicate creation link. If its
metadata differs, provide the exact title/target/draft to correct. An authorized API update is
an external write; after the update or user edit, re-run Step 7. A draft or filled URL is a
pending handoff until the read-back succeeds.

Print them together with the push commands — the links work as soon as the branches are pushed.

## Step 7 — Confirm the MRs on GitLab

Run immediately after pushing, after any authorized MR creation/update, and whenever a later
turn resumes the handoff. Discover both MRs by branch rather than waiting for the user to supply
numbers. Use the exact Step 5 title and draft for each:

```bash
node "${CLAUDE_SKILL_DIR}/scripts/verify-mr.mjs" --repo . --branch <name> --target main --title '<Step 5 title>' --description '<absolute Step 5 draft path>'
node "${CLAUDE_SKILL_DIR}/scripts/verify-mr.mjs" --repo . --branch <name>_develop --target develop --title '<Step 5 twin title>' --description '<absolute Step 5 twin draft path>'
```

The verifier is read-only: it performs no pushes, MR creation, or updates.

- **Exit 0, `verified`:** quote the JSON evidence and MR URL. Both branches must be verified
  before calling the twin handoff complete.
- **Exit 1, `pending`:** report each problem. `missing-mr` means print the filled creation link
  and say "branch pushed; MR creation pending". Other mismatches remain pending until corrected
  and verified. A merged/closed MR means fresh follow-up branch, not another push to the old one.
- **Exit 2, `unverified`:** report the tool/network/input failure. Retain the draft and exact
  rerun command; never infer success from a push banner or a cached MR URL.

An MR opened in an earlier session has no Step 5 draft. Verify it with
`--phase existing --target <base>` instead of `--title`/`--description`: it checks state,
target and the pushed commit, and reports `skipped: ["title", "description"]`. Never pass the
MR's own title and description as the draft: that comparison cannot fail.

When the user says the forms were submitted, re-run both commands without asking for MR
numbers. For an existing open MR, the first successful push already supplies everything needed
to verify in the same turn. Network permission must cover the Node verifier and its child
`glab mr list`, `glab mr view` and `git ls-remote` commands; handle sandbox denial through the
runtime's normal approval flow. Do not weaken the check when the network is unavailable.
