#!/usr/bin/env node
/**
 * `npm run lint:ast-grep` — the ast-grep rule pack. ENG-10150, plan 131 (static quality gates) SP10,
 * DESIGN D3; backend's tools/ast-grep/gate.mjs (ENG-10149) is the model, with only no-comment-only-catch.
 *
 *
 * 1. Refuses config that drops findings unseen (gate-lib.mjs): any sgconfig.yml key but ruleDirs and
 *    testConfigs; a rule file with `ignores:`, `files:`, a severity but `error`, or an id unlike its name;
 *    a rule with no `<id>-test.yml` fixture; a malformed tools/ast-grep/allowlist.json.
 * 2. `ast-grep test --skip-snapshot-tests`: every rule's valid and invalid fixtures, one test file a rule.
 * 3. `ast-grep scan --json=stream --inspect summary` over src/**\/*.ts without specs and tests (ESLint's
 *    scope), passed as the explicit list of git-tracked and untracked-unignored files: a directory scan
 *    of src read one file more than git lists in CI (7518 against 7517). A clean report does
 *    not prove a file was read, so the summary's scannedFileCount must equal that list's length, with none
 *    skipped, and every rule must be effective.
 * 4. Drops the allowlisted findings; an allowlist entry that drops nothing fails as ALLOW_STALE.
 * 5. Hands the rest to tools/findings-baseline/check.mjs against tools/findings-baseline/ast-grep.json,
 *    refusing `ast-grep-ignore` markers in src. With no baseline committed it prints NO_BASELINE, writes
 *    findings-baseline-ast-grep.json beside it (uploaded as the `plan131-seeds` artifact) and lists every
 *    finding as a FOUND line. Against the merge base, an entry the pull request added prints RAISED and fails.
 *
 * Output: TOOL, TEST, INPUTS, RULE, ALLOW and check.mjs's lines, then one AST_GREP line with
 * VERDICT=PASS|FAIL|NO_BASELINE and every reason. Exit 0 on PASS only.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { absentNote, addedOverBase, changesSince, noBaseNote, readAtBase } from '../quality-gates/base.mjs';
import { ensureAstGrep, removeAstGrep } from './binary.mjs';
import * as lib from './gate-lib.mjs';
import { saveFindings } from '../reviewdog/save.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const RULE_DIR = 'tools/ast-grep/rules';
const TEST_DIR = 'tools/ast-grep/rule-tests';
const ALLOWLIST = 'tools/ast-grep/allowlist.json';
const BASELINE = 'tools/findings-baseline/ast-grep.json';
const CHECK = join(ROOT, 'tools', 'findings-baseline', 'check.mjs');
const SCAN_GLOBS = ['--globs', '**/*.ts', '--globs', '!**/*.spec.ts', '--globs', '!**/*.test.ts'];
const RUN = { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 10 * 60 * 1000 };
const read = (path) => readFileSync(join(ROOT, path), 'utf8');

console.log(
  'NOTE what a PASS does not answer: whether any other kind of swallowed error exists, anything in .tsx files ' +
    '(the rule is language TypeScript, which ast-grep does not apply to .tsx), or anything outside src/.',
);

/** Rule ids from the rule directory, and every config problem found. */
function configCheck() {
  const problems = lib.sgconfigProblems(read('sgconfig.yml'));
  const ids = readdirSync(join(ROOT, RULE_DIR))
    .filter((name) => name.endsWith('.yml'))
    .map((name) => name.slice(0, -'.yml'.length))
    .sort();
  if (ids.length === 0) problems.push(`${RULE_DIR} holds no rule`);
  for (const id of ids) {
    problems.push(...lib.ruleProblems(read(`${RULE_DIR}/${id}.yml`), id));
    if (!existsSync(join(ROOT, TEST_DIR, `${id}-test.yml`))) problems.push(`rule ${id} has no ${TEST_DIR}/${id}-test.yml`);
  }
  const allowlist = JSON.parse(read(ALLOWLIST));
  problems.push(...lib.allowlistProblems(allowlist, new Set(ids)));
  for (const problem of problems) console.log(`ERROR config: ${problem}`);
  return { ids, entries: allowlist.entries ?? [], reasons: problems.length ? ['config'] : [] };
}

