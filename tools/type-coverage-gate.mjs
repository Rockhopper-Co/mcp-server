#!/usr/bin/env node
/**
 * `npm run lint:type-coverage` — ENG-10145, plan 131 (static quality gates) SP05, DESIGN D1. backend's
 * tools/type-coverage-gate.mjs (ENG-10142) is the model, copied from addin's copy (ENG-10144) with this
 * header, the program and the NOTE lines changed; the output lines are the same. `npm run lint`
 * (tools/lint-gate.mjs) runs it.
 *
 * Program: tsconfig.json, named with `-p`. It is the program package.json `typecheck` reads: `tsc --noEmit`
 * with no `-p`, run from the repo root by .github/workflows/pr-build-lint.yml `build-lint` and
 * epic-branch.yml `verify`.
 *
 * Counts the `any`s in tsconfig.json's program with `type-coverage --strict` and holds that COUNT exactly
 * at tools/type-coverage-baseline.json (`{"anys": N}`), failing in both directions:
 *   - more: NEW, with every `any` in a file this pull request changed printed as a candidate;
 *   - fewer: STALE, so the count comes down in the same commit and the gain cannot be spent later (the
 *     under-budget failure frontend's lint-ratchet.mjs uses).
 * A count, not the percentage (ENG-10142 review finding F3): type-coverage floors its percentage to
 * hundredths (dist/index.js `Math.floor(10000 * correct / total) / 100`), so about total/10,000 new anys
 * passed under a percentage floor, and new typed code moved it without any `any` changing.
 *
 * No baseline file: writes `{"anys": N}` to tools/type-coverage-baseline.seed.json for the workflow to
 * upload as the `plan131-seeds` artifact, and fails with VERDICT=NO_BASELINE; it is committed as
 * tools/type-coverage-baseline.json. Seeded in CI, never on a laptop. Also fails (F1, tools/quality-gates/
 * base.mjs) on a count raised over the base branch's copy, and on deleting the file while the base holds
 * one; and (F4) on a type-coverage ignore comment or a `typeCoverage` key in package.json.
 *
 * Flags, read off type-coverage 2.31.2 (node_modules/type-coverage/dist/index.js): `--detail` lists every
 * `any` with its file and line, so a rise can be traced; it is followed by another flag, because minimist
 * parses `--detail false` as the truthy STRING "false". `--json-output`: the verdict comes from the tool's
 * own numbers. type-coverage-core can print `warning: unhandled node kind` to stdout before the JSON
 * (dist/checker.js:664), so the JSON is read from its last line that is exactly `{`, and the lines before
 * it print as WARN.
 *
 * Output: NOTE, IGNORE, RAISED, NEW, ANY, STALE and WARN lines, then one TYPE_COVERAGE line with
 * VERDICT=PASS|FAIL|NO_BASELINE. Exit 0 on PASS, else 1.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { absentNote, changesSince, noBaseNote, readAtBase } from './quality-gates/base.mjs';
import { lastJson } from './quality-gates/last-json.mjs';
import { scanFiles, typeCoverageHits } from './quality-gates/refusals.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PROJECT = 'tsconfig.json';
const BASELINE = 'tools/type-coverage-baseline.json';
const SEED = 'tools/type-coverage-baseline.seed.json';
// A literal specifier, so knip sees the `type-coverage` dependency used (knip 6.50.0
// dist/typescript/visitors/calls.js reads `import.meta.resolve`); the package has no `exports` map.
const BIN = fileURLToPath(import.meta.resolve('type-coverage/bin/type-coverage'));
// backend's heap; the whole program is type-checked, as `typecheck`'s `tsc` does.
const HEAP = '--max-old-space-size=6144';

console.log(
  'NOTE the count is of identifiers whose type is `any` (--strict also counts any in type arguments and in ' +
    'assertions). It is a count, not a list: removing one `any` and adding another passes. ' +
    '@typescript-eslint/no-explicit-any is `error` outside src/__tests__/ and off inside it (eslint.config.js), so ' +
    'this count is the only one of the explicit anys in specs. ' +
    `Program: ${PROJECT}, the one package.json \`typecheck\` (tsc --noEmit) reads: its include is src/**/*, specs ` +
    'included; scripts/ and tools/ are not in it.',
);
console.log(
  `NOTE not refused, so an \`any\` they drop still passes: a file taken out of ${PROJECT}'s program; this gate's ` +
    'own command-line flags.',
);

const toPosix = (path) => path.split(sep).join('/');

function measure() {
  const outPath = join(mkdtempSync(join(tmpdir(), 'type-coverage-')), 'type-coverage.json');
  const out = openSync(outPath, 'w');
  const result = spawnSync(process.execPath, [HEAP, BIN, '-p', PROJECT, '--strict', '--detail', '--json-output'], {
    cwd: ROOT,
    stdio: ['ignore', out, 'inherit'],
  });
  closeSync(out);
  if (result.error) throw result.error;
  const raw = readFileSync(outPath, 'utf8');
  console.log(`type-coverage exited ${result.status} and wrote ${raw.length} byte(s).`);
  const { json: report, before } = lastJson(raw, 'type-coverage');
  for (const warning of before) console.log(`WARN ${warning}`);
  if (result.status !== 0 || report.error) throw new Error(`type-coverage failed (exit ${result.status}): ${report.error ?? 'no error text'}`);
  if (!(report.totalCount > 0) || !Number.isInteger(report.correctCount)) {
    throw new Error(`type-coverage measured nothing: ${JSON.stringify(report).slice(0, 500)}`);
  }
  return { ...report, anys: report.totalCount - report.correctCount };
}

