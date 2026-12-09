import { createHmac, randomUUID } from 'node:crypto';
import type { ZodType } from 'zod';
import { RATE_LIMIT_ERROR_NAME, classifyCapacityAnswer } from './rate-limit.js';
import { getCorrelationId, getToolName } from './correlation.js';
import { log } from './logger.js';
import {
  compareSurfaceHeaders,
  type CompareSheetPage,
  type CompareSummary,
} from './ledger-wire.js';
import type {
  CreateErpLinkBody,
  ErpLink,
  ErpLinkStatus,
  ErpPage,
} from './erp-links.js';
import type {
  CellHistoryEntry,
  DocumentAnchorHistory,
  EnrolledFile,
  CommentAnchorInput,
  FileChat,
  FileVersion,
  FoldStatus,
  LinkCheckedDocumentChanges,
  ReviewActivity,
  ReviewRequest,
  RockhopperId,
  Team,
  UserSummary,
  VersionWriteSubmission,
  MicrosoftConnectHandoff,
  MicrosoftLinkStatus,
  GoogleLinkStatus,
  AccountConnectHandoff,
  EnrollmentInfo,
  QueuedEnrollment,
  ResolvedFileUrl,
  DriveInventoryEnrollment,
  DriveInventoryResponse,
  DriveSearchResponse,
  DriveSearchScope,
  EnrollmentTarget,
  FileProvider,
} from './types.js';
import {
  SMARTSHEET_REGION,
  type SmartsheetBrowseListing,
  type SmartsheetBrowseParent,
  type SmartsheetCellHistory,
  type SmartsheetLinkStatusResponse,
  type SmartsheetSearchListing,
} from './smartsheet-types.js';
import {
  CellHistoryEntryArraySchema,
  DocumentAnchorHistorySchema,
  DocumentChangesResponseSchema,
  EnrolledFileSchema,
  FileChatSchema,
  FoldStatusSchema,
  GoogleSheetNamesSchema,
  WorkbookManifestSchema,
} from './zod-schemas.js';
import {
  ChangeHistoryNotReadyError,
  DEFAULT_RETRY_AFTER_SECONDS,
} from './not-ready.js';
import {
  CLIENT_CAPABILITIES_HEADER,
  CLIENT_CAPABILITIES_VALUE,
  aiLinksAvailableFromHeaders,
  freshnessFromHeaders,
  type ReadFreshness,
} from './ledger-freshness.js';
import {
  aiAttributionFromHeaders,
  type AiAttribution,
} from './ai-attribution.js';

/** ENG-7243 — opt-in freshness return for the cell-history reads. */
export interface CellHistoryReadOptions {
  onFreshness?: (freshness: ReadFreshness) => void;
  /** ENG-8332 — the `X-AI-Links-Available` answer; `true` when absent. */
  onAiLinksAvailable?: (available: boolean) => void;
  /** The `X-AI-Attribution` answer; shown when absent (`ai-attribution.ts`). */
  onAiAttribution?: (attribution: AiAttribution) => void;
}

/**
 * Plan 02 ruling 5 — the poll hint comes from the SERVER's `Retry-After`
 * (the produce ETA), never from a local guess. A missing/garbage header falls
 * back to the shared default rather than inventing a shorter interval: a hint
 * that is too short turns one waiting client into the herd the parser lease
 * exists to prevent (SP02 adversarial S6).
 */
function parseRetryAfterSeconds(response: {
  headers?: { get(name: string): string | null };
}): number {
  const raw = response.headers?.get('Retry-After');
  if (!raw) return DEFAULT_RETRY_AFTER_SECONDS;
  const seconds = Number.parseInt(raw, 10);
  return Number.isFinite(seconds) && seconds > 0
    ? seconds
    : DEFAULT_RETRY_AFTER_SECONDS;
}

export interface ApiClientConfig {
  baseUrl: string;
  token: string;
  /**
   * Phase 1.1 / KI-226 — optional fixed correlation id stamped on every
   * outbound request's `X-Correlation-Id` header. The mcp-gateway sets this
   * to forward its own per-request id onto tool-call traffic (it constructs a
   * fresh `ApiClient` per request). Precedence for the header value:
   * an explicit per-call `init.headers['X-Correlation-Id']` >
   * this config value > the per-tool-call ALS id (`getCorrelationId()`) >
   * a freshly minted UUID v4.
   */
  correlationId?: string;
  /**
   * ENG-1756 (plan §9 decision 15) — provenance-context EMIT config. Every
   * WRITE call carries `X-Rockhopper-Surface` + `X-Rockhopper-Session-Id`
   * (and `X-Driving-Human` once known) so the backend's decision-15
   * admission can name the human behind an agent write, and the capture
   * sidecar (`cell_change_provenance_context`) gets its surface/session.
   * Defaults: surface `'mcp'`, a per-client-instance UUID session id, and no
   * driving human until {@link ApiClient.setDrivingHuman} is called.
   *
   * ⛔ AN UNSET DRIVING HUMAN IS NOT A WORKING DEGRADED MODE. This sentence
   * used to end "the backend then falls back to the PAT owner — the same
   * human". ENG-4220 measured that FALSE and corrected it at the call site;
   * ENG-4276 found the claim still standing HERE, and found the `mcp-gateway`
   * reasoning from it — which is why that gateway shipped for months setting
   * no driving human at all. {@link ApiClient.setDrivingHuman} carries the
   * full measurement; the short form is that the backend resolves
   * `msId || googleId`, the same two fields a caller reads, so the "fallback"
   * only ever fires when the header would have been sent anyway.
   */
  provenanceContext?: {
    /** `'mcp'` (local server, default) | `'gateway'` (remote gateway). */
    surface?: string;
    /** Session correlation id for the sidecar; default: per-instance UUID. */
    sessionId?: string;
    /** Platform id (msId/googleId) of the human driving this agent. */
    drivingHumanPlatformId?: string;
  };
}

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
class RockhopperRateLimitError extends RockhopperApiError {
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
function parseErrorField(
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

/** HTTP methods the decision-15 admission treats as agent writes. */
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);


/**
 * ENG-4958 — the request body for one enrollment, in the id space its provider
 * actually uses.
 *
 * ONE PLACE, not three. `accountType: 'microsoft'` was hardcoded at three
 * separate write sites, and the fix has to hold at all three or a Google file
 * enrolls through one route and is refused through another.
 */
function enrollmentBody(file: EnrollmentTarget): Record<string, unknown> {
  switch (file.provider) {
    case 'google':
      // `platformId`, never `msId`: the backend's Google branch requires it, and
      // the DTO's own note says an `@IsNotEmpty()` on `msId` would 400 every
      // Google enroll. `fileType` is deliberately NOT sent — the backend derives
      // it from the Drive mime type on the caller's own access probe, so a
      // client cannot assert what a file is.
      return {
        platformId: file.fileId,
        name: file.name,
        accountType: 'google',
      };
    case 'smartsheet':
      // The sheet id travels as `platformId`. Name, file type and link are
      // stamped by the backend from what Smartsheet says about the sheet.
      return {
        platformId: file.fileId,
        name: file.name,
        accountType: 'smartsheet',
      };
    case 'microsoft':
      return {
        msId: file.fileId,
        driveMsId: file.driveMsId ?? '',
        name: file.name,
        accountType: 'microsoft',
      };
    default: {
      const unhandled: never = file.provider;
      throw new Error(`Unknown file provider: ${String(unhandled)}`);
    }
  }
}

/**
 * ENG-2883 — the header carrying the connected client's own name.
 *
 * In the `X-Rockhopper-*` provenance family because that is what it is: one
 * more client-asserted fact about where a write came from, read by the same
 * backend path and classed the same way.
 */
export const CLIENT_TOOL_HEADER = 'X-Rockhopper-Client-Tool';

/** Bounded to the backend column that stores the name. */
export const MAX_CLIENT_TOOL_NAME_LENGTH = 255;

/** The MCP handshake's `clientInfo` — the APP, never the model. */
export interface ClientToolInfo {
  name?: string;
  version?: string;
}

export class ApiClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly correlationId?: string;
  private readonly surface: string;
  private readonly sessionId: string;
  private drivingHumanPlatformId: string | null;
  private clientToolProvider: (() => ClientToolInfo | null | undefined) | null =
    null;
  private authExpiredHandler?: () => void;
  private authExpiredNotified = false;

