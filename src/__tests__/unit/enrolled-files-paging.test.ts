import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClient } from '../../api-client.js';
import { registerResources } from '../../resources/index.js';
import { registerTools } from '../../tools/index.js';
import { createMockApiClient, createMockMcpServer } from './test-helpers.js';

/**
 * ENG-5868 — `GET /enrolled-files` pages at 100 and says so only in the
 * `X-Has-More` / `X-Next-Cursor` response headers (backend
 * `enrolled-files.controller.ts!findAllByUser`). Before this, the client read
 * neither, so a 101st file vanished behind a confident "Found 100 file(s)".
 */

const FILE = {
  internalId: 41,
  platformId: 'file-41',
  fileType: 'microsoft_xlsx',
  driveMsId: 'drive-1',
  name: 'Budget.xlsx',
  hasUncommittedChanges: false,
};

const FULL_PAGE = { files: [FILE], hasMore: true, nextCursor: '41' };
const LAST_PAGE = { files: [FILE], hasMore: false, nextCursor: null };

function toolHandler(name: string, page: unknown) {
  const server = createMockMcpServer();
  const api = createMockApiClient();
  api.listEnrolledFiles.mockResolvedValue(page);
  registerTools(server as any, api as any);
  const call = server.registerTool.mock.calls.find((c) => c[0] === name);
  if (!call) throw new Error(`tool ${name} is not registered`);
  return { api, handler: call[2], description: call[1].description as string };
}

function fetchReturning(headers: Record<string, string>) {
  return vi.fn().mockResolvedValue({
    ok: true,
    status: 200,
    statusText: 'OK',
    headers: new Headers(headers),
    json: () => Promise.resolve([FILE]),
    text: () => Promise.resolve(JSON.stringify([FILE])),
  });
}

describe('ApiClient.listEnrolledFiles paging', () => {
  afterEach(() => vi.unstubAllGlobals());

  const client = () =>
    new ApiClient({ baseUrl: 'https://api.rockhopper.co', token: 't' });

  it('forwards a supplied cursor to the backend', async () => {
    const fetchSpy = fetchReturning({ 'X-Has-More': 'false' });
    vi.stubGlobal('fetch', fetchSpy);

    await client().listEnrolledFiles({ search: 'Bud', cursor: '41' });

    expect(fetchSpy.mock.calls[0][0]).toBe(
      'https://api.rockhopper.co/enrolled-files?search=Bud&cursor=41',
    );
  });

  it('reads X-Has-More and X-Next-Cursor off a full page', async () => {
    vi.stubGlobal(
      'fetch',
      fetchReturning({ 'X-Has-More': 'true', 'X-Next-Cursor': '41' }),
    );

    const page = await client().listEnrolledFiles();

    expect(page).toEqual({ files: [FILE], hasMore: true, nextCursor: '41' });
  });

  it('reports no further page on a short page', async () => {
    vi.stubGlobal('fetch', fetchReturning({ 'X-Has-More': 'false' }));

    const page = await client().listEnrolledFiles();

    expect(page).toEqual({ files: [FILE], hasMore: false, nextCursor: null });
  });
});

describe.each([
  ['list_files', {}],
  ['search_files', { query: 'Bud' }],
] as const)('%s paging', (tool, args) => {
  it('a full page names the cursor to pass for the next one', async () => {
    const { handler } = toolHandler(tool, FULL_PAGE);

    const text: string = (await handler(args)).content[0].text;

    expect(text).toContain('Budget.xlsx');
    expect(text).toMatch(/MORE FILES EXIST/);
    expect(text).toContain(`\`${tool}\``);
    expect(text).toContain('cursor="41"');
  });

  it('a short page renders neither the more-files line nor a cursor', async () => {
    const { handler } = toolHandler(tool, LAST_PAGE);

    const text: string = (await handler(args)).content[0].text;

    expect(text).toContain('Budget.xlsx');
    expect(text).not.toMatch(/MORE FILES EXIST/);
    expect(text).not.toMatch(/cursor/i);
  });

  it('forwards a supplied cursor to the API, and calls it exactly once', async () => {
    const { api, handler } = toolHandler(tool, FULL_PAGE);

    await handler({ ...args, cursor: '41' });

    // Once: a full page must NOT be followed inside this call (ENG-3384's
    // connection-pool starvation came from walking every page).
    expect(api.listEnrolledFiles).toHaveBeenCalledTimes(1);
    expect(api.listEnrolledFiles).toHaveBeenCalledWith(
      expect.objectContaining({ cursor: '41' }),
    );
  });

  it('its description says results are paged', () => {
    const { description } = toolHandler(tool, LAST_PAGE);
    expect(description).toMatch(/PAGED/);
  });
});

describe('rockhopper://files resource paging', () => {
  function read(page: unknown) {
    const server = createMockMcpServer();
    const api = createMockApiClient();
    api.listEnrolledFiles.mockResolvedValue(page);
    registerResources(server as any, api as any);
    const call = server.registerResource.mock.calls.find(
      (c) => c[0] === 'enrolled-files',
    );
    if (!call) throw new Error('enrolled-files resource is not registered');
    return { handler: call[3], description: call[2].description as string };
  }

  it('keeps the JSON array and adds a partial-list note naming list_files and the cursor', async () => {
    const { handler } = read(FULL_PAGE);

    const result = await handler(new URL('rockhopper://files'));

    expect(JSON.parse(result.contents[0].text)).toEqual([FILE]);
    expect(result.contents).toHaveLength(2);
    expect(result.contents[1].text).toMatch(/PARTIAL/);
    expect(result.contents[1].text).toContain('`list_files`');
    expect(result.contents[1].text).toContain('cursor="41"');
  });

  it('adds no note when the list is complete', async () => {
    const { handler } = read(LAST_PAGE);

    const result = await handler(new URL('rockhopper://files'));

    expect(result.contents).toHaveLength(1);
    expect(JSON.parse(result.contents[0].text)).toEqual([FILE]);
  });

  it('its description says it is one page', () => {
    expect(read(LAST_PAGE).description).toMatch(/first page/i);
  });
});
