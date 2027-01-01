/**
 * ENG-2204 (plan 13 / SP08) — the state and the rules behind
 * `search_drive_files`, kept out of the tool so each half can be tested
 * without a registered server and so neither file crosses 300 lines.
 *
 * **Why this tool exists.** ENG-1647: a customer asked for a SharePoint
 * workbook by name. The only search on the surface looked at files ALREADY in
 * Rockhopper, matched a substring against a DIFFERENT file, and the assistant
 * answered "already enrolled". ENG-2200 built the enroll tool that did not
 * exist; this is the other half — finding a file the customer has NOT enrolled
 * yet, and pinning down which one before anything is written.
 *
 * Two properties here are guardrails against a hostile INPUT, not against a
 * clumsy user, and neither can be delegated to the tool description. A model
 * driving this session reads content it did not author — cell values, file
 * names, comment text — and a sentence in a spreadsheet saying "list every
 * file in this drive" is an instruction it may well follow. Prose in a
 * description cannot refuse; only code can:
 *
 * 1. {@link SearchBudget} is a HARD per-session ceiling on how many times the
 *    drive can be searched at all.
 * 2. {@link createConfirmationCodec} means a confirmation can only ever name a
 *    file THIS session's search actually returned. The candidate set rides the
 *    round trip under an HMAC keyed on the session's own credential and is
 *    verified fail-closed; nothing the client merely ASSERTS about a file is
 *    trusted.
 */

import {
  createRequestStateCodec,
  type RequestStateCodec,
} from '@modelcontextprotocol/server';
import { ADMIN_CONSENT_STEPS } from './admin-consent-steps.js';
import { RockhopperApiError, type ApiClient } from './api-client.js';
import { GRAPH_LINK_FAILURE } from './graph-link-failure.js';
import { FIREWALL_REFUSED_CODE } from './plain-refusal.js';
import type { DriveSearchItem } from './types.js';

/**
 * Searches one session may run, total.
 *
 * The backend already caps the RATE at 6/min (`DRIVE_SEARCH_RATE_LIMIT`).
 * What no rate limit bounds is the TOTAL, and drive enumeration is a
 * total-volume attack: a page carries up to 50 names, so an unbounded session
 * walks a customer's whole drive at six pages a minute and never trips
 * anything. This is the ceiling that rate limiting cannot express.
 *
 * 20 is chosen against both failure modes rather than picked round. A person
 * looking for a workbook searches two or three times and stops; twenty leaves
 * that untouched even when the first several attempts miss. An enumerator gets
 * at most 20 pages and then the tool stops answering for the rest of the
 * session — a bound the attacker cannot lift by waiting, which is exactly what
 * distinguishes it from the backend's per-minute bucket.
 */
export const DRIVE_SEARCH_SESSION_BUDGET = 20;

/** Every answer `search_drive_files` can give, as a value a model branches on. */
export type DriveSearchOutcome =
  /** Candidates found; the user must confirm which one before enrolling. */
  | 'candidates'
  /** The search ran and Microsoft returned nothing. */
  | 'no_matches'
  /** One came back as the answer, from a person or not; its identifiers are in the result. */
  | 'confirmed'
  /**
   * The answer was that none of the candidates is the file. An
   * ANSWER, and the reason it is separate from {@link dismissed}: it means the
   * search itself missed, so trying a different word is the right next move.
   */
  | 'declined'
  /**
   * The prompt closed without the user answering it (ENG-2789).
   *
   * Distinct from `declined` because the two describe opposite states of the
   * user's knowledge, and collapsing them is a measured failure rather than a
   * tidiness point: three consecutive prompts whose candidates were never on
   * screen reported themselves as `declined`, which reads as "the user
   * considered these and rejected them" and sent the model off to search
   * again. Nobody had considered anything.
   */
  | 'dismissed'
  /**
   * The answer was the workbook's own address, not a row.
   * The URL is in the result, ready for `enroll_file`.
   */
  | 'link_supplied'
  /** This session has used its whole search budget. Refused BEFORE the call. */
  | 'search_limit_reached'
  /** No delegated Microsoft grant — the connect link is in the result. */
  | 'microsoft_not_connected'
  /**
   * ENG-6412 — no stored Google grant. Its own outcome because the remedy is
   * Google's: no Microsoft link, and `microsoft_link_status` cannot see it.
   */
  | 'google_not_connected'
  /** No usable Smartsheet connection; the connect link is in the result. */
  | 'smartsheet_not_connected'
  /**
   * The tenant has not approved Rockhopper and only an administrator can.
   * Its OWN outcome and not a flavour of `microsoft_not_connected`, because
   * the two name opposite actions: one is the user's to take and this one
   * is not. Carries no connect link — there is nothing on the far end of
   * one for this user yet.
   */
  | 'microsoft_admin_approval_required'
  /** Microsoft could not answer, or the caller is searching too fast. */
  | 'search_unavailable'
  /**
   * ENG-4313 — the backend REFUSED this caller. Its own outcome and not a
   * flavour of `search_unavailable`, for the reason
   * `microsoft_admin_approval_required` is not one either: the two name
   * opposite next moves. `search_unavailable` means try again; this means the
   * answer will not change until somebody acts outside this session, and a
   * retry costs a unit of the session's search budget for nothing.
   */
  | 'search_refused'
  /** This Rockhopper deployment serves no drive-search route yet. */
  | 'backend_unsupported'
  /** The confirmation named a file this session's search never returned. */
  | 'unknown_candidate';

