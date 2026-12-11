---
name: prove-ui
description: Use before editing code for a browser-visible change in a repo that has a prove-ui project (a folder in the `prove-ui projects:` store, or `.claude/prove-ui/adapter.md` in the main checkout), and before calling such a change done — "fix the focus ring on X", "implement this UI ticket and prove it", "before I call PROJ-123 done, prove it in the browser". Proves the change with a baseline-vs-candidate browser run. Skip for lint/typecheck/test runs (verify), plain screenshots or page exploration (dev-browser), and logic-only changes with no rendered effect.
---

# prove-ui

A UI change counts as proven only when the same check observes the old value on the
unedited code and a different, declared new value after the edit. One screenshot of the
end state proves nothing: six past checks passed with or without the fix.

## Project folder

Each project's adapter, feature files and checks live in one folder, `$PROJECT` below,
resolved the same way from every checkout and worktree of the repo:

1. Store root: the `prove-ui projects: <dir>` line in the user's `CLAUDE.md`.
2. Project name: the main checkout's directory name,
   `basename "$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")"`. When the
   common dir is not named `.git` (a submodule or a bare clone), that is not the main checkout:
   stop and report.
3. `$PROJECT` = `<store root>/<project name>`, holding `adapter.md`, `features/` and `checks/`.
   Its `adapter.md` names the main checkout on a `Main checkout: <absolute path>` line; when that
   path is not this repo's main checkout, two repos share a directory name: stop and report.
4. No store line, or no folder for this project: `$PROJECT` is the legacy
   `$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/.claude/prove-ui`.
5. Neither exists: with a store line, copy `adapter-template/` to `<store root>/<project name>/`
   and fill it in; without one, ask the user to add `prove-ui projects: <dir>` first.

The adapter's harness is `${CLAUDE_SKILL_DIR}/bin/browser.mjs run <check> [--serve] [--timeout <s>]`
unless the repo has its own.

Keep project folders out of this skill's directory: the skill ships in a public repo, and
adapters hold hosts, test data and local paths. A check written into a worktree's own
gitignored `.claude/` dies with the worktree (2026-10-19), so checks go in `$PROJECT/checks/`.

## Procedure

1. Read `$PROJECT/adapter.md` and run its doctor preflight. Read
   `features/README.md`, then the feature file for the route. No feature file: map the
   feature from source first, using the contract in `features/README.md`. Notes elsewhere
   are leads to confirm, not facts.
2. **Before the first product edit**, write `$PROJECT/checks/<id>.mjs`:

   ```js
   import { createProof } from '${CLAUDE_SKILL_DIR}/lib/proof.mjs'

   export default async ({ page, shot, baseUrl }) => {
     const p = createProof({ id: '<id>', feature: '<feature>', route: '/', interaction: '<what the user does>',
       baseUrl, file: import.meta.url, shot })
     await page.goto(`${baseUrl}/`)
     await p.precondition('<state that must hold>', await page.locator('<stable selector>').isVisible())
     await p.observe('<value name>', await page.locator('<stable selector>').evaluate((el) => getComputedStyle(el).color),
       { baseline: '<old literal>', candidate: '<new literal>' })
     await p.finish()
   }
   ```

   Call `createProof` inside `default()`, never at the top level: the harness knows the engine only after it imports the check, so a top-level call records no browser.
   `${CLAUDE_SKILL_DIR}` is the directory holding this file; resolve it yourself when the variable is not substituted (Codex does not substitute it). Write the resolved absolute path into the check file.
   `id` equals the file name. Every checkout of the repo shares `checks/`, so a check
   proven on two branches (main and develop twins), at once or one after the other in the same
   checkout, gets one id per branch (`<id>-develop`); `attest` refuses a baseline from another
   branch with `BASELINE_BRANCH_CHANGED`. A rebase or amend keeps the branch name, so the
   baseline stays valid; a rename (`git branch -m`) changes it, so it needs a baseline rerun.
   Name the correct and the broken state before writing it.
   Preconditions (route, data, market, rendered app) are separate from observations.
   An `observe` needs different baseline and candidate values (`NOT_DISTINCT` otherwise); a
   value that must hold in both phases is a `precondition`. Observation names and expected
   values never depend on page data (`attest` refuses them with `CRITERION_CHANGED` when they
   differ between the phases); put a measured value in the observed value or a precondition. Assert the state a precondition
   names (market, shop, login) from the rendered app, not from the URL.
   Prefer computed style, geometry, ARIA state or text over pixels, except for visibility and paint order (see Gotchas).
   To match a GraphQL request, use `isGraphqlOperation(request, '<OperationName>')` from the
   same `lib/proof.mjs`, never a substring of the URL or body: a dev server's GET for a module
   named after the operation matches a substring too. A check about requests asserts the
   adapter's runtime flags it depends on (batching, persisted queries) as preconditions.
3. Check out the branch the fix will land on (`git switch -c <fix branch>`) before the baseline:
   a baseline on `develop` and a candidate on a fix branch made after it are `BASELINE_BRANCH_CHANGED`.
   Run the adapter's harness command with `PROVE_UI_PHASE=baseline`. The manifest under
   `.distro/browser/prove-ui/<id>/baseline.json` must say `OBSERVED`. A mismatch here
   means the check is wrong: fix the check, rerun the baseline, still before any edit.
