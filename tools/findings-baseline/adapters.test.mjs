// Spec for the findings-baseline adapters (plan 131 SP01): one realistic fixture per tool, asserted by
// identity, and the edits each anchor must survive or must notice. Run: node --test tools/findings-baseline/
import assert from 'node:assert/strict';
import { test } from 'node:test';
import actionlint from './adapters/actionlint.mjs';
import astGrep from './adapters/ast-grep.mjs';
import knip from './adapters/knip.mjs';
import tflint from './adapters/tflint.mjs';
import trivy from './adapters/trivy.mjs';
import zizmor from './adapters/zizmor.mjs';
import { fixture, mustReplace, h, run, sameCounts, writeTree } from './spec-helpers.mjs';

// The source tflint.json's ranges point at, written to a temporary --root rather than committed as .tf
// files, so a vendored copy never feeds a real tflint or trivy run.
const TF_SOURCES = {
  'environments/staging/variables.tf': '# Staging variables.\n\nvariable "legacy_bucket_name" {\n  type = string\n}\n',
  'modules/bastion/main.tf': 'resource "aws_instance" "bastion" {\n  instance_type = "t1.2xlarge"\n}\n',
};
const TF_ROOT = writeTree(TF_SOURCES);

const sortIds = (list) => [...list].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
const WF = '.github/workflows/epic-branch.yml';
const ADAPTER_CASES = {
  knip: [
    knip,
    [
      { rule: 'binaries', file: 'package.json', anchor: 'start-server' },
      { rule: 'dependencies', file: 'package.json', anchor: 'left-pad' },
      { rule: 'devDependencies', file: 'package.json', anchor: 'mocha' },
      { rule: 'duplicates', file: 'src/common/helper/date.helper.ts', anchor: 'toUtc ~ default' },
      { rule: 'exports', file: 'src/common/helper/date.helper.ts', anchor: 'formatIsoWeek' },
      { rule: 'types', file: 'src/common/helper/date.helper.ts', anchor: 'IsoWeek' },
      { rule: 'enumMembers', file: 'src/resources/files/file-status.enum.ts', anchor: 'FileStatus.Archived' },
      { rule: 'files', file: 'src/legacy/unused-export.ts', anchor: 'src/legacy/unused-export.ts' },
    ],
  ],
  'ast-grep': [
    astGrep,
    [
      { rule: 'no-process-env', file: 'src/queue/queue.config.ts', anchor: h('process.env.REDIS_URL') },
      { rule: 'no-comment-only-catch', file: 'src/resources/files/files.service.ts', anchor: h('catch (error) { // best effort }') },
    ],
  ],
  actionlint: [
    actionlint,
    [
      {
        rule: 'expression',
        file: '.github/workflows/test.yml',
        anchor: h('property "platform" is not defined in object type {os: string}\n          key: ${{ matrix.platform }}-node'),
      },
      {
        rule: 'syntax-check',
        file: WF,
        anchor: h('key "timeout-minutes" is duplicated in "unit-tests" job. previously defined at line:?,col:?\n    timeout-minutes: 30'),
      },
      {
        rule: 'shellcheck',
        file: '.github/workflows/test.yml',
        anchor: h('shellcheck reported issue in this script: SC2086:info:?:?: Double quote to prevent globbing and word splitting\n        run: |'),
      },
    ],
  ],
  zizmor: [
    zizmor,
    [
      {
        rule: 'artipacked',
        file: WF,
        anchor: `jobs.verify.steps[*]#does not set persist-credentials: false#${h('- name: checkout repo\n uses: actions/checkout@v4\n with:\n fetch-depth: 0')}`,
      },
      {
        rule: 'template-injection',
        file: '.github/workflows/auto-elevation-pr.yml',
        anchor: `jobs.open.steps[*].run#may expand into attacker-controllable code#${h('github.event.head_commit.message')}`,
      },
      { rule: 'excessive-permissions', file: WF, anchor: 'jobs.verify#default permissions used due to no permissions: block' },
    ],
  ],
  tflint: [
    (raw) => tflint(raw, { root: TF_ROOT }),
    [
      {
        rule: 'terraform_unused_declarations',
        file: 'environments/staging/variables.tf',
        anchor: `variable "legacy_bucket_name" is declared but not used#${h('variable "legacy_bucket_name"')}`,
      },
      { rule: 'aws_instance_invalid_type', file: 'modules/bastion/main.tf', anchor: `"t1.2xlarge" is an invalid value as instance_type#${h('"t1.2xlarge"')}` },
    ],
  ],
  trivy: [
    trivy,
    [
      { rule: 'AWS-0089', file: 'modules/storage/main.tf', anchor: 'aws_s3_bucket.exports | Bucket has logging disabled' },
      { rule: 'AWS-0132', file: 'modules/storage/main.tf', anchor: 'aws_s3_bucket.exports | Bucket does not encrypt data with a customer managed key.' },
      // Suppressed by .trivyignore, so present only under --show-suppressed; it still counts.
      { rule: 'AWS-0090', file: 'modules/storage/main.tf', anchor: 'aws_s3_bucket.exports | Bucket does not have versioning enabled' },
      { rule: 'AWS-0104', file: 'modules/network/security-groups.tf', anchor: 'aws_security_group.ecs_tasks | Security group rule allows unrestricted egress to any IP address.' },
    ],
  ],
};