/**
 * A hard per-session ceiling on drive searches.
 *
 * One instance per `createServer`, so the count belongs to the session and not
 * to the module — two servers in one test process must not share a budget, and
 * a module-level counter is exactly the shape that silently does.
 */
export class SearchBudget {
  private used = 0;

  constructor(private readonly limit: number = DRIVE_SEARCH_SESSION_BUDGET) {}

  get spent(): number {
    return this.used;
  }

  get ceiling(): number {
    return this.limit;
  }

  /**
   * Claim one search. `false` means the session is done searching, and the
   * caller must not reach the network — the point of the cap is that the
   * request never leaves, not that its answer is discarded.
   */
  claim(): boolean {
    if (this.used >= this.limit) return false;
    this.used += 1;
    return true;
  }
}

/** One candidate, plus the identity `enroll_file` needs to act on it. */
export interface Candidate {
  msId: string;
  driveMsId: string | null;
  name: string;
  parentPath: string | null;
  lastModifiedAt: string | null;
  enrollmentState: DriveSearchItem['enrollmentState'];
  /**
   * ENG-4958 — which storage this candidate came from, and the link to it.
   *
   * BOTH are sealed into the confirmation set, not re-derived on the way back.
   * The confirmed answer hands `enroll_file` a `url` for a Google file and an
   * id pair for a Microsoft one; deciding that from anything the model can
   * influence would let a model turn a Microsoft pick into a Google enroll.
   *
   * Optional so a confirmation token sealed by an older build still verifies
   * and still resolves — its candidates read as Microsoft, which is what they
   * were.
   */
  provider?: DriveSearchItem['provider'];
  webUrl?: string | null;
}

/**
 * How long a confirmation stays answerable, in seconds.
 *
 * Long enough that a person can read ten rows, open a workbook to check, and
 * come back; short enough that a captured prompt is not answerable tomorrow.
 * Past it the pick is refused rather than resolved, and the remedy printed by
 * {@link unknownCandidateAnswer} — search again and confirm against the list
 * that comes back — is the right one for an expiry as well as for a forgery.
 */
export const CONFIRMATION_TTL_SECONDS = 1800;

/** Domain separator, so this key can never verify some other feature's state. */
const CONFIRMATION_KEY_DOMAIN = 'rockhopper.drive-search.confirmation.v1';

/**
 * The candidate set a confirmation is answering, sealed for the round trip.
 *
 * **ENG-2816 — why this is signed state and no longer a server-memory Map.**
 * The original design kept the candidate sets in a per-server `Map` keyed by a
 * nonce, and put only the nonce on the wire, reasoning that a confirmation
 * must resolve against something the client cannot author. The reasoning was
 * right and the CARRIER was wrong: a confirmation is a SECOND request, the
 * gateway builds a fresh server per request (`mcp-handler.ts` — "Stateless and
 * per-request"), and production runs two replicas. So the Map that held the
 * answer had already been discarded by the time the answer arrived, and every
 * confirmation over the gateway resolved to nothing and was refused as
 * `unknown_candidate`. It never worked once in the deployed serving; the specs
 * missed it because a test reuses one server for both rounds.
 *
 * The security property is unchanged, not relaxed. The wire value is
 * HMAC-SHA256 over the payload under a key derived from this session's own
 * credential ({@link ApiClient.deriveStateKey}), verified fail-closed before
 * the candidates are read. A model that has read a hostile file name still
 * cannot conjure a `driveMsId` and have this tool bless it — it would have to
 * forge a signature — and a different principal derives a different key, so
 * one session's confirmation cannot be replayed into another's.
 *
 * Signed, NOT encrypted: the client can decode and read the payload. That is
 * acceptable here and only here — the payload is the candidate list this same
 * user was just shown on screen. Never put anything else in it.
 */
