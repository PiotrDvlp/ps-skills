import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createProof, manifestDir } from '../lib/proof.mjs'
import { makeRepo } from '../lib/test-repo.mjs'
import { attest } from './attest.mjs'

delete process.env.PROVE_UI_PHASE
delete process.env.PROVE_UI_BROWSER
delete process.env.PROVE_UI_EVIDENCE_ROOT

const CLI = fileURLToPath(new URL('./attest.mjs', import.meta.url))
const EXP = { baseline: 'rgba(0, 0, 0, 0)', candidate: { not: 'rgba(0, 0, 0, 0)' } }
const VALUE = { baseline: 'rgba(0, 0, 0, 0)', candidate: 'rgb(16, 16, 16)' }

const prove = async (r, phase, { ready = true, value = VALUE[phase], file = r.file, browser } = {}) => {
  if (browser) Object.defineProperty(globalThis, Symbol.for('prove-ui.browser'), { value: browser, configurable: true })
  let p
  try {
    p = createProof({ id: r.id, feature: 'f', route: '/', interaction: 'focus link', baseUrl: 'http://127.0.0.1:4100', file, shot: r.shot, phase, cwd: r.root })
  } finally {
    delete globalThis[Symbol.for('prove-ui.browser')]
  }
  try {
    await p.precondition('ready', ready)
    await p.observe('outline-color', value, EXP)
    await p.finish()
  } catch {}
}

const proven = async () => {
  const r = makeRepo()
  await prove(r, 'baseline')
  r.edit()
  await prove(r, 'candidate')
  return r
}

test('a check path that does not exist: CHECK_MISSING', () => {
  const r = makeRepo()
  assert.equal(attest(path.join(r.root, 'nope.mjs'), r.root).code, 'CHECK_MISSING')
})

test('a check path that is a directory: CHECK_MISSING', () => {
  const r = makeRepo()
  assert.equal(attest(path.dirname(r.checkPath), r.root).code, 'CHECK_MISSING')
})

test('a check file outside any git repo: NOT_A_REPO', () => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR ?? '/tmp'), 'prove ui no-repo-'))
  const check = path.join(dir, 'loose-check.mjs')
  fs.writeFileSync(check, 'export default async () => {}\n')
  assert.equal(attest(check, dir).code, 'NOT_A_REPO')
})

test('no manifests: BASELINE_MISSING', () => {
  const r = makeRepo()
  assert.equal(attest(r.checkPath, r.root).code, 'BASELINE_MISSING')
})

test('baseline only: CANDIDATE_MISSING', async () => {
  const r = makeRepo()
  await prove(r, 'baseline')
  assert.equal(attest(r.checkPath, r.root).code, 'CANDIDATE_MISSING')
})

test('candidate precondition false: PRECONDITION_UNMET', async () => {
  const r = makeRepo()
  await prove(r, 'baseline')
  r.edit()
  await prove(r, 'candidate', { ready: false })
  assert.equal(attest(r.checkPath, r.root).code, 'PRECONDITION_UNMET')
})

test('candidate on the unchanged tree observing the old value: BEHAVIOR_MISMATCH', async () => {
  const r = makeRepo()
  await prove(r, 'baseline')
  await prove(r, 'candidate', { value: VALUE.baseline })
  assert.equal(attest(r.checkPath, r.root).code, 'BEHAVIOR_MISMATCH')
})

test('check file edited after the runs: CRITERION_CHANGED', async () => {
  const r = await proven()
  fs.appendFileSync(r.checkPath, '\n')
  assert.equal(attest(r.checkPath, r.root).code, 'CRITERION_CHANGED')
})

test('both phases on the same code: TREE_UNCHANGED', async () => {
  const r = makeRepo()
  await prove(r, 'baseline')
  await prove(r, 'candidate')
  assert.equal(attest(r.checkPath, r.root).code, 'TREE_UNCHANGED')
})

test('code changed again after the candidate run: CANDIDATE_STALE', async () => {
  const r = await proven()
  fs.appendFileSync(path.join(r.root, 'app.css'), 'a { outline: none }\n')
  assert.equal(attest(r.checkPath, r.root).code, 'CANDIDATE_STALE')
})

