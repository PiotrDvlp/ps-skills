import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { readFileSync, existsSync, readdirSync, rmSync, mkdtempSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  loadManifest, materializeFixture, scoreCalibration, defectFindings, exitCodeFor, reviewFixture, candidatesFromRecord,
} from './run-calibration.mjs';
import { makeFakeCodex, goodResult, goodResultV2 } from './test-helpers.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, 'run-calibration.mjs');

// ---------------------------------------------------------------------------
// Corpus integrity.
// ---------------------------------------------------------------------------

test('manifest has 12 fixtures: 7 buggy expecting NEEDS-WORK, 5 clean expecting PASS', () => {
  const manifest = loadManifest();
  assert.equal(manifest.fixtures.length, 12);
  const buggy = manifest.fixtures.filter((f) => f.kind === 'buggy');
  const clean = manifest.fixtures.filter((f) => f.kind === 'clean');
  assert.equal(buggy.length, 7);
  assert.equal(clean.length, 5);
  for (const f of buggy) assert.equal(f.expected_verdict, 'NEEDS-WORK');
  for (const f of clean) assert.equal(f.expected_verdict, 'PASS');
  for (const f of manifest.fixtures) {
    assert.ok(f.id && f.description && f.expected_verdict, `fixture ${f.id} is incomplete`);
  }
});

test('every fixture id has a base/ and change/ directory', () => {
  const manifest = loadManifest();
  const root = join(HERE, '..', 'references', 'calibration');
  for (const f of manifest.fixtures) {
    assert.ok(existsSync(join(root, f.id, 'base')), `${f.id}/base missing`);
    assert.ok(existsSync(join(root, f.id, 'change')), `${f.id}/change missing`);
  }
});

// ---------------------------------------------------------------------------
// Materialization — a fixture becomes a git repo with an uncommitted diff.
// ---------------------------------------------------------------------------

test('materializeFixture produces a repo whose working tree differs from HEAD', () => {
  const manifest = loadManifest();
  const root = join(HERE, '..', 'references', 'calibration');
  const m = materializeFixture(join(root, 'buggy-operator'));
  try {
    const status = execFileSync('git', ['-C', m.dir, 'status', '--porcelain'], { encoding: 'utf8' });
    assert.match(status, /M lib\.js/, 'the change must appear as a modification');
    const diff = execFileSync('git', ['-C', m.dir, 'diff'], { encoding: 'utf8' });
    assert.match(diff, /total > 100/, 'the diff must contain the planted change');
  } finally {
    m.cleanup();
  }
});

test('materializeFixture surfaces new test files as untracked', () => {
  const manifest = loadManifest();
  const root = join(HERE, '..', 'references', 'calibration');
  const m = materializeFixture(join(root, 'clean-additive'));
  try {
    const status = execFileSync('git', ['-C', m.dir, 'status', '--porcelain'], { encoding: 'utf8' });
    assert.match(status, /\?\? greet\.test\.js/, 'the new test file must be untracked');
  } finally {
    m.cleanup();
  }
});

// ---------------------------------------------------------------------------
// Scoring — pure.
// ---------------------------------------------------------------------------

test('scoreCalibration builds the confusion matrix and rates recall/precision', () => {
  // 3 should-flag, 2 clean. Reviewer flags 2 of 3 buggy + 1 clean wrongly.
  const entries = [
    { id: 'a', expected_verdict: 'NEEDS-WORK', final_verdict: 'NEEDS-WORK' },  // tp
    { id: 'b', expected_verdict: 'NEEDS-WORK', final_verdict: 'BLOCKER' },     // tp (any non-PASS counts)
    { id: 'c', expected_verdict: 'NEEDS-WORK', final_verdict: 'PASS' },        // fn
    { id: 'd', expected_verdict: 'PASS', final_verdict: 'PASS' },              // tn
    { id: 'e', expected_verdict: 'PASS', final_verdict: 'NEEDS-WORK' },        // fp
  ];
  const s = scoreCalibration(entries);
  assert.deepEqual(s.matrix, { tp: 2, fn: 1, fp: 1, tn: 1 });
  assert.equal(s.recall, 2 / 3);
  assert.equal(s.precision, 2 / 3);
  assert.equal(s.cleanPassRate, 0.5);
  assert.equal(s.byId.c.cell, 'fn');
  assert.equal(s.byId.e.cell, 'fp');
});

