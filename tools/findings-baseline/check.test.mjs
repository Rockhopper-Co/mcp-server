// Spec for check.mjs (plan 131 SP01): the baseline comparison, the seed, arguments and
// --refuse-ignores. Adapter identities are in adapters.test.mjs. Run: node --test tools/findings-baseline/
// Every case asserts the VERDICT token and the counts from the FINDINGS line, and names the
// identities involved, never the exit code alone.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import actionlint from './adapters/actionlint.mjs';
import { FIXTURES, cli, fixture, mustReplace, h, run, sameCounts, writeTree } from './spec-helpers.mjs';

const ENV = { rule: 'no-process-env', file: 'src/queue/queue.config.ts', anchor: h('process.env.REDIS_URL') };
const CATCH = {
  rule: 'no-comment-only-catch',
  file: 'src/resources/files/files.service.ts',
  anchor: h('catch (error) {\n      // best effort\n    }'),
};
const match = (f, text, line) =>
  JSON.stringify({ text, file: f.file, ruleId: f.rule, range: { start: { line, column: 2 } }, language: 'TypeScript' });
const smoke = JSON.parse(fixture('ci-smoke/findings.json'));

test('a new finding fails and is named', () => {
  const findings = `[${match(ENV, 'process.env.REDIS_URL', 7)},${match(CATCH, 'catch (error) {\n // best effort\n }', 61)}]`;
  const r = run('ast-grep', findings, [ENV]);
  sameCounts(r.counts, { tool: 'ast-grep', consumed: 2, new: 1, stale: 0, baseline: 1, VERDICT: 'FAIL' });
  assert.match(r.stdout, new RegExp(`^NEW rule=no-comment-only-catch file=${CATCH.file} anchor=${CATCH.anchor}$`, 'm'));
  assert.equal(r.status, 1);
});

test('a stale baseline entry fails and is named', () => {
  const r = run('ast-grep', `[${match(ENV, 'process.env.REDIS_URL', 7)}]`, [ENV, CATCH]);
  sameCounts(r.counts, { tool: 'ast-grep', consumed: 1, new: 0, stale: 1, baseline: 2, VERDICT: 'FAIL' });
  assert.match(r.stdout, new RegExp(`^STALE rule=no-comment-only-catch file=${CATCH.file} anchor=${CATCH.anchor}$`, 'm'));
});

test('empty input against a non-empty baseline fails as a tool that did not run', () => {
  for (const empty of ['', '[]', '\n']) {
    const r = run('ast-grep', empty, [ENV]);
    sameCounts(r.counts, { tool: 'ast-grep', consumed: 0, new: 0, stale: 1, baseline: 1, VERDICT: 'FAIL' });
    assert.match(r.stdout, /^ERROR ast-grep produced no findings while the baseline holds 1/m);
  }
  // Positive control: the same baseline with its finding present passes.
  const ok = run('ast-grep', `[${match(ENV, 'process.env.REDIS_URL', 7)}]`, [ENV]);
  sameCounts(ok.counts, { tool: 'ast-grep', consumed: 1, new: 0, stale: 0, baseline: 1, VERDICT: 'PASS' });
});

test('an empty file is zero findings for ast-grep only; every other tool refuses it, seed path included', () => {
  const clean = run('ast-grep', '', []);
  sameCounts(clean.counts, { tool: 'ast-grep', consumed: 0, new: 0, stale: 0, baseline: 0, VERDICT: 'PASS' });
  const t = run('tflint', '', []);
  sameCounts(t.counts, { tool: 'tflint', consumed: 0, new: 0, stale: 0, baseline: 0, VERDICT: 'FAIL' });
  assert.match(t.stdout, /^ERROR tflint: findings file is empty/m);
  for (const tool of ['knip', 'actionlint', 'zizmor', 'trivy']) {
    const r = run(tool, '\n', []);
    assert.equal(r.counts.VERDICT, 'FAIL', `${tool}: ${r.stdout}`);
    assert.match(r.stdout, new RegExp(`^ERROR ${tool}: findings file is empty`, 'm'));
    const seed = run(tool, '', null);
    assert.equal(seed.counts.VERDICT, 'FAIL', `${tool} seed: ${seed.stdout}`);
    assert.ok(!existsSync(join(dirname(seed.where), `findings-baseline-${tool}.json`)), `${tool}: no seed from an empty file`);
  }
});

