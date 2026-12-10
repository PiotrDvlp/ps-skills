---
name: mr-tribunal
description: Use when a GitLab merge request should be reviewed by several Orca workers and turned into paste-ready review comments — "tribunal review <MR URL>", "mr-tribunal <MR URL>", "run code-review and codex-review on this MR and prepare comments", "review the MR with workers, triage and give me GitLab comments", or "resume the MR review in <run folder>". Skip for a single reviewer on a local diff (code-review or codex-review), for MR status (mr-watchman), and for replying to existing review threads.
---

# mr-tribunal

Several reviewers read one MR in parallel Orca workers, each triages its own findings, and the main thread checks every surviving finding in the code before any comment is written. The output is a comments file the user pastes into GitLab; nothing is posted.

The main thread owns three things no worker may own: the scope (which revisions the MR really has), the reviewer coverage (who completed, failed or was waived), and the final verdict on each finding.

Two entry points:

- `/mr-tribunal <MR URL>`: a new run, from Step 1.
- `/mr-tribunal resume <run folder>`: continue a run after a session restart, from "Resume" below.

## Projects

Take host, project path and MR number from the MR URL (`https://<host>/<group>/<repo>/-/merge_requests/<iid>`). Without a URL, ask for one.

The project table is the file named on the `mr-tribunal projects: <file>` line in the user's `CLAUDE.md`. One row per project: name, host and project path, repo root, MR source, review rules files in reading order, ticket key pattern. MR source is `glab`, or `user` when `glab` has no login for that host. Use the row whose host and project path match the URL.

No `mr-tribunal projects:` line, a missing file, or no matching row: stop and ask the user for the repo root, the rules files, the ticket key pattern and the MR source. Do not guess rules for a project.

Ticket key: take it from the source branch name or the MR title with the project's key pattern. No match: `none`.

Scratch files (glab output, path lists): an absolute path in the session scratchpad, never `$TMPDIR`. Sandboxed and unsandboxed commands get different `$TMPDIR` values, so a file written by one is missing for the other.

## Step 1 — Pin the revisions from the MR

Local `origin/*` refs can be stale: a sandboxed `git fetch` over SSH fails with only "Could not read from remote repository", and a pipe hides its exit code. So the revisions come from the MR, not from local branches.

1. Read the MR outside the sandbox (`glab` fails TLS inside it, `x509: OSStatus -26276`; see the ps-skills README):

   ```bash
   glab mr view <iid> -R <group>/<repo> -F json
   glab api --paginate "projects/<group>%2F<repo>/merge_requests/<iid>/commits?per_page=100"
   glab api --paginate "projects/<group>%2F<repo>/merge_requests/<iid>/diffs?per_page=100"
   ```

   `--paginate` prints one JSON array per page, back to back (`][`); join them with `jq -s 'add'` before you count. Take `diff_refs.base_sha` (not `start_sha`, which is the target branch tip), `diff_refs.head_sha`, `source_branch`, `target_branch`, the commit list and the changed-file list (`old_path`, `new_path`, `new_file`, `deleted_file`, `renamed_file`), all pages. Then read `glab mr view <iid> -R <group>/<repo> -F json` again: if `diff_refs.head_sha` changed, start Step 1 over.
2. Make sure both SHAs exist locally: `git cat-file -e <sha>^{commit}`. If not, run `git fetch origin` outside the sandbox and read its output, not only its exit code.
3. Check the pinned revisions against GitLab, by content and not only by count:

   ```bash
   git rev-list <base_sha>..<head_sha>
   git diff --name-status -z --find-renames <base_sha> <head_sha>
   ```

   The commit set must equal GitLab's commit list. The changed paths must equal GitLab's file list: new path for added and changed files, old path for deleted files, both paths for renames. Same counts with different files is a mismatch. Any mismatch, or a list GitLab cut short, stops the run: report what differs, do not start workers on a guessed scope.
4. MR source `user` (Steps 1.1 to 1.3 do not apply): ask the user for the MR URL, the source and target branch, the head commit SHA shown on the MR page, the commit and file count, and the ticket key if there is one (`none` is valid). Fetch outside the sandbox and check that `git rev-parse origin/<source>` equals the head SHA the user gave. Set `base_sha = git merge-base origin/<target> <head_sha>`. Compare the counts with the user's. Any difference stops the run.

## Step 2 — Choose the reviewers and get one go-ahead

