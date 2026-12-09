/**
 * ENG-10649 (plan 137 SP06) — the wire shapes of backend `GET /docs/search`
 * and `GET /docs/page` (backend `src/docs-corpus/dto/docs-routes.dto.ts`).
 *
 * Both answer from the public docs and marketing corpus, never tenant data,
 * and both are bounded by the backend: at most 5 passages and 6,000
 * characters, with `dropped` counting what the bound left out.
 */

/** Which corpus a passage came from. Docs outrank marketing. */
export type DocsCorpusKind = 'docs' | 'marketing';

interface DocsPassage {
  /** `<page id>#<anchor>`; `get_doc_page` accepts it. */
  readonly id: string;
  /** The URL to cite, with its anchor. */
  readonly url: string;
  /** The heading of this passage. */
  readonly section: string;
  readonly text: string;
}

interface DocsSearchHit extends DocsPassage {
  /** The page title. */
  readonly page: string;
  readonly corpus: DocsCorpusKind;
}

export interface DocsSearchResponse {
  /** Best first. */
  readonly hits: readonly DocsSearchHit[];
  /** Matching passages left out by the limit or the character cap. */
  readonly dropped: number;
}

export interface DocsPageResponse {
  readonly id: string;
  /** The page URL, without an anchor. */
  readonly url: string;
  readonly page: string;
  readonly corpus: DocsCorpusKind;
  /** In reading order. */
  readonly chunks: readonly DocsPassage[];
  /** Passages of this page left out by the character cap. */
  readonly dropped: number;
}

/** The backend's 404 code for an id that names no page. */
export const DOCS_PAGE_NOT_FOUND = 'docs_page_not_found';

/** The backend's bounds on the two routes' inputs (`DocsSearchQueryDto`). */
export const DOCS_QUERY_MAX_CHARS = 300;
export const DOCS_SEARCH_LIMIT_MAX = 5;
export const DOCS_PAGE_ID_MAX_CHARS = 300;
