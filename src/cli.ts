#!/usr/bin/env node

import type { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { ApiClient } from './api-client.js';
import { RockhopperApiError } from './api-error.js';
import {
  AuthResolutionError,
  resolveExistingAuth,
  type ResolvedAuth,
} from './auth/resolve-auth.js';
import { clearTokens } from './auth/token-store.js';
import {
  flushLoggerSync,
  initLogger,
  log,
  serviceVersion,
} from './logger.js';
import { reportExpiryOnStderr, runPreflight } from './preflight.js';
import { createServer } from './server.js';
import type { RegisterToolsOptions } from './tools/index.js';

const ROCKHOPPER_API_URL =
  process.env.ROCKHOPPER_API_URL || 'https://api.rockhopper.co';

// KI-225: start the local rotating diagnostic logfile before anything else,
// so startup-path failures (auth, preflight, crashes) are captured. Never
// throws and never writes to stdout — falls back to a no-op logger.
await initLogger();

// Capture client-side crashes that would otherwise vanish (the backend can't
// see them). Registering these handlers suppresses Node's default crash, so
// uncaughtException re-exits 1 to PRESERVE the existing exit behavior; the
// fatal line is flushed to disk synchronously first.
process.on('uncaughtException', (err) => {
  log.fatal({ event: 'uncaught_exception', err }, 'uncaught_exception');
  flushLoggerSync();
  process.exit(1);
});
process.on('unhandledRejection', (reason) => {
  log.error({ event: 'unhandled_rejection', err: reason }, 'unhandled_rejection');
});

/** The person's only channel from a stdio server; see `preflight.ts`. */
const toStderr = (message: string): void => {
  console.error(message);
};

// ENG-1444 / ENG-5867: where the token comes from, in order:
//   1. ROCKHOPPER_TOKEN env var (Personal Access Token — headless / CI)
//   2. Stored OAuth bundle in the OS keychain (an earlier browser sign-in)
//   3. Neither: serve at once with a `sign_in` tool (`sign-in-server.ts`).
// Step 3 used to run the browser sign-in HERE, before serving, so a host's
// `initialize` went unanswered until the person approved and the code reached
// only stderr. Nothing below this point waits on a person.
let resolved: ResolvedAuth | null = null;
try {
  resolved = await resolveExistingAuth({
    patFromEnv: process.env.ROCKHOPPER_TOKEN,
  });
} catch (err) {
  if (err instanceof AuthResolutionError) {
    // KI-225: local auth failure before any API call (bad token).
    log.warn({ event: 'auth_failed', reason: err.code }, 'auth_failed');
    console.error(`Error: ${err.message}`);
    console.error(
      'Tokens start with "rh_pat_". Check that the full token was copied correctly.',
    );
  } else {
    console.error(
      `Error: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  process.exit(1);
}

// ENG-2176: `serveStdio`, not `new StdioServerTransport()` + `connect`. The
// modern (2026-07-28) handlers — `server/discover`, and adding `2026-07-28`
// to the instance's supported-versions list — are installed by the SERVING
// ENTRY, never by the server object: the SDK's default
// `SUPPORTED_PROTOCOL_VERSIONS` names only 2025-era revisions, so a
// hand-connected server answers `server/discover` with `-32601` forever.
// `legacy: 'serve'` (the default) keeps a 2025-era client working unchanged —
// it pins the connection to a 2025 instance from this same factory.
function serve(factory: () => McpServer): void {
  serveStdio(factory, {
    onerror: (err) => {
      log.error({ event: 'stdio_serving_error', err }, 'stdio_serving_error');
    },
  });
}

/**
 * ENG-5867: no token yet — serve now, sign in through the `sign_in` tool.
 * Imported only on this path, so a PAT launch loads exactly what it did before.
 */
async function serveSignedOut(): Promise<void> {
  const { signInServerFactory } = await import('./sign-in-server.js');
  const apiClient = new ApiClient({ baseUrl: ROCKHOPPER_API_URL, token: '' });
  const buildSignInServer = signInServerFactory({
    apiClient,
    baseUrl: ROCKHOPPER_API_URL,
    preflight: async () => {
      const grant = await runPreflight(apiClient, toStderr);
      reportExpiryOnStderr(apiClient, 'device-grant', toStderr);
      return grant;
    },
  });
  log.info(
    { event: 'mcp_server_start', version: serviceVersion, scope: 'signed_out' },
    'mcp_server_start',
  );
  serve(buildSignInServer);
}

/** ENG-10750: drop a stored sign-in the backend rejected, and say what next. */
async function forgetRevokedSignIn(): Promise<void> {
  try {
    await clearTokens();
  } catch (err) {
    // Not fatal: the next sign-in's `setTokens` overwrites the entry.
    log.warn({ event: 'stored_sign_in_clear_failed', err }, 'stored_sign_in_clear_failed');
    toStderr(
      `Could not remove the saved sign-in from the OS keychain (${err instanceof Error ? err.message : String(err)}). ` +
        'Signing in again replaces it.',
    );
  }
  toStderr(
    'Your saved Rockhopper sign-in is no longer valid, so it has been removed.\n' +
      'To sign in again, ask your AI assistant to use the Rockhopper sign_in tool.',
  );
}

async function serveWithToken(auth: ResolvedAuth): Promise<void> {
  const apiClient = new ApiClient({
    baseUrl: ROCKHOPPER_API_URL,
    token: auth.accessToken,
  });

  let grant: RegisterToolsOptions = {};
  try {
    grant = await runPreflight(apiClient, toStderr);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (err instanceof RockhopperApiError && err.status === 426) {
      // ENG-11106: this version is below the backend's minimum. Asked first:
      // the message names a version, and `2.1.401` would read as a 401 below
      // and drop a good saved sign-in.
      console.error(`Error: ${msg}`);
    } else if (msg.includes('401') || msg.includes('403')) {
      // KI-225: preflight token rejection — the local auth-fail signal.
      log.warn(
        {
          event: 'auth_failed',
          reason: auth.source === 'pat' ? 'pat_invalid' : 'oauth_invalid',
        },
        'auth_failed',
      );
      if (auth.source !== 'pat') {
        // ENG-10750: a stored sign-in the backend revoked used to exit here
        // with a promise to "run the device-grant flow again" — but the token
        // stayed in the keychain, so every launch failed the same way until it
        // expired. Forget it and serve the sign-in tool instead.
        await forgetRevokedSignIn();
        await serveSignedOut();
        return;
      }
      console.error(
        'Error: ROCKHOPPER_TOKEN is invalid or expired.\n' +
          'Create a new Personal Access Token in Rockhopper Settings and set it as ROCKHOPPER_TOKEN.',
      );
    } else {
      console.error(
        `Error: Could not reach Rockhopper API at ${ROCKHOPPER_API_URL}.\n` +
          `Details: ${msg}`,
      );
    }
    process.exit(1);
  }

  reportExpiryOnStderr(apiClient, auth.source, toStderr);

  // ENG-2208: register only what this token may do. `createServer(apiClient)` —
  // one argument — used to register all nine write tools for every launch, so a
  // read-only token advertised writes it could not perform and the customer's
  // scope choice surfaced as a 403 rendered into tool text.
  //
  // ENG-2176: a FACTORY now, not one instance. `serveStdio` owns the era
  // decision for the connection and calls this per connection — plus once more
  // for a `server/discover` probe it discards if the client falls back to
  // `initialize`. Each call must therefore hand back a fresh server.
  //
  // ENG-2212: the FAMILIES ride along. When the backend serves them they decide
  // which registrars run, one per family, so a token granted `comments:write`
  // alone no longer receives `discard_changes`.
  const buildServer = () => createServer(apiClient, grant);

  // KI-225: one line per launch — anchors a session in the file.
  log.info(
    {
      event: 'mcp_server_start',
      version: serviceVersion,
      scope: grant.scope ?? 'unknown',
      capabilities: grant.capabilities ?? 'unknown',
    },
    'mcp_server_start',
  );

  serve(buildServer);
}

if (resolved) {
  await serveWithToken(resolved);
} else {
  await serveSignedOut();
}
