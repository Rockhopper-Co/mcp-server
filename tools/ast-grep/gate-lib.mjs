/**
 * Pure checks for tools/ast-grep/gate.mjs — ENG-10149, plan 131 (static quality gates) SP09. No I/O, so
 * gate-lib.test.mjs pins each one. Specs: node --test tools/ast-grep/
 *
 * - configProblems: sgconfig.yml may hold only ruleDirs and testConfigs at its top level; a rule file must
 *   carry `id` equal to its file name, `severity: error`, and no `ignores:` or `files:` key. Each refused
 *   form drops findings that no baseline entry would show (findings-baseline check.mjs NOT_REFUSED names
 *   `ignores:` and `severity: off` for ast-grep).
 * - parseSummary: ast-grep 0.51.3 `--inspect summary` writes `sg: summary|file: scannedFileCount=N,
 *   skippedFileCount=M` and `sg: summary|rule: effectiveRuleCount=N,skippedRuleCount=M` to stderr.
 * - parseTestRun: `ast-grep test` prints `Running N tests` (one per test file) and `test result: ok. P
 *   passed; F failed;`.
 * - applyAllowlist: drops the findings tools/ast-grep/allowlist.json names; an entry that drops nothing is
 *   STALE and fails, so the list can only describe code that exists.
 */

const SGCONFIG_KEYS = ['ruleDirs', 'testConfigs'];
const collapse = (text) => text.replace(/\s+/g, ' ').trim();

/** Top-level YAML keys of `text`, in order: a non-indented `key:` line outside comments. */
function topLevelKeys(text) {
  return text
    .split(/\r?\n/)
    .map((line) => /^([A-Za-z_][\w-]*)\s*:/.exec(line)?.[1])
    .filter(Boolean);
}

/** Problems with sgconfig.yml's text; [] when only the allowed keys are present. */
export function sgconfigProblems(text) {
  return topLevelKeys(text)
    .filter((key) => !SGCONFIG_KEYS.includes(key))
    .map((key) => `sgconfig.yml holds top-level key \`${key}\`; only ${SGCONFIG_KEYS.join(' and ')} are allowed`);
}

/** Problems with one rule file; `stem` is its file name without `.yml`. */
export function ruleProblems(text, stem) {
  const problems = [];
  const keys = topLevelKeys(text);
  for (const key of ['ignores', 'files']) {
    if (keys.includes(key)) problems.push(`${stem}.yml holds \`${key}:\`, which drops files from the rule unseen`);
  }
  const id = /^id:\s*(\S+)\s*$/m.exec(text)?.[1];
  if (id !== stem) problems.push(`${stem}.yml has id \`${id ?? 'none'}\`; the id must equal the file name`);
  const severities = [...text.matchAll(/^\s*severity:\s*(\S+)\s*$/gm)].map((m) => m[1]);
  if (severities.length !== 1 || severities[0] !== 'error') {
    problems.push(`${stem}.yml has severity ${severities.join(', ') || 'none'}; exactly one \`severity: error\` is required`);
  }
  return problems;
}

/** { files: {scanned, skipped}, rules: {effective, skipped} } from the --inspect summary lines, null when absent. */
export function parseSummary(stderr) {
  const file = /summary\|file: scannedFileCount=(\d+),skippedFileCount=(\d+)/.exec(stderr);
  const rule = /summary\|rule: effectiveRuleCount=(\d+),skippedRuleCount=(\d+)/.exec(stderr);
  return {
    files: file ? { scanned: Number(file[1]), skipped: Number(file[2]) } : null,
    rules: rule ? { effective: Number(rule[1]), skipped: Number(rule[2]) } : null,
  };
}

/** { running, passed, failed } from `ast-grep test` output; each null when its line is absent. */
export function parseTestRun(stdout) {
  const running = /Running (\d+) tests?/.exec(stdout);
  const result = /test result: \w+\. (\d+) passed; (\d+) failed;/.exec(stdout);
  return {
    running: running ? Number(running[1]) : null,
    passed: result ? Number(result[1]) : null,
    failed: result ? Number(result[2]) : null,
  };
}

/** Shape problems with the parsed allowlist; `rules` is the set of known rule ids. */
export function allowlistProblems(parsed, rules) {
  if (!parsed || !Array.isArray(parsed.entries)) return ['allowlist.json has no `entries` array'];
  const problems = [];
  const seen = new Set();
  parsed.entries.forEach((entry, i) => {
    const at = `allowlist entry ${i + 1}`;
    if (!rules.has(entry?.rule)) problems.push(`${at} names unknown rule \`${entry?.rule}\``);
    if (typeof entry?.file !== 'string' || !entry.file.startsWith('src/')) problems.push(`${at} needs a \`file\` under src/`);
    if (typeof entry?.reason !== 'string' || entry.reason.trim().length < 10) problems.push(`${at} needs a \`reason\``);
    if (entry?.match !== undefined && (typeof entry.match !== 'string' || !entry.match.trim())) {
      problems.push(`${at} has an empty \`match\``);
    }
    const key = `${entry?.rule}|${entry?.file}|${entry?.match ?? '*'}`;
    if (seen.has(key)) problems.push(`${at} repeats an earlier entry`);
    seen.add(key);
  });
  return problems;
}

/** Whether `entry` covers `finding` ({ ruleId, file, text }). */
function covers(entry, finding) {
  if (entry.rule !== finding.ruleId) return false;
  const file = finding.file.replace(/\\/g, '/').replace(/^\.\//, '');
  const inFile = entry.file.endsWith('/') ? file.startsWith(entry.file) : file === entry.file;
  return inFile && (entry.match === undefined || collapse(entry.match) === collapse(finding.text));
}

/** { kept, dropped, stale }: findings no entry covers, the count each entry dropped, and entries that dropped none. */
export function applyAllowlist(findings, entries) {
  const dropped = entries.map(() => 0);
  const kept = [];
  for (const finding of findings) {
    const at = entries.findIndex((entry) => covers(entry, finding));
    if (at === -1) kept.push(finding);
    else dropped[at] += 1;
  }
  return { kept, dropped, stale: entries.filter((_, i) => dropped[i] === 0) };
}

/** Whether git path `path` is a file the scan should read: a .ts under src that is not a spec or test. */
export const scanned = (path) => path.startsWith('src/') && path.endsWith('.ts') && !/\.(spec|test)\.ts$/.test(path);
