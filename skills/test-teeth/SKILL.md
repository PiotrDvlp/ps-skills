---
name: test-teeth
description: Use when existing vitest unit tests under one feature should be audited for teeth — "audit the tests in cart", "which tests in productList kill nothing", "test-teeth audit". Runs sampled mutations and reports per test case what it killed and whether it is removable. Skip for writing new tests or for a single spec file's correctness.
---

# test-teeth

Reports which sampled production-code mutants each test case killed. With a Stryker report as kill evidence, it then checks whether cases with zero Stryker assertion kills can be removed while the feature suite stays green without new warning fingerprints. The report is evidence for a developer, not an instruction to delete tests.

## Run

This skill runs on macOS and Linux only.

```bash
node ${CLAUDE_SKILL_DIR}/scripts/test-teeth.mjs audit --root /path/to/your/repo --feature src/features/cart
```

Flags:

- `--max-mutations N`: total mutation budget, default 30. Hand-authored mutations always run in full, even when their count exceeds the budget; generated mutations fill any slots left.
- `--mutations file.json`: hand-authored `[{file, find, replace, note}]`; `file` is repo-relative. These run first.
- `--report PATH`: write the report and create its parent directory.
- `--stryker-report mutation.json`: a Stryker JSON report run from `--root` on the same feature; run with `--disableBail`. Without it, no case gets a deletion check. A Stryker kill counts unless its only killer crashed (`Cannot read properties`, `is not a function`, and similar).
- `--timeout-ms N`: timeout for each vitest run, default 120000.
- `--vitest-bin PATH`: override `<root>/node_modules/.bin/vitest`.
- `--list-only`: print the mutation plan without running vitest.

Called in-process, `audit({ ..., changedLines: { 'src/x.ts': [[10, 14]] } })` plans built-in and template mutants only on those lines of each named implementation file (repo-relative path, 1-based inclusive ranges); a file without an entry is sampled whole. `changedLineRanges(diffText)` turns `git diff -U0` hunks into such ranges, and `SUPPORTS_CHANGED_LINES` lets a caller check that the installed copy has the option.

`audit({ ..., mapImports: true, aliases: { '~/': 'src/' } })` maps a spec to its same-named sibling first, when one exists (kept even if the spec mocks it), and then to the source files it imports by value, each file once (static `from` and dynamic `import()`; `import type`, imports of only `type` names, and modules the spec passes to `vi.mock` are skipped). Relative and aliased specifiers resolve to `.ts`, `.vue`, `.js` or `/index.ts`; packages, `__tests__`, `__mocks__`, `testUtils`, `.d.ts`, test files and any file (same-named sibling or import) whose real path leaves `--root` are dropped. A case mapped to several files reads `k in N files`. `SUPPORTS_IMPORT_MAPPING` marks a copy with the option; the CLI keeps sibling mapping.

Exit 0 means a report was produced; 2 means the baseline was not green; 3 means usage failure, manifest conflict, concurrent edit, another audit on the root, an unsafe manifest directory, a Stryker report whose killed mutants lack `killedBy`, a Stryker report run with bail on, `--feature` outside `--root`, or missing/broken vitest discovery; 130 means SIGINT or SIGTERM interrupted vitest.

## Read the report