test('candidate screenshot deleted: SCREENSHOT_MISSING', async () => {
  const r = await proven()
  const candidate = JSON.parse(fs.readFileSync(path.join(manifestDir(r.root, r.id), 'candidate.json'), 'utf8'))
  fs.rmSync(candidate.screenshot)
  assert.equal(attest(r.checkPath, r.root).code, 'SCREENSHOT_MISSING')
})

test('corrupted manifest: MANIFEST_INVALID', async () => {
  const r = await proven()
  fs.writeFileSync(path.join(manifestDir(r.root, r.id), 'baseline.json'), '{not json')
  assert.equal(attest(r.checkPath, r.root).code, 'MANIFEST_INVALID')
})

test('valid JSON without a tree fingerprint: MANIFEST_INVALID', async () => {
  const r = await proven()
  const file = path.join(manifestDir(r.root, r.id), 'candidate.json')
  const { tree, ...rest } = JSON.parse(fs.readFileSync(file, 'utf8'))
  fs.writeFileSync(file, JSON.stringify(rest))
  assert.equal(attest(r.checkPath, r.root).code, 'MANIFEST_INVALID')
})

const baseCheckout = (fix) => {
  const root = `${fix.root}-base`
  spawnSync('git', ['worktree', 'add', '-q', '-b', 'prove-ui/base-demo', root, 'HEAD'], { cwd: fix.root })
  const check = path.join(root, '.claude', 'prove-ui', 'checks', `${fix.id}.mjs`)
  fs.mkdirSync(path.dirname(check), { recursive: true })
  fs.copyFileSync(fix.checkPath, check)
  const shot = async (name) => {
    const p = path.join(root, '.distro', 'browser', 'run-base', `${name}.png`)
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, 'png')
    return p
  }
  return { root, file: pathToFileURL(check).href, shot, remove: () => spawnSync('git', ['worktree', 'remove', '--force', root], { cwd: fix.root }) }
}

const proveBaselineIn = async (base, fix) => {
  const p = createProof({ id: fix.id, feature: 'f', route: '/', interaction: 'focus link', baseUrl: 'http://127.0.0.1:4100', file: base.file, shot: base.shot, phase: 'baseline', evidenceRoot: fix.root, cwd: base.root })
  await p.precondition('ready', true)
  await p.observe('outline-color', VALUE.baseline, EXP)
  await p.finish()
}

test('verify-fix: baseline from a removed base worktree into the evidence root attests OK', async () => {
  const fix = makeRepo()
  const base = baseCheckout(fix)
  await proveBaselineIn(base, fix)
  base.remove()
  assert.equal(fs.existsSync(base.root), false)
  fix.edit()
  await prove(fix, 'candidate')
  assert.equal(attest(fix.checkPath, fix.root).code, 'OK')
})

test('verify-fix: a base checkout with uncommitted edits gives BASELINE_DIRTY', async () => {
  const fix = makeRepo()
  const base = baseCheckout(fix)
  fs.appendFileSync(path.join(base.root, 'app.css'), 'a { color: blue }\n')
  await proveBaselineIn(base, fix)
  fix.edit()
  await prove(fix, 'candidate')
  assert.equal(attest(fix.checkPath, fix.root).code, 'BASELINE_DIRTY')
})

test('verify-fix: a baseline from an unrelated repo gives BASELINE_NOT_ANCESTOR', async () => {
  const fix = makeRepo()
  const other = makeRepo()
  spawnSync('git', ['-c', 'user.email=o@example.com', '-c', 'user.name=o', 'commit', '-q', '--allow-empty', '-m', 'unrelated'], { cwd: other.root })
  await proveBaselineIn({ file: other.file, shot: other.shot, root: other.root }, fix)
  fix.edit()
  await prove(fix, 'candidate')
  assert.equal(attest(fix.checkPath, fix.root).code, 'BASELINE_NOT_ANCESTOR')
})

