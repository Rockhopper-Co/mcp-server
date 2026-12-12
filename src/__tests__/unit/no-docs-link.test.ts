import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * ENG-5875 — the documentation site refuses anyone without a Rockhopper
 * account, and the messages that linked to it are relayed to an IT
 * administrator who has none. No source file may name it, so the link cannot
 * come back in a new message. Tests are not scanned.
 */
const SRC = fileURLToPath(new URL('../../', import.meta.url));

const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sources(path);
    return entry.name.endsWith('.ts') ? [path] : [];
  });

describe('no message sends a person to the documentation site', () => {
  it('names docs.rockhopper.co in no source file', () => {
    const files = sources(SRC);
    // Control: the scan reached the three files that used to carry the link.
    expect(files.map((file) => relative(SRC, file))).toEqual(
      expect.arrayContaining([
        'drive-search.ts',
        'enrollment-outcomes.ts',
        'graph-link-failure.ts',
      ]),
    );

    const offenders = files.filter((file) =>
      readFileSync(file, 'utf8').includes('docs.rockhopper.co'),
    );

    expect(offenders.map((file) => relative(SRC, file))).toEqual([]);
  });
});
