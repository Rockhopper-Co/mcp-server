// Spec for the one finding the zizmor adapter drops (findings-baseline VERSION 8, ENG-10390): use-trusted-publishing
// on an `npm publish` that adapters/github-packages.mjs PROVES goes to GitHub Packages. Every keep case is one
// edit away from the drop case in DROP, which is asserted first under the same fixture, so a keep can never be
// green because the drop never fires. Run: node --test tools/findings-baseline/
import assert from 'node:assert/strict';
import { test } from 'node:test';
import zizmor from './adapters/zizmor.mjs';
import { publishDir } from './adapters/github-packages.mjs';
import { mustReplace, run, sameCounts, writeTree } from './spec-helpers.mjs';

const WF = '.github/workflows/publish-packages.yml';
const PKG = 'packages/booking-core/package.json';
const PUBLISH = 'npm publish -w packages/booking-core --tag "$DIST_TAG"';
const GH = 'https://npm.pkg.github.com';

// The shape of frontend's publish job on dev (2026-12-06), between two jobs that use npmjs, so the job
// boundary is crossed in both directions.
const WORKFLOW = `name: Publish shared packages
on:
  push:
    branches: [dev]
jobs:
  build:
    runs-on: [self-hosted, linux, x64, rockhopper-ci]
    steps:
      - uses: actions/checkout@v6
      - run: ${PUBLISH}
  publish:
    runs-on: [self-hosted, linux, x64, rockhopper-ci]
    permissions:
      packages: write
    steps:
      - uses: actions/checkout@v6
      # setup-node writes the .npmrc; registry-url scopes the token to that host.
      - uses: actions/setup-node@v7
        with:
          node-version-file: .nvmrc
          registry-url: ${GH}
          scope: "@rockhopper-co"
      - name: Publish @rockhopper-co/booking-core
        run: ${PUBLISH}
        env:
          DIST_TAG: next
          NODE_AUTH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
  verify:
    runs-on: [self-hosted, linux, x64, rockhopper-ci]
    steps:
      - uses: actions/setup-node@v7
        with:
          registry-url: https://registry.npmjs.org/
      - run: ${PUBLISH}
`;
const NPMRC = `engine-strict=true\n# Only the scope is redirected.\n@rockhopper-co:registry=${GH}\n//npm.pkg.github.com/:_authToken=\${NODE_AUTH_TOKEN}\n`;
const PACKAGE = JSON.stringify({ name: '@rockhopper-co/booking-core', publishConfig: { registry: GH, access: 'restricted' } });
const TREE = { [WF]: WORKFLOW, '.npmrc': NPMRC, [PKG]: PACKAGE };

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&').replace(/\s+/g, '\\s+');
/** A use-trusted-publishing finding as zizmor v1.33.1 prints one on a `run:` step: Hidden, Related, Primary. */
function utp({ job = 'publish', command = PUBLISH, ident = 'use-trusted-publishing', last = 'run' } = {}) {
  const symbolic = (kind, route, annotation, featureKind) => ({
    key: { Local: { verbatim_path: WF } },
    annotation,
    route: { route },
    feature_kind: featureKind,
    kind,
  });
  const step = [{ Key: 'jobs' }, { Key: job }, { Key: 'steps' }, { Index: 2 }];
  const primary = last === 'run'
    ? symbolic('Primary', [...step, { Key: 'run' }], 'this command', { Subfeature: { after: 0, fragment: { Regex: escape(command) } } })
    : symbolic('Primary', step, 'this step', 'Normal');
  return {
    ident,
    ignored: false,
    locations: [
      { symbolic: symbolic('Hidden', step, 'this step', 'Normal'), concrete: { feature: `run: ${command}` } },
      { symbolic: symbolic('Related', [...step, { Key: 'run' }], 'this step', 'KeyOnly'), concrete: { feature: 'run' } },
      { symbolic: primary, concrete: { feature: command } },
    ],
  };
}

const kept = (tree, finding = utp()) => zizmor(JSON.stringify([finding]), { root: writeTree(tree) }).length;
const edit = (path, from, to) => ({ ...TREE, [path]: mustReplace(TREE[path], from, to) });
const wf = (from, to) => edit(WF, from, to);

test('an npm publish proven to go to GitHub Packages is dropped, and only that finding', () => {
  assert.equal(kept(TREE), 0, 'DROP: the positive control every keep case below differs from by one edit');
  assert.equal(kept(TREE, utp({ ident: 'template-injection' })), 1, 'another rule on the same step');
  assert.equal(kept(TREE, utp({ job: 'build' })), 1, 'the job before it: no setup-node');
  assert.equal(kept(TREE, utp({ job: 'verify' })), 1, 'the job after it: npmjs');
  assert.equal(kept(TREE, utp({ last: 'uses' })), 1, 'an action-step finding (pypa/gh-action-pypi-publish shape)');
  assert.equal(kept(TREE, utp({ job: 'nightly' })), 1, 'a job the file does not hold');
  const { [WF]: _wf, ...noWorkflow } = TREE;
  assert.equal(kept(noWorkflow), 1, 'an unreadable workflow');
});

