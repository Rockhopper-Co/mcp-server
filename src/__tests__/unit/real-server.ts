import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { McpServer } from '@modelcontextprotocol/server';
import { ApiClient } from '../../api-client.js';
import { registerPrompts } from '../../prompts/index.js';
import { registerResources } from '../../resources/index.js';
import { registerTools } from '../../tools/index.js';
import { createMockApiClient } from './test-helpers.js';

/** A real ApiClient whose every route is a mock, so nothing needs a cast. */
export const mockedClient = () =>
  Object.assign(
    new ApiClient({ baseUrl: 'https://api.test', token: 't' }),
    createMockApiClient(),
  );

/** Runs `ask` with a real MCP client connected to a real server over `api`. */
async function asking<T>(api: ApiClient, ask: (client: Client) => Promise<T>): Promise<T> {
  const server = new McpServer({ name: 'real-server', version: '0.0.0' });
  registerTools(server, api);
  registerPrompts(server, api);
  registerResources(server, api);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'real-server', version: '0.0.0' }, { capabilities: {} });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  try {
    return await ask(client);
  } finally {
    await client.close();
  }
}

/** The text an MCP client reads from each surface of the server over `api`. */
export const askServer = (api: ApiClient) => ({
  tool: (name: string, args: Record<string, unknown>) =>
    asking(api, async (client) => {
      const { content, isError } = await client.callTool({ name, arguments: args });
      const text = content.map((block) => (block.type === 'text' ? block.text : '')).join('\n');
      return { text, isError: isError === true };
    }),
  prompt: (name: string, args: Record<string, string>) =>
    asking(api, async (client) => {
      const { messages } = await client.getPrompt({ name, arguments: args });
      return messages
        .map(({ content }) => (content.type === 'text' ? content.text : ''))
        .join('\n');
    }),
  resource: (uri: string) =>
    asking(api, async (client) => {
      const { contents } = await client.readResource({ uri });
      return contents.map((part) => ('text' in part ? part.text : '')).join('');
    }),
});
