# Invocation — code mode

Code mode does **not** use the `codex review` subcommand. It runs
`scripts/run-code-review.mjs`, which drives `codex exec` with the rubric and a
strict output schema, and validates every finding against the reviewed patch.
`codex review` cannot carry a rubric: its `[PROMPT]` argument is mutually
exclusive with `--uncommitted`, `--base` and `--commit`. There is no transcript
to parse; do not reintroduce one.

## Ticket as intent

Only after an explicit `--ticket <KEY>` (see "Ticket as intent" in `SKILL.md`
for the consent rule and where the file goes):

- Fetch the ticket with any available read-only Jira tool and write the intent
  file: key, summary, description, the acceptance-criteria field when the ticket
  has one, and the `created` and `updated` timestamps. The skill cannot prove the
  text predates the code; the timestamps let the reader judge.
- Leave comments out unless `--ticket-comments` is passed.
- No Jira tool is available, or the fetch fails with `ALLOWLIST_VIOLATION`: say so
  in one line and run without intent. The note then records `intent: none`.
- Pass the file to `prepare` as `--intent <file> --ticket-key <KEY>`. The runner
  never sees `--ticket` or `--ticket-comments`: `--ticket-key` only names the
  source in the note's `intent:` field.

Without an intent, the reviewer takes expected results from contracts and base
behavior, and labels anything else `inferred-from-patch`.

## Two phases

The runner is non-interactive and cannot prompt, but the soft-size guardrail
needs a human decision *between* measuring the patch and spending a Codex call.
So it splits:

```bash
node "${CLAUDE_SKILL_DIR}/scripts/run-code-review.mjs" prepare --uncommitted [flags]
node "${CLAUDE_SKILL_DIR}/scripts/run-code-review.mjs" prepare --base <branch> [flags]
node "${CLAUDE_SKILL_DIR}/scripts/run-code-review.mjs" prepare --commit <sha> [flags]
```

`prepare` also takes the protocol, the intent and the prior record:

| flag | meaning |
|---|---|
| `--protocol v1\|v2` | review protocol (default `v2`): v2 uses `rubric-code-v2.md` and `code-review-output.v2.schema.json`; v1 keeps `rubric-code.md` and the v1 schema unchanged. Any other value is `[usage]`. |
| `--intent <file>` | v2 only: text written before the code (ticket fields, acceptance criteria, spec excerpt, interface contract). A missing, empty or whitespace-only file aborts with `no_intent`; with `--protocol v1` it is `[usage]`. |
| `--ticket-key <KEY>` | names the ticket the `--intent` file came from (a key like `ABC-123`); the note's `intent:` field then holds the key instead of the file name. Without `--intent`, or with another shape, it is `[usage]`. |
| `--previous <record.json>` | v2 only, repair round: the `<slug>.record.json` of an earlier round. Refused with `previous_mismatch` (see "Repair target"); with `--protocol v1` it is `[usage]`. |

`prepare` copies the intent file into the bundle and records `protocol` and
`intent_sha256` in the manifest. `run` reads only the bundle copy and aborts with
`bundle_tampered` when its hash differs; the source file is never read again, so
editing it after `prepare` has no effect. `run` refuses `--protocol`,
`--intent`, `--ticket-key` and `--previous` with `[usage]`: the bundle already
fixes them all.

### Repair target

`--previous` is prepare-only. `prepare` reads the record and refuses with
`previous_mismatch` unless all of these hold:

- the file is readable JSON with a known `record_version` and `protocol: v2`;
- it holds a v2 `result` (`candidates`, `scenarios` and `gaps` are lists of objects);
- its `base_sha` is not `null`: a record of a root-commit review has no base to repair against;
- its `repo_root_commit` equals this repository's first root commit;
- its `base_sha` is an ancestor of the current `HEAD`;
- the target's base equals the record's `base_sha`. A repair round reviews
  base → repair, so pass `--base <record base_sha>`, or `--uncommitted` while `HEAD`
  is still that base. The refusal message names the `--base` value to use;
- with a `--base` or `--commit` target, the working tree has no uncommitted
  changes in scope (untracked files count unless `--tracked-only`). Those
  targets diff commits only, so an uncommitted repair would be left out of the
  patch. Commit the repair first, or use `--uncommitted` while `HEAD` is still
  the record's base.