function readAnys(text, where) {
  const parsed = JSON.parse(text);
  if (!Number.isInteger(parsed?.anys) || parsed.anys < 0) throw new Error(`${where} must be {"anys": <count>}`);
  return parsed.anys;
}

/** IGNORE lines for type-coverage's own suppressions; returns how many. */
function refuseIgnores() {
  const tracked = execFileSync('git', ['ls-files', '-z', '--', '*.ts', '*.tsx', '*.mts', '*.cts'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\0')
    .filter((file) => file && existsSync(join(ROOT, file)));
  const lines = scanFiles(tracked, typeCoverageHits, (file) => readFileSync(join(ROOT, file), 'utf8'));
  if (Object.hasOwn(JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')), 'typeCoverage')) {
    lines.push('IGNORE package.json.typeCoverage (type-coverage reads options such as ignoreFiles from it)');
  }
  for (const line of lines) console.log(line);
  console.log(`NOTE refusals read package.json and ${tracked.length} tracked TypeScript file(s).`);
  return lines.length;
}

function line(fields, final, reasons) {
  const text = Object.entries(fields)
    .map(([k, v]) => `${k}=${v}`)
    .join(' ');
  console.log(`TYPE_COVERAGE ${text} VERDICT=${final}${reasons.length ? ` reason=${reasons.join(',')}` : ''}`);
  return final === 'PASS' ? 0 : 1;
}

function run() {
  const reasons = [];
  const base = readAtBase(BASELINE, { cwd: ROOT });
  if (base.state === 'no-base') console.log(noBaseNote(BASELINE, base));
  if (base.state === 'absent') console.log(absentNote(BASELINE, base));
  if (refuseIgnores()) reasons.push('ignore');
  const r = measure();
  const fields = { project: PROJECT, anys: r.anys, total: r.totalCount, percent: r.percentString };
  if (!existsSync(join(ROOT, BASELINE))) {
    if (base.state === 'present') {
      console.log(`ERROR ${base.ref} holds ${BASELINE} and this branch deleted it. Restore it: a baseline is never re-seeded.`);
      return line({ ...fields, baseline: 'none' }, 'FAIL', [...reasons, 'baseline-deleted']);
    }
    writeFileSync(join(ROOT, SEED), `${JSON.stringify({ anys: r.anys }, null, 2)}\n`);
    console.log(`SEED no ${BASELINE}. Measured ${r.anys} any(s) in ${r.totalCount} identifiers; wrote ${SEED}: upload it as an artifact, then commit it as ${BASELINE}.`);
    return line({ ...fields, baseline: 'none' }, reasons.length ? 'FAIL' : 'NO_BASELINE', reasons);
  }
  const baseline = readAnys(readFileSync(join(ROOT, BASELINE), 'utf8'), BASELINE);
  let changed = null;
  if (base.state === 'present') {
    const was = readAnys(base.text, `${base.ref}:${BASELINE}`);
    if (baseline > was) {
      console.log(`RAISED rule=any base=${was} head=${baseline}: ${BASELINE} never takes a count above ${base.ref}'s`);
      reasons.push('raised');
    }
  }
  if (base.state !== 'no-base') changed = changesSince(base.commit, { cwd: ROOT }).changed;
  if (r.anys > baseline) {
    console.log(`NEW rule=any count=+${r.anys - baseline} (measured ${r.anys}, baseline ${baseline}). Type the new code; never raise ${BASELINE}.`);
    const candidates = (r.details ?? []).filter((d) => changed?.has(toPosix(relative(ROOT, d.filePath))));
    for (const d of candidates) {
      const text = String(d.text).replace(/\s+/g, ' ').slice(0, 120);
      console.log(`ANY file=${toPosix(relative(ROOT, d.filePath))}:${d.line + 1}:${d.character + 1} text=${text}`);
    }
    console.log(
      changed
        ? `  ${candidates.length} any(s) sit in files this pull request changed (listed above); the new one is among them unless it came from a type change elsewhere.`
        : '  No base branch in this run, so the anys cannot be narrowed to changed files.',
    );
    reasons.push('new');
  } else if (r.anys < baseline) {
    console.log(`STALE rule=any baseline=${baseline} measured=${r.anys}: set "anys": ${r.anys} in ${BASELINE} in this commit, so the gain cannot be spent later.`);
    reasons.push('stale');
  }
  return line({ ...fields, baseline }, reasons.length ? 'FAIL' : 'PASS', reasons);
}

let code;
try {
  code = run();
} catch (error) {
  console.log(`ERROR ${error.message}`);
  code = line({}, 'FAIL', ['gate-error']);
}
process.exitCode = code;
