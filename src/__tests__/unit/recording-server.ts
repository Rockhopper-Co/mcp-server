interface ToolAnswer {
  content: Array<{ text: string }>;
  isError?: boolean;
}
type ToolHandler = (args: Record<string, unknown>) => Promise<ToolAnswer>;
type PromptHandler = (
  args: Record<string, unknown>,
) => Promise<{ messages: Array<{ content: { text: string } }> }>;
type ResourceHandler = (
  uri: URL,
  variables: Record<string, string>,
) => Promise<{ contents: Array<{ text: string }> }>;

/** The handler registered as `name`; a missing one fails by name. */
function named<T>(handlers: Map<string, T>, name: string): T {
  const handler = handlers.get(name);
  if (handler === undefined) throw new Error(`${name} is not registered`);
  return handler;
}

/** An MCP server that keeps what is registered on it, with typed answers. */
export function createRecordingServer() {
  const tools = new Map<string, ToolHandler>();
  const prompts = new Map<string, PromptHandler>();
  const resources = new Map<string, ResourceHandler>();
  return {
    server: {
      registerTool: (name: string, _config: unknown, handler: ToolHandler) => {
        tools.set(name, handler);
      },
      registerPrompt: (name: string, _config: unknown, handler: PromptHandler) => {
        prompts.set(name, handler);
      },
      registerResource: (
        name: string,
        _template: unknown,
        _config: unknown,
        handler: ResourceHandler,
      ) => {
        resources.set(name, handler);
      },
    },
    tool: (name: string) => named(tools, name),
    prompt: (name: string) => named(prompts, name),
    resource: (name: string) => named(resources, name),
  };
}
