import { formatSpreadsheetChangeRows } from '../change-row-vocabulary.js';
import type { LedgerSheetPage } from '../ledger-sheet-page.js';
import { quoted } from '../typed-text.js';

/**
 * ENG-5876 — the text of one sheet-mode page of `get_unattributed_changes`.
 *
 * The count beside the rows is the change summary's count for the sheet (its
 * cells plus its row and column bands), said as the summary's, because it is
 * read from a different route than the rows (ENG-4338 records the two
 * disagreeing). The rows shown are the ones served, never inferred from it.
 *
 * `cursor` is the one the caller passed: an empty page after a cursor is the
 * end of the walk, never a claim that the sheet has no changes.
 */
export function formatSheetPage(
  sheetName: string,
  page: Pick<LedgerSheetPage, 'changes' | 'nextCursor' | 'totalCount' | 'shownBefore'>,
  cursor: string | undefined,
): string {
  if (page.changes.length === 0) {
    return cursor
      ? `No more unattributed changes on sheet ${quoted(sheetName)} after this cursor.`
      : `No unattributed changes on sheet ${quoted(sheetName)}.`;
  }
  const after =
    page.shownBefore > 0 ? ` after the ${page.shownBefore} shown on earlier pages` : '';
  const lines = [
    `Showing ${page.changes.length} change(s) on sheet ${quoted(sheetName)}${after} ` +
      `(the change summary counts ${page.totalCount} on this sheet).`,
    '',
    formatSpreadsheetChangeRows(page.changes),
  ];
  if (page.nextCursor) {
    lines.push(
      '',
      `More changes on this sheet. Pass \`sheetName=${quoted(sheetName)}\` and ` +
        `\`cursor="${page.nextCursor}"\` to fetch the next page.`,
    );
  }
  return lines.join('\n');
}