  constructor(config: ApiClientConfig) {
    this.baseUrl = config.baseUrl.replace(/\/+$/, '');
    this.token = config.token;
    this.correlationId = config.correlationId;
    this.surface = config.provenanceContext?.surface ?? 'mcp';
    this.sessionId = config.provenanceContext?.sessionId ?? randomUUID();
    this.drivingHumanPlatformId =
      config.provenanceContext?.drivingHumanPlatformId ?? null;
  }

  /**
   * ENG-1756: declare (or clear) the human driving this agent. The CLI sets
   * it from the `/users/me` preflight (`msId`/`googleId` — the PAT owner);
   * subsequent writes then carry `X-Driving-Human`.
   *
   * ⛔ THERE IS NO SERVER-SIDE FALLBACK. This docblock used to end "while
   * unset, the backend resolves the driving human as the PAT owner
   * server-side, so writes keep working". ENG-4220 measured that FALSE and
   * corrected the sentence at the CALL site (`cli.ts`) while leaving it here,
   * at the definition — which is the copy a reader of this method actually
   * opens.
   *
   * What the backend really does: the guard reads `request.userPlatformId`,
   * the PAT middleware sets that from `User.getPlatformId()`, and that method
   * IS `msId || googleId` — the same two fields the CLI reads. So the
   * "fallback" only ever fires when the header would have been sent anyway,
   * and an account linked to neither provider 403s on EVERY write. Passing
   * `null` here is not a degraded mode that still works; it is a write outage,
   * and `cli.ts` warns on stderr when it happens.
   */
  setDrivingHuman(platformId: string | null): void {
    this.drivingHumanPlatformId = platformId;
  }

  /**
   * ENG-2883 — declare how to find the APP that connected to this server.
   *
   * A PROVIDER rather than a value, because `clientInfo` does not exist until
   * the client finishes `initialize`, which happens after the server (and this
   * client) are built. Capturing a value at construction would record nothing,
   * permanently — the same shape of bug as reading a header before the request
   * that carries it exists.
   *
   * The name is CLIENT-ASSERTED and the backend classes it as such. It is
   * recorded because it is the only name this lane ever has: a user-minted
   * token carries no tool identity, so without it every Cursor write and every
   * Claude Desktop write land under the same anonymous surface row.
   */
  setClientToolProvider(
    provider: (() => ClientToolInfo | null | undefined) | null,
  ): void {
    this.clientToolProvider = provider;
  }

  /**
   * The connected client's name, bounded, or `undefined` when it named none.
   *
   * `undefined` — no header — for an absent provider, an absent `clientInfo`,
   * and a blank name. An empty header would be a tool called "", which is a
   * name invented out of an absence rather than a record of one.
   */
  private clientToolHeader(): string | undefined {
    const name = this.clientToolProvider?.()?.name?.trim();
    if (!name) return undefined;
    // The backend column is 255 wide; bounding here means a long name is
    // recorded short rather than refused far from the client that sent it.
    return name.slice(0, MAX_CLIENT_TOOL_NAME_LENGTH);
  }

  /**
   * ENG-2208 — run `handler` the FIRST time this client sees a 401, and never
   * again for the life of the client.
   *
   * A token that expires mid-session is silent today: the 401 becomes an error
   * string inside a tool result, which the model reads and the human does not.
   * The CLI registers a handler that writes one stderr line, and registers it
   * only AFTER the `/users/me` preflight has succeeded — so a token that was
   * already dead at launch takes the startup path (which exits with its own
   * message) and can never double-report here.
   *
   * 401 only. A 403 is an authorisation answer about one resource, not a dead
   * token, and telling a customer to re-mint their token over a permission
   * denial sends them to fix the wrong thing.
   */
  setAuthExpiredHandler(handler: () => void): void {
    this.authExpiredHandler = handler;
  }

  /**
   * ENG-2816 — a signing key for state that must survive a round trip through
   * the client, derived from this session's credential and never the
   * credential itself.
   *
   * **Why the token is the key material.** The 2026-07-28 confirmation lane
   * hands the client a `requestState` string and reads it back on a SECOND
   * request, and the gateway builds a fresh server per request across two
   * production replicas (measured 2026-08-19: `rockhopper-production-mcp`
   * runs `desiredCount: 2`). So nothing in process memory is there on the way
   * back, and a shared secret is the only thing every replica already agrees
   * on. The PAT is exactly that: the same session presents the same token to
   * whichever replica answers, and a DIFFERENT principal derives a different
   * key — which is the spec's user-binding requirement satisfied by
   * construction rather than by a separate `bind` callback.
   *
   * **The token does not leave.** It is the HMAC key, so what the caller
   * receives is a 32-byte digest and what the client eventually holds is a
   * signature over a payload. Neither is invertible, and `token` stays
   * private. `domain` separates one use from another so a key minted for the
   * enrolment picker can never verify anything else.
   *
   * A rotated PAT invalidates a confirmation that is already in flight. That
   * fails CLOSED — the pick is refused and the user searches again — which is
   * the same answer this tool gives any state it cannot verify.
   */
  deriveStateKey(domain: string): Buffer {
    return createHmac('sha256', this.token).update(domain).digest();
  }

