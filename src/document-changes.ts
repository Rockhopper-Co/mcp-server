/**
 * ENG-5397 — the CHANGE MODEL a file has, and the refusal for every case where
 * this server cannot answer about one.
 *
 * ## The defect this closes
 *
 * `get_unattributed_changes` read `/unattributed-changes`, which is a
 * SPREADSHEET-ONLY lane: the `unattributed_change` row requires a `sheetName`
 * and the sheet route additionally filters `changeType = 'cell'`, so a Word
 * document or a PowerPoint deck returned `[]` from it by construction — not
 * because nothing changed, but because no document row can exist in that table.
 * The tool rendered that as "No unattributed changes found for this file." and
 * an assistant told the customer their contract was clean.
 *
 * A plausible zero is the most dangerous thing a tool can return, because
 * unlike a refusal it does not look like a non-answer. Same sentence as
 * `cell-history-unavailable.ts`, same reason, one lane over.
 *
 * ## Deliberately NOT part of `not-ready.ts`
 *
 * That vocabulary is "come back later", and every field of its payload
 * (`retryAfterSeconds`) is wrong for most of what is refused here. Retrying
 * cannot make an unknown file type known. Where a retry IS the right advice —
 * an enrolment still landing — `not-ready.ts` is still what answers, and this
 * module never shadows it.
 */

import { aiAttributionFromBody, aiAttributionSuffix } from './ai-attribution.js';
import { accountClause, accountNoteSuffix } from './change-account-words.js';
import { openWithFreshness } from './ledger-freshness.js';
import { linePlace } from './line-place.js';
import {
  aiLinksClause,
  aiLinksUnavailableSuffix,
  documentChangeLabel,
  documentChangeWord,
  documentSide,
} from './change-row-vocabulary.js';
import type { DocumentChangeRow, DocumentChangesResponse } from './types.js';

export {
  changeModelForFileType,
  type ChangeModel,
  type KnownFileType,
} from './file-type-model.js';

/** Why a document-change answer is being refused. */
export type DocumentChangesUnavailableReason =
  /** The file type is not one this build knows, so its change model is unknown. */
  | 'unknown_file_type'
  /** A worksheet filter was passed for a file that has no worksheets. */
  | 'sheet_filter_not_applicable'
  /** The backend withheld the window rather than serving it. */
  | 'window_withheld';

/** Grep marker; also the first token of every refusal an assistant sees. */
export const DOCUMENT_CHANGES_UNAVAILABLE_MARKER = 'DOCUMENT_CHANGES_UNAVAILABLE';

export interface DocumentChangesUnavailableResult {
  /** The SDK's `CallToolResult` carries an index signature; mirror it. */
  [key: string]: unknown;
  content: Array<{ type: 'text'; text: string }>;
  isError: true;
}

/**
 * What the caller can DO, per reason.
 *
 * Customer-facing copy rule: say what the caller can do next, never how our
 * pipeline works and never whose platform is responsible. "PowerPoint gives
 * add-ins no way to…" is banned; so is naming a poller, a cadence or a table.
 */
const NEXT_STEP: Record<DocumentChangesUnavailableReason, string> = {
  unknown_file_type:
    'Ask the user what kind of file this is. Rockhopper tracks changes for ' +
    'workbooks, Word documents, PowerPoint decks, PDFs, Markdown and text ' +
    'files, and JSON and XML files; this file is none of those as far as ' +
    'this connection can tell.',
  sheet_filter_not_applicable:
    'Call this tool again without `sheetName` to get the whole file.',
  window_withheld:
    'Tell the user the change list for this file is not available right now ' +
    'and offer to compare two versions instead.',
};

/**
 * The tool answer for a document-change read this server cannot make.
 *
 * Three defences, the same three `notReadyToolResult` and
 * `cellHistoryUnavailableToolResult` use, because one is not enough against a
 * model that wants to be helpful: `isError`, prose that names the wrong
 * inference explicitly, and a JSON object to branch on.
 */
export function documentChangesUnavailableToolResult(ctx: {
  reason: DocumentChangesUnavailableReason;
  fileMsId: string;
  fileName?: string | null;
  /** The backend's own decline code, when it supplied one. */
  declineReason?: string | null;
}): DocumentChangesUnavailableResult {
  const payload = {
    status: 'unavailable',
    reason: ctx.reason,
    fileMsId: ctx.fileMsId,
    declineReason: ctx.declineReason ?? null,
  };
  const subject = ctx.fileName ? `"${ctx.fileName}"` : 'this file';
  return {
    content: [
      {
        type: 'text',
        text:
          `${DOCUMENT_CHANGES_UNAVAILABLE_MARKER} — this is NOT a result and ` +
          `NOT an empty result.\n` +
          `Rockhopper cannot report the change list for ${subject}.\n` +
          `Do NOT say the file has no changes, that nothing changed, that it ` +
          `is unchanged, or that the change log is empty — none of that is ` +
          `known.\n` +
          `${NEXT_STEP[ctx.reason]}\n` +
          JSON.stringify(payload),
      },
    ],
    isError: true,
  };
}

