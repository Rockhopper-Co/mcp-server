#!/usr/bin/env node
/**
 * `npm run lint:knip` — ENG-10145, plan 131 (static quality gates) SP05, DESIGN D1 and D4. backend's
 * tools/knip-gate.mjs (ENG-10142) is the model, copied from addin's copy (ENG-10144) with this header and the
 * NOTE line changed; the output lines are the same. `npm run lint` (tools/lint-gate.mjs) runs it.
 *
 * knip.json here is a single-package config with a top-level `entry`, as backend's is.
 *
 * Runs knip with the JSON reporter into a file, then hands the file to tools/findings-baseline/check.mjs,
 * whose NEW and STALE lines name each finding by rule, file and anchor. Entry points are in knip.json, each
 * with the place it was read from.
 *
 * Knip runs with `--no-exit-code`, so a finding never makes it exit non-zero; any non-zero exit is the tool
 * failing (exit 2: a config load error or a crash, node_modules/knip/dist/run-cli.js). That, a missing or
 * empty output file, or check.mjs failing fails this gate. check.mjs also refuses a file holding no
 * `issues` array, and fails a run that reports nothing against a non-empty baseline.
 *
 * Two checks around check.mjs (ENG-10142 review findings F1 and F4):
 * - against the base branch (tools/quality-gates/base.mjs): an entry the pull request added to the
 *   baseline over the base's copy prints RAISED and fails, and so does deleting the baseline while the base
 *   holds one;
 * - suppressions knip honours (tools/quality-gates/refusals.mjs): a knip.json key that drops findings, a
 *   top-level `knip` key in package.json, another knip config file, and the JSDoc tags knip hides by
 *   default, each printed as IGNORE.
 *
 * Output: NOTE and IGNORE lines, knip's own messages, one KNIP line, check.mjs's lines (its FINDINGS line
 * among them), RAISED lines, then one KNIP_GATE line with VERDICT=PASS|FAIL|NO_BASELINE. Exit 0 on PASS.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { absentNote, addedOverBase, changesSince, noBaseNote, readAtBase } from './quality-gates/base.mjs';
import { knipConfigHits, knipTagHits, parseJsonc, scanFiles } from './quality-gates/refusals.mjs';
import { saveFindings } from './reviewdog/save.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const KNIP_BIN = join(ROOT, 'node_modules', 'knip', 'bin', 'knip.js');
const CHECK = join(ROOT, 'tools', 'findings-baseline', 'check.mjs');
const BASELINE = 'tools/findings-baseline/knip.json';
// knip 6.50.0 dist/constants.js KNIP_CONFIG_LOCATIONS: knip.json is read first; the rest are refused so a
// deleted knip.json cannot hand the config to one of them.
const OTHER_CONFIGS = ['knip.jsonc', '.knip.json', '.knip.jsonc', 'knip.ts', 'knip.js', 'knip.config.ts', 'knip.config.js'];
const CODE = /\.(?:c|m)?[jt]sx?$/;

console.log(
  'NOTE not refused, so a finding they drop still passes: a file named as an entry in knip.json, or matched by ' +
    "a plugin's own entry pattern (its unused exports are not reported); a plugin turned off or " +
    "reconfigured there; knip.json `paths`; this gate's own command-line flags.",
);

const read = (file) => readFileSync(join(ROOT, file), 'utf8');

/** IGNORE lines for every knip suppression in the tree; returns how many. */
function refuseIgnores() {
  const lines = knipConfigHits(parseJsonc(read('knip.json'))).map((hit) => `IGNORE ${hit}`);
  if (Object.hasOwn(JSON.parse(read('package.json')), 'knip')) lines.push('IGNORE package.json.knip (knip merges it under knip.json)');
  for (const file of OTHER_CONFIGS.filter((f) => existsSync(join(ROOT, f)))) lines.push(`IGNORE ${file} is a knip config file`);
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\0')
    .filter((file) => CODE.test(file) && existsSync(join(ROOT, file)));
  lines.push(...scanFiles(tracked, knipTagHits, read));
  for (const line of lines) console.log(line);
  console.log(`NOTE refusals read knip.json, package.json and ${tracked.length} tracked code file(s).`);
  if (lines.length) console.log('  Remove the suppression(s): an existing finding belongs in the baseline, a new one gets fixed.');
  return lines.length;
}