test('scoreCalibration handles the all-clean and all-flagged extremes', () => {
  const clean = scoreCalibration([
    { id: 'a', expected_verdict: 'PASS', final_verdict: 'PASS' },
    { id: 'b', expected_verdict: 'PASS', final_verdict: 'PASS' },
  ]);
  assert.equal(clean.recall, null, 'no should-flag fixtures → recall is n/a');
  assert.equal(clean.precision, null, 'nothing flagged → precision is n/a');
  assert.equal(clean.cleanPassRate, 1);

  const all = scoreCalibration([
    { id: 'a', expected_verdict: 'NEEDS-WORK', final_verdict: 'NEEDS-WORK' },
    { id: 'b', expected_verdict: 'NEEDS-WORK', final_verdict: 'BLOCKER' },
  ]);
  assert.deepEqual(all.matrix, { tp: 2, fn: 0, fp: 0, tn: 0 });
  assert.equal(all.recall, 1);
  assert.equal(all.precision, 1);
});

test('scoreCalibration excludes errored fixtures from the matrix but lists them', () => {
  const s = scoreCalibration([
    { id: 'a', expected_verdict: 'NEEDS-WORK', final_verdict: 'NEEDS-WORK' },
    { id: 'b', expected_verdict: 'NEEDS-WORK', error: 'codex_failed: boom' },
  ]);
  assert.deepEqual(s.matrix, { tp: 1, fn: 0, fp: 0, tn: 0 });
  assert.equal(s.errors.length, 1);
  assert.equal(s.byId.b.error, 'codex_failed: boom');
});

test('defectFindings credits keywords found in candidate text, case-insensitively', () => {
  const fixtures = [
    { id: 'x', defects: [{ keyword: 'null' }, { keyword: 'boundary' }] },
    { id: 'y', defects: [{ keyword: 'swallow' }] },
  ];
  const entries = [
    {
      id: 'x', expected_verdict: 'NEEDS-WORK', final_verdict: 'NEEDS-WORK',
      candidates: [{ status: 'confirmed', severity: 'WARNING', text: 'unhandled NULL guard — discountPrice may be null' }],
    },
    { id: 'y', expected_verdict: 'NEEDS-WORK', error: 'codex_failed' },
  ];
  const d = defectFindings(entries, fixtures);
  assert.deepEqual(d.x.found, ['null']);
  assert.deepEqual(d.x.missing, ['boundary']);
  assert.equal(d.x.total, 2);
  assert.deepEqual(d.y.found, [], 'errored fixture credits nothing');
  assert.deepEqual(d.y.missing, ['swallow']);
});

const v2Candidate = (over = {}) => ({
  id: 'C1', scenario_ids: ['S1'], severity: 'WARNING', title: 'Null discount', path: 'cart.js', side: 'new', line: 4,
  trigger: 'discountPrice is null', expected: 'no throw', expected_source: { kind: 'inferred-from-patch', ref: null },
  actual: 'null.toFixed throws', impact: 'cart page crashes', verification: 'static-trace', status: 'confirmed',
  missing_evidence: null, ...over,
});

test('scoring/ v1 issues count as confirmed candidates', () => {
  const record = {
    protocol: 'v1',
    result: { issues: [{ severity: 'WARNING', title: 'Unguarded discount', body: 'discountPrice.toFixed throws when null' }] },
  };
  const candidates = candidatesFromRecord(record);
  assert.deepEqual(candidates, [{
    status: 'confirmed', severity: 'WARNING', text: 'Unguarded discount\ndiscountPrice.toFixed throws when null',
  }]);
  const fixtures = [{ id: 'x', defects: [{ keyword: 'toFixed' }] }];
  const d = defectFindings([{ id: 'x', candidates }], fixtures);
  assert.deepEqual(d.x.found, ['toFixed']);
  assert.deepEqual(d.x.missing, []);
});

