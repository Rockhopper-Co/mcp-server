#!/usr/bin/env node
/**
 * `npm run lint:workflows` — workflow lint, VERSION=1. ENG-10146, plan 131 (static quality gates) SP06,
 * DESIGN D1 and D2, rulings Q1 and Q2.
 *
 * VENDORED unchanged (with tools.mjs) into backend, frontend, addin, admin, identity, mcp-gateway and
 * mcp-server; backend's copy is canonical. It needs those repositories' tools/findings-baseline/ and
 * tools/quality-gates/base.mjs, which are vendored the same way. Node built-ins only.
 *
 * Runs actionlint and zizmor over this repository's GitHub workflows, at the pinned releases tools.mjs
 * downloads and checks by sha256, and hands each tool's JSON to tools/findings-baseline/check.mjs. That
 * fails on a NEW finding and on a STALE baseline entry, identified by rule, file and anchor, never a line.
 * Baselines: tools/findings-baseline/actionlint.json and tools/findings-baseline/zizmor.json. With none
 * committed, check.mjs writes findings-baseline-<tool>.json beside it and prints VERDICT=NO_BASELINE; the
 * workflow uploads both as the `plan131-seeds` artifact and the builder commits them under the baseline names.
 *
 * Invocations, as each adapter's header requires:
 *   actionlint -config-file .github/actionlint.yaml -shellcheck <pinned> -pyflakes= -format '{{json .}}'
 *     exit 0 clean, 1 findings; anything else is the tool failing.
 *   zizmor --offline --no-exit-codes --no-ignores --no-config --format json .
 *     --offline: no token and no network, so the online audits (known-vulnerable-actions, impostor-commit,
 *     ref-confusion, stale-action-refs and the like) do not run. --no-exit-codes: exit 0 with findings,
 *     so any non-zero exit is the tool failing.
 * check.mjs runs with --refuse-ignores over every workflow, composite action and dependabot file, plus the
 * actionlint config: an inline ignore marker or a zizmor config key that drops findings fails the gate.
 *
 * Two checks around check.mjs, as tools/knip-gate.mjs does (DESIGN D1, SP02 review finding F1): against
 * the merge base with the base branch (tools/quality-gates/base.mjs), an entry the pull request added to a
 * baseline prints RAISED and fails, and deleting a baseline the base holds fails.
 *
 * Output: TOOL lines (version, sha256, binary), each tool's exit line, check.mjs's lines (its FINDINGS line
 * among them), RAISED lines, then one WORKFLOW_LINT line with VERDICT=PASS|FAIL|NO_BASELINE. Exit 0 on PASS.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { absentNote, addedOverBase, changesSince, noBaseNote, readAtBase } from '../quality-gates/base.mjs';
import { ensureTools } from './tools.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CHECK = join(ROOT, 'tools', 'findings-baseline', 'check.mjs');
const CONFIG = '.github/actionlint.yaml';
const baselineOf = (tool) => `tools/findings-baseline/${tool}.json`;

console.log(
  'NOTE not refused, so a finding they drop still passes: this gate\'s own command-line flags, among them ' +
    '`-pyflakes=` (a `shell: python` step\'s script is not checked) and zizmor\'s --offline (its online audits do not run).',
);

/** Every file zizmor or actionlint reads under .github, as literal paths, so no glob can match nothing. */
function workflowFiles() {
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (/\.ya?ml$/.test(entry.name)) found.push(path);
    }
  };
  if (existsSync(join(ROOT, '.github'))) walk('.github');
  return found.sort();
}