test('happy path prints the done-gate line with repo-relative paths', async () => {
  const r = await proven()
  const result = attest(r.checkPath, r.root)
  assert.equal(result.code, 'OK')
  assert.equal(result.line, 'verified in-browser: / — focus link (baseline: .distro/browser/prove-ui/demo-check/baseline.json; screenshot: .distro/browser/run-2/demo-check.png)')
})

const storedOutsideRepo = (r) => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR ?? '/tmp'), 'prove ui store-'))
  const check = path.join(dir, `${r.id}.mjs`)
  fs.copyFileSync(r.checkPath, check)
  return check
}

test('a check stored outside the repo proves the repo of the working directory', async () => {
  const r = makeRepo()
  const check = storedOutsideRepo(r)
  await prove(r, 'baseline', { file: pathToFileURL(check).href })
  r.edit()
  await prove(r, 'candidate', { file: pathToFileURL(check).href })
  const baseline = JSON.parse(fs.readFileSync(path.join(manifestDir(r.root, r.id), 'baseline.json'), 'utf8'))
  assert.equal(baseline.codeRoot, r.root)
  assert.equal(attest(check, r.root).code, 'OK')
  assert.equal(attest(check, makeRepo().root).code, 'BASELINE_MISSING')
})

test('relative check path from a subdirectory still passes', async () => {
  const r = await proven()
  assert.equal(attest(path.join('prove-ui', 'checks', 'demo-check.mjs'), path.join(r.root, '.claude')).code, 'OK')
})

test('CLI exit codes: 1 with the code first, 0 with the line, 2 without an argument', async () => {
  const r = makeRepo()
  const fail = spawnSync(process.execPath, [CLI, r.checkPath], { cwd: r.root, encoding: 'utf8' })
  assert.equal(fail.status, 1)
  assert.equal(fail.stdout.split(/\s/)[0], 'BASELINE_MISSING')
  await prove(r, 'baseline')
  r.edit()
  await prove(r, 'candidate')
  const ok = spawnSync(process.execPath, [CLI, r.checkPath], { cwd: r.root, encoding: 'utf8' })
  assert.equal(ok.status, 0)
  assert.match(ok.stdout, /^verified in-browser: \/ — focus link/)
  const usage = spawnSync(process.execPath, [CLI], { cwd: r.root, encoding: 'utf8' })
  assert.equal(usage.status, 2)
})

const provenIn = async (baselineBrowser, candidateBrowser) => {
  const r = makeRepo()
  await prove(r, 'baseline', { browser: baselineBrowser })
  r.edit()
  await prove(r, 'candidate', { browser: candidateBrowser })
  return r
}

const rewriteManifests = (r, change) => {
  for (const phase of ['baseline', 'candidate']) {
    const file = path.join(manifestDir(r.root, r.id), `${phase}.json`)
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8'))
    change(manifest)
    fs.writeFileSync(file, JSON.stringify(manifest))
  }
}

test('browser: a webkit pair prints verified in-browser (webkit)', async () => {
  const r = await provenIn('webkit', 'webkit')
  const result = attest(r.checkPath, r.root)
  assert.equal(result.code, 'OK')
  assert.ok(result.line.startsWith('verified in-browser (webkit): / — focus link'), result.line)
})

test('browser: a pair with no recorded browser prints the unchanged line', async () => {
  const r = await provenIn(undefined, undefined)
  const result = attest(r.checkPath, r.root)
  assert.equal(result.code, 'OK')
  assert.ok(result.line.startsWith('verified in-browser: / — focus link'), result.line)
})

test('browser: a manifest without the browser key reads as not recorded', async () => {
  const r = await proven()
  rewriteManifests(r, (manifest) => delete manifest.browser)
  const result = attest(r.checkPath, r.root)
  assert.equal(result.code, 'OK')
  assert.ok(result.line.startsWith('verified in-browser: / — focus link'), result.line)
})

test('browser: a webkit baseline with a firefox candidate is BROWSER_MISMATCH', async () => {
  const r = await provenIn('webkit', 'firefox')
  assert.deepEqual(attest(r.checkPath, r.root), { code: 'BROWSER_MISMATCH', detail: 'webkit vs firefox' })
})

