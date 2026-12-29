/**
 * ENG-11453 — an id a tool receives is one path segment, never a route.
 *
 * Pasted raw, an id holding `/`, `?` or `..` changed which backend route was
 * called, with the person's own token. Driven through the REAL ApiClient over
 * a stubbed fetch (`wire-client.ts`), so what is checked is the URL sent.
 */
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { McpServer } from '@modelcontextprotocol/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ApiClient } from '../../api-client.js';
import { registerTools } from '../../tools/index.js';
import { realClient } from './wire-client.js';

const BASE = 'https://api.test';
/** A coded 404: every call stops at its first request, with no follow-up. */
const REFUSED = { status: 404, body: { code: 'STOP_HERE' } };

const CRAFTED = [
  '',
  '.',
  '..',
  '../admin/users/1',
  'abc/archive',
  'abc\\archive',
  'abc?x=1',
  'abc#x',
  // The backend decodes a path parameter once, so these are the same ids.
  '%2e%2e',
  '..%2Fadmin',
  'abc%5Carchive',
  'abc%3Fx=1',
  'abc%23x',
  // Still encoded after that one decode.
  'abc%252Farchive',
  'abc%',
  // `fetch` drops a tab or a newline from a URL, which would leave `..`.
  '.\t.',
  'abc\n',
  'abc\u0000',
  'abc%00',
  '\ud800',
];

/** An ordinary id of each shape, and the path segment it must be sent as. */
const ORDINARY: ReadonlyArray<readonly [string, string, string]> = [
  ['Microsoft', '01BYE5RZ6QN3ZWBTUFOFD3GSPGOHDJD36K', '01BYE5RZ6QN3ZWBTUFOFD3GSPGOHDJD36K'],
  ['Microsoft with !', 'b!x-Yz_9!123', 'b!x-Yz_9!123'],
  ['Google', '1BxiMVs0XRA5nFMd-vBdBZjgmUUqptlbs74_gvE2upms', '1BxiMVs0XRA5nFMd-vBdBZjgmUUqptlbs74_gvE2upms'],
  ['Smartsheet', '4583173393803140', '4583173393803140'],
  ['uuid', '0198f3a1-2b4c-7d8e-9f01-23456789abcd', '0198f3a1-2b4c-7d8e-9f01-23456789abcd'],
  ['composite', 'drive:abc,def', 'drive%3Aabc%2Cdef'],
  // A resource URI's variables arrive still encoded; not encoded twice.
  ['already encoded', 'b%21abc', 'b!abc'],
];

const sentUrls = () =>
  vi.mocked(globalThis.fetch).mock.calls.map((call) => String(call[0]));

afterEach(() => {
  vi.unstubAllGlobals();
});

type ClientArm = [
  name: string,
  call: (api: ApiClient, id: string) => Promise<unknown>,
  path: (segment: string) => string,
];

const CLIENT_ARMS: ClientArm[] = [
  ['getTeam', (api, id) => api.getTeam(id), (s) => `/teams/${s}`],
  ['getEnrolledFile', (api, id) => api.getEnrolledFile(id), (s) => `/enrolled-files/${s}`],
  [
    'updateEnrolledFile',
    (api, id) => api.updateEnrolledFile(id, { name: 'n' }),
    (s) => `/enrolled-files/${s}`,
  ],
  [
    'getGoogleSheetNames',
    (api, id) => api.getGoogleSheetNames(id),
    (s) => `/google-drive/sheet-names/${s}`,
  ],
  ['getFileVersions', (api, id) => api.getFileVersions(id), (s) => `/file-versions/file/${s}`],
  [
    'getFoldStatus',
    (api, id) => api.getFoldStatus(id),
    (s) => `/file-versions/file/${s}/fold-status`,
  ],
  [
    'getCellHistory',
    (api, id) => api.getCellHistory(id, 'Q1 & Q2', 'A1'),
    (s) => `/file-versions/file/${s}/cell-history?cell=A1&sheetName=Q1+%26+Q2&format=mcp`,
  ],
  [
    'getAnchorHistory',
    (api, id) => api.getAnchorHistory(id, 'p/1'),
    (s) => `/file-versions/file/${s}/cell-history?anchorId=p%2F1&format=mcp`,
  ],
  [
    'getSmartsheetCellHistory',
    (api, id) => api.getSmartsheetCellHistory(id, 'r1', 'c1'),
    (s) => `/file-versions/file/${s}/cell-history?rowAnchorId=r1&columnAnchorId=c1`,
  ],
  [
    'discardChanges',
    (api, id) => api.discardChanges(id, { description: 'd' }),
    (s) => `/file-versions/file/discard-live/${s}`,
  ],
  ['getFileComments', (api, id) => api.getFileComments(id), (s) => `/file-chat/${s}`],
  [
    'getReviewsForLatestVersion',
    (api, id) => api.getReviewsForLatestVersion(id),
    (s) => `/reviews/files/${s}/latest-version/requests`,
  ],
  [
    'removeErpLink',
    (api, id) => api.removeErpLink(7, id),
    (s) => `/integrations/erp-links/files/7/links/${s}`,
  ],
];

