import { describe, expect, it } from 'vitest';

import { RockhopperApiError } from '../../api-client.js';
import { askServer, mockedClient } from './real-server.js';

/**
 * ENG-11439 — a connect finishes only for the person who started it, so every
 * answer that prints a connect link says which browser to open it in.
 */
const SAME_ACCOUNT =
  'Open it in a browser signed in to the same Rockhopper account. ' +
  'Rockhopper refuses the connection for any other account.';

const PROVIDERS = [
  ['microsoft', 'https://login.microsoftonline.com/'],
  ['google', 'https://accounts.google.com/'],
  ['smartsheet', 'https://app.smartsheet.com/'],
] as const;

const refusedWith = (code: string) =>
  new RockhopperApiError(403, 'connect first', code);

describe('a printed connect link names the browser to finish it in', () => {
  it.each(PROVIDERS)('connect_%s', async (provider, url) => {
    const { text, isError } = await askServer(mockedClient()).tool(
      `connect_${provider}`,
      {},
    );

    expect(isError).toBe(false);
    expect(text).toContain(url);
    expect(text).toContain(SAME_ACCOUNT);
  });

  it.each(PROVIDERS)(
    'search_drive_files with no %s connection',
    async (provider, url) => {
      const api = mockedClient();
      api.searchDriveFiles.mockRejectedValue(refusedWith('NO_DELEGATED_TOKEN'));
      api.searchSmartsheet.mockRejectedValue(
        refusedWith('SMARTSHEET_CONNECT_REQUIRED'),
      );

      const { text } = await askServer(api).tool('search_drive_files', {
        query: 'forecast',
        provider,
      });

      expect(text).toContain(url);
      expect(text).toContain(SAME_ACCOUNT);
    },
  );

  it('says nothing about a browser when no link could be made', async () => {
    const api = mockedClient();
    api.beginMicrosoftConnect.mockRejectedValue(new Error('backend is down'));

    const { text, isError } = await askServer(api).tool('connect_microsoft', {});

    expect(isError).toBe(true);
    expect(text).not.toContain(SAME_ACCOUNT);
  });
});