test('the command must be npm publish of one named package and nothing else', () => {
  assert.equal(publishDir(PUBLISH), 'packages/booking-core');
  for (const same of ['npm publish --workspace=packages/booking-core --tag=next', `npm publish -w packages/booking-core --tag '"$X"'`,
    'npm  publish -w "packages/booking-core" --access restricted --dry-run']) {
    assert.equal(publishDir(same), 'packages/booking-core', same);
    assert.equal(kept(TREE, utp({ command: same })), 0, same);
  }
  const keeps = [
    'npm publish', `${PUBLISH} --registry https://registry.npmjs.org/`,
    `${PUBLISH} --@rockhopper-co:registry=https://registry.npmjs.org/`, `${PUBLISH} --provenance`,
    'pnpm publish -w packages/booking-core', 'yarn npm publish', 'cargo publish --token "$CARGO_TOKEN"',
    'twine upload dist/*', 'gem push pkg/x.gem', `${PUBLISH} && npm publish ./cli`, `${PUBLISH}; true`,
    'npm publish -w packages/booking-core -w packages/shared-ui', 'npm publish -w ../packages/booking-core',
    'npm publish -w "$DIR"', 'npm publish --tag',
    // Each passes every other check: the tag hides a command, the path climbs out and back in.
    'npm publish -w packages/booking-core --tag "$(npm config set registry https://registry.npmjs.org/)"',
    'npm publish -w packages/../packages/booking-core',
    // npm reads a bare positional as a registry or GitHub spec, and -w by package name as well as by path.
    'npm publish packages/booking-core', 'npm publish -w packages/booking-core --tag "-w"',
    // An unquoted value is word-split at run time into more flags.
    'npm publish -w packages/booking-core --tag $DIST_TAG', 'npm publish -w packages/booking-core --tag next${IFS}-w',
    'npm publish -w packages/booking-core --tag -w=packages/shared-ui', 'npm publish -w packages/booking-core --access=-w',
  ];
  for (const command of keeps) assert.equal(kept(TREE, utp({ command })), 1, command);
  // A directory npm may instead match by package name is refused even where it holds a proven package.
  for (const dir of ['booking-core', '@rockhopper-co/booking-core']) {
    assert.equal(kept({ ...TREE, [`${dir}/package.json`]: PACKAGE }, utp({ command: `npm publish -w "${dir}"` })), 1, dir);
  }
});

test('the package must say GitHub Packages in publishConfig, and say nothing else about registries', () => {
  const pkg = (publishConfig) => ({ ...TREE, [PKG]: JSON.stringify({ name: '@rockhopper-co/booking-core', publishConfig }) });
  assert.equal(kept(pkg({ registry: `${GH}/` })), 0, 'a trailing slash is the same host');
  const keeps = {
    'no publishConfig': { ...TREE, [PKG]: JSON.stringify({ name: '@rockhopper-co/booking-core' }) },
    'npmjs publishConfig': pkg({ registry: 'https://registry.npmjs.org/' }),
    'a lookalike host': pkg({ registry: `${GH}.example.net` }),
    'a scoped registry beside it': pkg({ registry: GH, '@rockhopper-co:registry': 'https://registry.npmjs.org/' }),
    'a userconfig beside it': pkg({ registry: GH, userconfig: '/tmp/npmrc' }),
    'no package.json': { [WF]: WORKFLOW, '.npmrc': NPMRC },
    'an unparsable package.json': { ...TREE, [PKG]: '{' },
    'a nested workspace package under it': { ...TREE, 'packages/booking-core/inner/package.json': '{}' },
    'a nested workspace two levels down': { ...TREE, 'packages/booking-core/a/b/package.json': '{}' },
  };
  assert.equal(kept({ ...TREE, 'packages/booking-core/node_modules/x/package.json': '{}' }), 0, 'node_modules is not a workspace');
  for (const [why, tree] of Object.entries(keeps)) assert.equal(kept(tree), 1, why);
});

test('every .npmrc registry the publish can read must be GitHub Packages', () => {
  const { '.npmrc': _npmrc, ...noNpmrc } = TREE;
  assert.equal(kept(noNpmrc), 0, 'no .npmrc at all is no contrary registry');
  const keeps = {
    'a root scope to npmjs': edit('.npmrc', `@rockhopper-co:registry=${GH}`, '@rockhopper-co:registry=https://registry.npmjs.org/'),
    'a root default registry': edit('.npmrc', 'engine-strict=true', 'registry=https://registry.npmjs.org/'),
    'a root userconfig': edit('.npmrc', 'engine-strict=true', 'userconfig=/tmp/npmrc'),
    'a package .npmrc to npmjs': { ...TREE, 'packages/booking-core/.npmrc': 'registry=https://registry.npmjs.org/\n' },
    'a quoted registry key': edit('.npmrc', 'engine-strict=true', '"registry"=https://registry.npmjs.org/'),
    'a key npm expands from the environment': edit('.npmrc', 'engine-strict=true', '${KEY}=https://registry.npmjs.org/'),
    'a lone CR before the key': edit('.npmrc', 'engine-strict=true\n', 'engine-strict=true\rregistry=https://registry.npmjs.org/\n'),
  };
  for (const [why, tree] of Object.entries(keeps)) assert.equal(kept(tree), 1, why);
});

