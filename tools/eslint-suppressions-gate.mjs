#!/usr/bin/env node
/**
 * `npm run lint:eslint` — ENG-10145, plan 131 (static quality gates) SP05, DESIGN D1. backend's
 * tools/eslint-suppressions-gate.mjs (ENG-10142) is the model, copied from addin's copy (ENG-10144) with this
 * header and the NOTE lines changed; the output lines are the same. `npm run lint` (tools/lint-gate.mjs) runs it.
 *
 * ESLint over the path package.json `lint:eslint` passes after this script's name (`src/`, the path `lint`
 * always linted), with the existing findings held in `eslint-suppressions.json` (ESLint 10 bulk
 * suppressions), so sonarjs, `no-console` and `no-empty` gate new code from the first day. `no-console` was
 * off before plan 131; `no-empty` (`allowEmptyCatch: false`) was already `error` from `js.configs.recommended`.
 *
 * - File present: `eslint --format json --pass-on-unpruned-suppressions` into a temporary file, read by
 *   tools/quality-gates/eslint-report.mjs, which prints every NEW finding and every STALE or OVER entry by
 *   rule and file (the CLI names none of them). An entry for a file ESLint did not lint is STALE too.
 * - File absent: `eslint --suppress-all --suppressions-location eslint-suppressions.seed.json`, then
 *   VERDICT=NO_BASELINE. The workflow uploads the seed as the `plan131-seeds` artifact and it is committed
 *   as eslint-suppressions.json. A distinct seed name keeps a laptop run from writing a file the check path
 *   would accept. Seeded in CI, never on a laptop.
 * - Against the base branch (tools/quality-gates/base.mjs): fails on a count raised or an entry added over
 *   the base's copy (RAISED), and on deleting the file while the base holds one.
 * - Inline ignores: fails on a directive naming no rule or naming `no-empty` or a `sonarjs/` rule
 *   (tools/quality-gates/refusals.mjs, vendored unchanged), and on one naming `no-console` (below: this
 *   repository turned `no-console` on in this change, so it is a gated rule here, which backend's is not).
 *
 * Output: NOTE lines; IGNORE, RAISED, NEW, OVER and STALE lines; one ESLINT_SUPPRESSIONS line with
 * VERDICT=PASS|FAIL|NO_BASELINE and every reason. Exit 0 on PASS, else 1.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { absentNote, changesSince, noBaseNote, readAtBase } from "./quality-gates/base.mjs";
import { analyse, raisedOverBase, reportLines, requireSuppressions } from "./quality-gates/eslint-report.mjs";
import { eslintDirectiveHits, scanFiles } from "./quality-gates/refusals.mjs";
import { saveFindings } from "./reviewdog/save.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FILE = "eslint-suppressions.json";
const SEED = "eslint-suppressions.seed.json";
const ESLINT_BIN = join(ROOT, "node_modules", "eslint", "bin", "eslint.js");
// The paths and flags package.json `lint:eslint` passes, unchanged.
const ESLINT_ARGS = process.argv.slice(2);

const NOTES = [
  `NOTE ${FILE} counts findings per file and rule; it does not identify them. Fixing one finding and adding ` +
    "another of the same rule in the same file passes.",
  `NOTE scope: ${ESLINT_ARGS.join(" ")}, specs included. sonarjs, no-console and no-empty apply to ` +
    "src/**/*.ts, every file linted; nothing outside src/ is linted: tools/ and scripts/ are not.",
  "NOTE not refused, so a finding they drop still passes: an inline disable naming any rule other than " +
    "no-console, no-empty and sonarjs/*; a rule turned off, or a file holding no suppressions added to " +
    "`ignores`, in eslint.config.js; the paths package.json `lint:eslint` passes; this gate's own flags.",
];

// refusals.mjs refuses no-empty and sonarjs/* and reads directives this way; `no-console` is refused the
// same way here: the rule list before a ` -- ` description, up to a block comment's end.
const DIRECTIVE = /(\/\/|\/\*)\s*(eslint-disable-next-line|eslint-disable-line|eslint-disable|eslint)(?=\s|\*\/|$)(.*)$/;
const GATED_HERE = new Set(["no-console"]);

function rulesNamed(kind, rest, inlineConfig) {
  let body = kind === "/*" ? rest.split("*" + "/")[0] : rest;
  body = body.split(/\s-{2,}\s/)[0];
  if (inlineConfig) return [...body.matchAll(/([@\w][\w@/.-]*)\s*:/g)].map((m) => m[1]);
  return body
    .split(",")
    .map((rule) => rule.trim().split(/\s+/)[0])
    .filter(Boolean);
}

/** [{ line, what }] for each directive naming a rule only this repository gates. */
function gatedHereHits(text) {
  const hits = [];
  text.split("\n").forEach((line, i) => {
    const found = line.match(DIRECTIVE);
    if (!found) return;
    const [, kind, directive, rest] = found;
    const named = rulesNamed(kind, rest, directive === "eslint").filter((rule) => GATED_HERE.has(rule));
    if (named.length) hits.push({ line: i + 1, what: `${directive} ${named.join(", ")}` });
  });
  return hits;
}

const directiveHits = (text) => [...eslintDirectiveHits(text), ...gatedHereHits(text)];
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

function runEslint(extra) {
  if (!ESLINT_ARGS.some((arg) => !arg.startsWith("-"))) {
    throw new Error("no path to lint: package.json `lint:eslint` passes the paths after this script's name");
  }
  const out = join(mkdtempSync(join(tmpdir(), "eslint-")), "eslint.json");
  const result = spawnSync(process.execPath, [ESLINT_BIN, ...ESLINT_ARGS, "--format", "json", "--output-file", out, ...extra], {
    cwd: ROOT,
    stdio: ["ignore", "inherit", "inherit"],
  });
  if (result.error) throw result.error;
  if (!existsSync(out)) throw new Error(`eslint exited ${result.status} and wrote no JSON; it did not run`);
  const results = readJson(out);
  saveFindings("eslint.json", JSON.stringify(results));
  return { status: result.status, results };
}

