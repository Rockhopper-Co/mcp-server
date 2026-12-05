// Specs for gate-lib.mjs (ENG-10149, plan 131 SP09). Run: node --test tools/ast-grep/
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  allowlistProblems,
  applyAllowlist,
  parseSummary,
  parseTestRun,
  ruleProblems,
  scanned,
  sgconfigProblems,
} from './gate-lib.mjs';

const RULE = 'id: no-process-env\nlanguage: TypeScript\nseverity: error\nrule:\n  pattern: process.env\n';
const RULES = new Set(['no-process-env', 'controller-method-guarded']);

test('a rule file with its own id and severity error has no problems', () => {
  assert.deepEqual(ruleProblems(RULE, 'no-process-env'), []);
});

test('ignores:, files:, a non-error severity and a mismatched id are each refused by name', () => {
  const problems = ruleProblems(
    'id: other\nseverity: warning\nignores:\n  - src/x.ts\nfiles:\n  - src/**\n',
    'no-process-env',
  );
  assert.equal(problems.length, 4);
  assert.match(problems.join('\n'), /`ignores:`/);
  assert.match(problems.join('\n'), /`files:`/);
  assert.match(problems.join('\n'), /id `other`/);
  assert.match(problems.join('\n'), /severity warning/);
});

test('severity off and a missing severity are refused', () => {
  assert.match(ruleProblems(RULE.replace('severity: error', 'severity: off'), 'no-process-env')[0], /severity off/);
  assert.match(ruleProblems(RULE.replace('severity: error\n', ''), 'no-process-env')[0], /severity none/);
});

test('sgconfig.yml accepts ruleDirs and testConfigs only, ignoring comments', () => {
  assert.deepEqual(sgconfigProblems('# c\nruleDirs:\n  - r\ntestConfigs:\n  - testDir: t\n'), []);
  assert.deepEqual(sgconfigProblems('ruleDirs:\n  - r\nutilDirs:\n  - u\n'), [
    'sgconfig.yml holds top-level key `utilDirs`; only ruleDirs and testConfigs are allowed',
  ]);
});

test('parseSummary reads both --inspect summary lines and returns null for an absent one', () => {
  const stderr =
    'sg: summary|file: scannedFileCount=12,skippedFileCount=0\nsg: summary|rule: effectiveRuleCount=4,skippedRuleCount=0\n';
  assert.deepEqual(parseSummary(stderr), { files: { scanned: 12, skipped: 0 }, rules: { effective: 4, skipped: 0 } });
  assert.deepEqual(parseSummary(''), { files: null, rules: null });
});

test('parseTestRun reads the running and result lines', () => {
  assert.deepEqual(parseTestRun('Running 4 tests\n....\ntest result: ok. 4 passed; 0 failed;\n'), {
    running: 4,
    passed: 4,
    failed: 0,
  });
  assert.deepEqual(parseTestRun('nothing'), { running: null, passed: null, failed: null });
});

const finding = (ruleId, file, text) => ({ ruleId, file, text });

test('an entry with match drops only that text in that file; the rest are kept', () => {
  const entries = [{ rule: 'controller-method-guarded', file: 'src/a.ts', match: "@Get('x')", reason: 'a public route' }];
  const findings = [
    finding('controller-method-guarded', 'src/a.ts', "@Get('x')"),
    finding('controller-method-guarded', 'src/a.ts', "@Get('y')"),
    finding('controller-method-guarded', 'src/b.ts', "@Get('x')"),
  ];
  const result = applyAllowlist(findings, entries);
  assert.deepEqual(result.kept.map((f) => `${f.file} ${f.text}`), ["src/a.ts @Get('y')", "src/b.ts @Get('x')"]);
  assert.deepEqual(result.dropped, [1]);
  assert.deepEqual(result.stale, []);
});

test('an entry without match covers the file, a trailing / covers a directory, and the rule must agree', () => {
  const entries = [
    { rule: 'no-process-env', file: 'src/main.ts', reason: 'entry point here' },
    { rule: 'no-process-env', file: 'src/database/migrations/', reason: 'migration runner here' },
  ];
  const findings = [
    finding('no-process-env', 'src/main.ts', 'process.env.A'),
    finding('no-process-env', './src/database/migrations/1-X.ts', 'process.env.B'),
    finding('no-process-env', 'src/database/migrations-not/1-X.ts', 'process.env.C'),
    finding('controller-method-guarded', 'src/main.ts', '@Get()'),
  ];
  const result = applyAllowlist(findings, entries);
  assert.deepEqual(result.kept.map((f) => f.text), ['process.env.C', '@Get()']);
  assert.deepEqual(result.dropped, [1, 1]);
});

test('an entry that drops nothing is stale', () => {
  const entries = [{ rule: 'no-process-env', file: 'src/gone.ts', reason: 'the file was deleted' }];
  const result = applyAllowlist([finding('no-process-env', 'src/main.ts', 'process.env.A')], entries);
  assert.equal(result.kept.length, 1);
  assert.deepEqual(result.stale, entries);
});

test('allowlist shape: unknown rule, a file outside src, no reason and a repeat are each refused', () => {
  const problems = allowlistProblems(
    {
      entries: [
        { rule: 'nope', file: 'src/a.ts', reason: 'a long enough reason' },
        { rule: 'no-process-env', file: 'test/a.ts', reason: 'a long enough reason' },
        { rule: 'no-process-env', file: 'src/b.ts' },
        { rule: 'no-process-env', file: 'src/c.ts', reason: 'a long enough reason' },
        { rule: 'no-process-env', file: 'src/c.ts', reason: 'a long enough reason' },
      ],
    },
    RULES,
  );
  assert.equal(problems.length, 4);
  assert.deepEqual(allowlistProblems({}, RULES), ['allowlist.json has no `entries` array']);
});

test('scanned takes src .ts files and leaves specs, tests and other trees out', () => {
  assert.equal(scanned('src/a.ts'), true);
  assert.equal(scanned('src/a.spec.ts'), false);
  assert.equal(scanned('src/a.test.ts'), false);
  assert.equal(scanned('src/a.tsx'), false);
  assert.equal(scanned('test/a.ts'), false);
});
