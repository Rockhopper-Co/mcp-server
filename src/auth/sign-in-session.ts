/**
 * ENG-5867 — the browser sign-in, started on demand and finished in the
 * background, so the server answers its host while the person approves.
 *
 * The CLI used to run the device grant (RFC 8628) before serving anything. A
 * host waiting on `initialize` timed out, and the code was printed only to
 * stderr, which Cursor and Claude Desktop write to a log file. Now the `sign_in`
 * tool calls {@link SignInSession.begin}: it asks the backend for a code,
 * returns the link and code for the tool result straight away, and keeps
 * polling. On approval the token is stored for the next launch and handed to
 * `onApproved`, which turns the real tools on.
 *
 * One attempt at a time. A second `begin` while a code is still valid returns
 * that same code rather than issuing another, so the link the person already
 * opened stays the one that counts.
 */

import {
  runDeviceGrantFlow,
  type DeviceTokenSuccess,
  type UserCodeInfo,
} from './device-grant-client.js';
import {
  setTokens as defaultSetTokens,
  type OAuthTokenBundle,
} from './token-store.js';

interface SignInPrompt {
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string;
  /** Epoch milliseconds after which the code no longer works. */
  expiresAt: number;
}

export type SignInStatus =
  | { kind: 'waiting'; prompt: SignInPrompt }
  | { kind: 'approved' }
  | { kind: 'failed'; message: string };

export interface SignInSessionOptions {
  baseUrl: string;
  /** Defaults to `'mcp-stdio'`, the client the backend registered for stdio. */
  clientId?: string;
  /** Runs once the person approves; a throw leaves the session `failed`. */
  onApproved: (accessToken: string) => Promise<void>;
  /** Override for tests. Defaults to `runDeviceGrantFlow`. */
  flow?: typeof runDeviceGrantFlow;
  /** Override for tests. Defaults to the OS keychain. */
  storeTokens?: (bundle: OAuthTokenBundle) => Promise<void>;
  /** Override for tests. Defaults to stderr. */
  notify?: (message: string) => void;
  /** Override for tests. */
  now?: () => number;
}

/* v8 ignore next -- trivial stderr wrapper; tests inject `notify` */
const DEFAULT_NOTIFY = (message: string) => process.stderr.write(`${message}\n`);

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export class SignInSession {
  private status: SignInStatus | { kind: 'idle' } = { kind: 'idle' };
  private starting: Promise<SignInStatus> | null = null;
  private readonly notify: (message: string) => void;
  private readonly now: () => number;

  constructor(private readonly opts: SignInSessionOptions) {
    this.notify = opts.notify ?? DEFAULT_NOTIFY;
    this.now = opts.now ?? Date.now;
  }

  /**
   * The current sign-in state, starting a new attempt when there is none
   * worth reusing: never started, failed, or its code has expired.
   */
  begin(): Promise<SignInStatus> {
    const current = this.status;
    if (current.kind === 'approved') return Promise.resolve(current);
    if (current.kind === 'waiting' && current.prompt.expiresAt > this.now()) {
      return Promise.resolve(current);
    }
    this.starting ??= this.start().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  private start(): Promise<SignInStatus> {
    let showPrompt!: (prompt: SignInPrompt) => void;
    const prompted = new Promise<SignInPrompt>((resolve) => {
      showPrompt = resolve;
    });
    const onUserCode = (info: UserCodeInfo) => {
      const prompt: SignInPrompt = {
        userCode: info.userCode,
        verificationUri: info.verificationUri,
        verificationUriComplete: info.verificationUriComplete,
        expiresAt: this.now() + info.expiresIn * 1000,
      };
      this.status = { kind: 'waiting', prompt };
      // Still on stderr too: a host that shows server logs shows this.
      this.notify(
        'Rockhopper — sign in to authorize this MCP client.\n' +
          `Open: ${prompt.verificationUriComplete}\n` +
          `(or visit ${prompt.verificationUri} and enter code: ${prompt.userCode})`,
      );
      showPrompt(prompt);
    };
    const flow = this.opts.flow ?? runDeviceGrantFlow;
    const finished = flow({
      baseUrl: this.opts.baseUrl,
      clientId: this.opts.clientId ?? 'mcp-stdio',
      onUserCode,
    })
      .then((bundle) => this.complete(bundle))
      .catch((err: unknown) => {
        const message = messageOf(err);
        this.status = { kind: 'failed', message };
        this.notify(`Rockhopper sign-in did not complete: ${message}`);
      });
    // The prompt normally arrives first. If the code request itself fails,
    // `finished` settles first and carries the failure.
    return Promise.race([
      prompted.then((prompt): SignInStatus => ({ kind: 'waiting', prompt })),
      finished.then(() => this.settled()),
    ]);
  }

  private settled(): SignInStatus {
    const current = this.status;
    return current.kind === 'idle'
      ? { kind: 'failed', message: 'Sign-in ended without a result.' }
      : current;
  }

  private async complete(bundle: DeviceTokenSuccess): Promise<void> {
    const storeTokens = this.opts.storeTokens ?? defaultSetTokens;
    try {
      await storeTokens({
        accessToken: bundle.accessToken,
        refreshToken: bundle.refreshToken,
        expiresAt: this.now() + bundle.expiresIn * 1000,
      });
    } catch (e) {
      // Not fatal: this session still works; the next launch asks again.
      this.notify(
        `Warning: could not save the Rockhopper sign-in to the OS keychain (${messageOf(e)}). You may need to sign in again next time.`,
      );
    }
    await this.opts.onApproved(bundle.accessToken);
    this.status = { kind: 'approved' };
  }
}
