# ps-skills

Seventeen development skills and a principles reference for Claude Code and Codex, by Piotr Strzelecki.

## Install

Claude Code (plugin, namespaced `/ps:<skill>`):

```
claude plugin marketplace add PiotrDvlp/ps-skills
claude plugin install ps@ps-skills
```

Any agent that reads `SKILL.md` directories (`npx skills`, bare names):

```
npx skills@latest add PiotrDvlp/ps-skills
```

## Sandbox (Claude Code on macOS)

Some scripts cannot work inside the Claude Code Bash sandbox. The Codex runners refuse with `nested_sandbox` (Codex's own Seatbelt sandbox cannot nest), and `glab` fails TLS verification with `x509: OSStatus -26276`. The skills run these scripts as one bare Bash call, so a `sandbox.excludedCommands` entry in `~/.claude/settings.json` takes them out of the sandbox without a prompt. Without an entry, the skills fall back to `dangerouslyDisableSandbox: true`, which asks for approval each time.

An entry matches only the text of the call, so use the absolute skill path that your sessions show (for a plugin install, the path under `~/.claude/plugins/`):

```json
"sandbox": {
  "excludedCommands": [
    "node <skills>/codex-review/scripts/run-exec.mjs *",
    "node <skills>/codex-review/scripts/run-code-review.mjs *",
    "node <skills>/codex-review/scripts/run-calibration.mjs *",
    "node <skills>/second-view/scripts/run-second-view.mjs *",
    "node <skills>/mr-watchman/mr-watchman.mjs *",
    "node <skills>/worktree-audit/worktree-audit.mjs *",
    "node <skills>/dual-branch-finish/scripts/verify-mr.mjs *"
  ]
}
```

A call with `cd`, `;`, `&&`, `||`, a pipe, redirection or a subshell does not match and runs inside the sandbox.

## Skills

| Skill | What it does | Needs |
| --- | --- | --- |
| `commit` | Groups unstaged changes into logical commits; derives the message shape from `git log` | — |
| `dual-branch-finish` | Lands one change on two integration branches and verifies both MR handoffs; for a pushed branch with a pushed twin, checks patch parity first and carries only the new commits | Node 22+, authenticated `glab` |
| `codex-review` | Independent read-only Codex review of a design, plan or diff | Codex CLI 0.130+ |
| `second-view` | Independent Codex proposal on a problem still being decided | Codex CLI 0.130+ |
| `task-auditor` | Start/blocked audit of a Jira ticket before implementation | `cs-atlassian` MCP (ask the author for the `cs-tools` repo) |
| `why` | Explains why existing code is the way it is, from history | `cs-atlassian` MCP for tickets; `glab` or `gh` for MR lookups |
| `blast-radius` | What a diff could break elsewhere | — |
| `layer-lint` | SHOPin `pageModules/` layer-boundary linter | Node 22 |
| `retro` | Fork of mattpocock/skills `retro` | — |
| `dev-browser` | Fork of SawyerHood/dev-browser; targets CLI 0.2.9 | `dev-browser@0.2.9` |
| `worktree-audit` | Read-only inventory of a repo's git worktrees: target, ahead/behind, dirty, deps, MRs | `glab` for `--mr` |
| `prove-ui` | Proves a browser-visible change with a baseline-vs-candidate run and an attested line | a repo adapter at `.claude/prove-ui/adapter.md` |
| `mr-watchman` | One read-only status pass over your open MRs: conflicts, then review threads, then CI; twins grouped. An MR it cannot read is reported as `unverified` while the others are still checked; `--json2` adds a `coverage` field to the JSON output. `--followup <iid> --out <file>` writes a local package of one MR's unresolved threads and failed jobs, and its blockers, for a fix session on a conflicts, threads or ci-failed MR | Node 22+, authenticated `glab` |
| `test-teeth` | Sampled-mutation audit of a feature's vitest tests: which mutants each test case kills and whether zero-kill cases are removable | Node 22+, vitest 3 in the audited repo |
| `teeth-build` | Builds an approved plan task by task: red-first tests from a separate writer, locked test files, scope and removed-test checks, and a Stryker gate on each task's changed lines, and a fresh reviewer per task whose blocking finding stops the commit | Node 22+, vitest 3; Stryker 10 installed outside the repo by `setup` |
| `state-audit` | Finds explicit and implicit state machines, records reachable invalid states with evidence, rechecks them after code changes, and prepares owner-selected fix packets | Node 22+ for the validator |
| `skeleton-plan` | Implementation plans as files, interfaces and test cases; the code is spliced into a scratch copy of the repo and typechecked before you see it | Node 22+, `git`, macOS/Linux; TypeScript from the repo or `setup` |
| `mr-tribunal` | Reviews one GitLab MR with several Orca workers (`code-review`, `codex-review`, and `state-audit` on risky paths), checks every surviving finding against the MR's pinned revisions, and writes paste-ready review comments; never posts | Orca, authenticated `glab`, Codex CLI 0.130+, a `mr-tribunal projects:` file |

## Principles

`/ps:principles` loads the eighteen working rules behind these skills (verification, debugging, planning, retrieval, code, delegation, working with the human), each with the moment it applies and the skill that enforces it. `/ps:principles <name>` applies one, for example `/ps:principles explain-the-number`. The skill never loads on its own; nothing from it sits in context until you invoke it, and a new session starts without it.

To have the principles in every session, add one line to your `~/.claude/CLAUDE.md` (or the project one):

```
At the start of each task, invoke /ps:principles.
```

This costs about 170 lines of context per session. Without the line, the skill is a reference you pull in when you want it. Source: `skills/principles/SKILL.md`.

| Principle | Group | Rule |
| --- | --- | --- |
| `prove-it-works` | verification | A check that did not run is not a pass; quote the decisive line before claiming done |
| `explain-the-number` | verification | A measured value travels with run count, spread and the named limiter |
| `verification-must-be-able-to-fail` | verification | A test or check that passes with and without the change proves nothing |
| `fix-root-causes` | debugging | Reproduce, write three hypotheses, rule out two; after two failed fixes, attack the shared premise |
| `blast-radius` | debugging | Find the one fact a change is safe because of, and prove it, not just the caller list |
| `executable-plans` | planning | Cite claims, evaluate two real alternatives, make every criterion a runnable command |
| `second-pass-before-presenting` | planning | A non-trivial plan gets an independent model review before the human sees it |
| `review-only-on-shared-code` | planning | Fix the diff base first; on shared or analytics code propose, do not apply |
| `notes-first-retrieval` | retrieval | Search your own notes before web or model knowledge; name the files, state the gap |
| `read-the-whole-source` | retrieval | Fetch the full thread or article before summarizing; cite per claim |
| `zero-comments` | code | No comments unless a reader cannot derive it; suppressions are defects |
| `tooling-outside-team-repos` | code | Personal linters, hooks and skills never land in a team repository |
| `guard-the-context-window` | delegation | Bulk reads and searches go through subagents; the main thread keeps the decision |
| `pin-model-and-effort-on-dispatch` | delegation | Cheap tier only behind a gate that sees the failure; pin effort with model |
| `encode-lessons-in-structure` | delegation | A repeated instruction becomes a type, lint, hook or script, not more text |
| `ask-only-at-the-boundary` | human | Act on anything reversible; ask first for push, installs, destructive or external writes |
| `disagree-with-evidence` | human | Object directly with a file, incident or alternative; no evidence, ask instead |
| `key-fact-first` | human | Answer first, corrections first, decisions under one numbered heading |

## Configuration

`commit` and `dual-branch-finish` share the read-only MR verifier `skills/dual-branch-finish/scripts/verify-mr.mjs` (`--help`). `dual-branch-finish` also uses `skills/dual-branch-finish/scripts/twin-parity.mjs` (`--help`), which compares two pushed twin branches by stable patch-id.

Eight optional lines in your `~/.claude/CLAUDE.md`:

```
Notes root: /absolute/path/to/your/notes
Activity log: /absolute/path/to/your/notes/log.md
task-auditor extension: /absolute/path/to/a-markdown-file.md
codex-review extension: /absolute/path/to/a-markdown-file.md
state-audit extension: /absolute/path/to/a-markdown-file.md
prove-ui projects: /absolute/path/to/a-directory
commit extension: /absolute/path/to/a-markdown-file.md
mr-tribunal projects: /absolute/path/to/a-markdown-file.md
```

`mr-tribunal projects:` names a Markdown file with one table row per project: name, GitLab host and project path, repo root, MR source (`glab`, or `user` when `glab` has no login for that host), review rules files in reading order, and the ticket key pattern. Without it, `mr-tribunal` asks for those details. It writes its run folder under `Notes root:`, or under `~/.mr-tribunal/` without that line.

`prove-ui projects:` holds one folder per repo, named after the repo's main checkout directory, with that project's `adapter.md`, `features/` and `checks/`; every worktree of the repo resolves the same folder. Without it, `prove-ui` reads `.claude/prove-ui/` in the main checkout.

Without `Notes root:`, `task-auditor` answers in chat, `codex-review` writes to `$TMPDIR/codex-reviews/`, `state-audit` writes to `~/.state-audit/<repo-name>/`, and `second-view --save` is refused. With `Activity log:`, skills that save a note prepend `## [date] <op> | <title> → [[slug]]` after a `<!-- log:entries -->` line in that file. The extension files are plain Markdown instructions. `task-auditor` follows its extension after the audit note is written; `codex-review` and `state-audit` read theirs before writing, because the extension decides where the note goes. `commit` reads its extension only when a worktree is missing its husky pre-commit hook; the file can name a repo's own setup command in place of `npx husky`.

## Paths

Skill files reference themselves as `${CLAUDE_SKILL_DIR}/...`. Claude Code substitutes the variable. Codex does not: read it as "the directory holding `SKILL.md`".

Before you publish: `node scripts/check-public-leaks.mjs --root . --deny-file <your private deny file> --allow-path skills/layer-lint` must print `0 findings`. The deny file lists names that must never appear here, one per line; a missing or empty file exits 2 on purpose. `layer-lint` is allowed to name the frameworks it lints.

## Evals

An eval measures whether one rule in a skill's prompt changes what an agent does. `skills/teeth-build/scripts/review-eval.mjs` and `implementer-eval.mjs` are the reference. Rules for a new one:

- It lives in the skill's own `scripts/` with a `node:test` file. Skills install one by one, so an eval never imports code from another skill or from the repo root.
- Prove the scorer can fail before any agent run: a saved bad reply or output must score as a miss, and a saved good one as a pass. `implementer-eval.mjs --reply-file` is the pattern; `review-eval.mjs` does not have it yet.
- Run the baseline first: the same case without the rule. A case that passes at baseline cannot show a gain; stop, or write a harder case from a failure an agent actually made. Report baseline and candidate with the run count per cell, the model and the effort.
- Keep personal instructions out. `claude -p --setting-sources project` loads no user `CLAUDE.md` and keeps the OAuth login (`--bare` needs `ANTHROPIC_API_KEY`). It still loads the project `CLAUDE.md` files of the working directory and its parents, so start each call in a new empty temp directory, as both teeth-build evals do. When the eval must load a repo's own `CLAUDE.md`, do not put the copy under Claude Code's session temp folder (`/private/tmp/claude-<uid>/`): project `CLAUDE.md` files there are not loaded. `codex exec --ignore-user-config` still loads `~/.codex/AGENTS.md`; name it as a confound.
- Name what the eval cannot see, next to the result: tools it did not have, a different model than a real run, checks that are static only.

## Credits

- `retro`: fork of [mattpocock/skills](https://github.com/mattpocock/skills) (MIT), see `skills/retro/NOTICE`.
- `dev-browser`: fork of [SawyerHood/dev-browser](https://github.com/SawyerHood/dev-browser) (MIT), see `skills/dev-browser/NOTICE`.
- `why`: idea from @MAXIMISEART's "ask why, not just what".
- `principles`: four rules adopted from [pstack](https://github.com/cursor/plugins/tree/main/pstack) (Lauren Tan, MIT), rewritten; named in the skill's Credits section.

## Also recommended

Plugins and skills I run every session but do not ship here:

- [superpowers](https://github.com/obra/superpowers) (Jesse Vincent, MIT)
- [caveman](https://github.com/JuliusBrussee/caveman) (Julius Brussee)
- [ponytail](https://github.com/DietrichGebert/ponytail) (Dietrich Gebert, MIT) — `commit` and `dual-branch-finish` use `/ponytail-review` when present
- [evals-skills](https://github.com/ai-evals-course/evals-skills) (Hamel Husain, Shreya Shankar)
- `wait-what`, `show-me` (Matt Pocock)
- `archify` (MIT), `vision` (@kunchenguid), [open-code-review](https://github.com/alibaba/open-code-review) (Alibaba, Apache-2.0)

## License

MIT, see `LICENSE`. Forked skills keep their upstream notices.