- `killed [M03]`: the case failed with an assertion on M03.
- `killed none of N sampled mutants (k in File)`: none failed the case; `k` valid mutants targeted its mapped implementation file.
- `killed none of N sampled mutants (0 in mapped impl)`: no implementation was mapped.
- `; runtime failure on [M01, M04]`: those mutants crashed this case without an assertion failure.
- `skipped at baseline`: vitest skipped, pended, or marked the case todo before mutation.
- `not matched in reporter output`: vitest listed the case but the baseline reporter never mentioned it.
- `keep`: the case killed a mutant or was skipped at baseline.
- `keep (Stryker: N assertion kills)`: the sample missed it, but the Stryker report credits it with N kills.
- `not verified: sampled evidence only (N mutants); pass --stryker-report`: a sample cannot show a case is toothless, so the deletion check did not run.
- `not verified: not in Stryker report`: the case is absent from the report, or its name is ambiguous there.
- `removable: zero Stryker assertion kills; suite green without it, no new warnings`: the case has zero Stryker assertion kills, and removal kept the suite green without a new warning fingerprint.
- `; not together with [ids]: <not removable reason>`: every member was removable alone, but the smallest batch containing them failed for the stated reason.
- `not removable: <case or warning>`: removal caused the named case failure or a new warning fingerprint.
- `not removable: vitest exit <status>, <N> failed`: removal failed without a named failed case.
- `not removable: suite-level failure (likely a describe left with no tests)`: a suite failed or vitest exited non-zero without a failed case.
- `not removable: timed out after <N> ms`: the trimmed verification run exceeded its timeout.
- `not removable: no reporter output (vitest exit <status>)`: the trimmed run produced no parseable reporter file, including when its exit status was zero.
- `not verified: duplicate identity`: reporter identities collide.
- `not verified: unsupported call shape`: the call could not be located.
- `not verified: spec not in audited set`: vitest listed a spec outside the scan.
- `not verified: no impl mapped`: no sibling `.ts` or `.vue` implementation exists, and with `mapImports` the spec imports no source file either.
- `not verified: no valid mutants on <impl>`: the mapped implementation had no attributed valid mutant, so other implementations' evidence cannot justify removal.
- `not verified: unhandled error under [ids]`: these mutants of the mapped implementation failed the run through an error outside every test; the case may be the one that triggers it, and the deletion check on unmutated source cannot tell.
- `not verified: not matched in reporter output`: the baseline reporter omitted the listed case, so it was never trimmed.
- `not verified: runtime failure on [ids]`: crashes make deletion evidence unreliable.
- `not verified: shared each() call`: rows share a call and not all are verifiable zero-kill cases.
- `not verified: shared call line`: distinct non-`each` cases share one source span, including cases generated inside a multi-line `describe.each`, so neither can be removed independently.
- `not verified: every test in describe "<path>" is zero-kill; delete the describe block and rerun`: trimming every case would leave an empty describe; remove the whole block manually and audit again.
- `not verified: no mutants planned`: the audited implementations offered no mutation, so deletion verification was skipped.
- `## Limits` section: states the Stryker bail state and what the removal check did not cover (several spec files at once, Vue templates, measured evidence only). Read it before acting on a `removable` verdict.
- Mutant `killed`: at least one case failed with an assertion.
- Mutant `survived`: no case killed it.
- Mutant `survived (runtime failure in K cases)`: no assertion killed it, while K cases crashed.
- Mutant `invalid`: the mutation or reporter output could not provide valid evidence.
- Mutant `survived (unhandled error)`: no case failed, but vitest exited non-zero with a valid report, for example on an error thrown outside every test.
- Mutant `caught, unattributed`: vitest timed out or was killed by a signal without attribution to a failed case.

## Before deleting

At the default budget a feature with 20 implementation files gets 1–2 mutants per file, so `killed none` from the sample alone is weak evidence; that is why the deletion check needs `--stryker-report`. `.vue` files get template mutants before script mutants. Stryker mutates only `<script>`, so a case that pins template output can have zero Stryker kills and still guard the template; read such a case before deleting it. `removable` means only that Stryker credits the case with no assertion kill and that no other test and no warning observed by this run depends on it.

## While it runs

Do not edit files under `--feature`. Stop `nuxt dev` and vitest watchers first because they react to transient mutants. Run one audit per root at a time.

For exit 3 due to manifest conflict or concurrent edit, open each named file, decide which bytes are right, then `rm -rf <manifest dir>` and rerun.

The manifest lives under the OS temp directory with owner-only permissions. The audit refuses a manifest directory it does not own, one that is a symlink or not a directory, or one accessible by group or other users; remove the named unsafe directory and rerun. It also refuses `--feature` when its real path is outside the real `--root` path.

Vitest 4 reporter shape is unverified; trust results on vitest 3 repos only until a vitest 4 fixture lands.

## Gotchas

- **Never delete a test because the sample shows `killed none`; pass `--stryker-report` and act only on `removable`.** Why this matters: on one real feature, sample-only evidence marked 97 cases removable; 45 of them were the only test killing some logic mutant, and with Stryker evidence one case was left.
- **Before you call an integration spec's case toothless, check which file it was mapped to: the CLI mutates only the same-name sibling, not the spec's imports.** Why this matters: six flagged tests each failed on a hand mutation of an imported file.
- **When you confirm a mutant by hand, read the failed cases in the vitest report, not the exit code.** Why this matters: vitest exits 1 with a clean report when an error is thrown outside every test, which looks like a kill and is not.
- **Never audit a checkout that another live session or a vitest watcher is using.** Why this matters: the audit writes mutants into the working tree; another session's check on the same tree reported all 18 of its changed specs as not verified.

## Developing this skill

From the skill directory, run `node --test scripts/*.test.mjs`. Set `TEST_TEETH_VITEST_ROOT` to a repo with vitest 3 installed to run the integration tests; otherwise they are skipped.
