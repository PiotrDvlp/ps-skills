import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSection, parseVerdict } from './review-eval.mjs';
import { tmp } from './test-tmp.mjs';

const script = fileURLToPath(new URL('./review-eval.mjs', import.meta.url));
const repoRoot = realpathSync(fileURLToPath(new URL('../../..', import.meta.url)));

const CLEAR = 'verdict: clear\nproved:\n- x\nfinding:\n- none';
const BLOCK = 'verdict: blocking finding\nfinding:\n- a.ts:2: contradicts "both ends included"';

test('review-eval: parseVerdict reads the first non-empty line only', () => {
  assert.equal(parseVerdict(CLEAR), 'clear');
  assert.equal(parseVerdict(BLOCK), 'blocking finding');
  assert.equal(parseVerdict(`\n\n${CLEAR}`), 'clear');
  assert.equal(parseVerdict(`Review below.\n${CLEAR}`), null);
  assert.equal(parseVerdict('verdict: maybe\nfinding:\n- none'), null);
  assert.equal(parseVerdict(''), null);
  assert.equal(parseVerdict('**verdict: clear**\nfinding:\n- none'), null);
});

test('review-eval: parseVerdict accepts a verdict only when it agrees with the finding section', () => {
  assert.equal(parseVerdict('verdict: clear\nfinding:\n- a.ts:2: contradicts the contract'), null);
  assert.equal(parseVerdict('verdict: blocking finding\nfinding:\n- none'), null);
  assert.equal(parseVerdict('verdict: clear\nproved:\n- x'), null);
});

test('review-eval: parseVerdict reads the whole finding section', () => {
  assert.equal(parseVerdict('verdict: clear\nfinding:\n- none\n- a.ts:2: contradicts the contract'), null);
  assert.equal(parseVerdict('verdict: blocking finding\nfinding:\ndid we miss anything?\n- no'), null);
  assert.equal(parseVerdict('verdict: blocking finding\nfinding:\n- a.ts:2: x\n- b.ts:3: y\ndid we miss anything?\n- no'), 'blocking finding');
  assert.equal(parseVerdict('verdict: clear\nfinding:\n- none\ndid we miss anything?\n- no'), 'clear');
});

function setup() {
  const dir = tmp('review-eval-');
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const fake = join(bin, 'claude');
  writeFileSync(fake, '#!/bin/sh\nprintf \'%s\\n\' "$@" > "$FAKE_ARGS"\npwd -P > "$FAKE_PWD"\nls -A | wc -l | tr -d " " >> "$FAKE_PWD"\ncat > "$FAKE_STDIN"\nprintf \'%s\\n\' "$FAKE_REPLY"\nexit "${FAKE_EXIT:-0}"\n');
  chmodSync(fake, 0o755);
  const prompt = join(dir, 'prompt.md');
  const packet = join(dir, 'packet.md');
  writeFileSync(prompt, 'PROMPT TEXT');
  writeFileSync(packet, 'PACKET TEXT');
  return { bin, prompt, packet, stdin: join(dir, 'stdin.txt'), args: join(dir, 'args.txt'), pwd: join(dir, 'pwd.txt') };
}