test('browser: a null baseline with a webkit candidate is BROWSER_MISMATCH', async () => {
  const r = await provenIn(undefined, 'webkit')
  assert.deepEqual(attest(r.checkPath, r.root), { code: 'BROWSER_MISMATCH', detail: 'none vs webkit' })
})

const withPreUpgradeBaseline = async (candidateBrowser) => {
  const r = await provenIn(undefined, candidateBrowser)
  const file = path.join(manifestDir(r.root, r.id), 'baseline.json')
  const { browser, ...rest } = JSON.parse(fs.readFileSync(file, 'utf8'))
  fs.writeFileSync(file, JSON.stringify(rest))
  return r
}

test('F003: a baseline without the browser key and a chromium candidate attest as before the upgrade', async () => {
  const r = await withPreUpgradeBaseline('chromium')
  const result = attest(r.checkPath, r.root)
  assert.equal(result.code, 'OK', JSON.stringify(result))
  assert.ok(result.line.startsWith('verified in-browser: / — focus link'), result.line)
})

test('F003: an explicit null baseline with a chromium candidate, or a keyless baseline with a webkit one, is BROWSER_MISMATCH', async () => {
  const explicit = await provenIn(undefined, 'chromium')
  assert.deepEqual(attest(explicit.checkPath, explicit.root), { code: 'BROWSER_MISMATCH', detail: 'none vs chromium' })
  const keyless = await withPreUpgradeBaseline('webkit')
  assert.deepEqual(attest(keyless.checkPath, keyless.root), { code: 'BROWSER_MISMATCH', detail: 'none vs webkit' })
})

test('F003: the BROWSER_MISMATCH next step, a baseline rerun from a base checkout, attests OK', async () => {
  const fix = makeRepo()
  await prove(fix, 'baseline', { browser: 'webkit' })
  fix.edit()
  await prove(fix, 'candidate', { browser: 'chromium' })
  assert.equal(attest(fix.checkPath, fix.root).code, 'BROWSER_MISMATCH')
  const base = baseCheckout(fix)
  Object.defineProperty(globalThis, Symbol.for('prove-ui.browser'), { value: 'chromium', configurable: true })
  try {
    await proveBaselineIn(base, fix)
  } finally {
    delete globalThis[Symbol.for('prove-ui.browser')]
  }
  base.remove()
  assert.equal(attest(fix.checkPath, fix.root).code, 'OK')
})

test('browser: an unsupported browser label is MANIFEST_INVALID', async () => {
  const r = await proven()
  rewriteManifests(r, (manifest) => { manifest.browser = 'safari' })
  assert.equal(attest(r.checkPath, r.root).code, 'MANIFEST_INVALID')
})

test('browser: an edited check reports CRITERION_CHANGED before BROWSER_MISMATCH', async () => {
  const r = await provenIn('webkit', 'firefox')
  fs.appendFileSync(r.checkPath, '\n')
  assert.equal(attest(r.checkPath, r.root).code, 'CRITERION_CHANGED')
})

const provenDeclaring = async (exportLine, recorded) => {
  const r = makeRepo()
  fs.writeFileSync(r.checkPath, `${exportLine}\nexport default async () => {}\n`)
  await prove(r, 'baseline', { browser: recorded })
  r.edit()
  await prove(r, 'candidate', { browser: recorded })
  return r
}

test('F001: a webkit check whose manifests record no browser is BROWSER_UNVERIFIED', async () => {
  const r = await provenDeclaring("export const browser = 'webkit'")
  assert.deepEqual(attest(r.checkPath, r.root), { code: 'BROWSER_UNVERIFIED', detail: 'declared webkit, recorded none' })
})

test('F001: a firefox check recorded in chromium is BROWSER_UNVERIFIED', async () => {
  const r = await provenDeclaring('export const browser = "firefox"', 'chromium')
  assert.deepEqual(attest(r.checkPath, r.root), { code: 'BROWSER_UNVERIFIED', detail: 'declared firefox, recorded chromium' })
})

