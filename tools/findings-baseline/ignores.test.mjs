// Spec for check.mjs --refuse-ignores, round 3 (plan 131 SP01): trivy config files, whitespace inside a trivy
// section, the tflint, shellcheck and ast-grep markers, dot directories, and the NOTE naming what is not
// refused. The first cases are in check.test.mjs. Every case names the IGNORE lines it expects, by identity.
// Run: node --test tools/findings-baseline/
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { h, mustReplace, run, sameCounts, writeTree } from './spec-helpers.mjs';

const ENV = { rule: 'no-process-env', file: 'src/queue/queue.config.ts', anchor: h('process.env.REDIS_URL') };
const FINDINGS = JSON.stringify([{ text: 'process.env.REDIS_URL', file: ENV.file, ruleId: ENV.rule }]);
const TF = 'modules/storage/main.tf';
const WORKFLOW = '.github/workflows/ci.yml';
const TREE = {
  [TF]: 'resource "aws_s3_bucket" "exports" {\n  bucket = "exports"\n}\n',
  [WORKFLOW]: 'on: push\njobs:\n  build:\n    runs-on: x\n    steps:\n      - run: |\n          echo $FOO\n',
  'src/a.ts': 'export const a = process.env.REDIS_URL;\n',
  // actionlint never reads a .sh script, so its shellcheck directive is not refused (the control below).
  'scripts/deploy.sh': '#!/bin/bash\n# shellcheck disable=SC2086\necho $FOO\n',
};
const GLOBS = ['--refuse-ignores', '**/*.tf', '.github/workflows/*.yml', 'src/**/*.ts', 'scripts/*.sh'];
const refuse = (tree) => run('ast-grep', FINDINGS, [ENV], ['--root', writeTree(tree), ...GLOBS]);
const PASS = { tool: 'ast-grep', consumed: 1, new: 0, stale: 0, baseline: 1, VERDICT: 'PASS' };
const REFUSED = { ...PASS, VERDICT: 'FAIL', reason: 'ignore-comment' };
const ignoreLines = (stdout) => stdout.split('\n').filter((line) => line.startsWith('IGNORE '));

function refusedWith(tree, expected) {
  const r = refuse(tree);
  sameCounts(r.counts, REFUSED);
  assert.deepEqual(ignoreLines(r.stdout), expected);
}

test('the round-3 tree passes clean, and a shellcheck directive in a .sh script is not refused', () => {
  const r = refuse(TREE);
  sameCounts(r.counts, PASS);
  assert.deepEqual(ignoreLines(r.stdout), []);
  assert.match(r.stdout, /^NOTE --refuse-ignores read 4 file\(s\) from 4 glob\(s\)/m);
});

test('trivy.yaml or trivy.yml at --root fails: trivy loads trivy.yaml unless given --config \'\'', () => {
  for (const name of ['trivy.yaml', 'trivy.yml']) {
    refusedWith({ ...TREE, [name]: 'severity:\n  - HIGH\n  - CRITICAL\n' }, [`IGNORE ${name} is a trivy config file`]);
  }
  // Control: trivy reads its config from the directory it runs in, so one in a subdirectory is not refused.
  sameCounts(refuse({ ...TREE, 'modules/trivy.yaml': 'severity: [HIGH]\n' }).counts, PASS);
});

test('a tab or a no-break space inside a trivy section is read as one section, as trivy reads it', () => {
  // trivy 0.77.0 splits a line on spaces only, and dropped AWS-0089 for both of these (measured).
  for (const gap of ['\t', ' ']) {
    const comment = `#trivy:x:a${gap}b:ignore:AWS-0089`;
    refusedWith({ ...TREE, [TF]: `${comment}\n${TREE[TF]}` }, [`IGNORE ${TF}:1 trivy:x:a${gap}b:ignore`]);
  }
  // Control: a space splits the part, and trivy kept AWS-0089 for this one (measured), so it is not refused.
  sameCounts(refuse({ ...TREE, [TF]: `#trivy:x:a b:ignore:AWS-0089\n${TREE[TF]}` }).counts, PASS);
});

test('tflint, shellcheck and ast-grep inline suppressions fail and are named by file, line and marker', () => {
  const run7 = (directive) => mustReplace(TREE[WORKFLOW], '          echo $FOO', `          ${directive}\n          echo $FOO`);
  const plants = [
    [TF, `# tflint-ignore: terraform_unused_declarations\n${TREE[TF]}`, `${TF}:1 tflint-ignore`],
    [TF, `// tflint-ignore-file: aws_resource_missing_tags\n${TREE[TF]}`, `${TF}:1 tflint-ignore-file`],
    [WORKFLOW, run7('# shellcheck disable=SC2086'), `${WORKFLOW}:7 shellcheck disable=`],
    [WORKFLOW, run7('# shellcheck source=lib.sh disable=SC2086'), `${WORKFLOW}:7 shellcheck source=lib.sh disable=`],
    ['src/a.ts', `// ast-grep-ignore\n${TREE['src/a.ts']}`, 'src/a.ts:1 ast-grep-ignore'],
    ['src/a.ts', `// ast-grep-ignore: no-process-env\n${TREE['src/a.ts']}`, 'src/a.ts:1 ast-grep-ignore'],
  ];
  for (const [file, text, where] of plants) refusedWith({ ...TREE, [file]: text }, [`IGNORE ${where}`]);
});

test('a .trivyignore in a dot directory fails; node_modules and .git are still never read', () => {
  for (const path of ['.github/.trivyignore', '.github/workflows/.trivyignore.yaml', '.config/.deep/.trivyignore']) {
    refusedWith({ ...TREE, [path]: 'AVD-AWS-0089\n' }, [`IGNORE ${path} is a .trivyignore file`]);
  }
  sameCounts(refuse({ ...TREE, 'node_modules/x/.trivyignore': 'X\n', '.git/.trivyignore': 'X\n' }).counts, PASS);
});

const CLEAN = { knip: '{"issues":[]}', tflint: '{"issues":[],"errors":[]}', actionlint: '[]', zizmor: '[]', trivy: '{"SchemaVersion":2}', 'ast-grep': '' };
const NAMED = {
  knip: ['the @public and @beta tags, which knip hides by default (@internal and @alpha still report)'],
  tflint: ['`enabled = false` on a rule, or `disabled_by_default`, in .tflint.hcl'],
  actionlint: ['`ignore:` in .github/actionlint.yaml or another -config-file'],
  zizmor: ['a config key spelled with YAML escapes'],
  'ast-grep': ['rule and sgconfig.yml settings'],
  trivy: [],
};

test('the --refuse-ignores NOTE names, per tool, the suppressions it does not refuse', () => {
  for (const [tool, raw] of Object.entries(CLEAN)) {
    const r = run(tool, raw, [], ['--root', writeTree(TREE), ...GLOBS]);
    sameCounts(r.counts, { tool, consumed: 0, new: 0, stale: 0, baseline: 0, VERDICT: 'PASS' });
    const note = r.stdout.split('\n').find((line) => line.startsWith('NOTE --refuse-ignores read 4 file(s)'));
    assert.ok(note, `${tool}: ${r.stdout}`);
    for (const named of [...NAMED[tool], "the step's command-line flags and environment"]) {
      assert.ok(note.includes(named), `${tool} NOTE lacks ${JSON.stringify(named)}: ${note}`);
    }
  }
});
