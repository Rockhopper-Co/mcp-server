/**
 * ENG-10586 (KI-1585) — a 429 the backend sends because the caller is being
 * rate limited is a rate-limit error, never "still producing".
 *
 * Driven through the REAL ApiClient over a stubbed fetch with real `Headers`,
 * as `billing-refusal.wire.test.ts` is. The positive controls come first: each
 * backend 429 that carries a not-ready marker must still be the not-ready
 * answer, or the rate-limit cases below would pass for a client that stopped
 * classifying not-ready at all.
 *
 * Bodies are copied from the backend at `origin/epic/ki-still-present-fixes`;
 * the source of each is named beside it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { RockhopperApiError } from '../../api-client.js';
import { billingRefusalCodeOf } from '../../billing-refusal.js';
import { foldFreshness } from '../../ledger-freshness.js';
import {
  ChangeHistoryNotReadyError,
  NOT_READY_MARKER,
  assertChangeHistoryComplete,
  isNotReady,
} from '../../not-ready.js';
import { type Api, type Wire, callTool, realClient } from './wire-client.js';

/** `@nestjs/throttler`'s stock answer: the PAT and per-user throttlers. */
const THROTTLER_BODY = {
  statusCode: 429,
  message: 'ThrottlerException: Too Many Requests',
};

/** `parsed-output-not-ready.error.ts` `ParsedOutputNotReadyReason`, every value. */
const PARSED_OUTPUT_REASONS = [
  'absent',
  'unrequested',
  'producing',
  'saturated',
  'format-mismatch',
  'integrity-mismatch',
  'hash-mismatch',
  'rejected',
  'refused-transient',
] as const;

/** `parsed-output-not-ready-http.exception.ts`. */
const parsedOutputBody = (reason: string) => ({
  statusCode: 429,
  message: 'This workbook is still being processed for comparison. Please retry shortly.',
  error: 'Too Many Requests',
  reason,
  retryable: true,
  retryAfterSeconds: 15,
});

/** Every not-ready 429 body, labelled by where the backend builds it. */
const NOT_READY_429_BODIES: Array<{ label: string; body: unknown }> = [
  ...PARSED_OUTPUT_REASONS.map((reason) => ({
    label: `parsed-output-not-ready reason=${reason}`,
    body: parsedOutputBody(reason),
  })),
  {
    label: 'ledger_read_busy (ledger-read-busy.exception.ts)',
    body: {
      statusCode: 429,
      error: 'Too Many Requests',
      code: 'ledger_read_busy',
      retryable: true,
      message: 'The server is busy checking other changes right now. Please retry shortly.',
    },
  },
  {
    label: 'parse-admission-saturated (no code, no reason: the message is the marker)',
    body: {
      statusCode: 429,
      message:
        'The server is at capacity for large-workbook comparisons right now. Please retry shortly.',
      error: 'Too Many Requests',
    },
  },
  {
    label: 'live-read window_admission_busy (live-read.controller.ts refusal)',
    body: { statusCode: 429, reason: 'window_admission_busy', message: 'busy' },
  },
];

/** 429s that are rate limits: the throttler, and two coded throttles. */
const RATE_LIMIT_429_BODIES: Array<{ label: string; body: unknown }> = [
  { label: 'the throttler body', body: THROTTLER_BODY },
  { label: 'an empty body', body: '' },
  {
    label: 'a reason that is not a not-ready reason (attach-caller-access probe-throttled)',
    body: { statusCode: 429, message: 'busy', reason: 'probe-throttled', retryable: true },
  },
  {
    label: 'erp_status_refresh_too_soon (erp-status-refresh.refusals.ts)',
    body: {
      statusCode: 429,
      error: 'Too Many Requests',
      reason: 'erp_status_refresh_too_soon',
      retryAfterSeconds: 5,
      message: 'This record was checked moments ago. Try again shortly.',
    },
  },
];

const throttled: Wire = { status: 429, body: THROTTLER_BODY, headers: { 'Retry-After': '30' } };

/** The rate-limit answer, pinned by what makes it one, not by "it threw". */
function expectRateLimit(err: unknown, retryAfterSeconds: number): void {
  expect(isNotReady(err)).toBe(false);
  if (!(err instanceof RockhopperApiError)) throw new Error(`not an API error: ${String(err)}`);
  expect(err.name).toBe('RockhopperRateLimitError');
  expect(err.status).toBe(429);
  expect('retryAfterSeconds' in err ? err.retryAfterSeconds : null).toBe(retryAfterSeconds);
  expect(err.message).toContain('rate limited');
}