describe.each(CLIENT_ARMS)('ApiClient.%s', (_name, call, path) => {
  it.each(CRAFTED.map((id) => [JSON.stringify(id), id]))(
    'refuses %s and sends nothing',
    async (_label, id) => {
      const api = realClient(REFUSED);
      await expect(call(api, id)).rejects.toThrow('Invalid id');
      expect(sentUrls()).toEqual([]);
    },
  );

  it.each(ORDINARY)('sends a %s id to its own route', async (_label, id, segment) => {
    const api = realClient(REFUSED);
    await expect(call(api, id)).rejects.toThrow('404');
    expect(sentUrls()).toEqual([`${BASE}${path(segment)}`]);
  });
});

type ToolArm = {
  label: string;
  tool: string;
  args?: Record<string, unknown>;
  /** The first request an ordinary id makes. */
  first: (segment: string) => string;
};

const file = (s: string) => `/enrolled-files/${s}`;
const fold = (s: string) => `/file-versions/file/${s}/fold-status`;

const TOOL_ARMS: ToolArm[] = [
  { label: 'rename_file', tool: 'rename_file', args: { name: 'n' }, first: file },
  {
    label: 'create_version',
    tool: 'create_version',
    args: { versionType: 'patch', description: 'd' },
    first: file,
  },
  { label: 'discard_changes', tool: 'discard_changes', args: { description: 'd' }, first: file },
  {
    label: 'get_file_versions',
    tool: 'get_file_versions',
    first: (s) => `/file-versions/file/${s}`,
  },
  { label: 'get_file_comments', tool: 'get_file_comments', first: (s) => `/file-chat/${s}` },
  {
    label: 'get_reviews',
    tool: 'get_reviews',
    first: (s) => `/reviews/files/${s}/latest-version/requests`,
  },
  {
    label: 'get_cell_history (cell)',
    tool: 'get_cell_history',
    args: { sheetName: 'Sheet1', cellAddress: 'A1' },
    first: fold,
  },
  {
    label: 'get_cell_history (anchor)',
    tool: 'get_cell_history',
    args: { anchorId: 'p1' },
    first: fold,
  },
  {
    label: 'get_cell_history (Smartsheet)',
    tool: 'get_cell_history',
    args: { rowAnchorId: 'r1', columnAnchorId: 'c1' },
    first: file,
  },
  { label: 'get_unattributed_changes', tool: 'get_unattributed_changes', first: file },
  { label: 'list_erp_links', tool: 'list_erp_links', first: file },
  {
    label: 'link_erp_record',
    tool: 'link_erp_record',
    args: { connectionId: 'c', recordKind: 'property', businessUnit: 'b' },
    first: file,
  },
  { label: 'unlink_erp_record', tool: 'unlink_erp_record', args: { linkId: 'l' }, first: file },
];

/** A real MCP client of every tool, over the real ApiClient. */
async function withTools<T>(use: (client: Client) => Promise<T>): Promise<T> {
  const server = new McpServer({ name: 'path-ids', version: '0.0.0' });
  registerTools(server, realClient(REFUSED), { scope: 'read-write' });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'path-ids', version: '0.0.0' }, { capabilities: {} });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  try {
    return await use(client);
  } finally {
    await client.close();
  }
}

function run(name: string, args: Record<string, unknown>) {
  return withTools(async (client) => {
    const { content, isError } = await client.callTool({ name, arguments: args });
    const text = content.map((block) => (block.type === 'text' ? block.text : '')).join('\n');
    return { text, isError };
  });
}

describe.each(TOOL_ARMS)('$label', ({ tool, args, first }) => {
  it.each(CRAFTED.map((id) => [JSON.stringify(id), id]))(
    'answers an error for %s and sends nothing',
    async (_label, id) => {
      const result = await run(tool, { ...args, fileMsId: id });
      expect(result.isError).toBe(true);
      expect(sentUrls()).toEqual([]);
    },
  );

  it('says what is wrong with the id', async () => {
    const result = await run(tool, { ...args, fileMsId: '../admin' });
    expect(result.text).toContain('Invalid id');
  });

  it.each(ORDINARY)('sends a %s id to its own route', async (_label, id, segment) => {
    await run(tool, { ...args, fileMsId: id });
    expect(sentUrls()[0]).toBe(`${BASE}${first(segment)}`);
  });
});

describe('unlink_erp_record, whose linkId is in a path too', () => {
  it.each(CRAFTED.map((id) => [JSON.stringify(id), id]))(
    'answers an error for the linkId %s and sends nothing',
    async (_label, linkId) => {
      const result = await run('unlink_erp_record', { fileMsId: 'f', linkId });
      expect(result.isError).toBe(true);
      expect(result.text).toContain('Invalid id');
      expect(sentUrls()).toEqual([]);
    },
  );
});

describe('the tools this file covers', () => {
  it('are all the tools that take a file id, but for add_comment', async () => {
    const { tools } = await withTools((client) => client.listTools());
    const takesFileId = tools
      .filter((tool) => 'fileMsId' in (tool.inputSchema.properties ?? {}))
      .map((tool) => tool.name);
    const covered = new Set([...TOOL_ARMS.map((arm) => arm.tool), 'add_comment']);
    expect(new Set(takesFileId)).toEqual(covered);
  });

  it('add_comment sends its id in the body, so the id cannot pick a route', async () => {
    await run('add_comment', {
      fileMsId: '../admin',
      message: 'm',
      versionInternalId: 1,
    });
    expect(sentUrls()).toEqual([`${BASE}/file-chat`]);
    const init = vi.mocked(globalThis.fetch).mock.calls[0][1];
    expect(JSON.parse(String(init?.body))).toMatchObject({ fileMsId: '../admin' });
  });
});
