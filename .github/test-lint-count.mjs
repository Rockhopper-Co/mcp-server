// Throwaway: count test-lint rule hits on this branch only; never merges.
// Lints the Vitest test-file glob with the full eslint.config.js and prints, for each
// counted rule, its hit count and every file:line. The control file holds one planted
// violation per rule (LINT-COUNT-PLANT); its hits print apart, so a real zero is trusted
// only when the same rule fired on the control. Writes nothing: no --suppress-all, no
// fix, and eslint-suppressions.json is read by nobody here.
import { ESLint } from "eslint";
import { relative } from "node:path";

const RULES = [
  "vitest/valid-expect",
  "vitest/no-conditional-expect",
  "vitest/no-focused-tests",
  "vitest/expect-expect",
  "@typescript-eslint/no-floating-promises",
];
const GLOBS = ["src/**/*.{test,spec}.ts"];
const CONTROL = "src/__tests__/unit/test-lint-control.test.ts";
const SAMPLES = [CONTROL, "src/__tests__/server.test.ts", "src/__tests__/e2e/mcp-in-memory.e2e.test.ts", "src/tools/__tests__/google-enroll.test.ts"];
const SEV = ["off", "warn", "error"];

const cwd = process.cwd();
const eslint = new ESLint({ cwd, errorOnUnmatchedPattern: false });

for (const file of SAMPLES) {
  const config = await eslint.calculateConfigForFile(file);
  const line = RULES.map((r) => {
    const v = config.rules?.[r];
    const sev = Array.isArray(v) ? v[0] : v;
    return `${r}=${typeof sev === "number" ? SEV[sev] : (sev ?? "ABSENT")}`;
  }).join(" ");
  console.log(`CONFIG ${file} ${line}`);
}

const results = await eslint.lintFiles(GLOBS);
const hits = new Map(RULES.map((r) => [r, []]));
const control = new Map(RULES.map((r) => [r, 0]));
let fatal = 0;
for (const result of results) {
  const file = relative(cwd, result.filePath);
  for (const m of result.messages) {
    if (m.fatal) {
      fatal += 1;
      console.log(`FATAL ${file}:${m.line ?? 0} ${m.message}`);
      continue;
    }
    if (!hits.has(m.ruleId)) continue;
    if (file === CONTROL) control.set(m.ruleId, control.get(m.ruleId) + 1);
    else hits.get(m.ruleId).push(`${file}:${m.line}:${m.column} ${m.message.replace(/\s+/g, " ")}`);
  }
}

console.log(`LINTED files=${results.length} fatal=${fatal} control_present=${results.some((r) => relative(cwd, r.filePath) === CONTROL)}`);
for (const rule of RULES) {
  const list = hits.get(rule);
  const files = new Set(list.map((h) => h.split(":")[0])).size;
  console.log(`COUNT rule=${rule} hits=${list.length} files=${files} control_hits=${control.get(rule)}`);
}
for (const rule of RULES) {
  console.log(`=== ${rule}`);
  for (const h of hits.get(rule)) console.log(`HIT ${rule} ${h}`);
}
console.log(
  "NOTE scope: src/**/*.{test,spec}.ts only (the Vitest include, less .tsx, of which there are none). " +
    "tools/**/*.test.mjs run under node --test and are not counted.",
);
const blind = RULES.filter((r) => control.get(r) === 0);
console.log(`TEST_LINT_COUNT VERDICT=${blind.length || fatal ? "INSTRUMENT_FAULT" : "RAN"}${blind.length ? ` control_zero=${blind.join(",")}` : ""}`);
process.exitCode = blind.length || fatal ? 1 : 0;
