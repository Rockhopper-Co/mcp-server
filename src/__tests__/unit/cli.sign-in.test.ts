import {
  createServer as createHttpServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import type { McpServer } from '@modelcontextprotocol/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleMockRockhopperRequest } from '../e2e/fixtures/rockhopper-api-fixtures.js';

/**
 * ENG-5867 — the recommended setup starts with no `ROCKHOPPER_TOKEN`, and the
 * server used to wait for the browser sign-in BEFORE it served anything: the
 * host's `initialize` went unanswered and the sign-in code went only to
 * stderr, which hosts write to a log file nobody reads.
 *
 * These specs drive the real `cli.ts` in-process. Only the OS keychain and the
 * stdio wire are replaced: the keychain so a developer's own stored sign-in is
 * never read or overwritten, and the wire so the server the entry would serve
 * can be connected to an in-memory client. The device grant itself runs over
 * HTTP against the local backend below, which approves only when a test says
 * the person approved.
 */

const DEVICE_CODE = {
  deviceCode: 'device-code-1',
  userCode: 'WXYZ-1234',
  verificationUri: 'https://app.example.test/device',
  verificationUriComplete: 'https://app.example.test/device?code=WXYZ-1234',
  expiresIn: 600,
  // Seconds; the client multiplies by 1000. 50 ms keeps the poll loop quick.
  interval: 0.05,
};
const ACCESS_TOKEN = 'oauth-access-token-1';

interface DeviceBackend {
  baseUrl: string;
  server: Server;
  approve: () => void;
  /** The Authorization header of every `/users/me` request, in order. */
  meAuthorization: string[];
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function startDeviceBackend(): Promise<DeviceBackend> {
  let approved = false;
  const meAuthorization: string[] = [];
  const server = createHttpServer((req: IncomingMessage, res: ServerResponse) => {
    const path = (req.url ?? '').split('?')[0];
    if (req.method === 'POST' && path === '/auth/device/code') {
      req.resume();
      sendJson(res, 200, DEVICE_CODE);
      return;
    }
    if (req.method === 'POST' && path === '/auth/device/token') {
      req.resume();
      if (approved) {
        sendJson(res, 200, {
          accessToken: ACCESS_TOKEN,
          tokenType: 'Bearer',
          expiresIn: 3600,
        });
      } else {
        sendJson(res, 400, { error: 'authorization_pending' });
      }
      return;
    }
    if (req.method === 'GET' && path === '/users/me') {
      meAuthorization.push(req.headers.authorization ?? '');
    }
    handleMockRockhopperRequest(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address: AddressInfo | string | null = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error(`expected a TCP address, got ${String(address)}`);
  }
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    server,
    approve: () => {
      approved = true;
    },
    meAuthorization,
  };
}

function within<T>(ms: number, promise: Promise<T>): Promise<T | 'timed-out'> {
  return Promise.race([
    promise,
    new Promise<'timed-out'>((resolve) => {
      setTimeout(() => resolve('timed-out'), ms);
    }),
  ]);
}

async function startCliWithoutToken(baseUrl: string) {
  vi.stubEnv('ROCKHOPPER_TOKEN', '');
  vi.stubEnv('ROCKHOPPER_API_URL', baseUrl);
  const setTokens = vi.fn().mockResolvedValue(undefined);
  vi.doMock('../../auth/token-store.js', () => ({
    getTokens: vi.fn().mockResolvedValue(null),
    setTokens,
    clearTokens: vi.fn().mockResolvedValue(undefined),
    isExpired: () => true,
  }));
  const serveStdio = vi
    .fn<(factory: () => McpServer) => { close: () => void }>()
    .mockReturnValue({ close: vi.fn() });
  vi.doMock('@modelcontextprotocol/server/stdio', () => ({ serveStdio }));
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  vi.spyOn(process, 'exit').mockImplementation((): never => {
    throw new Error('exit');
  });

  const started = await within(
    20_000,
    import('../../cli.js').then(() => 'started' as const),
  );
  return { started, serveStdio, setTokens };
}

async function connectClient(factory: () => McpServer): Promise<Client> {
  const server = factory();
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client(
    { name: 'sign-in-test-client', version: '1.0.0' },
    { capabilities: {} },
  );
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

function textOf(result: Awaited<ReturnType<Client['callTool']>>): string {
  if (!('content' in result) || !Array.isArray(result.content)) return '';
  return result.content
    .map((c: { type: string; text?: string }) => (c.type === 'text' ? (c.text ?? '') : ''))
    .join('\n');
}

describe('cli with no token (ENG-5867)', () => {
  let backend: DeviceBackend | undefined;

  afterEach(async () => {
    vi.resetModules();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    const closing = backend?.server;
    backend = undefined;
    if (closing) {
      closing.closeAllConnections();
      await new Promise<void>((resolve) => closing.close(() => resolve()));
    }
  });

  it('starts serving and answers initialize before anyone signs in', async () => {
    backend = await startDeviceBackend();
    const { started, serveStdio } = await startCliWithoutToken(backend.baseUrl);

    // Before the fix the entry awaited the device grant at top level, so the
    // import never resolved and `serveStdio` was never reached.
    expect(started).toBe('started');
    expect(serveStdio).toHaveBeenCalledTimes(1);

    const client = await connectClient(serveStdio.mock.calls[0][0]);
    expect(client.getServerVersion()?.name).toBe('rockhopper');
    await client.close();
  });

  it('offers one sign-in tool whose result carries the approval link and code', async () => {
    backend = await startDeviceBackend();
    const { started, serveStdio } = await startCliWithoutToken(backend.baseUrl);
    expect(started).toBe('started');
    const client = await connectClient(serveStdio.mock.calls[0][0]);

    // Nothing the server cannot honour before sign-in: no Rockhopper tool, no
    // resource, no prompt — only the way in.
    const before = await client.listTools();
    expect(before.tools.map((t) => t.name)).toEqual(['sign_in']);
    const resources = await client.listResources();
    expect(resources.resources).toEqual([]);

    const result = await client.callTool({ name: 'sign_in', arguments: {} });
    expect(result.isError).toBeFalsy();
    const text = textOf(result);
    expect(text).toContain(DEVICE_CODE.verificationUriComplete);
    expect(text).toContain(DEVICE_CODE.userCode);
    await client.close();
  });

  it('announces the real tool list once the person approves', async () => {
    backend = await startDeviceBackend();
    const { started, serveStdio, setTokens } = await startCliWithoutToken(
      backend.baseUrl,
    );
    expect(started).toBe('started');
    const client = await connectClient(serveStdio.mock.calls[0][0]);

    let toolsChanged!: () => void;
    const changed = new Promise<'changed'>((resolve) => {
      toolsChanged = () => resolve('changed');
    });
    client.setNotificationHandler('notifications/tools/list_changed', () => {
      toolsChanged();
    });

    await client.callTool({ name: 'sign_in', arguments: {} });
    backend.approve();

    expect(await within(20_000, changed)).toBe('changed');

    const after = await client.listTools();
    const names = after.tools.map((t) => t.name);
    expect(names).toContain('list_files');
    expect(names).not.toContain('sign_in');
    // The tool list came from the signed-in token's own preflight, and the
    // token is kept for the next launch.
    expect(backend.meAuthorization).toContain(`Bearer ${ACCESS_TOKEN}`);
    expect(setTokens).toHaveBeenCalledWith(
      expect.objectContaining({ accessToken: ACCESS_TOKEN }),
    );
    await client.close();
  });
});
