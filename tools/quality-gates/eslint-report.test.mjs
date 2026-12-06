// Specs for eslint-report.mjs (ENG-10142 review finding F6). Run: node --test tools/quality-gates/
// Results are shaped as ESLint 10.16.0 writes them with --format json after applySuppressions
// (lib/services/suppressions-service.js:150-205): bulk-suppressed errors sit in suppressedMessages
// with `suppressions: [{ kind: 'file' }]`, inline-disabled ones with kind 'directive'.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyse, raisedOverBase, reportLines, requireSuppressions } from './eslint-report.mjs';

const ROOT = '/repo';
const err = (ruleId, line = 1) => ({ ruleId, severity: 2, line, column: 1, message: `${ruleId} message` });
const fileSuppressed = (ruleId) => ({ ...err(ruleId), suppressions: [{ kind: 'file', justification: '' }] });
const directive = (ruleId) => ({ ...err(ruleId), suppressions: [{ kind: 'directive', justification: '' }] });
const result = (file, messages = [], suppressedMessages = []) => ({ filePath: `${ROOT}/${file}`, messages, suppressedMessages });

test('an entry that matches exactly: no NEW, no STALE, no OVER (positive control for the cases below)', () => {
  const results = [result('src/a.ts', [], [fileSuppressed('sonarjs/x'), fileSuppressed('sonarjs/x')])];
  const a = analyse(results, { 'src/a.ts': { 'sonarjs/x': { count: 2 } } }, ROOT);
  assert.equal(a.linted, 1);
  assert.deepEqual([a.fresh, a.stale, a.over], [[], [], []]);
});

test('a finding no entry covers is NEW, by rule, file and line', () => {
  const a = analyse([result('src/a.ts', [err('no-empty', 7)])], {}, ROOT);
  assert.deepEqual(a.fresh, [{ file: 'src/a.ts', rule: 'no-empty', line: 7, column: 1, message: 'no-empty message' }]);
  assert.deepEqual(reportLines(a, 'S.json'), ['NEW rule=no-empty file=src/a.ts:7:1 no-empty message']);
});

test('more findings than the entry: ESLint suppresses none, so each is NEW and the entry is OVER', () => {
  const a = analyse([result('src/a.ts', [err('sonarjs/x', 1), err('sonarjs/x', 2), err('sonarjs/x', 3)])], { 'src/a.ts': { 'sonarjs/x': { count: 2 } } }, ROOT);
  assert.equal(a.fresh.length, 3);
  assert.deepEqual(a.over, [{ file: 'src/a.ts', rule: 'sonarjs/x', count: 2, found: 3 }]);
  assert.deepEqual(a.stale, []);
});

test('fewer findings than the entry is STALE, naming the count to lower it to', () => {
  const a = analyse([result('src/a.ts', [], [fileSuppressed('sonarjs/x')])], { 'src/a.ts': { 'sonarjs/x': { count: 3 }, 'sonarjs/y': { count: 1 } } }, ROOT);
  assert.deepEqual(a.stale, [
    { file: 'src/a.ts', rule: 'sonarjs/x', count: 3, found: 1, reason: 'fewer' },
    { file: 'src/a.ts', rule: 'sonarjs/y', count: 1, found: 0, reason: 'fewer' },
  ]);
  assert.deepEqual(reportLines(a, 'S.json'), [
    'STALE rule=sonarjs/x file=src/a.ts baseline=3 found=1: lower its count to 1 in S.json',
    'STALE rule=sonarjs/y file=src/a.ts baseline=1 found=0: delete the entry in S.json',
  ]);
});

test('an entry for a file ESLint did not lint is STALE with reason=not-linted', () => {
  const a = analyse([result('src/a.ts')], { 'src/gone.ts': { 'sonarjs/x': { count: 1 } } }, ROOT);
  assert.deepEqual(a.stale, [{ file: 'src/gone.ts', rule: 'sonarjs/x', count: 1, found: 0, reason: 'not-linted' }]);
  assert.match(reportLines(a, 'S.json')[0], /^STALE rule=sonarjs\/x file=src\/gone\.ts baseline=1 reason=not-linted/);
});

test('an inline-disabled finding does not count toward an entry, and warnings are counted apart', () => {
  const warning = { ...err('@typescript-eslint/no-unused-vars'), severity: 1 };
  const a = analyse([result('src/a.ts', [warning], [directive('sonarjs/x')])], { 'src/a.ts': { 'sonarjs/x': { count: 1 } } }, ROOT);
  assert.equal(a.warnings, 1);
  assert.deepEqual(a.fresh, []);
  assert.equal(a.stale[0].found, 0);
});

test('a parse error is NEW under its own name', () => {
  const a = analyse([result('src/a.ts', [{ ruleId: null, severity: 2, fatal: true, line: 1, column: 1, message: 'Parsing error' }])], {}, ROOT);
  assert.equal(a.fresh[0].rule, 'parse-error');
});

test('raisedOverBase: a raised count and a new entry are RAISED; a lowered one and a renamed file are not', () => {
  const base = { 'src/old.ts': { 'sonarjs/x': { count: 2 } }, 'src/b.ts': { 'sonarjs/x': { count: 2 } } };
  const head = {
    'src/new.ts': { 'sonarjs/x': { count: 2 } },
    'src/b.ts': { 'sonarjs/x': { count: 3 }, 'sonarjs/y': { count: 1 } },
  };
  assert.deepEqual(raisedOverBase(head, base, new Map([['src/old.ts', 'src/new.ts']])), [
    { file: 'src/b.ts', rule: 'sonarjs/x', base: 2, head: 3 },
    { file: 'src/b.ts', rule: 'sonarjs/y', base: 0, head: 1 },
  ]);
  assert.equal(raisedOverBase(head, base).length, 3, 'without the rename map the moved file reads as raised');
  assert.deepEqual(raisedOverBase({ 'src/b.ts': { 'sonarjs/x': { count: 1 } } }, base), []);
});

test('requireSuppressions refuses anything but file -> rule -> { count: positive integer }', () => {
  assert.doesNotThrow(() => requireSuppressions({ 'a.ts': { r: { count: 1 } } }, 'S'));
  for (const bad of [null, [], { 'a.ts': [] }, { 'a.ts': { r: {} } }, { 'a.ts': { r: { count: 0 } } }, { 'a.ts': { r: { count: 1.5 } } }]) {
    assert.throws(() => requireSuppressions(bad, 'S'), /S is not an object/);
  }
});

test('analyse refuses output that is not an array of results', () => {
  assert.throws(() => analyse({}, {}, ROOT), /not an array/);
});