/** check.mjs's verdict (PASS, FAIL or NO_BASELINE), or FAIL when knip did not run. */
function findings() {
  const out = join(mkdtempSync(join(tmpdir(), 'knip-')), 'knip-findings.json');
  const knip = spawnSync(process.execPath, [KNIP_BIN, '--reporter', 'json', '--output-file', out, '--no-exit-code', '--no-progress'], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  const bytes = existsSync(out) ? statSync(out).size : 0;
  console.log(`KNIP exit=${knip.status} output=${out} bytes=${bytes}`);
  if (bytes > 0) saveFindings('knip.json', readFileSync(out, 'utf8'));
  if (knip.error || knip.status !== 0 || bytes === 0) {
    console.log(
      `ERROR knip did not run to completion (${knip.error?.message ?? `exit ${knip.status}`}, ${bytes} byte(s) of JSON). ` +
        'With --no-exit-code a finding never exits non-zero, so this is the tool failing, not a finding.',
    );
    return 'FAIL';
  }
  const check = spawnSync(process.execPath, [CHECK, 'knip', out, '--baseline', BASELINE], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    maxBuffer: 256 * 1024 * 1024,
  });
  process.stdout.write(check.stdout ?? '');
  const found = (check.stdout ?? '').match(/^FINDINGS .* VERDICT=(PASS|FAIL|NO_BASELINE)/m);
  if (!found || (found[1] === 'PASS') !== (check.status === 0)) {
    console.log(`ERROR check.mjs exited ${check.status} and printed ${found ? `VERDICT=${found[1]}` : 'no FINDINGS line'}.`);
    return 'FAIL';
  }
  return found[1];
}

/** RAISED lines for baseline entries added over the base's copy; returns how many. */
function raisedOverBase(base) {
  const entries = (text, where) => {
    const parsed = JSON.parse(text);
    if (parsed?.tool !== 'knip' || !Array.isArray(parsed.findings)) throw new Error(`${where} is not a knip baseline`);
    return parsed.findings;
  };
  const head = entries(read(BASELINE), BASELINE);
  const added = addedOverBase(head, entries(base.text, `${base.ref}:${BASELINE}`), changesSince(base.commit, { cwd: ROOT }).renames);
  for (const f of added) {
    console.log(`RAISED rule=${f.rule} file=${f.file} anchor=${f.anchor}: ${BASELINE} never takes an entry ${base.ref}'s copy lacks`);
  }
  return added.length;
}

function run() {
  const reasons = [];
  const base = readAtBase(BASELINE, { cwd: ROOT });
  if (base.state === 'no-base') console.log(noBaseNote(BASELINE, base));
  if (base.state === 'absent') console.log(absentNote(BASELINE, base));
  const ignores = refuseIgnores();
  if (ignores) reasons.push('ignore');
  const hasBaseline = existsSync(join(ROOT, BASELINE));
  if (!hasBaseline && base.state === 'present') {
    console.log(`ERROR ${base.ref} holds ${BASELINE} and this branch deleted it. Restore it: a baseline is never re-seeded.`);
    reasons.push('baseline-deleted');
  }
  const verdict = findings();
  if (verdict === 'FAIL') reasons.push('findings');
  const raised = hasBaseline && base.state === 'present' ? raisedOverBase(base) : 0;
  if (raised) reasons.push('raised');
  const final = reasons.length ? 'FAIL' : verdict;
  console.log(`KNIP_GATE findings=${verdict} raised=${raised} ignores=${ignores} VERDICT=${final}${reasons.length ? ` reason=${reasons.join(',')}` : ''}`);
  return final === 'PASS' ? 0 : 1;
}

try {
  process.exitCode = run();
} catch (error) {
  console.log(`ERROR ${error.message}`);
  console.log('KNIP_GATE VERDICT=FAIL reason=gate-error');
  process.exitCode = 1;
}
