import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClient } from '../../api-client.js';
import { createServer } from '../../server.js';

/**
 * ENG-5868 — `GET /enrolled-files` pages at 100 and says so only in the
 * `X-Has-More` / `X-Next-Cursor` response headers (backend
 * `enrolled-files.controller.ts!findAllByUser`). Before this, the client read
 * neither, so a 101st file vanished behind a confident "Found 100 file(s)".
 *
 * Driven end to end — real `ApiClient`, real server, a real MCP client over the
 * in-memory transport — with only `fetch` stubbed, so the headers travel the
 * whole path and no test double needs a cast.
 */

const FILE = {
  internalId: 41,
  platformId: 'file-41',
  fileType: 'microsoft_xlsx',
  driveMsId: 'drive-1',
  name: 'Budget.xlsx',
  hasUncommittedChanges: false,
};

const FULL_PAGE = { 'X-Has-More': 'true', 'X-Next-Cursor': '41' };
const LAST_PAGE = { 'X-Has-More': 'false' };

/** Stubs `fetch` to answer every request with one file and these headers. */
function backendAnswering(headers: Record<string, string>): string[] {
  const requested: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string | URL | Request) => {
      requested.push(String(input));
      return Promise.resolve(
        new Response(JSON.stringify([FILE]), {
          status: 200,
          headers: { 'content-type': 'application/json', ...headers },
        }),
      );
    }),
  );
  return requested;
}

const api = () =>
  new ApiClient({ baseUrl: 'https://api.rockhopper.co', token: 't' });

async function connected(): Promise<Client> {
  const server = createServer(api());
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client(
    { name: 'enrolled-files-paging', version: '1.0.0' },
    { capabilities: {} },
  );
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  return client;
}

async function toolText(
  name: string,
  args: Record<string, string>,
): Promise<string> {
  const client = await connected();
  try {
    const result = await client.callTool({ name, arguments: args });
    return result.content
      .map((block) => (block.type === 'text' ? block.text : ''))
      .join('\n');
  } finally {
    await client.close();
  }
}

async function readFilesResource(): Promise<
  Array<{ mimeType: string | undefined; text: string }>
> {
  const client = await connected();
  try {
    const result = await client.readResource({ uri: 'rockhopper://files' });
    return result.contents.map((part) => ({
      mimeType: part.mimeType,
      text: 'text' in part ? part.text : '',
    }));
  } finally {
    await client.close();
  }
}

afterEach(() => vi.unstubAllGlobals());

describe('ApiClient.listEnrolledFiles paging', () => {
  it('forwards a supplied cursor to the backend', async () => {
    const requested = backendAnswering(LAST_PAGE);

    await api().listEnrolledFiles({ search: 'Bud', cursor: '41' });

    expect(requested).toEqual([
      'https://api.rockhopper.co/enrolled-files?search=Bud&cursor=41',
    ]);
  });

  it('reads X-Has-More and X-Next-Cursor off a full page', async () => {
    backendAnswering(FULL_PAGE);

    const page = await api().listEnrolledFiles();

    expect(page).toEqual({ files: [FILE], hasMore: true, nextCursor: '41' });
  });

  it('reports no further page on a short page', async () => {
    backendAnswering(LAST_PAGE);

    const page = await api().listEnrolledFiles();

    expect(page).toEqual({ files: [FILE], hasMore: false, nextCursor: null });
  });
});

describe.each([
  ['list_files', {}],
  ['search_files', { query: 'Bud' }],
] as const)('%s paging', (tool, args) => {
  it('a full page names the cursor to pass for the next one', async () => {
    backendAnswering(FULL_PAGE);

    const text = await toolText(tool, args);

    expect(text).toContain('Budget.xlsx');
    expect(text).toMatch(/MORE FILES EXIST/);
    expect(text).toContain(`\`${tool}\``);
    expect(text).toContain('cursor="41"');
  });

  it('a short page renders neither the more-files line nor a cursor', async () => {
    backendAnswering(LAST_PAGE);

    const text = await toolText(tool, args);

    expect(text).toContain('Budget.xlsx');
    expect(text).not.toMatch(/MORE FILES EXIST/);
    expect(text).not.toMatch(/cursor/i);
  });

  it('forwards a supplied cursor to the backend, in exactly one request', async () => {
    const requested = backendAnswering(FULL_PAGE);

    const text = await toolText(tool, { ...args, cursor: '41' });

    expect(text).toContain('Budget.xlsx');
    // One request: a full page must NOT be followed inside this call
    // (ENG-3384's connection-pool starvation came from walking every page).
    expect(requested).toHaveLength(1);
    expect(new URL(requested[0]).searchParams.get('cursor')).toBe('41');
  });

  it('its description says results are paged', async () => {
    const client = await connected();
    try {
      const { tools } = await client.listTools();
      const described = tools.find((t) => t.name === tool);
      expect(described?.description).toMatch(/PAGED/);
      expect(described?.inputSchema.properties).toHaveProperty('cursor');
    } finally {
      await client.close();
    }
  });
});

describe('rockhopper://files resource paging', () => {
  it('keeps the JSON array and adds a partial-list note naming list_files and the cursor', async () => {
    backendAnswering(FULL_PAGE);

    const parts = await readFilesResource();

    expect(parts).toHaveLength(2);
    expect(JSON.parse(parts[0].text)).toEqual([FILE]);
    expect(parts[1].mimeType).toBe('text/plain');
    expect(parts[1].text).toMatch(/PARTIAL/);
    expect(parts[1].text).toContain('`list_files`');
    expect(parts[1].text).toContain('cursor="41"');
  });

  it('adds no note when the list is complete', async () => {
    backendAnswering(LAST_PAGE);

    const parts = await readFilesResource();

    expect(parts).toHaveLength(1);
    expect(JSON.parse(parts[0].text)).toEqual([FILE]);
  });

  it('its description says it is one page', async () => {
    const client = await connected();
    try {
      const { resources } = await client.listResources();
      const files = resources.find((r) => r.uri === 'rockhopper://files');
      expect(files?.description).toMatch(/first page/i);
    } finally {
      await client.close();
    }
  });
});
