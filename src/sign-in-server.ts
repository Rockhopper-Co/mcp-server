import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { ApiClient } from './api-client.js';
import {
  SignInSession,
  type SignInStatus,
} from './auth/sign-in-session.js';
import { log, serviceVersion } from './logger.js';
import { registerPrompts } from './prompts/index.js';
import { registerResources } from './resources/index.js';
import {
  createServer,
  installCorrelationScope,
  reportConnectedApp,
} from './server.js';
import type { ToolAnnotations } from './tools/tool-annotations.js';
import { registerTools, type RegisterToolsOptions } from './tools/index.js';

/**
 * ENG-5867 — what a launch with no token serves while the person signs in.
 *
 * STDIO ONLY, and deliberately not part of `createServer`. The hosted gateway
 * imports `createServer` and pins its tool names (`mcp-gateway`
 * `src/__tests__/pat-scope.e2e.test.ts`), and it never runs a device grant, so
 * a `sign_in` tool there would be both wrong and a red gateway build.
 *
 * Before sign-in the server lists exactly one tool, `sign_in`, and no
 * resources or prompts: nothing it cannot honour without a token. Resources
 * and prompts are registered now but DISABLED, because the SDK refuses to add
 * a capability once connected (`registerCapabilities` throws after connect),
 * so they could not be added later. Tools can, since `sign_in` already
 * declared the tools capability. On approval the session runs the same
 * `/users/me` preflight a PAT launch runs, registers the tools that token may
 * use, enables resources and prompts, removes `sign_in`, and sends one
 * `notifications/*\/list_changed` per list.
 */

interface Toggle {
  enable(): void;
  disable(): void;
}

export interface SignInServingOptions {
  /** Created with an empty token; the sign-in sets it with `setToken`. */
  apiClient: ApiClient;
  baseUrl: string;
  /** Runs once the token is set; returns what decides the tool list. */
  preflight: () => Promise<RegisterToolsOptions>;
}

const INSTRUCTIONS =
  'Rockhopper is not signed in yet. Call the sign_in tool and show the person ' +
  'the link and code it returns. Once they approve in their browser, ' +
  "Rockhopper's tools appear in this server's tool list.";

const SIGN_IN_ANNOTATIONS = {
  // Reads and writes no Rockhopper data; it hands back a link.
  readOnlyHint: true,
  destructiveHint: false,
  // It sends the person to the Rockhopper web app.
  openWorldHint: true,
} satisfies ToolAnnotations;

function signInResult(status: SignInStatus) {
  if (status.kind === 'failed') {
    return {
      isError: true,
      content: [
        {
          type: 'text' as const,
          text: `Sign-in did not complete: ${status.message}\nCall sign_in again for a new link.`,
        },
      ],
    };
  }
  const text =
    status.kind === 'approved'
      ? 'This server is already signed in to Rockhopper. If its tools are not listed yet, restart the Rockhopper server in your AI tool.'
      : 'Show the person you are helping this link and code.\n\n' +
        `Open this link and approve the request:\n${status.prompt.verificationUriComplete}\n\n` +
        `If the page asks for a code, enter: ${status.prompt.userCode}\n\n` +
        `The link works for ${Math.max(1, Math.round((status.prompt.expiresAt - Date.now()) / 60_000))} minutes. ` +
        "Once approved, Rockhopper's tools appear here. If they do not, restart the " +
        'Rockhopper server in your AI tool; it remembers the sign-in.';
  return { content: [{ type: 'text' as const, text }] };
}

/** `base`, plus remembering every handle it returns in `sink`. */
function remembering<F extends (...args: never[]) => Toggle>(
  base: F,
  sink: Toggle[],
): F {
  return ((...args: Parameters<F>) => {
    const handle = base(...args);
    sink.push(handle);
    return handle;
  }) as F;
}

/** Runs `register`, collecting every resource and prompt it adds. */
function collectToggles(server: McpServer, register: () => void): Toggle[] {
  const toggles: Toggle[] = [];
  server.registerResource = remembering(server.registerResource.bind(server), toggles);
  server.registerPrompt = remembering(server.registerPrompt.bind(server), toggles);
  try {
    register();
  } finally {
    Reflect.deleteProperty(server, 'registerResource');
    Reflect.deleteProperty(server, 'registerPrompt');
  }
  return toggles;
}

/** Applies `change` and then announces each list once, not once per item. */
function announceOnce(server: McpServer, change: () => void): void {
  const senders = [
    'sendToolListChanged',
    'sendResourceListChanged',
    'sendPromptListChanged',
  ] as const;
  for (const name of senders) server[name] = () => undefined;
  try {
    change();
  } finally {
    for (const name of senders) Reflect.deleteProperty(server, name);
  }
  for (const name of senders) server[name]();
}

function buildWaitingServer(apiClient: ApiClient, session: SignInSession) {
  const server = new McpServer(
    { name: 'rockhopper', version: serviceVersion },
    // No cache hints: every list changes once, at sign-in, so none may be
    // cached (the SDK's default is `ttlMs: 0`).
    { instructions: INSTRUCTIONS },
  );
  installCorrelationScope(server);
  reportConnectedApp(apiClient, server);
  const signIn = server.registerTool(
    'sign_in',
    {
      title: 'Sign In to Rockhopper',
      description:
        'Sign this Rockhopper server in. Returns a link and a short code the ' +
        'person must open and approve in their browser. Show both to them. ' +
        "Rockhopper's other tools appear once they approve.",
      inputSchema: z.object({}),
      annotations: SIGN_IN_ANNOTATIONS,
    },
    async () => signInResult(await session.begin()),
  );
  const gated = collectToggles(server, () => {
    registerResources(server, apiClient);
    registerPrompts(server, apiClient);
  });
  for (const toggle of gated) toggle.disable();

  const upgrade = (grant: RegisterToolsOptions) =>
    announceOnce(server, () => {
      signIn.remove();
      registerTools(server, apiClient, grant);
      for (const toggle of gated) toggle.enable();
    });
  return { server, upgrade };
}

/**
 * The `serveStdio` factory for a launch with no token. Each call builds a
 * fresh server, as the entry requires (it may build a discarded probe). Every
 * server built before approval is upgraded in place; one built after is the
 * ordinary `createServer` for the granted token.
 */
export function signInServerFactory(opts: SignInServingOptions): () => McpServer {
  const waiting = new Set<ReturnType<typeof buildWaitingServer>>();
  let grant: RegisterToolsOptions | undefined;
  const session = new SignInSession({
    baseUrl: opts.baseUrl,
    onApproved: async (accessToken) => {
      opts.apiClient.setToken(accessToken);
      const granted = await opts.preflight();
      grant = granted;
      for (const pending of waiting) pending.upgrade(granted);
      waiting.clear();
      log.info(
        {
          event: 'sign_in_approved',
          scope: granted.scope ?? 'unknown',
          capabilities: granted.capabilities ?? 'unknown',
        },
        'sign_in_approved',
      );
    },
  });
  return () => {
    if (grant) return createServer(opts.apiClient, grant);
    const pending = buildWaitingServer(opts.apiClient, session);
    waiting.add(pending);
    return pending.server;
  };
}