/** Runs the fixtures; [] when every rule's test file ran and none failed. */
function fixtures(bin, ruleCount) {
  const run = spawnSync(bin, ['test', '-c', 'sgconfig.yml', '--skip-snapshot-tests'], RUN);
  const out = `${run.stdout ?? ''}${run.stderr ?? ''}`;
  process.stdout.write(out);
  const t = lib.parseTestRun(out);
  console.log(`TEST exit=${run.status} running=${t.running} passed=${t.passed} failed=${t.failed} rules=${ruleCount}`);
  if (run.status === 0 && t.running === ruleCount && t.failed === 0 && t.passed === ruleCount) return [];
  console.log(`ERROR ast-grep test did not run ${ruleCount} rule test file(s) with every case passing.`);
  return ['fixtures'];
}

/** The scan's files, by git, that ast-grep must report it read. */
function expectedFiles() {
  const run = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', 'src'], RUN);
  if (run.status !== 0) throw new Error(`git ls-files exited ${run.status}: ${run.stderr}`);
  return [...new Set(run.stdout.split('\0').filter(lib.scanned))].filter((f) => existsSync(join(ROOT, f)));
}

/** Runs the scan; { findings, reasons }. */
function scan(bin, ruleCount) {
  const files = expectedFiles();
  const args = ['scan', '-c', 'sgconfig.yml', '--json=stream', '--inspect', 'summary', ...SCAN_GLOBS, ...files];
  const run = spawnSync(bin, args, RUN);
  saveFindings('ast-grep.jsonl', run.stdout ?? '');
  const lines = (run.stdout ?? '').split('\n').filter((line) => line.trim());
  console.log(`SCAN exit=${run.status}${run.signal ? ` signal=${run.signal}` : ''} findings=${lines.length}`);
  const reasons = [];
  if (run.error || ![0, 1].includes(run.status)) {
    process.stdout.write(run.stderr ?? '');
    console.log(`ERROR ast-grep scan failed (${run.error?.message ?? `exit ${run.status}`}); exit 0 or 1 is a report.`);
    return { findings: [], reasons: ['scan-failed'] };
  }
  const summary = lib.parseSummary(run.stderr ?? '');
  const expected = files.length;
  console.log(
    `INPUTS scanned=${summary.files?.scanned} skipped=${summary.files?.skipped} expected=${expected} ` +
      `rules_effective=${summary.rules?.effective} rules_skipped=${summary.rules?.skipped} rules=${ruleCount}`,
  );
  if (!summary.files || summary.files.scanned !== expected || summary.files.skipped !== 0) {
    console.log(`ERROR ast-grep did not read exactly the ${expected} src .ts file(s) git lists, with none skipped.`);
    reasons.push('inputs');
  }
  if (!summary.rules || summary.rules.effective !== ruleCount || summary.rules.skipped !== 0) {
    console.log(`ERROR ast-grep did not apply exactly the ${ruleCount} rule(s) in ${RULE_DIR}.`);
    reasons.push('rules');
  }
  return { findings: lines.map((line) => JSON.parse(line)), reasons };
}

/** Applies the allowlist; prints RULE and ALLOW lines; { kept, reasons }. */
function allow(findings, entries, ids) {
  const { kept, dropped, stale } = lib.applyAllowlist(findings, entries);
  for (const id of ids) {
    const all = findings.filter((f) => f.ruleId === id).length;
    console.log(`RULE id=${id} findings=${all} allowlisted=${all - kept.filter((f) => f.ruleId === id).length}`);
  }
  entries.forEach((e, i) => console.log(`ALLOW rule=${e.rule} file=${e.file} match=${e.match ?? '*'} dropped=${dropped[i]}`));
  for (const e of stale) console.log(`ALLOW_STALE rule=${e.rule} file=${e.file} match=${e.match ?? '*'}: it matches no finding; delete it`);
  return { kept, reasons: stale.length ? ['allow-stale'] : [] };
}

