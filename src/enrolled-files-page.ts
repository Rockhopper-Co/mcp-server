import type { EnrolledFile } from './types.js';

/**
 * ENG-5868 — one page of `GET /enrolled-files`.
 *
 * The backend pages that route at 100 rows (ENG-3384,
 * `get-enrolled-file.dto.ts!DEFAULT_ENROLLED_FILES_PAGE_SIZE`) and keeps the
 * body a plain array, so whether another page exists travels ONLY in the
 * `X-Has-More` and `X-Next-Cursor` response headers
 * (`enrolled-files.controller.ts!findAllByUser`). A caller that reads the body
 * alone sees the first 100 files as the whole list. Kept out of
 * `api-client.ts`, which is over the line cap.
 */
export interface EnrolledFilesQuery {
  search?: string;
  matchIn?: 'name' | 'comments' | 'versions' | 'all';
  /** The `X-Next-Cursor` of the previous page, passed back unchanged. */
  cursor?: string;
  /** Page size; the backend refuses above 500 (`MAX_ENROLLED_FILES_PAGE_SIZE`). */
  limit?: number;
}

export interface EnrolledFilesPage {
  files: EnrolledFile[];
  hasMore: boolean;
  /** `null` exactly when `hasMore` is false. */
  nextCursor: string | null;
}

export function enrolledFilesPath(params?: EnrolledFilesQuery): string {
  const query = new URLSearchParams();
  if (params?.search) query.set('search', params.search);
  if (params?.matchIn) query.set('matchIn', params.matchIn);
  if (params?.cursor) query.set('cursor', params.cursor);
  if (params?.limit) query.set('limit', String(params.limit));
  const qs = query.toString();
  return qs ? `/enrolled-files?${qs}` : '/enrolled-files';
}

/**
 * The backend's cursor is the last row's `internalId` and it says so
 * (`get-enrolled-file.dto.ts`, the `cursor` docblock), so a page that reports
 * more without the cursor header still has one to give.
 */
export function enrolledFilesPage(
  files: EnrolledFile[],
  headers: { get(name: string): string | null } | undefined,
): EnrolledFilesPage {
  const hasMore = headers?.get('X-Has-More') === 'true';
  if (!hasMore) return { files, hasMore, nextCursor: null };
  const last = files[files.length - 1];
  const nextCursor =
    headers?.get('X-Next-Cursor') ?? (last ? String(last.internalId) : null);
  return { files, hasMore: nextCursor !== null, nextCursor };
}

/**
 * The line a tool ends with when another page exists. Written to the MODEL,
 * naming the exact next call, the shape `list_unenrolled_files` uses
 * (`list-unenrolled-render.ts!moreToCome`). It does not tell the model to walk
 * to the end: a 6,000-file corpus is 60 calls, and narrowing with a search is
 * usually the better next step.
 */
export function moreFilesLine(tool: string, nextCursor: string | null): string {
  if (!nextCursor) return '';
  return (
    '\n\nMORE FILES EXIST — this is one page, not the whole list. For the ' +
    `next page, call \`${tool}\` with the same arguments and ` +
    `\`cursor="${nextCursor}"\`. When looking for one file, a narrower ` +
    'search is usually quicker than paging. Do not report a file as absent, ' +
    'or give a total, until a response comes back without this line.'
  );
}

/** Tool-description sentence and the `cursor` input, shared by both tools. */
export const PAGED_DESCRIPTION =
  'Results are PAGED, at most 100 files per call: a response that ends with ' +
  'a cursor has more files past it. ';

export const CURSOR_DESCRIPTION =
  'Cursor from the previous response\'s more-files line, passed back ' +
  'unchanged to read the next page. Omit for the first page.';
