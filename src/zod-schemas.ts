/**
 * Zod schemas for ApiClient response validation (KI-096).
 *
 * Opt-in per call site via the `responseSchema` argument to
 * `ApiClient.request()`. Parse failures throw with a clear message so
 * future backend↔mcp-server contract drift fails loudly instead of
 * silently rendering `undefined` in tool outputs (as it did pre-fix for
 * `get_cell_history`, `resolve_comment`, and `rename_file`).
 *
 * Each schema only declares fields the formatters actually consume —
 * unknown fields are stripped, missing required fields throw. Optional
 * fields keep their typed-as-undefined shape if absent.
 *
 * Schemas live in their own file rather than alongside `types.ts` so a
 * future sweep ticket can migrate the remaining ApiClient methods
 * without each fix needing to touch the shared types module.
 */
import { z } from 'zod';

/**
 * Backend `PATCH /file-chat/:chatId` returns the updated FileChat
 * entity after KI-096 (was UpdateResult). The formatter only reads
 * `internalId` + `resolved`, but the schema captures the common
 * surface that mcp-server depends on.
 */
export const FileChatSchema = z
  .object({
    internalId: z.number().int(),
    message: z.string().nullable().optional(),
    resolved: z.boolean().nullable().optional(),
    cellReference: z.string().nullable().optional(),
    createdAt: z.union([z.string(), z.date()]).optional(),
    updatedAt: z.union([z.string(), z.date()]).optional(),
  })
  .passthrough();

/**
 * Backend `PATCH /enrolled-files/:fileMsId` returns the updated
 * EnrolledFile entity after KI-096 (was UpdateResult). The
 * `rename_file` formatter reads `name` + `platformId`.
 */
export const EnrolledFileSchema = z
  .object({
    internalId: z.number().int().optional(),
    platformId: z.string(),
    name: z.string(),
    fileType: z.string().optional(),
    driveMsId: z.string().optional(),
    hasUncommittedChanges: z.boolean().nullable().optional(),
  })
  .passthrough();

/**
 * Backend `GET /file-versions/file/:fileMsId/cell-history?format=mcp`
 * returns the normalized projection added by KI-096. The mcp-server
 * formatter reads all four fields.
 */
/**
 * ENG-8331 — one AI prompt linked to a change. Defaulted to `[]` on every row
 * schema so a client on this version parses an older backend that omits it.
 */
export const AiLinkSchema = z.object({
  vendor: z.string(),
  evidenceKind: z.string(),
  promptId: z.string(),
});
const AiLinksSchema = z.array(AiLinkSchema).default([]);

export const CellHistoryEntrySchema = z.object({
  versionId: z.string(),
  value: z.unknown(),
  changedBy: z.string().nullable(),
  changedByName: z.string().nullable().optional(),
  // Any string: a value this build does not know must not fail the read.
  accountBasis: z.string().nullable().optional(),
  changedAt: z.string(),
  aiLinks: AiLinksSchema,
  // ENG-1638 (P3-2) remainder: the widened ledger-served projection. Optional —
  // an older backend carries only the four core fields.
  formula: z.string().nullable().optional(),
  provenance: z.string().optional(),
  actorKind: z.string().nullable().optional(),
  // The actor claim; `plan_locked` when the organization's plan withheld it.
  actorClaim: z.string().nullable().optional(),
  drivingHuman: z.string().nullable().optional(),
  formatted: z.string().optional(),
});

export const CellHistoryEntryArraySchema = z.array(CellHistoryEntrySchema);

/**
 * Backend `GET /file-versions/file/:fileMsId/fold-status` (KI-1399) — the
 * authoritative queue read the strict no-partial gate consults before any
 * change-history surface serves a row (plan 02 ruling 5). Schema-parsed
 * because a drifted/absent `foldPending` must fail loudly: silently
 * `undefined` would coerce falsy and serve partial rows, which is the exact
 * failure the gate exists to prevent.
 */
export const FoldStatusSchema = z
  .object({
    fileMsId: z.string().optional(),
    foldPending: z.boolean(),
    foldTargetVersionId: z.number().int().nullable(),
    checkedAt: z.string().optional(),
  })
  .passthrough();

const LineCharPointSchema = z.object({
  line: z.number().int().min(1),
  char: z.number().int().min(1),
  page: z.number().nullable().optional(),
  pageLine: z.number().nullable().optional(),
});
const LineCharSpanSchema = z.object({
  start: LineCharPointSchema,
  end: LineCharPointSchema,
});

/**
 * ENG-11702 — a change's line and character (backend `LineCharAddressDto`). An
 * address that does not read whole is dropped, never half kept: without its
 * earlier side a change would read as an added paragraph. The read goes on.
 */
const LineCharAddressSchema = z
  .object({
    from: LineCharSpanSchema.optional(),
    to: LineCharSpanSchema.optional(),
  })
  .passthrough()
  .optional()
  .catch(undefined);

/** One paragraph or shape change (ENG-5397). Passthrough: the served row
 * carries more fields than this client renders, and an added one must not
 * fail the parse. */
