/**
 * The pinned actionlint, zizmor and shellcheck builds the workflow-lint gate runs — ENG-10146, plan 131
 * (static quality gates) SP06. Versioned with gate.mjs (VERSION there); vendored unchanged into the seven
 * application repositories, backend's copy canonical.
 *
 * Each build is a release archive named by URL and its sha256. The archive is downloaded once into the
 * operating system's temp directory, its sha256 is checked on EVERY run (a cached archive is re-hashed, so
 * a file changed on a shared machine is refused, not run), and it is unpacked into a fresh directory.
 * Nothing is run from PATH: a locally installed actionlint of another version reports other findings, and
 * those would read as NEW or STALE.
 *
 * Why shellcheck is pinned too: actionlint runs whatever `shellcheck` it is given over every `run:` script,
 * and the self-hosted runner image has none (infrastructure
 * environments/ci-runners/images/rockhopper-runner-noble.pkr.hcl `base_packages`) while ubuntu-latest has
 * one. An unpinned shellcheck would make the findings depend on the runner.
 *
 * Sources, read 2026-12-02 from each release's assets through the GitHub API (`digest`); actionlint's was
 * also checked against its own actionlint_1.7.12_checksums.txt:
 * - actionlint v1.7.12 (the version adapters/actionlint.mjs was read at);
 * - zizmor v1.33.1 (the version adapters/zizmor.mjs was read at);
 * - shellcheck v0.11.0 (v0.12.0 was hours old on that date).
 * Platforms: linux-x64 (the fleet and ubuntu-latest) and darwin-arm64 (developer machines). Any other
 * platform fails with the platform named; it never falls back to an unpinned binary.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const GH = 'https://github.com';
const TOOLS = {
  actionlint: {
    version: '1.7.12',
    bin: 'actionlint',
    versionArgs: ['-version'],
    builds: {
      'linux-x64': [
        `${GH}/rhysd/actionlint/releases/download/v1.7.12/actionlint_1.7.12_linux_amd64.tar.gz`,
        '8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8',
      ],
      'darwin-arm64': [
        `${GH}/rhysd/actionlint/releases/download/v1.7.12/actionlint_1.7.12_darwin_arm64.tar.gz`,
        'aba9ced2dee8d27fecca3dc7feb1a7f9a52caefa1eb46f3271ea66b6e0e6953f',
      ],
    },
  },
  zizmor: {
    version: '1.33.1',
    bin: 'zizmor',
    versionArgs: ['--version'],
    builds: {
      'linux-x64': [
        `${GH}/zizmorcore/zizmor/releases/download/v1.33.1/zizmor-x86_64-unknown-linux-gnu.tar.gz`,
        '3e6a301c7a820a2501915f5a9de8c0486da82bdec7965f068477538a98743d43',
      ],
      'darwin-arm64': [
        `${GH}/zizmorcore/zizmor/releases/download/v1.33.1/zizmor-aarch64-apple-darwin.tar.gz`,
        '68516d45723aac36e9c87c47d56e8418009fcb919c6ceb44514d85b9d0c1c011',
      ],
    },
  },
  shellcheck: {
    version: '0.11.0',
    bin: 'shellcheck-v0.11.0/shellcheck',
    versionArgs: ['--version'],
    builds: {
      'linux-x64': [
        `${GH}/koalaman/shellcheck/releases/download/v0.11.0/shellcheck-v0.11.0.linux.x86_64.tar.gz`,
        'b7af85e41cc99489dcc21d66c6d5f3685138f06d34651e6d34b42ec6d54fe6f6',
      ],
      'darwin-arm64': [
        `${GH}/koalaman/shellcheck/releases/download/v0.11.0/shellcheck-v0.11.0.darwin.aarch64.tar.gz`,
        '339b930feb1ea764467013cc1f72d09cd6b869ebf1013296ba9055ab2ffbd26f',
      ],
    },
  },
};

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** The archive's bytes, from the cache when its sha256 still matches, else downloaded and checked. */
async function archive(name, url, want) {
  const cache = join(tmpdir(), 'rockhopper-workflow-lint');
  const cached = join(cache, url.split('/').pop());
  if (existsSync(cached)) {
    const bytes = readFileSync(cached);
    if (sha256(bytes) === want) return { file: cached, from: 'cache' };
    console.log(`NOTE ${name}: cached ${cached} does not hash to the pin; downloading it again`);
  }
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`${name}: GET ${url} answered ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const got = sha256(bytes);
  if (got !== want) throw new Error(`${name}: ${url} hashes to ${got}, the pin is ${want}; refusing to run it`);
  mkdirSync(cache, { recursive: true });
  const partial = `${cached}.${process.pid}.part`;
  writeFileSync(partial, bytes);
  renameSync(partial, cached);
  return { file: cached, from: 'download' };
}

/** { name: absolute binary path } for every tool, each one printed as a TOOL line with what it ran. */
export async function ensureTools() {
  const platform = `${process.platform}-${process.arch}`;
  const paths = {};
  for (const [name, tool] of Object.entries(TOOLS)) {
    const build = tool.builds[platform];
    if (!build) {
      throw new Error(
        `${name} has no pinned build for ${platform} (pinned: ${Object.keys(tool.builds).join(', ')}); ` +
          'add one to tools/workflow-lint/tools.mjs with its sha256, never an unpinned binary',
      );
    }
    const [url, want] = build;
    const { file, from } = await archive(name, url, want);
    const dir = mkdtempSync(join(tmpdir(), `workflow-lint-${name}-`));
    execFileSync('tar', ['-xzf', file, '-C', dir], { stdio: ['ignore', 'ignore', 'inherit'] });
    const bin = join(dir, tool.bin);
    const printed = execFileSync(bin, tool.versionArgs, { encoding: 'utf8' });
    if (!printed.includes(tool.version)) {
      throw new Error(`${name}: ${bin} printed ${JSON.stringify(printed.trim())}, not version ${tool.version}`);
    }
    console.log(`TOOL ${name} version=${tool.version} platform=${platform} sha256=${want} archive=${from} bin=${bin}`);
    paths[name] = bin;
  }
  return paths;
}