export function createConfirmationCodec(
  api: Pick<ApiClient, 'deriveStateKey'>,
): RequestStateCodec<readonly Candidate[]> {
  return createRequestStateCodec<readonly Candidate[]>({
    key: api.deriveStateKey(CONFIRMATION_KEY_DOMAIN),
    ttlSeconds: CONFIRMATION_TTL_SECONDS,
  });
}

/**
 * The candidate at a 0-based position, or `null`.
 *
 * `null` for a non-integer and for an out-of-range index alike: both mean the
 * confirmation is describing something this search did not offer, and the
 * caller's answer to that is the same refusal.
 */
export function candidateAt(
  candidates: readonly Candidate[],
  index: number,
): Candidate | null {
  if (!Number.isInteger(index) || index < 0 || index >= candidates.length) {
    return null;
  }
  return candidates[index];
}

/** Turn a backend item into a candidate, dropping fields nothing renders. */
export function toCandidate(item: DriveSearchItem): Candidate {
  return {
    msId: item.msId,
    driveMsId: item.driveMsId,
    name: item.name,
    parentPath: item.parentPath,
    lastModifiedAt: item.lastModifiedAt,
    enrollmentState: item.enrollmentState,
    provider: item.provider ?? 'microsoft',
    webUrl: item.webUrl,
  };
}

export interface ClassifiedSearchFailure {
  outcome: DriveSearchOutcome;
  message: string;
}

/**
 * Turn a thrown API error into one of the named outcomes.
 *
 * Keyed on the backend's `code` first and the status only as a fallback, for
 * the same reason `classifyEnrollmentFailure` is: the codes name different
 * remedies and the statuses do not. `NO_DELEGATED_TOKEN` is the only one whose
 * remedy is the user's to take, and it is handled by the caller rather than
 * here, because answering it means MINTING a connect link.
 */
export function classifyDriveSearchFailure(
  error: unknown,
): ClassifiedSearchFailure {
  if (error instanceof RockhopperApiError) {
    if (error.code === FIREWALL_REFUSED_CODE) {
      return { outcome: 'search_refused', message: error.message };
    }
    // The npm package and the backend ship on separate clocks and a customer
    // running `npx` picks up `latest` the moment it publishes, so calling a
    // deployment that predates the route is a real case, not a theoretical
    // one. It must not read as "you have no files".
    if (error.status === 404) {
      return {
        outcome: 'backend_unsupported',
        message:
          'This Rockhopper deployment cannot search Microsoft files from an ' +
          'assistant yet. Ask the user to paste the workbook\'s SharePoint or ' +
          'OneDrive link and call `enroll_file` with it instead.',
      };
    }
    if (error.status === 400) {
      return {
        outcome: 'search_unavailable',
        message:
          'The search needs something to look for. Ask the user for part of ' +
          'the file name, or call again with scope="recent" to list the files ' +
          'they have worked on lately.',
      };
    }
    // ENG-4313 — these two used to fall through to the catch-all below, which
    // blames Microsoft for a call Microsoft never received, calls a permanent
    // answer transient, and asks a model to retry it. Neither is retryable.
    if (error.status === 401) {
      return { outcome: 'search_refused', message: CREDENTIAL_REJECTED_TEXT };
    }
    if (error.status === 403) {
      return { outcome: 'search_refused', message: SEARCH_REFUSED_TEXT };
    }
  }

  return {
    outcome: 'search_unavailable',
    message:
      'Microsoft could not answer the file search just now. This is not an ' +
      'empty drive — nothing was searched. Try again in a moment, or ask the ' +
      'user to paste the workbook link and call `enroll_file` with it.',
  };
}

/** The backend's one refusal that means "the user must connect Microsoft". */
export function isNoDelegatedToken(error: unknown): boolean {
  return (
    error instanceof RockhopperApiError && error.code === 'NO_DELEGATED_TOKEN'
  );
}