| Reviewer | Runs | Orca pins | Worker prompt opens with |
|---|---|---|---|
| code-review | always | `--model claude-opus-5-5 --effort medium` | Run `/code-review` at its `high` level on exactly `<base_sha>..<head_sha>`. No `--fix`, no `--comment`. If it cannot review that range, report the review as failed. |
| codex-review | always | `--model claude-opus-5-5 --effort medium` | Run `/codex-review code --base <base_sha> --force` (add `--deep` when the state-audit path rule matches). `--force` answers the soft size question, which would block an unattended worker. A hard size refusal, a Codex failure, or a runner `resolved` range other than `<base_sha>..<head_sha>` is a failed review; report it, do not review in Codex's place. |
| state-audit | the path rule below matches, or the user asks | `--model claude-opus-5-5 --effort high` | Run `/state-audit scan` on the areas and budget below. They are approved: do not wait for another approval. Audit only, no fix packet, no plan. |

**Path rule.** Split each changed path into words: at `/`, `-`, `_`, `.` and camelCase boundaries, lowercased (`CartIdManagerMiddleware.ts` → `cart id manager middleware ts`). The rule matches when a word is `checkout`, `payment`, `payments`, `adyen`, `aci`, `cart`, `order`, `orders` or `auth`. Whole words only: `border` and `author` do not match.

**state-audit scope and budget.** Areas: group the changed paths that match the path rule by module (`src/pageModules/<module>`, or the top folder elsewhere); one area per group, named after the workflow it serves. Budget, in state-audit's own scan units: one investigator per area, at most 4, plus 1 cross-area packet when two or more areas share a workflow, at most 8 detailed candidates per packet.

`/code-review`'s `high` is the skill's own level (how many findings it reports); the Orca `--effort` is the worker model's reasoning effort. They are set separately on purpose.

The pins are part of the skill: pass both flags on every start (Orca refuses `--effort` without `--model`). No reviewer runs on a cheaper model: a review has no gate that catches a missed finding. Change a pin only on a measured result, one pin per run. The main-thread check in Step 4 runs on the session model.

Before starting any worker, check that each reviewer skill resolves and write the prompts with the name that resolves: `code-review` is a Claude Code built-in; `codex-review` and `state-audit` are in `~/.claude/skills/<name>` or in the `ps` plugin, where they are `/ps:<name>`.

Show the user one message and wait for the answer:

- the pinned revisions: MR URL, `base_sha`, `head_sha`, commit and file count
- the reviewers that will run, and why state-audit runs or not (the matching paths)
- whether Codex runs with `--deep`, and the diff size against the Codex size limits
- for state-audit: the areas and the budget you will pass

The user can add or drop a reviewer and change the state-audit scope. Start nothing before the answer. Write the approved state-audit scope and budget word for word into its spec.

## Step 3 — Start the workers

1. Make the run folder: `<Notes root>/<project>/mr-reviews/<iid>/<YYYY-MM-DD>-<head_sha first 8>/`, from the `Notes root:` line in the user's `CLAUDE.md`; without that line, `~/.mr-tribunal/<project>/mr-reviews/<iid>/<YYYY-MM-DD>-<head_sha first 8>/`. If it exists, add `-2`, `-3`. Reports of an earlier run never share a folder with this one.
2. Write `run.md` there: MR URL, `base_sha`, `head_sha`, the user's go-ahead, and one line per reviewer with its pins, spec path and state `planned`.
3. Write one spec file per reviewer from `references/worker-spec.md`, with every `<placeholder>` filled.
4. Load the Orca guide once (`ORCA skills get orchestration`) and its parallel-start reference (`ORCA skills get orchestration --reference references/parallel-start.md`; it is part of Orca, not of this skill). Start every worker with `--worktree new-child --name mr<iid>-<reviewer> --agent claude` and its pins from Step 2, all from one shell command as that reference shows. Each worker detaches its own worktree at `head_sha`, because `codex-review` reviews against the checked-out `HEAD`. Orca commands need the Orca socket: run them with the sandbox off; inside it they fail with `runtime_access_denied`.
5. Right after the starts return, write the run id and each dispatch id into `run.md` and set each reviewer to `started`. Then end the turn. Orca wakes you.

## Resume

Use this after a session restart, on `/mr-tribunal resume <run folder>`, or on any status question when no wake came. A wake is only a prompt to look; the report file is the evidence.

1. Read `run.md`. Bind to the run: `ORCA orchestration run-use <run_id>`. Without it, `send` to a worker of the earlier session fails.
2. Read `ORCA orchestration worker-list --environment local` and `ORCA orchestration inbox --terminal run:<run_id> --limit 50 --full`.
3. A reviewer still `planned` in `run.md`: look in `worker-list` for a worker named `mr<iid>-<reviewer>` before you start it again. Start it only when none exists, and record the new dispatch id.
4. Accept a report only when its header carries this run's `head_sha` and the dispatch id recorded for that reviewer. A missing report from a live worker gets one `send`.

