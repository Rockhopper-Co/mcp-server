/**
 * ENG-6757 — the ledger compare routes' bodies, the fields this server reads.
 * Mirrored, not imported: this package ships on npm and cannot depend on the
 * backend tree. Each type names the backend shape it copies.
 */
import type { AiLink } from './types.js';

/** The fields every served change carries for its author and state. */
export interface ServedAuthor {
  /** ENG-8331 — absent on an older backend; the row mapping reads it as `[]`. */
  aiLinks?: AiLink[];
  byUserName?: string | null;
  /** What the named account is; absent on an older backend. */
  accountBasis?: string | null;
  byUserPlatformType?: string | null;
  processingStatus?: string | null;
  attributionConfidence?: string | null;
}

/** One `compare-sheet` cell (`live-diff-legacy-adapter.ts!LiveDiffCellRecord`). */
export interface LedgerCell extends ServedAuthor {
  cell: string | null;
  cell1: unknown;
  cell2: unknown;
  byUserPlatformId: string | null;
  editType?: string | null;
  createdAt?: string | null;
  firstObservedAt?: string | null;
}

/** One row or column band (`live-diff-structural-shared.ts!LegacyRowColumnBand`). */
export interface LedgerBand extends ServedAuthor {
  address: string;
  userPlatformId: string | null;
}

/** A tab added or removed (`LegacySheetChangeEntry`). */
export interface LedgerSheetItem extends ServedAuthor {
  sheet: string;
  byUserPlatformId: string | null;
}

/** A tab renamed (`LegacySheetRenameEntry`). */
export interface LedgerSheetRename extends ServedAuthor {
  oldSheet: string;
  newSheet: string;
  byUserPlatformId: string | null;
}

/** A tab moved (`LegacySheetReorderEntry`), its 0-based positions. */
export interface LedgerSheetReorder extends LedgerSheetItem {
  fromIndex: number;
  toIndex: number;
}

/** `GET /file-handler/compare-summary/by-enrolled-file/:id`, the fields read here. */
export interface CompareSummary {
  sheets: Array<{
    sheetIndex: number;
    sheetName: string;
    cellChangeCount: number;
    rowColumnChangeCount: number;
  }>;
  sheetDifferences: {
    added?: LedgerSheetItem[];
    removed?: LedgerSheetItem[];
    renamed?: LedgerSheetRename[];
    reordered?: LedgerSheetReorder[];
  } | null;
  snapshotId: string;
  /** ENG-8332 — false when the backend could not check AI links; absent ⇒ true. */
  aiLinksAvailable?: boolean;
  /** `plan_locked` when the organization's plan withholds AI attribution. */
  aiAttribution?: string;
  /** When the withholding began (ISO); null withholds every change. */
  lockedFrom?: string | null;
  /** `updating` while the list is behind the file; absent is complete. */
  ledgerFreshness?: { state: string };
}

/** A `rowColumnChanges` bucket → the legacy row's `changeType`. */
export const BAND_KINDS = {
  rowInsertions: 'row_insert',
  rowDeletions: 'row_delete',
  columnInsertions: 'column_insert',
  columnDeletions: 'column_delete',
} as const;

/** `GET /file-handler/compare-sheet/by-enrolled-file/:id/:sheetIndex`. */
export interface CompareSheetPage {
  sheetName: string;
  cellChanges: LedgerCell[];
  rowColumnChanges: Partial<Record<keyof typeof BAND_KINDS, LedgerBand[]>>;
  nextCursor: string | null;
  /** ENG-8332 — as {@link CompareSummary.aiLinksAvailable}. */
  aiLinksAvailable?: boolean;
  /** As {@link CompareSummary.aiAttribution}. */
  aiAttribution?: string;
  /** As {@link CompareSummary.lockedFrom}. */
  lockedFrom?: string | null;
  /** As {@link CompareSummary.ledgerFreshness}. */
  ledgerFreshness?: { state: string };
}

/**
 * ENG-8332 — a compare body's `aiLinksAvailable`, parsed: only an explicit
 * `false` reads as "not checked", so an older backend that omits the field
 * parses as `true`.
 */
export const linksChecked = (body: { aiLinksAvailable?: unknown }): boolean =>
  body.aiLinksAvailable !== false;

/** The two ledger reads, as `ApiClient` serves them. */
export interface LedgerChangeReader {
  getCompareSummary(enrolledFileInternalId: number): Promise<CompareSummary>;
  getCompareSheet(
    enrolledFileInternalId: number,
    sheetIndex: number,
    snapshotId: string,
    cursor?: string,
  ): Promise<CompareSheetPage>;
}

/**
 * The backend's `X-Client-Surface` spelling of each provenance surface
 * (`client-surface.constants.ts!CLIENT_SURFACE_ALIASES`). The compare routes
 * choose the ledger read from that header alone; without it the backend
 * recomputes from the file bytes, where an editor-less change reads `pending`.
 */
const CLIENT_SURFACES = new Map([
  ['mcp', 'mcp-server'],
  ['gateway', 'mcp-gateway'],
]);

/**
 * The compare calls' surface header, or none for a surface with no spelling.
 * Compare calls only: other routes persist `X-Client-Surface` as the
 * submitting surface, and starting that record is a separate decision.
 */
export function compareSurfaceHeaders(surface: string): Record<string, string> {
  const value = CLIENT_SURFACES.get(surface);
  return value ? { 'X-Client-Surface': value } : {};
}