  /**
   * KI-096: optional `responseSchema` validates the response shape with
   * zod. When supplied, drift between backend's actual response and the
   * mcp-server's declared type fails LOUDLY with a `ZodError` (wrapped
   * here in an Error with the path that drifted) instead of silently
   * rendering `undefined` in tool formatters. Opt-in per call site so
   * existing methods stay untouched until a sweep migrates them.
   */
  private async request<T>(
    path: string,
    init?: RequestInit,
    responseSchema?: ZodType<T>,
    /** ENG-7243 — opt-in: the response headers of a successful call. */
    onHeaders?: (headers: { get(name: string): string | null }) => void,
  ): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    // KI-225: log only the URL pathname (drop the query string) — query may
    // carry search terms / cell refs; it never carries the token (header
    // only), but it's not a safe field to persist.
    const pathname = path.split('?')[0];
    const method = (init?.method ?? 'GET').toUpperCase();
    const start = Date.now();

    let response: Response;
    try {
      response = await fetch(url, {
        ...init,
        headers: {
          Authorization: `Bearer ${this.token}`,
          'Content-Type': 'application/json',
          // KI-226: trace this request in backend logs. Placed BEFORE the
          // `...init?.headers` spread so a per-call header still wins but the
          // id can't be dropped. Precedence: per-call > config > ALS > mint.
          // Non-sensitive UUID — never co-logged with the bearer token above.
          'X-Correlation-Id':
            this.correlationId ?? getCorrelationId() ?? randomUUID(),
          // ENG-3054 (plan 24, SP13): the surface travels on EVERY method.
          //
          // This NARROWS a recorded decision rather than filling a gap.
          // ENG-1756 decision 15 put these headers behind `WRITE_METHODS`
          // deliberately: it was about accountability on writes, where an
          // agent-initiated write with no resolvable driving human is refused.
          // Nothing in it argues a READ must be anonymous — and reads are most
          // of what an AI client does, so a write-only surface makes MCP time
          // look rare. That is a wrong number served confidently, not a
          // missing one.
          //
          // Placed before the spread so a per-call header still wins.
          'X-Rockhopper-Surface': this.surface,
          // ENG-8848: the MCP tool name, so the backend writes its per-call
          // audit row for stdio calls as it does for mcp-gateway. Absent
          // outside a tool-call scope. Before the spread: a per-call header
          // (the gateway's own X-MCP-Tool) still wins.
          ...(getToolName() ? { 'X-MCP-Tool': getToolName() } : {}),
          // ENG-1756 (decision 15), unchanged: the two admission-bearing
          // headers stay on writes, because the admission only fires there.
          ...(WRITE_METHODS.has(method)
            ? {
                'X-Rockhopper-Session-Id': this.sessionId,
                ...(this.drivingHumanPlatformId
                  ? { 'X-Driving-Human': this.drivingHumanPlatformId }
                  : {}),
                // ENG-2883: which APP is driving this server. Writes only,
                // beside the other admission-bearing headers: a read writes
                // no role row, so there is nothing for the name to attach to.
                ...(this.clientToolHeader()
                  ? { [CLIENT_TOOL_HEADER]: this.clientToolHeader() }
                  : {}),
              }
            : {}),
          ...init?.headers,
        },
      });
    } catch (err) {
      // KI-225: the can't-reach-the-API case — a thrown fetch is a network
      // failure, the class of error that NEVER reaches the backend log.
      log.error(
        { event: 'api_unreachable', method, path: pathname, durationMs: Date.now() - start, err },
        'api_unreachable',
      );
      throw err;
    }

    const durationMs = Date.now() - start;

    if (!response.ok) {
      // KI-225: classify auth rejections (401/403) so they're greppable
      // separately from generic HTTP errors.
      // Plan 02 ruling 5: a not-ready 429/503 is the backend's "outputs still
      // producing" answer and must not reach a formatter as an error string.
      // ENG-10586: only a 429 carrying a not-ready marker is that answer; any
      // other 429 is a rate limit, and a billing code stays a coded refusal.
      // The markers and their backend sources are in `rate-limit.ts`.
      const body = await response.text().catch(() => '');
      const capacity = classifyCapacityAnswer(response.status, body);
      const notReady = capacity === 'not_ready';
      const classification =
        response.status === 401 || response.status === 403
          ? 'auth_failed'
          : capacity === 'not_ready' || capacity === 'rate_limited'
            ? capacity
            : 'http_error';
      log.warn(
        {
          event: 'api_request_failed',
          method,
          path: pathname,
          status: response.status,
          durationMs,
          classification,
        },
        'api_request_failed',
      );
      // ENG-2208: one-shot mid-session expiry notice (see
      // {@link setAuthExpiredHandler}). Guarded on the handler existing so the
      // "first 401" is the first one anybody is listening for.
      if (
        response.status === 401 &&
        this.authExpiredHandler &&
        !this.authExpiredNotified
      ) {
        this.authExpiredNotified = true;
        this.authExpiredHandler();
      }
      if (notReady) {
        throw new ChangeHistoryNotReadyError({
          reason: 'still_producing',
          retryAfterSeconds: parseRetryAfterSeconds(response),
          detail: `${response.status} ${response.statusText} at ${pathname}`,
        });
      }
      if (capacity === 'rate_limited') {
        const seconds = parseRetryAfterSeconds(response);
        throw new RockhopperRateLimitError(
          seconds,
          `Rockhopper API 429: ${response.statusText} — rate limited, retry ` +
            `after ${seconds} s — ${body}`,
          parseErrorField(body, 'code'),
          parseErrorField(body, 'reason'),
          parseErrorField(body, 'message'),
        );
      }
      throw new RockhopperApiError(
        response.status,
        `Rockhopper API ${response.status}: ${response.statusText} — ${body}`,
        parseErrorField(body, 'code'),
        parseErrorField(body, 'reason'),
        parseErrorField(body, 'message'),
      );
    }

