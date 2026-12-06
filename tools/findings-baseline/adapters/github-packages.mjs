// Proof that one zizmor use-trusted-publishing finding names an npm publish to GitHub Packages, which offers
// no trusted publishing (findings-baseline VERSION 8, ENG-10390). zizmor v1.33.1 flags any `npm publish` in
// a `run:` step of a job without `id-token` (crates/zizmor/src/audit/use_trusted_publishing.rs); only its
// check of action steps exempts registries other than npmjs. Not an adapter: check.mjs's ADAPTERS map names
// every adapter, and this file is imported by adapters/zizmor.mjs alone.
//
// The finding is dropped only on a POSITIVE proof; anything unproven keeps it. How npm 11.19.0 picks the
// publish registry decides what counts as proof: a CLI flag beats package.json publishConfig
// (lib/commands/publish.js:299-307), publishConfig.registry becomes `registry`, and a `@scope:registry` from
// any config beats `registry` (npm-registry-fetch/lib/index.js:192-204). So every one of these must hold:
// - the finding is the Primary `this command` location of a `run:` key, and its text is exactly
//   `npm publish` naming ONE package directory (`-w <dir>`, `--workspace <dir>` or a bare `<dir>`), with no
//   other flag than --tag, --access or --dry-run, and no shell control character;
// - <root>/<dir>/package.json's publishConfig.registry is https://npm.pkg.github.com, and no other
//   publishConfig key names a registry or a config file;
// - every `registry` key in <root>/.npmrc and <root>/<dir>/.npmrc is that host, and neither names a config;
// - in the workflow file: no `npm_config_` anywhere and no `working-directory`; in the job: an
//   actions/setup-node step (it points npm's user config at its own file), every registry-url that host,
//   nothing else naming a registry, an .npmrc or `npm config`, and no YAML anchor, alias or merge key.
// Not seen, so not proven either way (check.mjs LIMITS.zizmor says so): a registry set outside the repository,
// in the runner's environment or a global npmrc.
import { readFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

export const GITHUB_PACKAGES = 'https://npm.pkg.github.com';
const host = (url) => url.trim().replace(/^(["'])(.*)\1$/, '$2').replace(/\/+$/, '');
const indentOf = (line) => /^ */.exec(line)[0].length;
const blank = (line) => /^\s*(#|$)/.test(line);
const comment = (line) => /^\s*#/.test(line);

/** File text, null when the file does not exist, undefined when it exists and cannot be read. */
function read(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    return error?.code === 'ENOENT' ? null : undefined;
  }
}

/** The package directory `npm publish` names, or null unless the command is that and nothing else. */
export function publishDir(command) {
  if (/[;&|`<>\n]|\$\(/.test(command)) return null;
  const tokens = command.trim().match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
  if (tokens[0] !== 'npm' || tokens[1] !== 'publish') return null;
  let dir = null;
  for (let i = 2; i < tokens.length; i += 1) {
    const [flag, inline] = tokens[i].split(/=(.*)/s);
    if (['-w', '--workspace'].includes(flag) || !flag.startsWith('-')) {
      const value = flag.startsWith('-') ? (inline ?? tokens[(i += 1)]) : tokens[i];
      if (dir !== null || !value) return null;
      dir = value.replace(/^(["'])(.*)\1$/, '$2');
    } else if (['--tag', '--access'].includes(flag)) {
      if (inline === undefined) i += 1;
      if (i >= tokens.length) return null;
    } else if (flag !== '--dry-run' || inline !== undefined) return null;
  }
  if (!dir || isAbsolute(dir) || /[$*?{}\\]/.test(dir) || dir.split('/').includes('..')) return null;
  return dir;
}

/** The lines of jobs.<job> in a workflow's text, or null when the job is not found plainly. */
export function jobLines(text, job) {
  const lines = text.split(/\r?\n/);
  const jobs = lines.findIndex((l) => /^jobs:\s*(#.*)?$/.test(l));
  if (jobs < 0) return null;
  let indent = null;
  let start = -1;
  for (let i = jobs + 1; i < lines.length; i += 1) {
    if (blank(lines[i])) continue;
    const at = indentOf(lines[i]);
    if (at === 0) return start < 0 ? null : lines.slice(start, i);
    indent ??= at;
    if (start >= 0 && at <= indent) return lines.slice(start, i);
    if (start < 0 && at === indent) {
      const key = /^ *(["']?)([^"'\s:#]+)\1\s*:\s*(#.*)?$/.exec(lines[i]);
      if (key?.[2] === job) start = i;
    }
  }
  return start < 0 ? null : lines.slice(start);
}

/** Every registry an .npmrc names is GitHub Packages and it names no other config file; absent is fine. */
function npmrcProven(text) {
  if (text === null) return true;
  if (text === undefined) return false;
  return text.split(/\r?\n/).every((line) => {
    const [key, value] = line.split(/=(.*)/s).map((s) => s?.trim());
    if (blank(line) || /^;/.test(line.trim())) return true;
    if (/config/i.test(key)) return false;
    return !/registry$/i.test(key) || host(value ?? '') === GITHUB_PACKAGES;
  });
}

function packageProven(root, dir) {
  const text = read(join(root, dir, 'package.json'));
  if (typeof text !== 'string') return false;
  let config;
  try {
    config = JSON.parse(text).publishConfig;
  } catch {
    return false;
  }
  if (config === null || typeof config !== 'object' || typeof config.registry !== 'string') return false;
  const others = Object.keys(config).filter((key) => key !== 'registry' && /registry|config/i.test(key));
  return others.length === 0 && host(config.registry) === GITHUB_PACKAGES;
}

function jobProven(text, job) {
  if (/npm_config_|working-directory/i.test(text)) return false;
  const lines = jobLines(text, job)?.filter((line) => !comment(line));
  if (!lines) return false;
  if (lines.some((line) => /(^|[\s:[,-])[&*][\w-]+|<<\s*:/.test(line))) return false;
  if (!lines.some((line) => /^\s*(-\s+)?uses:\s*["']?actions\/setup-node@/.test(line))) return false;
  const url = /^\s*(?:-\s+)?["']?registry-url["']?\s*:\s*(.*?)(\s+#.*)?$/;
  const urls = lines.filter((line) => url.test(line));
  const rest = lines.filter((line) => !url.test(line));
  if (urls.length === 0 || !urls.every((line) => host(url.exec(line)[1]) === GITHUB_PACKAGES)) return false;
  return !rest.some((line) => /registry|npmrc|npm\s+config/i.test(line));
}

/**
 * True only when the finding's command, package and workflow all prove an npm publish to GitHub Packages.
 * `primary` is the finding's Primary location; `file` its workflow path, relative to `root`.
 */
export function githubPackagesPublish(root, file, primary) {
  const route = primary?.symbolic?.route?.route ?? [];
  const job = route[0]?.Key === 'jobs' && typeof route[1]?.Key === 'string' ? route[1].Key : null;
  if (job === null || route.at(-1)?.Key !== 'run' || primary.symbolic.annotation !== 'this command') return null;
  const dir = publishDir(typeof primary.concrete?.feature === 'string' ? primary.concrete.feature : '');
  if (dir === null || !packageProven(root, dir)) return null;
  if (!npmrcProven(read(join(root, '.npmrc'))) || !npmrcProven(read(join(root, dir, '.npmrc')))) return null;
  const text = read(resolve(root, file));
  return typeof text === 'string' && jobProven(text, job) ? { job, dir } : null;
}
