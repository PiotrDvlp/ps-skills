---
name: codex-review
description: "Use when Codex should act as an independent read-only reviewer of a design, plan, or code diff, or run a design duel — \"codex review X\", \"have Codex critique the plan\", \"duel this problem\". Skip if the user wants Codex to apply fixes; use `codex apply` instead."
---

# Codex Review

You are running Codex as an isolated reviewer over a single artifact. Codex critiques; you (Claude Code) capture the output and write the review note. The boundary is load-bearing — Codex is read-only and never writes files; this skill is the only writer.

## Invocation forms

Treat the following as the canonical entry points:

- `/codex-review design <path-to-file.md>`
- `/codex-review plan <path-to-file.md>`
- `/codex-review code` (= diff vs HEAD via `--uncommitted`)
- `/codex-review code --base <branch>`
- `/codex-review code --commit <sha>`
- `/codex-review code --deep` (= same model at `-c model_reasoning_effort="xhigh"` for hard correctness/security work)
- `/codex-review code --ticket <KEY> [--ticket-comments]` (ticket text as the intent; see "Ticket as intent")
- `/codex-review code --intent <file>` (a spec excerpt or interface contract as the intent)
- `/codex-review code --previous <slug>.record.json --base <record base_sha>` (repair round; see "Code repair rounds")
- `/codex-review calibration [--filter <id>] [--model <m>] [--deep] [--threshold <recall>]`
  — smoke-check the reviewer against the known-verdict corpus (`references/calibration/`):
  planted defects found and clean diffs passed. It confirms the runner, schema and model work
  end to end; it cannot rank models or rubrics, so judge a real effect with the `## Comparison`
  count (see Comparison). Read-only by default; `--threshold` turns it into a gate. See
  `references/calibration.md`.
- `/codex-review design <path> --deep` / `/codex-review plan <path> --deep` (same effort raise, via the `codex exec` form)
- `/codex-review duel <path-to-brief.md>` (blind two-track design generation)

