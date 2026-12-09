/**
 * ENG-10703 (KI-1585) — a 503 the backend sends because a provider read
 * failed is a service error, never "still producing"; and the
 * parse-admission-saturated 429 is matched by its `code`, not its message.
 *
 * Driven through the REAL ApiClient over a stubbed fetch, as
 * `rate-limit.wire.test.ts` is. The positive controls come first: each backend
 * 503 that carries a not-ready marker must still be the not-ready answer, or
 * the service-error cases below would pass for a client that stopped
 * classifying not-ready 503s at all.
 *
 * Bodies are copied from the backend at `origin/epic/ki-still-present-fixes`;
 * the source of each is named beside it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { RockhopperApiError } from '../../api-client.js';
import { billingRefusalCodeOf } from '../../billing-refusal.js';
import { ChangeHistoryNotReadyError, NOT_READY_MARKER, isNotReady } from '../../not-ready.js';
import { type Api, callTool, realClient } from './wire-client.js';

/** `file-handler.service.ts` provider-read failure (file gone, no app-only token). */
const PROVIDER_READ_FAILED_BODY = {
  statusCode: 503,
  message: 'Service unavailable, please try again later',
};

/** Every not-ready 503 body, labelled by where the backend builds it. */
const NOT_READY_503_BODIES: Array<{ label: string; body: unknown }> = [
  {
    label: 'SERVICE_RECOVERING (service-recovering.exception.ts)',
    body: { statusCode: 503, code: 'SERVICE_RECOVERING', retryAfterSeconds: 30 },
  },
  {
    label: 'live-read read_deadline_exceeded (live-read.constants.ts)',
    body: { statusCode: 503, reason: 'read_deadline_exceeded' },
  },
  {
    label: 'CELL_HISTORY_TEMPORARILY_UNAVAILABLE (cell-history-unavailable-http.exception.ts)',
    body: {
      statusCode: 503,
      code: 'CELL_HISTORY_TEMPORARILY_UNAVAILABLE',
      message: 'Rockhopper could not read the change history of this cell just now.',
    },
  },
  {
    label: 'live_window_admission_busy (live-read-admission.ts)',
    body: {
      statusCode: 503,
      error: 'Service Unavailable',
      code: 'live_window_admission_busy',
      retryable: true,
      message: 'live window admission busy; retry the request',
    },
  },
];

/** 503s that are service errors: no billing code and no not-ready marker. */
const SERVICE_ERROR_503_BODIES: Array<{ label: string; body: unknown }> = [
  { label: 'the provider-read failure body', body: PROVIDER_READ_FAILED_BODY },
  { label: 'a non-JSON body (a proxy page)', body: 'upstream busy' },
  { label: 'an empty body', body: '' },
  {
    label: 'DRIVE_SEARCH_UNAVAILABLE (drive-search.types.ts)',
    body: { statusCode: 503, code: 'DRIVE_SEARCH_UNAVAILABLE', message: 'Microsoft could not answer' },
  },
];

/** The service-error answer, pinned by what makes it one, not by "it threw". */
function expectServiceError(err: unknown): void {
  expect(isNotReady(err)).toBe(false);
  if (!(err instanceof RockhopperApiError)) throw new Error(`not an API error: ${String(err)}`);
  expect(err.name).toBe('RockhopperApiError');
  expect(err.status).toBe(503);
  expect(billingRefusalCodeOf(err)).toBeNull();
  expect(err.message).toContain('Rockhopper API 503');
}

