// Spec for two adapters on output captured from the real tools (plan 131 SP01, round 3). Run:
// node --test tools/findings-baseline/
// - fixtures/zizmor-dependabot.json: zizmor v1.33.1 `--offline --no-ignores --no-config --format json .` on
//   this repository's .github/dependabot.yml (three update entries, none with a cooldown), one finding a line.
// - fixtures/trivy-fs.json: trivy 0.77.0 `fs --scanners misconfig --show-suppressed --config '' --format json .`
//   on one main.tf beside a .trivyignore holding AWS-0089, so AWS-0089 sits in ExperimentalModifiedFindings.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import trivy from './adapters/trivy.mjs';
import zizmor from './adapters/zizmor.mjs';
import { fixture, h, run, sameCounts } from './spec-helpers.mjs';

const DEPENDABOT = '.github/dependabot.yml';
const COOLDOWN = 'updates[*].package-ecosystem#insufficient implicit default-days (less than 7)';
const updates = () => JSON.parse(fixture('zizmor-dependabot.json'));
const primary = (finding) => finding.locations.find((l) => l.symbolic.kind === 'Primary');
const ecosystemKey = (ecosystem) => `${COOLDOWN}#${h(`package-ecosystem: "${ecosystem}"`)}`;

test('zizmor: each dependabot update entry is its own identity, keyed by its ecosystem line', () => {
  assert.deepEqual(
    zizmor(fixture('zizmor-dependabot.json')),
    ['npm', 'github-actions', 'docker'].map((eco) => ({ rule: 'dependabot-cooldown', file: DEPENDABOT, anchor: ecosystemKey(eco) })),
  );
});

test('zizmor: fixing the npm entry while adding an uncooled docker entry fails, not passes as a count', () => {
  const [npm, , docker] = updates();
  const r = run('zizmor', JSON.stringify([docker]), zizmor(JSON.stringify([npm])));
  sameCounts(r.counts, { tool: 'zizmor', consumed: 1, new: 1, stale: 1, baseline: 1, VERDICT: 'FAIL' });
  assert.ok(r.stdout.split('\n').includes(`NEW rule=dependabot-cooldown file=${DEPENDABOT} anchor=${ecosystemKey('docker')}`), r.stdout);
  assert.ok(r.stdout.split('\n').includes(`STALE rule=dependabot-cooldown file=${DEPENDABOT} anchor=${ecosystemKey('npm')}`), r.stdout);
  assert.match(r.stdout, /^NOTE .*Inside a list entry \(a step, a dependabot update\)/m);
  // Positive control: the same entry moved to another index keeps its identity.
  const moved = structuredClone(docker);
  primary(moved).symbolic.route.route[1].Index = 0;
  const m = run('zizmor', JSON.stringify([moved]), zizmor(JSON.stringify([docker])));
  sameCounts(m.counts, { tool: 'zizmor', consumed: 1, new: 0, stale: 0, baseline: 1, VERDICT: 'PASS' });
});

const HERE = dirname(fileURLToPath(import.meta.url));
const REQUIRED = "trivy fs --scanners misconfig --show-suppressed --config '' --format json <dir>";

test('trivy: the adapter requires the invocation that runs on 0.77.0, and reads its output in full', () => {
  const header = readFileSync(join(HERE, 'adapters/trivy.mjs'), 'utf8');
  assert.ok(header.includes(`Required invocation: \`${REQUIRED}\``), 'the header names the working invocation');
  // `trivy config` has no --show-suppressed on 0.77.0, so a header requiring it requires a command that exits FATAL.
  assert.doesNotMatch(header, /Required invocation: `trivy config/);
  const expected = [
    ['AWS-0086', 'aws_s3_bucket_public_access_block.logs | Public access block does not block public ACLs'],
    ['AWS-0090', 'aws_s3_bucket.logs | Bucket does not have versioning enabled'],
    ['AWS-0132', 'aws_s3_bucket.logs | Bucket does not encrypt data with a customer managed key.'],
    // Suppressed by the .trivyignore, so present only under --show-suppressed; it still counts.
    ['AWS-0089', 'aws_s3_bucket.logs | Bucket has logging disabled'],
  ].map(([rule, key]) => ({ rule, file: 'main.tf', anchor: key }));
  assert.deepEqual(trivy(fixture('trivy-fs.json')), expected);
  const r = run('trivy', fixture('trivy-fs.json'), expected.slice(0, 3));
  sameCounts(r.counts, { tool: 'trivy', consumed: 4, new: 1, stale: 0, baseline: 3, VERDICT: 'FAIL' });
  assert.ok(r.stdout.split('\n').includes(`NEW rule=AWS-0089 file=main.tf anchor=${expected[3].anchor}`), r.stdout);
});
