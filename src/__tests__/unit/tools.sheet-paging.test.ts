// ENG-5876 — sheet mode of `get_unattributed_changes` had no row cap ("bounded
// by sheet size"), so the busiest sheet of a finance model came back as one
// 268,532-character result. It now takes the file-wide cap and returns a
// cursor, and walking the cursors serves every row of the sheet exactly once.
//
// Driven through a typed `LedgerChangeReader` that pages the way
// `file-handler.service.ts!compareSheetByEnrolledFileId` does (5,000 cells a
// page, the sheet's bands on its first page only), so no double needs a cast.
import { describe, expect, it } from 'vitest';
import { readLedgerPage } from '../../ledger-changes.js';
import {
  CHANGE_ROWS_PER_ANSWER,
  readLedgerSheetPage,
} from '../../ledger-sheet-page.js';
import type { LedgerBand, LedgerCell, LedgerChangeReader } from '../../ledger-wire.js';
import { formatSheetPage } from '../../tools/unattributed-sheet-text.js';
import { servedCell } from './ledger-mock.js';

const BACKEND_PAGE = 5_000;

interface Sheet {
  name: string;
  cells: LedgerCell[];
  bands: LedgerBand[];
}

function reader(sheets: Sheet[]): LedgerChangeReader {
  return {
    getCompareSummary: async () => ({
      sheets: sheets.map((s, sheetIndex) => ({
        sheetIndex,
        sheetName: s.name,
        cellChangeCount: s.cells.length,
        rowColumnChangeCount: s.bands.length,
      })),
      sheetDifferences: null,
      snapshotId: 'snap-1',
    }),
    getCompareSheet: async (_file, sheetIndex, _snapshot, cursor) => {
      const sheet = sheets[sheetIndex];
      const from = cursor ? Number(cursor) : 0;
      return {
        sheetName: sheet.name,
        cellChanges: sheet.cells.slice(from, from + BACKEND_PAGE),
        rowColumnChanges: from === 0 ? { rowInsertions: sheet.bands } : {},
        nextCursor:
          from + BACKEND_PAGE < sheet.cells.length ? String(from + BACKEND_PAGE) : null,
      };
    },
  };
}

/** More cells than one backend page holds, so the walk crosses that boundary. */
const CELL_COUNT = 5_250;
const BAND_COUNT = 3;
const fmv = (name = 'FMV'): Sheet => ({
  name,
  cells: Array.from({ length: CELL_COUNT }, (_, i) =>
    servedCell({ cell: `B${i + 1}`, cell1: { v: i }, cell2: { v: i + 1 } }),
  ),
  bands: Array.from({ length: BAND_COUNT }, (_, i) => ({
    address: `${i + 1}:${i + 1}`,
    userPlatformId: null,
  })),
});

/** Every row of the sheet in served order: its bands, then its cells. */
const ALL_ROWS = [
  ...Array.from({ length: BAND_COUNT }, (_, i) => `${i + 1}:${i + 1}`),
  ...Array.from({ length: CELL_COUNT }, (_, i) => `B${i + 1}`),
];

describe('sheet mode is capped and paged (ENG-5876)', () => {
  it('shares the file-wide cap of 200 rows', () => {
    expect(CHANGE_ROWS_PER_ANSWER).toBe(200);
  });

  it('shows at most the cap and hands back a cursor', async () => {
    const page = await readLedgerSheetPage(reader([fmv()]), 11, 'FMV');
    expect(page.changes.map((c) => c.cellAddress)).toEqual(
      ALL_ROWS.slice(0, CHANGE_ROWS_PER_ANSWER),
    );
    expect(page.totalCount).toBe(CELL_COUNT + BAND_COUNT);
    expect(page.shownBefore).toBe(0);
    expect(page.nextCursor).toEqual(expect.any(String));
  });

  it('walking the cursors serves every row exactly once, in order', async () => {
    const api = reader([fmv()]);
    const seen: string[] = [];
    let cursor: string | undefined;
    let answers = 0;
    do {
      const page = await readLedgerSheetPage(api, 11, 'FMV', cursor);
      expect(page.shownBefore).toBe(seen.length);
      expect(page.changes.length).toBeGreaterThan(0);
      expect(page.changes.length).toBeLessThanOrEqual(CHANGE_ROWS_PER_ANSWER);
      seen.push(...page.changes.map((c) => c.cellAddress));
      cursor = page.nextCursor ?? undefined;
      answers += 1;
    } while (cursor && answers < 100);

    expect(seen).toEqual(ALL_ROWS);
    expect(answers).toBe(Math.ceil(ALL_ROWS.length / CHANGE_ROWS_PER_ANSWER));
  });

  it('refuses a file-wide cursor in sheet mode', async () => {
    const api = reader([fmv(), fmv('Summary')]);
    const fileWide = await readLedgerPage(api, 11);
    // Positive control: the file-wide read really did hand back a cursor.
    expect(fileWide.nextCursor).toEqual(expect.any(String));
    await expect(
      readLedgerSheetPage(api, 11, 'FMV', fileWide.nextCursor ?? ''),
    ).rejects.toThrow('Invalid cursor for sheet "FMV"');
  });

  it("refuses one sheet's cursor on another sheet", async () => {
    const api = reader([fmv(), fmv('Summary')]);
    const first = await readLedgerSheetPage(api, 11, 'FMV');
    expect(first.nextCursor).toEqual(expect.any(String));
    await expect(
      readLedgerSheetPage(api, 11, 'Summary', first.nextCursor ?? ''),
    ).rejects.toThrow('Invalid cursor for sheet "Summary"');
  });

  it('a sheet cursor is refused by the file-wide read', async () => {
    const api = reader([fmv()]);
    const first = await readLedgerSheetPage(api, 11, 'FMV');
    expect(first.nextCursor).toEqual(expect.any(String));
    await expect(readLedgerPage(api, 11, first.nextCursor ?? '')).rejects.toThrow(
      'Invalid cursor',
    );
  });
});

describe('the sheet-mode answer text (ENG-5876)', () => {
  it('names the rows shown, the summary count and the next cursor', async () => {
    const api = reader([fmv()]);
    const first = await readLedgerSheetPage(api, 11, 'FMV');
    const second = await readLedgerSheetPage(api, 11, 'FMV', first.nextCursor ?? '');
    const text = formatSheetPage('FMV', second, first.nextCursor ?? '');
    expect(text.split('\n')[0]).toBe(
      'Showing 200 change(s) on sheet "FMV" after the 200 shown on earlier pages ' +
        `(the change summary counts ${CELL_COUNT + BAND_COUNT} on this sheet).`,
    );
    expect(text).toContain('- **FMV!B198** (value): ');
    expect(text.split('\n').at(-1)).toBe(
      `More changes on this sheet. Pass \`sheetName="FMV"\` and \`cursor="${second.nextCursor}"\` to fetch the next page.`,
    );
  });

  it('says the walk ended, never that the sheet has no changes, after a cursor', () => {
    const empty = { changes: [], nextCursor: null, totalCount: 5, shownBefore: 5 };
    expect(formatSheetPage('FMV', empty, 'c')).toBe(
      'No more unattributed changes on sheet "FMV" after this cursor.',
    );
    expect(formatSheetPage('FMV', empty, undefined)).toBe(
      'No unattributed changes on sheet "FMV".',
    );
  });
});