test('the workflow must point setup-node at GitHub Packages and set no registry any other way', () => {
  const url = `registry-url: ${GH}`;
  for (const same of [wf(url, `registry-url: '${GH}/'`), wf(url, `registry-url: "${GH}" # GitHub Packages`),
    wf('      - name: Publish', '      # registry-url: https://registry.npmjs.org/ was here\n      - name: Publish')]) {
    assert.equal(kept(same), 0);
  }
  const keeps = {
    'npmjs registry-url': wf(url, 'registry-url: https://registry.npmjs.org/'),
    'a lookalike registry-url': wf(url, `registry-url: ${GH}.example.net`),
    'an expression registry-url': wf(url, 'registry-url: ${{ vars.REGISTRY }}'),
    'setup-node replaced, registry-url kept': wf('uses: actions/setup-node@v7\n        with:\n          node-version-file',
      'uses: some/other-node@v1\n        with:\n          node-version-file'),
    'setup-node kept, registry-url deleted': wf(`          ${url}\n`, ''),
    'a second setup-node, flow style': wf('      - name: Publish',
      '      - uses: actions/setup-node@v7\n        with: { registry-url: https://registry.npmjs.org/ }\n      - name: Publish'),
    'npm config set in the job': wf('      - name: Publish', '      - run: npm config set registry https://registry.npmjs.org/\n      - name: Publish'),
    'an .npmrc write in the job': wf('      - name: Publish', '      - run: echo "@rockhopper-co:x" >> .npmrc\n      - name: Publish'),
    'npm_config_ in the env': wf('          DIST_TAG: next', '          NPM_CONFIG_USERCONFIG: /tmp/npmrc'),
    'npm_config_ at file level': wf('jobs:\n', 'env:\n  npm_config_registry: https://registry.npmjs.org/\njobs:\n'),
    'a working-directory': wf('    permissions:', '    defaults:\n      run:\n        working-directory: packages/booking-core\n    permissions:'),
    'a YAML alias': wf('        with:\n          node-version-file: .nvmrc', '        with: *npmjs\n        x:\n          node-version-file: .nvmrc'),
    'a lone CR hiding a step': wf('      - name: Publish', '      - run: true\r      - run: npm config set registry https://registry.npmjs.org/\n      - name: Publish'),
    'BASH_ENV in the env': wf('          DIST_TAG: next', '          DIST_TAG: next\n          BASH_ENV: ./x.sh'),
    'a custom shell': wf('      - name: Publish @rockhopper-co/booking-core\n', '      - name: Publish @rockhopper-co/booking-core\n        shell: bash {0}\n'),
    'checkout of another ref': wf('v6\n      # setup-node', 'v6\n        with:\n          ref: other\n      # setup-node'),
    'checkout of another repository': wf('v6\n      # setup-node', 'v6\n        with:\n          repository: someone/fork\n      # setup-node'),
    'a YAML merge key': wf('          node-version-file: .nvmrc', '          <<: {}\n          node-version-file: .nvmrc'),
  };
  for (const [why, tree] of Object.entries(keeps)) assert.equal(kept(tree), 1, why);
});

test('check.mjs prints a SKIPPED line naming the dropped finding, and its old baseline entry goes STALE', () => {
  const root = writeTree(TREE);
  const [dropped] = zizmor(JSON.stringify([utp()]), { root: writeTree({}) }); // unreadable: kept, so its id is visible
  const [other] = zizmor(JSON.stringify([utp({ job: 'verify' })]), { root });
  const findings = JSON.stringify([utp(), utp({ job: 'verify' })]);
  const r = run('zizmor', findings, [dropped, other], ['--root', root]);
  const skipped = r.stdout.split('\n').filter((l) => l.startsWith('SKIPPED '));
  assert.deepEqual(skipped, [
    `SKIPPED rule=use-trusted-publishing file=${WF} anchor=${dropped.anchor}: job publish publishes packages/booking-core ` +
      `to ${GH}, which offers no trusted publishing (adapters/github-packages.mjs; repository code the job runs is trusted, not read).`,
  ]);
  assert.match(r.stdout, new RegExp(`^STALE rule=use-trusted-publishing file=\\S+ anchor=${escape(dropped.anchor)}$`, 'm'));
  assert.doesNotMatch(r.stdout, /^ERROR /m, 'FAIL comes from the STALE entry, not an empty result');
  sameCounts(r.counts, { tool: 'zizmor', consumed: 1, new: 0, stale: 1, baseline: 2, VERDICT: 'FAIL' });
  // Positive control: with that entry removed, the same run passes and still prints the SKIPPED line.
  const clean = run('zizmor', findings, [other], ['--root', root]);
  assert.equal(clean.stdout.split('\n').filter((l) => l.startsWith('SKIPPED ')).length, 1);
  sameCounts(clean.counts, { tool: 'zizmor', consumed: 1, new: 0, stale: 0, baseline: 1, VERDICT: 'PASS' });
});
