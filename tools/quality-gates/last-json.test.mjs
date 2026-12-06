// Specs for last-json.mjs and lockfile.mjs (ENG-10142 review findings: CI wiring 2, F7).
// Run: node --test tools/quality-gates/
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lastJson } from './last-json.mjs';
import { isSingle, typescriptCopies } from './lockfile.mjs';

const report = { succeeded: true, details: [{ filePath: '/r/a.ts', line: 0 }], totalCount: 10, correctCount: 9 };

test('lastJson: the report alone parses, with nothing before it', () => {
  const { json, before } = lastJson(`${JSON.stringify(report, null, 2)}\n`, 'tool');
  assert.deepEqual(json, report);
  assert.deepEqual(before, []);
});

test('lastJson: warnings printed before the report are returned, not parsed', () => {
  const raw = `warning: unhandled node kind: 300 in a.ts:1:1\n\n${JSON.stringify(report, null, 2)}\n`;
  const { json, before } = lastJson(raw, 'tool');
  assert.equal(json.totalCount, 10);
  assert.deepEqual(before, ['warning: unhandled node kind: 300 in a.ts:1:1']);
});

test('lastJson: no report is the tool not running', () => {
  assert.throws(() => lastJson('Error: boom\n', 'type-coverage'), /type-coverage printed no JSON/);
});

test('typescriptCopies: one root copy is single', () => {
  const copies = typescriptCopies({ packages: { '': { name: 'backend' }, 'node_modules/typescript': { version: '6.0.3' } } });
  assert.deepEqual(copies, [{ path: 'node_modules/typescript', version: '6.0.3' }]);
  assert.ok(isSingle(copies));
});

test('typescriptCopies: a nested copy and an aliased copy are both found', () => {
  const copies = typescriptCopies({
    packages: {
      '': { name: 'backend' },
      'node_modules/typescript': { version: '6.1.0' },
      'node_modules/eslint-plugin-sonarjs/node_modules/typescript': { version: '6.0.3' },
      'node_modules/ts-old': { name: 'typescript', version: '5.9.3' },
    },
  });
  assert.equal(copies.length, 3);
  assert.ok(!isSingle(copies));
});

test('typescriptCopies: no root copy is not single, and a lockfile with no packages map is refused', () => {
  assert.ok(!isSingle(typescriptCopies({ packages: { '': {}, 'node_modules/a/node_modules/typescript': { version: '6.0.3' } } })));
  assert.throws(() => typescriptCopies({ lockfileVersion: 1, dependencies: {} }), /no `packages` map/);
});
