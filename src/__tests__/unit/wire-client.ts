/**
 * A REAL ApiClient over a stubbed fetch with real `Headers`, and a tool driven
 * through it, shared by the wire specs (`billing-refusal.wire.test.ts`,
 * `rate-limit.wire.test.ts`, `unknown-id.wire.test.ts`). Callers unstub globals
 * after each test; `options` reaches `registerTools` (a write scope).
 */
import { vi } from 'vitest';

import { ApiClient } from '../../api-client.js';
import { registerTools } from '../../tools/index.js';
import { createMockApiClient, createMockMcpServer } from './test-helpers.js';

export type Wire = { status: number; body: unknown; headers?: Record<string, string> };
export type Api = ReturnType<typeof createMockApiClient>;
export type Result = { content: Array<{ type: string; text: string }>; isError?: boolean };

/** Stubs fetch to answer every request with `wire`; returns a real client. */
export function realClient(wire: Wire): ApiClient {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockImplementation(() =>
      Promise.resolve({
        ok: false,
        status: wire.status,
        statusText: wire.status === 429 ? 'Too Many Requests' : 'Service Unavailable',
        headers: new Headers(wire.headers ?? {}),
        json: () => Promise.resolve(wire.body),
        text: () =>
          Promise.resolve(
            typeof wire.body === 'string' ? wire.body : JSON.stringify(wire.body),
          ),
      }),
    ),
  );
  return new ApiClient({ baseUrl: 'https://api.test', token: 't' });
}

/** A tool whose listed api methods go through the real client over `wire`. */
export async function callTool(
  wire: Wire,
  name: string,
  args: Record<string, unknown>,
  methods: ReadonlyArray<keyof Api>,
  setup: (api: Api) => void = () => {},
  options?: Parameters<typeof registerTools>[2],
): Promise<Result> {
  const real = realClient(wire) as unknown as Record<string, (...a: unknown[]) => unknown>;
  const api = createMockApiClient();
  setup(api);
  for (const m of methods) {
    (api[m] as ReturnType<typeof vi.fn>).mockImplementation((...a: unknown[]) =>
      real[m as string](...a),
    );
  }
  const server = createMockMcpServer();
  registerTools(server as never, api as never, options);
  const call = server.registerTool.mock.calls.find((c) => c[0] === name);
  if (!call) throw new Error(`tool ${name} not registered`);
  return (await call[2](args)) as Result;
}
