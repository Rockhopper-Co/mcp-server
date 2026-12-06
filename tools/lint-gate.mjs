#!/usr/bin/env node
/**
 * `npm run lint` — ENG-10145, plan 131 (static quality gates) SP05, ruling Q1 and DESIGN D2. addin's
 * tools/lint-gate.mjs (ENG-10144) is the model, copied with this header changed; the output lines are the same.
 *
 * Runs every lint gate to completion, in order, then fails if any one failed. `lint` was a single
 * `eslint src/` command; it is now this runner, because an `&&` chain stops at the first red:
 *   - every later gate then has NO verdict, which reads the same as a pass to anyone who does not count
 *     the verdict lines;
 *   - on the seeding run ESLint, knip and type-coverage each fail with VERDICT=NO_BASELINE, and all three
 *     seeds must come from ONE run (the workflow's `SEEDS found=3/3`); a chain would write one.
 * .github/workflows/pr-build-lint.yml `build-lint` runs `npm run lint` as one step on every pull request
 * into `dev`, and .github/workflows/epic-branch.yml `verify` on every pull request into `epic/**`. So the
 * property lives here.
 *
 * `lint:workflows` (ENG-10146, plan 131 SP06) is actionlint and zizmor over .github through
 * tools/workflow-lint/gate.mjs, vendored unchanged from backend; it writes two more seeds on its seeding run.
 *
 * The ESLint invocation `lint` used to be is `lint:eslint` (tools/eslint-suppressions-gate.mjs, with the
 * same path).
 *
 * `lint:quality-gate-specs` runs tools/quality-gates/*.test.mjs, vendored unchanged from backend, all of
 * them: knip.json here holds a top-level `entry`, the shape refusals.test.mjs reads.
 *
 * Output: each step's own output, a `LINT_GATE step=<script> exit=<n> seconds=<s>` line after each, then
 * `LINT_GATE steps=<n> failed=<n> VERDICT=PASS|FAIL [failed=<scripts>]`. Exit 0 on PASS, else 1.
 */
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
// Each is a package.json script, so one step is reproducible in one command.
const STEPS = [
  "lint:single-typescript",
  "lint:eslint",
  "lint:findings-baseline",
  "lint:quality-gate-specs",
  "lint:knip",
  "lint:type-coverage",
  "lint:workflows",
  "lint:ast-grep",
];
// npm sets npm_execpath when it runs this script; a direct `node tools/lint-gate.mjs` falls back to PATH.
const npm = process.env.npm_execpath
  ? { cmd: process.execPath, args: [process.env.npm_execpath] }
  : { cmd: process.platform === "win32" ? "npm.cmd" : "npm", args: [] };

const failed = [];
for (const step of STEPS) {
  const started = Date.now();
  const result = spawnSync(npm.cmd, [...npm.args, "run", "--silent", step], { cwd: ROOT, stdio: "inherit" });
  const exit = result.error ? `error:${result.error.message}` : (result.status ?? `signal:${result.signal}`);
  console.log(`LINT_GATE step=${step} exit=${exit} seconds=${((Date.now() - started) / 1000).toFixed(1)}`);
  if (exit !== 0) failed.push(step);
}
console.log(
  `LINT_GATE steps=${STEPS.length} failed=${failed.length} VERDICT=${failed.length ? "FAIL" : "PASS"}` +
    (failed.length ? ` failed=${failed.join(",")}` : ""),
);
process.exitCode = failed.length ? 1 : 0;
