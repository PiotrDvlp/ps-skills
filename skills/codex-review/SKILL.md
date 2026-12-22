---
name: codex-review
description: "Use when Codex should act as an independent read-only reviewer of a design, plan, or code diff, or run a design duel — \"codex review X\", \"have Codex critique the plan\", \"duel this problem\". Skip if the user wants Codex to apply fixes; use `codex apply` instead."
---

# Codex Review

Codex runs read-only and only critiques. This skill (Claude Code) writes the review note, either with `Write` or through `scripts/write-note.mjs`. Codex never writes files.

## Invocation forms

- `/codex-review design <path-to-file.md>`
- `/codex-review plan <path-to-file.md>`
- `/codex-review code` (diff vs `HEAD` via `--uncommitted`)
- `/codex-review code --base <branch>`
- `/codex-review code --commit <sha>`
- `/codex-review code --deep` (same model at `-c model_reasoning_effort="xhigh"` for hard correctness or security work)
- `/codex-review code --ticket <KEY> [--ticket-comments]` (ticket text as the intent; see "Ticket as intent")
- `/codex-review code --intent <file>` (a spec excerpt or interface contract as the intent)
- `/codex-review code --previous <slug>.record.json --base <record base_sha>` (repair round)
- `/codex-review design <path> --deep` / `/codex-review plan <path> --deep`
- `/codex-review duel <path-to-brief.md>` (blind two-track design generation)
- `/codex-review calibration [--filter <id>] [--model <m>] [--deep] [--protocol v1|v2] [--threshold <recall>]`: a smoke check over the known-verdict corpus in `references/calibration/` (planted defects found, clean diffs passed). It confirms that the runner, schema and model work end to end. It cannot rank models or rubrics: judge a real effect with the `## Comparison` count in `references/follow-up.md`. It is read-only measurement unless `--threshold` makes it a gate.

Flags:

- `--model <name>` (all modes): default `gpt-6.2-astra`, also with `--deep` (`DEFAULT_MODEL` in `scripts/code-review-core.mjs`).
  - Allowed (`ALLOWED_MODELS`): `gpt-6.2-sol`, `gpt-6.2-astra`, `gpt-6.1-sol`, `gpt-6-astra`, `gpt-6-sol`, `gpt-6.1-terra`, `gpt-6-luna`, `gpt-5.6-sol`, `gpt-5.6-terra`, `gpt-5.6-luna`. Cheaper tiers are for calibration experiments, not production review defaults. Judge a new default in real use with the `## Comparison` count.
  - `gpt-5.6-pro` is not usable: Codex refuses it on a ChatGPT account. Reject it with a one-line error and do not start a run.
- `--deep` (code, design, plan, calibration): raises reasoning effort to `xhigh` on the resolved model. It never changes the model. Without it the runners pin `high` in code mode and `medium` in design and plan modes; duel mode passes no effort (model default).
  - **Reject `--deep` in duel mode** with a one-line error: it would raise effort on the Codex track only, the asymmetry the blindness invariant forbids.
  - Take `reasoning_effort` for the note from the runner result, never from the flag.
- `--protocol v1|v2` (code, calibration): review protocol, default `v2`. `v1` is the rollback path with the v1 rubric and schema. A repair round (`--previous`) needs `v2`.
- `--intent <file>` (code, v2): text written before the code, sent as delimited data ahead of the patch. A missing, empty or whitespace-only file aborts with `no_intent`.
- `--ticket <KEY>` / `--ticket-comments` (code, skill level): Claude fetches the ticket and writes the intent file; the runner never sees these flags. See "Ticket as intent".
- `--previous <record.json>` (code, v2): repair round against the record of an earlier round.
- `--context <file>` (code, `run` phase): verification already performed. See hard rule 2.
- `--filter <id>`, `--threshold <recall>` (calibration only): one fixture; exit 1 when recall is below the value.
- `--claude-model <name>` (duel): model of the Claude-track subagent, one of `sonnet | opus | haiku | fable`. Omit it to inherit the session model.
- `--repo <path>` (design, plan; duel only when the user passes it): repo root for `-C`; overrides plan frontmatter and `git rev-parse`. See `references/repo-root.md`.
- `--out <path>` (all review modes): output path override. See `references/output-routing.md`.
- `--force`: skips the size question, the plan acceptance-criteria gate (`check-plan.mjs` exit 1) and the thin-brief question in duel mode. It never skips the hard size refusal or `check-plan.mjs` exit 2.