describe('the API client: which 503 is not-ready and which is a service error', () => {
  afterEach(() => vi.unstubAllGlobals());

  for (const { label, body } of NOT_READY_503_BODIES) {
    it(`positive control: ${label} is still not-ready (still_producing)`, async () => {
      const real = realClient({ status: 503, body, headers: { 'Retry-After': '9' } });
      const err = await real.getCellHistory('file-1', 'Sheet1', 'A1').catch((e: unknown) => e);
      if (!(err instanceof ChangeHistoryNotReadyError)) throw new Error(`not not-ready: ${String(err)}`);
      expect(err.reason).toBe('still_producing');
      expect(err.retryAfterSeconds).toBe(9);
    });
  }

  it('control: a 503 billing_unreadable stays the coded refusal', async () => {
    const real = realClient({
      status: 503,
      body: { statusCode: 503, message: 'Billing could not be checked; try again', code: 'billing_unreadable' },
    });
    const err = await real.getCellHistory('file-1', 'Sheet1', 'A1').catch((e: unknown) => e);
    expect(isNotReady(err)).toBe(false);
    expect(billingRefusalCodeOf(err)).toBe('billing_unreadable');
  });

  for (const { label, body } of SERVICE_ERROR_503_BODIES) {
    it(`a 503 with ${label} is a service error`, async () => {
      const real = realClient({ status: 503, body });
      const err = await real.getCellHistory('file-1', 'Sheet1', 'A1').catch((e: unknown) => e);
      expectServiceError(err);
    });
  }

  it('a service error keeps the code the body carried', async () => {
    const real = realClient({
      status: 503,
      body: { statusCode: 503, code: 'DRIVE_SEARCH_UNAVAILABLE', message: 'Microsoft could not answer' },
    });
    const err = await real.searchDriveFiles({ q: 'x' }).catch((e: unknown) => e);
    expectServiceError(err);
    expect(err instanceof RockhopperApiError ? err.code : null).toBe('DRIVE_SEARCH_UNAVAILABLE');
  });
});

describe('the parse-admission-saturated 429 is matched by its code', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('a reworded message carrying code PARSE_ADMISSION_SATURATED is still not-ready', async () => {
    const real = realClient({
      status: 429,
      body: {
        statusCode: 429,
        code: 'PARSE_ADMISSION_SATURATED',
        message: 'A reworded capacity sentence.',
        error: 'Too Many Requests',
      },
      headers: { 'Retry-After': '4' },
    });
    const err = await real.getCellHistory('file-1', 'Sheet1', 'A1').catch((e: unknown) => e);
    if (!(err instanceof ChangeHistoryNotReadyError)) throw new Error(`not not-ready: ${String(err)}`);
    expect(err.reason).toBe('still_producing');
    expect(err.retryAfterSeconds).toBe(4);
  });
});

describe('change-history tools answer a provider-read 503 as a service error', () => {
  afterEach(() => vi.unstubAllGlobals());

  const cellArgs = { fileMsId: 'file-1', sheetName: 'Sheet1', cellAddress: 'A1' };
  /** The read arms. The completeness probes keep their fail-closed answer
   * for a probe that could not answer (`strict-no-partial.test.ts`). */
  const ARMS: Array<{
    label: string;
    name: string;
    args: Record<string, unknown>;
    methods: ReadonlyArray<keyof Api>;
  }> = [
    { label: 'get_cell_history (cell)', name: 'get_cell_history', args: cellArgs, methods: ['getCellHistory'] },
    {
      label: 'get_unattributed_changes (ledger read)',
      name: 'get_unattributed_changes',
      args: { fileMsId: 'file-1' },
      methods: ['getCompareSummary'],
    },
    { label: 'get_file_versions', name: 'get_file_versions', args: { fileMsId: 'file-1' }, methods: ['getFileVersions'] },
  ];

  for (const arm of ARMS) {
    it(`positive control: ${arm.label} answers a SERVICE_RECOVERING 503 as not-ready`, async () => {
      const wire = { status: 503, body: NOT_READY_503_BODIES[0].body };
      const out = await callTool(wire, arm.name, arm.args, arm.methods);
      expect(out.content[0].text).toContain(NOT_READY_MARKER);
    });

    it(`${arm.label} answers the provider-read 503 as a service error`, async () => {
      const wire = { status: 503, body: PROVIDER_READ_FAILED_BODY };
      const out = await callTool(wire, arm.name, arm.args, arm.methods);
      expect(out.isError).toBe(true);
      expect(out.content[0].text).toContain('Rockhopper API 503');
      expect(out.content[0].text).not.toContain(NOT_READY_MARKER);
      expect(out.content[0].text).not.toContain('UPDATING');
    });
  }
});
