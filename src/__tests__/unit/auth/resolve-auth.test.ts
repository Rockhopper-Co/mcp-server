import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AuthResolutionError,
  type ResolveAuthOptions,
  resolveExistingAuth,
} from '../../../auth/resolve-auth.js';

/**
 * ENG-1444 / ENG-5867 — the token a launch already holds. The browser sign-in
 * is no longer step 3 here (it is `sign-in-session.ts`, specced beside this),
 * so "no token" is `null`, never a wait on a person.
 */
describe('resolveExistingAuth', () => {
  let tokenStoreGet: ReturnType<
    typeof vi.fn<NonNullable<ResolveAuthOptions['tokenStoreGet']>>
  >;
  let tokenStoreClear: ReturnType<
    typeof vi.fn<NonNullable<ResolveAuthOptions['tokenStoreClear']>>
  >;
  let isExpiredFn: ReturnType<
    typeof vi.fn<NonNullable<ResolveAuthOptions['isExpiredFn']>>
  >;
  let log: ReturnType<typeof vi.fn<NonNullable<ResolveAuthOptions['log']>>>;

  beforeEach(() => {
    tokenStoreGet =
      vi.fn<NonNullable<ResolveAuthOptions['tokenStoreGet']>>().mockResolvedValue(
        null,
      );
    tokenStoreClear =
      vi
        .fn<NonNullable<ResolveAuthOptions['tokenStoreClear']>>()
        .mockResolvedValue(undefined);
    isExpiredFn = vi
      .fn<NonNullable<ResolveAuthOptions['isExpiredFn']>>()
      .mockReturnValue(false);
    log = vi.fn<NonNullable<ResolveAuthOptions['log']>>();
  });

  function call(overrides: Partial<ResolveAuthOptions> = {}) {
    return resolveExistingAuth({
      tokenStoreGet,
      tokenStoreClear,
      isExpiredFn,
      log,
      ...overrides,
    });
  }

  describe('PAT env path', () => {
    it('returns the PAT when env var is set and well-formed', async () => {
      const res = await call({ patFromEnv: 'rh_pat_abcdef1234' });
      expect(res).toEqual({ accessToken: 'rh_pat_abcdef1234', source: 'pat' });
      // A PAT launch never reads the keychain.
      expect(tokenStoreGet).not.toHaveBeenCalled();
    });

    it('throws AuthResolutionError(pat_malformed) when prefix is wrong', async () => {
      await expect(call({ patFromEnv: 'oauth-token-xyz' })).rejects.toMatchObject({
        name: 'AuthResolutionError',
        code: 'pat_malformed',
      });
    });
  });

  describe('stored OAuth path', () => {
    it('returns the stored access token when present and not expired', async () => {
      tokenStoreGet.mockResolvedValue({
        accessToken: 'rh_pat_stored',
        expiresAt: 9999999999999,
      });

      const res = await call();

      expect(res).toEqual({ accessToken: 'rh_pat_stored', source: 'stored-oauth' });
      expect(tokenStoreClear).not.toHaveBeenCalled();
    });

    it('clears an expired bundle and returns null', async () => {
      tokenStoreGet.mockResolvedValue({ accessToken: 'rh_pat_stale', expiresAt: 1 });
      isExpiredFn.mockReturnValue(true);

      expect(await call()).toBeNull();
      expect(tokenStoreClear).toHaveBeenCalledTimes(1);
    });

    it('returns null even when clearing the expired bundle fails', async () => {
      tokenStoreGet.mockResolvedValue({ accessToken: 'rh_pat_stale', expiresAt: 1 });
      isExpiredFn.mockReturnValue(true);
      tokenStoreClear.mockRejectedValue(new Error('keychain locked'));

      expect(await call()).toBeNull();
      expect(tokenStoreClear).toHaveBeenCalledTimes(1);
    });

    it('logs and returns null when the keychain read throws', async () => {
      tokenStoreGet.mockRejectedValue(new Error('libsecret not installed'));

      expect(await call()).toBeNull();
      expect(log).toHaveBeenCalledWith(
        expect.stringContaining('libsecret not installed'),
      );
    });

    it('returns null when nothing is stored', async () => {
      expect(await call()).toBeNull();
      expect(tokenStoreGet).toHaveBeenCalledTimes(1);
    });
  });

  describe('AuthResolutionError', () => {
    it('carries the code on .code', () => {
      const err = new AuthResolutionError('pat_malformed', 'bad');
      expect(err.code).toBe('pat_malformed');
      expect(err.message).toBe('bad');
      expect(err.name).toBe('AuthResolutionError');
      expect(err).toBeInstanceOf(Error);
    });
  });
});