## Hard rules (refuse if violated)

1. Codex always runs with `-s read-only`. Without that flag Codex silently takes `sandbox_mode` from `~/.codex/config.toml`, which can let it edit the files it judges. **Reject any `--sandbox` override** with a one-line error and stop.
2. **What Codex receives.** This table is the complete list. Each extra input reaches Codex as delimited data and cannot change the rubric or waive a rubric item.

   | Input | Mode | Phase | Content |
   |---|---|---|---|
   | target artifact + rubric | design, plan, code | — | the file or patch, and its `references/rubric-*.md` |
   | brief + `references/rubric-duel.md` | duel | — | the shared prompt file, identical for both tracks |
   | `--context <file>` | code | `run` | verification the caller already performed: measured results, not opinions or direction |
   | `--intent <file>` | code, v2 | `prepare` | text written before the code. Ticket text only with an explicit `--ticket` |
   | `--previous <record.json>` | code, v2 | `prepare` | this skill's own record of an earlier round |

   Never send conversation history, memory, stored or hot-cache notes, or Claude's draft conclusions. This rule limits what the skill sends, not what Codex reads: `-s read-only` restricts writes only, and Codex can read the whole filesystem. Treat reviewer isolation as best effort, and discount a review that cites context it was never handed.
3. **Refuse `codex apply`, `codex exec` with a writing sandbox, and any writing Codex subcommand.** `codex exec` under `-s read-only` is the permitted invocation in every mode. If the user wants fixes applied, they run `codex apply` themselves.
4. **Refuse a target of 500 KiB (512000 bytes) or more, even with `--force`.** Suggest that the user split it into smaller artifacts.
5. **Duel mode: both generators get the rubric and the brief, nothing else.** No conversation history, notes or memory, and no cross-feeding of one proposal into the other. Refuse any per-side prompt difference and restate the brief-only rule. Rule 1 also applies to the duel's Codex track.
6. During this skill's run, do not fix any issue Codex raises and never edit the target file. After the final report, the caller may fix a plan or design when the user's instructions ask for it.

## Pre-flight checks

Run these in order before Codex starts. Stop with a clear message when one fails.

1. `command -v codex`. If missing, tell the user to install Codex CLI 0.130.0 or later.
2. Target:
   - design / plan / duel: `test -f <target-path>`; abort if missing.
   - code: `git rev-parse --is-inside-work-tree` from cwd; abort outside a git repo.
3. Plan mode only: `node "${CLAUDE_SKILL_DIR}/scripts/check-plan.mjs" <target-path>`. `${CLAUDE_SKILL_DIR}` is the directory holding this file; resolve it yourself where it is not substituted (inside `references/`, or under Codex).
   - Exit 1: the plan fails a check. Print the script's findings verbatim and stop without calling Codex, unless `--force` was passed.
   - Exit 2: the file could not be read. Stop; `--force` does not apply.
4. Size of a design, plan or duel file (`wc -c <target>`):
   - 512000 bytes or more: refuse (hard rule 4), even with `--force`.
   - 51200 to 511999 bytes: give the size, suggest splitting, and ask before you continue, unless `--force` was passed.
   - Code mode: `prepare` measures the patch and applies the same limits (`references/invocation-code.md`).
5. Code mode only: look for a `## Review mode` heading in `<repo-root>/AGENTS.md` or `~/.codex/AGENTS.md` (Codex merges the global file into every session). If neither has it, warn and continue. `AGENTS.md` is the only control over what Codex reads. The section must recognize review mode from the prompt, because the runners call `codex exec`, not `codex review`.
6. Duel mode only: the brief must state a problem, constraints and success criteria (judged loosely, not by literal headings). If one is missing, warn that a thin brief produces divergence noise, and continue only after the user confirms or with `--force`.

## Running Codex

