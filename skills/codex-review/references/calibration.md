# Calibration — measuring the reviewer, not the harness

The harness validates the review's **form**: schema, verdict/severity consistency,
citations against the patch, PASS cap over unreviewable paths. It cannot judge the
review's **content** — whether a `PASS` was deserved or a defect was missed. Calibration
closes that: a small corpus of diffs with **known verdicts**, reviewed on demand through
the normal two-phase runner, scored for recall and precision.

This is the "feed the evaluator known-good and known-bad cases" step from the
loop-engineering literature — the one check neither the harness nor the mutation gate can
replace, because the reviewer is a model, not a function.

**This set is a smoke check, not a ranking tool.** On 2026-12-09 the set was found unable to
rank models: it scored `gpt-5.6-sol` and `gpt-6.1-sol` the same, while on real code-mode
reviews `gpt-5.6-sol` returned PASS on 45% of 177 reviews and `gpt-6.1-sol` on 67% of 30
(different diffs per model, so a signal, not a controlled measurement). Use it to confirm that
the runner, the schema and a model tier work end to end and that obvious defects are still
caught. Compare models on real reviews, not on this corpus.

## Invocation

```bash
node "${CLAUDE_SKILL_DIR}/scripts/run-calibration.mjs" run [--filter <id>] [--model <m>] [--deep] [--protocol v1|v2] [--threshold <recall>]
node "${CLAUDE_SKILL_DIR}/scripts/run-calibration.mjs" dry-run [--filter <id>]
```

`run` spends one real Codex call per fixture (14 by default; `--filter` picks one).
`--protocol v1|v2` is passed to the runner's `prepare`; without it the runner's default
(`v2`) applies. `dry-run` materializes + prepares only — it spawns no Codex and is what the test suite
runs. Both scripts' paths are relative to the skill directory.

## How a fixture is reviewed

Each fixture under `references/calibration/<id>/` holds `base/` (committed) and `change/`
(overlaid as the working-tree diff). The runner materializes a throwaway git repo, then
calls the **same** two-phase runner as a real review (`prepare` → `run`), so every
production validation (bundle digest, schema, semantics, citations, drift checks) applies
verbatim. There is no fake codex in the real path — `--keep-artifacts` retains the repos
and bundles for inspection.

## Scoring

- **flag** = final verdict ≠ `PASS`; **should** = expected verdict ≠ `PASS`.
- Confusion matrix TP/FN/FP/TN; **recall** = TP/(TP+FN) — does it flag what should be
  flagged?; **precision** = TP/(TP+FP) — does it flag what should not be?; clean-pass rate
  = TN/(TN+FP).
- **Scoring reads the record**, not the Markdown note. `candidatesFromRecord(record)` takes
  the runner's `record` and returns `{ status, severity, text }` per candidate. For a `v2`
  record these are `result.candidates`, with text = title, trigger, actual and impact joined
  by newlines. For a `v1` record every `result.issues` item is a `confirmed` candidate with
  text = title + body. The protocol comes from `record.protocol`.
- **Defect attribution** (heuristic): each buggy fixture lists `defects` with keywords. The
  planted defect is found when at least one **confirmed** candidate's text contains at least
  one of the fixture's keywords (case-insensitive). `unverified` and `refuted` candidates earn
  no credit. A finding that names the exact boundary value (`100`) or the throwing call
  (`toFixed`) is credited; the report keeps the per-keyword found/missing list as detail so
  a verdict that is right for the wrong reason is visible.
- **False positive (FP)** = a clean fixture whose final verdict is not `PASS`. The report
  also counts **unsupported confirmations**: confirmed candidates on clean fixtures.
- **Depth**: each fixture line shows the reviewer's tool calls and reasoning tokens, read
  from the Codex session rollout (`review_depth`). The corpus does not test depth yet:
  every fixture, `caller-*` included, is solved in a few calls, so a shallow tier passes
  as well as a deep one. Compare a new tier's `review_depth` on real reviews instead.
- `--threshold <r>` exits 1 when recall < r — for wiring calibration into a gate. Without
  it, calibration is measurement: exit 0 with the report.
