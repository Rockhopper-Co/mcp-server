/**
 * ESLint's JSON results against eslint-suppressions.json — ENG-10142 review finding F6.
 *
 * The CLI names neither the stale entry nor the file it belongs to: on an unused suppression it prints one
 * sentence and sends the list to debug output (eslint 10.16.0 lib/cli.js:497-506). So the gate runs ESLint
 * with `--format json --pass-on-unpruned-suppressions` and works the verdict out here, mirroring
 * `SuppressionsService.applySuppressions` (lib/services/suppressions-service.js:150-205):
 * - a rule's errors in a file are counted from `messages` plus the `suppressedMessages` ESLint moved there
 *   for the file (`suppressions[].kind === "file"`); an inline `eslint-disable` (kind "directive") is not;
 * - count above the entry: ESLint suppresses none of them, so each is still in `messages` and prints NEW;
 * - count below the entry, or zero: STALE, the count comes down;
 * - an entry for a file ESLint did not lint: STALE with reason=not-linted. ESLint never checks those
 *   (`applySuppressions` skips files it was not given), so a deleted file, a renamed one, one moved to a
 *   `*.serial-spec.ts` name or one added to eslint.config.mjs `ignores` would otherwise keep its counts.
 */
import { relative, sep } from 'node:path';

const relPath = (root, file) => relative(root, file).split(sep).join('/');
const bump = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);

/**
 * { linted, files: [path], fresh: [{ file, rule, line, column, message }], warnings,
 *   over: [{ file, rule, count, found }], stale: [{ file, rule, count, found, reason }] }
 */
export function analyse(results, suppressions, root) {
  if (!Array.isArray(results)) throw new Error('ESLint JSON output is not an array of results');
  const counts = new Map();
  const fresh = [];
  let warnings = 0;
  for (const result of results) {
    const file = relPath(root, result.filePath);
    const byRule = new Map();
    for (const m of result.messages ?? []) {
      if (m.severity === 1) warnings += 1;
      if (m.severity !== 2) continue;
      fresh.push({ file, rule: m.ruleId ?? 'parse-error', line: m.line, column: m.column, message: m.message });
      if (m.ruleId) bump(byRule, m.ruleId);
    }
    for (const m of result.suppressedMessages ?? []) {
      if (m.severity === 2 && m.ruleId && m.suppressions?.some((s) => s.kind === 'file')) bump(byRule, m.ruleId);
    }
    counts.set(file, byRule);
  }
  const over = [];
  const stale = [];
  for (const [file, rules] of Object.entries(suppressions)) {
    const byRule = counts.get(file);
    for (const [rule, { count }] of Object.entries(rules)) {
      if (!byRule) {
        stale.push({ file, rule, count, found: 0, reason: 'not-linted' });
        continue;
      }
      const found = byRule.get(rule) ?? 0;
      if (found < count) stale.push({ file, rule, count, found, reason: 'fewer' });
      else if (found > count) over.push({ file, rule, count, found });
    }
  }
  return { linted: counts.size, files: [...counts.keys()], fresh, warnings, over, stale };
}

/** Entries the pull request's suppressions hold above the base's, base files followed through renames. */
export function raisedOverBase(head, base, renames = new Map()) {
  const baseByFile = new Map();
  for (const [file, rules] of Object.entries(base)) baseByFile.set(renames.get(file) ?? file, rules);
  const raised = [];
  for (const [file, rules] of Object.entries(head)) {
    for (const [rule, { count }] of Object.entries(rules)) {
      const was = baseByFile.get(file)?.[rule]?.count ?? 0;
      if (count > was) raised.push({ file, rule, base: was, head: count });
    }
  }
  return raised;
}

/** Throws unless `parsed` is file -> rule -> { count: positive integer }. */
export function requireSuppressions(parsed, name) {
  const bad = (why) => new Error(`${name} is not an object of file -> rule -> {count}: ${why}`);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw bad('not an object');
  for (const [file, rules] of Object.entries(parsed)) {
    if (rules === null || typeof rules !== 'object' || Array.isArray(rules)) throw bad(file);
    for (const [rule, entry] of Object.entries(rules)) {
      if (!Number.isInteger(entry?.count) || entry.count < 1) throw bad(`${file} ${rule}`);
    }
  }
  return parsed;
}

/** The printable lines for an analysis: NEW, OVER and STALE, each naming its rule and file. */
export function reportLines(a, suppressionsFile) {
  const lines = [];
  for (const f of a.fresh) lines.push(`NEW rule=${f.rule} file=${f.file}:${f.line}:${f.column} ${f.message}`);
  for (const o of a.over) {
    lines.push(`OVER rule=${o.rule} file=${o.file} baseline=${o.count} found=${o.found} (all ${o.found} print as NEW above)`);
  }
  for (const s of a.stale) {
    const fix = s.reason === 'not-linted' ? 'delete the entry' : s.found ? `lower its count to ${s.found}` : 'delete the entry';
    const why = s.reason === 'not-linted' ? 'reason=not-linted (deleted, renamed, or outside the linted files)' : `found=${s.found}`;
    lines.push(`STALE rule=${s.rule} file=${s.file} baseline=${s.count} ${why}: ${fix} in ${suppressionsFile}`);
  }
  return lines;
}