/**
 * The value part of a row, as the change log draws it: an added unit shows its
 * after side only, a removed one its before side only, any other change both.
 * Both sides are stored (ENG-4511).
 */
function rowSides(row: DocumentChangeRow, word: string | undefined): string {
  if (word === 'added') return documentSide(row.toValue);
  if (word === 'removed') return documentSide(row.fromValue);
  return `${documentSide(row.fromValue)} → ${documentSide(row.toValue)}`;
}

/** ENG-8332 — the account a row prints: the served name, then the editor's id. */
export const documentRowAccount = (row: DocumentChangeRow) =>
  row.editorName ?? row.editorPlatformId;

/**
 * One rendered row.
 *
 * Named by `anchorProviderId` — the identity of the THING that changed, stable
 * across edits — never by an ordinal. A shape also names its slide by
 * `containerProviderId`, which is an OPAQUE id and is deliberately NOT rendered
 * as "Slide N": it carries no position, and `containerOrdinal` is null on every
 * row either lane writes, so a slide NUMBER is not a fact this server holds.
 *
 * ENG-6608 — the kind reads in the change log's word, never the ledger's
 * event type; a kind this build cannot read prints no word at all.
 *
 * ENG-11702 — a paragraph whose line and character are known says them after
 * its id, which stays first: it is what the next read is asked by.
 */
export function formatDocumentRow(row: DocumentChangeRow): string {
  const unit = row.anchorLabel
    ? `${row.anchorLabel} (${row.anchorProviderId ?? 'unidentified'})`
    : (row.anchorProviderId ?? 'unidentified');
  const where =
    row.containerProviderId !== null
      ? `slide ${row.containerProviderId} / ${unit}`
      : unit;
  const account = accountClause(documentRowAccount(row), row.accountBasis);
  const when = row.occurredAt ?? row.firstObservedAt;
  const capped = row.truncated ? ' [text shortened]' : '';
  const label = documentChangeLabel(row.changeKind, row.anchorProviderId);
  const place = linePlace(row.lineCharAddress);
  const at = place ? `, ${place}` : '';
  return (
    `- **${where}**${at}${label ? ` (${label})` : ''}: ` +
    `${rowSides(row, documentChangeWord(row.changeKind))}` +
    `${account}${aiLinksClause(row.aiLinks)} — ${when}${capped}`
  );
}

/**
 * The served answer, rendered.
 *
 * ONLY CALLED ON A SERVED WINDOW. A withheld one (`declineReason` non-null) is
 * a REFUSAL and goes through {@link documentChangesUnavailableToolResult}
 * instead — routing both through one renderer is how a withheld window comes to
 * be described as an empty one.
 */
export function formatDocumentChanges(
  response: DocumentChangesResponse & { aiLinksAvailable?: boolean },
  fileName: string,
): string {
  // ENG-8332 — only an explicit false is "not checked"; absent is checked.
  // The envelope's `aiAttribution` / `lockedFrom` say when the organization's
  // plan withheld AI attribution; absent reads as shown.
  const note =
    aiLinksUnavailableSuffix(response.aiLinksAvailable !== false) +
    aiAttributionSuffix(aiAttributionFromBody(response)) +
    accountNoteSuffix(response.rows.map(documentRowAccount));
  const scope =
    `Changes to "${fileName}" since the last saved version ` +
    `(${response.windowStart}).`;
  if (response.rows.length === 0) {
    // An honest zero: the window WAS served, and it was empty. The window is
    // named so the caller can see what the answer covers — which a reader that
    // could not see the rows at all was never able to say.
    // While the ledger is behind the file the zero is not that claim.
    const none = `${scope}\nNo changes recorded in this window.`;
    return openWithFreshness(response, 0, none, true) + note;
  }
  const lines = [
    `${response.rows.length} change(s). ${scope}`,
    '',
    response.rows.map(formatDocumentRow).join('\n'),
  ];
  if (response.truncated) {
    lines.push('');
    // The backend offers `nextCursor` here (ENG-5634), but this tool does not
    // page on it, so say the list was cut rather than implying it is whole.
    lines.push(
      'More changes exist than are shown here. Ask the user to save a ' +
        'version to start a smaller list, or open the file in Rockhopper to ' +
        'see all of them.',
    );
  }
  return openWithFreshness(response, response.rows.length, lines.join('\n'), false) + note;
}