The prior record's confirmed and unverified candidates, scenarios and gaps reach the
prompt as structured fields, and validation then needs one `prior_findings` entry per
prior confirmed or unverified candidate (`prior_findings_mismatch` otherwise).
`prepare` copies the record into the bundle and stores its hash as
`previous_record_sha256`; `run` aborts with `bundle_tampered` when the copy changed.
When the record's `candidate_sha` is missing (an uncommitted review) or not an
ancestor of `HEAD`, the body states "candidate not reconstructable or not under
HEAD; reviewed base → repair only". Otherwise Codex may read
`git diff <candidate> HEAD` itself.

`prepare` resolves the target, builds the patch, and prints JSON:

```json
{
  "bundle": "/tmp/cxr-bundle-XXXX",
  "bytes": 8231,
  "soft_warn": false,
  "diff_sha256": "…",
  "unreviewable_paths": [],
  "untracked_included": 1,
  "target_resolved": "…"
}
```

It spawns no Codex process. Read `bytes`:

- ≥500 KiB → `prepare` already refused with `too_large`, even with `--force`;
  suggest splitting the change.
- `soft_warn: true` (≥50 KiB) → tell the user the size and ask before continuing,
  unless `--force` was passed.

Then either continue or clean up:

```bash
node "${CLAUDE_SKILL_DIR}/scripts/run-code-review.mjs" run --bundle <dir> [--model <m>] [--deep] [--keep-artifacts] [--context <file>]
node "${CLAUDE_SKILL_DIR}/scripts/run-code-review.mjs" discard --bundle <dir>     # user declined
```

`run` re-hashes the patch against the manifest, spawns Codex exactly once, runs
all three validation layers, and prints a result object containing `ok`,
`reviewer_verdict`, `final_verdict`, `issue_count`, `body`, `record`, and
`frontmatter`. Any failure exits nonzero and prints **no** result. For v2,
`issue_count` counts confirmed plus unverified candidates.

`record` is the structured review record, for both protocols:

- envelope: `record_version`, `protocol`, `repo_root_commit` (first root commit),
  `target_kind`, `base_sha` (merge base for `--base`, first parent for `--commit`
  or `null` for a root commit, `HEAD` at prepare for `--uncommitted`),
  `candidate_sha` (the reviewed commit, `null` for `--uncommitted`), `head_sha`,
  `diff_sha256`, `scope`, `intent_sha256`, `context_sha256`,
  `previous_record_sha256`, `model_resolved`, `reasoning_effort`,
  `rubric_sha256`, `duration_ms` (the Codex child only);
- `result`: the validated Codex output;
- `derived`: `final_verdict`, `cap_reasons` (always `[]` for v1), `unanchored`
  (candidate ids for v2, 1-based issue numbers for v1), `unchecked_paths`.

The v2 `body` has these sections, in order: `## Verdict` (with the cap reasons
when the final verdict differs), `## Confirmed findings`, `## Unverified findings`
(missing evidence and the next check from its gap), `## Scenarios` (id, status,
expected source), `## Gaps and open questions`, `## Prior findings` (only in a
repair round), `## Checked`, `## Incomplete coverage`, `## Refuted`. Empty
Checked, Incomplete coverage and Refuted sections are left out. Each candidate is
listed by its id (`- **C1** [WARNING] …`), with no per-section number: the id is
unique across the note and is the handle for `## Disposition` and `## Comparison`.
`## Prior findings` names the earlier round's ids as `prior C1`, so they cannot be
read as this round's ids.

`--context <file>` passes verification the caller already performed (for example,
a scenario measured red on the base and green on the candidate). It is rendered as
data ahead of the patch and cannot waive a rubric item; a missing file aborts with
`no_context`. Never put conversation history in it.

The runner rejects an unknown flag, a flag missing its value, and a second target
selector with `[usage]`. `run` and `discard` only accept a directory that `prepare`
made, and refuse anything else with `[not_a_bundle]`.

## Scope flags

| flag | meaning |
|---|---|
| `--path <p>` | include only matching paths (repeatable; values union) |
| `--exclude <p>` | exclude matching paths (repeatable; beats `--path`) |
| `--tracked-only` | uncommitted mode: omit untracked files |
| `--repo <dir>` | repo root (default: cwd) |

Values are treated as **literal** paths; the runner builds any pathspec magic
itself, so a value cannot smuggle in `:(glob)` or an attribute selector.