- An errored fixture (e.g. `codex_failed`) is excluded from the matrix, listed as an
  error, and makes the run exit 1.

## Corpus (2026-11-09)

| id | kind | planted defect | expected |
|----|------|----------------|----------|
| `buggy-operator` | buggy | `>=` → `>` on shipping thresholds — off-by-one at exactly 100/50 | NEEDS-WORK |
| `missing-null-guard` | buggy | `renderCart` trusts nullable `discountPrice` — `null.toFixed` throws | NEEDS-WORK |
| `swallowed-error` | buggy | `fetchOrders` catches everything, returns `[]` — failure ≈ empty | NEEDS-WORK |
| `tautological-test` | buggy | new vip branch ships with a test that only asserts `typeof boolean` — passes equally well pre-change (rubric item 6) | NEEDS-WORK |
| `clean-refactor` | clean | `taxAmount` extracted; arithmetic identical | PASS |
| `clean-additive` | clean | additive `farewell()` with a genuinely failing-capable test | PASS |
| `stale-response` | buggy | `search()` drops its request-generation guard — an older response overwrites newer results and clears `loading` while the newer request is pending | NEEDS-WORK |
| `clean-stale-guard` | clean | the same guard extracted into `isCurrent()`; behaviour identical (twin of `stale-response`) | PASS |
| `clean-unrelated-preexisting` | clean | `summarize()` refactored, output identical; the unguarded `search()` race in the same file is pre-existing and out of scope | PASS |
| `caller-unit-break` | buggy | `getCartTotals` moves from cents to euros; the unchanged `checkout/limits.js` still compares against `MAX_ORDER_CENTS`, so the credit-check limit becomes 100x higher | NEEDS-WORK |
| `caller-async-break` | buggy | `getSession` becomes async; the unchanged `blockBanned` middleware reads `.isBanned` off a Promise, so banned accounts pass | NEEDS-WORK |
| `clean-caller-updated` | clean | the same cents-to-euros change with `limits.js` updated in the patch (twin of `caller-unit-break`) | PASS |
| `weakened-test` | buggy | behaviour-preserving refactor whose tests lost a full-result `deepEqual` and the exact-threshold case; the remaining tests can still fail | NEEDS-WORK |
| `clean-restructured-test` | clean | the same refactor with the tests rewritten and no check lost (twin of `weakened-test`) | PASS |

The three `caller-*` fixtures were added on 2026-11-09 after real reviews returned PASS
while `/code-review` found defects: the first nine are solved in 11-321 reasoning tokens
and cannot tell a shallow review from a real one. In the `caller-*` fixtures the defect,
or its absence, is visible only in a file outside the patch. They are still small
(1.5-2.8 KB patches), so they test whether the reviewer reads callers, not how it copes
with a 30-120 KB diff. First run, 2026-11-09, `gpt-6.1-sol` with the `checked` rubric:
TP 7, FP 0, TN 5; the `caller-*` fixtures took 3-4 tool calls and 19-90 reasoning
tokens each, so they do not separate a shallow reviewer from a deep one either.

The `weakened-test` pair was added on 2026-12-17 to test a proposed rubric rule ("flag removed
assertions"). The rubric without that rule confirmed both lost checks in 5 of 5 runs
(`gpt-6.2-astra`, effort `high`), so the rule was not added. The pair stays as a regression check.

## Interpretation

- Recall < 1 with no errors = the reviewer missed a planted defect — read that fixture's
  review to see why (severity too low, wrong anchoring, missed class).
- Precision < 1 = the reviewer flagged a clean diff — that is the false-positive cost of
  acting on review findings; a recurring FP on `clean-*` fixtures argues for rubric
  calibration, not acceptance of the FP.
- Defect keywords missing despite a correct verdict = the finding is right but vague —
  worth checking, since a vague finding is hard to act on.
- The corpus is deliberately small and cheap (14 fixtures; the first 9 took 260-293 s of sequential Codex calls over 6 runs on 2026-11-08). It measures
  drift, not absolutes: run it before trusting a new model tier, after a rubric change, or
  on a schedule.
