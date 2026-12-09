# Review note format

Read this before you write a note. Design, plan and duel notes: Claude writes them with `Write`
in the format below. Code notes: `scripts/write-note.mjs` writes them; the format below is the
contract it produces, so never compose or edit a code note body by hand.

## Frontmatter

```yaml
---
title: "Codex review — <target or git ref>"                 # cross-graph (log.md entry line, note listings)
source: codex-review                                       # cross-graph (note discovery / skill attribution)
mode: design | plan | code | duel                          # machine-produced (writer hardcodes it); no in-graph reader
target: <path or git ref>                                  # human-audit
model: <model id used>                                     # human-audit
reasoning_effort: xhigh | high | medium | model-default    # from the runner result: code high|xhigh, design/plan medium|xhigh, duel model-default; human-audit
claude_model: <claude model id or "session-inherit">       # duel mode only; human-audit
shared_prompt_sha256: <sha256 of the shared prompt file>   # duel mode only; build-time input to verify-duel-symmetry.mjs (--recorded-sha); the note copy is human-audit evidence
shared_prompt_verified: true                               # duel mode only; set only after the verify script passed; human-audit (synthesis self-check evidence)
sandbox: read-only                                         # machine-produced (runner emits it); no in-graph reader
rubric: rubric-design.md | rubric-plan.md | rubric-code-v2.md | rubric-code.md | rubric-duel.md   # human-audit (rubric-code.md is code protocol v1)
protocol: v1 | v2                                          # code mode only, from the runner result; human-audit
intent: <ticket key> | <intent file name> | none           # code mode v2 only, from the runner result: where the expectations came from; human-audit
known_limitations: [<text>, …]                             # code mode v2 only, from the runner result: e.g. Codex read HEAD or a dirty working tree, not the reviewed revision of a --commit/--base review; [] when none; human-audit
record: <slug>.record.json                                 # code mode only; written by write-note.mjs next to the note; consumer: --previous in a repair round
repo_root_resolved: true | false                           # human-audit
repo_read: ok | failed                                     # design/plan modes, from the runner JSON; human-audit
date_added: YYYY-MM-DD                                     # cross-graph (log.md entry, note listings)
tags: [codex-review, <mode>]                               # cross-graph (note discovery)
---
```

Every frontmatter field names its consumer: a script that reads it back, a named downstream
workflow, or "human-audit". Do not add a field that has no consumer.

## Body

- **Design / plan modes:** the runner's `body` (Verdict / Issues / Unresolved assumptions /
  Counter-questions), unchanged. The rubric requires the `## Verdict` and `## Issues` headings,
  and Codex emits them.
- **Duel mode:** the synthesis from Step 4 of `references/invocation-duel.md` (`## Verdict` /
  `## Synthesis` / `## Convergence` / `## Divergence` / `## Discarded`), then
  `## Appendix A — Claude proposal` and `## Appendix B — Codex proposal`, each holding that
  generator's raw, unedited proposal.
- **Code mode:** `write-note.mjs` renders the body from the runner's result object.
  - v2 (the default): `## Verdict` (with the cap reasons when the final verdict differs),
    `## Confirmed findings`, `## Unverified findings` (missing evidence and next check),
    `## Scenarios` (id, status, expected source), `## Gaps and open questions`,
    `## Prior findings` (repair rounds only), `## Checked` (each file the reviewer examined and
    how), `## Incomplete coverage` (when `unreviewable_paths` or `unchecked_paths` is non-empty),
    and `## Refuted`. Empty Checked, Incomplete coverage and Refuted sections are left out.
  - v1 (`--protocol v1`): `## Verdict`, `## Issues`, `## Checked`, `## Incomplete coverage` and
    `## Unresolved assumptions` when present.
  - The writer writes `<slug>.record.json`, the structured review record, before the note. The
    frontmatter names it in `record:` and states `protocol:`.

## More than 10 issues

The rubric caps the list at 10 issues. Never truncate the issue list after the fact.

- Design and plan modes: if Codex returns more than 10, write all of them and append this line at
  the end of the note:

  `> [!warning] Codex returned N > 10 issues; rubric cap not held.`
- Code mode: the runner refuses a result with more than 10 issues (v1), or more than 10 confirmed
  plus unverified candidates (v2), with `too_many_issues`. No note is written.

## File name collisions

A note never overwrites an existing file.

- **Design, plan and duel modes (`Write`):** if a file already exists at the chosen path, append
  `-2`, `-3`, … to the file name before `.md`. This applies to an `--out` path too.
- **Code mode (`write-note.mjs`):** the writer picks the name. A slug is taken when either
  `<slug>.md` or `<slug>.record.json` exists in the target directory; the writer then tries
  `<slug>-2`, `<slug>-3`, … for both files, so the note and its record always share one name.
  This applies to an `--out` path too. Use the `path` and `record` the writer prints; they can
  differ from the path you asked for.