## Step 4 — Coverage, then check every surviving finding

1. Record one coverage state per reviewer in `verification.md`:
   - **completed**: an accepted report (see Resume, item 4) that ends with a `checked:` line.
   - **failed**: no report, a report for another `head_sha` or dispatch, no `checked:` line after one follow-up `send`, or a failed review as defined in Step 2.
   - **waived**: the user dropped it, in Step 2 or now.

   A failed reviewer is never shown as zero findings. Ask the user whether to deliver without it; a delivery without it is labelled **partial**.
2. Collect the CONFIRMED and PLAUSIBLE findings from all completed reports. REJECTED findings are not checked again. Merge findings that name the same defect; keep the strongest evidence and every reviewer that found it.
3. For each finding, trace the failure scenario yourself at `head_sha`: callers, guards, generated types, GraphQL documents. Then trace the same scenario at `base_sha`, following renames:
   - **new**: the scenario does not fail on base. An unchanged file can still give a new finding: the MR can add the first caller that reaches it.
   - **pre-existing**: the same scenario fails on base too.
   - **worsened**: it fails on base, and the MR makes the result worse. The comment covers only the extra harm you can show.
4. Give one verdict with a one-line evidence note:
   - **keep**: you traced the failing path.
   - **question**: the path exists but depends on an assumption you cannot settle in code. The comment asks it.
   - **drop**: a guard or fact disproves it; name the `file:line`.
5. Write a row per finding in `verification.md`: reviewers, verdict, evidence at head and at base, severity, new / pre-existing / worsened, anchor.

## Step 5 — Write the comments

Write `comments.md` in the run folder. Its first line names the MR URL and the reviewed `head_sha`. Then three groups:

1. **Findings**: new and worsened findings, blocker, major and minor, keep or question.
2. **Pre-existing**: findings whose scenario also fails on base, any severity, keep or question. Each comment says so in its first sentence.
3. **Nits**: rule and style findings, any provenance. The heading says the group is optional.

Each entry has a locator heading the user reads, then the body the user pastes. Choose the anchor from GitLab's changed-file list and the reviewed diff:

- a changed line on the new side: `### <path>:<line> (new)`
- a deleted line: `### <old path>:<line> (old)`
- no line of the finding is in the diff: `### General MR comment`, and the body starts with `<path>:<line>` because a general comment has no anchor.

A body for a line comment starts with its text, no `path:line` prefix. It states the defect, the concrete scenario and the smallest fix, in that order. A **question** verdict becomes a question to the author, not a claim.

Run the no-ai-slop editing pass on every body. Apply its editing principles directly; do not run its interactive questions. Keep its notes out of the paste blocks. Then read each edited body against its `verification.md` row: it must still state the verified trigger, consequence and fix.

Before you report, read `glab mr view <iid> -R <group>/<repo> -F json` again (MR source `user`: ask the user for the current head SHA). If `head_sha` moved, mark `comments.md` as written for the old revision in its first line, and ask the user: deliver for the old revision, or start a new run.

Report to the user: the path to `comments.md`, the count per group, the coverage line per reviewer, and **partial** when a reviewer failed. Do not post anything to GitLab. Offer to remove the worker worktrees; remove them only on a yes.

## Common mistakes

| Mistake | Correct action |
|---|---|
| Scope from `origin/<target>..HEAD` | Revisions from `diff_refs`, checked against GitLab's commit and file lists |
| Equal counts accepted as a match | Compare the commit set and the changed paths |
| Workers in the current worktree | Each worker detaches its own new worktree at `head_sha` |
| Codex result accepted without its range | Accept only `resolved` = `<base_sha>..<head_sha>` |
| Codex worker stuck on the size question | `--force` for the soft limit; a hard refusal is a failed review |
| state-audit started without an approved scope | Scope and budget approved in Step 2 and passed in the spec |
| Failed reviewer counted as zero findings | Coverage state per reviewer; the delivery is **partial** |
| Pre-existing because the file did not change | Classify by the scenario at base |
| Comment body starts with `path:line` | Locator in the heading; only a general comment starts with it |
| Waiting for a wake after a session restart | Run Resume: `run-use`, `worker-list`, inbox, report files |
| Worker started twice after a restart | Look for `mr<iid>-<reviewer>` in `worker-list` first |
| Worker started without `--model` and `--effort` | Pass both pins from Step 2 |