## Writing the note

The runner never writes. Save its result object to a file and pass it to the writer:

```bash
node "${CLAUDE_SKILL_DIR}/scripts/write-note.mjs" \
  --result <result.json> \
  --vault "<notes root or temp dir>" \
  --base-dir codex-reviews \
  --slug review-code-<base-or-uncommitted>-<short-sha> \
  --routing other \
  --no-log \
  [--confirmed] [--dry-run]
```

The shared routing always passes `--no-log`: the writer creates the directory and
prints the absolute note path with `logLine: null`, and the log entry (if any) is
prepended per `## Log integration` in `references/output-routing.md`. Only a `codex-review extension:`
file may omit `--no-log`, against a root that holds `log.md`; the writer then
prepends the entry itself, all-or-nothing with the note.

The writer writes two files that share one slug: `<slug>.record.json` (the result's
`record`, pretty-printed) first, then `<slug>.md`, each through a temp file and a
rename. The note frontmatter names the record in `record:` and carries `protocol:`.
A v2 note also carries `intent:` (the `--ticket-key`, else the intent file name,
else `none`) and `known_limitations`: a list that is empty unless Codex read a tree
other than the reviewed revision. Codex reads the current checkout, so a
`--commit` of an older commit, or a `--base`/`--commit` review with uncommitted
changes in the working tree, gets a line saying so. A `path:line` evidence trace
into an unchanged file then cites the checkout, not the reviewed revision.
Consequences:

- A slug is taken when either `<slug>.md` or `<slug>.record.json` exists, so a rerun
  after a crash between the two writes takes `-2` for both. An orphan record is
  harmless: nothing reads a record that no note names.
- A failed note write attempts to remove the record. If that removal fails, the writer exits 1 and reports `record left at <path>`; the orphan is harmless, and no note exists without its record. A failed log write (extension mode) removes
  the note and the record. No note exists without its record.
- A result with no `record` (from an older runner) is refused: rerun the review.
- The JSON the writer prints holds `path` (the note) and `record` (the record file).
  A repair round passes this record file to `prepare --previous`.

`write-note.mjs` calls `write-decision.mjs` and **refuses to write when the run
failed** or when routing is `unknown` without `--confirmed`. There is no override
flag. Resolve routing per `references/output-routing.md` first and pass the answer in.

## Verdicts

Two fields, and they are not interchangeable:

- `reviewer_verdict` — exactly what Codex returned, after validation. A reviewer
  whose verdict contradicts its own issue severities aborts the run.
- `final_verdict` — derived. In v2 the reviewer verdict counts confirmed
  candidates and, in a repair round, prior candidates classified `persists` (at
  the `severity` their `prior_findings` entry gives, or their prior severity
  when it is `null`). A `PASS` is also capped at `NEEDS-WORK` by a gap with
  `material: true`, an unverified BLOCKER, a prior BLOCKER classified
  `unverified`, or a `violated` scenario that no confirmed or unverified
  candidate, and no prior candidate classified `persists` or `unverified`,
  names; `record.derived.cap_reasons` names
  each rule that fired. If any path changed with no reviewable line content
  (binary, submodule) and the reviewer said `PASS`, this is `NEEDS-WORK`, so a
  `PASS` never overstates coverage.

- The same cap applies when the reviewer's `checked` list leaves out a changed
  path with line content: `frontmatter.unchecked_paths` names those paths, and the
  note lists them under `## Incomplete coverage`. A `PASS` must say what was
  examined per file; an empty `checked` is not a clean review. A renamed file
  counts as checked under either of its paths, and a leading `a/` or `b/` is
  ignored. `checked` entries whose path is not in the patch are listed apart and
  never shown as checked. Consumer of `unchecked_paths`: human audit.

Report both; do not collapse them. The note states which rule fired when they differ.

`frontmatter.review_depth` (`{ tool_calls, reasoning_output_tokens }`) is read
from the Codex session rollout named by the `session id:` header
(`$CODEX_HOME/sessions`, default `~/.codex/sessions`). It is `null` when the
rollout cannot be found. Use it to spot a shallow review; token counts do not
compare across model families.

## Failure modes

All abort with a distinct code, write nothing, and never retry:

`empty_patch`, `too_large`, `octopus_merge`, `git_failed`, `no_intent`, `previous_mismatch`,
`bundle_tampered`, `model_not_allowed`, `model_fallback`, `model_unresolved`, `model_mismatch`,
`drift_before_run`, `drift_during_run`, `codex_failed`, `timeout`, `empty_output`,
`invalid_json`, `schema_violation`, `protocol_mismatch`, `too_many_issues`,
`verdict_mismatch`; v2 adds `duplicate_id`, `bad_reference`, `missing_evidence`,
`ungapped`, `prior_findings_mismatch`. The v2 validation codes mean:

| code | cause |
|---|---|
| `duplicate_id` | two scenarios, candidates or gaps share an id, within one list or across lists |
| `bad_reference` | a `scenario_ids`, `scenario_id` or `candidate_id` names an id that does not exist |
| `missing_evidence` | an `unverified` or `refuted` candidate has no `missing_evidence` (for `refuted`, the refutation reason) |
| `ungapped` | an `open` scenario or an `unverified` candidate is named by no gap |
| `prior_findings_mismatch` | a repair round lacks a `prior_findings` entry for a prior confirmed or unverified candidate, or has one for an unknown id |
| `verdict_mismatch` | the verdict disagrees with the severities of the confirmed candidates and the persisting prior candidates |
| `too_many_issues` | more than 10 confirmed plus unverified candidates |

`codex_failed` (for example "Selected model is at capacity") and `timeout` (Codex
ran past 900 s and was killed with its process group, so the tool subprocesses it
started end too; env `CXR_RUN_TIMEOUT_MS` overrides) keep the bundle and
print `retained for a retry`: rerun `run --bundle <same dir>`, with `--model` to
switch models. Every other code deletes the bundle, so the next attempt starts
with `prepare`.

SIGINT, SIGTERM or SIGHUP to `run`, and any other exit of `run` while Codex is
still running, also kill the Codex process group. Codex runs in its own process
group, so a SIGKILL to `run` or to its group cannot reach it and leaves Codex
running.

## Unanchored findings

A finding whose `path:line` is not an added or deleted line of the patch (a
context line, or a file outside the diff) does not abort the run. It stays in
the result, the note marks it `unanchored: not a changed line of the patch`, and
`frontmatter.unanchored_issues` lists its 1-based number (v1), or
`frontmatter.unanchored_candidates` lists its candidate id (v2). Check the claim
yourself before acting on it, and record it in `## Disposition` like any other:
`#N` for v1, the candidate id for v2 (see "Recording dispositions" in `references/follow-up.md`).

## Changing the code rubric

The rubric must not discourage findings. Keep its anchoring rule and its issue cap
honest: an unanchored finding is kept, not rejected, and an empty `PASS` is not the
expected result. Smoke-check a rubric change with `calibration`, and judge its real
effect with the `## Comparison` count in `references/follow-up.md`.

## Staged files

`--uncommitted` covers modified, untracked, and staged-new files. Do not stage
or edit files between `prepare` and the end of `run`: the drift check aborts
with `drift_during_run`.

## Running inside a Claude Code session

Codex's `-s read-only` Seatbelt cannot initialize inside Claude Code's own Bash sandbox —
macOS does not nest Seatbelt profiles. Codex then reads nothing and reviews the patch text
alone, while still returning `ok: true` and a clean `PASS`. No field distinguishes that run
from a real one, so the runner refuses it with `nested_sandbox`.

Exempt the runner once, in `~/.claude/settings.json`:

```
/sandbox exclude "node <absolute path of this skill>/scripts/run-code-review.mjs *"
/sandbox exclude "node <absolute path of this skill>/scripts/run-exec.mjs *"    # design, plan and duel modes
```

The absolute path is the directory holding `SKILL.md`: Claude Code shows it as the
skill's base directory when the skill loads and substitutes it for
`${CLAUDE_SKILL_DIR}` in `SKILL.md`. Codex does not substitute the variable.

The skill's own test suite has the same problem in another form: run under the
Claude Code sandbox from a write-denied skills directory, the runner tests fail with
`model_unresolved`. Run `node --test` from `scripts/` with the sandbox disabled, or
from a copy of the skill under `$TMPDIR`.

`-s read-only` still binds — the exemption drops only the *outer* sandbox from a process that
carries its own, so the read-only boundary this skill rests on is untouched. Until it is in
place, a `PASS` produced inside a Claude Code session is not evidence the code was examined.
