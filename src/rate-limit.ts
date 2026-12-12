/**
 * ENG-10586 (KI-1585) — which 429 is "still producing" and which is a rate
 * limit.
 *
 * The backend answers 429 for two different things: "the output you asked
 * for is still being produced, retry shortly", and "you are sending too many
 * requests" (`@nestjs/throttler`, body
 * `{"statusCode":429,"message":"ThrottlerException: Too Many Requests"}`).
 * The client used to read every 429 without a billing code as the first, so a
 * rate-limited assistant was told the history was still producing and kept
 * asking.
 *
 * A 429 is not-ready only when its body carries one of the backend's
 * not-ready markers below; every other 429 is a rate limit.
 *
 * ENG-10703: the same holds for a 503. The backend answers an uncoded 503
 * when a provider read fails (`file-handler.service.ts`: file gone, no
 * app-only token), and that is a service error, never "still producing".
 * A billing code (`billing-refusal.ts`) is checked first on either status.
 */

import { z } from 'zod';

import { isBillingRefusalCode } from './billing-refusal.js';

/**
 * Body `reason`s that mean "not ready": every `ParsedOutputNotReadyReason`
 * (backend `common/parsed-output/parsed-output-not-ready.error.ts`, sent by
 * `parsed-output-not-ready-http.exception.ts`), and the live read's
 * `window_admission_busy` and 503 `read_deadline_exceeded`
 * (`live-read/live-read.constants.ts`).
 */
const NOT_READY_REASONS: ReadonlySet<string> = new Set([
  'absent',
  'unrequested',
  'producing',
  'saturated',
  'format-mismatch',
  'integrity-mismatch',
  'hash-mismatch',
  'rejected',
  'refused-transient',
  'window_admission_busy',
  'read_deadline_exceeded',
]);

/**
 * Body `code`s that mean "not ready": `ledger-read-busy.exception.ts`,
 * `parse-admission-saturated-http.exception.ts` (429s);
 * `service-recovering.exception.ts`, `cell-history-unavailable-http.exception.ts`
 * (its retry lane) and `live-read-admission.ts` (503s).
 */
const NOT_READY_CODES: ReadonlySet<string> = new Set([
  'ledger_read_busy',
  'PARSE_ADMISSION_SATURATED',
  'SERVICE_RECOVERING',
  'CELL_HISTORY_TEMPORARILY_UNAVAILABLE',
  'live_window_admission_busy',
]);

/**
 * An older backend's parse-admission-saturated 429 carries no `code`, so its
 * message is the only marker it carries. Matched whole.
 */
const PARSE_ADMISSION_SATURATED_MESSAGE =
  'The server is at capacity for large-workbook comparisons right now. ' +
  'Please retry shortly.';

/** How a 429 or 503 is answered; other statuses are not classified here. */
type CapacityAnswer =
  | 'billing_refusal'
  | 'not_ready'
  | 'rate_limited'
  | 'service_error';

const ErrorBodySchema = z.object({
  code: z.unknown().optional(),
  reason: z.unknown().optional(),
  message: z.unknown().optional(),
});

interface ErrorBodyFields {
  code: string | null;
  reason: string | null;
  message: string | null;
}

const asString = (value: unknown): string | null =>
  typeof value === 'string' ? value : null;

/** The string fields of a JSON object body; all null for anything else. */
function errorBodyFields(body: string): ErrorBodyFields {
  const none: ErrorBodyFields = { code: null, reason: null, message: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    // Not JSON (a proxy's HTML page, an empty body): it carries no marker.
    return none;
  }
  const result = ErrorBodySchema.safeParse(parsed);
  if (!result.success) return none;
  return {
    code: asString(result.data.code),
    reason: asString(result.data.reason),
    message: asString(result.data.message),
  };
}

/** Whether a body carries one of the backend's not-ready markers. */
function hasNotReadyMarker({ code, reason, message }: ErrorBodyFields): boolean {
  return (
    (reason !== null && NOT_READY_REASONS.has(reason)) ||
    (code !== null && NOT_READY_CODES.has(code)) ||
    message === PARSE_ADMISSION_SATURATED_MESSAGE
  );
}

/** Classifies a 429 or 503 by its body; null for any other status. */
export function classifyCapacityAnswer(
  status: number,
  body: string,
): CapacityAnswer | null {
  if (status !== 429 && status !== 503) return null;
  const fields = errorBodyFields(body);
  if (isBillingRefusalCode(fields.code)) return 'billing_refusal';
  if (hasNotReadyMarker(fields)) return 'not_ready';
  return status === 503 ? 'service_error' : 'rate_limited';
}

/** The `name` of the API client's rate-limit error. */
export const RATE_LIMIT_ERROR_NAME = 'RockhopperRateLimitError';

/**
 * Whether an error is the API client's rate-limit error. Matched by name so
 * `not-ready.ts` and `ledger-freshness.ts` stay free of an import cycle with
 * the API client, as `billingRefusalCodeOf` is.
 */
export function isRateLimited(err: unknown): boolean {
  return err instanceof Error && err.name === RATE_LIMIT_ERROR_NAME;
}