4. Edit the product code. Never edit the check file from here on, nor a local module it imports:
   `attest` compares expected values, but not preconditions or how a value is measured.
   Keep gitignored config the app reads (env files, feature flags) unchanged until `attest`: the
   tree fingerprint does not see it, so a new value can come from the flag, not the code.
5. Run the harness with `PROVE_UI_PHASE=candidate`.
6. From the checkout root, run `node "${CLAUDE_SKILL_DIR}/bin/attest.mjs" "$PROJECT/checks/<id>.mjs"`.
   Paste its `verified in-browser` line into the completion summary. Never write that
   line by hand.

The harness and `attest` treat the repo of the working directory as the code under proof
and write manifests to its `.distro/`, wherever the check file lives: always run them from
the root of the checkout being proven.

## Reading results

Look up every result code, its meaning and the next step in `references/results.md`.

## Verify an existing fix

The fix is already committed on a branch (finished ticket, open MR). The old code comes from a
throwaway base checkout (see Gotchas).

1. Fix checkout: the branch's worktree, clean (`git status --porcelain` empty) and runnable
   (dependencies installed). None exists: stop and report; setting one up is the user's call.
2. Base ref: `git merge-base origin/<target> <fix branch>`.
3. Build the base checkout with the adapter's "Base checkout" commands. They refuse when the
   dependency files differ between base and fix.
4. Write the check into `$PROJECT/checks/`. Both checkouts run that same file by its absolute
   path, a legacy in-repo `$PROJECT` included.
5. Baseline: run the harness from the base checkout with `PROVE_UI_PHASE=baseline` and
   `PROVE_UI_EVIDENCE_ROOT=<fix checkout path>`. The manifest and a copy of the screenshot land
   in the fix checkout, so they survive the base checkout's removal.
6. Candidate: run the harness from the fix checkout with `PROVE_UI_PHASE=candidate`.
7. `attest` from the fix checkout's root.
8. Remove the base checkout with the adapter's cleanup command, and hand the user the
   temporary branch deletion (`git branch -D prove-ui/base-<id>`): deleting a branch is theirs.

## Verify an uncommitted fix

The fix is already edited in a worktree but not committed. The old code is then the branch
HEAD, so a baseline is still possible: follow "Verify an existing fix" with these changes.

- The fix checkout is dirty by design; only the base checkout must be clean.
- Base ref: `git rev-parse HEAD` in the fix checkout, not the merge base.
- Skip the dependency comparison: base and fix share the same commit.
- `BASELINE_NOT_ANCESTOR` cannot fire (the base commit is the candidate's own HEAD), and
  `TREE_UNCHANGED` still guards that the edit reached the tree.
- A later code change only needs a new candidate run and `attest`; the check file and the
  baseline stay valid.

Proven 2026-10-16 on two fixes (three checks, `attest` exit 0).

## No baseline possible

Code already edited, a behaviour-preserving refactor, or a route that needs login: do a
manual `/dev-browser` check and write
`browser-checked (no baseline: <reason>): <route> — <interaction> (screenshot: <path>)`.
Never call that `verified in-browser`.

## Other browsers

When the ticket's bug is specific to Safari or Firefox, add `export const browser = 'webkit'`
(or `'firefox'`) to the check as a literal, never computed.
WebKit is Safari's engine, not the Safari app; the evidence says `webkit`.
Run the skill's harness with the sandbox off for `webkit` and `firefox`; inside it they fail with
`BROWSER_START_FAILED` (or `BROWSER_TIMEOUT` when the run's `--timeout` runs out first). When the adapter names a repo's own harness, it ignores the export: stop
and report instead of running it. `attest` refuses such a pair with `BROWSER_UNVERIFIED`.
To explore a browser-specific bug in the real browser, use a Safari or Firefox MCP server if one
is configured; its results are `browser-checked`, never `verified in-browser`.

## Rules

- Do not report a skipped entry point as verified through a different path.
- Never kill a process you did not start. Evidence under `.distro/` stays local.
- A feature file that was never driven is a draft; mark it so.

## Gotchas

- **To prove that something is visible (a focus ring, an overlap), compare pixels, not computed style; put the pixel band across the element edge and wait for images to load.** Why this matters: a check on `outlineOffset === '-2px'` passed while a positioned child hid one side of the ring, a band fully outside the box missed a visible ring by one pixel, and a tile with no image loaded passed falsely.
- **After a client-side navigation in a check, wait until the old page's own DOM is gone, not only until the URL changes.** Why this matters: the URL changes before the old page unmounts; a check that moved on too early gave a false `BEHAVIOR_MISMATCH` on a working fix.
- **Get the old code from a throwaway base checkout; never restore files inside the fix checkout.** Why this matters: `git restore --source=<base>` in the fix worktree was blocked as irreversible local destruction, and the user had to run the commands by hand.
- **Put exploration and diagnostic scripts in `$TMPDIR`, never in the checkout.** Why this matters: the repo lint scans `.distro/`, and five stray `.distro/explore/*.mjs` files failed `npm run lint`.
