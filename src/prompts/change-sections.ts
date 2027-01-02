import { aiAttributionFromBody, aiAttributionSuffix } from '../ai-attribution.js';
import { accountNoteSuffix } from '../change-account-words.js';
import { formatSpreadsheetChangeRows, rowAccount } from '../change-row-vocabulary.js';
import { formatDocumentChanges } from '../document-changes.js';
import {
  fileChangesUnavailableText,
  type FileChangesRead,
} from '../file-changes.js';
import { bodyFreshness, openWithFreshness } from '../ledger-freshness.js';
import { quoted } from '../typed-text.js';

/**
 * ENG-6431 — the prompts' own formatting of the shared change read. Documents
 * reuse `formatDocumentChanges` (no second summariser); a refusal reuses the
 * tool's refusal text, so a withheld window is NAMED and never rendered as 0.
 */

/** The `## Unattributed Changes …` section of `summarize-file-changes`. */
export function changeSummarySection(read: FileChangesRead): string {
  switch (read.kind) {
    case 'unavailable':
      return `## Unattributed Changes: unavailable\n${fileChangesUnavailableText(read)}`;
    case 'document':
      return `## Unattributed Changes\n${formatDocumentChanges(read.response, read.file.name)}`;
    case 'spreadsheet_sheet':
    case 'spreadsheet': {
      // KI-097 / ENG-4346 — the prompt reads the UNSCOPED first page, so
      // `totalCount` is a file total; the preview uses up to 20 rows of it.
      const rows = read.kind === 'spreadsheet' ? read.page.changes : read.changes;
      const total = read.kind === 'spreadsheet' ? read.page.totalCount : read.totalCount;
      // ENG-6917 — the tool's shared row vocabulary, never a prompt-local copy,
      // so a structural row (a sheet moved, a row inserted) is NAMED rather
      // than printed as a raw cell edit.
      const shown = rows.slice(0, 20);
      const body = openWithFreshness(
        read.kind === 'spreadsheet' ? read.page : read,
        rows.length,
        rows.length ? formatSpreadsheetChangeRows(shown) : 'None',
        rows.length === 0,
      );
      // The documents' renderer appends both notes itself.
      const attribution =
        read.kind === 'spreadsheet'
          ? aiAttributionFromBody(read.page)
          : read.aiAttribution;
      const notes =
        aiAttributionSuffix(attribution) + accountNoteSuffix(shown.map(rowAccount));
      return `## Unattributed Changes (${total} total)\n${body}${notes}`;
    }
  }
}

/** What a count says beside itself while the ledger is behind the file. */
function countNote(body: unknown): string {
  const { state, refusedSheet } = bodyFreshness(body);
  if (state === 'current') return '';
  const why =
    refusedSheet === undefined
      ? 'Rockhopper is still recording changes to this file'
      : `The sheet ${quoted(refusedSheet)} is too large to compare, and waiting will not change that`;
  return (
    ` so far. ${why}: do not report this as the full count, or a zero as no ` +
    'changes.'
  );
}

/** The single-line change count of `file-overview`. */
export function changeCountLine(read: FileChangesRead): string {
  switch (read.kind) {
    case 'unavailable':
      return `## Unattributed Changes: unavailable\n${fileChangesUnavailableText(read)}`;
    case 'document':
      // A truncated window is a LOWER bound, and says so.
      return (
        (read.response.truncated
          ? `## Unattributed Changes: more than ${read.response.rows.length}`
          : `## Unattributed Changes: ${read.response.rows.length}`) +
        countNote(read.response)
      );
    case 'spreadsheet':
      return `## Unattributed Changes: ${read.page.totalCount}${countNote(read.page)}`;
    case 'spreadsheet_sheet':
      return `## Unattributed Changes: ${read.totalCount}${countNote(read)}`;
  }
}
