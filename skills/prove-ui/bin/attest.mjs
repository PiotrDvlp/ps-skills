#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { criteriaChanged } from '../lib/criteria.mjs'
import { manifestDir, repoRoot, sha256, treeFingerprint } from '../lib/proof.mjs'

const FAILED_OUTCOMES = ['PRECONDITION_UNMET', 'BEHAVIOR_MISMATCH']
const EMPTY = sha256('')
const BROWSERS = [null, 'chromium', 'firefox', 'webkit']

const isAncestor = (root, ancestor, descendant) =>
  spawnSync('git', ['merge-base', '--is-ancestor', ancestor, descendant], { cwd: root, stdio: 'ignore' }).status === 0

const isString = (value) => typeof value === 'string'

const FULL = 'refs/'
const shortBranch = (branch) => (branch === null ? 'detached' : branch.replace(/^refs\/heads\//, ''))

/**
 * Manifests record the full ref (`refs/heads/release`); older ones recorded `symbolic-ref --short`, which is
 * `release`, or `heads/release` while a tag `release` exists. A full and a short name match when the short one
 * expands to the full one.
 */
const sameBranch = (a, b) => {
  if (a === b) return true
  if (a === null || b === null || a.startsWith(FULL) === b.startsWith(FULL)) return false
  const [full, short] = a.startsWith(FULL) ? [a, b] : [b, a]
  return full === `${FULL}heads/${short}` || full === `${FULL}${short}`
}

const isValid = (manifest, phase) =>
  manifest !== null && typeof manifest === 'object' && manifest.phase === phase &&
  [manifest.outcome, manifest.criterionSha256, manifest.route, manifest.interaction].every(isString) &&
  Array.isArray(manifest.observations) &&
  BROWSERS.includes(manifest.browser ?? null) && (manifest.branch === undefined || manifest.branch === null || isString(manifest.branch)) &&
  manifest.tree !== null && typeof manifest.tree === 'object' && ['head', 'diff', 'untracked'].every((key) => isString(manifest.tree[key]))

const readManifest = (dir, phase) => {
  const file = path.join(dir, `${phase}.json`)
  if (!fs.existsSync(file)) return null
  try {
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8'))
    return isValid(manifest, phase) ? manifest : { invalid: true, phase }
  } catch {
    return { invalid: true, phase }
  }
}

/**
 * Refuses a pair when the check declares an engine other than chromium that a manifest does not record (a repo's own
 * harness ignores the export), and a literal export outside BROWSERS. `export *` counts as a non-literal export.
 * Reads the export from the source, never by importing it; criterionSha256 pins those bytes.
 */
const unverifiedBrowser = (source, manifests) => {
  const literal = source.match(/^\s*export\s+(?:const|let|var)\s+browser\s*=\s*(['"`])(\w+)\1\s*;?\s*(?:\/\/.*)?$/m)
  const declared = literal ? literal[2] : /^\s*export\s*(?:(?:const|let|var|function)\s+browser\b|\{[^}]*\bbrowser\b|\*\s*from\b)/m.test(source) ? undefined : null
  if (declared === null || declared === 'chromium') return null
  if (declared !== undefined && !BROWSERS.includes(declared)) return { code: 'BROWSER_INVALID', detail: `declared ${declared}` }
  const recorded = manifests.map((m) => m.browser ?? null)
  if (declared !== undefined ? recorded.every((b) => b === declared) : recorded.every((b) => b !== null)) return null
  const shown = [...new Set(recorded.map((b) => b ?? 'none'))].join(' vs ')
  return { code: 'BROWSER_UNVERIFIED', detail: `declared ${declared ?? 'a non-literal export'}, recorded ${shown}` }
}

export const attest = (checkPath, cwd = process.cwd()) => {
  const check = path.resolve(cwd, checkPath)
  if (!fs.existsSync(check) || !fs.statSync(check).isFile()) return { code: 'CHECK_MISSING' }
  const id = path.basename(check, '.mjs')
  let root
  try {
    root = repoRoot(cwd)
  } catch {
    return { code: 'NOT_A_REPO' }
  }
  const dir = manifestDir(root, id)
  const baseline = readManifest(dir, 'baseline')
  if (!baseline) return { code: 'BASELINE_MISSING' }
  const candidate = readManifest(dir, 'candidate')
  if (!candidate) return { code: 'CANDIDATE_MISSING' }
  for (const manifest of [baseline, candidate]) {
    if (manifest.invalid) return { code: 'MANIFEST_INVALID', detail: manifest.phase }
    if (FAILED_OUTCOMES.includes(manifest.outcome)) return { code: manifest.outcome, detail: manifest.phase }
    if (manifest.outcome !== 'OBSERVED') return { code: 'MANIFEST_INVALID', detail: manifest.phase }
  }
  const current = sha256(fs.readFileSync(check))
  if (baseline.criterionSha256 !== current || candidate.criterionSha256 !== current) return { code: 'CRITERION_CHANGED' }
  const changed = criteriaChanged(baseline, candidate)
  if (changed) return changed
  const browser = baseline.browser ?? null
  // A baseline without the key predates the field; the skill harness then always ran chromium.
  const preUpgrade = !('browser' in baseline) && candidate.browser === 'chromium'
  if (!preUpgrade && browser !== (candidate.browser ?? null)) return { code: 'BROWSER_MISMATCH', detail: `${browser ?? 'none'} vs ${candidate.browser ?? 'none'}` }
  if (isString(baseline.codeRoot) && baseline.codeRoot !== root) {
    if (baseline.tree.diff !== EMPTY || baseline.tree.untracked !== EMPTY) return { code: 'BASELINE_DIRTY' }
    if (!isAncestor(root, baseline.tree.head, candidate.tree.head)) return { code: 'BASELINE_NOT_ANCESTOR' }
  } else if ('branch' in baseline && 'branch' in candidate) {
    // Same checkout: the branch name survives a rebase or amend, a switch to a twin branch changes it. A manifest
    // without the key predates the field and keeps the old same-root rule. Two detached HEADs have no name to compare,
    // and a twin's commit can be an ancestor of the other, so they need the same commit.
    if (!sameBranch(baseline.branch, candidate.branch)) return { code: 'BASELINE_BRANCH_CHANGED', detail: `${shortBranch(baseline.branch)} vs ${shortBranch(candidate.branch)}` }
    if (baseline.branch === null && baseline.tree.head !== candidate.tree.head) {
      return { code: 'BASELINE_NOT_ANCESTOR', detail: `detached HEAD moved: ${baseline.tree.head.slice(0, 12)} vs ${candidate.tree.head.slice(0, 12)}` }
    }
  }
  const unverified = unverifiedBrowser(fs.readFileSync(check, 'utf8'), [baseline, candidate])
  if (unverified) return unverified
  if (isDeepStrictEqual(baseline.tree, candidate.tree)) return { code: 'TREE_UNCHANGED' }
  if (!isDeepStrictEqual(candidate.tree, treeFingerprint(root))) return { code: 'CANDIDATE_STALE' }
  for (const manifest of [baseline, candidate]) {
    if (typeof manifest.screenshot !== 'string' || !fs.existsSync(manifest.screenshot)) return { code: 'SCREENSHOT_MISSING', detail: manifest.phase }
  }
  const rel = (p) => path.relative(root, p)
  return {
    code: 'OK',
    line: `verified in-browser${browser ? ` (${browser})` : ''}: ${candidate.route} — ${candidate.interaction} (baseline: ${rel(path.join(dir, 'baseline.json'))}; screenshot: ${rel(candidate.screenshot)})`
  }
}

const isMain = process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))

if (isMain) {
  const [checkPath] = process.argv.slice(2)
  if (!checkPath) {
    console.log('USAGE: node attest.mjs <path/to/check.mjs>')
    process.exit(2)
  }
  const result = attest(checkPath)
  console.log(result.code === 'OK' ? result.line : [result.code, result.detail].filter(Boolean).join(' '))
  process.exit(result.code === 'OK' ? 0 : 1)
}
