/**
 * The API client's error classes, kept out of `api-client.ts` so that file
 * does not grow (ENG-10586). `api-client.ts` re-exports `RockhopperApiError`,
 * so every existing import keeps working.
 */
import { RATE_LIMIT_ERROR_NAME } from './rate-limit.js';

/**
 * A non-OK HTTP answer, carrying its status so callers can tell a DEFINITIVE
 * rejection (404 the file is not there, 403 no access) from an ambiguous one
 * (5xx, transport). The strict no-partial gate needs that distinction: failing
 * closed on an ambiguous probe is right, but reporting "retry later" for a file
 * that does not exist would be a fabricated capacity signal. Message text is
 * unchanged from the previous plain `Error` — callers render it verbatim.
 */
export class RockhopperApiError extends Error {
  readonly status: number;
  /**
   * ENG-2200 — the backend's own machine-readable refusal code, when it sent
   * one. Enrollment refusals each name a DIFFERENT remedy
   * (`ACCESS_UNPROVEN` = link a Microsoft account, `URL_UNSUPPORTED_PROVIDER`
   * = this is not a Microsoft link, `FILE_ACCESS_DENIED` = nothing to retry),
   * and telling them apart by matching prose would break the first time
   * someone rewords a message. `null` when the body carried no `code` — every
   * pre-existing caller reads {@link Error.message} and is unaffected.
   */
  readonly code: string | null;
  /**
   * ENG-2614 — the FINE half of a refusal, where the backend sends one.
   *
   * `code` is deliberately coarse on the drive-search route so a client has
   * exactly one thing to branch on: can I search or not. `reason` is what
   * says WHICH of four situations produced it — never connected, link
   * revoked, ciphertext unreadable, or the tenant has not approved
   * Rockhopper — and only three of those are the user's to fix. Without it
   * a tenant awaiting administrator approval is handed a connect link that
   * cannot possibly work, and clicking it returns them here: a loop.
   */
  readonly reason: string | null;
  /**
   * ENG-6412 — the backend's own `message` for the refusal, when the body
   * carried a string one. The Google drive-search lane has no `reason` to
   * branch on, so its remedy text is the only place its next step lives.
   */
  readonly serverMessage: string | null;
  constructor(
    status: number,
    message: string,
    code?: string | null,
    reason?: string | null,
    serverMessage?: string | null,
  ) {
    super(message);
    this.name = 'RockhopperApiError';
    this.status = status;
    this.code = code ?? null;
    this.reason = reason ?? null;
    this.serverMessage = serverMessage ?? null;
  }
}

/**
 * ENG-10586 — a 429 that carries no not-ready marker (`rate-limit.ts`): the
 * caller is being rate limited, which is never "still producing".
 */
export class RockhopperRateLimitError extends RockhopperApiError {
  readonly retryAfterSeconds: number;
  constructor(
    retryAfterSeconds: number,
    message: string,
    code: string | null,
    reason: string | null,
    serverMessage: string | null,
  ) {
    super(429, message, code, reason, serverMessage);
    this.name = RATE_LIMIT_ERROR_NAME;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/**
 * Pull a string field out of an error body without ever letting a malformed
 * body become a second failure. A non-JSON body, a JSON array, or a value
 * that is not a string all answer `null` — the caller then falls back to the
 * status, which is the answer it had before this existed.
 */
export function parseErrorField(
  body: string,
  field: 'code' | 'reason' | 'message',
): string | null {
  try {
    const parsed: unknown = JSON.parse(body);
    if (parsed === null || typeof parsed !== 'object') return null;
    const value = (parsed as Record<string, unknown>)[field];
    return typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
}
