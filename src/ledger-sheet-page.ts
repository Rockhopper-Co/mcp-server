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
  freshnessWireField,
  mergeFreshness,
  type FreshnessWireField,
} from './ledger-freshness.js';
import { linksChecked, type LedgerChangeReader } from './ledger-wire.js';
import { quoted } from './typed-text.js';
import type { UnattributedChange } from './types.js';

/**
 * ENG-5876 — the most change rows one `get_unattributed_changes` answer
 * shows, in BOTH modes. KI-097 set it for file-wide mode to stay under the
 * client's output limit; sheet mode had no cap ("bounded by sheet size"), so
 * the busiest sheet of a finance model came back as 268,532 characters.
 */
export const CHANGE_ROWS_PER_ANSWER = 200;

/**
 * One page of a sheet's changes, at most {@link CHANGE_ROWS_PER_ANSWER} rows.
 * `totalCount` is the sheet's count as the change summary gives it (cells plus
 * row and column bands); `shownBefore` is how many rows earlier pages served.
 */
export interface LedgerSheetPage extends FreshnessWireField {
  changes: UnattributedChange[];
  nextCursor: string | null;
  totalCount: number;
  shownBefore: number;
  /** ENG-8332 — false when any read this call made could not check AI links. */
  aiLinksAvailable: boolean;
  /** Whether the organization's plan withheld AI attribution on any read. */
  aiAttribution: AiAttribution;
}

/**
 * Where a sheet walk stands, opaque to callers: the mode tag (`m`), the sheet
 * name it was issued for (`name`), the summary's snapshot (`s`), the sheet
 * index (`i`), the `compare-sheet` cursor of the backend page being read
 * (`c`), the rows of that page already served (`k`), rows served before this
 * answer (`n`) and the sheet's total (`t`).
 */
interface SheetWalk {
  m: 'sheet';
  name: string;
  s: string;
  i: number;
  c: string | null;
  k: number;
  n: number;
  t: number;
}

const encode = (walk: SheetWalk): string =>
  Buffer.from(JSON.stringify(walk)).toString('base64url');

/**
 * A cursor this sheet issued, or the named refusal. A file-wide cursor, or a
 * cursor from another sheet, is refused rather than read as a position here.
 */
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;
const isInt = (value: unknown): value is number => Number.isInteger(value);

/** The cursor's JSON, or null when it is not base64url JSON at all. */
function parse(cursor: string): unknown {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString());
    return parsed;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

function decode(cursor: string, sheetName: string): SheetWalk {
  const w = parse(cursor);
  if (
    isRecord(w) &&
    w.m === 'sheet' &&
    w.name === sheetName &&
    typeof w.s === 'string' &&
    isInt(w.i) &&
    (w.c === null || typeof w.c === 'string') &&
    isInt(w.k) &&
    isInt(w.n) &&
    isInt(w.t)
  ) {
    return { m: 'sheet', name: sheetName, s: w.s, i: w.i, c: w.c, k: w.k, n: w.n, t: w.t };
  }
  throw new Error(
    `Invalid cursor for sheet ${quoted(sheetName)}: pass the cursor a previous ` +
      'answer for this same sheet returned, unchanged, or omit it to start ' +
      'from the first page.',
  );
}

/**
 * One capped page of a sheet's changes. A backend `compare-sheet` page holds
 * up to 5,000 cells, so an answer can stop part-way through one: the cursor
 * then names that backend page again and how many of its rows were served.
 * Rows are taken in the order `sheetPageRows` gives (bands, then cells), the
 * same order the uncapped read returned.
 *
 * Empty with no cursor when the summary lists no sheet of that EXACT name.
 */
export async function readLedgerSheetPage(
  api: LedgerChangeReader,
  enrolledFileInternalId: number,
  sheetName: string,
  cursor?: string,
): Promise<LedgerSheetPage> {
  let aiLinksAvailable = true;
  let aiAttribution: AiAttribution = AI_ATTRIBUTION_SHOWN;
  let freshness = CURRENT;
  let walk: SheetWalk;
  if (cursor) {
    walk = decode(cursor, sheetName);
  } else {
    const summary = await api.getCompareSummary(enrolledFileInternalId);
    aiLinksAvailable = linksChecked(summary);
    aiAttribution = aiAttributionFromBody(summary);
    freshness = bodyFreshness(summary);
    const sheet = summary.sheets.find((s) => s.sheetName === sheetName);
    if (!sheet) {
      return {
        changes: [],
        nextCursor: null,
        totalCount: 0,
        shownBefore: 0,
        aiLinksAvailable,
        aiAttribution,
        ...freshnessWireField(freshness),
      };
    }
    walk = {
      m: 'sheet',
      name: sheetName,
      s: summary.snapshotId,
      i: sheet.sheetIndex,
      c: null,
      k: 0,
      n: 0,
      t: sheet.cellChangeCount + sheet.rowColumnChangeCount,
    };
  }

  const rows: UnattributedChange[] = [];
  let next: SheetWalk | null = walk;
  while (next !== null && rows.length < CHANGE_ROWS_PER_ANSWER) {
    const at: SheetWalk = next;
    const page = await api.getCompareSheet(
      enrolledFileInternalId,
      at.i,
      at.s,
      at.c ?? undefined,
    );
    aiLinksAvailable &&= linksChecked(page);
    aiAttribution = mergeAiAttribution(aiAttribution, aiAttributionFromBody(page));
    freshness = mergeFreshness(freshness, bodyFreshness(page));
    const pageRows = sheetPageRows(page);
    const taken = pageRows.slice(at.k, at.k + CHANGE_ROWS_PER_ANSWER - rows.length);
    rows.push(...taken);
    const served = at.k + taken.length;
    if (served < pageRows.length) next = { ...at, k: served };
    else if (page.nextCursor) next = { ...at, c: page.nextCursor, k: 0 };
    else next = null;
  }

  return {
    changes: rows,
    nextCursor: next === null ? null : encode({ ...next, n: walk.n + rows.length }),
    totalCount: walk.t,
    shownBefore: walk.n,
    aiLinksAvailable,
    aiAttribution,
    ...freshnessWireField(freshness),
  };
}
