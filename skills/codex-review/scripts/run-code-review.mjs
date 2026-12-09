#!/usr/bin/env node
// Two-phase, non-interactive adapter for codex-review code mode.
//
//   prepare  build the patch + bundle, print sizing JSON, spawn NO Codex
//   run      consume a bundle, spawn Codex exactly once, validate, print result
//   discard  remove a bundle the caller decided not to use
//
// Two phases exist because the soft-size guardrail needs a human decision
// BETWEEN measuring the patch and spending a Codex call, and this script cannot
// prompt. The skill decides in between and calls `run` with the same bundle, so
// the reviewed patch is provably the measured one.

import { spawn } from 'node:child_process';
import {
  mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync,
  readdirSync, lstatSync, openSync, closeSync, chmodSync,
} from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  resolveTarget, buildPatch, countUntracked, stateDigest, parsePatch,
  validateAgainstSchema, validateSemantics, findUnanchoredIssues, findUncheckedPaths, findForeignChecked, deriveFinalVerdict, readRunDepth,
  assemblePrompt, renderBody, validateModel, resolveModelFromOutput, DEFAULT_MODEL,
  sha256, git, ReviewError, SOFT_WARN_BYTES, HARD_REFUSE_BYTES, CODEX_TIMEOUT_MS,
  PROTOCOLS, DEFAULT_PROTOCOL, validateSemanticsV2, deriveFinalVerdictV2, findUnanchoredCandidates, renderBodyV2,
  buildRecord, targetShas, checkPrevious, hasUncommittedChanges,
} from './code-review-core.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REFERENCES = join(HERE, '..', 'references');
const SCHEMA_FILES = { v1: 'code-review-output.schema.json', v2: 'code-review-output.v2.schema.json' };
const RUBRIC_FILES = { v1: 'rubric-code.md', v2: 'rubric-code-v2.md' };
const INTENT_FILE = 'intent.md';
const PREVIOUS_FILE = 'previous.record.json';
const REPAIR_NOTE = 'candidate not reconstructable or not under HEAD; reviewed base → repair only';
const BUNDLE_PREFIX = 'cxr-bundle-';
const BUNDLE_TTL_MS = 24 * 60 * 60 * 1000;
const RETRYABLE_CODES = new Set(['codex_failed', 'timeout']);

const die = (code, msg) => { console.error(`[${code}] ${msg}`); process.exit(1); };

function parseArgs(argv) {
  const out = { paths: [], excludes: [] };
  const setSelector = (sel) => {
    if (out.selector) die('usage', 'pass exactly one of --uncommitted, --base, --commit');
    out.selector = sel;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) die('usage', `${a} needs a value`);
      return v;
    };
    switch (a) {
      case '--uncommitted': setSelector({ kind: 'uncommitted' }); break;
      case '--base': setSelector({ kind: 'base', base: next() }); break;
      case '--commit': setSelector({ kind: 'commit', commit: next() }); break;
      case '--path': out.paths.push(next()); break;
      case '--exclude': out.excludes.push(next()); break;
      case '--tracked-only': out.trackedOnly = true; break;
      case '--repo': out.repo = next(); break;
      case '--model': out.model = next(); break;
      case '--deep': out.deep = true; break;
      case '--bundle': out.bundle = next(); break;
      case '--keep-artifacts': out.keep = true; break;
      case '--context': out.context = next(); break;
      case '--protocol': out.protocol = next(); break;
      case '--intent': out.intent = next(); break;
      case '--ticket-key': out.ticketKey = next(); break;
      case '--previous': out.previous = next(); break;
      default: die('usage', `unknown argument ${a}`);
    }
  }
  return out;
}

/** Only a directory `prepare` made may be deleted: our prefix, a real directory, a manifest. */
function isBundle(dir) {
  try {
    return basename(dir).startsWith(BUNDLE_PREFIX)
      && lstatSync(dir).isDirectory()
      && existsSync(join(dir, 'manifest.json'));
  } catch { return false; }
}

