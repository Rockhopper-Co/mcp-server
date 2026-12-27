#!/usr/bin/env node
/**
 * ENG-11114: starts a publish again that `check-backend-capabilities.mjs`
 * stopped, once the backend has what that commit needs. Nobody presses anything.
 *
 *     GITHUB_REPOSITORY=owner/name GITHUB_TOKEN=... node scripts/restart-stopped-publish.mjs
 *
 * It runs here, on a timer, and not from the backend's deploy: here the job's
 * own token may start a run of this repository, so no credential is stored
 * anywhere else.
 *
 * It looks at the newest real publish of `main` and of `staging` only. One that
 * failed for another reason is left alone. A dry run publishes nothing, so it is
 * passed over. What goes wrong with one branch does not stop the other.
 */
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { askBackend, BACKENDS, parseRequired, runGate } from "./check-backend-capabilities.mjs";

/** How the names of both check steps in `publish.yml` start. */
export const GATE_STEP = "Backend gate";

/** The step in `publish.yml` that runs in a dry run and in no other. */
export const DRY_RUN_STEP = "Publish dry-run";
const RECENT_RUNS = 10;

const stepsOf = async (github, run) =>
  JSON.parse(await github("GET", `actions/runs/${run.id}/jobs`)).jobs.flatMap((job) => job.steps ?? []);

/** The newest run that was to publish, with its steps. */
async function newestPublish(github, branch) {
  const listed = await github(
    "GET",
    `actions/workflows/publish.yml/runs?branch=${branch}&per_page=${RECENT_RUNS}`,
  );
  for (const run of JSON.parse(listed).workflow_runs) {
    // Only a run started by hand can be a dry run.
    if (run.event !== "workflow_dispatch") return { run, steps: null };
    const steps = await stepsOf(github, run);
    const dry = steps.some((step) => step.name === DRY_RUN_STEP && step.conclusion !== "skipped");
    if (!dry) return { run, steps };
  }
  return null;
}

async function restartBranch({ branch, github, ask, pause, log }) {
  const newest = await newestPublish(github, branch);
  if (newest?.run.status !== "completed" || newest.run.conclusion !== "failure") {
    log(`${branch}: the newest publish did not fail.`);
    return;
  }
  const { run } = newest;
  const steps = newest.steps ?? (await stepsOf(github, run));
  if (!steps.some((step) => step.conclusion === "failure" && step.name.startsWith(GATE_STEP))) {
    log(`${branch}: run ${run.id} failed for another reason. Left alone.`);
    return;
  }
  // The list of the commit that was stopped, not of the branch this runs on.
  const required = parseRequired(
    await github("GET", `contents/required-capabilities.json?ref=${run.head_sha}`),
  );
  const code = await runGate({ branch, required, waitMs: 0, ask, pause, clock: Date.now, log });
  if (code !== 0) {
    log(`${branch}: run ${run.id} would stop again. Left for the next look.`);
    return;
  }
  await github("POST", `actions/runs/${run.id}/rerun-failed-jobs`);
  log(`${branch}: run ${run.id} started again.`);
}

/**
 * Returns the exit code. `github(method, path)` answers the body as text, and
 * throws on a refusal.
 */
export async function restartStopped({ github, ask, pause, log }) {
  let code = 0;
  for (const branch of BACKENDS.keys()) {
    try {
      await restartBranch({ branch, github, ask, pause, log });
    } catch (error) {
      code = 1;
      log(`${branch}: COULD NOT LOOK: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return code;
}

async function callGitHub(method, path) {
  const response = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}/${path}`, {
    method,
    headers: {
      accept: path.startsWith("contents/") ? "application/vnd.github.raw+json" : "application/vnd.github+json",
      authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
    },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`GitHub answered ${response.status} to ${method} ${path}`);
  return response.text();
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await restartStopped({
    github: callGitHub,
    ask: askBackend,
    pause: (ms) =>
      new Promise((resolve) => {
        setTimeout(resolve, ms);
      }),
    log: (line) => console.log(line),
  });
}
