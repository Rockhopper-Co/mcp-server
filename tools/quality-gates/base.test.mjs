// Specs for base.mjs (ENG-10142 review finding F1). Run: node --test tools/quality-gates/
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { addedOverBase, changesSince, parseNameStatus, readAtBase } from './base.mjs';

const SHA = 'a'.repeat(40);

/** A fake `git` that answers by subcommand and records what it was asked. */
function fakeGit(answers) {
  const calls = [];
  const run = (args) => {
    calls.push(args.join(' '));
    const answer = answers[args[0]];
    if (answer instanceof Error) throw answer;
    return typeof answer === 'function' ? answer(args) : answer;
  };
  return { run, calls };
}

test('no GITHUB_BASE_REF: no comparison, and the reason says why', () => {
  const { run, calls } = fakeGit({});
  const base = readAtBase('x.json', { env: {}, run });
  assert.equal(base.state, 'no-base');
  assert.match(base.why, /GITHUB_BASE_REF is unset/);
  assert.deepEqual(calls, []);
});

test('GITHUB_BASE_REF set but no merge base: an error naming fetch-depth, never a skip', () => {
  const { run } = fakeGit({ 'merge-base': new Error('fatal: Not a valid object name origin/dev') });
  assert.throws(() => readAtBase('x.json', { env: { GITHUB_BASE_REF: 'dev' }, run }), /origin\/dev.*fetch-depth: 0/);
});

test('a merge base that is not a commit id is an error', () => {
  const { run } = fakeGit({ 'merge-base': 'warning: something\n' });
  assert.throws(() => readAtBase('x.json', { env: { GITHUB_BASE_REF: 'dev' }, run }), /not a commit/);
});

test('the base holds no such file: absent, and nothing is shown', () => {
  const { run, calls } = fakeGit({ 'merge-base': `${SHA}\n`, 'ls-tree': '' });
  const base = readAtBase('x.json', { env: { GITHUB_BASE_REF: 'epic/a' }, run });
  assert.deepEqual(base, { state: 'absent', ref: 'origin/epic/a', commit: SHA });
  assert.ok(!calls.some((c) => c.startsWith('show')));
});

test('the base holds the file: its text, read at the merge base rather than the branch tip', () => {
  const { run, calls } = fakeGit({ 'merge-base': `${SHA}\n`, 'ls-tree': 'x.json\n', show: '{"anys": 3}\n' });
  const base = readAtBase('x.json', { env: { GITHUB_BASE_REF: 'dev' }, run });
  assert.equal(base.state, 'present');
  assert.equal(base.text, '{"anys": 3}\n');
  assert.ok(calls.includes(`show ${SHA}:x.json`));
});

test('parseNameStatus reads renames, copies and single-path entries', () => {
  const raw = 'R087\0old/a.ts\0new/a.ts\0M\0b.ts\0D\0c.ts\0C100\0d.ts\0e.ts\0';
  assert.deepEqual(parseNameStatus(raw), [
    { status: 'R087', paths: ['old/a.ts', 'new/a.ts'] },
    { status: 'M', paths: ['b.ts'] },
    { status: 'D', paths: ['c.ts'] },
    { status: 'C100', paths: ['d.ts', 'e.ts'] },
  ]);
  assert.deepEqual(parseNameStatus(''), []);
});

test('changesSince maps renames and lists changed paths, deleted ones left out', () => {
  const { run } = fakeGit({ diff: 'R100\0old.ts\0new.ts\0M\0b.ts\0D\0c.ts\0' });
  const { renames, changed } = changesSince(SHA, { run });
  assert.deepEqual([...renames], [['old.ts', 'new.ts']]);
  assert.deepEqual([...changed].sort(), ['b.ts', 'new.ts']);
});

test('addedOverBase: an added entry and a second copy of one entry are added; a moved one is not', () => {
  const base = [
    { rule: 'exports', file: 'old.ts', anchor: 'a' },
    { rule: 'files', file: 'old.ts', anchor: 'old.ts' },
    { rule: 'exports', file: 'b.ts', anchor: 'x' },
  ];
  const head = [
    { rule: 'exports', file: 'new.ts', anchor: 'a' },
    { rule: 'files', file: 'new.ts', anchor: 'new.ts' },
    { rule: 'exports', file: 'b.ts', anchor: 'x' },
    { rule: 'exports', file: 'b.ts', anchor: 'x' },
    { rule: 'exports', file: 'b.ts', anchor: 'y' },
  ];
  const added = addedOverBase(head, base, new Map([['old.ts', 'new.ts']]));
  assert.deepEqual(added, [
    { rule: 'exports', file: 'b.ts', anchor: 'x' },
    { rule: 'exports', file: 'b.ts', anchor: 'y' },
  ]);
  // Positive control: without the rename map the moved entries read as added too.
  assert.equal(addedOverBase(head, base).length, 4);
  // A shrinking baseline adds nothing.
  assert.deepEqual(addedOverBase(base.slice(1), base), []);
});

test('addedOverBase: a base copy from before VERSION 6 names the anchor `key`; renaming the field adds nothing', () => {
  const legacy = [
    { rule: 'exports', file: 'old.ts', key: 'a' },
    { rule: 'files', file: 'old.ts', key: 'old.ts' },
  ];
  const head = [
    { rule: 'exports', file: 'new.ts', anchor: 'a' },
    { rule: 'files', file: 'new.ts', anchor: 'new.ts' },
    { rule: 'exports', file: 'new.ts', anchor: 'z' },
  ];
  // The rename is followed on the legacy field too, and only the genuinely new entry is added.
  assert.deepEqual(addedOverBase(head, legacy, new Map([['old.ts', 'new.ts']])), [{ rule: 'exports', file: 'new.ts', anchor: 'z' }]);
  // Head entries are read from `anchor` only: one still naming `key` is added, never matched.
  assert.deepEqual(addedOverBase([{ rule: 'exports', file: 'b.ts', key: 'x' }], [{ rule: 'exports', file: 'b.ts', anchor: 'x' }]).length, 1);
});

test('against a real repository: the base copy at the merge base, and a rename followed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qg-base-'));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: dir, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  mkdirSync(join(dir, 'tools'));
  writeFileSync(join(dir, 'tools', 'baseline.json'), '{"anys": 5}\n');
  writeFileSync(join(dir, 'old.ts'), 'export const a = 1;\n'.repeat(20));
  git('add', '.');
  git('commit', '-q', '-m', 'base');
  git('update-ref', 'refs/remotes/origin/epic/x', 'HEAD');
  git('checkout', '-q', '-b', 'feature');
  git('mv', 'old.ts', 'new.ts');
  writeFileSync(join(dir, 'tools', 'baseline.json'), '{"anys": 6}\n');
  git('commit', '-q', '-am', 'feature');
  const base = readAtBase('tools/baseline.json', { cwd: dir, env: { GITHUB_BASE_REF: 'epic/x' } });
  assert.equal(base.state, 'present');
  assert.equal(base.text, '{"anys": 5}\n');
  assert.equal(readAtBase('tools/none.json', { cwd: dir, env: { GITHUB_BASE_REF: 'epic/x' } }).state, 'absent');
  const { renames, changed } = changesSince(base.commit, { cwd: dir });
  assert.deepEqual([...renames], [['old.ts', 'new.ts']]);
  assert.ok(changed.has('tools/baseline.json') && changed.has('new.ts'));
});