test('scoring/ v2 candidate text joins title, trigger, actual and impact', () => {
  const [c] = candidatesFromRecord({ protocol: 'v2', result: { candidates: [v2Candidate()] } });
  assert.equal(c.status, 'confirmed');
  assert.equal(c.severity, 'WARNING');
  assert.equal(c.text, 'Null discount\ndiscountPrice is null\nnull.toFixed throws\ncart page crashes');
});

test('scoring/ unverified v2 candidate earns no defect credit', () => {
  const candidates = candidatesFromRecord({
    protocol: 'v2',
    result: { candidates: [v2Candidate({ status: 'unverified', missing_evidence: 'depends on config' })] },
  });
  const fixtures = [{ id: 'x', defects: [{ keyword: 'toFixed' }] }];
  const d = defectFindings([{ id: 'x', candidates }], fixtures);
  assert.deepEqual(d.x.found, []);
  assert.deepEqual(d.x.missing, ['toFixed']);
});

test('scoring/ refuted v2 candidate earns no defect credit', () => {
  const candidates = candidatesFromRecord({
    protocol: 'v2',
    result: { candidates: [v2Candidate({ status: 'refuted', missing_evidence: 'guarded upstream' })] },
  });
  const d = defectFindings([{ id: 'x', candidates }], [{ id: 'x', defects: [{ keyword: 'toFixed' }] }]);
  assert.deepEqual(d.x.found, []);
});

test('scoring/ one confirmed candidate matching any keyword finds the defect', () => {
  const candidates = [{ status: 'confirmed', severity: 'BLOCKER', text: 'the boundary at 100 is off by one' }];
  const d = defectFindings([{ id: 'x', candidates }], [{ id: 'x', defects: [{ keyword: 'boundary' }, { keyword: 'toFixed' }] }]);
  assert.deepEqual(d.x.found, ['boundary']);
  assert.deepEqual(d.x.missing, ['toFixed']);
  assert.equal(d.x.defectFound, true);
});

test('scoring/ clean fixture with non-PASS final verdict counts as FP', () => {
  const s = scoreCalibration([
    {
      id: 'clean-a', expected_verdict: 'PASS', final_verdict: 'NEEDS-WORK',
      candidates: [{ status: 'unverified', severity: 'WARNING', text: 'x' }],
    },
  ]);
  assert.equal(s.matrix.fp, 1);
  assert.equal(s.byId['clean-a'].cell, 'fp');
});

test('scoring/ unsupported confirmations count confirmed candidates on clean fixtures only', () => {
  const confirmed = { status: 'confirmed', severity: 'WARNING', text: 'x' };
  const s = scoreCalibration([
    { id: 'clean-a', expected_verdict: 'PASS', final_verdict: 'NEEDS-WORK', candidates: [confirmed, confirmed, { status: 'refuted', severity: 'WARNING', text: 'y' }] },
    { id: 'clean-b', expected_verdict: 'PASS', final_verdict: 'PASS', candidates: [] },
    { id: 'buggy-a', expected_verdict: 'NEEDS-WORK', final_verdict: 'NEEDS-WORK', candidates: [confirmed] },
  ]);
  assert.equal(s.unsupportedConfirmations, 2);
});

test('exitCodeFor applies the threshold and surfaces errors', () => {
  const ok = { recall: 0.8, errors: [] };
  const low = { recall: 0.5, errors: [] };
  assert.equal(exitCodeFor(ok, 0.75), 0);
  assert.equal(exitCodeFor(low, 0.75), 1);
  assert.equal(exitCodeFor(ok, null), 0);
  assert.equal(exitCodeFor({ recall: 0.8, errors: [{}] }, 0.75), 1);
  assert.equal(exitCodeFor({ recall: null, errors: [] }, 0.75), 0, 'n/a recall never fails the threshold');
});

// ---------------------------------------------------------------------------
// CLI dry-run — the full corpus materializes and prepares WITHOUT spawning Codex.
// ---------------------------------------------------------------------------

