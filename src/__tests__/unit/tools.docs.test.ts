import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClient } from '../../api-client.js';
import { registerDocsTools } from '../../tools/docs.js';
import { createMockMcpServer } from './test-helpers.js';

/**
 * ENG-10649 (plan 137 SP06) — `search_docs` and `get_doc_page`, over backend
 * `GET /docs/search` and `GET /docs/page` (backend `docs-corpus.controller.ts`).
 *
 * The fixtures are invented placeholder text: this repository is public, so no
 * real docs or corpus text goes in it.
 */

const CITE = 'Cite the URL of any passage you use.';

const docsHit = {
  id: 'guide/example-page#first-heading',
  url: 'https://docs.example.test/guide/example-page#first-heading',
  page: 'Example page',
  section: 'First heading',
  text: 'Placeholder passage alpha.',
  corpus: 'docs' as const,
};

const marketingHit = {
  id: 'pricing#plans',
  url: 'https://www.example.test/pricing#plans',
  page: 'Pricing',
  section: 'Plans',
  text: 'Placeholder passage beta.',
  corpus: 'marketing' as const,
};

const page = {
  id: 'guide/example-page',
  url: 'https://docs.example.test/guide/example-page',
  page: 'Example page',
  corpus: 'docs' as const,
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

type ToolResult = { content: { text: string }[]; isError?: boolean };
type Handler = (args: Record<string, unknown>) => Promise<ToolResult>;
interface Registration {
  annotations: Record<string, boolean>;
  inputSchema: { safeParse(v: unknown): { success: boolean } };
}

function register(api: unknown) {
  const server = createMockMcpServer();
  registerDocsTools(server as never, api as never);
  const calls = server.registerTool.mock.calls;
  return {
    handlers: new Map(calls.map((c): [string, Handler] => [c[0] as string, c[2] as Handler])),
    configs: new Map(calls.map((c): [string, Registration] => [c[0] as string, c[1] as Registration])),
  };
}

function stubApi() {
  return {
    searchDocs: vi.fn().mockResolvedValue({ hits: [docsHit], dropped: 0 }),
    getDocPage: vi.fn().mockResolvedValue(page),
  };
}

let api: ReturnType<typeof stubApi>;
let handlers: Map<string, Handler>;

beforeEach(() => {
  api = stubApi();
  handlers = register(api).handlers;
});

const call = (name: string, args: Record<string, unknown>) => {
  const handler = handlers.get(name);
  if (!handler) throw new Error(`${name} was not registered`);
  return handler(args);
};

describe('registration', () => {
  it('registers exactly search_docs and get_doc_page, both read-only', () => {
    const { configs } = register(stubApi());
    expect([...configs.keys()]).toEqual(['search_docs', 'get_doc_page']);
    for (const config of configs.values()) {
      expect(config.annotations).toEqual({
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      });
    }
  });

  it('bounds the inputs the way the backend validates them', () => {
    const { configs } = register(stubApi());
    const search = configs.get('search_docs')?.inputSchema;
    const pageSchema = configs.get('get_doc_page')?.inputSchema;
    expect(search?.safeParse({ query: 'how do I sign up' }).success).toBe(true);
    expect(search?.safeParse({ query: 'q', limit: 5 }).success).toBe(true);
    expect(search?.safeParse({ query: '' }).success).toBe(false);
    expect(search?.safeParse({ query: 'x'.repeat(301) }).success).toBe(false);
    expect(search?.safeParse({ query: 'q', limit: 6 }).success).toBe(false);
    expect(search?.safeParse({ query: 'q', limit: 0 }).success).toBe(false);
    expect(pageSchema?.safeParse({ id: 'guide/example-page' }).success).toBe(true);
    expect(pageSchema?.safeParse({ id: '' }).success).toBe(false);
  });
});

describe('search_docs', () => {
  it('lists each passage with its URL and asks for a citation', async () => {
    const result = await call('search_docs', { query: 'example', limit: 3 });
    expect(api.searchDocs).toHaveBeenCalledWith('example', 3);
    const text = result.content[0].text;
    expect(result.isError).toBeUndefined();
    expect(text).toContain(CITE);
    expect(text).toContain(docsHit.url);
    expect(text).toContain(docsHit.id);
    expect(text).toContain('Example page');
    expect(text).toContain('First heading');
    expect(text).toContain('Placeholder passage alpha.');
    expect(text).not.toMatch(/marketing material/i);
    expect(text).not.toMatch(/more passages? matched/i);
  });

  it('labels a marketing passage as marketing material, and only that one', async () => {
    api.searchDocs.mockResolvedValue({ hits: [docsHit, marketingHit], dropped: 0 });
    const text = (await call('search_docs', { query: 'price' })).content[0].text;
    expect(api.searchDocs).toHaveBeenCalledWith('price', undefined);
    const [docsPart, marketingPart] = text.split(marketingHit.url);
    expect(docsPart).toContain(docsHit.url);
    expect(text.match(/marketing material/gi)).toHaveLength(1);
    // The label sits in the marketing passage's own entry.
    const marketingEntry = text.slice(text.indexOf(marketingHit.page));
    expect(marketingEntry).toMatch(/marketing material/i);
    expect(marketingPart).toContain('Placeholder passage beta.');
  });

  it('says more matched than fit when the backend dropped passages', async () => {
    api.searchDocs.mockResolvedValue({ hits: [docsHit], dropped: 4 });
    const text = (await call('search_docs', { query: 'example' })).content[0].text;
    expect(text).toContain(docsHit.url);
    expect(text).toMatch(/4 more passages matched than fit/);
  });

  it('answers a clear no-match, not an error, when nothing matches', async () => {
    api.searchDocs.mockResolvedValue({ hits: [], dropped: 0 });
    const result = await call('search_docs', { query: 'nothing here' });
    expect(result.isError).toBeUndefined();
    expect(result.content[0].text).toMatch(/No published docs passage matches "nothing here"/);
    expect(result.content[0].text).not.toContain('https://');
  });

  it('returns a tool error when the request fails', async () => {
    api.searchDocs.mockRejectedValue(new Error('Rockhopper API 500: boom'));
    const result = await call('search_docs', { query: 'example' });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('Rockhopper API 500: boom');
  });
});

describe('get_doc_page', () => {
  it('lists every passage of the page with its URL and asks for a citation', async () => {
    const result = await call('get_doc_page', { id: 'guide/example-page' });
    expect(api.getDocPage).toHaveBeenCalledWith('guide/example-page');
    const text = result.content[0].text;
    expect(result.isError).toBeUndefined();
    expect(text).toContain(CITE);
    expect(text).toContain(page.url);
    for (const chunk of page.chunks) {
      expect(text).toContain(chunk.url);
      expect(text).toContain(chunk.section);
      expect(text).toContain(chunk.text);
    }
    expect(text.indexOf('First heading')).toBeLessThan(text.indexOf('Second heading'));
    expect(text).not.toMatch(/marketing material/i);
  });

  it('says when passages of the page did not fit, and labels a marketing page', async () => {
    api.getDocPage.mockResolvedValue({ ...page, corpus: 'marketing', dropped: 2 });
    const text = (await call('get_doc_page', { id: 'guide/example-page' })).content[0].text;
    expect(text).toMatch(/2 more passages of this page did not fit/);
    expect(text).toMatch(/marketing material/i);
  });
});

describe('get_doc_page over the real client', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function realClient(status: number, body: unknown) {
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: status >= 200 && status < 300,
      status,
      statusText: status === 404 ? 'Not Found' : 'OK',
      headers: { get: () => null },
      json: () => Promise.resolve(body),
      text: () => Promise.resolve(JSON.stringify(body)),
    });
    vi.stubGlobal('fetch', fetchSpy);
    const client = new ApiClient({ baseUrl: 'https://api.example.test', token: 'rh_pat_test' });
    return { client, fetchSpy };
  }

  it('turns a docs_page_not_found 404 into a clear tool error', async () => {
    const { client } = realClient(404, {
      statusCode: 404,
      code: 'docs_page_not_found',
      message: 'No docs page has that id',
    });
    const handler = register(client).handlers.get('get_doc_page');
    const result = await handler?.({ id: 'guide/missing' });
    expect(result?.isError).toBe(true);
    expect(result?.content[0].text).toMatch(/No docs page has the id "guide\/missing"/);
    expect(result?.content[0].text).toMatch(/search_docs/);
  });

  it('calls GET /docs/page with the id encoded', async () => {
    const { client, fetchSpy } = realClient(200, page);
    await client.getDocPage('guide/example-page#first heading');
    expect(fetchSpy.mock.calls[0][0]).toBe(
      'https://api.example.test/docs/page?id=guide%2Fexample-page%23first+heading',
    );
  });

  it('calls GET /docs/search with q, and limit only when given', async () => {
    const { client, fetchSpy } = realClient(200, { hits: [], dropped: 0 });
    await client.searchDocs('sign up & pay', 2);
    await client.searchDocs('sign up');
    expect(fetchSpy.mock.calls[0][0]).toBe(
      'https://api.example.test/docs/search?q=sign+up+%26+pay&limit=2',
    );
    expect(fetchSpy.mock.calls[1][0]).toBe('https://api.example.test/docs/search?q=sign+up');
  });
});
