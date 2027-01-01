import {
  AI_ATTRIBUTION_SHOWN,
  aiAttributionFromBody,
  mergeAiAttribution,
  type AiAttribution,
} from './ai-attribution.js';
import { sheetPageRows } from './ledger-changes.js';
import { linksChecked, type LedgerChangeReader } from './ledger-wire.js';
import type { UnattributedChange } from './types.js';

/** One cell's rows in the change list, and what their read could not check. */
export interface LiveCellChange {
  rows: UnattributedChange[];
  aiLinksAvailable: boolean;
  aiAttribution: AiAttribution;
}

/** The answer of a read that did not look: the history had rows of its own. */
export const NO_LIVE_CELL_CHANGE: LiveCellChange = {
  rows: [],
  aiLinksAvailable: true,
  aiAttribution: AI_ATTRIBUTION_SHOWN,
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
  const sheet = summary.sheets.find((s) => s.sheetName === sheetName);
  let rows: UnattributedChange[] = [];
  let cursor: string | undefined;
  let more = sheet !== undefined && sheet.cellChangeCount > 0;
  while (sheet !== undefined && more && rows.length === 0) {
    const page = await api.getCompareSheet(
      enrolledFileInternalId,
      sheet.sheetIndex,
      summary.snapshotId,
      cursor,
    );
    aiLinksAvailable &&= linksChecked(page);
    aiAttribution = mergeAiAttribution(aiAttribution, aiAttributionFromBody(page));
    rows = sheetPageRows(page).filter(
      (r) => r.changeType === 'cell' && r.cellAddress === cell,
    );
    cursor = page.nextCursor ?? undefined;
    more = cursor !== undefined;
  }
  return { rows, aiLinksAvailable, aiAttribution };
}