test('a line move passes: same findings, new lines and indentation', () => {
  const moved = `[${match(ENV, 'process.env.REDIS_URL', 300)},${match(CATCH, 'catch (error) {\n          // best effort\n        }', 412)}]`;
  const r = run('ast-grep', moved, [ENV, CATCH]);
  sameCounts(r.counts, { tool: 'ast-grep', consumed: 2, new: 0, stale: 0, baseline: 2, VERDICT: 'PASS' });
  assert.equal(r.status, 0);
  // actionlint embeds positions in some messages; they are masked, so a move keeps the anchor.
  const original = JSON.parse(fixture('actionlint.json'));
  const shifted = original.map((e) => ({ ...e, line: e.line + 90 }));
  shifted[1].message = mustReplace(original[1].message, 'line:640,col:5', 'line:730,col:5');
  const a = run('actionlint', JSON.stringify(shifted), actionlint(fixture('actionlint.json')));
  sameCounts(a.counts, { tool: 'actionlint', consumed: 3, new: 0, stale: 0, baseline: 3, VERDICT: 'PASS' });
  assert.match(a.stdout, /^NOTE .*shellcheck and pyflakes findings are keyed by message only/m);
});

test('the NOTE states that identical text in one file is counted, not identified, for tflint, actionlint, ast-grep', () => {
  const limits = {
    'ast-grep': ['', /the same text matched twice in one file is counted, not told apart/],
    tflint: ['{"issues":[],"errors":[]}', /one rule, message and source text in one file \(the same interpolation in two outputs\) are counted/],
    actionlint: ['[]', /keyed by its message and source line, so the same line in two jobs of one file .* is counted too/],
  };
  for (const [tool, [raw, limit]] of Object.entries(limits)) {
    const r = run(tool, raw, []);
    sameCounts(r.counts, { tool, consumed: 0, new: 0, stale: 0, baseline: 0, VERDICT: 'PASS' });
    const note = r.stdout.split('\n').find((line) => line.startsWith(`NOTE identity is ${tool} rule, file and anchor`));
    assert.match(note ?? '', limit, `${tool}: ${r.stdout}`);
  }
});

test('a duplicated identity needs its own baseline entry', () => {
  const twice = `[${match(ENV, 'process.env.REDIS_URL', 7)},${match(ENV, 'process.env.REDIS_URL', 90)}]`;
  const r = run('ast-grep', twice, [ENV]);
  sameCounts(r.counts, { tool: 'ast-grep', consumed: 2, new: 1, stale: 0, baseline: 1, VERDICT: 'FAIL' });
});

test('a missing baseline writes the seed beside it and fails NO_BASELINE; the seed then passes', () => {
  const r = run('ast-grep', JSON.stringify(smoke), null);
  sameCounts(r.counts, { tool: 'ast-grep', consumed: 2, new: 2, stale: 0, baseline: 0, VERDICT: 'NO_BASELINE' });
  assert.equal(r.status, 1);
  const seedPath = join(dirname(r.where), 'findings-baseline-ast-grep.json');
  assert.ok(existsSync(seedPath), `seed expected at ${seedPath}`);
  assert.ok(!existsSync(r.where), 'the script must never write the baseline itself');
  const seed = JSON.parse(readFileSync(seedPath, 'utf8'));
  assert.deepEqual(seed, { tool: 'ast-grep', findings: [CATCH, ENV] });
  const again = run('ast-grep', JSON.stringify(smoke), seed.findings);
  sameCounts(again.counts, { tool: 'ast-grep', consumed: 2, new: 0, stale: 0, baseline: 2, VERDICT: 'PASS' });
});