export const DocumentChangeRowSchema = z
  .object({
    eventId: z.string(),
    kind: z.string(),
    containerProviderId: z.string().nullable().default(null),
    anchorProviderId: z.string().nullable().default(null),
    anchorLabel: z.string().nullable().default(null),
    changeKind: z.string(),
    editorPlatformId: z.string().nullable().default(null),
    // ENG-8332 — the editor's display name; absent on an older backend.
    editorName: z.string().nullable().optional(),
    accountBasis: z.string().nullable().optional(),
    occurredAt: z.string().nullable().default(null),
    firstObservedAt: z.string(),
    fromValue: z.record(z.string(), z.unknown()).nullable().default(null),
    toValue: z.record(z.string(), z.unknown()).nullable().default(null),
    truncated: z.boolean().default(false),
    lineCharAddress: LineCharAddressSchema,
    aiLinks: AiLinksSchema,
  })
  .passthrough();

/**
 * Backend `GET /cell-change-events/document-changes` (ENG-5397).
 *
 * `declineReason` IS PARSED AND REQUIRED-OR-NULL ON PURPOSE. It is the only
 * field that separates "the window was served and was empty" from "the window
 * was WITHHELD", and those are opposite answers wearing one shape — an empty
 * `rows`. A drifted or absent field would read as `undefined`, coerce falsy,
 * and turn every withheld window into a confident "nothing changed", which is
 * the exact failure this whole read exists to prevent. Same reasoning as
 * `FoldStatusSchema` above, and the stakes are identical.
 */
export const DocumentChangesResponseSchema = z
  .object({
    rows: z.array(DocumentChangeRowSchema),
    truncated: z.boolean(),
    declineReason: z.string().nullable(),
    windowStart: z.string(),
    // ENG-8332 — absent on an older backend, whose links are what it served.
    aiLinksAvailable: z.boolean().default(true),
    // `aiAttribution` / `lockedFrom` (AI attribution withheld by the plan) ride
    // the passthrough untyped: `ai-attribution.ts` reads them without trusting
    // their type, so an unexpected value never fails the read.
  })
  .passthrough();

/**
 * ENG-4347 — `GET /file-handler/by-enrolled-file/:id/live/workbook-manifest`,
 * the workbook's sheet CATALOGUE (names and indices, zero cell bytes).
 *
 * Parsed rather than trusted because this route passes the parser's manifest
 * through opaquely — `backend` `file-handler.controller.ts` says so in the
 * comment above the per-sheet routes, and `WorkbookManifestResponseDto` is
 * documentation for Swagger rather than a runtime contract. A drifted or
 * absent `sheets` must fail LOUDLY here: silently `undefined` would make the
 * existence check answer "not a sheet in this workbook" for every sheet of
 * every workbook, which is the false negative this ticket exists to remove
 * pointed in the opposite direction.
 */
export const WorkbookManifestSchema = z
  .object({
    sheets: z.array(
      z
        .object({
          name: z.string(),
          index: z.number().int().optional(),
        })
        .passthrough(),
    ),
  })
  .passthrough();

/**
 * ENG-4347 — `GET /google-drive/sheet-names/:fileId` answers with a bare array
 * of tab names (`google-drive.controller.ts!getSheetNames` returns
 * `Promise<string[]>`). Native Google Sheets only; an `.xlsx` sitting in Drive
 * is a workbook the Sheets API will not open, and takes the manifest route.
 */
export const GoogleSheetNamesSchema = z.array(z.string());

/**
 * ENG-6433 — `GET /file-versions/file/:fileMsId/cell-history?anchorId=…`, the
 * history of ONE paragraph or shape (backend ENG-6432,
 * `document-anchor-history.service.ts!DocumentAnchorHistoryResponse`). Same
 * route as a cell's history; the anchor arm answers with this envelope, in
 * either `format`.
 *
 * `anchorLane` is REQUIRED: a deck answer covers one capture lane's key space,
 * and a drifted field would let one lane's rows read as the shape's whole
 * history.
 */
export const DocumentAnchorHistorySchema = z
  .object({
    documentType: z.string(),
    anchorId: z.string(),
    anchorLane: z.enum(['task_pane', 'file_bytes', 'both']),
    // ENG-8763 — `lineage`: matched through the element's recorded lineage.
    anchorIdentity: z.enum(['lineage', 'provider_id', 'positional']).nullable(),
    history: z.array(
      DocumentChangeRowSchema.extend({
        boundVersionId: z.number().int().nullable().default(null),
      }),
    ),
    truncated: z.boolean(),
    // ENG-7243 — the body form of the freshness answer, where the body is an
    // object. Optional: absent means the response says nothing either way.
    ledgerFreshness: z
      .object({ state: z.enum(['current', 'updating']) })
      .passthrough()
      .optional(),
    // ENG-8763 — false when the backend could not check the rows' AI links;
    // absent (an older backend) reads as checked.
    aiLinksAvailable: z.boolean().default(true),
    // As on `DocumentChangesResponseSchema`: the withheld fields pass through.
  })
  .passthrough();
