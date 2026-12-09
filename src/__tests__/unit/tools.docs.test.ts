import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { McpServer } from '@modelcontextprotocol/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClient } from '../../api-client.js';
import { registerDocsTools } from '../../tools/docs.js';

/**
 * ENG-10649 (plan 137 SP06) — `search_docs` and `get_doc_page`, over backend
 * `GET /docs/search` and `GET /docs/page` (backend `docs-corpus.controller.ts`),
 * driven through the real `ApiClient` and the real MCP protocol so the wire
 * (path, query string, 404 body `code`) is what is tested.
 *
 * The fixtures are invented placeholder text: this repository is public, so no
 * real docs or corpus text goes in it.
 */

const BASE = 'https://api.example.test';
const CITE = 'Cite the URL of any passage you use.';

const docsHit = {
  id: 'guide/example-page#first-heading',
  url: 'https://docs.example.test/guide/example-page#first-heading',
  page: 'Example page',
  section: 'First heading',
  text: 'Placeholder passage alpha.',
  corpus: 'docs',
};

const marketingHit = {
  id: 'pricing#plans',
  url: 'https://www.example.test/pricing#plans',
  page: 'Pricing',
  section: 'Plans',
  text: 'Placeholder passage beta.',
  corpus: 'marketing',
};

const page = {
  id: 'guide/example-page',
  url: 'https://docs.example.test/guide/example-page',
  page: 'Example page',
  corpus: 'docs',
  chunks: [
    {
      id: 'guide/example-page#first-heading',
      url: 'https://docs.example.test/guide/example-page#first-heading',
      section: 'First heading',
      text: 'Placeholder passage alpha.',
    },
    {
      id: 'guide/example-page#second-heading',
      url: 'https://docs.example.test/guide/example-page#second-heading',
      section: 'Second heading',
      text: 'Placeholder passage gamma.',
    },
  ],
  dropped: 0,
};

interface Served {
  status: number;
  body: unknown;
}

let routes: Map<string, Served>;
let requested: string[];
let client: Client;

function serve(path: '/docs/search' | '/docs/page', status: number, body: unknown) {
  routes.set(path, { status, body });
}

const fetchStub = vi.fn((input: string): Promise<Response> => {
  requested.push(input);
  const served = routes.get(new URL(input).pathname);
  if (!served) return Promise.reject(new Error(`unexpected request ${input}`));
  return Promise.resolve(
    new Response(JSON.stringify(served.body), {
      status: served.status,
      statusText: served.status === 404 ? 'Not Found' : 'Error',
      headers: { 'content-type': 'application/json' },
    }),
  );
});

beforeEach(async () => {
  routes = new Map();
  requested = [];
  serve('/docs/search', 200, { hits: [docsHit], dropped: 0 });
  serve('/docs/page', 200, page);
  vi.stubGlobal('fetch', fetchStub);
  const server = new McpServer({ name: 'docs-tools-test', version: '0.0.0' });
  registerDocsTools(server, new ApiClient({ baseUrl: BASE, token: 'rh_pat_test' }));
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: 'docs-tools-test-client', version: '0.0.0' }, { capabilities: {} });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
});

afterEach(async () => {
  await client.close();
  vi.unstubAllGlobals();
});

async function call(
  name: string,
  args: Record<string, unknown>,
): Promise<{ text: string; isError: boolean }> {
  const result = await client.callTool({ name, arguments: args });
  const content: unknown[] = Array.isArray(result.content) ? result.content : [];
  const text = content
    .map((item) =>
      typeof item === 'object' && item !== null && 'text' in item && typeof item.text === 'string'
        ? item.text
        : '',
    )
    .join('\n');
  return { text, isError: result.isError === true };
}

describe('registration', () => {
  it('lists exactly search_docs and get_doc_page, both read-only, with bounded inputs', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(['search_docs', 'get_doc_page']);
    for (const tool of tools) {
      expect(tool.annotations).toMatchObject({
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      });
    }
    expect(tools[0].inputSchema).toMatchObject({
      required: ['query'],
      properties: {
        query: { type: 'string', minLength: 1, maxLength: 300 },
        limit: { type: 'integer', minimum: 1, maximum: 5 },
      },
    });
    expect(tools[1].inputSchema).toMatchObject({
      required: ['id'],
      properties: { id: { type: 'string', minLength: 1, maxLength: 300 } },
    });
  });
});