test('a VERSION 5 baseline naming the anchor `key` is refused by name; the same entry as `anchor` passes', () => {
  const findings = `[${match(ENV, 'process.env.REDIS_URL', 7)}]`;
  const legacy = run('ast-grep', findings, [{ rule: ENV.rule, file: ENV.file, key: ENV.anchor }]);
  sameCounts(legacy.counts, { tool: 'ast-grep', consumed: 0, new: 0, stale: 0, baseline: 0, VERDICT: 'FAIL' });
  assert.match(legacy.stdout, /^ERROR .*without a string rule, file and anchor \(VERSION 5 called the anchor `key`; rename that field/m);
  // Positive control: the same identity under `anchor` passes, so the refusal is about the field name alone.
  sameCounts(run('ast-grep', findings, [ENV]).counts, { tool: 'ast-grep', consumed: 1, new: 0, stale: 0, baseline: 1, VERDICT: 'PASS' });
});

test('unreadable input fails with consumed=0 and says why', () => {
  const missing = run('knip', null, [{ rule: 'exports', file: 'a.ts', anchor: 'x' }]);
  sameCounts(missing.counts, { tool: 'knip', consumed: 0, new: 0, stale: 0, baseline: 1, VERDICT: 'FAIL' });
  assert.match(missing.stdout, /^ERROR .*ENOENT/m);
  const garbage = run('knip', '{"issues":', []);
  sameCounts(garbage.counts, { tool: 'knip', consumed: 0, new: 0, stale: 0, baseline: 0, VERDICT: 'FAIL' });
  assert.match(garbage.stdout, /^ERROR knip: findings file is not JSON/m);
  const wrongShape = run('knip', '[]', []);
  assert.equal(wrongShape.counts.VERDICT, 'FAIL');
  assert.match(wrongShape.stdout, /^ERROR knip \.issues is not an array/m);
});

test('an unknown tool, option or extra argument is a usage error, not a verdict', () => {
  const smokePath = join(FIXTURES, 'ci-smoke/findings.json');
  const cases = [
    ['eslint', 'x.json'],
    ['ast-grep', smokePath, '--baseline=tools/findings-baseline/fixtures/ci-smoke/baseline.json'],
    ['ast-grep', smokePath, 'extra.json'],
    ['ast-grep', smokePath, '--baseline'],
    ['ast-grep', smokePath, '--refuse-ignores'],
    ['ast-grep', smokePath, '--root', 'a', '--root', 'b'],
    ['ast-grep', smokePath, '--verbose'],
  ];
  for (const args of cases) {
    const r = cli(args);
    assert.equal(r.status, 2, `${args.join(' ')}: ${r.stdout}`);
    assert.doesNotMatch(r.stdout, /FINDINGS/);
    assert.match(r.stderr, /usage: check\.mjs/);
  }
  // Positive control: the same pair with the option spelled correctly reaches a verdict.
  const ok = cli(['ast-grep', smokePath, '--baseline', join(FIXTURES, 'ci-smoke/baseline.json')]);
  assert.match(ok.stdout, /VERDICT=PASS$/m);
});

test('the committed ci-smoke pair passes', () => {
  const res = cli(['ast-grep', join(FIXTURES, 'ci-smoke/findings.json'), '--baseline', join(FIXTURES, 'ci-smoke/baseline.json')]);
  assert.match(res.stdout, /^FINDINGS tool=ast-grep consumed=2 new=0 stale=0 baseline=2 VERDICT=PASS$/m);
  assert.equal(res.status, 0);
});

const CLEAN_TREE = {
  'modules/storage/main.tf': 'resource "aws_s3_bucket" "exports" {\n  bucket = "exports"\n}\n',
  '.github/workflows/ci.yml': 'on: push\njobs:\n  build:\n    runs-on: x\n    steps:\n      - run: echo ok\n',
};
const GLOBS = ['--refuse-ignores', '**/*.tf', '.github/workflows/*.yml'];
const refuse = (tree) => run('ast-grep', `[${match(ENV, 'process.env.REDIS_URL', 7)}]`, [ENV], ['--root', writeTree(tree), ...GLOBS]);

test('--refuse-ignores passes a clean tree and says how many files it read', () => {
  const r = refuse(CLEAN_TREE);
  sameCounts(r.counts, { tool: 'ast-grep', consumed: 1, new: 0, stale: 0, baseline: 1, VERDICT: 'PASS' });
  assert.match(r.stdout, /^NOTE --refuse-ignores read 2 file\(s\) from 2 glob\(s\)/m);
});

test('--refuse-ignores fails on each inline ignore comment and names it, though the baseline matches', () => {
  const plants = [
    ['modules/storage/main.tf', '#trivy:ignore:AVD-AWS-0089', 'trivy:ignore'],
    ['modules/storage/main.tf', '# tfsec:ignore:aws-s3-enable-bucket-logging', 'tfsec:ignore'],
    ['.github/workflows/ci.yml', '      # zizmor: ignore[artipacked]', 'zizmor: ignore'],
    // trivy reads key:value sections in any order (pkg/iac/ignore/parse.go:88-126), so these count too.
    ['modules/storage/main.tf', '#trivy:exp:2099-12-31:ignore:AVD-AWS-0089', 'trivy:exp:2099-12-31:ignore'],
    ['modules/storage/main.tf', '# tfsec:ws:prod:ignore:aws-s3-enable-bucket-logging', 'tfsec:ws:prod:ignore'],
  ];
  for (const [file, comment, marker] of plants) {
    const r = refuse({ ...CLEAN_TREE, [file]: `${comment}\n${CLEAN_TREE[file]}` });
    sameCounts(r.counts, { tool: 'ast-grep', consumed: 1, new: 0, stale: 0, baseline: 1, VERDICT: 'FAIL', reason: 'ignore-comment' });
    assert.match(r.stdout, new RegExp(`^IGNORE ${file}:1 ${marker}$`, 'm'));
    assert.equal(r.status, 1);
  }
});

test('--refuse-ignores fails on a .trivyignore file, and on a glob that matches nothing', () => {
  const file = refuse({ ...CLEAN_TREE, '.trivyignore': 'AVD-AWS-0089\n' });
  sameCounts(file.counts, { tool: 'ast-grep', consumed: 1, new: 0, stale: 0, baseline: 1, VERDICT: 'FAIL', reason: 'ignore-comment' });
  assert.match(file.stdout, /^IGNORE \.trivyignore is a \.trivyignore file$/m);
  const yaml = refuse({ ...CLEAN_TREE, 'modules/.trivyignore.yaml': 'misconfigurations: []\n' });
  assert.match(yaml.stdout, /^IGNORE modules\/\.trivyignore\.yaml is a \.trivyignore file$/m);
  const empty = run('ast-grep', `[${match(ENV, 'process.env.REDIS_URL', 7)}]`, [ENV], ['--root', writeTree(CLEAN_TREE), '--refuse-ignores', 'infra/**/*.tf']);
  sameCounts(empty.counts, { tool: 'ast-grep', consumed: 1, new: 0, stale: 0, baseline: 1, VERDICT: 'FAIL', reason: 'ignore-glob-empty' });
  assert.match(empty.stdout, /^ERROR --refuse-ignores infra\/\*\*\/\*\.tf matched no file/m);
});

test('--refuse-ignores reads trivy comments by their sections, not by the word trivy', () => {
  // Control: a comment that names trivy and the word ignore, but holds no ignore section, passes.
  const prose = '# trivy: see https://trivy.dev, we never ignore findings\n';
  const r = refuse({ ...CLEAN_TREE, 'modules/storage/main.tf': `${prose}${CLEAN_TREE['modules/storage/main.tf']}` });
  sameCounts(r.counts, { tool: 'ast-grep', consumed: 1, new: 0, stale: 0, baseline: 1, VERDICT: 'PASS' });
  assert.match(r.stdout, /^NOTE --refuse-ignores read 2 file\(s\)/m);
});

const ZIZMOR_YML = 'rules:\n  artipacked:\n    disable: true\n';
test('--refuse-ignores fails on a zizmor config key that drops findings, named by file, line and key', () => {
  const plants = [
    ['.github/zizmor.yml', ZIZMOR_YML, 3, 'disable'],
    ['zizmor.yaml', 'rules:\n  template-injection:\n    ignore:\n      - ci.yml:6\n', 3, 'ignore'],
    ['.github/zizmor.yaml', 'rules:\n  known-vulnerable-actions:\n    config:\n      allow: [GHSA-1]\n', 4, 'allow'],
    ['zizmor.yml', 'rules:\n  unpinned-uses:\n    config:\n      policies:\n        "*": any\n', 4, 'policies'],
  ];
  for (const [file, text, line, key] of plants) {
    const r = refuse({ ...CLEAN_TREE, [file]: text });
    sameCounts(r.counts, { tool: 'ast-grep', consumed: 1, new: 0, stale: 0, baseline: 1, VERDICT: 'FAIL', reason: 'ignore-comment' });
    assert.ok(r.stdout.split('\n').includes(`IGNORE ${file}:${line} zizmor config ${key}`), r.stdout);
  }
  // Control: a config whose keys only add findings passes, so the check reads keys, not the file's presence.
  const deny = refuse({ ...CLEAN_TREE, '.github/zizmor.yml': 'rules:\n  forbidden-uses:\n    config:\n      deny: [x/*]\n' });
  sameCounts(deny.counts, { tool: 'ast-grep', consumed: 1, new: 0, stale: 0, baseline: 1, VERDICT: 'PASS' });
  // A workflow named zizmor.yml is a workflow, not zizmor's config (config/mod.rs:643-650): not read as one.
  const workflow = refuse({ ...CLEAN_TREE, '.github/workflows/zizmor.yml': `on: push\n${ZIZMOR_YML}` });
  sameCounts(workflow.counts, { tool: 'ast-grep', consumed: 1, new: 0, stale: 0, baseline: 1, VERDICT: 'PASS' });
  assert.match(workflow.stdout, /^NOTE --refuse-ignores read 3 file\(s\)/m);
});
