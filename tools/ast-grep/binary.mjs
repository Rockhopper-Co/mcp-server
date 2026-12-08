/**
 * The pinned ast-grep build `npm run lint:ast-grep` runs — ENG-10149, plan 131 (static quality gates) SP09.
 *
 * ast-grep is a Rust binary with no npm dependency here, so it is pinned the way tools/workflow-lint/tools.mjs
 * pins actionlint: a release archive named by URL and sha256, downloaded once into a 0700 cache under the
 * operating system's temp directory and re-hashed on EVERY run, so a cached file changed on a shared machine
 * is refused. Only the hashed bytes are extracted, from a fresh private directory. Nothing is run from PATH:
 * another ast-grep version parses differently, and its findings would read as NEW or STALE.
 *
 * Source, read 2026-12-05 from the 0.51.3 release's assets through the GitHub API (`digest`). 0.51.3 is the
 * version adapters/ast-grep.mjs was read at. Each archive is a zip holding `ast-grep` and its `sg` alias
 * (listed from the hash-checked linux-x64 archive). Unix builds are extracted with `unzip` (in the fleet
 * image's base_packages, infrastructure rockhopper-runner-noble.pkr.hcl); Windows with System32's tar.exe,
 * which is bsdtar and reads zip. Any other platform fails with the platform named.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const VERSION = '0.51.3';
const URL = `https://github.com/ast-grep/ast-grep/releases/download/${VERSION}`;
const BUILDS = {
  'linux-x64': ['app-x86_64-unknown-linux-gnu.zip', '22803eb0c5bf83164fb7fd76d4721d355ecf0c8466ef47342c1ec7d80897ca47'],
  'linux-arm64': ['app-aarch64-unknown-linux-gnu.zip', '5b44fd68e78744934b359b07badce347d4197ed50b341d50f1f99d056ecedb08'],
  'darwin-arm64': ['app-aarch64-apple-darwin.zip', '7954eab1e2803d1485f263377be7f359db6d3915312b5d773cd575eb009330b1'],
  'darwin-x64': ['app-x86_64-apple-darwin.zip', 'af04ed50179e51316a0139b8bb39502a3841d6c8e9fd9a4bac40987a8c7c3acd'],
  'win32-x64': ['app-x86_64-pc-windows-msvc.zip', '1f27ff60ee033bdfe5d7ea781a869e410b2d882d6c84a6afea8280fc4bbf0716'],
};
const TIMEOUT_MS = 10 * 60 * 1000;
const CACHE = join(tmpdir(), 'rockhopper-ast-grep');
const runDirs = [];

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

function cacheDir() {
  mkdirSync(CACHE, { recursive: true, mode: 0o700 });
  const stat = lstatSync(CACHE);
  if (!stat.isDirectory()) throw new Error(`${CACHE} is not a plain directory; refusing it as the tool cache`);
  if (typeof process.getuid === 'function') {
    if (stat.uid !== process.getuid()) throw new Error(`${CACHE} is owned by uid ${stat.uid}, not this user; refusing it`);
    if ((stat.mode & 0o077) !== 0) chmodSync(CACHE, 0o700);
  }
  return CACHE;
}

async function archive(name, want) {
  const cached = join(cacheDir(), name);
  if (existsSync(cached)) {
    const bytes = readFileSync(cached);
    if (sha256(bytes) === want) return { bytes, from: 'cache' };
    console.log(`NOTE ast-grep: cached ${cached} does not hash to the pin; downloading it again`);
  }
  const response = await fetch(`${URL}/${name}`, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`ast-grep: GET ${URL}/${name} answered ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const got = sha256(bytes);
  if (got !== want) throw new Error(`ast-grep: ${name} hashes to ${got}, the pin is ${want}; refusing to run it`);
  const partial = `${cached}.${process.pid}.part`;
  writeFileSync(partial, bytes, { mode: 0o600 });
  renameSync(partial, cached);
  return { bytes, from: 'download' };
}

/** The absolute path of the pinned ast-grep binary, printed as one TOOL line. */
export async function ensureAstGrep() {
  const platform = `${process.platform}-${process.arch}`;
  const build = BUILDS[platform];
  if (!build) {
    throw new Error(
      `ast-grep has no pinned build for ${platform} (pinned: ${Object.keys(BUILDS).join(', ')}); ` +
        'add one to tools/ast-grep/binary.mjs with its sha256, never an unpinned binary',
    );
  }
  const [name, want] = build;
  const { bytes, from } = await archive(name, want);
  const dir = mkdtempSync(join(tmpdir(), 'ast-grep-'));
  runDirs.push(dir);
  const file = join(dir, name);
  writeFileSync(file, bytes, { mode: 0o600, flag: 'wx' });
  const out = join(dir, 'x');
  mkdirSync(out, { mode: 0o700 });
  const windows = process.platform === 'win32';
  if (windows) {
    const tar = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
    execFileSync(tar, ['-xf', file, '-C', out], { stdio: ['ignore', 'ignore', 'inherit'], timeout: TIMEOUT_MS });
  } else {
    execFileSync('unzip', ['-q', file, 'ast-grep', '-d', out], { stdio: ['ignore', 'ignore', 'inherit'], timeout: TIMEOUT_MS });
  }
  const bin = join(out, windows ? 'ast-grep.exe' : 'ast-grep');
  if (!windows) chmodSync(bin, 0o700);
  const printed = execFileSync(bin, ['--version'], { encoding: 'utf8', timeout: TIMEOUT_MS });
  if (!printed.includes(VERSION)) throw new Error(`ast-grep: ${bin} printed ${JSON.stringify(printed.trim())}, not ${VERSION}`);
  console.log(`TOOL ast-grep version=${VERSION} platform=${platform} sha256=${want} archive=${from} bin=${bin}`);
  return bin;
}

/** Deletes this run's extraction directories; the gate calls it when it ends, whatever the verdict. */
export function removeAstGrep() {
  for (const dir of runDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch (error) {
      console.log(`NOTE could not remove ${dir}: ${error.message}`);
    }
  }
}
