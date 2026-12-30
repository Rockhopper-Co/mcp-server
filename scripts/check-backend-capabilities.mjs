#!/usr/bin/env node
/**
 * ENG-11114: stops this client's deploy while the backend it will talk to
 * cannot serve it. The client that is live stays live.
 *
 *     node scripts/check-backend-capabilities.mjs --branch <branch> --wait <seconds>
 *
 * `required-capabilities.json`, at the root of this repository, lists the names
 * this client cannot run without. The backend lists what it can do on
 * `GET /compatibility`. Every deploy runs this twice: first thing, and just
 * before it publishes, because the backend can roll back in between.
 *
 * It continues when every spaced sample has every name and all of them come
 * from one build. Otherwise it waits, then stops.
 *
 * AN EMPTY LIST PASSES AT ONCE, whatever the backend answers, even nothing: a
 * client that needs nothing cannot be missing anything.
 *
 * There is no way to skip it for `main` and `staging`. To ship without a
 * backend feature, take its name off the list, which says that the client works
 * without it.
 *
 * `BACKEND_GATE=STOPPED` is what a restart looks for, to tell a build this
 * stopped from one that failed for another reason. Do not reword it.
 *
 * The same file is in frontend, addin, admin, mcp-server and mcp-gateway. A
 * check on the pull request into `main` compares each copy with mcp-server's.
 */
import { readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

/** Which backend a branch's deploy talks to. Every other branch is a preview. */
export const BACKENDS = new Map([
  ["main", "https://api.rockhopper.co/compatibility"],
  ["staging", "https://staging-api.rockhopper.co/compatibility"],
]);

/**
 * Ten samples over 54 s, to meet an old container during a backend rollout.
 * This lowers the risk and does not remove it: production's load balancer sends
 * each request to the container with the least work, so a busy old one can be
 * missed. The second check, after the build, looks again some minutes later.
 */
export const SAMPLES = 10;
const BETWEEN_SAMPLES_MS = 6_000;
const WINDOW_MS = (SAMPLES - 1) * BETWEEN_SAMPLES_MS;
export const WAIT_BETWEEN_MS = 15_000;
const REQUEST_TIMEOUT_MS = 10_000;

const COMMIT = /^[0-9a-f]{40}$/;
const NAME = /^[a-z0-9-]+\.[a-z0-9-]+$/;

const messageOf = (error) => (error instanceof Error ? error.message : String(error));

export function parseRequired(text) {
  let names;
  try {
    names = JSON.parse(text);
  } catch (error) {
    throw new Error(`required-capabilities.json is not JSON: ${messageOf(error)}`, { cause: error });
  }
  if (!Array.isArray(names) || !names.every((name) => typeof name === "string" && NAME.test(name))) {
    throw new Error('required-capabilities.json must be a list of names such as "compatibility.strict-fields"');
  }
  return names;
}

/** One answer. Throws, with the reason, on anything that is not one. */
export async function askBackend(url) {
  let response;
  let text;
  try {
    response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    text = await response.text();
  } catch (error) {
    const cause = error instanceof Error && error.cause ? ` (${messageOf(error.cause)})` : "";
    throw new Error(`${url} did not answer: ${messageOf(error)}${cause}`, { cause: error });
  }
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  let body;
  try {
    body = JSON.parse(text);
  } catch (error) {
    throw new Error(`${url} answered something that is not JSON`, { cause: error });
  }
  // No `capabilities` field: a backend from before capabilities, so none.
  const capabilities = body?.capabilities ?? [];
  if (body === null || typeof body !== "object" || !Array.isArray(capabilities)) {
    throw new Error(`${url} answered JSON that is not a compatibility answer`);
  }
  return { build: body.serverBuild, capabilities };
}

/** `{ build }` when every sample is good, else `{ problem }`. */
async function sampleWindow({ url, required, ask, pause }) {
  let first;
  for (let i = 0; i < SAMPLES; i++) {
    if (i > 0) await pause(BETWEEN_SAMPLES_MS);
    let answer;
    try {
      answer = await ask(url);
    } catch (error) {
      return { problem: messageOf(error) };
    }
    const { build, capabilities } = answer;
    const missing = required.filter((name) => !capabilities.includes(name));
    if (missing.length > 0) {
      return { problem: `the backend (build ${build}) does not have ${missing.join(", ")}` };
    }
    if (typeof build !== "string" || !COMMIT.test(build)) {
      return { problem: `the backend says its build is "${build}", which is not a commit, so nobody can tell what is serving` };
    }
    first ??= build;
    if (build !== first) {
      return { problem: `two builds are answering, ${first} and ${build}: a backend deploy is under way` };
    }
  }
  return { build: first };
}

/** Returns the exit code: 0 to go on, 1 to stop. The last line says why. */
export async function runGate({ branch, required, waitMs, ask, pause, clock, log }) {
  const url = BACKENDS.get(branch);
  if (url === undefined) {
    log(`BACKEND_GATE=SKIPPED branch "${branch}" is a preview: only main and staging are checked.`);
    return 0;
  }
  if (required.length === 0) {
    try {
      const { build, capabilities } = await ask(url);
      log(`The backend is build ${build} and names: ${capabilities.join(", ") || "nothing"}.`);
    } catch (error) {
      log(`The backend was not read: ${messageOf(error)}.`);
    }
    log("BACKEND_GATE=PASSED required-capabilities.json is empty: this client needs nothing of the backend by name.");
    return 0;
  }

  log(`This client needs ${required.join(", ")} from ${url}. Waiting up to ${waitMs / 1000} s.`);
  const deadline = clock() + waitMs;
  for (;;) {
    const { build, problem } = await sampleWindow({ url, required, ask, pause });
    if (problem === undefined) {
      log(`BACKEND_GATE=PASSED build ${build} has ${required.join(", ")}.`);
      return 0;
    }
    // The next look must also end inside the wait: a build has a time limit.
    if (clock() + WAIT_BETWEEN_MS + WINDOW_MS > deadline) {
      log(`BACKEND_GATE=STOPPED nothing was published and the live client is unchanged: ${problem}.`);
      return 1;
    }
    log(`Not yet: ${problem}. Asking again in ${WAIT_BETWEEN_MS / 1000} s.`);
    await pause(WAIT_BETWEEN_MS);
  }
}

function readArguments() {
  const { values } = parseArgs({
    options: { branch: { type: "string" }, wait: { type: "string" }, required: { type: "string" } },
  });
  // A deploy that lost its branch name must not look like a preview.
  if (!values.branch) throw new Error("--branch is empty");
  if (!/^\d+$/.test(values.wait ?? "")) throw new Error("--wait must be a number of seconds");
  const here = dirname(fileURLToPath(import.meta.url));
  const path = values.required ?? join(here, "..", "required-capabilities.json");
  return {
    branch: values.branch,
    waitMs: Number(values.wait) * 1000,
    required: parseRequired(readFileSync(path, "utf8")),
  };
}

// The real path: through a symbolic link the two would differ, and the gate
// would do nothing and pass.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await runGate({
      ...readArguments(),
      ask: askBackend,
      pause: (ms) =>
        new Promise((resolve) => {
          setTimeout(resolve, ms);
        }),
      clock: Date.now,
      log: (line) => console.log(line),
    });
  } catch (error) {
    console.error(`BACKEND_GATE=CANNOT_RUN ${messageOf(error)}`);
    process.exitCode = 2;
  }
}