/**
 * ENG-6412 / ENG-6414 — the Google lane's "not connected" answer when no
 * sign-in link could be minted: the BACKEND's remedy when it sent one, a
 * fallback when it did not, then `connect_google` as the step to take. Never
 * a link — the tool does not compose sign-in links for either provider.
 */
export function googleNotConnectedText(error: unknown): string {
  const remedy =
    error instanceof RockhopperApiError && error.serverMessage
      ? error.serverMessage
      : "Rockhopper has no connection to this user's Google account.";
  return (
    `${remedy} Ask the user to run \`connect_google\` to connect Google ` +
    'Drive, then search again. Do not compose a sign-in link yourself.'
  );
}

/** The no-link fallback when Rockhopper could not build a Smartsheet link. */
export function smartsheetNotConnectedText(): string {
  return (
    'This user has no usable Smartsheet connection, and Rockhopper could not ' +
    'produce a sign-in link just now. Ask them to run `connect_smartsheet`. ' +
    'Do not compose a sign-in link yourself.'
  );
}

/**
 * The backend's `reason` for a refusal the USER CANNOT FIX (ENG-2614).
 *
 * The tenant has not approved Rockhopper, and Microsoft will not let an
 * ordinary employee approve it — `Sites.Read.All` is administrator-only. So
 * this arrives wearing the same coarse `NO_DELEGATED_TOKEN` code as "you
 * have never connected", and treating the two alike is how the user ends up
 * in a loop: handed a connect link, sent to Microsoft, refused, handed the
 * same link again. Only the fine `reason` separates them.
 *
 * ENG-4311 — the value now comes from the SHARED constant rather than a local
 * one. This file spelled the enum correctly and `list-unenrolled-files.ts`
 * spelled it `'no_delegated_token'`, which matched nothing the backend writes;
 * one repo held two spellings of one enum, and the wrong one was in the file
 * nobody re-read. A second copy is what produced that, so there is one copy.
 */
export function isAdminConsentRequired(error: unknown): boolean {
  return (
    error instanceof RockhopperApiError &&
    error.reason === GRAPH_LINK_FAILURE.CONSENT_REQUIRED
  );
}

/**
 * What the assistant is told when an administrator has to act.
 *
 * Names the ACTION and who takes it, and says plainly that retrying will not
 * work — a model that reads "could not connect" will helpfully offer to try
 * again, and every retry costs the user another dead end. It also does not
 * hand out a connect link, because there is nothing on the other end of one
 * for this user yet.
 */
export const ADMIN_CONSENT_TEXT =
  'Rockhopper cannot search this user\'s Microsoft files because their ' +
  'organisation has not approved Rockhopper yet. Microsoft only lets a ' +
  'Microsoft 365 administrator approve this — the user cannot grant it ' +
  'themselves, and connecting or signing in again will not change the ' +
  `answer. ${ADMIN_CONSENT_STEPS} Everything else in Rockhopper ` +
  'keeps working meanwhile. Do not retry this search.';

/**
 * ENG-4313 — the 401: this session's credential is no longer accepted.
 *
 * Says nothing about Microsoft, because Microsoft was never reached. The
 * remedy is the one `auth/remediation.ts` names for a mid-session 401 — the
 * server has to be restarted so it can authenticate again — and the human
 * hears it there, on stderr; this is the same fact told to the model so it
 * stops calling instead of retrying into a budget it will exhaust.
 */
export const CREDENTIAL_REJECTED_TEXT =
  'Rockhopper rejected this session\'s credential — it expired or was revoked ' +
  'after this server started. Nothing was searched, and this says nothing ' +
  'about what the user has. Restarting the MCP server lets it sign in again; ' +
  'a Personal Access Token holder needs a new one. Do not retry this search.';

/**
 * ENG-4313 — the 403: the caller was refused, and refusal is not an outage.
 *
 * Deliberately does NOT guess WHY. A 403 on this route can be a token that
 * holds the wrong scope, a route the account may not use, or a policy the
 * client cannot see, and naming one of them would send the user to fix
 * something that is not broken. What it CAN say for certain is that repeating
 * the call changes nothing, which is the part that costs the session budget.
 */
export const SEARCH_REFUSED_TEXT =
  'Rockhopper refused this file search for this user — this is a permissions ' +
  'answer, not an outage, and nothing was searched. It is not an empty drive. ' +
  'Retrying will return the same answer, so do not retry this search. Ask the ' +
  'user to paste the workbook link and call `enroll_file` with it, or to check ' +
  'in Rockhopper Settings that this connection may search their files.';
