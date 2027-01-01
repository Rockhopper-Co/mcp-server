import { ResourceTemplate } from '@modelcontextprotocol/server';
import type { McpServer } from '@modelcontextprotocol/server';
import {
  aiAttributionFromBody,
  aiAttributionWithheldNote,
} from '../ai-attribution.js';
import type { ApiClient } from '../api-client.js';
import { accountNote } from '../change-account-words.js';
import { rowAccount } from '../change-row-vocabulary.js';
import { documentRowAccount } from '../document-changes.js';
import {
  fileChangesUnavailableText,
  readFileChanges,
  type FileChangesRead,
} from '../file-changes.js';
import { updatingNote } from '../ledger-freshness.js';

/** The account each row of a served read names. */
function namedAccounts(read: Exclude<FileChangesRead, { kind: 'unavailable' }>) {
  if (read.kind === 'document') return read.response.rows.map(documentRowAccount);
  const rows = read.kind === 'spreadsheet' ? read.page.changes : read.changes;
  return rows.map(rowAccount);
}

export function registerChangeResources(
  server: McpServer,
  api: ApiClient,
): void {
  // KI-078 (ENG-1381): template only, no per-file expansion into resources/list.
  // Previously this enumerated only files with `hasUncommittedChanges === true` —
  // a per-call API request that scaled linearly with file count.
  server.registerResource(
    'unattributed-changes',
    new ResourceTemplate('rockhopper://files/{fileMsId}/changes', {
      list: undefined,
    }),
    {
      title: 'Unattributed Changes',
      description:
        'Changes since the last saved version: cell changes for a workbook ' +
        '(the paginated envelope), paragraph or shape changes for a document ' +
        'or deck (the document-change window).',
      mimeType: 'application/json',
    },
    async (uri, { fileMsId }) => {
      // KI-097: the resource returns the first page's envelope
      // (`{changes, nextCursor, totalCount, snapshotId}`), not a bare array.
      // ENG-6757: read from the ledger compare routes; each row is the legacy
      // row minus the five bookkeeping fields (`ledger-changes.ts`).
      // Plan 02 ruling 5 (STRICT) — a resource read has no `isError` channel,
      // so an incomplete window must THROW. The SDK renders that as a protocol
      // error, which is the only shape here that cannot be mistaken for an
      // empty change set.
      // ENG-2824 (enrolment) is enforced inside the shared read as well.
      // ENG-6431 — the SAME dispatch `get_unattributed_changes` uses, so a
      // document no longer reads the spreadsheet-only lane and serves
      // `totalCount: 0`. A refusal (unknown type, withheld window) THROWS: a
      // resource has no `isError` channel, and an empty body is the one shape
      // that would be read as "nothing changed".
      const read = await readFileChanges(api, fileMsId as string);
      if (read.kind === 'unavailable') {
        throw new Error(fileChangesUnavailableText(read));
      }
      const body =
        read.kind === 'document'
          ? read.response
          : read.kind === 'spreadsheet'
            ? read.page
            : read.changes;
      // Both bodies carry the backend's `aiAttribution` / `lockedFrom` when
      // the organization's plan withheld AI attribution; the note a tool
      // appends rides along too, since a resource reader sees only the JSON.
      // Nothing is added when shown, so an entitled body keeps its bytes.
      const withheld = aiAttributionWithheldNote(aiAttributionFromBody(body));
      // Where a row names an account, the body says what a name is.
      const accounts = namedAccounts(read);
      const account = accountNote(accounts);
      // The body's own `ledgerFreshness` says so too; the sentence says what
      // not to conclude from it. One account per row, so this is the row count.
      const updating = updatingNote(body, accounts.length);
      const served = Array.isArray(body)
        ? body
        : {
            ...body,
            ...(withheld === null ? {} : { aiAttributionNote: withheld }),
            ...(account === null ? {} : { accountNote: account }),
            ...(updating === null ? {} : { updatingNote: updating }),
          };
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify(served, null, 2),
          },
        ],
      };
    },
  );
}
