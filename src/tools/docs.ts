import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { RockhopperApiError, type ApiClient } from '../api-client.js';
import {
  DOCS_PAGE_ID_MAX_CHARS,
  DOCS_PAGE_NOT_FOUND,
  DOCS_QUERY_MAX_CHARS,
  DOCS_SEARCH_LIMIT_MAX,
  type DocsCorpusKind,
  type DocsPageResponse,
  type DocsSearchResponse,
} from '../docs-corpus.js';
import type { ToolAnnotations } from './tool-annotations.js';

/**
 * ENG-10649 (plan 137 SP06) — `search_docs` and `get_doc_page`: Rockhopper's
 * published documentation (and its marketing pages), so an assistant answers
 * "how do I…" questions from the docs and cites them.
 *
 * On the read floor for every token: both routes read the public corpus only,
 * write nothing and touch no tenant data (backend `docs-corpus.controller.ts`).
 * `openWorldHint: false` — Rockhopper's backend answers, not Microsoft or
 * Google.
 */

const CITE = 'Cite the URL of any passage you use.';
const MARKETING_LABEL =
  '[marketing material from the Rockhopper website, not product documentation]';

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  openWorldHint: false,
} satisfies ToolAnnotations;

type ToolText = { content: { type: 'text'; text: string }[]; isError?: true };

const text = (body: string): ToolText => ({
  content: [{ type: 'text', text: body }],
});
const failure = (body: string): ToolText => ({
  content: [{ type: 'text', text: body }],
  isError: true,
});

const label = (corpus: DocsCorpusKind): string =>
  corpus === 'marketing' ? ` ${MARKETING_LABEL}` : '';

const plural = (n: number, word: string): string =>
  `${n} more ${word}${n === 1 ? '' : 's'}`;

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

function renderSearch(query: string, result: DocsSearchResponse): string {
  if (result.hits.length === 0) {
    return (
      `No published docs passage matches "${query}". Rephrase the search, ` +
      'or tell the user the documentation does not cover it rather than ' +
      'answering as if it did.'
    );
  }
  const passages = result.hits.map(
    (hit, i) =>
      `${i + 1}. **${hit.page} — ${hit.section}**${label(hit.corpus)}\n` +
      `   URL: ${hit.url}\n` +
      `   Passage id (for get_doc_page): ${hit.id}\n\n` +
      `${hit.text}`,
  );
  const lines = [
    `Found ${result.hits.length} passage(s) for "${query}". ${CITE}`,
    ...passages,
  ];
  if (result.dropped > 0) {
    lines.push(
      `${plural(result.dropped, 'passage')} matched than fit in this answer. ` +
        'Narrow the question, or call get_doc_page with a passage id to read its whole page.',
    );
  }
  return lines.join('\n\n');
}

function renderPage(page: DocsPageResponse): string {
  const lines = [
    `**${page.page}**${label(page.corpus)}\nURL: ${page.url}\n${CITE}`,
    ...page.chunks.map(
      (chunk) => `### ${chunk.section}\nURL: ${chunk.url}\n\n${chunk.text}`,
    ),
  ];
  if (page.dropped > 0) {
    lines.push(
      `${plural(page.dropped, 'passage')} of this page did not fit in this answer.`,
    );
  }
  return lines.join('\n\n');
}

export function registerDocsTools(server: McpServer, api: ApiClient): void {
  server.registerTool(
    'search_docs',
    {
      title: 'Search Rockhopper Docs',
      description:
        "Search Rockhopper's published documentation (and its marketing " +
        'pages) for passages that answer a question about using, setting up ' +
        'or administering Rockhopper. Returns up to 5 passages, best first, ' +
        'each with the URL to cite. Marketing passages are labelled as ' +
        'marketing material. Use `get_doc_page` with a passage id to read ' +
        'the whole page. This searches documentation, not the user\'s files: ' +
        'use `search_files` for those.',
      inputSchema: z.object({
        query: z
          .string()
          .min(1)
          .max(DOCS_QUERY_MAX_CHARS)
          .describe('The question, in words.'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(DOCS_SEARCH_LIMIT_MAX)
          .optional()
          .describe(`At most this many passages; ${DOCS_SEARCH_LIMIT_MAX} when omitted.`),
      }),
      annotations: READ_ONLY,
    },
    async ({ query, limit }) => {
      try {
        return text(renderSearch(query, await api.searchDocs(query, limit)));
      } catch (error) {
        return failure(`Docs search failed: ${errorText(error)}`);
      }
    },
  );

  server.registerTool(
    'get_doc_page',
    {
      title: 'Get Rockhopper Docs Page',
      description:
        'Read one page of the published Rockhopper documentation, every ' +
        'passage in reading order with the URL to cite. Takes a page id or ' +
        'a passage id exactly as `search_docs` returned it.',
      inputSchema: z.object({
        id: z
          .string()
          .min(1)
          .max(DOCS_PAGE_ID_MAX_CHARS)
          .describe('A page id, or a passage id from `search_docs`.'),
      }),
      annotations: READ_ONLY,
    },
    async ({ id }) => {
      try {
        return text(renderPage(await api.getDocPage(id)));
      } catch (error) {
        if (
          error instanceof RockhopperApiError &&
          error.status === 404 &&
          error.code === DOCS_PAGE_NOT_FOUND
        ) {
          return failure(
            `No docs page has the id "${id}". Use a page or passage id ` +
              'exactly as `search_docs` returned it.',
          );
        }
        return failure(`Reading the docs page failed: ${errorText(error)}`);
      }
    },
  );
}