for (const [tool, [adapter, expected]] of Object.entries(ADAPTER_CASES)) {
  test(`adapter ${tool}: the fixture maps to the expected identities and round-trips through the CLI`, () => {
    assert.deepEqual(sortIds(adapter(fixture(`${tool}.json`))), sortIds(expected));
    const r = run(tool, fixture(`${tool}.json`), expected, ['--root', TF_ROOT]);
    sameCounts(r.counts, { tool, consumed: expected.length, new: 0, stale: 0, baseline: expected.length, VERDICT: 'PASS' });
  });
}

const shellcheck = (code, line) =>
  `shellcheck reported issue in this script: SC${code}:info:${line}:8: Double quote to prevent globbing and word splitting`;
const pyflakes = (name, line) => `pyflakes reported issue in this script: ${line}:1: '${name}' imported but unused`;
const lint = (kind, message) =>
  actionlint(JSON.stringify([{ message, filepath: WF, line: 300, column: 9, kind, snippet: '        run: |\n        ^~~~' }]))[0].anchor;

test('actionlint: a line shifting inside a run script keeps the shellcheck and pyflakes keys', () => {
  assert.equal(lint('shellcheck', shellcheck(2086, 3)), lint('shellcheck', shellcheck(2086, 4)));
  assert.equal(lint('pyflakes', pyflakes('os', 3)), lint('pyflakes', pyflakes('os', 12)));
  // pyflakes messages that name another line (messages.py:29,37,96,365) keep their anchor when both lines move.
  const named = (line, text) => `pyflakes reported issue in this script: ${line}:1: ${text}`;
  assert.equal(
    lint('pyflakes', named(5, "redefinition of unused 'os' from line 2")),
    lint('pyflakes', named(6, "redefinition of unused 'os' from line 3")),
  );
  assert.equal(
    lint('pyflakes', named(5, "local variable 'n' defined in enclosing scope on line 2 referenced before assignment")),
    lint('pyflakes', named(9, "local variable 'n' defined in enclosing scope on line 6 referenced before assignment")),
  );
  assert.notEqual(
    lint('pyflakes', named(5, "redefinition of unused 'os' from line 2")),
    lint('pyflakes', named(5, "redefinition of unused 'sys' from line 2")),
  );
  // Positive control: a different finding in the same script still gets a different anchor.
  assert.notEqual(lint('shellcheck', shellcheck(2086, 3)), lint('shellcheck', shellcheck(2046, 3)));
  assert.notEqual(lint('pyflakes', pyflakes('os', 3)), lint('pyflakes', pyflakes('sys', 3)));
});

