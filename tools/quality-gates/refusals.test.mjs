// Specs for refusals.mjs (ENG-10142 review finding F4). Run: node --test tools/quality-gates/
// The marker strings are assembled from pieces, so this file holds none of them as written text.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { eslintDirectiveHits, knipConfigHits, knipTagHits, parseJsonc, scanFiles, typeCoverageHits } from './refusals.mjs';

const D = 'eslint-' + 'disable';
const TC = 'type-' + 'coverage:ignore';
const TAG = (name) => '@' + name;

test('eslint: blanket directives are refused, in every form', () => {
  const text = [`/* ${D} */`, `foo(); // ${D}-line`, `// ${D}-next-line`, `/* ${D}-next-line -- why */`].join('\n');
  const hits = eslintDirectiveHits(text);
  assert.deepEqual(hits.map((h) => h.line), [1, 2, 3, 4]);
  assert.ok(hits.every((h) => h.what.endsWith('naming no rule (blanket)')));
});

test('eslint: a directive naming no-empty or a sonarjs rule is refused, naming the rule', () => {
  const text = [
    `// ${D}-next-line no-empty`,
    `/* ${D} sonarjs/cognitive-complexity, no-console */`,
    `// ${D}-line @typescript-eslint/no-explicit-any, sonarjs/no-nested-conditional -- legacy`,
  ].join('\n');
  assert.deepEqual(eslintDirectiveHits(text), [
    { line: 1, what: `${D}-next-line no-empty` },
    { line: 2, what: `${D} sonarjs/cognitive-complexity` },
    { line: 3, what: `${D}-line sonarjs/no-nested-conditional` },
  ]);
});

test('eslint: directives naming other rules pass, no-empty-function included', () => {
  const text = [
    `// ${D}-next-line local/circular-service-forwardref`,
    `// ${D}-next-line @typescript-eslint/no-empty-function`,
    `/* ${D} @typescript-eslint/no-var-requires */`,
    '// eslint-enable',
    `const s = 'not a comment: ${D.slice(0, 6)}';`,
  ].join('\n');
  assert.deepEqual(eslintDirectiveHits(text), []);
});

test('eslint: an inline config comment naming a refused rule is refused, whatever its value', () => {
  const text = ['/* eslint no-empty: ["error", { "allowEmptyCatch": true }] */', '/* eslint sonarjs/todo-tag: off, no-console: off */', '/* eslint no-console: off */'].join('\n');
  assert.deepEqual(eslintDirectiveHits(text), [
    { line: 1, what: 'eslint no-empty' },
    { line: 2, what: 'eslint sonarjs/todo-tag' },
  ]);
});

test('type-coverage: both ignore markers are refused', () => {
  const text = ['const a = 1;', `// ${TC}-next-line`, `const b: any = 2; /* ${TC}-line */`].join('\n');
  assert.deepEqual(typeCoverageHits(text), [
    { line: 2, what: `${TC}-next-line` },
    { line: 3, what: `${TC}-line` },
  ]);
  assert.deepEqual(typeCoverageHits('const a = 1;\n'), []);
});

test('knip: the tags knip hides are refused on JSDoc lines only', () => {
  const text = [`/** ${TAG('public')} */`, `  * ${TAG('beta')}`, `/**`, `   * ${TAG('internal')}`, `// knip hides ${TAG('public')} exports`, `const s = '${TAG('public')}';`].join('\n');
  assert.deepEqual(knipTagHits(text), [
    { line: 1, what: `JSDoc tag ${TAG('public')}` },
    { line: 2, what: `JSDoc tag ${TAG('beta')}` },
  ]);
});

test('knip: config keys that drop findings are refused wherever they sit, and negated patterns too', () => {
  const config = {
    entry: ['src/main.ts', '!src/legacy/**'],
    ignoreDependencies: ['x'],
    rules: { exports: 'off' },
    jest: { entry: ['**/*.spec.ts'] },
    workspaces: { '.': { ignore: ['a'], project: ['src/**'] } },
    tags: ['-lintignore'],
  };
  assert.deepEqual(knipConfigHits(config), [
    'knip.json.entry[1] negated pattern "!src/legacy/**"',
    'knip.json.ignoreDependencies',
    'knip.json.rules',
    'knip.json.workspaces["."].ignore',
    'knip.json.workspaces["."].project',
    'knip.json.tags',
  ]);
});

test('knip: the committed knip.json holds no refused key, and one planted key is found', () => {
  const config = parseJsonc(readFileSync(new URL('../../knip.json', import.meta.url), 'utf8'));
  assert.ok(config.entry.length > 0, 'knip.json parsed to a config with entries');
  assert.deepEqual(knipConfigHits(config), []);
  assert.deepEqual(knipConfigHits({ ...config, exclude: ['exports'] }), ['knip.json.exclude']);
});

test('parseJsonc keeps comment markers inside strings and drops real comments', () => {
  const text = '// head\n{\n  "a": "src/**/*.ts", /* inline */\n  "b": "http://x", // tail\n  "c": "q\\"//"\n}\n';
  assert.deepEqual(parseJsonc(text), { a: 'src/**/*.ts', b: 'http://x', c: 'q"//' });
  assert.throws(() => parseJsonc('{ /* open '), /unterminated/);
  assert.throws(() => parseJsonc('{ "a": 1, }'));
});

test('scanFiles prints one IGNORE line per hit, naming file and line', () => {
  const files = { 'a.ts': `x\n// ${D}-next-line no-empty\n`, 'b.ts': 'clean\n' };
  assert.deepEqual(scanFiles(Object.keys(files), eslintDirectiveHits, (f) => files[f]), [`IGNORE a.ts:2 ${D}-next-line no-empty`]);
});
