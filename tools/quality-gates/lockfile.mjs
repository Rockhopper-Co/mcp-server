/**
 * TypeScript copies in a package-lock.json — ENG-10142 review finding F7, read by
 * tools/check-single-typescript.mjs.
 */
const ROOT_COPY = 'node_modules/typescript';

/** Every lockfile entry that installs TypeScript, an aliased one included: [{ path, version }]. */
export function typescriptCopies(lock) {
  if (!lock?.packages || typeof lock.packages !== 'object' || !Object.keys(lock.packages).length) {
    throw new Error('package-lock.json has no `packages` map (lockfileVersion 2 or later is required)');
  }
  return Object.entries(lock.packages)
    .filter(([path, entry]) => path === ROOT_COPY || path.endsWith(`/${ROOT_COPY}`) || (path !== '' && entry?.name === 'typescript'))
    .map(([path, entry]) => ({ path, version: entry?.version ?? '?' }));
}

/** True when the only copy is the root one. */
export const isSingle = (copies) => copies.length === 1 && copies[0].path === ROOT_COPY;

export { ROOT_COPY };
