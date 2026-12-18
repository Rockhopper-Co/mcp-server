import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClient } from '../../api-client.js';
import { createServer } from '../../server.js';

/**
 * ENG-10709 — Smartsheet discovery decided "already in Rockhopper" from the
 * FIRST page of `GET /enrolled-files` only (100 rows, newest first), so a
 * sheet enrolled before the newest 100 files read as not added.
 *
 * Driven end to end — real `ApiClient`, real server, a real MCP client over
 * the in-memory transport — with only `fetch` stubbed, the shape
 * `enrolled-files-paging.test.ts` (ENG-5868) uses.
 */

const SHEET_ID = '4583173393803140';
const SHEET = {
  kind: 'sheet',
  id: SHEET_ID,
  name: 'Q4 Forecast',
  permalink: 'https://app.smartsheet.com/sheets/abc',
  enrollable: true,
  unsupportedReason: null,
};
const WORKBOOK = {
  internalId: 900,
  platformId: 'file-900',
  fileType: 'microsoft_xlsx',
  driveMsId: 'drive-1',
  name: 'Budget.xlsx',
  hasUncommittedChanges: false,
};
const ENROLLED_SHEET = {
  internalId: 12,
  platformId: SHEET_ID,
  fileType: 'smartsheet_sheet',
  driveMsId: '',
  name: 'Q4 Forecast',
  hasUncommittedChanges: false,
};

const json = (body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json', ...headers },
  });

/**
 * Stubs `fetch`: Smartsheet search and browse answer {@link SHEET}; each
 * `/enrolled-files` request is answered by `page(cursor)`. Returns the
 * enrolled-files URLs requested, in order.
 */
function backend(page: (cursor: string | null) => Response): URL[] {
  const enrolledReads: URL[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string | URL | Request) => {
      const url = new URL(String(input));
      if (url.pathname.startsWith('/smartsheet-drive/')) {
        return Promise.resolve(
          json({ query: 'forecast', totalCount: 1, items: [SHEET] }),
        );
      }
      if (url.pathname === '/enrolled-files') {
        enrolledReads.push(url);
        return Promise.resolve(page(url.searchParams.get('cursor')));
      }
      return Promise.resolve(new Response('not stubbed', { status: 599 }));
    }),
  );
  return enrolledReads;
}

/** Page one holds a workbook and says more exist; page two holds the sheet. */
const sheetOnPageTwo = (cursor: string | null) =>
  cursor === null
    ? json([WORKBOOK], { 'X-Has-More': 'true', 'X-Next-Cursor': '900' })
    : json([ENROLLED_SHEET], { 'X-Has-More': 'false' });

/** Every page says another exists, and never holds the sheet. */
const endless = (cursor: string | null) => {
  const next = String(Number(cursor ?? '100000') - 1);
  return json([WORKBOOK], { 'X-Has-More': 'true', 'X-Next-Cursor': next });
};

async function toolText(
  name: string,
  args: Record<string, string>,
): Promise<string> {
  const server = createServer(
    new ApiClient({ baseUrl: 'https://api.rockhopper.co', token: 't' }),
    { capabilities: ['files:write'] },
  );
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client(
    { name: 'smartsheet-enrolled-paging', version: '1.0.0' },
    { capabilities: {} },
  );
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  try {
    const result = await client.callTool({ name, arguments: args });
    return JSON.stringify(result);
  } finally {
    await client.close();
  }
}

const SEARCH = { query: 'forecast', provider: 'smartsheet' };
const BROWSE = { provider: 'smartsheet' };
const INCOMPLETE = /ENROLLED STATE MAY BE INCOMPLETE/;

afterEach(() => vi.unstubAllGlobals());

describe('search_drive_files with provider smartsheet reads every enrolled page', () => {
  it('reports a sheet enrolled on page two as already in Rockhopper', async () => {
    const reads = backend(sheetOnPageTwo);

    const text = await toolText('search_drive_files', SEARCH);

    // The walk itself: page two was asked for with page one's cursor.
    expect(reads.map((u) => u.searchParams.get('cursor'))).toEqual([
      null,
      '900',
    ]);
    expect(text).toContain('Q4 Forecast');
    expect(text).toContain('already in Rockhopper');
    expect(text).not.toContain('not in Rockhopper yet');
    expect(text).not.toMatch(INCOMPLETE);
  });

  it('asks for the backend maximum page size on every page', async () => {
    const reads = backend(sheetOnPageTwo);

    await toolText('search_drive_files', SEARCH);

    expect(reads).toHaveLength(2);
    expect(reads.map((u) => u.searchParams.get('limit'))).toEqual([
      '500',
      '500',
    ]);
  });

  it('stops at the page cap and says enrolled state may be incomplete', async () => {
    const reads = backend(endless);

    const text = await toolText('search_drive_files', SEARCH);

    // Five pages of 500, never the whole corpus (ENG-3384).
    expect(reads).toHaveLength(5);
    expect(text).toContain('not in Rockhopper yet');
    expect(text).toMatch(INCOMPLETE);
    expect(text).toContain('2,500');
  });
});

describe('list_unenrolled_files with provider smartsheet reads every enrolled page', () => {
  it('counts a sheet enrolled on page two as already in Rockhopper', async () => {
    const reads = backend(sheetOnPageTwo);

    const text = await toolText('list_unenrolled_files', BROWSE);

    expect(reads).toHaveLength(2);
    expect(text).toContain('1 sheet(s) here are already in Rockhopper');
    expect(text).not.toMatch(INCOMPLETE);
  });

  it('stops at the page cap and says enrolled state may be incomplete', async () => {
    const reads = backend(endless);

    const text = await toolText('list_unenrolled_files', BROWSE);

    expect(reads).toHaveLength(5);
    expect(text).toContain('1 sheet(s) not yet in Rockhopper');
    expect(text).toMatch(INCOMPLETE);
  });
});
