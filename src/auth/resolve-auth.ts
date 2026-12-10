/**
 * ENG-1444 / KI-081 — auth resolution for the mcp-server CLI.
 *
 * Decides where an EXISTING bearer token comes from on each launch, in order:
 *
 *   1. `ROCKHOPPER_TOKEN` env var — Personal Access Token. Headless /
 *      CI / scripted scenarios. Same path as pre-OAuth releases.
 *   2. Stored OAuth bundle in the OS keychain (token-store). The user
 *      previously completed the browser sign-in; if the access token is
 *      still valid, use it.
 *
 * Returns `null` when neither holds. ENG-5867: the browser sign-in (the
 * device grant) is NOT run here any more. It used to be step 3, awaited before
 * the server served anything, so a host's `initialize` went unanswered for as
 * long as the sign-in took and the code went only to stderr. The CLI now
 * serves at once and offers the sign-in as a tool (`sign-in-session.ts`).
 *
 * Heavy dependencies (token store, env reads) are injectable for tests.
 */

import {
  clearTokens as defaultClearTokens,
  getTokens as defaultGetTokens,
  isExpired as defaultIsExpired,
  type OAuthTokenBundle,
} from './token-store.js';

const PAT_PREFIX = 'rh_pat_';

export type AuthSource = 'pat' | 'stored-oauth' | 'device-grant';

export interface ResolvedAuth {
  accessToken: string;
  source: AuthSource;
}

export interface ResolveAuthOptions {
  /** Typically `process.env.ROCKHOPPER_TOKEN`. */
  patFromEnv?: string;
  /** Override for tests. */
  tokenStoreGet?: () => Promise<OAuthTokenBundle | null>;
  /** Override for tests. */
  tokenStoreClear?: () => Promise<void>;
  /** Override for tests. */
  isExpiredFn?: typeof defaultIsExpired;
  /** Optional stderr logger; defaults to `process.stderr.write` line-suffixed. */
  log?: (msg: string) => void;
}

export class AuthResolutionError extends Error {
  constructor(
    public readonly code: 'pat_malformed',
    message: string,
  ) {
    super(message);
    this.name = 'AuthResolutionError';
  }
}

/* v8 ignore next -- trivial stderr wrapper; tests inject a log stub via `opts.log` */
const DEFAULT_LOG = (msg: string) => process.stderr.write(`${msg}\n`);

export async function resolveExistingAuth(
  opts: ResolveAuthOptions,
): Promise<ResolvedAuth | null> {
  const log = opts.log ?? DEFAULT_LOG;
  const tokenStoreGet = opts.tokenStoreGet ?? defaultGetTokens;
  const tokenStoreClear = opts.tokenStoreClear ?? defaultClearTokens;
  const isExpiredFn = opts.isExpiredFn ?? defaultIsExpired;

  // 1. PAT env var — takes precedence; matches pre-OAuth behavior.
  if (opts.patFromEnv) {
    if (!opts.patFromEnv.startsWith(PAT_PREFIX)) {
      throw new AuthResolutionError(
        'pat_malformed',
        `ROCKHOPPER_TOKEN does not look like a valid Personal Access Token. Tokens start with "${PAT_PREFIX}".`,
      );
    }
    return { accessToken: opts.patFromEnv, source: 'pat' };
  }

  // 2. Stored OAuth bundle.
  let stored: OAuthTokenBundle | null = null;
  try {
    stored = await tokenStoreGet();
  } catch (e) {
    // Keychain backend missing or locked. Not fatal: the person can still
    // sign in through the browser, they just will not be remembered.
    log(
      `Could not read OS keychain (${e instanceof Error ? e.message : String(e)}). Use the sign_in tool to sign in.`,
    );
  }

  if (stored && !isExpiredFn(stored)) {
    return { accessToken: stored.accessToken, source: 'stored-oauth' };
  }
  if (stored) {
    // Expired bundle — clear it; the sign-in overwrites it anyway.
    try {
      await tokenStoreClear();
    } catch (e) {
      // Non-fatal: the next sign-in's setTokens overwrites it.
      log(
        `Could not remove the expired sign-in from the OS keychain (${e instanceof Error ? e.message : String(e)}).`,
      );
    }
  }
  return null;
}
