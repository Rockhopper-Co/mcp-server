import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClient, RockhopperApiError } from '../../api-client.js';
import { classifyEnrollmentFailure } from '../../enrollment-outcomes.js';
import type { StrictSurface } from '../../strict-surfaces.js';

type Send = (
  url: string,
  init: { headers: Record<string, string> },
) => Promise<Response>;

const answer = (status: number, body: unknown) =>
  vi
    .fn<Send>()
    .mockResolvedValue(new Response(JSON.stringify(body), { status }));

const REFUSED = { code: 'UNKNOWN_FIELDS', fields: ['dueDate', 'note.color'] };

const rename = (client: ApiClient) =>
  client.updateEnrolledFile('file-1', { name: 'Plan' });

const clientOf = (surface: string) =>
  new ApiClient({
    baseUrl: 'https://api.test',
    token: 't',
    provenanceContext: { surface },
  });

/** The refusal a call ends in. A call that works, or fails another way, is red. */
const failureOf = async (run: Promise<unknown>): Promise<RockhopperApiError> => {
  const error: unknown = await run.then(
    () => null,
    (reason: unknown) => reason,
  );
  if (error instanceof RockhopperApiError) return error;
  throw new Error(`expected a RockhopperApiError, got ${String(error)}`);
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.doUnmock('../../strict-surfaces.js');
  vi.resetModules();
});

/** ENG-11115 — a refused write is told as refused, not as a raw HTTP error. */
describe('a write the server refuses for a field it does not know', () => {
  it('says nothing was saved and names the fields, with no JSON in it', async () => {
    vi.stubGlobal('fetch', answer(412, REFUSED));

    const error = await failureOf(rename(clientOf('mcp')));

    expect(error).toMatchObject({ status: 412, code: 'UNKNOWN_FIELDS' });
    const { message } = error;
    expect(message).toContain('did not do this');
    expect(message).toContain('Nothing was changed');
    expect(message).toContain('dueDate, note.color');
    expect(message).not.toContain('{');
    expect(message).not.toContain('412');
  });

  it('is told once: the client does not send the write again', async () => {
    const send = answer(412, REFUSED);
    vi.stubGlobal('fetch', send);
    await failureOf(rename(clientOf('mcp')));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('keeps the ordinary message for a 412 that is something else', async () => {
    // Red if the status alone decides.
    vi.stubGlobal('fetch', answer(412, { code: 'OTHER' }));
    const error = await failureOf(rename(clientOf('mcp')));
    expect(error.message).toContain('Rockhopper API 412');
  });

  it('still reads clearly when the body names no fields', async () => {
    vi.stubGlobal('fetch', answer(412, { code: 'UNKNOWN_FIELDS' }));
    const error = await failureOf(rename(clientOf('mcp')));
    expect(error.message).toContain('did not do this');
    expect(error.message).not.toContain('undefined');
  });

  it('is not called a bad link when a file is being added', () => {
    const refused = new RockhopperApiError(412, 'not saved', 'UNKNOWN_FIELDS');
    expect(classifyEnrollmentFailure(refused)).toEqual({
      outcome: 'backend_unsupported',
      message: 'not saved',
    });
  });
});

describe('asking the server to refuse unknown fields', () => {
  const headersSent = async (
    call: (client: ApiClient) => Promise<unknown>,
    on?: Record<StrictSurface, boolean>,
    surface = 'mcp',
  ): Promise<Record<string, string>> => {
    const send = answer(200, { internalId: 1 });
    vi.stubGlobal('fetch', send);
    if (on) {
      vi.doMock('../../strict-surfaces.js', () => ({ STRICT_SURFACES: on }));
      vi.resetModules();
    }
    const { ApiClient: Client } = await import('../../api-client.js');
    // Only the request matters here; this answer does not fit every call.
    await Promise.allSettled([
      call(
        new Client({
          baseUrl: 'https://api.test',
          token: 't',
          provenanceContext: { surface },
        }),
      ),
    ]);
    return send.mock.calls[0][1].headers;
  };

  it.each(['mcp', 'gateway'])('is off today for %s', async (surface) => {
    // Red if a surface turns strict before the server's log shows it is clean.
    expect(await headersSent(rename, undefined, surface)).not.toHaveProperty(
      'X-Strict-Fields',
    );
  });

  it('sends the header on a write of a surface that is on', async () => {
    const headers = await headersSent(rename, { mcp: true, gateway: false });
    expect(headers['X-Strict-Fields']).toBe('1');
  });

  it('does not send it for the other surface, or on a read', async () => {
    const on = { mcp: true, gateway: false };
    expect(await headersSent(rename, on, 'gateway')).not.toHaveProperty(
      'X-Strict-Fields',
    );
    expect(await headersSent((c) => c.getMe(), on)).not.toHaveProperty(
      'X-Strict-Fields',
    );
  });
});