    log.info(
      { event: 'api_request', method, path: pathname, status: response.status, durationMs },
      'api_request',
    );
    onHeaders?.(response.headers);

    const json = await response.json();
    if (responseSchema) {
      const parsed = responseSchema.safeParse(json);
      if (!parsed.success) {
        // Surface a useful diagnostic — the formatter would otherwise show
        // `undefined`, hiding the contract break. Include the path of the
        // first issue so the cause is obvious from the error message.
        const first = parsed.error.issues[0];
        // KI-225: schema drift is a client-side detection the backend can't
        // see. Log the issue path + message ONLY — never the raw payload
        // (`json`), which may contain file/cell data.
        log.warn(
          {
            event: 'schema_validation_failed',
            endpoint: pathname,
            issue: first?.path.join('.') || '<root>',
            err: first?.message,
          },
          'schema_validation_failed',
        );
        throw new Error(
          `Rockhopper API response failed schema check at ${path}: ` +
            `${first?.path.join('.') || '<root>'} — ${first?.message} ` +
            `(${parsed.error.issues.length} issue(s) total)`,
        );
      }
      return parsed.data;
    }
    return json as T;
  }

  // --- Users ---

  async getMe(): Promise<UserSummary> {
    return this.request<UserSummary>('/users/me');
  }

  // --- Microsoft Graph link (ENG-2198) ---

  /**
   * Ask the BACKEND to build the Microsoft consent URL.
   *
   * Note what this method cannot do: pass a URL, a redirect, a client id or a
   * scope list. The authorize URL is constructed server-side and the callback
   * re-pins the client id and redirect when it redeems the code. That is
   * deliberate — a URL this client could influence is a consent-phishing
   * lever, because the model driving an MCP session could be talked into
   * emitting a link that points the user's consent at an attacker's
   * application, behind a genuine Microsoft consent screen.
   */
  async beginMicrosoftConnect(): Promise<MicrosoftConnectHandoff> {
    return this.request<MicrosoftConnectHandoff>('/auth/microsoft/connect', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  }

  async getMicrosoftLink(): Promise<MicrosoftLinkStatus> {
    return this.request<MicrosoftLinkStatus>('/auth/microsoft/link');
  }

  // --- Google Drive link (ENG-6414) ---
  // Same shape as the Microsoft two above, and the same rule: the backend
  // builds the sign-in URL (`POST /auth/google/connect`, ENG-6411); this
  // client can send nothing that shapes it.

  async beginGoogleConnect(): Promise<AccountConnectHandoff> {
    return this.request<AccountConnectHandoff>('/auth/google/connect', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  }

  async getGoogleLink(): Promise<GoogleLinkStatus> {
    return this.request<GoogleLinkStatus>('/auth/google/link');
  }

  // --- Smartsheet link and discovery ---
  // The same rule as the other providers: the backend builds the consent URL,
  // and the only thing this client sends is the region.

  async beginSmartsheetConnect(): Promise<AccountConnectHandoff> {
    return this.request<AccountConnectHandoff>('/auth/smartsheet/connect', {
      method: 'POST',
      body: JSON.stringify({ region: SMARTSHEET_REGION }),
    });
  }

  async getSmartsheetLink(): Promise<SmartsheetLinkStatusResponse> {
    return this.request<SmartsheetLinkStatusResponse>('/auth/smartsheet/link');
  }

  /** The caller's own workspaces, folders and sheets, one level at a time. */
  async browseSmartsheet(
    parent: SmartsheetBrowseParent = {},
  ): Promise<SmartsheetBrowseListing> {
    const query = new URLSearchParams();
    if (parent.parentType) query.set('parentType', parent.parentType);
    if (parent.parentId) query.set('parentId', parent.parentId);
    const qs = query.toString();
    return this.request<SmartsheetBrowseListing>(
      `/smartsheet-drive/browse${qs ? `?${qs}` : ''}`,
    );
  }

  async searchSmartsheet(q: string): Promise<SmartsheetSearchListing> {
    const query = new URLSearchParams({ q });
    return this.request<SmartsheetSearchListing>(
      `/smartsheet-drive/search?${query.toString()}`,
    );
  }

  /**
   * One Smartsheet cell's history, addressed by its row and column anchors,
   * from the same route as a cell's (`cell` and `sheetName` are not sent: a
   * Smartsheet cell has no A1 address in the change record). The route takes
   * the file id this package already carries and resolves it itself, so no
   * extra lookup is needed.
   */
  async getSmartsheetCellHistory(
    fileMsId: string,
    rowAnchorId: string,
    columnAnchorId: string,
  ): Promise<SmartsheetCellHistory> {
    const query = new URLSearchParams({ rowAnchorId, columnAnchorId });
    return this.request<SmartsheetCellHistory>(
      `/file-versions/file/${fileMsId}/cell-history?${query.toString()}`,
    );
  }

  // --- Teams ---

  /**
   * ENG-2230 — `teamId` is either spelling: the version-7 uuid or the legacy
   * numeric internal id. Both are interpolated into the path unchanged and
   * both name the same row (backend #1717). Widened from `number`, so no
   * existing caller changes.
   */
  async getTeam(teamId: RockhopperId): Promise<Team> {
    return this.request<Team>(`/teams/${teamId}`);
  }

  // --- Enrolled Files ---

  async listEnrolledFiles(params?: {
    search?: string;
    matchIn?: 'name' | 'comments' | 'versions' | 'all';
  }): Promise<EnrolledFile[]> {
    const query = new URLSearchParams();
    if (params?.search) query.set('search', params.search);
    if (params?.matchIn) query.set('matchIn', params.matchIn);
    const qs = query.toString();
    return this.request<EnrolledFile[]>(
      `/enrolled-files${qs ? `?${qs}` : ''}`,
    );
  }

  async getEnrolledFile(fileMsId: string): Promise<EnrolledFile> {
    return this.request<EnrolledFile>(`/enrolled-files/${fileMsId}`);
  }

  // --- Sheet catalogue (ENG-4347) ---

  /**
   * The workbook's sheet names, for a Microsoft workbook or an `.xlsx` in
   * Google Drive.
   *
   * Keyed by the enrolled file's INTERNAL id, not its `platformId` — the route
   * resolves on `enrolledFile.internalId`
   * (`backend` `file-handler.controller.ts!resolveLiveFileVersion`), which is
   * why a caller holding only a `platformId` pays a `getEnrolledFile` hop
   * first. `get_unattributed_changes` already makes that call unconditionally
   * (ENG-5397, to route on file type), so only this read is marginal there.
   *
   * The LIVE variant deliberately: the caller is asking about the uncommitted
   * window, and a sheet added since the last saved version is a real sheet
   * whose changes they are entitled to. Reading the committed manifest would
   * refuse it.
   *
   * Schema-parsed because the route passes the parser's manifest through
   * opaquely, and a missing `sheets` must fail loudly rather than arrive as
   * `undefined` — see {@link WorkbookManifestSchema}.
   */
  async getWorkbookSheetNames(
    enrolledFileInternalId: number,
  ): Promise<string[]> {
    const manifest = await this.request(
      `/file-handler/by-enrolled-file/${encodeURIComponent(
        String(enrolledFileInternalId),
      )}/live/workbook-manifest`,
      undefined,
      WorkbookManifestSchema,
    );
    return manifest.sheets.map((sheet) => sheet.name);
  }

  /**
   * The tab names of a NATIVE Google Sheet, keyed by its Google file id —
   * which is the `platformId` this server already carries.
   *
   * A separate route from the manifest above because the two platforms answer
   * from different places: `google-drive.controller.ts!getSheetNames` reads the
   * Sheets API as the calling user, so the trim is Google's own and this server
   * applies none of its own.
   */
  async getGoogleSheetNames(platformId: string): Promise<string[]> {
    return this.request(
      `/google-drive/sheet-names/${encodeURIComponent(platformId)}`,
      undefined,
      GoogleSheetNamesSchema,
    );
  }

  // --- Drive discovery (ENG-2203 / plan 13) ---

  /**
   * `GET /drive-files/search` — the caller's OWN Microsoft drive, spreadsheets
   * only, each hit marked `enrolled | hidden | not_enrolled`.
   *
   * Delegated: the backend speaks to Microsoft AS this user, so the returned
   * set IS the permission trim and nothing outside it may be shown. There is
   * deliberately no client-side filtering here — not on extension, not on
   * host, not on name. ENG-2200 wrote a client-side host allow-list for the
   * enroll path and removed it again: the server's real rule was narrower than
   * the plausible guess, and a stale second copy inside a package customers
   * upgrade on their own schedule refuses files the server would have taken,
   * invisibly.
   *
   * Refusals a caller must tell apart, by `code` on {@link RockhopperApiError}:
   * `NO_DELEGATED_TOKEN` (403 — the user has to connect Microsoft) and
   * `DRIVE_SEARCH_UNAVAILABLE` (503 — Microsoft could not answer). The 503
   * arrives as `ChangeHistoryNotReadyError` and the 429 throttle as
   * {@link RockhopperRateLimitError}, from {@link request}'s classification.
   */
  async searchDriveFiles(params: {
    q?: string;
    scope?: DriveSearchScope;
    limit?: number;
    /** ENG-4958 — which storage to search. Omitted means Microsoft. */
    provider?: FileProvider;
  }): Promise<DriveSearchResponse> {
    const query = new URLSearchParams();
    if (params.q) query.set('q', params.q);
    if (params.scope) query.set('scope', params.scope);
    if (params.limit !== undefined) query.set('limit', String(params.limit));
    if (params.provider) query.set('provider', params.provider);
    return this.request<DriveSearchResponse>(
      `/drive-files/search?${query.toString()}`,
    );
  }

  /**
   * `GET /drive-files/inventory` — the caller's STORED drive inventory
   * (ENG-2788), which is how ENG-2785 answers "what could I add".
   *
   * NOT a search and not a crawl. The backend serves rows out of its own
   * tables and never waits on Microsoft, so the answer is possibly stale by
   * construction and says so in {@link DriveInventoryResponse.freshness}. A
   * refresh is kicked off beside the response and lands on a LATER call — so a
   * caller that gets an empty list from a user who has never refreshed should
   * say so rather than reporting "you have no files".
   *
   * `X-MS-Graph-Token` is deliberately NOT sent, and here it is not even a
   * limitation: this route reads no Microsoft credential of any kind. Each row
   * already RECORDS a delegated observation — Microsoft, answering that user's
   * own token, disclosed that file to them — so the entitlement was proven when
   * the row was written rather than at read time. That is why this package,
   * which holds no delegated assertion, can ask the question at all.
   *
   * Unlike {@link searchDriveFiles} there is no thrown refusal to classify: a
   * caller with no working Microsoft link gets a 200 with an empty list and the
   * reason in `freshness.lastFailureReason`. The refusal moved from the status
   * code into the body, so a reader that only checks for a thrown error will
   * report an unlinked account as an empty drive.
   *
   * ENG-4311 — that field carries the backend's SCREAMING_SNAKE
   * `GraphLinkFailure` value (`NO_DELEGATED_TOKEN`, `DELEGATED_TOKEN_REJECTED`,
   * `DELEGATED_TOKEN_UNREADABLE`, `CONSENT_REQUIRED`), never the lowercase
   * outcome name this sentence used to quote. `list_unenrolled_files` compared
   * the lowercase one, so its guard against exactly the failure described above
   * could not fire. Read it through `graphLinkFailureFrom`, never by hand.
   */
  async listDriveInventory(params?: {
    enrollment?: DriveInventoryEnrollment;
    limit?: number;
    /**
     * ENG-2814 — opaque cursor from a previous response's `nextCursor`. Never
     * constructed or parsed here. Its snapshot expires after 30 minutes, and
     * the backend then answers HTTP 410 with `SNAPSHOT_EXPIRED` — the caller
     * restarts from the first page rather than retrying the same token.
     */
    cursor?: string;
  }): Promise<DriveInventoryResponse> {
    const query = new URLSearchParams();
    if (params?.enrollment) query.set('enrollment', params.enrollment);
    if (params?.limit !== undefined) query.set('limit', String(params.limit));
    if (params?.cursor) query.set('cursor', params.cursor);
    const qs = query.toString();
    return this.request<DriveInventoryResponse>(
      `/drive-files/inventory${qs ? `?${qs}` : ''}`,
    );
  }

  // --- Enrollment (ENG-2200 / plan 13) ---
  //
  // ENG-4958 — the account type is READ OFF THE RESOLVED FILE, never
  // hardcoded. It was `'microsoft'` at all three write sites, so a Google file
  // that the backend was already willing to enroll could not be enrolled from
  // here by any route.


  /**
   * ENG-2195 — turn a pasted SharePoint / OneDrive link into a file identity
   * AND say whether this tenant already holds it.
   *
   * Read-only: nothing is created. It is called BEFORE any enroll so the tool
   * can tell `already_enrolled` from `hidden` from `not_enrolled` — the
   * discrimination ENG-1647 lacked, where a name-substring search matched a
   * different file and the assistant reported "already enrolled" about it.
   *
   * ENG-2578 — IT NOW NEEDS A LINKED MICROSOFT ACCOUNT, and no code change here
   * was needed to get one. The route used to resolve on a tenant-wide
   * application credential, which told any caller in the tenant a file's name
   * and whether Rockhopper held it, for files in sites they cannot open. It now
   * resolves on the caller's own delegated Graph token.
   *
   * `X-MS-Graph-Token` is deliberately NOT sent and cannot be, exactly as for
   * {@link createEnrolledFile}: this package holds no delegated Microsoft
   * assertion. The backend's second rung covers us — it mints a delegated token
   * from the grant `connect_microsoft` stored (ENG-2198). So a session WITH a
   * linked account resolves normally, and one without is refused
   * `ACCESS_UNPROVEN`, which `classifyEnrollmentFailure` already turns into
   * "run `connect_microsoft`". That is the intended outcome, not a gap.
   *
   * One thing it does NOT cover: the route is a POST, so the personal-access-
   * token verb floor demands a read-write token. A read-only token is refused
   * at the guard with a bare 403 and no `code`, before any of the above.
   */
  async resolveEnrollmentUrl(webUrl: string): Promise<ResolvedFileUrl> {
    return this.request<ResolvedFileUrl>('/enrolled-files/resolve-url', {
      method: 'POST',
      body: JSON.stringify({ webUrl }),
    });
  }

  /**
   * ENG-2541 — the same three states {@link resolveEnrollmentUrl} reports, for
   * a caller that already holds `(driveMsId, msId)` and has no URL to resolve.
   *
   * `POST /enrolled-files/info/bulk` is the only route that answers `hidden`
   * for an id: `GET /enrolled-files/:fileMsId` returns the row and leaves the
   * caller to infer visibility, and inferring it is exactly what produced
   * "already enrolled" about a file the user had deliberately removed.
   */
  async getEnrollmentInfo(
    ids: readonly string[],
    /**
     * ENG-4958 — which id space `ids` is in. The backend reads a Microsoft
     * list as `msId`s and a Google list as `platformId`s, so sending a Drive
     * id under `microsoft` matches no row and answers `not_enrolled` for a
     * file the tenant already tracks.
     */
    provider: Exclude<FileProvider, 'smartsheet'> = 'microsoft',
  ): Promise<EnrollmentInfo[]> {
    return this.request<EnrollmentInfo[]>('/enrolled-files/info/bulk', {
      method: 'POST',
      body: JSON.stringify({ ids: [...ids], accountType: provider }),
    });
  }

  /**
   * `POST /enrolled-files` — enroll ONE file, shared with nobody.
   *
   * ASYNC by design: the answer is `{enrollmentId, status:'queued'}`, never the
   * file. The backend writes the `enrolled_file` stub row SYNCHRONOUSLY before
   * it enqueues the job, so by the time this resolves the row exists and a
   * repeat `resolveEnrollmentUrl` already answers `enrolled` — which is what
   * makes a retry after a dropped stream safe rather than duplicating work.
   *
   * `X-MS-Graph-Token` is deliberately NOT sent and cannot be: this package
   * holds no delegated Microsoft assertion. The backend's SECOND rung is what
   * covers us — it mints a delegated token from the grant `connect_microsoft`
   * stored (ENG-2198) — so a session WITH a linked account enrols normally, and
   * one without is refused `ACCESS_UNPROVEN` (ENG-2196 / decision D4), which
   * `classifyEnrollmentFailure` turns into "run `connect_microsoft`". That
   * refusal is the intended outcome, not a gap.
   *
   * THIS BLOCK USED TO STATE ONLY THE SECOND HALF, and the omission hid a real
   * defect for a release (ENG-2818). Saying "a caller with no linked account is
   * refused" is true and says nothing about the caller who HAS one — and that
   * caller was refused too, with the same code, because the enrol route's
   * access check had only the header rung while {@link resolveEnrollmentUrl}'s
   * resolution had both. Two docblocks on the same page disagreed about the
   * same backend and the sibling one was right. A note about a credential path
   * has to say what happens on BOTH sides of it; naming only the refusal reads
   * as complete and is half a sentence.
   */
  async createEnrolledFile(file: EnrollmentTarget): Promise<QueuedEnrollment> {
    return this.request<QueuedEnrollment>('/enrolled-files', {
      method: 'POST',
      body: JSON.stringify(enrollmentBody(file)),
    });
  }

  /**
   * `POST /enrolled-files/batch` — enroll ONE file and fan it into the named
   * teammates' workspaces in the same call.
   *
   * The batch route rather than a second share call because sharing has to be
   * part of the same decision: an enroll that succeeded and a share that then
   * failed leaves the file visible to one person after the user asked for the
   * team, and there is no transaction to undo the first half.
   */
  async enrollFileSharedWith(
    file: EnrollmentTarget,
    shareWithUserMsIds: readonly string[],
  ): Promise<QueuedEnrollment> {
    return this.request<QueuedEnrollment>('/enrolled-files/batch', {
      method: 'POST',
      body: JSON.stringify({
        files: [enrollmentBody(file)],
        shareWithUserMsIds: [...shareWithUserMsIds],
      }),
    });
  }

  // --- File Versions ---

  async getFileVersions(fileMsId: string): Promise<FileVersion[]> {
    return this.request<FileVersion[]>(`/file-versions/file/${fileMsId}`);
  }

  async getFileVersion(versionInternalId: number): Promise<FileVersion> {
    return this.request<FileVersion>(
      `/file-versions/file/version/${versionInternalId}`,
    );
  }

  /**
   * Plan 02 ruling 5 — the completeness probe for every change-history
   * surface. `foldPending: true` means a commit-diff fold is queued, retrying
   * or running, i.e. the change-log window is mid-rewrite: incomplete.
   * Consumed by `assertChangeHistoryComplete`, never rendered to the user.
   */
  async getFoldStatus(fileMsId: string): Promise<FoldStatus> {
    return this.request<FoldStatus>(
      `/file-versions/file/${fileMsId}/fold-status`,
      undefined,
      FoldStatusSchema as unknown as ZodType<FoldStatus>,
    );
  }

  /**
   * KI-096: passes `?format=mcp` to opt into the backend's normalized
   * projection `{versionId, value, changedBy, changedAt}` (added by
   * backend PR #478). Default `format` (omitted) returns the raw CTE
   * row shape the frontend cell-history popover consumes — we never
   * call that path. Zod-parses the response so future drift between
   * backend and mcp-server contracts fails loudly.
   *
   * ENG-1638 (P3-2) remainder: the backend now routes this read through the
   * SAME ledger read-decision choke point as the webapp/add-in popovers
   * (cross-surface parity). An eligible file serves the WIDENED entries
   * (+ formula, provenance, actorKind, drivingHuman, formatted — including
   * live events with versionId 'uncommitted'); an older backend serves the
   * four-field projection. The schema accepts both.
   *
   * ENG-7243 — announces {@link CLIENT_CAPABILITIES_HEADER}, so a backend
   * whose ledger is still updating serves the rows it holds plus
   * `X-Ledger-Freshness` instead of the strict 503 it keeps for older
   * mcp-servers (backend ENG-7039). The body stays an array; the freshness
   * reaches the caller through `opts.onFreshness`.
   */
  async getCellHistory(
    fileMsId: string,
    sheetName: string,
    cellAddress: string,
    opts?: CellHistoryReadOptions,
  ): Promise<CellHistoryEntry[]> {
    const query = new URLSearchParams({
      cell: cellAddress,
      sheetName,
      format: 'mcp',
    });
    return this.request<CellHistoryEntry[]>(
      `/file-versions/file/${fileMsId}/cell-history?${query}`,
      { headers: { [CLIENT_CAPABILITIES_HEADER]: CLIENT_CAPABILITIES_VALUE } },
      CellHistoryEntryArraySchema as unknown as ZodType<CellHistoryEntry[]>,
      (headers) => {
        opts?.onFreshness?.(freshnessFromHeaders(headers));
        // ENG-8332 — the body is a bare array, so the flag is a header.
        opts?.onAiLinksAvailable?.(aiLinksAvailableFromHeaders(headers));
        // Same reason: a withheld-by-plan answer rides the header only.
        opts?.onAiAttribution?.(aiAttributionFromHeaders(headers));
      },
    );
  }

  /**
   * ENG-6433 — one paragraph's or shape's history, from the SAME route as a
   * cell's (backend ENG-6432 added the `anchorId` arm). No `cell` or
   * `sheetName`: the backend refuses a request carrying both address forms.
   */
  async getAnchorHistory(
    fileMsId: string,
    anchorId: string,
    opts?: CellHistoryReadOptions,
  ): Promise<DocumentAnchorHistory> {
    const query = new URLSearchParams({ anchorId, format: 'mcp' });
    return this.request<DocumentAnchorHistory>(
      `/file-versions/file/${fileMsId}/cell-history?${query}`,
      // ENG-7243 — same route, same announcement as the cell arm.
      { headers: { [CLIENT_CAPABILITIES_HEADER]: CLIENT_CAPABILITIES_VALUE } },
      DocumentAnchorHistorySchema as unknown as ZodType<DocumentAnchorHistory>,
      (headers) => opts?.onFreshness?.(freshnessFromHeaders(headers)),
    );
  }

  // --- File Chat (Comments) ---

  async getFileComments(fileMsId: string): Promise<FileChat[]> {
    return this.request<FileChat[]>(`/file-chat/${fileMsId}`);
  }

  async getComment(chatId: number): Promise<FileChat> {
    return this.request<FileChat>(`/file-chat/single/${chatId}`);
  }

  async createComment(body: {
    fileMsId: string;
    message: string;
    cellReference?: string;
    versionInternalId: number;
    /** ENG-6435 — omitted keys drop out of JSON.stringify, so a request
     * without an anchor is byte-identical to the one sent before. */
    anchor?: CommentAnchorInput;
  }): Promise<FileChat> {
    return this.request<FileChat>('/file-chat', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  async replyToComment(
    chatId: number,
    body: { message: string; versionInternalId: number },
  ): Promise<FileChat> {
    return this.request<FileChat>(`/file-chat/${chatId}/replies`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  /**
   * KI-096: zod-parses the response. Backend PR #478 fixed
   * `PATCH /file-chat/:chatId` to return the updated entity (was
   * UpdateResult) AND to persist `resolved` (was silently dropped).
   * The schema check pins both fixes — if either regresses, the parse
   * fails with a clear message instead of the formatter rendering
   * `Comment undefined marked as resolved.`
   */
  async resolveComment(chatId: number): Promise<FileChat> {
    return this.request<FileChat>(
      `/file-chat/${chatId}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ resolved: true }),
      },
      FileChatSchema as unknown as ZodType<FileChat>,
    );
  }

  // --- Reviews ---

  async getReviewsForVersion(
    versionId: number,
  ): Promise<ReviewRequest[]> {
    return this.request<ReviewRequest[]>(
      `/reviews/versions/${versionId}/requests`,
    );
  }

  async getReviewsForLatestVersion(
    fileMsId: string,
  ): Promise<ReviewRequest[]> {
    return this.request<ReviewRequest[]>(
      `/reviews/files/${fileMsId}/latest-version/requests`,
    );
  }

  async getReview(reviewId: number): Promise<ReviewRequest> {
    return this.request<ReviewRequest>(`/reviews/requests/${reviewId}`);
  }

  async getReviewActivities(
    reviewId: number,
  ): Promise<ReviewActivity[]> {
    return this.request<ReviewActivity[]>(
      `/reviews/requests/${reviewId}/activities`,
    );
  }

  /**
   * ENG-2230 — `reviewerIds` accepts either spelling of a user id (uuid or
   * legacy numeric internal id), mixed freely. Values are serialised
   * verbatim; the backend resolves both (`@AcceptsResourceId({ reviewerIds:
   * 'user' })` on `POST|PUT /reviews/requests`). `versionId` is a FILE
   * VERSION id and is NOT re-keyed — it stays numeric.
   */
  async createReviewRequest(body: {
    versionId: number;
    subject: string;
    description?: string;
    reviewerIds: RockhopperId[];
  }): Promise<ReviewRequest> {
    return this.request<ReviewRequest>('/reviews/requests', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  async approveReview(
    reviewId: number,
    body: { notes?: string },
  ): Promise<ReviewRequest> {
    return this.request<ReviewRequest>(
      `/reviews/requests/${reviewId}/approve`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    );
  }

  // --- Workbook changes: the ledger compare routes (ENG-6757) ---

  /**
   * The live window's per-sheet summary and sheet-level changes. Keyed by the
   * enrolled file's INTERNAL id, like {@link getWorkbookSheetNames}. Each call
   * mints a fresh `snapshotId` that {@link getCompareSheet} pages slice.
   */
  async getCompareSummary(enrolledFileInternalId: number): Promise<CompareSummary> {
    return this.request<CompareSummary>(
      `/file-handler/compare-summary/by-enrolled-file/${encodeURIComponent(
        String(enrolledFileInternalId),
      )}`,
      { headers: compareSurfaceHeaders(this.surface) },
    );
  }

  /**
   * One sheet's changes: up to 5,000 cells a page, and the sheet's row and
   * column bands on its first page. A snapshot the server no longer holds is
   * recomputed, never refused.
   */
  async getCompareSheet(
    enrolledFileInternalId: number,
    sheetIndex: number,
    snapshotId: string,
    cursor?: string,
  ): Promise<CompareSheetPage> {
    const query = new URLSearchParams({ snapshotId });
    if (cursor) query.set('cursor', cursor);
    return this.request<CompareSheetPage>(
      `/file-handler/compare-sheet/by-enrolled-file/${encodeURIComponent(
        String(enrolledFileInternalId),
      )}/${sheetIndex}?${query.toString()}`,
      { headers: compareSurfaceHeaders(this.surface) },
    );
  }

  // --- Document changes ---

  /**
   * ENG-5397 — paragraph (Word) and shape (PowerPoint) changes since the last
   * committed version.
   *
   * THIS CLIENT HAD NO CALL TO THIS LANE AT ALL, which is why every document
   * question reached the legacy SPREADSHEET routes and came back empty. Their
   * `unattributed_change` table requires a `sheetName` (ENG-6757 retired them)
   * and the sheet route also filtered `changeType = 'cell'`, so a `.docx` or
   * `.pptx` returned `[]` from them by construction — never because nothing
   * had changed.
   *
   * `GET /cell-change-events/document-changes` is the read that answers for a
   * document. No write capability is needed: the route carries no
   * `@RequiresPatCapability`, so a read-only token reaches it.
   *
   * The backend caps the page, reports `truncated`, and offers `nextCursor`
   * for the next page (ENG-5634). This client does not page on it yet, so the
   * tool SAYS the list was cut rather than implying it is whole.
   *
   * A SPREADSHEET GETS `rows: []` HERE, NOT A 404 — the backend serves the
   * empty envelope deliberately, because this read is simply not the one that
   * answers for a cell model. So the caller must route by change model rather
   * than calling both lanes and merging: an empty answer from the wrong lane is
   * exactly the defect this method exists to remove.
   */
  async getDocumentChanges(fileMsId: string): Promise<LinkCheckedDocumentChanges> {
    const path = `/cell-change-events/document-changes?fileMsId=${encodeURIComponent(
      fileMsId,
    )}`;
    return this.request<LinkCheckedDocumentChanges>(
      path,
      undefined,
      DocumentChangesResponseSchema as unknown as ZodType<LinkCheckedDocumentChanges>,
    );
  }

  // --- Version lifecycle ---

  async createVersion(body: {
    enrolledFileMsId: string;
    version: {
      majorVersion: number;
      minorVersion: number;
      patchVersion: number;
      description: string;
    };
  }): Promise<VersionWriteSubmission> {
    return this.request<VersionWriteSubmission>('/file-versions', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  async discardChanges(
    fileMsId: string,
    body: { description: string },
  ): Promise<VersionWriteSubmission> {
    return this.request<VersionWriteSubmission>(
      `/file-versions/file/discard-live/${fileMsId}`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    );
  }

  // --- Review lifecycle ---

  async cancelReview(reviewId: number): Promise<ReviewRequest> {
    return this.request<ReviewRequest>(`/reviews/requests/${reviewId}`, {
      method: 'PUT',
      body: JSON.stringify({ status: 'CANCELLED' }),
    });
  }

  // --- ERP record links (ENG-8441) ---
  // Keyed by the enrolled file's INTERNAL id, like `getCompareSummary`: the
  // backend's `EnrolledFileUserAccessGuard` reads `:enrolledFileId`.

  async listErpLinks(enrolledFileId: number): Promise<ErpPage<ErpLink>> {
    return this.request<ErpPage<ErpLink>>(
      `${erpLinksPath(enrolledFileId)}?limit=100`,
    );
  }

  async listErpLinkStatuses(
    enrolledFileId: number,
  ): Promise<ErpPage<ErpLinkStatus>> {
    return this.request<ErpPage<ErpLinkStatus>>(
      `${erpLinksPath(enrolledFileId)}/status?limit=100`,
    );
  }

  async createErpLink(
    enrolledFileId: number,
    body: CreateErpLinkBody,
  ): Promise<ErpLink> {
    return this.request<ErpLink>(erpLinksPath(enrolledFileId), {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  async removeErpLink(
    enrolledFileId: number,
    linkId: string,
  ): Promise<ErpLink> {
    const link = encodeURIComponent(linkId);
    return this.request<ErpLink>(
      `${erpLinksPath(enrolledFileId)}/links/${link}`,
      { method: 'DELETE' },
    );
  }

  // --- File metadata update ---

  /**
   * KI-096: zod-parses the response. Backend PR #478 fixed
   * `PATCH /enrolled-files/:fileMsId` to return the updated entity
   * (was UpdateResult typed as Promise<any>). The schema check pins
   * the entity contract — if it regresses, the parse fails with a
   * clear message instead of `rename_file` rendering
   * `File renamed to 'undefined' (id: undefined).`
   */
  async updateEnrolledFile(
    fileMsId: string,
    body: { name?: string },
  ): Promise<EnrolledFile> {
    return this.request<EnrolledFile>(
      `/enrolled-files/${fileMsId}`,
      {
        method: 'PATCH',
        body: JSON.stringify(body),
      },
      EnrolledFileSchema as unknown as ZodType<EnrolledFile>,
    );
  }
}

function erpLinksPath(enrolledFileId: number): string {
  const id = encodeURIComponent(String(enrolledFileId));
  return `/integrations/erp-links/files/${id}`;
}
