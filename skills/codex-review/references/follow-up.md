# After the review

Read this before you act on a review note, compare it with a `/code-review`, decide on another
round, or pass `--previous`. The target checks that `prepare` applies to `--previous` are in
`references/invocation-code.md` ("Repair target").

## Recording dispositions

Whoever acts on the review (fixes the artifact, or decides not to) appends one section to the
review note, one line per issue. Design, plan and code v1 notes name an issue `#N`, numbered by
its position in `## Issues`:

```markdown
## Disposition

- #1 accepted: <what changed, where>
- #2 rejected: <why the finding does not hold, with evidence>
- #3 declined: <the finding holds; why it is not fixed here, and the follow-up if there is one>
```

A code v2 note has no `## Issues` section. Name each confirmed or unverified candidate by its id,
which is unique across the whole note (`## Confirmed findings`, `## Unverified findings` and
`## Refuted` share one sequence):

```markdown
## Disposition

- C1 accepted: <what changed, where>
- C2 rejected: <why the finding does not hold, with evidence>
- C3 declined: <the finding holds; why it is not fixed here, and the follow-up if there is one>
```

- Every issue gets a line; `rejected` and `declined` always carry a reason. Refuted candidates need
  no line.
- Choose between the two by one question: is the finding true? False → `rejected`. True but not
  fixed (out of scope, bounded harm, the fix costs more than the defect, deferred) → `declined`.
- A BLOCKER is `declined` only on the user's explicit decision.
- In a repair round, `## Prior findings` shows the earlier round's ids as `prior C1`. They are not
  this round's ids; record their dispositions in the earlier round's note.
- Reject a finding that rests on a repo the reviewer could not read only after you check the
  claim yourself.
- Keep this exact line shape: tooling that mines review notes skips `#N rejected` and
  `CN rejected` issues, so a known-wrong finding is not learned from. A `declined` finding stays in
  as evidence. The tooling does not parse free prose.

## Comparison with /code-review

When a diff gets both a `codex-review` and a Claude `/code-review`, append `## Comparison` to the
codex-review note: one line per distinct finding from either reviewer, in this shape:

```markdown
## Comparison

- <codex id or -> | <claude #N or -> | both|codex-only|claude-only | accepted|declined|rejected|open: <one-line defect>
```

- The codex id is the candidate id (`C1`) in a v2 note and `#N` in a v1 note, the same handle as
  in `## Disposition`.
- Two findings are `both` only when cause and consequence match.
- `accepted`, `declined` or `rejected` follows the user's decision, as in `## Disposition`. A
  finding still undecided is `open`.
- Every line ends in `: <one-line defect>`, whatever its status, for example
  `- C1 | #2 | both | accepted: null guard missing in toFixed call`.
- Count across notes with one command. Write the notes root as the `Notes root:` path from
  CLAUDE.md:

```bash
rg -I -o "\| (both|codex-only|claude-only) \| (accepted|declined)" "<that path>" -g "**/codex-reviews/*.md" | sort | uniq -c
```

A rise in `claude-only` lines, accepted or declined, means the reviewer misses defects that
`/code-review` finds. Judge a model, rubric or protocol change with this count in real use. Without a
`Notes root:` line, count over the directory that holds the `codex-reviews` notes.

## Repeat rounds on the same target

Before you decide on another round for a target that already has a review note (same slug with a
`-2`, `-3` … suffix), compare the new issues with the issues and dispositions of every earlier
round:

- **Repeat:** the theme already appeared in an earlier round and was marked accepted (baseline
  ordering, acceptance wording, step atomicity, gate or data prerequisites), reworded.
- **Stop when every new issue is a repeat or a verification-process WARNING.** Record them in
  `## Disposition`, then tell the user in one line which themes keep coming back, so they decide
  whether the artifact or the reviewer is wrong. Do not start round N+1 on your own.
- **A new BLOCKER on substance** (wrong behaviour, missing requirement, security, data loss)
  always justifies another round.

## Code repair rounds (`--previous`)

A code round after a fix re-reviews the repaired revision against the earlier round's record.
Pass `--previous <slug>.record.json` to `prepare` (protocol v2 only), with `--base <record base_sha>`
(the `base_sha` field of that record), or `--uncommitted` while `HEAD` is still the record's base.
The patch is then base → repair.

- Where a case is executable, run it on the candidate and on the repair, and pass both results
  through `--context`.
- **Close the review** when no confirmed BLOCKER persists, the required checks pass, and every
  remaining material gap has its impact, verification gap, owner and decision under
  `## Remaining risks`.
- `## Remaining risks` holds one line per material gap, in a fixed shape like `## Disposition`:
  - `- G2 accepted-by <person> <date>: <decision>`
  - `- G2 open: <next step>`
- A time limit can end the review. An open material gap then still needs the user's explicit
  release decision; do not record `accepted-by` without it.
- The next repair round reads the prior gaps from the record, not from these lines.
