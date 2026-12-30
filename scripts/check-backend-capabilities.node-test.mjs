/**
 * The deploy gate (ENG-11114). Run: node --test scripts/check-backend-capabilities.node-test.mjs
 *
 * The defect these catch: a client goes live on a backend that cannot serve it,
 * or a client that could go live is stopped. Each case checks the exit code and
 * the reason printed. The clock is fake, so nothing here waits.
 *
 * The same file is in frontend, addin, admin, mcp-server and mcp-gateway.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  askBackend, BACKENDS, parseRequired, runGate, SAMPLES, WAIT_BETWEEN_MS,
} from "./check-backend-capabilities.mjs";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "check-backend-capabilities.mjs");
const OLD = "a".repeat(40);
const NEW = "b".repeat(40);
const MINUTE = 60_000;
const down = () => {
  throw new Error("did not answer: ECONNREFUSED");
};

/** Runs the gate against `answer(n, now)`, the backend's answer to request n. */
async function gate({ answer, required = ["files.titles"], branch = "main", waitMs = 10 * MINUTE }) {
  let now = 0;
  let asked = 0;
  const urls = new Set();
  const lines = [];
  const code = await runGate({
    branch,
    required,
    waitMs,
    ask: async (url) => {
      urls.add(url);
      return answer(asked++, now);
    },
    pause: async (ms) => {
      now += ms;
    },
    clock: () => now,
    log: (line) => lines.push(line),
  });
  return { code, asked, now, urls: [...urls], last: lines.at(-1), all: lines.join("\n") };
}
const has = (build, ...capabilities) => ({ build, capabilities });

test("every name present on one build: continue, after every sample", async () => {
  const r = await gate({ answer: () => has(NEW, "files.titles", "other.thing") });
  assert.equal(r.code, 0);
  assert.match(r.last, /^BACKEND_GATE=PASSED .*b{40}/);
  assert.equal(r.asked, SAMPLES);
});

test("a name missing for the whole wait: stop, and name it", async () => {
  const r = await gate({
    answer: () => has(NEW, "files.titles"),
    required: ["files.titles", "files.tags"],
  });
  assert.equal(r.code, 1);
  assert.match(r.last, /^BACKEND_GATE=STOPPED .*does not have files\.tags/);
  assert.doesNotMatch(r.last, /files\.titles/);
  assert.ok(r.now <= 10 * MINUTE, "it must stop inside the wait it was given");
  assert.ok(r.now > 8 * MINUTE, "it must use the wait it was given");
});

test("two builds in one window: not ready, even when both have the name", async () => {
  const r = await gate({ answer: (n) => has(n % 2 ? OLD : NEW, "files.titles") });
  assert.equal(r.code, 1);
  assert.match(r.last, /two builds are answering/);
});

// The defect: the last look runs past the wait, Amplify kills the build at its
// limit, and nothing in the log says that it only needs starting again.
test("a last look that sees the problem late still ends inside the wait", async () => {
  const r = await gate({
    answer: (n) => (n % SAMPLES === SAMPLES - 1 ? has(OLD) : has(NEW, "files.titles")),
    waitMs: 3 * MINUTE,
  });
  assert.equal(r.code, 1);
  assert.ok(r.asked > SAMPLES, "it must look more than once");
  assert.ok(r.now <= 3 * MINUTE, `it took ${r.now / 1000} s`);
});

test("one old container among many is seen", async () => {
  const r = await gate({
    answer: (n) => (n % SAMPLES === SAMPLES - 1 ? has(OLD) : has(NEW, "files.titles")),
  });
  assert.equal(r.code, 1);
});

for (const build of ["dev", "unknown-1b9d6bcd", undefined]) {
  test(`serverBuild ${build}: stop, because nobody can tell what is serving`, async () => {
    const r = await gate({ answer: () => has(build, "files.titles") });
    assert.equal(r.code, 1);
    assert.match(r.last, /not a commit/);
  });
}

test("unreachable for the whole wait: stop", async () => {
  const r = await gate({ answer: down });
  assert.equal(r.code, 1);
  assert.match(r.last, /^BACKEND_GATE=STOPPED .*ECONNREFUSED/);
});

test("the name appears while waiting: continue as soon as it does", async () => {
  const r = await gate({
    answer: (_n, now) => (now < 5 * MINUTE ? has(OLD) : has(NEW, "files.titles")),
  });
  assert.equal(r.code, 0);
  assert.ok(r.now < 6 * MINUTE + WAIT_BETWEEN_MS);
});

