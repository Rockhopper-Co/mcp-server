import { describe, expect, it, vi } from 'vitest';
import {
  DeviceGrantError,
  type DeviceGrantFlowOptions,
  type DeviceTokenSuccess,
} from '../../../auth/device-grant-client.js';
import {
  SignInSession,
  type SignInSessionOptions,
} from '../../../auth/sign-in-session.js';

/**
 * ENG-5867 — the browser sign-in runs in the background and is started by the
 * `sign_in` tool. These specs drive the session with a fake flow whose
 * approval the test releases, so "waiting" and "approved" are two states the
 * test can observe rather than one race.
 */

const NOW = 1_000_000;
const CODE = {
  userCode: 'ABCD-2345',
  verificationUri: 'https://app.test/device',
  verificationUriComplete: 'https://app.test/device?code=ABCD-2345',
  expiresIn: 600,
};
const BUNDLE: DeviceTokenSuccess = {
  accessToken: 'oauth-access',
  refreshToken: 'oauth-refresh',
  tokenType: 'Bearer',
  expiresIn: 3600,
};

/** A flow that shows the code, then waits until the test approves or fails it. */
function controllableFlow() {
  let approve!: (bundle: DeviceTokenSuccess) => void;
  let fail!: (err: Error) => void;
  const flow = vi.fn((opts: DeviceGrantFlowOptions) => {
    opts.onUserCode?.(CODE);
    return new Promise<DeviceTokenSuccess>((resolve, reject) => {
      approve = resolve;
      fail = reject;
    });
  });
  return { flow, approve: (b: DeviceTokenSuccess) => approve(b), fail: (e: Error) => fail(e) };
}

function session(overrides: Partial<SignInSessionOptions> = {}) {
  const onApproved = vi.fn().mockResolvedValue(undefined);
  const storeTokens = vi.fn().mockResolvedValue(undefined);
  const notify = vi.fn();
  const s = new SignInSession({
    baseUrl: 'https://api.test',
    onApproved,
    storeTokens,
    notify,
    now: () => NOW,
    ...overrides,
  });
  return { s, onApproved, storeTokens, notify };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('SignInSession', () => {
  it('returns the link and code while the person has not approved', async () => {
    const { flow } = controllableFlow();
    const { s, onApproved, notify } = session({ flow });

    const status = await s.begin();

    expect(status).toEqual({
      kind: 'waiting',
      prompt: {
        userCode: CODE.userCode,
        verificationUri: CODE.verificationUri,
        verificationUriComplete: CODE.verificationUriComplete,
        expiresAt: NOW + 600_000,
      },
    });
    expect(flow).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'https://api.test', clientId: 'mcp-stdio' }),
    );
    expect(onApproved).not.toHaveBeenCalled();
    // Still on stderr as well, for hosts that show server logs.
    expect(notify).toHaveBeenCalledWith(expect.stringContaining(CODE.userCode));
  });

  it('hands back the same code on a second call instead of issuing another', async () => {
    const { flow } = controllableFlow();
    const { s } = session({ flow });

    const first = await s.begin();
    const second = await s.begin();

    expect(second).toEqual(first);
    expect(flow).toHaveBeenCalledTimes(1);
  });

  it('issues a new code once the old one has expired', async () => {
    const { flow } = controllableFlow();
    let now = NOW;
    const { s } = session({ flow, now: () => now });

    await s.begin();
    now = NOW + 601_000;
    await s.begin();

    expect(flow).toHaveBeenCalledTimes(2);
  });

  it('stores the token and calls onApproved once the person approves', async () => {
    const { flow, approve } = controllableFlow();
    const { s, onApproved, storeTokens } = session({ flow });

    await s.begin();
    approve(BUNDLE);
    await settle();

    expect(storeTokens).toHaveBeenCalledWith({
      accessToken: 'oauth-access',
      refreshToken: 'oauth-refresh',
      expiresAt: NOW + 3_600_000,
    });
    expect(onApproved).toHaveBeenCalledWith('oauth-access');
    expect(await s.begin()).toEqual({ kind: 'approved' });
    expect(flow).toHaveBeenCalledTimes(1);
  });

  it('still approves when the keychain write fails, and says so', async () => {
    const { flow, approve } = controllableFlow();
    const { s, onApproved, notify } = session({
      flow,
      storeTokens: vi.fn().mockRejectedValue(new Error('keychain locked')),
    });

    await s.begin();
    approve(BUNDLE);
    await settle();

    expect(onApproved).toHaveBeenCalledWith('oauth-access');
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('keychain locked'));
    expect(await s.begin()).toEqual({ kind: 'approved' });
  });

  it('reports a refusal and starts over on the next call', async () => {
    const { flow, fail } = controllableFlow();
    const { s, onApproved, notify } = session({ flow });

    await s.begin();
    fail(new DeviceGrantError('access_denied', 'Device code denied.'));
    await settle();

    expect(onApproved).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('Device code denied.'));
    const next = await s.begin();
    expect(next.kind).toBe('waiting');
    expect(flow).toHaveBeenCalledTimes(2);
  });

  it('reports failure when the code request itself fails', async () => {
    const flow = vi.fn().mockRejectedValue(
      new DeviceGrantError('network_error', 'Failed to reach the API'),
    );
    const { s } = session({ flow });

    expect(await s.begin()).toEqual({
      kind: 'failed',
      message: 'Failed to reach the API',
    });
  });

  it('stays unapproved when onApproved throws', async () => {
    const { flow, approve } = controllableFlow();
    const { s } = session({
      flow,
      onApproved: vi.fn().mockRejectedValue(new Error('Rockhopper API 401')),
    });

    await s.begin();
    approve(BUNDLE);
    await settle();

    // A failed preflight must not read as signed in: the next call starts over.
    const next = await s.begin();
    expect(next.kind).toBe('waiting');
    expect(flow).toHaveBeenCalledTimes(2);
  });
});
