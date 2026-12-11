# <repo> prove-ui adapter

Main checkout: <absolute path of the repo's main checkout>

## Harness

`PROVE_UI_PHASE=<baseline|candidate> <prove-ui skill dir>/bin/browser.mjs run <this folder>/checks/<id>.mjs --serve --timeout 180`
run from the root of the checkout being proven (or the repo's own harness command). Name the
readiness signal and the teardown the harness owns.
`shot(name)` saves the viewport, `shot(name, { fullPage: true })` the whole page.

## Harness preconditions

Conditions the harness itself needs (branch, ports, env files, other servers).
`.distro/` must be gitignored (or in `.git/info/exclude`); `createProof` refuses with
`DISTRO_NOT_IGNORED` otherwise.
Checks with `export const browser = 'webkit'` or `'firefox'` need the harness run with the sandbox off.
`--serve` drives only a dev server it can prove it started: a Node process that keeps the inherited
`NODE_OPTIONS` and binds 127.0.0.1, 0.0.0.0 or `::` (not only `::1`) on `--port`; anything else ends in `BROWSER_PORT_BUSY`.

## Base checkout

For "verify an existing fix": the exact commands that build a runnable throwaway checkout of
the base ref (worktree on a temporary `prove-ui/base-<id>` branch, dependencies, env files),
the dependency files that must be identical between base and fix, and the cleanup command.
Never overwrite an existing checkout.

## Doctor preflight

Read-only commands that answer "is this instance worth driving?", run before the first
drive and after any surprise. What to do on a stray process: stop and report.

## Runtime flags

Configuration that changes network behaviour and can differ between local and deployed runs
(request batching, persisted queries, feature toggles): each flag, where the rendered page
exposes it, its deployed default, and its local value. A check that observes requests reads
these from the page and asserts the ones it depends on as preconditions, so a local-only
setting never passes for deployed behaviour.

## Infrastructure codes

Harness exit codes that mean infrastructure, never behaviour.

## Repo-wide traps

Host names, splash screens, data gaps, anything that invalidates a run on every feature.