/** Remove abandoned bundles older than the TTL. Best-effort, never fatal. */
function sweepBundles() {
  const root = tmpdir();
  let entries = [];
  try { entries = readdirSync(root); } catch { return; }
  for (const name of entries) {
    const dir = join(root, name);
    if (!isBundle(dir)) continue;
    try {
      const createdAt = new Date(JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')).created_at).getTime();
      if (Date.now() - createdAt > BUNDLE_TTL_MS) rmSync(dir, { recursive: true, force: true });
    } catch { /* a bundle we cannot read is not ours to reason about */ }
  }
}

// ---------------------------------------------------------------- prepare

function cmdPrepare(args) {
  sweepBundles();
  const repoRoot = git(args.repo ?? process.cwd(), ['rev-parse', '--show-toplevel']).trim();
  const selector = args.selector ?? { kind: 'uncommitted' };
  const scope = { paths: args.paths, excludes: args.excludes, trackedOnly: !!args.trackedOnly };
  const protocol = args.protocol ?? DEFAULT_PROTOCOL;
  if (!(protocol in PROTOCOLS)) die('usage', `--protocol must be ${Object.keys(PROTOCOLS).join(' or ')}`);
  if (args.intent && protocol === 'v1') die('usage', '--intent needs --protocol v2');
  if (args.previous && protocol === 'v1') die('usage', '--previous needs --protocol v2');
  if (args.ticketKey && !args.intent) die('usage', '--ticket-key needs --intent <the ticket intent file>');
  if (args.ticketKey && !/^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(args.ticketKey)) {
    die('usage', `--ticket-key must be a ticket key like ABC-123 (got ${args.ticketKey})`);
  }

  const bundle = mkdtempSync(join(tmpdir(), BUNDLE_PREFIX));
  chmodSync(bundle, 0o700);

  try {
    let intent = null;
    if (args.intent) {
      if (!existsSync(args.intent)) throw new ReviewError('no_intent', `--intent ${args.intent} does not exist`);
      intent = readFileSync(args.intent);
      if (!intent.toString('utf8').trim()) throw new ReviewError('no_intent', `--intent ${args.intent} is empty`);
    }
    let previous = null;
    if (args.previous) {
      let recordBytes, record;
      try {
        recordBytes = readFileSync(args.previous);
        record = JSON.parse(recordBytes.toString('utf8'));
      } catch (e) {
        throw new ReviewError('previous_mismatch', `--previous ${args.previous} is unreadable or not JSON: ${e.message}`);
      }
      previous = { bytes: recordBytes, record, ...checkPrevious(repoRoot, record) };
    }
    const target = resolveTarget(repoRoot, selector);
    const shas = targetShas(repoRoot, target);
    const knownLimitations = [
      ...(target.kind === 'commit' && target.right !== target.head
        ? [`Codex read the files at HEAD ${target.head}, not at the reviewed revision ${target.right}`] : []),
      ...(target.kind !== 'uncommitted' && hasUncommittedChanges(repoRoot)
        ? [`Codex read the working tree, which has uncommitted changes on top of HEAD ${target.head}, not the reviewed revision ${target.right}`] : []),
    ];
    if (previous && shas.base_sha !== previous.record.base_sha) {
      throw new ReviewError('previous_mismatch',
        `target base ${shas.base_sha} differs from the record's base ${previous.record.base_sha}; `
        + `a repair round reviews base → repair: commit any uncommitted repair, then use --base ${previous.record.base_sha}`);
    }
    if (previous && target.kind !== 'uncommitted' && hasUncommittedChanges(repoRoot, scope)) {
      const hint = shas.head_sha === previous.record.base_sha
        ? 'use --uncommitted, or commit the repair first'
        : `commit the repair first, then use --base ${previous.record.base_sha}`;
      throw new ReviewError('previous_mismatch',
        `the working tree has uncommitted changes that a --${target.kind} patch leaves out; ${hint}`);
    }
    const patch = buildPatch(repoRoot, target, scope, { tmpDir: bundle });
    if (!patch.trim()) throw new ReviewError('empty_patch', 'the selected diff is empty; nothing to review');

    const bytes = Buffer.byteLength(patch);
    if (bytes >= HARD_REFUSE_BYTES) {
      throw new ReviewError('too_large',
        `patch is ${bytes} bytes (>= ${HARD_REFUSE_BYTES}); decompose the change`);
    }

    const { unreviewable } = parsePatch(patch);
    const untrackedIncluded = selector.kind === 'uncommitted' ? countUntracked(repoRoot, scope) : 0;
    const diffSha = sha256(patch);

    writeFileSync(join(bundle, 'patch.diff'), patch);
    if (intent) writeFileSync(join(bundle, INTENT_FILE), intent);
    if (previous) writeFileSync(join(bundle, PREVIOUS_FILE), previous.bytes);
    const manifest = {
      protocol,
      protocol_version: PROTOCOLS[protocol],
      created_at: new Date().toISOString(),
      repo_root: repoRoot,
      ...shas,
      target_kind: target.kind,
      target_requested: target.requested,
      target_resolved: target.resolved,
      scope: { paths: scope.paths, excludes: scope.excludes, tracked_only: scope.trackedOnly },
      diff_sha256: diffSha,
      diff_bytes: bytes,
      unreviewable_paths: unreviewable,
      untracked_included: untrackedIncluded,
      // Captured HERE, not just in `run`: the patch is built now, possibly
      // before a human answers the size prompt. Without this capture a change
      // during that window would leave both run-side digests agreeing on the
      // new state while Codex reviewed a patch describing the old one.
      state_digest_prepare: stateDigest(repoRoot),
      rubric_sha256: sha256(readFileSync(join(REFERENCES, RUBRIC_FILES[protocol]))),
      intent_sha256: intent ? sha256(intent) : null,
      intent_label: args.ticketKey ?? (args.intent ? basename(args.intent) : 'none'),
      known_limitations: knownLimitations,
      previous_record_sha256: previous ? sha256(previous.bytes) : null,
      previous_candidate_sha: previous?.candidateOnHead ? previous.record.candidate_sha : null,
    };
    writeFileSync(join(bundle, 'manifest.json'), JSON.stringify(manifest, null, 2));

    console.log(JSON.stringify({
      bundle,
      bytes,
      soft_warn: bytes >= SOFT_WARN_BYTES,
      soft_warn_threshold: SOFT_WARN_BYTES,
      diff_sha256: diffSha,
      unreviewable_paths: unreviewable,
      untracked_included: untrackedIncluded,
      target_resolved: target.resolved,
    }, null, 2));
  } catch (err) {
    rmSync(bundle, { recursive: true, force: true });   // prepare owns cleanup on failure
    die(err.code ?? 'prepare_failed', err.message);
  }
}

// ---------------------------------------------------------------- run

function buildCodexArgv({ model, deep, repoRoot, schemaPath, outFile }) {
  const argv = ['exec', '-m', model];
  argv.push('-c', `model_reasoning_effort="${deep ? 'xhigh' : 'high'}"`);
  argv.push('-s', 'read-only');            // hardcoded; there is no parameter to change it
  argv.push('--ignore-user-config');
  argv.push('--skip-git-repo-check');
  // NO --json. Verified live on codex-cli 0.144.5: the JSONL stream carries only
  // thread.started / turn.started / item.completed / turn.completed and contains
  // no model field anywhere, AND passing --json suppresses the plain-text
  // `model: <slug>` session header. So --json actively destroys the only
  // provenance channel that exists while adding nothing — the final message
  // already arrives via -o, not via the event stream.
  argv.push('-C', repoRoot);
  argv.push('--output-schema', schemaPath);
  argv.push('-o', outFile);
  argv.push('-');
  return argv;
}

async function cmdRun(args) {
  const bundle = args.bundle;
  if (!bundle || !existsSync(bundle)) die('no_bundle', `--bundle <dir> is required and must exist (got ${bundle})`);
  if (!isBundle(bundle)) die('not_a_bundle', `${bundle} was not made by prepare; refusing to use or delete it`);
  if (args.protocol || args.intent || args.previous || args.ticketKey) {
    die('usage', '--protocol, --intent, --ticket-key and --previous belong to prepare');
  }

  const cleanup = () => { if (!args.keep) rmSync(bundle, { recursive: true, force: true }); };
  let child = null;
  const killCodex = () => {
    try { if (child?.pid) process.kill(-child.pid, 'SIGKILL'); } catch {}
  };
  const onSignal = () => { killCodex(); cleanup(); process.exit(130); };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  process.on('SIGHUP', onSignal);
  process.on('exit', () => { if (child && child.exitCode === null && child.signalCode === null) killCodex(); });

  try {
    const manifest = JSON.parse(readFileSync(join(bundle, 'manifest.json'), 'utf8'));
    const patch = readFileSync(join(bundle, 'patch.diff'), 'utf8');
    const repoRoot = manifest.repo_root;
    const protocol = manifest.protocol ?? 'v1';
    const schemaPath = join(REFERENCES, SCHEMA_FILES[protocol]);
    const rubricPath = join(REFERENCES, RUBRIC_FILES[protocol]);

    // Re-hash: matching the stored value only proves the manifest is internally
    // consistent, not that the artifact on disk is the one that was measured.
    const actual = sha256(patch);
    if (actual !== manifest.diff_sha256) {
      throw new ReviewError('bundle_tampered',
        `patch.diff hash ${actual} != manifest ${manifest.diff_sha256}; the bundle changed between phases`);
    }
    let intent = null;
    if (manifest.intent_sha256) {
      const intentPath = join(bundle, INTENT_FILE);
      const intentBytes = existsSync(intentPath) ? readFileSync(intentPath) : null;
      if (!intentBytes || sha256(intentBytes) !== manifest.intent_sha256) {
        throw new ReviewError('bundle_tampered', `${INTENT_FILE} is missing or differs from the manifest hash`);
      }
      intent = intentBytes.toString('utf8');
    }
    let previous = null;
    if (manifest.previous_record_sha256) {
      const previousPath = join(bundle, PREVIOUS_FILE);
      const previousBytes = existsSync(previousPath) ? readFileSync(previousPath) : null;
      if (!previousBytes || sha256(previousBytes) !== manifest.previous_record_sha256) {
        throw new ReviewError('bundle_tampered', `${PREVIOUS_FILE} is missing or differs from the manifest hash`);
      }
      previous = JSON.parse(previousBytes.toString('utf8'));
    }

    const model = validateModel(args.model ?? DEFAULT_MODEL);

    const digestBefore = stateDigest(repoRoot);
    if (digestBefore !== manifest.state_digest_prepare) {
      throw new ReviewError('drift_before_run',
        `repository changed between prepare and run (${manifest.state_digest_prepare} -> ${digestBefore})`);
    }

    if (args.context && !existsSync(args.context)) {
      throw new ReviewError('no_context', `--context ${args.context} does not exist`);
    }
    const context = args.context ? readFileSync(args.context, 'utf8') : null;
    const prompt = assemblePrompt({
      rubric: readFileSync(rubricPath, 'utf8'),
      manifest: {
        target_kind: manifest.target_kind,
        target_resolved: manifest.target_resolved,
        scope: manifest.scope,
        diff_sha256: manifest.diff_sha256,
        ...(previous ? { previous_candidate_sha: manifest.previous_candidate_sha } : {}),
      },
      patch,
      context,
      intent,
      previous,
      protocol,
    });
    const promptPath = join(bundle, 'prompt.md');
    writeFileSync(promptPath, prompt);

    const outFile = join(bundle, 'final.json');
    const argv = buildCodexArgv({ model, deep: args.deep, repoRoot, schemaPath, outFile });

    const fd = openSync(promptPath, 'r');    // stdin from file == `< prompt-file`
    const startedAt = Date.now();
    child = spawn('codex', argv, { stdio: [fd, 'pipe', 'pipe'], detached: true });
    let stdout = '', stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    const saveLogs = () => {
      writeFileSync(join(bundle, 'codex.stdout.log'), stdout);
      writeFileSync(join(bundle, 'codex.stderr.log'), stderr);
    };
    let exit;
    try {
      const timeoutMs = Number(process.env.CXR_RUN_TIMEOUT_MS) || CODEX_TIMEOUT_MS;
      exit = await new Promise((res, rej) => {
        const timer = setTimeout(() => {
          killCodex();
          saveLogs();
          rej(new ReviewError('timeout', `codex did not finish within ${timeoutMs} ms\n${stderr.slice(-4000)}`));
        }, timeoutMs);
        child.on('error', (e) => {
          clearTimeout(timer);
          rej(new ReviewError('codex_spawn_failed', `cannot start codex: ${e.message}`));
        });
        child.on('close', (code) => { clearTimeout(timer); res(code); });
      });
    } finally {
      closeSync(fd);
    }
    const durationMs = Date.now() - startedAt;
    saveLogs();

    if (exit !== 0) throw new ReviewError('codex_failed', `codex exited ${exit}\n${stderr.slice(-4000)}`);

    const modelResolved = resolveModelFromOutput(stdout, stderr);
    if (modelResolved !== model) {
      throw new ReviewError('model_mismatch', `requested ${model} but Codex reported ${modelResolved}`);
    }

    if (!existsSync(outFile) || !readFileSync(outFile, 'utf8').trim()) {
      throw new ReviewError('empty_output', `codex produced no final message\n${stdout.slice(-4000)}`);
    }
    let parsed;
    try { parsed = JSON.parse(readFileSync(outFile, 'utf8')); }
    catch (e) { throw new ReviewError('invalid_json', `final message is not valid JSON: ${e.message}`); }

    // Layer 1 locally too: the fake-codex test adapter cannot enforce a remote
    // schema, so without this the schema contract would be untested.
    validateAgainstSchema(parsed, JSON.parse(readFileSync(schemaPath, 'utf8')));
    if (protocol === 'v2') validateSemanticsV2(parsed, { previous });
    else validateSemantics(parsed);
    const { citations, renames } = parsePatch(patch);
    const unanchored = protocol === 'v2' ? findUnanchoredCandidates(parsed, citations) : findUnanchoredIssues(parsed, citations);
    const unchecked = findUncheckedPaths(parsed, citations, renames);
    const foreignChecked = findForeignChecked(parsed, citations, renames);

    const digestAfter = stateDigest(repoRoot);
    if (digestAfter !== digestBefore) {
      throw new ReviewError('drift_during_run',
        `repository changed while Codex was reviewing (${digestBefore} -> ${digestAfter})`);
    }

    const coverage = {
      unreviewable: manifest.unreviewable_paths,
      unchecked,
      foreignChecked,
      untrackedIncluded: manifest.untracked_included,
      unanchored,
    };
    let finalVerdict, capReasons, body, unanchoredRefs, issueCount;
    if (protocol === 'v2') {
      ({ finalVerdict, capReasons } = deriveFinalVerdictV2(parsed, {
        unreviewablePaths: manifest.unreviewable_paths, uncheckedPaths: unchecked, previous,
      }));
      body = renderBodyV2(parsed, { finalVerdict, capReasons }, {
        ...coverage, repairNote: previous && !manifest.previous_candidate_sha ? REPAIR_NOTE : null,
      });
      unanchoredRefs = unanchored.map((n) => parsed.candidates[n].id);
      issueCount = parsed.candidates.filter((c) => c.status !== 'refuted').length;
    } else {
      finalVerdict = deriveFinalVerdict(parsed.verdict, manifest.unreviewable_paths, unchecked);
      capReasons = [];
      body = renderBody(parsed, { finalVerdict, ...coverage });
      unanchoredRefs = unanchored.map((n) => n + 1);
      issueCount = parsed.issues.length;
    }
    const reasoningEffort = args.deep ? 'xhigh' : 'high';
    const record = buildRecord({
      manifest,
      protocol,
      result: parsed,
      derived: { final_verdict: finalVerdict, cap_reasons: capReasons, unanchored: unanchoredRefs, unchecked_paths: unchecked },
      inputs: {
        intent_sha256: manifest.intent_sha256 ?? null,
        context_sha256: context === null ? null : sha256(context),
        previous_record_sha256: manifest.previous_record_sha256 ?? null,
      },
      run: { model_resolved: modelResolved, reasoning_effort: reasoningEffort, duration_ms: durationMs },
    });
    const depth = readRunDepth(stdout, stderr,
      join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'sessions'));

    console.log(JSON.stringify({
      ok: true,
      date: new Date().toISOString().slice(0, 10),
      title: `Codex review — ${manifest.target_resolved}`,
      reviewer_verdict: parsed.verdict,
      final_verdict: finalVerdict,
      issue_count: issueCount,
      body,
      record,
      frontmatter: {
        protocol,
        ...(protocol === 'v2' ? {
          intent: manifest.intent_label ?? (manifest.intent_sha256 ? 'file' : 'none'),
          known_limitations: manifest.known_limitations ?? [],
        } : {}),
        model_requested: model,
        model_resolved: modelResolved,
        reasoning_effort: reasoningEffort,
        sandbox: 'read-only',
        rubric: RUBRIC_FILES[protocol],
        rubric_sha256: manifest.rubric_sha256,
        diff_sha256: manifest.diff_sha256,
        target_kind: manifest.target_kind,
        target_requested: manifest.target_requested,
        target_resolved: manifest.target_resolved,
        scope: manifest.scope,
        untracked_included: manifest.untracked_included,
        unreviewable_paths: manifest.unreviewable_paths,
        [protocol === 'v2' ? 'unanchored_candidates' : 'unanchored_issues']: unanchoredRefs,
        unchecked_paths: unchecked,
        review_depth: depth,
        state_digest: digestAfter,
        reviewer_verdict: parsed.verdict,
        final_verdict: finalVerdict,
      },
    }, null, 2));

    if (args.keep) console.error(`[kept] artifacts retained at ${bundle}`);
    cleanup();
  } catch (err) {
    if (RETRYABLE_CODES.has(err.code)) {
      console.error(`[kept] bundle retained for a retry with run --bundle ${bundle}`);
    } else {
      if (args.keep) console.error(`[kept] artifacts retained at ${bundle}`);
      cleanup();
    }
    die(err.code ?? 'run_failed', err.message);
  }
}

// ---------------------------------------------------------------- main

const [, , cmd, ...rest] = process.argv;
const args = parseArgs(rest);
if (cmd === 'prepare') cmdPrepare(args);
else if (cmd === 'run') await cmdRun(args);
else if (cmd === 'discard') {
  if (!args.bundle) die('no_bundle', 'discard requires --bundle <dir>');
  if (!isBundle(args.bundle)) die('not_a_bundle', `${args.bundle} was not made by prepare; refusing to delete it`);
  rmSync(args.bundle, { recursive: true, force: true });
} else {
  die('usage', 'usage: run-code-review.mjs prepare|run|discard [flags]');
}
