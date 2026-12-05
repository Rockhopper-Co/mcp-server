#!/usr/bin/env node
/**
 * VENDORED unchanged into backend, frontend, addin, admin, identity, mcp-gateway and mcp-server; backend's
 * copy is canonical. ENG-10151, plan 131 (static quality gates) SP11. Node built-ins only.
 *
 * Usage: node tools/reviewdog/rdjsonl.mjs <dir>
 * Reads what the gates saved in <dir> through tools/reviewdog/save.mjs and prints reviewdog's `rdjsonl`
 * (one diagnostic per line, https://github.com/reviewdog/reviewdog/tree/master/proto/rdf) on stdout:
 *   eslint.json      ESLint's JSON formatter output (the results array): every message with a line.
 *   ast-grep.jsonl   `ast-grep scan --json=stream`: one match per line; ast-grep counts from 0, rdf from 1.
 *   knip.json        `knip --reporter json`: the items that carry a line (a whole unused file has none).
 * A file that is absent is skipped; one that is present and does not parse fails with exit 1. The counts
 * go to stderr: `RDJSONL eslint=N ast-grep=N knip=N`. Paths are made relative to the working directory.
 *
 * What it does not say: which findings the gate's baseline already holds. reviewdog's
 * `-filter-mode=added` keeps only the lines the pull request added, so an old finding on an untouched line
 * is never commented, and a new one on an added line is.
 */
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';

const dir = process.argv[2];
if (!dir) {
  console.error('usage: rdjsonl.mjs <dir>');
  process.exit(2);
}

const rel = (path) => (isAbsolute(path) ? relative(process.cwd(), path) : path).split('\\').join('/');
const read = (name) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : null);
const diag = (path, line, column, message, severity, code, tool) => ({
  message,
  location: { path: rel(path), range: { start: { line, column: column ?? 1 } } },
  severity,
  source: { name: tool },
  ...(code ? { code: { value: code } } : {}),
});

function eslint(raw) {
  const out = [];
  for (const result of JSON.parse(raw)) {
    for (const m of result.messages) {
      if (!m.line) continue;
      out.push(diag(result.filePath, m.line, m.column, m.message, m.severity === 2 ? 'ERROR' : 'WARNING', m.ruleId, 'eslint'));
    }
  }
  return out;
}

function astGrep(raw) {
  return raw
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => {
      const m = JSON.parse(line);
      const severity = { error: 'ERROR', warning: 'WARNING' }[m.severity] ?? 'INFO';
      return diag(m.file, m.range.start.line + 1, m.range.start.column + 1, m.message ?? m.ruleId, severity, m.ruleId, 'ast-grep');
    });
}

function knip(raw) {
  const out = [];
  for (const entry of JSON.parse(raw).issues) {
    for (const [type, items] of Object.entries(entry)) {
      if (!Array.isArray(items)) continue;
      for (const item of items.flat()) {
        if (!item?.line) continue;
        out.push(diag(entry.file, item.line, item.col, `knip ${type}: ${item.name}`, 'WARNING', type, 'knip'));
      }
    }
  }
  return out;
}

const SOURCES = [
  ['eslint', 'eslint.json', eslint],
  ['ast-grep', 'ast-grep.jsonl', astGrep],
  ['knip', 'knip.json', knip],
];
const counts = [];
for (const [label, file, convert] of SOURCES) {
  const raw = read(file);
  const found = raw === null ? [] : convert(raw);
  for (const d of found) console.log(JSON.stringify(d));
  counts.push(`${label}=${raw === null ? 'absent' : found.length}`);
}
console.error(`RDJSONL ${counts.join(' ')}`);