test("the backend goes back between the two checks: the second one stops", async () => {
  const first = await gate({ answer: () => has(NEW, "files.titles") });
  const second = await gate({ answer: () => has(OLD), waitMs: 3 * MINUTE });
  assert.deepEqual([first.code, second.code], [0, 1]);
  assert.match(second.last, /a{40}\) does not have files\.titles/);
});

test("the backend moves to another build that has the name: the second one continues", async () => {
  const second = await gate({ answer: () => has(OLD, "files.titles") });
  assert.equal(second.code, 0);
});

// The first production release with this gate meets a backend that answers
// "dev" and sends no capabilities. An empty list needs nothing of any backend,
// so no answer can stop it, and it does not wait.
for (const [what, answer] of [
  ["a backend from before capabilities", () => has("dev")],
  ["an unreachable backend", down],
]) {
  test(`an empty list and ${what}: continue at once, and say what was seen`, async () => {
    const r = await gate({ answer, required: [] });
    assert.equal(r.code, 0);
    assert.equal(r.now, 0);
    assert.match(r.last, /^BACKEND_GATE=PASSED .*needs nothing/);
    assert.match(r.all, /dev|ECONNREFUSED/);
  });
}

test("the same backend with one name on the list: stop", async () => {
  const r = await gate({ answer: () => has("dev") });
  assert.equal(r.code, 1);
  assert.match(r.last, /does not have files\.titles/);
});

test("each branch asks its own backend", async () => {
  const answer = () => has(NEW, "files.titles");
  const main = await gate({ answer, branch: "main" });
  const staging = await gate({ answer, branch: "staging" });
  assert.deepEqual(main.urls, ["https://api.rockhopper.co/compatibility"]);
  assert.deepEqual(staging.urls, ["https://staging-api.rockhopper.co/compatibility"]);
  assert.deepEqual([...BACKENDS.keys()], ["main", "staging"]);
});

test("a preview branch is skipped, says so, and asks nobody", async () => {
  for (const branch of ["dev", "pr-12", "main-copy", "constructor"]) {
    const r = await gate({ answer: down, branch });
    assert.equal(r.code, 0);
    assert.equal(r.asked, 0);
    assert.match(r.last, new RegExp(`^BACKEND_GATE=SKIPPED .*${branch}`));
  }
});

test("the list must be names, or the gate would look for something no backend has", () => {
  assert.deepEqual(parseRequired("[]"), []);
  assert.deepEqual(parseRequired('["files.titles"]'), ["files.titles"]);
  for (const bad of ["", "{}", '"files.titles"', "[1]", '["titles"]', '["files.titles "]']) {
    assert.throws(() => parseRequired(bad), /required-capabilities/, bad);
  }
});

const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });

test("the list in this repository can be read", () => {
  // A branch that is skipped still reads the list, so a bad list fails here.
  const r = run("--branch", "preview", "--wait", "0");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /BACKEND_GATE=SKIPPED/);
});

test("without a branch, a wait or a list the command fails, and does not skip", () => {
  for (const args of [
    [],
    ["--branch", "", "--wait", "0"],
    ["--branch", "main"],
    ["--branch", "main", "--wait", "soon"],
    ["--branch", "main", "--wait", "0", "--force"],
    ["--branch", "dev", "--wait", "0", "--required", "/no/such/file.json"],
  ]) {
    const r = run(...args);
    assert.equal(r.status, 2, args.join(" "));
    assert.match(r.stderr, /BACKEND_GATE=CANNOT_RUN/);
  }
});

test("asking: reads a real answer, and refuses what is not one", async (t) => {
  let reply = { status: 200, body: "" };
  const server = createServer((_req, res) => {
    res.writeHead(reply.status);
    res.end(reply.body);
  });
  await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const url = `http://127.0.0.1:${server.address().port}/`;
  const ask = (body, status = 200) => {
    reply = { status, body: typeof body === "string" ? body : JSON.stringify(body) };
    return askBackend(url);
  };

  assert.deepEqual(await ask({ serverBuild: NEW, capabilities: ["a.b"] }), {
    build: NEW,
    capabilities: ["a.b"],
  });
  // The field is absent on a backend from before capabilities.
  assert.deepEqual(await ask({ serverBuild: "dev" }), { build: "dev", capabilities: [] });
  await assert.rejects(ask("<!doctype html><title>Rockhopper</title>"), /not JSON/);
  await assert.rejects(ask("null"), /not a compatibility answer/);
  await assert.rejects(ask({ serverBuild: NEW, capabilities: "a.b" }), /not a compatibility answer/);
  await assert.rejects(ask({ serverBuild: NEW, capabilities: ["a.b"] }, 503), /answered 503/);
  await assert.rejects(askBackend("http://127.0.0.1:1/"), /did not answer/);
});