const zizmorFixture = () => JSON.parse(fixture('zizmor.json'));
const zizmorKeys = (findings) => zizmor(JSON.stringify(findings)).map((f) => f.anchor);

test('zizmor: editing another line of the script or job keeps the anchor; a different expression changes it', () => {
  const before = zizmorKeys(zizmorFixture());
  const edited = zizmorFixture();
  const [hidden, primary] = edited[1].locations;
  hidden.concrete.feature = mustReplace(hidden.concrete.feature, 'echo "opening"', 'echo "opening"\n          echo "a new line"');
  primary.concrete.feature = mustReplace(primary.concrete.feature, 'echo "opening"', 'echo "opening"\n          echo "a new line"');
  primary.symbolic.feature_kind.Subfeature.after += 18;
  for (const location of edited[2].locations) location.concrete.feature += '      - run: echo sibling\n';
  assert.deepEqual(zizmorKeys(edited), before);
  // Positive control: the same finding on another expression is a different identity.
  primary.symbolic.feature_kind.Subfeature.fragment = { Raw: 'github.event.pull_request.title' };
  assert.notEqual(zizmorKeys(edited)[1], before[1]);
  // A step-level finding is keyed by the step's text, so editing that step re-keys it, as the header says.
  edited[0].locations[0].concrete.feature += '\n          persist-credentials: true';
  assert.notEqual(zizmorKeys(edited)[0], before[0]);
});

const missingTags = (line) => ({
  rule: { name: 'aws_resource_missing_tags', severity: 'notice', link: '' },
  message: 'The resource is missing the following tags: "Owner".',
  range: { filename: 'tags.tf', start: { line, column: 1 }, end: { line, column: 34 } },
  callers: [],
});
const TAGS_ROOT = writeTree({ 'tags.tf': 'resource "aws_s3_bucket" "aaaaa" {\n}\nresource "aws_s3_bucket" "bbbbb" {\n}\n' });
const tagsRun = (line, baseline) =>
  run('tflint', JSON.stringify({ issues: [missingTags(line)], errors: [] }), baseline, ['--root', TAGS_ROOT]);

test('tflint: one message on two resources in one file is two identities, read from the source', () => {
  const [a] = tflint(JSON.stringify({ issues: [missingTags(1)], errors: [] }), { root: TAGS_ROOT });
  assert.equal(a.anchor, `The resource is missing the following tags: "Owner".#${h('resource "aws_s3_bucket" "aaaaa"')}`);
  sameCounts(tagsRun(1, [a]).counts, { tool: 'tflint', consumed: 1, new: 0, stale: 0, baseline: 1, VERDICT: 'PASS' });
  // Fixing the finding on aaaaa while adding the same one on bbbbb must fail, not pass as a count.
  sameCounts(tagsRun(3, [a]).counts, { tool: 'tflint', consumed: 1, new: 1, stale: 1, baseline: 1, VERDICT: 'FAIL' });
});