function verdict(fields, final, reasons = []) {
  const counts = Object.entries(fields)
    .map(([k, v]) => `${k}=${v}`)
    .join(" ");
  console.log(`ESLINT_SUPPRESSIONS ${counts} VERDICT=${final}${reasons.length ? ` reason=${reasons.join(",")}` : ""}`);
  return final === "PASS" ? 0 : 1;
}

/** IGNORE lines over the files ESLint linted; returns how many. */
function refuseIgnores(files) {
  const lines = scanFiles(files, directiveHits, (file) => readFileSync(join(ROOT, file), "utf8"));
  for (const line of lines) console.log(line);
  if (lines.length) console.log("  Remove the directive(s): an existing finding belongs in the suppressions file, a new one gets fixed.");
  return lines.length;
}

function seed(base) {
  if (base.state === "present") {
    console.log(`ERROR ${base.ref} holds ${FILE} and this branch deleted it. Restore it: a baseline is never re-seeded.`);
    return verdict({}, "FAIL", ["baseline-deleted"]);
  }
  rmSync(join(ROOT, SEED), { force: true });
  const { status, results } = runEslint(["--suppress-all", "--suppressions-location", SEED]);
  const ignores = refuseIgnores(analyse(results, {}, ROOT).files);
  if (status !== 0 || !existsSync(join(ROOT, SEED))) {
    console.log(`ERROR eslint --suppress-all exited ${status} and ${SEED} ${existsSync(join(ROOT, SEED)) ? "exists" : "was not written"}.`);
    return verdict({ linted: results.length, eslint_exit: status }, "FAIL", ["seed-failed"]);
  }
  const s = requireSuppressions(readJson(join(ROOT, SEED)), SEED);
  const byRule = new Map();
  let total = 0;
  for (const rules of Object.values(s)) {
    for (const [rule, { count }] of Object.entries(rules)) {
      byRule.set(rule, (byRule.get(rule) ?? 0) + count);
      total += count;
    }
  }
  for (const [rule, count] of [...byRule].sort((a, b) => b[1] - a[1])) console.log(`SEED rule=${rule} count=${count}`);
  console.log(
    `SEED no ${FILE} was committed. Wrote ${total} suppression(s) over ${Object.keys(s).length} file(s) to ${SEED}: ` +
      `upload it as an artifact, check every rule above is one this change turned on, then commit it as ${FILE}.`,
  );
  const fields = { linted: results.length, files: Object.keys(s).length, rules: byRule.size, suppressed: total, ignores };
  return verdict(fields, ignores ? "FAIL" : "NO_BASELINE", ignores ? ["ignore"] : []);
}

function check(base) {
  const suppressions = requireSuppressions(readJson(join(ROOT, FILE)), FILE);
  const { status, results } = runEslint(["--pass-on-unpruned-suppressions"]);
  const a = analyse(results, suppressions, ROOT);
  for (const line of reportLines(a, FILE)) console.log(line);
  const reasons = [];
  if (a.fresh.length) {
    console.log(`  Fix the NEW finding(s). ${FILE} only shrinks; it never takes new entries.`);
    reasons.push("new");
  }
  if (a.stale.length) reasons.push("stale");
  const ignores = refuseIgnores(a.files);
  if (ignores) reasons.push("ignore");
  let raised = 0;
  if (base.state === "present") {
    const baseSuppressions = requireSuppressions(JSON.parse(base.text), `${base.ref}:${FILE}`);
    for (const r of raisedOverBase(suppressions, baseSuppressions, changesSince(base.commit, { cwd: ROOT }).renames)) {
      console.log(`RAISED rule=${r.rule} file=${r.file} base=${r.base} head=${r.head}: ${FILE} never takes a count above ${base.ref}'s`);
      raised += 1;
    }
    if (raised) reasons.push("raised");
  }
  // exit 1 means errors remain and 0 means none (--pass-on-unpruned-suppressions takes stale entries out of
  // the exit code); anything else, or an exit that disagrees with the JSON, is ESLint failing, not a finding.
  if (status !== (a.fresh.length ? 1 : 0)) {
    console.log(`ERROR eslint exited ${status} with ${a.fresh.length} unsuppressed error(s) in its JSON.`);
    reasons.push("eslint-error");
  }
  if (a.linted === 0) {
    console.log("ERROR eslint linted no file.");
    reasons.push("eslint-error");
  }
  const fields = {
    linted: a.linted,
    new: a.fresh.length,
    stale: a.stale.length,
    over: a.over.length,
    raised,
    ignores,
    warnings: a.warnings,
    eslint_exit: status,
  };
  return verdict(fields, reasons.length ? "FAIL" : "PASS", reasons);
}

for (const line of NOTES) console.log(line);
let code;
try {
  const base = readAtBase(FILE, { cwd: ROOT });
  if (base.state === "no-base") console.log(noBaseNote(FILE, base));
  if (base.state === "absent") console.log(absentNote(FILE, base));
  code = existsSync(join(ROOT, FILE)) ? check(base) : seed(base);
} catch (error) {
  console.log(`ERROR ${error.message}`);
  code = verdict({}, "FAIL", ["gate-error"]);
}
// exitCode, never process.exit(): exiting early can cut off stdout written to a pipe.
process.exitCode = code;
