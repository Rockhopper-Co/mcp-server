/**
 * The JSON document at the end of a tool's stdout — ENG-10142 review (CI wiring) finding 2.
 *
 * type-coverage `--json-output` prints its report last, as `JSON.stringify(output, null, 2)` (type-coverage
 * 2.31.2 dist/index.js `printOutput`), but type-coverage-core can print `warning: unhandled node kind ...`
 * to stdout first (dist/checker.js:664). Parsing all of stdout as one document turned one such warning into
 * a gate error. The report starts at the last line that is exactly `{`, because a pretty-printed object's
 * nested braces are always indented.
 *
 * Returns { json, before }, `before` being the non-blank lines ahead of the report. Throws when there is no
 * such line or the rest does not parse: the tool did not run.
 */
export function lastJson(raw, tool) {
  const lines = raw.split('\n');
  const start = lines.lastIndexOf('{');
  if (start === -1) throw new Error(`${tool} printed no JSON; the tool did not run: ${raw.slice(0, 500)}`);
  return { json: JSON.parse(lines.slice(start).join('\n')), before: lines.slice(0, start).filter((line) => line.trim()) };
}