describe('search_docs', () => {
  it('lists each passage with its URL and asks for a citation', async () => {
    const { text, isError } = await call('search_docs', { query: 'sign up & pay', limit: 3 });
    expect(requested).toEqual([`${BASE}/docs/search?q=sign+up+%26+pay&limit=3`]);
    expect(isError).toBe(false);
    expect(text).toContain(CITE);
    for (const value of [docsHit.url, docsHit.id, docsHit.page, docsHit.section, docsHit.text]) {
      expect(text).toContain(value);
    }
    expect(text).not.toMatch(/marketing material/i);
    expect(text).not.toMatch(/more passages? matched/i);
  });

  it('sends no limit when none is given', async () => {
    await call('search_docs', { query: 'sign up' });
    expect(requested).toEqual([`${BASE}/docs/search?q=sign+up`]);
  });

  it('labels a marketing passage as marketing material, and only that one', async () => {
    serve('/docs/search', 200, { hits: [docsHit, marketingHit], dropped: 0 });
    const { text } = await call('search_docs', { query: 'price' });
    expect(text.match(/marketing material/gi)).toHaveLength(1);
    const docsEntry = text.slice(text.indexOf(docsHit.page), text.indexOf(marketingHit.page));
    const marketingEntry = text.slice(text.indexOf(marketingHit.page));
    expect(docsEntry).toContain(docsHit.url);
    expect(docsEntry).not.toMatch(/marketing material/i);
    expect(marketingEntry).toMatch(/marketing material/i);
    expect(marketingEntry).toContain(marketingHit.url);
    expect(marketingEntry).toContain(marketingHit.text);
  });

  it('says more matched than fit when the backend dropped passages', async () => {
    serve('/docs/search', 200, { hits: [docsHit], dropped: 4 });
    const { text } = await call('search_docs', { query: 'example' });
    expect(text).toContain(docsHit.url);
    expect(text).toMatch(/4 more passages matched than fit/);
  });

  it('answers a clear no-match, not an error, when nothing matches', async () => {
    serve('/docs/search', 200, { hits: [], dropped: 0 });
    const { text, isError } = await call('search_docs', { query: 'nothing here' });
    expect(isError).toBe(false);
    expect(text).toMatch(/No published docs passage matches "nothing here"/);
    expect(text).not.toContain('https://');
  });

  it('returns a tool error when the request fails', async () => {
    serve('/docs/search', 500, { statusCode: 500, message: 'boom' });
    const { text, isError } = await call('search_docs', { query: 'example' });
    expect(isError).toBe(true);
    expect(text).toMatch(/^Docs search failed: Rockhopper API 500/);
  });
});

describe('get_doc_page', () => {
  it('lists every passage of the page in order, with URLs and the citation line', async () => {
    const { text, isError } = await call('get_doc_page', { id: 'guide/example-page#first heading' });
    expect(requested).toEqual([`${BASE}/docs/page?id=guide%2Fexample-page%23first+heading`]);
    expect(isError).toBe(false);
    expect(text).toContain(CITE);
    expect(text).toContain(page.url);
    for (const chunk of page.chunks) {
      expect(text).toContain(chunk.url);
      expect(text).toContain(chunk.section);
      expect(text).toContain(chunk.text);
    }
    expect(text.indexOf('First heading')).toBeLessThan(text.indexOf('Second heading'));
    expect(text).not.toMatch(/marketing material/i);
    expect(text).not.toMatch(/did not fit/);
  });

  it('says when passages of the page did not fit, and labels a marketing page', async () => {
    serve('/docs/page', 200, { ...page, corpus: 'marketing', dropped: 2 });
    const { text } = await call('get_doc_page', { id: 'guide/example-page' });
    expect(text).toContain(page.chunks[0].url);
    expect(text).toMatch(/2 more passages of this page did not fit/);
    expect(text).toMatch(/marketing material/i);
  });

  it('turns a docs_page_not_found 404 into a clear tool error', async () => {
    serve('/docs/page', 404, {
      statusCode: 404,
      code: 'docs_page_not_found',
      message: 'No docs page has that id',
    });
    const { text, isError } = await call('get_doc_page', { id: 'guide/missing' });
    expect(isError).toBe(true);
    expect(text).toMatch(/^No docs page has the id "guide\/missing"\. Use a page or passage id/);
  });

  it('keeps any other failure distinct from not-found', async () => {
    serve('/docs/page', 404, { statusCode: 404, message: 'Cannot GET /docs/page' });
    const { text, isError } = await call('get_doc_page', { id: 'guide/example-page' });
    expect(isError).toBe(true);
    expect(text).toMatch(/^Reading the docs page failed: Rockhopper API 404/);
  });
});