Never type a `codex exec` line by hand: call a runner. `scripts/run-code-review.mjs` serves code mode, `scripts/run-exec.mjs` design, plan and the duel's Codex track, and `scripts/run-calibration.mjs` calibration. The runners build the argv, check the model and the result, and print JSON. Each runner passes `--ignore-user-config`, so `~/.codex/config.toml` sets no model, effort, MCP server or plugin for the reviewer. `AGENTS.md` files still load.

Run every call that starts Codex (`run-code-review.mjs run`, `run-exec.mjs`, `run-calibration.mjs run`) as one bare Bash call with `run_in_background: true`, exactly as its command block shows it: no `cd`, `;`, `&&`, `||`, pipe, redirection (except `2>&1`), subshell or prefix. Only a bare call matches a `sandbox.excludedCommands` entry for the runner. Any other shape runs inside the Claude Code sandbox, and the runner refuses with `nested_sandbox`. If a bare call still refuses with `nested_sandbox` (no entry for it), rerun it with `dangerouslyDisableSandbox: true` where the session allows that. Where it does not (`allowUnsandboxedCommands: false`), give the user the same line to run with a `!` prefix. Then wait for the completion notice. Do not poll, and do not run Codex in the foreground.

- Background, because a review can take longer than the foreground Bash maximum (600 s); the runners allow 900 s.
- Outside the Claude Code sandbox, because Codex's `-s read-only` is a Seatbelt sandbox that cannot nest inside it; Codex would review blind. Codex's own `-s read-only` still applies.

## References

Read each file before the action named in its row.

| File | Mode | Read before |
|---|---|---|
| `references/invocation-code.md` | code | any Jira fetch, `prepare`, and any edit of a `rubric-code*.md` file |
| `references/invocation-design-plan.md` | design, plan | starting `run-exec.mjs` |
| `references/repo-root.md` | design, plan | choosing `--repo` |
| `references/invocation-duel.md` | duel | building the shared prompt |
| `references/rubric-duel.md` | duel | building the shared prompt (it goes in verbatim) |
| `references/calibration.md` | calibration | starting `run-calibration.mjs` |
| `references/output-routing.md` | all review modes | choosing where the note goes |
| `references/note-format.md` | all review modes | writing the note (code mode: calling `write-note.mjs`) |
| `references/follow-up.md` | all review modes | acting on a review, comparing it with `/code-review`, deciding on another round, or passing `--previous` |

## Ticket as intent

Ticket text goes to OpenAI through Codex. Only an explicit `--ticket <KEY>` fetches a ticket: that flag is the user's consent, per run, to send the ticket text out. Do not take a key from the branch name, the commit messages or the conversation, even when a Jira tool is available. Write the intent file outside the repository, for example under `$TMPDIR`: inside it, `--uncommitted` picks the file up as untracked, so the ticket becomes part of the reviewed patch. The rest of the procedure is in `references/invocation-code.md`.

## Writing the note

Each mode has one writer:

- **Code mode:** `scripts/write-note.mjs` writes the note and its record. Never write or edit a code note body by hand; the writer refuses on a failed run, and that gate is the point.
- **Design, plan and duel modes:** Claude writes the note with `Write`.

`references/output-routing.md` decides the path and the log entry. `references/note-format.md` gives the frontmatter, the body per mode, and the collision rule.

## Confirmation message

After the note is written, reply with one line:

```
Codex review saved to <absolute-path> (verdict: <VERDICT>, issues: <count>)
```

For `duel` mode, use instead:

```
Design duel saved to <absolute-path> (verdict: <winner-or-hybrid>, convergence points: <N>, divergence points: <M>)
```

When the note is in a temp directory, say so in the same reply (`references/output-routing.md`).

Then stop. Do not iterate, do not address the issues, do not start Codex again. The run ends here; what to act on is decided after it (rule 6). A review or a duel is one Codex round per invocation; another round needs a new invocation from the user. Rerunning a runner that refused with `nested_sandbox` before Codex started is not a second round, and neither is the `run --bundle <same dir>` retry after `codex_failed` or `timeout` that `references/invocation-code.md` prescribes. Calibration is the exception: its runner makes one Codex call per fixture.
