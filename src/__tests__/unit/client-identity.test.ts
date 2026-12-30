import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClient } from '../../api-client.js';

const { version } = createRequire(import.meta.url)('../../../package.json') as {
  version: string;
};

type Send = (
  url: string,
  init: { headers: Record<string, string> },
) => Promise<Response>;

const answer = (status: number, body: unknown) =>
  vi
    .fn<Send>()
    .mockResolvedValue(new Response(JSON.stringify(body), { status }));

const clientFor = (surface?: string) =>
  new ApiClient({
    baseUrl: 'https://api.test',
    token: 't',
    ...(surface ? { provenanceContext: { surface } } : {}),
  });

const identitySent = async (surface?: string): Promise<string | undefined> => {
  const fetchSpy = answer(200, { internalId: 1 });
  vi.stubGlobal('fetch', fetchSpy);
  await clientFor(surface).getMe();
  const [, init] = fetchSpy.mock.calls[0];
  return init.headers['X-Rockhopper-Client'];
};

/** ENG-11106 — the backend counts, and can refuse, each installed version. */
describe('the version this server sends', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is the published package version, on an ordinary read', async () => {
    expect(await identitySent()).toBe(`mcp-server/${version}`);
  });

  it('is not sent for the gateway, which this package version does not describe', async () => {
    // Red if the gateway's traffic is counted, and refused, as an old install.
    expect(await identitySent('gateway')).toBeUndefined();
  });
});

describe('a version the backend refuses as too old', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.resetModules();
  });

  const MESSAGE =
    'This Rockhopper MCP server (2.1.401) is too old to use. ' +
    'Update @rockhopper-co/mcp-server to 2.1.500 or later, then restart your AI app.';

  it('throws what the backend said, with no status or JSON around it', async () => {
    vi.stubGlobal(
      'fetch',
      answer(426, { code: 'UPGRADE_REQUIRED', message: MESSAGE }),
    );
    await expect(clientFor().getMe()).rejects.toMatchObject({
      status: 426,
      code: 'UPGRADE_REQUIRED',
      message: MESSAGE,
    });
  });

  it('still says to update when the body says nothing', async () => {
    vi.stubGlobal('fetch', answer(426, {}));
    await expect(clientFor().getMe()).rejects.toThrow(
      'Update @rockhopper-co/mcp-server',
    );
  });

  it('says so at launch, and does not call the token invalid', async () => {
    // The version in the message holds "401", which the launch reads as a
    // rejected token when it looks at the text first.
    vi.stubEnv('ROCKHOPPER_TOKEN', 'rh_pat_test_token');
    vi.stubEnv('ROCKHOPPER_API_URL', 'https://api.test');
    vi.stubEnv('ROCKHOPPER_MCP_LOG_DISABLE', '1');
    vi.stubGlobal(
      'fetch',
      answer(426, { code: 'UPGRADE_REQUIRED', message: MESSAGE }),
    );
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((): never => {
      throw new Error('exit');
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(import('../../cli.js')).rejects.toThrow('exit');

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(errorSpy).toHaveBeenCalledExactlyOnceWith(`Error: ${MESSAGE}`);
  });
});