/** check.mjs's verdict and reason for the kept findings. */
function check(kept) {
  const file = join(mkdtempSync(join(tmpdir(), 'ast-grep-gate-')), 'ast-grep.jsonl');
  writeFileSync(file, kept.map((f) => JSON.stringify(f)).join('\n'));
  const args = [CHECK, 'ast-grep', file, '--baseline', BASELINE, '--refuse-ignores', 'src/**/*.ts'];
  const run = spawnSync(process.execPath, args, { ...RUN, stdio: ['ignore', 'pipe', 'inherit'] });
  process.stdout.write(run.stdout ?? '');
  const found = (run.stdout ?? '').match(/^FINDINGS .* VERDICT=(PASS|FAIL|NO_BASELINE)(?: reason=(\S+))?/m);
  if (!found || (found[1] === 'PASS') !== (run.status === 0)) {
    console.log(`ERROR check.mjs exited ${run.status} and printed ${found ? `VERDICT=${found[1]}` : 'no FINDINGS line'}.`);
    return { verdict: 'FAIL', reason: null };
  }
  return { verdict: found[1], reason: found[2] ?? null };
}

/** Reasons the baseline loosened against the base branch; prints RAISED and ERROR lines. */
function loosened() {
  const base = readAtBase(BASELINE, { cwd: ROOT });
  if (base.state === 'no-base') console.log(noBaseNote(BASELINE, base));
  if (base.state === 'absent') console.log(absentNote(BASELINE, base));
  if (base.state !== 'present') return [];
  if (!existsSync(join(ROOT, BASELINE))) {
    console.log(`ERROR ${base.ref} holds ${BASELINE} and this branch deleted it. Restore it: a baseline is never re-seeded.`);
    return ['baseline-deleted'];
  }
  const entries = (text, where) => {
    const parsed = JSON.parse(text);
    if (parsed?.tool !== 'ast-grep' || !Array.isArray(parsed.findings)) throw new Error(`${where} is not an ast-grep baseline`);
    return parsed.findings;
  };
  const head = entries(read(BASELINE), BASELINE);
  const renames = changesSince(base.commit, { cwd: ROOT }).renames;
  const added = addedOverBase(head, entries(base.text, `${base.ref}:${BASELINE}`), renames);
  for (const f of added) console.log(`RAISED rule=${f.rule} file=${f.file} anchor=${f.anchor}: ${BASELINE} only shrinks`);
  return added.length ? ['raised'] : [];
}

async function run() {
  const { ids, entries, reasons } = configCheck();
  const bin = await ensureAstGrep();
  reasons.push(...fixtures(bin, ids.length));
  const scanned = scan(bin, ids.length);
  reasons.push(...scanned.reasons);
  const allowed = allow(scanned.findings, entries, ids);
  reasons.push(...allowed.reasons);
  const checked = check(allowed.kept);
  if (checked.verdict === 'FAIL') reasons.push('findings');
  if (checked.reason) reasons.push(checked.reason);
  if (checked.verdict === 'NO_BASELINE') {
    for (const f of allowed.kept) console.log(`FOUND rule=${f.ruleId} file=${f.file}:${(f.range?.start?.line ?? -1) + 1}`);
  }
  reasons.push(...loosened());
  const final = reasons.length ? 'FAIL' : checked.verdict === 'NO_BASELINE' ? 'NO_BASELINE' : 'PASS';
  console.log(`AST_GREP findings=${checked.verdict} VERDICT=${final}${reasons.length ? ` reason=${reasons.join(',')}` : ''}`);
  return final === 'PASS' ? 0 : 1;
}

try {
  process.exitCode = await run();
} catch (error) {
  console.log(`ERROR ${error.message}`);
  console.log('AST_GREP VERDICT=FAIL reason=gate-error');
  process.exitCode = 1;
} finally {
  removeAstGrep();
}
