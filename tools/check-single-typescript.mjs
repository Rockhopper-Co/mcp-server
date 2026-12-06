#!/usr/bin/env node
/**
 * `npm run lint:single-typescript` — ENG-10145, plan 131 (static quality gates) SP05, DESIGN D6. backend's
 * tools/check-single-typescript.mjs (ENG-10142 review finding F7) is the model, copied from addin's copy
 * (ENG-10144) with this header changed; the output lines are the same.
 *
 * eslint-plugin-sonarjs 4.2.3 hard-depends on `typescript >=5 <6.1.0`, while package.json asks for
 * `typescript: ^6.0.3`. When the root resolves to 6.1 or later (a Dependabot minor bump will take it), npm
 * nests a second TypeScript under sonarjs, and its type-aware rules then mix two copies with the program
 * typescript-eslint builds. package.json's `overrides` pin no TypeScript. This fails when package-lock.json, which
 * `npm ci` installs exactly, holds a `typescript` package anywhere but node_modules/typescript (an aliased
 * one included).
 *
 * Does NOT see a package that ships its own TypeScript inside its tarball rather than as a lockfile entry.
 *
 * Output: a COPY line per typescript entry, then one SINGLE_TYPESCRIPT line with VERDICT=PASS|FAIL.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT_COPY, isSingle, typescriptCopies } from './quality-gates/lockfile.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function main() {
  let copies;
  try {
    copies = typescriptCopies(JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8')));
  } catch (error) {
    console.log(`ERROR ${error.message}`);
    console.log('SINGLE_TYPESCRIPT copies=? VERDICT=FAIL reason=lockfile-unreadable');
    return 1;
  }
  for (const c of copies) console.log(`COPY path=${c.path} version=${c.version}`);
  const single = isSingle(copies);
  if (!single) {
    console.log(
      `  Exactly one TypeScript, at ${ROOT_COPY}, is required: sonarjs's type-aware rules must share the program ` +
        "typescript-eslint builds. Keep the root's typescript inside every dependent's range (sonarjs: >=5 <6.1.0).",
    );
  }
  const version = copies.find((c) => c.path === ROOT_COPY)?.version ?? 'none';
  console.log(`SINGLE_TYPESCRIPT copies=${copies.length} version=${version} VERDICT=${single ? 'PASS' : 'FAIL'}${single ? '' : ' reason=copies'}`);
  return single ? 0 : 1;
}

process.exitCode = main();