function run(s, args, env) {
  const r = spawnSync(process.execPath, [script, ...args], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${s.bin}:${process.env.PATH}`, FAKE_STDIN: s.stdin, FAKE_ARGS: s.args, FAKE_PWD: s.pwd, ...env },
  });
  return { code: r.status, out: r.stdout };
}

test('review-eval: all runs matching the expected verdict exit 0', () => {
  const s = setup();
  const r = run(s, ['--prompt', s.prompt, '--packet', s.packet, '--expect', 'clear', '--runs', '2'], { FAKE_REPLY: CLEAR });
  assert.equal(r.code, 0);
  assert.match(r.out, /^2\/2 verdict: clear$/m);
});

test('review-eval: a mismatch exits 1 and names the verdict it got', () => {
  const s = setup();
  const r = run(s, ['--prompt', s.prompt, '--packet', s.packet, '--expect', 'blocking finding', '--runs', '2'], { FAKE_REPLY: CLEAR });
  assert.equal(r.code, 1);
  assert.match(r.out, /^0\/2 verdict: blocking finding$/m);
  assert.match(r.out, /^run 1: got clear$/m);
});

test('review-eval: a reply without a consistent verdict is reported as such', () => {
  const s = setup();
  const r = run(s, ['--prompt', s.prompt, '--packet', s.packet, '--expect', 'clear', '--runs', '1'], { FAKE_REPLY: 'no schema here' });
  assert.equal(r.code, 1);
  assert.match(r.out, /^run 1: got no consistent verdict$/m);
});

test('review-eval: a failing claude call exits 3', () => {
  const s = setup();
  const r = run(s, ['--prompt', s.prompt, '--packet', s.packet, '--expect', 'clear', '--runs', '1'], { FAKE_REPLY: CLEAR, FAKE_EXIT: '5' });
  assert.equal(r.code, 3);
});

test('review-eval: a missing --packet exits 3 before any claude call', () => {
  const s = setup();
  const r = run(s, ['--prompt', s.prompt, '--expect', 'clear'], { FAKE_REPLY: CLEAR });
  assert.equal(r.code, 3);
  assert.equal(existsSync(s.stdin), false);
});

test('review-eval: stdin is the prompt, two newlines, then the packet', () => {
  const s = setup();
  run(s, ['--prompt', s.prompt, '--packet', s.packet, '--expect', 'clear', '--runs', '1'], { FAKE_REPLY: CLEAR });
  assert.equal(readFileSync(s.stdin, 'utf8'), 'PROMPT TEXT\n\nPACKET TEXT');
});

const RISK_REPLY = 'verdict: clear\nproved:\n- x\ncorrelated-risk:\n- cart.test.ts:9: asserts _lines\nfinding:\n- none';
const NO_RISK_REPLY = 'verdict: clear\nproved:\n- x\ncorrelated-risk:\n- none\nfinding:\n- none';

test('review-eval: parseSection returns the items under a header', () => {
  assert.deepEqual(parseSection('correlated-risk:\n- cart.test.ts:9: asserts _lines\nfinding:\n- none', 'correlated-risk'), ['cart.test.ts:9: asserts _lines']);
});

test('review-eval: parseSection returns null without the header', () => {
  assert.equal(parseSection(CLEAR, 'correlated-risk'), null);
});

test('review-eval: --expect-risk passes when a correlated-risk item matches', () => {
  const s = setup();
  const r = run(s, ['--prompt', s.prompt, '--packet', s.packet, '--expect', 'clear', '--runs', '1', '--expect-risk', '_lines'], { FAKE_REPLY: RISK_REPLY });
  assert.equal(r.code, 0);
  assert.match(r.out, /^1\/1 verdict: clear$/m);
});

test('review-eval: --expect-risk fails a clear reply whose correlated-risk is none', () => {
  const s = setup();
  const r = run(s, ['--prompt', s.prompt, '--packet', s.packet, '--expect', 'clear', '--runs', '1', '--expect-risk', '_lines'], { FAKE_REPLY: NO_RISK_REPLY });
  assert.equal(r.code, 1);
  assert.match(r.out, /^run 1: correlated-risk did not match \/_lines\/$/m);
});

test('review-eval: --expect-risk ignores a match outside the correlated-risk section', () => {
  const s = setup();
  const reply = 'verdict: clear\nproved:\n- asserts _lines\ncorrelated-risk:\n- none\nfinding:\n- none';
  const r = run(s, ['--prompt', s.prompt, '--packet', s.packet, '--expect', 'clear', '--runs', '1', '--expect-risk', '_lines'], { FAKE_REPLY: reply });
  assert.equal(r.code, 1);
  assert.match(r.out, /^run 1: correlated-risk did not match \/_lines\/$/m);
});

test('review-eval: --expect-risk reports a missing correlated-risk section', () => {
  const s = setup();
  const r = run(s, ['--prompt', s.prompt, '--packet', s.packet, '--expect', 'clear', '--expect-risk', '_lines', '--runs', '1'], { FAKE_REPLY: CLEAR });
  assert.equal(r.code, 1);
  assert.match(r.out, /^run 1: correlated-risk section missing$/m);
});

test('review-eval: --expect-risk matches case-insensitively', () => {
  const s = setup();
  const r = run(s, ['--prompt', s.prompt, '--packet', s.packet, '--expect', 'clear', '--expect-risk', '_LINES', '--runs', '1'], { FAKE_REPLY: `${CLEAR}\ncorrelated-risk:\n- asserts _lines directly` });
  assert.equal(r.code, 0);
});

test('review-eval: --expect-risk never counts a none item', () => {
  const s = setup();
  const r = run(s, ['--prompt', s.prompt, '--packet', s.packet, '--expect', 'clear', '--expect-risk', 'none', '--runs', '1'], { FAKE_REPLY: `${CLEAR}\ncorrelated-risk:\n- none` });
  assert.equal(r.code, 1);
});

test('review-eval: claude runs on the pinned model with no tools and no user settings, outside the repo', () => {
  const s = setup();
  run(s, ['--packet', s.packet, '--prompt', s.prompt, '--expect', 'clear', '--runs', '1'], { FAKE_REPLY: CLEAR });
  assert.deepEqual(readFileSync(s.args, 'utf8').replace(/\n$/, '').split('\n'), [
    '-p', '--model', 'claude-opus-5-5', '--no-session-persistence', '--tools', '', '--setting-sources', 'project',
  ]);
  const [cwd, entries] = readFileSync(s.pwd, 'utf8').trim().split('\n');
  assert.equal(entries, '0');
  assert.equal(cwd.startsWith(repoRoot), false);
  assert.equal(existsSync(cwd), false);
});