Common flags:
- `--model <name>` — model override. Default `gpt-6.2-astra` for all modes, including `--deep` (`DEFAULT_MODEL` in `scripts/code-review-core.mjs`; switched from `gpt-6.1-sol`, decided 2026-12-09; judged in real use against /code-review (see Comparison with /code-review)).
  - Allowed: `gpt-6.2-sol`, `gpt-6.2-astra` (default), `gpt-6.1-sol`, `gpt-6-astra`, `gpt-6-sol`, `gpt-6.1-terra`, `gpt-6-luna`, `gpt-5.6-sol`, `gpt-5.6-terra`, `gpt-5.6-luna` (`ALLOWED_MODELS`, the same list as second-view's). Cheaper tiers are for calibration experiments, not production review defaults. Judge a new default in real use with the `## Comparison` count (see Comparison).
  - **`gpt-5.6-pro` is not usable here** — verified 2026-08-06, it returns HTTP 400 `invalid_request_error`: "The 'gpt-5.6-pro' model is not supported when using Codex with a ChatGPT account." Reject it with a one-line error instead of burning a run on it.
- `--deep` — raises reasoning effort to `xhigh` on the already-resolved model. It never changes the selected model. Use it for high-risk correctness or security work. Without `--deep`, the runners pin the effort: `high` in code mode, `medium` in design and plan modes; duel mode passes none (model default). Every runner passes `--ignore-user-config`, so `~/.codex/config.toml` sets neither the model nor the effort.
  - Valid in `code`, `design`, and `plan` modes. **Reject `--deep` in `duel` mode** with a one-line error: it would raise effort on the Codex track only, and a stronger generator on one side is the exact asymmetry the blindness invariant forbids (see `references/invocation-duel.md`).
  - Every mode's spoke must actually apply the override when `--deep` is passed. If a spoke does not, do **not** record `reasoning_effort: xhigh` — the frontmatter would claim an effort the run never used.
- `--protocol v1|v2` — code mode only: the review protocol. Default `v2`; `v1` is the rollback path and keeps the v1 rubric and schema. A repair round (`--previous`) needs `v2`.
- `--intent <file>` — code mode only, v2 only: text written before the code (ticket fields, acceptance criteria, spec excerpt, interface contract), sent to Codex as delimited data ahead of the patch. A missing, empty or whitespace-only file aborts with `no_intent`.
- `--ticket <KEY>` / `--ticket-comments` — code mode only, skill level: Claude fetches the ticket and writes the intent file; the runner never sees these flags. See "Ticket as intent".
- `--previous <record.json>` — code mode only, v2 only: repair round against the record of an earlier round. See "Code repair rounds".
- `--claude-model <name>` — duel mode only: Claude-side subagent model, one of `sonnet | opus | haiku | fable`. Default: omit to inherit the session model.
- `--repo <path>` — explicit repo root for `-C` (design/plan modes); overrides plan frontmatter and `git rev-parse`
- `--out <path>` — output path override
- `--force` — skip the soft-warn size guardrail and the plan-mode acceptance-criteria gate

## Hard rules (refuse if violated)

1. Codex always runs with `-s read-only`. **Reject any `--sandbox` override** with a one-line error and stop.
2. **Never prefill Codex with conversation history**, memory, or notes. The prompt is the artifact and the rubric. Code mode may add these inputs, each rendered as delimited data that cannot change the rubric or waive a rubric item:
   - `--context <file>` (`run`): verification the caller already performed, as measured results, not opinions or direction.
   - `--intent <file>` (`prepare`): text written before the code, such as ticket fields, acceptance criteria, a spec excerpt or an interface contract.
   - `--previous <record.json>` (`prepare`): this skill's own structured record from an earlier round (repair mode).

   Still forbidden: conversation history, memory, stored notes, and Claude's draft conclusions.
3. **Refuse to run `codex apply`, `codex exec workspace-write`, or any writing Codex subcommand** under this skill. `codex exec` **under `-s read-only`** is permitted — it is how design, plan, duel, and (since 2026-08-15) code mode all invoke Codex. The rule that matters is the sandbox, not the subcommand name: `codex review` was never safer than `codex exec`, it was merely narrower, and it could not carry a rubric.
4. **Hard refuse** if the target artifact is ≥500 KiB. Suggest the user decompose it into smaller artifacts.
5. **Duel mode: both generators get rubric + brief and nothing else.** No conversation history, no hot-cache notes, no memory, no cross-feeding of one proposal into the other. Any per-side prompt asymmetry defeats the mode — refuse and restate the brief-only rule. Codex's read-only sandbox (rule 1) still applies to the duel's Codex track.

## Pre-flight checks

Before invoking Codex, run these in order. Stop with a clear error message if any fails:

1. `command -v codex` — verify the Codex CLI is installed. If missing: tell the user to install Codex CLI 0.130.0+.
2. Verify the target exists:
   - `design` / `plan` mode: `test -f <target-path>` ; if missing, abort.
   - `code` mode: `git rev-parse --is-inside-work-tree` from cwd; if not in a git repo, abort.
   - `plan` mode only, after the file exists: run `node "${CLAUDE_SKILL_DIR}/scripts/check-plan.mjs" <target-path>`. `${CLAUDE_SKILL_DIR}` is the directory holding this file; resolve it yourself where it is not substituted (inside `references/`, or under Codex). Exit 1 means the plan's acceptance criteria are not executable (no command, no expected output, or an unresolved placeholder), a `Task N` section has no verification command or expected result, a `Task N` that adds a test, scanner, verifier or gate has no `Negative proof:` line with a command expected to fail, or a test/typecheck/build is piped into tail/grep/head without `pipefail`; print the script's findings verbatim and stop without calling Codex, unless `--force` was passed. Exit 2 means the file could not be read; stop, `--force` does not apply. Fixing these first saves the Codex round that would only report rubric item 6.
3. Soft warn if the target artifact size ≥50 KiB (`wc -c <target>`); suggest decomposition. At or above 50 KiB, stop and ask unless `--force` was passed.
4. Hard refuse if the target artifact size ≥500 KiB. Stop.
5. For `code` mode only: check for a `## Review mode` heading in **either** `<repo-root>/AGENTS.md` **or** `~/.codex/AGENTS.md` — Codex merges the global file into every session, so the global one covers all repos. Warn only if the heading is in neither (continue anyway). This section is the only lever that exists on what Codex reads; see the sandbox gotcha below for why. The heading alone is not enough: the section must define review mode by the prompt (this skill's runners use `codex exec`, not `codex review`), or it never applies.
6. For `duel` mode only: the brief must be self-contained. If it lacks a clear problem statement, constraints, OR success criteria (judged loosely, not by literal headings), warn that a thin brief produces divergence noise rather than signal, and continue only on user confirmation or `--force`.

## Gotchas

- **Code mode does not use `codex review` and has no transcript to parse. Do not reintroduce one.** Why this matters: `codex review`'s `[PROMPT]` argument is mutually exclusive with `--uncommitted`, `--base`, and `--commit`, so code mode could never deliver a rubric — and across 81 notes written that way the structured branch fired **zero** times (25 PASS-shaped, 55 unstructured `NEEDS-WORK` fallback). `NEEDS-WORK` meant only "Codex returned prose", and the whole transcript-parsing protocol existed to compensate for the missing rubric. Code mode now runs `scripts/run-code-review.mjs`, which gets a strict `--output-schema` and validates every finding against the reviewed patch. See `references/invocation-code.md`.
- **A code-mode `PASS` means every path in scope was reviewable and checked.** Why this matters: binary and submodule changes have no citable line, and a reviewer can return a clean `PASS` after a few tool calls without examining every file. The runner records `unreviewable_paths` and `unchecked_paths` (changed files missing from the reviewer's `checked` list) and caps `final_verdict` at `NEEDS-WORK` when either is non-empty, while preserving `reviewer_verdict` verbatim. Report both; do not collapse them.
- **The rubric must not discourage findings.** Why this matters: on 2026-11-09, 7 of 8 real reviews returned PASS while `/code-review` found defects in the same changes. The rubric said an unanchored citation rejects the whole run (false since unanchored findings are kept) and called an empty PASS "expected"; the global `~/.codex/AGENTS.md` Pushback contract ("Don't stack objections") also reached the reviewer. Keep the rubric's anchoring rule and cap honest. Smoke-check a rubric change with `calibration`, and judge its real effect with the `## Comparison` count.
- **`-s read-only` is non-negotiable: without it the reviewer silently inherits `sandbox_mode` from `~/.codex/config.toml` (`workspace-write` today), with no error.** Why this matters: the flag is the only thing making the reviewer read-only; an omission yields a reviewer that can edit the very files it is judging — the boundary this skill is built on — and nothing in the output reveals it. Do not rely on the config default being the mild one. There is no read-scoping counterpart: the sandbox governs writes only, so `AGENTS.md` is the only lever on what Codex reads.
- **Reject `--sandbox` overrides, `codex apply`, `codex exec workspace-write`, and any writing Codex subcommand under this skill; `codex exec` under `-s read-only` is the permitted invocation.** Why this matters: the read-only sandbox is what makes Codex a trustable independent reviewer in this skill's design. Any write capability collapses the boundary that justifies the skill's existence — at that point the user should run `codex apply` themselves. (From the `## Hard rules` section.)

- **Never hand-write a `codex exec` line; call a runner.** Why this matters: design, plan and duel modes used to type the command by hand, with no model check, effort inherited from the user config, and a log grep for blind runs that matched its own prompt echo. `scripts/run-exec.mjs` builds the argv, checks the result and prints JSON; `scripts/run-code-review.mjs` does the same for code mode.
- **`--ignore-user-config` is on every Codex call.** Why this matters: under `-s read-only` Codex still loads every MCP server and plugin from `~/.codex/config.toml`, so a reviewer could query Jira, Slack or drive computer use. The flag drops them; `AGENTS.md` files still load (probe 2026-11-08, codex-cli 0.167.0).

## Running Codex

Run every runner (`run-code-review.mjs run`, `run-exec.mjs`, `run-calibration.mjs run`) as one bare Bash call with `run_in_background: true`, exactly as its command block shows it: no `cd`, `;`, `&&`, `||`, pipe, redirection (except `2>&1`), subshell or prefix. Only a bare call matches a `sandbox.excludedCommands` entry for the runner; any other shape runs inside the Claude Code sandbox, and the runner refuses with `nested_sandbox`. If a bare call still refuses with `nested_sandbox` (no entry for it), rerun it with `dangerouslyDisableSandbox: true` where the session allows that; where it does not (`allowUnsandboxedCommands: false`), give the user the same line to run with a `!` prefix. Then wait for the completion notice. Do not poll and do not run Codex in the foreground.

- Why background: 338 `codex exec` runs, Oct–Nov 2026, took a median 90–135 s and up to 577 s for reviews, 170–210 s median for proposals. The foreground Bash default timeout is 120 s and its maximum is 600 s, below the runners' 900 s timeout. A background call has no such cap.
- Why outside the sandbox: Codex's `-s read-only` is a Seatbelt sandbox, and Seatbelt cannot nest inside the Claude Code sandbox; the runners refuse such a run (`nested_sandbox`), and code mode would otherwise review blind. Codex's own `-s read-only` still binds.

## Resolution and invocation (spokes)

Load references/repo-root.md for the `-C <repo-root>` resolution order used by design/plan modes.
Load references/output-routing.md for the `--out` flag and the notes-root routing.
Load references/invocation-design-plan.md for the `run-exec.mjs` runner used by design/plan modes (and the duel's Codex track).
Load references/invocation-code.md for the two-phase `run-code-review.mjs` protocol used by code mode (prepare → size decision → run → write-note).
Load references/rubric-duel.md for the shared proposal rubric given verbatim to both duel generators.
Load references/invocation-duel.md for the duel parallel-blind execution protocol and synthesis structure.
Load references/calibration.md for the `calibration` invocation — corpus, scoring, and interpretation (a smoke check over known-verdict diffs).

## Ticket as intent

Ticket text goes to OpenAI through Codex. Only an explicit `--ticket <KEY>` fetches a ticket: that flag is the user's consent, per run, to send the ticket text out. Do not detect a key from the branch name, the commit messages or the conversation.

- Claude fetches the ticket with any available read-only Jira tool and writes the intent file: key, summary, description, the acceptance-criteria field when the ticket has one, and the `created` and `updated` timestamps. The skill cannot prove the text predates the code; the timestamps let the reader judge.
- Write the intent file outside the repository, for example under `$TMPDIR`. Inside the repository, `--uncommitted` picks it up as an untracked file: the ticket then becomes part of the reviewed patch, and a `PASS` is capped when Codex does not list it in `checked`.
- Comments are left out unless `--ticket-comments` is passed.
- No Jira tool is available, or the fetch fails with `ALLOWLIST_VIOLATION`: say so in one line and run without intent. The note then records `intent: none`.
- Pass the file to `prepare` as `--intent <file> --ticket-key <KEY>`. The runner never sees `--ticket` or `--ticket-comments` and stays tool-agnostic: `--ticket-key` only names the source in the note's `intent:` field. The runner copies the file into the bundle, so editing it afterwards has no effect.

Without an intent, the reviewer takes expected results from contracts and base behavior, and labels anything else `inferred-from-patch`.

## Writing the review note

The note is written by THIS skill (Claude), not by Codex. Codex is read-only.

Frontmatter:

```yaml
---
title: "Codex review — <target or git ref>"                               # cross-graph (log.md entry line, note listings)
source: codex-review                                                     # cross-graph (note discovery / skill attribution)
mode: design | plan | code | duel                                        # machine-produced (writer hardcodes it); no in-graph reader
target: <path or git ref>                                                # human-audit
model: <model id used>                                                   # human-audit
reasoning_effort: xhigh | high | medium | model-default    # from the runner result; code high|xhigh, design/plan medium|xhigh, duel model-default; older notes say config-inherit   # human-audit
claude_model: <claude model id or "session-inherit">      # duel mode only   # human-audit
shared_prompt_sha256: <sha256 of the shared prompt file>   # duel mode only — build-time input to verify-duel-symmetry.mjs (passed as --recorded-sha); the note copy is human-audit evidence
shared_prompt_verified: true                               # duel mode only — set only after the verify script passed   # human-audit (synthesis self-check evidence)
sandbox: read-only                                                       # machine-produced (runner emits it); no in-graph reader
rubric: rubric-design.md | rubric-plan.md | rubric-code-v2.md | rubric-code.md | rubric-duel.md   # human-audit (rubric-code.md is code protocol v1)
protocol: v1 | v2                                          # code mode only, from the runner result; human-audit
intent: <ticket key> | <intent file name> | none           # code mode v2 only, from the runner result: where the expectations came from; human-audit
known_limitations: [<text>, …]                             # code mode v2 only, from the runner result: e.g. Codex read HEAD or a dirty working tree, not the reviewed revision of a --commit/--base review; [] when none; human-audit
record: <slug>.record.json                                 # code mode only; written by write-note.mjs next to the note; consumer: --previous in a repair round
repo_root_resolved: true | false                                        # human-audit
repo_read: ok | failed                                     # design/plan modes, from the runner JSON; human-audit — run-exec.mjs refuses a nested-Seatbelt run, so new notes say ok; failed appears in older notes only
date_added: YYYY-MM-DD                                                   # cross-graph (log.md entry, note listings)
tags: [codex-review, <mode>]                                             # cross-graph (note discovery)
---
```

**Every frontmatter field names its consumer at introduction** — an in-graph job (a script that reads it back), a named downstream workflow, or explicitly "human audit". A field with no consumer doesn't get added: frontmatter is where dead arrows accrete.

Body:

- **Design / plan modes** — the validated Codex output (Verdict / Issues / Unresolved assumptions / Counter-questions), unchanged. The two required headings come from the rubric and Codex emits them directly.
- **Code mode** — written by `scripts/write-note.mjs` from the runner's result object, not by hand. The v2 body (the default) renders `## Verdict` (with the cap reasons when the final verdict differs), `## Confirmed findings`, `## Unverified findings` (missing evidence and next check), `## Scenarios` (id, status, expected source), `## Gaps and open questions`, `## Prior findings` (repair rounds only), `## Checked` (each file the reviewer examined and how), `## Incomplete coverage` when `unreviewable_paths` or `unchecked_paths` is non-empty, and `## Refuted`; empty Checked, Incomplete coverage and Refuted sections are left out. The v1 body (`--protocol v1`) renders `## Verdict`, `## Issues`, `## Checked`, `## Incomplete coverage` and `## Unresolved assumptions` when present. The writer also writes `<slug>.record.json`, the structured review record, before the note, and the frontmatter names it in `record:` and states the `protocol:`. The note's slug is taken when either `<slug>.md` or `<slug>.record.json` exists, so both files always share one name. The shared routing calls it with `--no-log` and prepends the log entry per "Log integration", and only an extension may let the writer prepend the entry itself. Do not compose this body manually; the writer refuses on a failed run and that gate is the point.
- **Duel mode** — the synthesis produced by *Invocation — duel mode* Step 4 (`## Verdict` / `## Synthesis` / `## Convergence` / `## Divergence` / `## Discarded`), followed by `## Appendix A — Claude proposal` and `## Appendix B — Codex proposal`, each holding that generator's raw unedited proposal.

**Never truncate the issue list after the fact.** The rubric caps at 10 issues upstream. In design and plan modes, if Codex returns more than 10:
- Write all of them.
- Append a one-line warning at the end of the note: `> [!warning] Codex returned N > 10 issues; rubric cap not held.`

In code mode the runner rejects a result with more than 10 issues (v1) or more than 10 confirmed plus unverified candidates (v2) with `too_many_issues`, and no note is written.

Write the file with `Write`. If a file with the same path already exists, append a `-2`, `-3`, ... suffix.

## Log integration

Only when the user's `CLAUDE.md` has an `Activity log: <file>` line and that file exists. Prepend one entry immediately after the `<!-- log:entries -->` sentinel:

```markdown
## [<date>] codex-review | <title> → [[<slug>]]
```

Use `Read` first (the file changes frequently), then `Edit` with `replace_all: false` on the sentinel line. If the sentinel is missing, say so in one sentence and keep the note; do not append elsewhere. No `Activity log:` line: skip this section.

The shared code-mode routing always passes `--no-log` to the writer and prepends the entry here. Only a `codex-review extension:` file may omit `--no-log`, and then only for a notes root that holds its own `log.md`, so the writer's all-or-nothing note-plus-log handoff applies.

## Confirmation message

After writing, respond with a one-line summary:

```
Codex review saved to <absolute-path> (verdict: <VERDICT>, issues: <count>)
```

For `duel` mode, use instead:

```
Design duel saved to <absolute-path> (verdict: <winner-or-hybrid>, convergence points: <N>, divergence points: <M>)
```

Then stop. Do not auto-iterate, do not address the issues, do not re-invoke Codex. The user (or Claude in the next turn) decides what to act on.

## Recording dispositions

Whoever later acts on the review (fixing the plan before presenting it, or deciding not to) appends one section to the review note, one line per issue. Design, plan and code v1 notes name an issue `#N`, numbered by its position in `## Issues`:

```markdown
## Disposition

- #1 accepted: <what changed, where>
- #2 rejected: <why the finding does not hold, with evidence>
```

A code v2 note has no `## Issues` section. Name each confirmed or unverified candidate by its id, which is unique across the whole note (`## Confirmed findings`, `## Unverified findings` and `## Refuted` share one sequence):

```markdown
## Disposition

- C1 accepted: <what changed, where>
- C2 rejected: <why the finding does not hold, with evidence>
```

- Every issue gets a line; `rejected` always carries a reason. Refuted candidates need no line.
- In a repair round, `## Prior findings` shows the earlier round's ids as `prior C1`. They are not this round's ids; record their dispositions in the earlier round's note.
- Reject a finding that rests on a repo the reviewer could not read only after checking the claim yourself.
- Keep this exact line shape: tooling that mines review notes can then skip `#N rejected` and `CN rejected` issues, so a known-wrong finding is not learned from. Free-prose dispositions are not parsed.

## Comparison with /code-review

When a diff gets both a `codex-review` and a Claude `/code-review`, append `## Comparison` to the codex-review note: one line per distinct finding from either reviewer, in this shape:

```markdown
## Comparison

- <codex id or -> | <claude #N or -> | both|codex-only|claude-only | accepted|rejected|open: <one-line defect>
```

- The codex id is the candidate id (`C1`) in a v2 note and `#N` in a v1 note, the same handle as in `## Disposition`.
- Two findings are `both` only when cause and consequence match.
- `accepted` or `rejected` follows the user's decision, as in `## Disposition`. A finding still undecided is `open`.
- Every line ends in `: <one-line defect>`, whatever its status, for example `- C1 | #2 | both | accepted: null guard missing in toFixed call`.
- Count across notes with one command. Write the notes root as the `Notes root:` path from CLAUDE.md:

```bash
rg -I -o "\| (both|codex-only|claude-only) \| accepted" "<that path>" -g "**/codex-reviews/*.md" | sort | uniq -c
```

A rise in `claude-only | accepted` lines is the signal that the reviewer misses defects that `/code-review` finds. Judge a model or protocol change with this count in real use. Without a `Notes root:` line, count over the directory that holds the `codex-reviews` notes.

## Repeat rounds on the same target

Before deciding on another round for a target that already has a review note (same slug with a `-2`, `-3` … suffix), compare the new issues with every earlier round's issues and dispositions:

- **Repeat:** the theme already appeared in an earlier round and was marked accepted — baseline ordering, acceptance wording, step atomicity, gate or data prerequisites, reworded.
- **Stop when every new issue is a repeat or a verification-process WARNING.** Record them in `## Disposition`, then tell the user in one line which themes keep coming back, so they decide whether the plan or the reviewer is wrong. Do not start round N+1 on your own.
- **A new BLOCKER on substance** (wrong behaviour, missing requirement, security, data loss) always justifies another round.

Why: one plan review ran 5 rounds and 36 issues, still BLOCKER at round 5, with the same three themes recurring every round; every finding was acted on, so the cost was rounds, not false positives.

### Code repair rounds (`--previous`)

A code round after a fix re-reviews the repaired revision against the earlier round's record: pass `--previous <slug>.record.json` to `prepare` (protocol v2 only), with the target `--base <record base_sha>` (the `base_sha` field of that record), or `--uncommitted` while `HEAD` is still the record's base. The patch is then base → repair. `prepare` refuses with `previous_mismatch` unless the record is a v2 record from this repository whose base is an ancestor of `HEAD`, and the target's base equals the record's `base_sha`. A `--base` or `--commit` patch holds commits only, so `prepare` also refuses it while the working tree has uncommitted changes in scope: commit the repair first, or use `--uncommitted` while `HEAD` is still the record's base. When the reviewed candidate is uncommitted or no longer under `HEAD`, the note says "candidate not reconstructable or not under HEAD; reviewed base → repair only".

- Where a case is executable, run it on the candidate and on the repair, and pass both results through `--context`.
- **Close the review** when no confirmed BLOCKER persists, the required checks pass, and every remaining material gap has its impact, verification gap, owner and decision under `## Remaining risks`.
- `## Remaining risks` holds one line per material gap, in a fixed shape like `## Disposition`:
  - `- G2 accepted-by <person> <date>: <decision>`
  - `- G2 open: <next step>`
- A time limit can end the review. An open material gap then still needs the user's explicit release decision; do not record `accepted-by` without it.
- The next repair round reads the prior gaps from the record, not from these lines.

## Boundaries

- Do not auto-fix any issue Codex raises. Apply is a separate concern.
- Do not edit the target file under any circumstance.
- Do not pass conversation history, hot-cache notes, or memory entries to Codex. Artifact + rubric only. **This constrains what this skill sends, not what Codex reads.** `-s read-only` is a *write* sandbox: verified 2026-08-06 on Codex 0.144.5, it grants `access: read` on `{kind: root}` — the whole filesystem. Codex shells out during a review and has been observed self-loading a personal hot-cache note unprompted. Treat reviewer isolation as a best-effort property of the prompt, not an enforced one, and discount a review that cites context it was never handed.
- Do not invoke Codex more than once per `/codex-review` call. Each invocation = one round. If the user wants another pass, they reinvoke explicitly.
