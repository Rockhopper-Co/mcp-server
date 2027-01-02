import {
  AI_ATTRIBUTION_SHOWN,
  aiAttributionFromBody,
  mergeAiAttribution,
  type AiAttribution,
} from './ai-attribution.js';
import { sheetPageRows } from './ledger-changes.js';
import {
  CURRENT,
  bodyFreshness,
  mergeFreshness,
  type ReadFreshness,
} from './ledger-freshness.js';
import { linksChecked, type LedgerChangeReader } from './ledger-wire.js';
import type { UnattributedChange } from './types.js';
import { quoted } from './typed-text.js';

/** One cell's rows in the change list, and what their read could not check. */
export interface LiveCellChange {
  rows: UnattributedChange[];
  aiLinksAvailable: boolean;
  aiAttribution: AiAttribution;
  /** The list's own `ledgerFreshness`: an updating list proves no absence. */
  freshness: ReadFreshness;
  /** True when the walk stopped at {@link MAX_LIST_PAGES} without the cell. */
  listTooLong: boolean;
}

/**
 * Most list pages one call reads, 5,000 cells each. The backend lets a token
 * make 120 requests a minute, and a sheet can hold more pages than that.
 */
export const MAX_LIST_PAGES = 20;

/** The answer of a read that did not look at the list. */
export const NO_LIVE_CELL_CHANGE: LiveCellChange = {
  rows: [],
  aiLinksAvailable: true,
  aiAttribution: AI_ATTRIBUTION_SHOWN,
  freshness: CURRENT,
  listTooLong: false,
};

/**
 * ENG-9273 — the rows `get_unattributed_changes` serves for ONE cell.
 *
 * Cell history and the change list are two backend reads, and the history read
 * can be empty for a cell the list shows as changed. "No history found" is a
 * claim about the cell, so an empty history is checked against the list
 * before it is made. Called only then: a walk ends at the page that holds the
 * cell, and a sheet with no cell changes costs the summary alone.
 *
 * A failed read throws. An unchecked zero is not the claim either.
 */
export async function readLiveCellChange(
  api: LedgerChangeReader,
  enrolledFileInternalId: number,
  sheetName: string,
  cell: string,
): Promise<LiveCellChange> {
  const summary = await api.getCompareSummary(enrolledFileInternalId);
  let aiLinksAvailable = linksChecked(summary);
  let aiAttribution = aiAttributionFromBody(summary);
  let freshness = bodyFreshness(summary);
  const sheet = summary.sheets.find((s) => s.sheetName === sheetName);
  let rows: UnattributedChange[] = [];
  let cursor: string | undefined;
  let more = sheet !== undefined && sheet.cellChangeCount > 0;
  let pages = 0;
  while (sheet !== undefined && more && rows.length === 0 && pages < MAX_LIST_PAGES) {
    pages += 1;
    const page = await api.getCompareSheet(
      enrolledFileInternalId,
      sheet.sheetIndex,
      summary.snapshotId,
      cursor,
    );
    aiLinksAvailable &&= linksChecked(page);
    aiAttribution = mergeAiAttribution(aiAttribution, aiAttributionFromBody(page));
    freshness = mergeFreshness(freshness, bodyFreshness(page));
    rows = sheetPageRows(page).filter(
      (r) => r.changeType === 'cell' && r.cellAddress === cell,
    );
    cursor = page.nextCursor ?? undefined;
    more = cursor !== undefined;
  }
  return {
    rows,
    aiLinksAvailable,
    aiAttribution,
    freshness,
    listTooLong: more && rows.length === 0,
  };
}

/** The answer when neither read holds the cell. A list cut short proves no absence. */
export function noHistoryText(
  cell: string,
  sheetName: string,
  live: LiveCellChange,
): string {
  return live.listTooLong
    ? `The history of ${cell} on ${quoted(sheetName)} holds no change, but that sheet ` +
        'has too many unsaved changes to check them all for one cell. Do not ' +
        'report the cell as unchanged. To look for it, page through ' +
        '`get_unattributed_changes` with this `sheetName`.'
    : `No history found for ${cell} on ${quoted(sheetName)}.`;
}
