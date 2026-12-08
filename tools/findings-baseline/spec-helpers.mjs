// Helpers shared by the findings-baseline specs (check.test.mjs, adapters.test.mjs). Not a test file:
// `node --test <dir>` picks up *.test.mjs only. Every temporary directory is removed after the file runs.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after } from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const CHECK = join(HERE, 'check.mjs');
export const FIXTURES = join(HERE, 'fixtures');
export const fixture = (name) => readFileSync(join(FIXTURES, name), 'utf8');
// Independent of shared.mjs on purpose: the spec re-derives the hash rather than importing it.
export const h = (text) => createHash('sha256').update(text.replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 12);

const dirs = [];
after(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

export function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'findings-baseline-'));
  dirs.push(dir);
  return dir;
}

/** A temporary directory holding `files` ({ relativePath: text }); returns its path. */
export function writeTree(files) {
  const root = tempDir();
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

/** text with `from` replaced by `to`, asserting it changed, so a fixture edit can never be a silent no-op. */
export function mustReplace(text, from, to) {
  const out = text.replace(from, to);
  assert.notEqual(out, text, `the fixture no longer holds ${JSON.stringify(from)}, so the edit would change nothing`);
  return out;
}

export const cli = (args) => spawnSync(process.execPath, [CHECK, ...args], { encoding: 'utf8' });

/** Runs the CLI on findingsText (null: no file) against baseline (null: none); extra args go last. */
export function run(tool, findingsText, baseline, extra = []) {
  const dir = tempDir();
  const findingsPath = join(dir, 'findings.json');
  if (findingsText !== null) writeFileSync(findingsPath, findingsText);
  // No baseline: point at a directory that does not exist yet, so the seed must create it.
  const where = baseline ? join(dir, `${tool}.json`) : join(dir, 'baseline', `${tool}.json`);
  if (baseline) writeFileSync(where, JSON.stringify({ tool, findings: baseline }));
  const res = cli([tool, findingsPath, '--baseline', where, ...extra]);
  const lines = res.stdout.split('\n').filter((l) => l.startsWith('FINDINGS '));
  assert.equal(lines.length, 1, `exactly one FINDINGS line expected, stdout:\n${res.stdout}${res.stderr}`);
  const counts = Object.fromEntries(lines[0].split(' ').slice(1).map((kv) => kv.split('=')));
  return { ...res, counts, dir, where };
}

export const sameCounts = (counts, expected) =>
  assert.deepEqual(
    { ...counts },
    Object.fromEntries(Object.entries(expected).map(([k, v]) => [k, String(v)])),
  );