describe('the API client: which 429 is not-ready and which is a rate limit', () => {
  afterEach(() => vi.unstubAllGlobals());

  for (const { label, body } of NOT_READY_429_BODIES) {
    it(`positive control: ${label} is still not-ready (still_producing)`, async () => {
      const real = realClient({ status: 429, body, headers: { 'Retry-After': '7' } });
      const err = await real.getCellHistory('file-1', 'Sheet1', 'A1').catch((e: unknown) => e);
      if (!(err instanceof ChangeHistoryNotReadyError)) throw new Error(`not not-ready: ${String(err)}`);
      expect(err.reason).toBe('still_producing');
      expect(err.retryAfterSeconds).toBe(7);
    });
  }

  it('control: a 503 billing_unreadable stays the coded refusal', async () => {
    const real = realClient({
      status: 503,
      body: { statusCode: 503, message: 'Billing could not be checked; try again', code: 'billing_unreadable' },
    });
    const err = await real.getCellHistory('file-1', 'Sheet1', 'A1').catch((e: unknown) => e);
    expect(isNotReady(err)).toBe(false);
    expect(err instanceof Error ? err.name : null).toBe('RockhopperApiError');
    expect(billingRefusalCodeOf(err)).toBe('billing_unreadable');
  });

  it('control: a billing code on a 429 stays the coded refusal, not a rate limit', async () => {
    const real = realClient({ status: 429, body: { statusCode: 429, code: 'billing_unreadable' } });
    const err = await real.getCellHistory('file-1', 'Sheet1', 'A1').catch((e: unknown) => e);
    expect(err instanceof Error ? err.name : null).toBe('RockhopperApiError');
    expect(billingRefusalCodeOf(err)).toBe('billing_unreadable');
  });

  for (const { label, body } of RATE_LIMIT_429_BODIES) {
    it(`a 429 with ${label} is a rate-limit error`, async () => {
      const real = realClient({ status: 429, body, headers: { 'Retry-After': '30' } });
      const err = await real.getCellHistory('file-1', 'Sheet1', 'A1').catch((e: unknown) => e);
      expectRateLimit(err, 30);
    });
  }

  it('a rate limit with no Retry-After header carries the 15 s default', async () => {
    const real = realClient({ status: 429, body: THROTTLER_BODY });
    const err = await real.getFoldStatus('file-1').catch((e: unknown) => e);
    expectRateLimit(err, 15);
  });
});

describe('the completeness probes pass a rate limit through', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('assertChangeHistoryComplete rethrows it instead of completeness_unknown', async () => {
    const err = await assertChangeHistoryComplete(realClient(throttled), 'file-1').catch(
      (e: unknown) => e,
    );
    expectRateLimit(err, 30);
  });

  it('foldFreshness rethrows it instead of answering updating', async () => {
    // Positive control under the same probe: a not-ready 429 still reads as updating.
    const producing = realClient({ status: 429, body: parsedOutputBody('producing') });
    expect((await foldFreshness(producing, 'file-1')).state).toBe('updating');
    const err = await foldFreshness(realClient(throttled), 'file-1').catch((e: unknown) => e);
    expectRateLimit(err, 30);
  });
});

describe('change-history tools answer a rate limit as one', () => {
  afterEach(() => vi.unstubAllGlobals());

  /** `notReady` is how the arm opens a not-ready answer: a refusal, or an updating line. */
  const ARMS: Array<{
    label: string;
    name: string;
    methods: ReadonlyArray<keyof Api>;
    notReady: string;
  }> = [
    {
      label: 'get_cell_history (read)',
      name: 'get_cell_history',
      methods: ['getCellHistory'],
      notReady: NOT_READY_MARKER,
    },
    {
      label: 'get_cell_history (freshness probe)',
      name: 'get_cell_history',
      methods: ['getFoldStatus'],
      notReady: 'UPDATING',
    },
    {
      label: 'get_unattributed_changes (completeness probe)',
      name: 'get_unattributed_changes',
      methods: ['getFoldStatus'],
      notReady: NOT_READY_MARKER,
    },
  ];
  const args = { fileMsId: 'file-1', sheetName: 'Sheet1', cellAddress: 'A1' };

  for (const arm of ARMS) {
    it(`positive control: ${arm.label} answers a not-ready 429 as not-ready`, async () => {
      const wire = { status: 429, body: parsedOutputBody('producing') };
      const out = await callTool(wire, arm.name, args, arm.methods);
      expect(out.content[0].text).toContain(arm.notReady);
    });

    it(`${arm.label} answers the throttler 429 as a rate limit`, async () => {
      const out = await callTool(throttled, arm.name, args, arm.methods);
      expect(out.isError).toBe(true);
      expect(out.content[0].text).toContain('429');
      expect(out.content[0].text).toContain('rate limited');
      expect(out.content[0].text).not.toContain(NOT_READY_MARKER);
      expect(out.content[0].text).not.toContain('UPDATING');
    });
  }
});
