/**
 * The restart of a publish the backend gate stopped (ENG-11114).
 * Run: node --test scripts/restart-stopped-publish.node-test.mjs
 *
 * The defects these catch: a stopped publish that nobody starts again, and a
 * publish started again that failed for another reason, or that would stop again.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { DRY_RUN_TITLE, GATE_STEP, restartStopped } from "./restart-stopped-publish.mjs";

const BUILD = "c".repeat(40);
const SHA = "d".repeat(40);

/** GitHub with one publish run on `branch`, and none on the other. */
async function restart({ branch = "main", newer = [], brokenBranch, run = {}, failedStep = `${GATE_STEP}, before the build`, required = '["files.titles"]', capabilities = ["files.titles"] } = {}) {
  const posted = [];
  const lines = [];
  const github = async (method, path) => {
    if (method === "POST") {
      posted.push(path);
      return "";
    }
    const listed = /runs\?branch=(\w+)&/.exec(path)?.[1];
    if (listed !== undefined && listed === brokenBranch) throw new Error("GitHub answered 502");
    if (listed !== undefined && listed !== branch) return JSON.stringify({ workflow_runs: [] });
    if (listed === branch) {
      return JSON.stringify({
        workflow_runs: [...newer, { id: 7, event: "push", head_sha: SHA, status: "completed", conclusion: "failure", ...run }],
      });
    }
    if (path === "actions/runs/7/jobs") {
      return JSON.stringify({
        jobs: [{ steps: [{ name: "Checkout", conclusion: "success" }, { name: failedStep, conclusion: "failure" }] }],
      });
    }
    assert.equal(path, `contents/required-capabilities.json?ref=${SHA}`);
    return required;
  };
  const asked = [];
  const code = await restartStopped({
    github,
    ask: async (url) => {
      asked.push(url);
      return { build: BUILD, capabilities };
    },
    pause: async () => {},
    log: (line) => lines.push(line),
  });
  return { code, posted, asked: [...new Set(asked)], all: lines.join("\n") };
}

test("a stopped publish starts again once the backend has the name", async () => {
  const r = await restart();
  assert.deepEqual(r.posted, ["actions/runs/7/rerun-failed-jobs"]);
});

// The defect: a staging publish waits for production's backend, or the reverse.
test("each branch asks its own backend", async () => {
  for (const [branch, url] of [
    ["main", "https://api.rockhopper.co/compatibility"],
    ["staging", "https://staging-api.rockhopper.co/compatibility"],
  ]) {
    const r = await restart({ branch });
    assert.deepEqual(r.posted, ["actions/runs/7/rerun-failed-jobs"]);
    assert.deepEqual(r.asked, [url]);
  }
});

// It publishes nothing, whether it ended well or failed at its first step.
test("a dry run that came later does not hide a stopped publish", async () => {
  for (const conclusion of ["success", "failure", "cancelled"]) {
    const dry = { id: 8, event: "workflow_dispatch", display_title: DRY_RUN_TITLE, head_sha: SHA, status: "completed", conclusion };
    assert.deepEqual((await restart({ newer: [dry] })).posted, ["actions/runs/7/rerun-failed-jobs"]);
  }
});

// The defect: the older version is published after the newer one, and takes the tag.
test("a newer publish started by hand, or whose commit is titled like a dry run, is not passed over", async () => {
  for (const by of [
    { event: "workflow_dispatch", display_title: "Publish by hand" },
    { event: "push", display_title: DRY_RUN_TITLE },
  ]) {
    const newer = { id: 8, head_sha: SHA, status: "in_progress", conclusion: null, ...by };
    assert.deepEqual((await restart({ newer: [newer] })).posted, []);
  }
});

test("a failure to look at main does not stop staging, and the job is red", async () => {
  const r = await restart({ branch: "staging", brokenBranch: "main" });
  assert.deepEqual(r.posted, ["actions/runs/7/rerun-failed-jobs"]);
  assert.equal(r.code, 1);
  assert.match(r.all, /main: COULD NOT LOOK: GitHub answered 502/);
});

test("not while the backend still lacks the name the STOPPED commit needs", async () => {
  const r = await restart({ capabilities: ["other.thing"] });
  assert.deepEqual(r.posted, []);
  assert.match(r.all, /does not have files\.titles/);
});

test("a publish that failed for another reason is left alone", async () => {
  const r = await restart({ failedStep: "Test" });
  assert.deepEqual(r.posted, []);
  assert.match(r.all, /another reason/);
});

test("a newer publish that succeeded, or is running, is left alone", async () => {
  assert.deepEqual((await restart({ run: { conclusion: "success" } })).posted, []);
  assert.deepEqual((await restart({ run: { status: "in_progress", conclusion: null } })).posted, []);
});

test("publish.yml names both checks so that the restart can find them", () => {
  const workflow = readFileSync(new URL("../.github/workflows/publish.yml", import.meta.url), "utf8");
  const names = [...workflow.matchAll(/^ {6}- name: (.+)$/gm)].map((m) => m[1]);
  const gates = names.filter((name) => name.startsWith(GATE_STEP));
  assert.equal(gates.length, 2);
  // Nothing between the second check and the publish: an npm version cannot be taken back.
  assert.equal(names[names.indexOf(gates[1]) + 1], "Publish to npm (Trusted Publishing + provenance)");
  assert.ok(names.indexOf(gates[0]) < names.indexOf("Install dependencies"));
  // Only a dry run gets the title, and it is the whole title.
  assert.match(workflow, new RegExp(`^run-name: .*'workflow_dispatch' && \\(inputs\\.dry_run && '${DRY_RUN_TITLE}' \\|\\| 'Publish by hand'\\) \\|\\| ''`, "m"));
  // Both ask production for `main` and staging for everything else.
  const asks = workflow.match(/BACKEND_OF: .*/g);
  assert.deepEqual(asks, Array(2).fill("BACKEND_OF: ${{ github.ref == 'refs/heads/main' && 'main' || 'staging' }}"));
});