test('F001: a computed browser export with no recorded browser is BROWSER_UNVERIFIED', async () => {
  const r = await provenDeclaring("export const browser = ['webkit'][0]")
  assert.deepEqual(attest(r.checkPath, r.root), { code: 'BROWSER_UNVERIFIED', detail: 'declared a non-literal export, recorded none' })
})

test('R3: an export * re-export with no recorded browser is BROWSER_UNVERIFIED', async () => {
  const r = await provenDeclaring("export * from './engine.mjs'")
  assert.deepEqual(attest(r.checkPath, r.root), { code: 'BROWSER_UNVERIFIED', detail: 'declared a non-literal export, recorded none' })
})

test('R4: a literal browser export outside chromium, firefox and webkit is BROWSER_INVALID', async () => {
  const r = await provenDeclaring("export const browser = 'safari'")
  assert.deepEqual(attest(r.checkPath, r.root), { code: 'BROWSER_INVALID', detail: 'declared safari' })
})

test('F001: a webkit check recorded in webkit attests OK', async () => {
  const r = await provenDeclaring("export const browser = 'webkit'", 'webkit')
  assert.equal(attest(r.checkPath, r.root).code, 'OK')
})

test('F001: a chromium export with no recorded browser still attests OK', async () => {
  const r = await provenDeclaring("export const browser = 'chromium'")
  assert.equal(attest(r.checkPath, r.root).code, 'OK')
})