test('tflint: a source file it cannot read fails rather than keying on the message alone', () => {
  const r = run('tflint', fixture('tflint.json'), ADAPTER_CASES.tflint[1], ['--root', writeTree({})]);
  sameCounts(r.counts, { tool: 'tflint', consumed: 0, new: 0, stale: 0, baseline: 2, VERDICT: 'FAIL' });
  assert.match(r.stdout, /^ERROR tflint environments\/staging\/variables\.tf: cannot read the source/m);
  const outside = JSON.stringify({ issues: [missingTags(9)], errors: [] });
  assert.throws(() => tflint(outside, { root: TAGS_ROOT }), /range 9-9 is outside the file's 5 line\(s\)/);
});

test('adapters refuse output they cannot read completely', () => {
  const tflintErr = JSON.stringify({ issues: [], errors: [{ message: 'Failed to load configurations', severity: 'error' }] });
  const t = run('tflint', tflintErr, []);
  sameCounts(t.counts, { tool: 'tflint', consumed: 0, new: 0, stale: 0, baseline: 0, VERDICT: 'FAIL' });
  assert.match(t.stdout, /^ERROR tflint reported 1 error\(s\)/m);
  const vulns = JSON.stringify({ SchemaVersion: 2, Results: [{ Target: 'package-lock.json', Vulnerabilities: [{ VulnerabilityID: 'CVE-1' }] }] });
  assert.throws(() => trivy(vulns), /reads Misconfigurations only/);
  const suppressedVuln = { Type: 'vulnerability', Status: 'ignored', Finding: { VulnerabilityID: 'CVE-1' } };
  const suppressed = JSON.stringify({ SchemaVersion: 2, Results: [{ Target: 'package-lock.json', ExperimentalModifiedFindings: [suppressedVuln] }] });
  assert.throws(() => trivy(suppressed), /holds a suppressed vulnerability finding/);
  assert.throws(() => astGrep('[{"text":"x","file":"a.ts"}]'), /ast-grep \.ruleId is missing/);
  assert.throws(() => zizmor('[{"ident":"artipacked","locations":[]}]'), /has no location/);
  const odd = zizmorFixture();
  odd[1].locations[1].symbolic.feature_kind = { Subfeature: { after: 0 } };
  assert.throws(() => zizmor(JSON.stringify(odd)), /feature_kind is not Normal, KeyOnly or a Subfeature fragment/);
});

test('knip: an issue type that is not an array is thrown, never skipped', () => {
  const entry = (extra) => JSON.stringify({ issues: [{ file: 'src/a.ts', owners: [], exports: [{ name: 'x' }], ...extra }] });
  // Positive control: the same entry with only arrays reads its finding.
  assert.deepEqual(knip(entry({})), [{ rule: 'exports', file: 'src/a.ts', anchor: 'x' }]);
  assert.throws(() => knip(entry({ enumMembers: { FileStatus: [{ name: 'Archived' }] } })), /knip src\/a\.ts \.enumMembers is not an array/);
  assert.throws(() => knip(entry({ files: true })), /knip src\/a\.ts \.files is not an array/);
});

// A finding on a feature below a step, shaped as location.rs serializes it (github-env: the `run:` script).
const inStep = (ident, index, kind, feature, last = 'run') => ({
  ident,
  ignored: false,
  locations: [{
    symbolic: {
      key: { Local: { verbatim_path: WF } },
      annotation: `${ident} in this step`,
      route: { route: [{ Key: 'jobs' }, { Key: 'build' }, { Key: 'steps' }, { Index: index }, { Key: last }] },
      feature_kind: kind,
      kind: 'Primary',
    },
    concrete: { location: {}, feature, comments: [] },
  }],
});
const zizmorRun = (findings, baseline) => run('zizmor', JSON.stringify(findings), baseline);

test('zizmor: a Normal feature inside a step is keyed by its text, so two steps of one job stay apart', () => {
  const a = inStep('github-env', 1, 'Normal', 'echo "A=${{ github.event.issue.title }}" >> $GITHUB_ENV');
  const b = inStep('github-env', 4, 'Normal', 'echo "B=$(date)" >> $GITHUB_ENV');
  const baseline = zizmor(JSON.stringify([a]));
  // Fixing the finding on step 1 while adding one on step 4 must fail, not pass as a count.
  sameCounts(zizmorRun([b], baseline).counts, { tool: 'zizmor', consumed: 1, new: 1, stale: 1, baseline: 1, VERDICT: 'FAIL' });
  // Positive control: the same step moved to another index keeps its identity.
  const moved = inStep('github-env', 4, 'Normal', a.locations[0].concrete.feature);
  sameCounts(zizmorRun([moved], baseline).counts, { tool: 'zizmor', consumed: 1, new: 0, stale: 0, baseline: 1, VERDICT: 'PASS' });
});

test('zizmor: a key-only location inside a step is counted, not identified, and the output says so', () => {
  const uses = (index) => inStep('cache-poisoning', index, 'KeyOnly', 'uses', 'uses');
  const [one, four] = zizmor(JSON.stringify([uses(1), uses(4)]));
  assert.equal(one.anchor, four.anchor);
  const r = zizmorRun([uses(4)], [one]);
  sameCounts(r.counts, { tool: 'zizmor', consumed: 1, new: 0, stale: 0, baseline: 1, VERDICT: 'PASS' });
  assert.match(r.stdout, /^NOTE .*Counted, not told apart: a key-only location/m);
});

const tfIssue = (name, message, filename, start, end) => ({ rule: { name, severity: 'warning', link: '' }, message, range: { filename, start, end }, callers: [] });
const ZERO = { line: 0, column: 0 };
const INITIAL = { line: 1, column: 1 };
const REQUIRED = 'terraform "required_version" attribute is required';

test('tflint: a range that covers no text keys on the message and file, without reading the file', () => {
  const output = JSON.stringify({
    issues: [
      tfIssue('terraform_required_version', REQUIRED, 'modules/net/terraform.tf', ZERO, ZERO),
      tfIssue('terraform_standard_module_structure', 'Module should include an empty outputs.tf file', 'modules/net/outputs.tf', INITIAL, ZERO),
    ],
    errors: [],
  });
  const root = writeTree({}); // neither file the ranges name exists, as for a module that lacks them
  const expected = [
    { rule: 'terraform_required_version', file: 'modules/net/terraform.tf', anchor: REQUIRED },
    { rule: 'terraform_standard_module_structure', file: 'modules/net/outputs.tf', anchor: 'Module should include an empty outputs.tf file' },
  ];
  assert.deepEqual(tflint(output, { root }), expected);
  const seed = run('tflint', output, null, ['--root', root]);
  sameCounts(seed.counts, { tool: 'tflint', consumed: 2, new: 2, stale: 0, baseline: 0, VERDICT: 'NO_BASELINE' });
  sameCounts(run('tflint', output, expected, ['--root', root]).counts, { tool: 'tflint', consumed: 2, new: 0, stale: 0, baseline: 2, VERDICT: 'PASS' });
  // An empty range on a file that exists (hcl.InitialPos to hcl.InitialPos) keys the same way.
  const empty = JSON.stringify({ issues: [tfIssue('terraform_required_version', REQUIRED, 'tags.tf', INITIAL, INITIAL)], errors: [] });
  assert.equal(tflint(empty, { root: TAGS_ROOT })[0].anchor, REQUIRED);
  // A zero start with a real end is not a range that covers nothing: it is still refused.
  const partial = JSON.stringify({ issues: [tfIssue('x', 'm', 'tags.tf', ZERO, { line: 3, column: 4 })], errors: [] });
  assert.throws(() => tflint(partial, { root: TAGS_ROOT }), /range\.start is not a 1-based/);
});

test('trivy: JSON without SchemaVersion 2 is thrown, never read as a clean report', () => {
  const r = run('trivy', '{"issues":[]}', []);
  sameCounts(r.counts, { tool: 'trivy', consumed: 0, new: 0, stale: 0, baseline: 0, VERDICT: 'FAIL' });
  assert.match(r.stdout, /^ERROR trivy output is not a SchemaVersion 2 report/m);
  assert.throws(() => trivy('{"SchemaVersion":3,"Results":[]}'), /got SchemaVersion 3/);
  // Positive control: a clean schema 2 report is zero findings.
  assert.deepEqual(trivy('{"SchemaVersion":2}'), []);
});