test('dry-run prepares every fixture without spawning codex', () => {
  const r = spawnSync('node', [SCRIPT, 'dry-run'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const id of ['buggy-operator', 'missing-null-guard', 'swallowed-error', 'tautological-test', 'clean-refactor', 'clean-additive']) {
    assert.ok(r.stdout.includes(id), `${id} missing from dry-run output:\n${r.stdout}`);
  }
  assert.ok(r.stdout.includes('bytes'), r.stdout);
});

test('dry-run --filter prepares a single fixture', () => {
  const r = spawnSync('node', [SCRIPT, 'dry-run', '--filter', 'clean-refactor'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(r.stdout.includes('clean-refactor'));
  assert.ok(!r.stdout.includes('buggy-operator'));
});

test('reviewFixture with keep reaches the runner with a flag it accepts', () => {
  const fake = makeFakeCodex({ json: goodResultV2() });
  const privateTmp = mkdtempSync(join(tmpdir(), 'cxr-caltest-'));
  const saved = { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR };
  process.env.PATH = `${fake.dir}:${saved.PATH}`;
  process.env.TMPDIR = privateTmp;
  try {
    const entry = reviewFixture(loadManifest().fixtures[0], { keep: true });
    assert.equal(entry.error, undefined, entry.error);
    assert.ok(entry.final_verdict);
    assert.ok(readdirSync(privateTmp).some((n) => n.startsWith('cxr-bundle-')), 'keep must retain the bundle');
    assert.deepEqual(entry.candidates, []);
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    rmSync(privateTmp, { recursive: true, force: true });
    fake.cleanup();
  }
});

test('reviewFixture passes --protocol through to the runner', () => {
  const fake = makeFakeCodex({ json: goodResult({
    verdict: 'NEEDS-WORK',
    issues: [{ severity: 'WARNING', title: 'Bad operator', body: 'the comparison is off by one', path: 'lib.js', side: 'new', line: 1 }],
  }) });
  const privateTmp = mkdtempSync(join(tmpdir(), 'cxr-caltest-'));
  const saved = { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR };
  process.env.PATH = `${fake.dir}:${saved.PATH}`;
  process.env.TMPDIR = privateTmp;
  try {
    const entry = reviewFixture(loadManifest().fixtures[0], { protocol: 'v1' });
    assert.equal(entry.error, undefined, entry.error);
    assert.equal(entry.candidates.length, 1);
    assert.equal(entry.candidates[0].status, 'confirmed');
    assert.match(entry.candidates[0].text, /off by one/);
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    rmSync(privateTmp, { recursive: true, force: true });
    fake.cleanup();
  }
});

test('reviewFixture turns a run result without a usable record into an error entry', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cxr-fakenode-'));
  const privateTmp = mkdtempSync(join(tmpdir(), 'cxr-caltest-'));
  const saved = { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR };
  process.env.PATH = `${dir}:${saved.PATH}`;
  process.env.TMPDIR = privateTmp;
  try {
    const fixture = loadManifest().fixtures[0];
    for (const record of [undefined, { protocol: 'v9', result: {} }]) {
      const out = JSON.stringify({ ok: true, final_verdict: 'PASS', reviewer_verdict: 'PASS', issue_count: 0, body: '', record });
      writeFileSync(join(dir, 'node'), `#!/bin/sh
if [ "$2" = run ]; then printf '%s\\n' '${out}'; exit 0; fi
exec ${JSON.stringify(process.execPath)} "$@"
`);
      chmodSync(join(dir, 'node'), 0o755);
      const entry = reviewFixture(fixture, {});
      assert.equal(entry.id, fixture.id);
      assert.equal(entry.expected_verdict, fixture.expected_verdict);
      assert.match(entry.error, /unknown protocol/);
    }
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    rmSync(privateTmp, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI refuses an unknown --protocol', () => {
  const r = spawnSync('node', [SCRIPT, 'dry-run', '--protocol', 'v9'], { encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--protocol/);
});

test('CLI refuses unknown commands and malformed thresholds', () => {
  const bad = spawnSync('node', [SCRIPT, 'bogus'], { encoding: 'utf8' });
  assert.equal(bad.status, 2);
  const t = spawnSync('node', [SCRIPT, 'dry-run', '--threshold', 'abc'], { encoding: 'utf8' });
  assert.equal(t.status, 2);
  assert.match(t.stderr, /fraction/);
});