const gitIn = (root, ...args) => {
  const result = spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { cwd: root, encoding: 'utf8' })
  assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`)
  return result.stdout.trim()
}

const commitAll = (root, message) => {
  gitIn(root, 'add', '.')
  gitIn(root, 'commit', '-q', '-m', message)
}

/** Twin branches from one shared commit: fix-develop has a develop-only commit, so the baseline commit is its ancestor. */
const twinBranches = () => {
  const r = makeRepo()
  gitIn(r.root, 'switch', '-q', '-c', 'fix-develop')
  fs.writeFileSync(path.join(r.root, 'develop.txt'), 'develop only\n')
  commitAll(r.root, 'develop')
  gitIn(r.root, 'switch', '-q', '-c', 'fix-main', 'HEAD~1')
  return r
}

/** F009 trace: proven on fix-main, then `git switch fix-develop` in the same checkout and a candidate-only rerun. */
const switchedAfterProof = async () => {
  const r = twinBranches()
  await prove(r, 'baseline')
  r.edit()
  await prove(r, 'candidate')
  assert.equal(attest(r.checkPath, r.root).code, 'OK')
  commitAll(r.root, 'fix on main')
  gitIn(r.root, 'switch', '-q', 'fix-develop')
  r.edit()
  await prove(r, 'candidate')
  return r
}

test('F009: a candidate-only rerun after a branch switch in the same checkout is BASELINE_BRANCH_CHANGED', async () => {
  const r = await switchedAfterProof()
  assert.deepEqual(attest(r.checkPath, r.root), { code: 'BASELINE_BRANCH_CHANGED', detail: 'fix-main vs fix-develop' })
})

test('F009: the BASELINE_BRANCH_CHANGED next step, a baseline rerun from a base checkout of this branch, attests OK', async () => {
  const r = await switchedAfterProof()
  assert.equal(attest(r.checkPath, r.root).code, 'BASELINE_BRANCH_CHANGED')
  const base = baseCheckout(r)
  await proveBaselineIn(base, r)
  base.remove()
  assert.equal(attest(r.checkPath, r.root).code, 'OK')
})

test('F009: a baseline without the branch key keeps the old same-root rule', async () => {
  const r = await switchedAfterProof()
  const file = path.join(manifestDir(r.root, r.id), 'baseline.json')
  const { branch, ...rest } = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.equal(branch, 'refs/heads/fix-main')
  fs.writeFileSync(file, JSON.stringify(rest))
  assert.equal(attest(r.checkPath, r.root).code, 'OK')
})

test('F009: a branch that is neither a string nor null is MANIFEST_INVALID', async () => {
  const r = await proven()
  rewriteManifests(r, (manifest) => { manifest.branch = 7 })
  assert.equal(attest(r.checkPath, r.root).code, 'MANIFEST_INVALID')
})

test('F009: a baseline on a detached HEAD with a candidate on a branch is BASELINE_BRANCH_CHANGED', async () => {
  const r = twinBranches()
  gitIn(r.root, 'switch', '-q', '--detach', 'fix-develop')
  await prove(r, 'baseline')
  gitIn(r.root, 'switch', '-q', 'fix-main')
  r.edit()
  await prove(r, 'candidate')
  assert.deepEqual(attest(r.checkPath, r.root), { code: 'BASELINE_BRANCH_CHANGED', detail: 'detached vs fix-main' })
})

test('F009: both phases on a detached HEAD attest OK on the same line and BASELINE_NOT_ANCESTOR across lines', async () => {
  const r = twinBranches()
  gitIn(r.root, 'switch', '-q', '--detach', 'fix-develop')
  await prove(r, 'baseline')
  r.edit()
  await prove(r, 'candidate')
  assert.equal(attest(r.checkPath, r.root).code, 'OK')
  commitAll(r.root, 'fix on detached develop')
  gitIn(r.root, 'switch', '-q', '--detach', 'fix-main')
  r.edit()
  await prove(r, 'candidate')
  assert.equal(attest(r.checkPath, r.root).code, 'BASELINE_NOT_ANCESTOR')
})

test('F009: a candidate rerun after a rebase of the same branch still attests OK', async () => {
  const r = twinBranches()
  fs.writeFileSync(path.join(r.root, 'main.txt'), 'main only\n')
  commitAll(r.root, 'main prep')
  await prove(r, 'baseline')
  r.edit()
  commitAll(r.root, 'fix')
  const baselineHead = gitIn(r.root, 'rev-parse', 'HEAD~1')
  gitIn(r.root, 'rebase', '-q', 'fix-develop')
  assert.notEqual(spawnSync('git', ['merge-base', '--is-ancestor', baselineHead, 'HEAD'], { cwd: r.root }).status, 0)
  await prove(r, 'candidate')
  assert.equal(attest(r.checkPath, r.root).code, 'OK')
})

test('F009: a candidate rerun after an amend of the same branch still attests OK', async () => {
  const r = twinBranches()
  await prove(r, 'baseline')
  r.edit()
  commitAll(r.root, 'fix')
  fs.appendFileSync(path.join(r.root, 'app.css'), 'a { outline-offset: 2px }\n')
  gitIn(r.root, 'add', '.')
  gitIn(r.root, 'commit', '-q', '--amend', '--no-edit')
  await prove(r, 'candidate')
  assert.equal(attest(r.checkPath, r.root).code, 'OK')
})

test('R2: both phases on a detached HEAD, the baseline commit an ancestor of the candidate commit, is BASELINE_NOT_ANCESTOR', async () => {
  const r = twinBranches()
  gitIn(r.root, 'switch', '-q', '--detach', 'fix-main')
  await prove(r, 'baseline')
  gitIn(r.root, 'switch', '-q', '--detach', 'fix-develop')
  assert.equal(spawnSync('git', ['merge-base', '--is-ancestor', 'fix-main', 'fix-develop'], { cwd: r.root }).status, 0)
  r.edit()
  await prove(r, 'candidate')
  assert.equal(attest(r.checkPath, r.root).code, 'BASELINE_NOT_ANCESTOR')
})

test('R2: both phases on a detached HEAD at the same commit attest OK', async () => {
  const r = twinBranches()
  gitIn(r.root, 'switch', '-q', '--detach', 'fix-develop')
  await prove(r, 'baseline')
  r.edit()
  await prove(r, 'candidate')
  assert.equal(attest(r.checkPath, r.root).code, 'OK')
})

test('R2: the next step for two detached HEADs, a baseline rerun from a clean base checkout, attests OK', async () => {
  const r = twinBranches()
  gitIn(r.root, 'switch', '-q', '--detach', 'fix-main')
  await prove(r, 'baseline')
  gitIn(r.root, 'switch', '-q', '--detach', 'fix-develop')
  r.edit()
  await prove(r, 'candidate')
  assert.equal(attest(r.checkPath, r.root).code, 'BASELINE_NOT_ANCESTOR')
  const base = baseCheckout(r)
  await proveBaselineIn(base, r)
  base.remove()
  assert.equal(attest(r.checkPath, r.root).code, 'OK')
})

test('R8: a tag named like the branch, created between the phases, still attests OK', async () => {
  const r = makeRepo()
  gitIn(r.root, 'switch', '-q', '-c', 'release')
  await prove(r, 'baseline')
  gitIn(r.root, 'tag', 'release')
  r.edit()
  await prove(r, 'candidate')
  assert.equal(attest(r.checkPath, r.root).code, 'OK')
})

test('R8: manifests record the full ref; an old short name for the same branch still attests OK, another branch does not', async () => {
  const r = makeRepo()
  gitIn(r.root, 'switch', '-q', '-c', 'release')
  await prove(r, 'baseline')
  r.edit()
  await prove(r, 'candidate')
  const file = path.join(manifestDir(r.root, r.id), 'baseline.json')
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.equal(manifest.branch, 'refs/heads/release')
  for (const short of ['release', 'heads/release']) {
    fs.writeFileSync(file, JSON.stringify({ ...manifest, branch: short }))
    assert.equal(attest(r.checkPath, r.root).code, 'OK', short)
  }
  fs.writeFileSync(file, JSON.stringify({ ...manifest, branch: 'main' }))
  assert.deepEqual(attest(r.checkPath, r.root), { code: 'BASELINE_BRANCH_CHANGED', detail: 'main vs release' })
})

const withHelper = (r, expected) => {
  fs.writeFileSync(r.checkPath, "import { expected } from './expect.mjs'\nexport default async () => {}\n")
  const helper = path.join(path.dirname(r.checkPath), 'expect.mjs')
  let version = 0
  const write = (value) => fs.writeFileSync(helper, `export const expected = ${JSON.stringify(value)}\n`)
  write(expected)
  return {
    write,
    load: async () => (await import(`${pathToFileURL(helper).href}?v=${(version += 1)}`)).expected
  }
}

const proveColor = async (r, phase, value, expected, { file = r.file, shot = r.shot, cwd = r.root, evidenceRoot, preconditions = ['ready'] } = {}) => {
  const p = createProof({ id: r.id, feature: 'f', route: '/', interaction: 'i', baseUrl: 'http://127.0.0.1:4100', file, shot, phase, evidenceRoot, cwd })
  for (const name of preconditions) await p.precondition(name, true)
  await p.observe('color', value, expected)
  await p.finish()
}

test('F011: a helper that changes the expected values between the phases is CRITERION_CHANGED', async () => {
  const r = makeRepo()
  const helper = withHelper(r, { baseline: 'red', candidate: 'blue' })
  await proveColor(r, 'baseline', 'red', await helper.load())
  r.edit()
  helper.write({ baseline: 'green', candidate: 'red' })
  await proveColor(r, 'candidate', 'red', await helper.load())
  assert.deepEqual(attest(r.checkPath, r.root), { code: 'CRITERION_CHANGED', detail: 'observation "color" differs between the phases' })
})

test('F011: a pair with unchanged expectations attests OK, also when precondition names carry measured values', async () => {
  const r = makeRepo()
  const helper = withHelper(r, { baseline: 'red', candidate: 'blue' })
  await proveColor(r, 'baseline', 'red', await helper.load(), { preconditions: ['ready', 'stops measured: 3'] })
  r.edit()
  await proveColor(r, 'candidate', 'blue', await helper.load(), { preconditions: ['ready', 'stops measured: 5'] })
  assert.equal(attest(r.checkPath, r.root).code, 'OK')
})

test('F011: a candidate that records an extra observation is CRITERION_CHANGED', async () => {
  const r = makeRepo()
  await proveColor(r, 'baseline', 'red', { baseline: 'red', candidate: 'blue' })
  r.edit()
  const p = createProof({ id: r.id, feature: 'f', route: '/', interaction: 'i', baseUrl: 'http://127.0.0.1:4100', file: r.file, shot: r.shot, phase: 'candidate', cwd: r.root })
  await p.precondition('ready', true)
  await p.observe('color', 'blue', { baseline: 'red', candidate: 'blue' })
  await p.observe('weight', '700', { baseline: '400', candidate: '700' })
  await p.finish()
  assert.deepEqual(attest(r.checkPath, r.root), { code: 'CRITERION_CHANGED', detail: 'observation "weight" differs between the phases' })
})

test('F011: the CRITERION_CHANGED next step, both phases rerun from the base code, attests OK', async () => {
  const fix = makeRepo()
  const helper = withHelper(fix, { baseline: 'red', candidate: 'blue' })
  await proveColor(fix, 'baseline', 'red', await helper.load())
  fix.edit()
  helper.write({ baseline: 'red', candidate: { not: 'red' } })
  await proveColor(fix, 'candidate', 'blue', await helper.load())
  assert.equal(attest(fix.checkPath, fix.root).code, 'CRITERION_CHANGED')
  const base = baseCheckout(fix)
  await proveColor(fix, 'baseline', 'red', await helper.load(), { file: base.file, shot: base.shot, cwd: base.root, evidenceRoot: fix.root })
  base.remove()
  await proveColor(fix, 'candidate', 'blue', await helper.load())
  assert.equal(attest(fix.checkPath, fix.root).code, 'OK')
})

test('F011: a manifest without an observations list is MANIFEST_INVALID', async () => {
  const r = await proven()
  rewriteManifests(r, (manifest) => delete manifest.observations)
  assert.equal(attest(r.checkPath, r.root).code, 'MANIFEST_INVALID')
})

const proveSteps = async (r, phase, steps) => {
  const p = createProof({ id: r.id, feature: 'f', route: '/', interaction: 'i', baseUrl: 'http://127.0.0.1:4100', file: r.file, shot: r.shot, phase, cwd: r.root })
  await p.precondition('ready', true)
  for (const [name, value, expected] of steps) await p.observe(name, value, expected)
  await p.finish()
}

const COLOR = { baseline: 'red', candidate: 'blue' }
const WEIGHT = { baseline: '400', candidate: '700' }

test('C2: the same observations recorded in another order attest OK', async () => {
  const r = makeRepo()
  await proveSteps(r, 'baseline', [['color', 'red', COLOR], ['weight', '400', WEIGHT]])
  r.edit()
  await proveSteps(r, 'candidate', [['weight', '700', { candidate: '700', baseline: '400' }], ['color', 'blue', COLOR]])
  assert.equal(attest(r.checkPath, r.root).code, 'OK')
})

test('C2: a changed expected value in reordered observations is CRITERION_CHANGED', async () => {
  const r = makeRepo()
  await proveSteps(r, 'baseline', [['color', 'red', COLOR], ['weight', '400', WEIGHT]])
  r.edit()
  await proveSteps(r, 'candidate', [['weight', '700', { baseline: '300', candidate: '700' }], ['color', 'blue', COLOR]])
  assert.deepEqual(attest(r.checkPath, r.root), { code: 'CRITERION_CHANGED', detail: 'observation "weight" differs between the phases' })
})

test('C4: a candidate without observations and a stale criterion hash is MANIFEST_INVALID naming the candidate', async () => {
  const r = await proven()
  const file = path.join(manifestDir(r.root, r.id), 'candidate.json')
  const { observations, ...rest } = JSON.parse(fs.readFileSync(file, 'utf8'))
  fs.writeFileSync(file, JSON.stringify(rest))
  fs.appendFileSync(r.checkPath, '\n')
  assert.deepEqual(attest(r.checkPath, r.root), { code: 'MANIFEST_INVALID', detail: 'candidate' })
})

test('C5: an observation without a name is named by its index', async () => {
  const r = makeRepo()
  await proveSteps(r, 'baseline', [[undefined, 'red', COLOR]])
  r.edit()
  await proveSteps(r, 'candidate', [[undefined, 'blue', { baseline: 'red', candidate: { not: 'red' } }]])
  assert.deepEqual(attest(r.checkPath, r.root), { code: 'CRITERION_CHANGED', detail: 'observation #0 differs between the phases' })
})
