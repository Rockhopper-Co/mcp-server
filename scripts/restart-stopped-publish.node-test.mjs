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

import { GATE_STEP, restartStopped } from "./restart-stopped-publish.mjs";

const BUILD = "c".repeat(40);
const SHA = "d".repeat(40);

/** GitHub with one publish run on `main`, and none on `staging`. */
async function restart({ run = {}, failedStep = `${GATE_STEP}, before the build`, required = '["files.titles"]', capabilities = ["files.titles"] } = {}) {
  const posted = [];
  const lines = [];
  const github = async (method, path) => {
    if (method === "POST") {
      posted.push(path);
      return "";
    }
    if (path.includes("branch=staging")) return JSON.stringify({ workflow_runs: [] });
    if (path.includes("branch=main")) {
      return JSON.stringify({
        workflow_runs: [{ id: 7, head_sha: SHA, status: "completed", conclusion: "failure", ...run }],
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
  await restartStopped({
    github,
    ask: async () => ({ build: BUILD, capabilities }),
    pause: async () => {},
    log: (line) => lines.push(line),
  });
  return { posted, all: lines.join("\n") };
}

test("a stopped publish starts again once the backend has the name", async () => {
  const r = await restart();
  assert.deepEqual(r.posted, ["actions/runs/7/rerun-failed-jobs"]);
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
});
