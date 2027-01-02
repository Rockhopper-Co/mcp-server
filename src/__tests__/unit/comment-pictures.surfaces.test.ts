/**
 * A comment can hold pictures, with or without text. Nothing here serves the
 * pictures, so every place that prints a comment says how many it has.
 */
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { McpServer } from '@modelcontextprotocol/server';
import { describe, expect, it } from 'vitest';

import { ApiClient } from '../../api-client.js';
import { registerPrompts } from '../../prompts/index.js';
import { registerResources } from '../../resources/index.js';
import { registerTools } from '../../tools/index.js';
import { createMockApiClient } from './test-helpers.js';

const ONE = '[1 picture, open in Rockhopper to see it]';
const TWO = '[2 pictures, open in Rockhopper to see them]';
const AT = '2026-12-30T10:00:00.000Z';

const picture = (id: string) => ({ id, contentType: 'image/png', width: 640, height: 480 });

const comment = (over: Record<string, unknown> = {}) => ({
  internalId: 201,
  message: 'See the totals',
  source: 'rockhopper',
  cellReference: null,
  resolved: false,
  authorName: 'Ada',
  authorEmail: null,
  createdAt: AT,
  updatedAt: AT,
  editedOn: null,
  replies: [],
  ...over,
});

const withPictures = comment({ pictures: [picture('p-1'), picture('p-2')] });
const picturesAlone = comment({ message: '', pictures: [picture('p-1'), picture('p-2')] });

/** What an edit can leave: no text and no pictures. */
const EMPTY: [string, Record<string, unknown>][] = [
  ['an empty list', { message: '', pictures: [] }],
  ['no field, from an older backend', { message: '' }],
];

/** A real ApiClient whose every route is a mock, so nothing needs a cast. */
const mockedClient = () =>
  Object.assign(new ApiClient({ baseUrl: 'https://api.test', token: 't' }), createMockApiClient());

const serving = (...comments: unknown[]) => {
  const api = mockedClient();
  api.getFileComments.mockResolvedValue(comments);
  return api;
};

/** Asks a real MCP client of every tool, prompt and resource over `api`. */
async function asking<T>(api: ApiClient, ask: (client: Client) => Promise<T>): Promise<T> {
  const server = new McpServer({ name: 'comment-pictures', version: '0.0.0' });
  registerTools(server, api);
  registerPrompts(server, api);
  registerResources(server, api);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client(
    { name: 'comment-pictures', version: '0.0.0' },
    { capabilities: {} },
  );
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  try {
    return await ask(client);
  } finally {
    await client.close();
  }
}

const toolText = (api: ApiClient) =>
  asking(api, async (client) => {
    const { content } = await client.callTool({
      name: 'get_file_comments',
      arguments: { fileMsId: 'file-1' },
    });
    return content.map((block) => (block.type === 'text' ? block.text : '')).join('\n');
  });

const promptText = (api: ApiClient) =>
  asking(api, async (client) => {
    const { messages } = await client.getPrompt({
      name: 'unresolved-comments',
      arguments: { fileMsId: 'file-1' },
    });
    return messages.map(({ content }) => (content.type === 'text' ? content.text : '')).join('\n');
  });

const resource = (api: ApiClient, uri: string) =>
  asking(api, async (client) => {
    const { contents } = await client.readResource({ uri });
    const body: unknown = JSON.parse(
      contents.map((part) => ('text' in part ? part.text : '')).join(''),
    );
    return body;
  });

describe('get_file_comments', () => {
  it('prints the pictures after the text', async () => {
    expect(await toolText(serving(withPictures))).toContain(
      `**Ada**: "See the totals" ${TWO} — ${AT} (id: 201)`,
    );
  });

  it('prints the pictures alone when there is no text', async () => {
    expect(await toolText(serving(picturesAlone))).toContain(`**Ada**: ${TWO} — ${AT} (id: 201)`);
  });

  it("prints a reply's own pictures", async () => {
    const reply = comment({ internalId: 202, message: '', pictures: [picture('p-3')] });
    expect(await toolText(serving(comment({ replies: [reply] })))).toContain(
      `**Ada**: ${ONE} — ${AT} (id: 202)`,
    );
  });

  it.each([
    ['an empty list', { pictures: [] }],
    ['no field, from an older backend', {}],
  ])('prints no picture line for %s', async (_name, over) => {
    expect(await toolText(serving(comment(over)))).toContain(
      `**Ada**: "See the totals" — ${AT} (id: 201)`,
    );
  });

  it.each(EMPTY)('prints empty quotes for no text and %s', async (_name, over) => {
    expect(await toolText(serving(comment(over)))).toContain(`**Ada**: "" — ${AT} (id: 201)`);
  });
});

describe('the unresolved-comments prompt', () => {
  it('prints the pictures after the text, and alone when there is none', async () => {
    const text = await promptText(serving(withPictures, picturesAlone));
    expect(text).toContain(`"See the totals" ${TWO} (${AT})`);
    expect(text).toContain(`**Ada**: ${TWO} (${AT})`);
  });

  it.each(EMPTY)('prints empty quotes for no text and %s', async (_name, over) => {
    expect(await promptText(serving(comment(over)))).toContain(`**Ada**: "" (${AT})`);
  });
});

describe('the resources that serve comments', () => {
  // Fields the backend does not send today, so that one added there later
  // still does not leave through the raw JSON.
  const stored = {
    ...picture('p-1'),
    objectKey: 'comment-pictures/7/p-1.png',
    sha256: 'abc123',
  };
  const reply = comment({ internalId: 202, message: '', pictures: [stored] });
  const thread = comment({ pictures: [stored], replies: [reply] });
  const served = [
    {
      message: `See the totals ${ONE}`,
      pictures: [picture('p-1')],
      replies: [{ message: ONE, pictures: [picture('p-1')] }],
    },
  ];

  it('the file comments name the pictures and hold no storage key', async () => {
    const body = await resource(serving(thread), 'rockhopper://files/file-1/comments');
    expect(body).toMatchObject(served);
    expect(JSON.stringify(body)).not.toMatch(/objectKey|sha256/);
  });

  it('a review names the pictures of its comments and holds no storage key', async () => {
    const api = mockedClient();
    api.getReview.mockResolvedValue({ id: 401, subject: 'Q1', comments: [thread] });
    const body = await resource(api, 'rockhopper://reviews/401');
    expect(body).toMatchObject({ id: 401, subject: 'Q1', comments: served });
    expect(JSON.stringify(body)).not.toMatch(/objectKey|sha256/);
  });

  it.each(EMPTY)('serve an empty message for no text and %s', async (_name, over) => {
    const api = serving(comment(over));
    api.getReview.mockResolvedValue({ id: 401, comments: [comment(over)] });
    expect(await resource(api, 'rockhopper://files/file-1/comments')).toMatchObject([
      { message: '' },
    ]);
    expect(await resource(api, 'rockhopper://reviews/401')).toMatchObject({
      comments: [{ message: '' }],
    });
  });

  it("a review prints a mention in a comment as a name, not the person's address", async () => {
    const api = mockedClient();
    const message = '@{{"id":"u-7","displayName":"Ada","email":"ada@example.test"}} please check';
    api.getReview.mockResolvedValue({ id: 401, comments: [comment({ message })] });
    const body = await resource(api, 'rockhopper://reviews/401');
    expect(body).toMatchObject({ comments: [{ message: '@Ada please check' }] });
    expect(JSON.stringify(body)).not.toContain('ada@example.test');
  });
});