/** Runs one tool into a JSON file; returns its path, or null when the tool failed rather than reported. */
function runTool(name, bin, args, okExits) {
  const out = join(mkdtempSync(join(tmpdir(), `workflow-lint-${name}-`)), `${name}.json`);
  const run = spawnSync(bin, args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  writeFileSync(out, run.stdout ?? '');
  if (run.stderr) process.stdout.write(run.stderr);
  const bytes = Buffer.byteLength(run.stdout ?? '');
  console.log(`${name.toUpperCase()} exit=${run.status} output=${out} bytes=${bytes}`);
  if (run.error || !okExits.includes(run.status) || bytes === 0) {
    console.log(
      `ERROR ${name} did not run to completion (${run.error?.message ?? `exit ${run.status}`}, ${bytes} byte(s) of JSON); ` +
        `exit ${okExits.join(' or ')} is a report, anything else is the tool failing, not a finding.`,
    );
    return null;
  }
  return out;
}

/** check.mjs's verdict for one tool's findings file: PASS, FAIL or NO_BASELINE. */
function check(tool, findings, refuse) {
  const run = spawnSync(
    process.execPath,
    [CHECK, tool, findings, '--baseline', baselineOf(tool), '--refuse-ignores', ...refuse],
    { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 256 * 1024 * 1024 },
  );
  process.stdout.write(run.stdout ?? '');
  const found = (run.stdout ?? '').match(/^FINDINGS .* VERDICT=(PASS|FAIL|NO_BASELINE)/m);
  if (!found || (found[1] === 'PASS') !== (run.status === 0)) {
    console.log(`ERROR check.mjs exited ${run.status} and printed ${found ? `VERDICT=${found[1]}` : 'no FINDINGS line'}.`);
    return 'FAIL';
  }
  return found[1];
}

/** Reasons this tool's baseline loosened against the base branch; prints RAISED and ERROR lines. */
function loosened(tool) {
  const path = baselineOf(tool);
  const base = readAtBase(path, { cwd: ROOT });
  if (base.state === 'no-base') console.log(noBaseNote(path, base));
  if (base.state === 'absent') console.log(absentNote(path, base));
  if (base.state !== 'present') return [];
  if (!existsSync(join(ROOT, path))) {
    console.log(`ERROR ${base.ref} holds ${path} and this branch deleted it. Restore it: a baseline is never re-seeded.`);
    return ['baseline-deleted'];
  }
  const entries = (text, where) => {
    const parsed = JSON.parse(text);
    if (parsed?.tool !== tool || !Array.isArray(parsed.findings)) throw new Error(`${where} is not a ${tool} baseline`);
    return parsed.findings;
  };
  const head = entries(readFileSync(join(ROOT, path), 'utf8'), path);
  const renames = changesSince(base.commit, { cwd: ROOT }).renames;
  const added = addedOverBase(head, entries(base.text, `${base.ref}:${path}`), renames);
  for (const f of added) {
    console.log(`RAISED rule=${f.rule} file=${f.file} anchor=${f.anchor}: ${path} never takes an entry ${base.ref}'s copy lacks`);
  }
  return added.length ? ['raised'] : [];
}

async function run() {
  const reasons = [];
  const tools = await ensureTools();
  if (!existsSync(join(ROOT, CONFIG))) {
    console.log(`ERROR ${CONFIG} is missing; it declares the self-hosted runner label actionlint must accept.`);
    reasons.push('no-config');
  }
  const refuse = workflowFiles();
  console.log(`NOTE ${refuse.length} file(s) under .github are linted and read for ignore markers.`);
  const runs = {
    actionlint: () =>
      runTool(
        'actionlint',
        tools.actionlint,
        ['-config-file', CONFIG, '-shellcheck', tools.shellcheck, '-pyflakes=', '-format', '{{json .}}'],
        [0, 1],
      ),
    zizmor: () =>
      runTool('zizmor', tools.zizmor, ['--offline', '--no-exit-codes', '--no-ignores', '--no-config', '--format', 'json', '.'], [0]),
  };
  const verdicts = {};
  for (const [tool, start] of Object.entries(runs)) {
    const findings = start();
    verdicts[tool] = findings ? check(tool, findings, refuse) : 'FAIL';
    if (verdicts[tool] === 'FAIL') reasons.push(`${tool}-findings`);
    reasons.push(...loosened(tool));
  }
  const pending = Object.values(verdicts).includes('NO_BASELINE');
  const final = reasons.length ? 'FAIL' : pending ? 'NO_BASELINE' : 'PASS';
  console.log(
    `WORKFLOW_LINT actionlint=${verdicts.actionlint} zizmor=${verdicts.zizmor} VERDICT=${final}` +
      (reasons.length ? ` reason=${reasons.join(',')}` : ''),
  );
  return final === 'PASS' ? 0 : 1;
}

try {
  process.exitCode = await run();
} catch (error) {
  console.log(`ERROR ${error.message}`);
  console.log('WORKFLOW_LINT VERDICT=FAIL reason=gate-error');
  process.exitCode = 1;
}
