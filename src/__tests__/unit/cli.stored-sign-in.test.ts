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
 * ENG-10750 — a stored browser sign-in that the backend has revoked used to
 * make every launch exit with "it will run the device-grant flow again". That
 * was false: nothing cleared the keychain, so the next launch read the same
 * dead token and exited the same way until it expired.
 *
 * Same harness as `cli.sign-in.test.ts`: the real `cli.ts` runs in-process,
 * with only the OS keychain and the stdio wire replaced. The backend answers
 * `/users/me` with 401 for the revoked token and normally for any other.
 */

const REVOKED = 'revoked-oauth-token';
const VALID = 'valid-oauth-token';
const REVOKED_PAT = 'rh_pat_revoked';

interface Backend {
  baseUrl: string;
  server: Server;
}

async function startBackend(): Promise<Backend> {
  const rejected = new Set([`Bearer ${REVOKED}`, `Bearer ${REVOKED_PAT}`]);
  const server = createHttpServer((req: IncomingMessage, res: ServerResponse) => {
    const path = (req.url ?? '').split('?')[0];
    if (
      req.method === 'GET' &&
      path === '/users/me' &&
      rejected.has(req.headers.authorization ?? '')
    ) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ statusCode: 401, message: 'Unauthorized' }));
      return;
    }
    handleMockRockhopperRequest(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address: AddressInfo | string | null = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error(`expected a TCP address, got ${String(address)}`);
  }
  return { baseUrl: `http://127.0.0.1:${address.port}`, server };
}

function within<T>(ms: number, promise: Promise<T>): Promise<T | 'timed-out'> {
  return Promise.race([
    promise,
    new Promise<'timed-out'>((resolve) => {
      setTimeout(() => resolve('timed-out'), ms);
    }),
  ]);
}

interface Launch {
  baseUrl: string;
  /** What the keychain holds; `null` for none. */
  storedToken: string | null;
  /** `ROCKHOPPER_TOKEN`; empty for none. */
  pat?: string;
  /** Make the keychain refuse the removal. */
  clearFails?: boolean;
}

async function launch({ baseUrl, storedToken, pat = '', clearFails = false }: Launch) {
  vi.stubEnv('ROCKHOPPER_TOKEN', pat);
  vi.stubEnv('ROCKHOPPER_API_URL', baseUrl);
  const keychain = {
    getTokens: vi.fn().mockResolvedValue(
      storedToken === null
        ? null
        : { accessToken: storedToken, expiresAt: Date.now() + 3_600_000 },
    ),
    setTokens: vi.fn().mockResolvedValue(undefined),
    clearTokens: clearFails
      ? vi.fn().mockRejectedValue(new Error('keychain locked'))
      : vi.fn().mockResolvedValue(undefined),
    isExpired: () => false,
  };
  vi.doMock('../../auth/token-store.js', () => keychain);
  const serveStdio = vi
    .fn<(factory: () => McpServer) => { close: () => void }>()
    .mockReturnValue({ close: vi.fn() });
  vi.doMock('@modelcontextprotocol/server/stdio', () => ({ serveStdio }));
  const stderr: string[] = [];
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    stderr.push(String(chunk));
    return true;
  });
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    stderr.push(args.map(String).join(' '));
  });
  const exit = vi.spyOn(process, 'exit').mockImplementation((): never => {
    throw new Error('exit');
  });

  const started = await within(
    20_000,
    import('../../cli.js').then(
      () => 'started' as const,
      (err: unknown) => (err instanceof Error && err.message === 'exit' ? 'exited' : err),
    ),
  );
  return { started, serveStdio, keychain, exit, stderr: () => stderr.join('\n') };
}

async function toolNames(factory: () => McpServer): Promise<string[]> {
  const server = factory();
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client(
    { name: 'stored-sign-in-test-client', version: '1.0.0' },
    { capabilities: {} },
  );
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  const { tools } = await client.listTools();
  await client.close();
  return tools.map((t) => t.name);
}

describe('cli with a stored sign-in (ENG-10750)', () => {
  let backend: Backend | undefined;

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

  it('positive control: a valid stored sign-in starts with the full tool list', async () => {
    backend = await startBackend();
    const run = await launch({ baseUrl: backend.baseUrl, storedToken: VALID });

    expect(run.started).toBe('started');
    expect(run.exit).not.toHaveBeenCalled();
    expect(run.serveStdio).toHaveBeenCalledTimes(1);
    const names = await toolNames(run.serveStdio.mock.calls[0][0]);
    expect(names).toContain('list_files');
    expect(names).not.toContain('sign_in');
    expect(run.keychain.clearTokens).not.toHaveBeenCalled();
  });

  it('clears a revoked stored sign-in and offers sign_in instead of exiting', async () => {
    backend = await startBackend();
    const run = await launch({ baseUrl: backend.baseUrl, storedToken: REVOKED });

    // Before the fix the entry exited 1 here and left the token stored.
    expect(run.started).toBe('started');
    expect(run.exit).not.toHaveBeenCalled();
    expect(run.keychain.clearTokens).toHaveBeenCalledTimes(1);
    expect(run.serveStdio).toHaveBeenCalledTimes(1);
    expect(await toolNames(run.serveStdio.mock.calls[0][0])).toEqual(['sign_in']);

    // The person is told what happened and what to do, and never the old
    // promise of a device-grant flow that would not run.
    const said = run.stderr();
    expect(said).toContain('Your saved Rockhopper sign-in is no longer valid');
    expect(said).toContain('sign_in');
    expect(said).not.toContain('device-grant');
  });

  it('still offers sign_in when the keychain refuses to remove the revoked sign-in', async () => {
    backend = await startBackend();
    const run = await launch({
      baseUrl: backend.baseUrl,
      storedToken: REVOKED,
      clearFails: true,
    });

    expect(run.started).toBe('started');
    expect(run.exit).not.toHaveBeenCalled();
    expect(run.keychain.clearTokens).toHaveBeenCalledTimes(1);
    expect(await toolNames(run.serveStdio.mock.calls[0][0])).toEqual(['sign_in']);
    expect(run.stderr()).toContain(
      'Could not remove the saved sign-in from the OS keychain (keychain locked).',
    );
  });

  it('a rejected ROCKHOPPER_TOKEN still exits with its own message and touches no keychain entry', async () => {
    backend = await startBackend();
    const run = await launch({
      baseUrl: backend.baseUrl,
      storedToken: VALID,
      pat: REVOKED_PAT,
    });

    expect(run.started).toBe('exited');
    expect(run.exit).toHaveBeenCalledWith(1);
    expect(run.serveStdio).not.toHaveBeenCalled();
    expect(run.stderr()).toContain(
      'Error: ROCKHOPPER_TOKEN is invalid or expired.\n' +
        'Create a new Personal Access Token in Rockhopper Settings and set it as ROCKHOPPER_TOKEN.',
    );
    expect(run.keychain.getTokens).not.toHaveBeenCalled();
    expect(run.keychain.setTokens).not.toHaveBeenCalled();
    expect(run.keychain.clearTokens).not.toHaveBeenCalled();
  });
});
