/**
 * An identifier naming a `user`, `team` or `workspace` row — the three tables
 * ENG-1966 re-keyed onto time-ordered (version 7) uuids.
 *
 * Both spellings name the same row on the wire, and both are accepted by the
 * backend (`resource-identifier.ts` / `ResourceIdResolver`, backend #1717).
 * David decided on 2026-08-10 that the numeric form is accepted for **400
 * days** and dropped **on or after 2027-09-14** — a window set by token
 * lifetime (the JWT `sub` claim IS the numeric user id and personal access
 * tokens run to 365 days), not by how fast anything deploys.
 *
 * Prefer the uuid in new code. The numeric form stays typed here because this
 * package ships to customers over npm and we do not control when they upgrade:
 * narrowing it would break every caller written against a published version.
 */
export type RockhopperId = number | string;

export interface Team {
  /**
   * Version-7 uuid (ENG-1966). Optional only because a backend older than the
   * re-key does not serve it; it is the identifier to migrate onto.
   */
  id?: string;
  internalId: number;
  name: string;
  description: string | null;
  createdAt: string;
  updatedAt: string;
  teamMembers: TeamMember[];
}

export interface TeamMember {
  id: number;
  role: string;
  user: UserSummary;
  createdAt: string;
}

/**
 * ENG-2198 — the delegated Microsoft Graph grant, as the backend reports it.
 * Carries no token material by design: the refresh token lives encrypted in
 * the backend and is never served to any client, this package included.
 */
export interface MicrosoftLinkStatus {
  linked: boolean;
  msAccountLabel: string | null;
  msTenantId: string | null;
  grantedScopes: string[];
  linkedAt: string | null;
  lastUsedAt: string | null;
}

/** The server-constructed consent URL for the user to open. */
export interface MicrosoftConnectHandoff {
  authorizeUrl: string;
  expiresAt: string;
}

/** ENG-6414 — the same handoff, named for either provider. */
export type AccountConnectHandoff = MicrosoftConnectHandoff;

/**
 * ENG-6414 — `GET /auth/google/link`. `linked` means a grant is ON FILE; the
 * backend returns no token material and no scope list.
 */
export interface GoogleLinkStatus {
  linked: boolean;
  googleAccountLabel: string | null;
}

/**
 * ENG-2541 — THREE states, never a boolean.
 *
 * `hidden` is a file this tenant enrolled and then deliberately removed from
 * its file lists; the row and everything hanging off it (versions, comments,
 * history) survives. A caller that cannot tell `hidden` from `not_enrolled`
 * offers the wrong action, and a caller that cannot tell it from `enrolled`
 * silently undoes a removal somebody meant.
 */
export type EnrollmentState = 'enrolled' | 'hidden' | 'not_enrolled';

/** ENG-2195 — `POST /enrolled-files/resolve-url`'s answer. */
export interface ResolvedFileUrl {
  /**
   * The provider's OWN file id — a Graph driveItem id for Microsoft, a Drive
   * file id for Google. Read {@link ResolvedFileUrl.provider} before deciding
   * which field to send it back as.
   */
  msId: string;
  /** The Graph drive id containing the item. `null` for a Google file. */
  driveMsId: string | null;
  /** The file name as the provider holds it. */
  name: string;
  /** The SharePoint listItemUniqueId — stable across rename and move. */
  listItemUniqueId: string | null;
  /** The canonical link the provider holds. */
  webUrl: string | null;
  /**
   * ENG-4958 — which storage the link named.
   *
   * OPTIONAL, and not because it is decorative: this package publishes to npm
   * on its own clock and a customer's `npx` picks up `latest` immediately, so
   * a backend older than the Google lane is a live case. Absent means the
   * backend said nothing, and the caller falls back to `microsoft` — which is
   * what every such backend resolves. Same polarity as `serverOutcome`.
   */
  provider?: FileProvider;
  enrollmentState: EnrollmentState;
}

/** Which storage a file lives in. */
export type FileProvider = 'microsoft' | 'google' | 'smartsheet';

/**
 * ENG-4958 — one file to enroll, in whichever id space its provider uses.
 *
 * ONE SHAPE FOR BOTH PROVIDERS, because the two backend bodies differ in more
 * than a flag: Microsoft sends `(driveMsId, msId)` and Google sends
 * `platformId` — a Google row's `msId` is MINTED server-side, so sending a
 * Drive id as `msId` writes a row nothing can find again.
 */
export interface EnrollmentTarget {
  provider: FileProvider;
  /** Graph driveItem id for Microsoft; Drive file id for Google. */
  fileId: string;
  /** Microsoft only. Absent for Google, which has no drive-id concept. */
  driveMsId?: string | null;
  name: string;
}

/**
 * ENG-2541 — `POST /enrolled-files/info/bulk`, one entry per requested id, in
 * the order they were sent.
 *
 * The identity fields are WITHHELD (absent) for a `hidden` file and for a
 * half-written enrolment stub, deliberately: holding them is the caller's
 * licence to treat the row as a live enrolment, and neither of those is one.
 */
export interface EnrollmentInfo {
  isEnrolled: boolean;
  enrollmentState: EnrollmentState;
  isInUserWorkspace: boolean;
  enrolledFileMsId?: string;
  driveMsId?: string;
  internalId?: number;
  name?: string;
}

/**
 * ENG-2203 — one hit from `GET /drive-files/search`.
 *
 * These are files Microsoft returned for THIS user's delegated token, so the
 * set is already permission-trimmed: nothing here needs a second access check
 * and nothing outside it may be offered to the user.
 */
export interface DriveSearchItem {
  /**
   * The provider's OWN file id — a Graph driveItem id for Microsoft, a Drive
   * file id for Google.
   */
  msId: string;
  /**
   * `null` when Graph withheld the containing drive on this hit, and ALWAYS
   * null for a Google hit — Drive has no drive-id concept.
   */
  driveMsId: string | null;
  /**
   * ENG-4958 — which storage this hit came from. Optional for the same reason
   * {@link ResolvedFileUrl.provider} is; absent falls back to `microsoft`.
   */
  provider?: FileProvider;
  name: string;
  webUrl: string | null;
  lastModifiedAt: string | null;
  size: number | null;
  /**
   * Containing folder from the tenant drive crawl. `null` when the crawl has
   * not reached this file — normal, and never a reason to hide it.
   */
  parentPath: string | null;
  /**
   * Three states, never a boolean: `hidden` is a file Rockhopper still tracks
   * but the user deliberately removed, and collapsing it into `enrolled`
   * offers a next step that leads nowhere.
   */
  enrollmentState: EnrollmentState;
}

/** Which discovery question was asked, echoed back with the answer. */
export type DriveSearchScope = 'search' | 'recent';

/** `GET /drive-files/search`'s answer. */
export interface DriveSearchResponse {
  scope: DriveSearchScope;
  items: DriveSearchItem[];
}

/**
 * ENG-2788 — one row of `GET /drive-files/inventory`.
 *
 * A row EXISTS because Microsoft, answering this user's own delegated token,
 * disclosed that file to them. It is a stored entitlement, not a cached
 * directory listing, and that distinction is the whole reason this endpoint may
 * return names in bulk at all.
 */
export interface DriveInventoryItem {
  /** The provider's own file id — a Graph driveItem id or a Drive file id. */
  msId: string;
  /** The Graph drive id; `null` for a Google row, which has none (ENG-6409). */
  driveMsId: string | null;
  /**
   * ENG-6410 — which provider disclosed the file. Optional because a backend
   * that predates the Google lane sends none, and it only ever held Microsoft
   * rows, so absent means Microsoft there and nowhere else.
   */
  provider?: FileProvider;
  name: string;
  webUrl: string | null;
  /** Containing folder, when the observation carried one. */
  parentPath: string | null;
  lastModifiedAt: string | null;
  size: number | null;
  /**
   * Three states, never a boolean. `hidden` is a file Rockhopper still holds
   * that the user deliberately removed — it is offerable again, and calling it
   * `not_enrolled` loses the fact that its history is still there.
   */
  enrollmentState: EnrollmentState;
  /** When this user's own credential last confirmed they can see the file. */
  entitlementObservedAt: string;
}

/**
 * ENG-2788 — how old the answer is, stated rather than implied.
 *
 * The endpoint serves stored rows and never blocks on Microsoft, so every
 * answer is possibly stale BY CONSTRUCTION. These fields are what stop a
 * surface presenting it as live, and `lastFailureReason` is what separates "you
 * have no un-enrolled files" from "we have never managed to look".
 */
export interface DriveInventoryFreshness {
  /** `null` when no refresh has ever succeeded for this user. */
  asOf: string | null;
  stale: boolean;
  refreshing: boolean;
  lastFailureAt: string | null;
  /** Coarse reason code. Never a Microsoft error body — those quote names. */
  lastFailureReason: string | null;
  consecutiveFailures: number;
  /**
   * ENG-4283 — why this inventory does not serve this account AT ALL, or
   * `null`/absent when it does.
   *
   * NOT a failure. `lastFailureReason` means a refresh ran and something went
   * wrong, which a retry or a reconnect can change. This means no refresh will
   * ever run, because the lane reads Microsoft Graph and the account has no
   * Microsoft tenant to read. Every other field is then null-or-zero forever,
   * which is byte-for-byte what a genuine first run looks like — so this field
   * is the only thing that separates them, and the client may not infer it.
   *
   * Optional because this package ships to customers over npm on its own
   * clock: a `npx` user picks up `latest` against whatever backend their tenant
   * runs, so a deployment that predates the field is a real case. Absent means
   * "this backend does not answer the question", which keeps the old handling
   * rather than guessing at it.
   *
   * Typed as a bare string, not a union, because a value added on the server is
   * invisible here until someone edits this line. Readers match the codes they
   * know EXACTLY and fall through on anything else — see
   * `list-unenrolled-files.ts`.
   */
  inapplicableReason?: string | null;
  /**
   * ENG-6410 — each provider lane on its own (ENG-6409). The top-level fields
   * above describe only the lanes that SERVE the caller, combined. Absent on a
   * backend that predates the Google lane, which served Microsoft alone.
   */
  providers?: DriveInventoryLaneFreshness[];
}

/** One provider lane's freshness, as `freshness.providers` reports it. */
export interface DriveInventoryLaneFreshness
  extends Omit<DriveInventoryFreshness, 'providers'> {
  provider: FileProvider;
}

/** Which slice of the inventory was asked for. */
export type DriveInventoryEnrollment = 'all' | 'enrolled' | 'not_enrolled';

/** `GET /drive-files/inventory`'s answer. */
export interface DriveInventoryResponse {
  items: DriveInventoryItem[];
  /**
   * ENG-2814 — opaque cursor for the next page, `null` when the list is
   * finished.
   *
   * A SHORT PAGE WITH A NON-NULL CURSOR IS NOT THE END OF THE LIST, and on this
   * route that distinction is the whole feature. The backend's enrollment
   * filter runs after the database cuts a chunk, and one request only reads so
   * many rows, so `items` can be empty while more remain. Only `null` says the
   * walk is over. A 30-minute snapshot, `SNAPSHOT_EXPIRED` on an older
   * cursor.
   */
  nextCursor: string | null;
  snapshotId: string;
  snapshotCreatedAt: string;
  freshness: DriveInventoryFreshness;
}

/**
 * ENG-2536 — what the enrolment DID, mirrored from the backend's
 * `EnrollmentOutcome` rather than imported: this package ships to customers
 * over npm and cannot depend on the backend tree.
 *
 * The mirror is the whole risk. A value added on the server is invisible here
 * until someone edits this line, and until then it arrives as a string this
 * union says cannot exist. That is survivable ONLY because every read of it is
 * an exhaustive switch with a `never` arm — see `describeServerOutcome` — so
 * the moment this union grows a member, every reader fails to compile instead
 * of dropping the new value into an `else`. That is ENG-2580's defect, and the
 * `never` arm is the only defence available without a shared package.
 */
export type ServerEnrollmentOutcome =
  | 'enrolled'
  | 'restored'
  | 'already_enrolled';

/** One file's outcome on an enroll response. */
export interface QueuedEnrollmentFile {
  msId?: string; // ENG-9660: absent for a new Google file (the body sends none)
  platformId: string;
  outcome: ServerEnrollmentOutcome;
}

/**
 * What every enroll route answers. Enrollment is ASYNC — the file is not
 * present when this returns, only accepted, so nothing may claim otherwise.
 *
 * ENG-2536 — except for `already_enrolled`, which is the one answer that is
 * NOT a promise about the future: it means nothing was written and no worker
 * pass will change the file.
 *
 * Optional because the package and the backend ship on separate clocks. A
 * customer running `npx` picks up `latest` the moment it publishes, so calling
 * a backend that predates this field is a real case; readers fall back to what
 * the pre-write lookup said.
 */
export interface QueuedEnrollment {
  enrollmentId: string;
  status: 'queued';
  files?: QueuedEnrollmentFile[];
}

export interface UserSummary {
  /**
   * Version-7 uuid (ENG-1966) — the spelling to pass as a reviewer id.
   * Optional only because a backend older than the re-key does not serve it.
   */
  id?: string;
  internalId: number;
  firstName: string | null;
  lastName: string | null;
  email: string;
  username: string | null;
  /**
   * ENG-1756: platform identity of the user — msId (Microsoft) / googleId
   * (Google). `/users/me` serializes both; the CLI uses whichever is set as
   * the `X-Driving-Human` value on agent writes (decision 15).
   */
  msId?: string | null;
  googleId?: string | null;
  /**
   * ENG-2205 — the presenting token's own scope, served on `/users/me` and
   * ONLY when the caller authenticated with a Personal Access Token. The
   * token value itself is never returned.
   *
   * Known values are `'read-only'` and `'read-write'`, but the column is a
   * `varchar(20)` and the vocabulary is about to widen (ENG-2211), so this is
   * typed as a bare string: whatever decides what a scope may do must treat an
   * unknown value as granting nothing. Absent against a backend older than
   * ENG-2205, which is also "grants nothing".
   */
  patScope?: string;
  /**
   * ENG-2205 — the write families the token holds, e.g. `comments:write`.
   * Derived from `patScope` today; ENG-2211 makes it the source of truth.
   */
  patScopes?: string[];
  /** ENG-2205 — ISO-8601 expiry of the presenting token, or null if it never expires. */
  patExpiresAt?: string | null;
  /**
   * ENG-2200 — the caller's team memberships. `/users/me` serves these
   * because `User.teamMembers` and `TeamMember.team` are both `eager: true`
   * on the backend entities; no relation has to be requested.
   *
   * Optional because nothing else in this package reads it and a user may
   * belong to no team at all — which is a real state `enroll_file` has to
   * report rather than silently treat as an empty team.
   */
  teamMembers?: TeamMembership[];
}

/** One row of {@link UserSummary.teamMembers} — the team, not its roster. */
export interface TeamMembership {
  /**
   * ENG-3410 (plan 30, SP07, R3) — the ONE membership that answers "my team".
   *
   * A SIBLING OF `team`, NOT A FIELD INSIDE IT, and the distinction is the whole
   * reason this comment exists. The backend serialises `isPrimary` on the
   * MEMBERSHIP row (`backend/src/resources/teams/entities/team-member.entity.ts`),
   * so declaring it inside the nested object below type-checks perfectly,
   * `m.team?.isPrimary` is `undefined` for every user, the selection in
   * `resolveTeamShareTargets` falls through to nobody, and `TeamUnresolvedError`
   * is thrown at every caller. This package ships to customers over npm, so that
   * mistake reaches installed machines on its own publish cadence.
   *
   * Optional because a backend older than SP05 does not serve it. Read it
   * through the primary-then-first fallback in `enrollment.ts`, never bare.
   */
  isPrimary?: boolean;
  team?: {
    /** Version-7 uuid (ENG-1966). Absent on a backend older than the re-key. */
    id?: string;
    internalId?: number;
    name?: string;
  } | null;
}

export interface Workspace {
  /** Version-7 uuid (ENG-1966). Optional: older backends do not serve it. */
  id?: string;
  internalId: number;
  workspaceDescription: string | null;
  enrolledFiles: EnrolledFile[];
}

export interface EnrolledFile {
  internalId: number;
  platformId: string;
  fileType: string;
  driveMsId: string;
  name: string;
  hasUncommittedChanges: boolean | null;
  /**
   * The in-flight version-write marker: present while a create-version or
   * discard runs, cleared when it completes, left `failed` when it fails.
   * Optional: absent and null both mean no write is in flight.
   */
  pendingWrite?: PendingWriteMarker | null;
  /**
   * The last COMPLETED version write, stored by the same update that clears
   * `pendingWrite`. Optional: older backends do not serve it.
   */
  lastWrite?: LastWrite | null;
}

/** One item a completed write could not change, and the provider's reason. */
export interface WriteRefusedKey {
  /** The item's change key, e.g. `smartsheet:cell:<rowId>:<columnId>`. */
  key: string;
  /** e.g. 'locked', 'scopes_insufficient', 'read_only', 'row_gone'. */
  reason: string;
}

/**
 * The backend's `lastWrite`. `jobId` + `startedAt` are the cleared marker's
 * own, so they tell this write from a later one. `refusedKeys`: `[]` none
 * refused, `null` not reported.
 */
export interface LastWrite {
  op: string;
  jobId: string;
  startedAt: string;
  completedAt: string;
  refusedKeys: WriteRefusedKey[] | null;
}

/** The backend's `PendingWrite` marker, the fields this client reads. */
export interface PendingWriteMarker {
  op: string;
  jobId: string;
  /** 'processing' | 'retrying' | 'waiting' | 'cancelling' | 'failed'. */
  status: string;
  startedAt: string;
  /** Why it failed, or what a waiting write is waiting out. */
  reason?: string | null;
  error?: string | null;
}

/**
 * What `POST /file-versions` and `POST /file-versions/file/discard-live/:id`
 * answer: the queued write, or an explicit no-op with the backend's sentence.
 */
export type VersionWriteSubmission =
  | { status: 'queued'; jobId: string; pendingWrite: PendingWriteMarker }
  | { noOp: true; reason: string; message: string };

export interface FileVersion {
  internalId: number;
  majorVersion: number;
  minorVersion: number;
  patchVersion: number;
  description: string | null;
  createdAt: string;
  wasDiscarded: boolean;
  wasReverted: boolean;
  byUserPlatformId: string | null;
  byUserPlatformType: string | null;
  /**
   * ENG-2603 — the author's resolved display name.
   *
   * Optional because it is additive: a backend older than the change that
   * added it simply omits the field, and the renderer falls back to
   * `byUserPlatformId` exactly as before. Absent means "not resolved",
   * never "nobody" — the placeholder is this client's decision.
   */
  byUserName?: string | null;
}

/** A picture on a comment, as backend `CommentPictureView` describes it. */
export interface CommentPicture {
  id: string;
  contentType: string;
  width: number;
  height: number;
}

export interface FileChat {
  internalId: number;
  /** Empty when the comment is only pictures. */
  message: string;
  /** Absent from a backend that does not know pictures. */
  pictures?: CommentPicture[];
  source: string;
  cellReference: string | null;
  resolved: boolean;
  authorName: string | null;
  authorEmail: string | null;
  createdAt: string;
  updatedAt: string;
  editedOn: string | null;
  replies?: FileChat[];
  byUser?: UserSummary | null;
  /**
   * ENG-6435 — where a paragraph, slide or shape comment is pinned. Absent on
   * spreadsheet comments, which keep `cellReference`. Mirrors backend
   * `get-file-chat.dto.ts!ResolvedCommentAnchorDto`.
   */
  anchor?: ResolvedCommentAnchor | null;
}

/** ENG-6435 — backend `ResolvedCommentAnchorDto`, as GET /file-chat returns it. */
export interface ResolvedCommentAnchor {
  anchorStableId: string;
  locationKind: string | null;
  anchorKind: string;
  providerAnchorId: string | null;
  containerStableId: string | null;
  subLocator: Record<string, unknown> | null;
  observedVersionInternalId: number | null;
  presentInLatestCommitted: boolean | null;
  latestCommittedVersionId: number | null;
}

/**
 * ENG-6435 — backend `comment-anchor.dto.ts!CommentAnchorDto`, the anchor a
 * client sends on POST /file-chat. Same field set the web app's
 * `CommentOnParagraphButton` sends.
 */
export interface CommentAnchorInput {
  anchorKind: string;
  providerAnchorId: string;
  observedVersionInternalId?: number;
}

export interface ReviewRequest {
  internalId: number;
  id: number;
  subject: string;
  description: string | null;
  status: string;
  createdAt: string;
  updatedAt: string;
  requester?: UserSummary;
  reviewRecords?: ReviewRecord[];
  /** Only on the answer for one review. */
  comments?: FileChat[];
}

export interface ReviewRecord {
  id: number;
  status: string;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  reviewer?: UserSummary;
}

/**
 * ENG-8331 — one AI prompt the backend linked to a change: the assistant, the
 * evidence that made the link, and the prompt's id. Served on every change
 * row; `[]` when none, and on an older backend that omits the field.
 */
export interface AiLink {
  vendor: string;
  evidenceKind: string;
  promptId: string;
}

/** ENG-6757 — one change since the last saved version, from the ledger
 * compare routes (`ledger-changes.ts`, which says what is not carried). */
export interface UnattributedChange {
  changeType: string;
  /**
   * ENG-6608 — the server's facet classification of a cell edit (`value`,
   * `format`, `formula`, `formula_recalc`, `value_and_format`); the row's word
   * comes from it. Null on a structural row, and on a cell whose lane did not
   * classify it; then the row prints no word rather than guessing one.
   */
  editType?: string | null;
  sheetName: string;
  /** `sheet_rename` only: the name the sheet carried before. */
  fromSheetName: string | null;
  /** The cell or band address; `''` on a sheet-level change, as before. */
  cellAddress: string;
  oldValue: unknown;
  newValue: unknown;
  byUserPlatformId: string | null;
  byUserPlatformType: string | null;
  /**
   * ENG-2603 — the author's resolved display name, null when the server
   * resolved none. The renderer then falls back to `byUserPlatformId`; the
   * placeholder is this client's decision.
   */
  byUserName?: string | null;
  /** What that account is: `saved` or `last_saver`; absent when not served. */
  accountBasis?: string | null;
  /** `done` when an editor is named, `unresolved` when none is (2026-10-06). */
  processingStatus: string | null;
  /** The ladder rung that named, or declined to name, the editor. */
  attributionConfidence: string | null;
  /** When Rockhopper first saw the change; null where the route serves no such clock. */
  createdAt: string | null;
  /** ENG-8331 — the AI prompts linked to this change; `[]` when none. */
  aiLinks: AiLink[];
}

/** One page of a workbook's changes (`ledger-changes.ts!readLedgerPage`):
 * `totalCount` counts rows from this page on; `nextCursor` null on the last. */
export interface PaginatedUnattributedResponse {
  changes: UnattributedChange[];
  nextCursor: string | null;
  totalCount: number;
  snapshotId: string;
  /** ENG-8332 — false when the summary or any page read could not check AI links. */
  aiLinksAvailable: boolean;
}

/** ENG-11702 — a place in a document, each number counted from 1; backend `LineCharPointDto`. */
export interface LineCharPoint {
  line: number;
  char: number;
  page?: number | null;
  pageLine?: number | null;
}

/** `end` is the place just after the last character. */
export interface LineCharSpan {
  start: LineCharPoint;
  end: LineCharPoint;
}

/**
 * Where a change is: `from` in the earlier version (absent on an added
 * paragraph), `to` in the later one (absent on a removed one).
 */
export interface LineCharAddress {
  from?: LineCharSpan;
  to?: LineCharSpan;
}

/**
 * ENG-5397 — one paragraph (Word) or shape (PowerPoint) change, mirroring the
 * backend's `DocumentChangeRowDto`
 * (`backend/src/resources/cell-change-events/dto/document-changes-query.dto.ts`).
 *
 * Mirrored rather than imported for the reason every type in this file is: the
 * package ships to customers over npm and cannot depend on the backend tree.
 * Only the fields this client RENDERS are typed; the rest of the row is carried
 * through by the schema's passthrough and ignored.
 */
export interface DocumentChangeRow {
  /** The ledger event id — a stable key for the CHANGE. */
  eventId: string;
  /** `block` for a Word paragraph, `shape` for a PowerPoint shape. */
  kind: string;
  /**
   * The containing slide's OPAQUE provider id, on a shape row. Null for a
   * paragraph, which has no container.
   *
   * NOT A SLIDE NUMBER, and it must never be rendered as one: it is stable
   * across a deck edit and carries no position. The backend's own contract says
   * so, because `containerOrdinal` is null on every row either lane writes.
   */
  containerProviderId: string | null;
  /**
   * The unit's OWN provider id — `w14:paraId` for a paragraph, the
   * slide-namespaced shape id for a shape. Written on every row. This is the
   * identity a caller follows across reads: `eventId` keys the CHANGE, this
   * keys the THING that changed.
   */
  anchorProviderId: string | null;
  /** A human label for the unit where one is persisted — a shape name. */
  anchorLabel: string | null;
  /** The ledger's own event type: `block_edit`, `shape_insert`, and so on. */
  changeKind: string;
  /** The editor to PRESENT — null where the evidence is not an authorship claim. */
  editorPlatformId: string | null;
  occurredAt: string | null;
  firstObservedAt: string;
  /**
   * The text before and after. BOTH SIDES ARE STORED — David ruled it on
   * 2026-09-09 (*"update word (all text types) and powerpoint to store the
   * values in the ledger"*) and ENG-4511 shipped it, so a row carries the words
   * and not merely the fact that something moved.
   */
  fromValue: { v?: unknown; f?: unknown } | null;
  toValue: { v?: unknown; f?: unknown } | null;
  /** True when THIS ROW's text was capped; the list's own cap is on the envelope. */
  truncated: boolean;
  /** ENG-11702 — the change's line and character; absent while they are not known. */
  lineCharAddress?: LineCharAddress;
  /** ENG-8331 — the AI prompts linked to this change; the schema defaults it to `[]`. */
  aiLinks?: AiLink[];
  /** ENG-8332 — the editor's display name; printed in place of the id when set. */
  editorName?: string | null;
  /** What that account is, as on {@link UnattributedChange}. */
  accountBasis?: string | null;
}

/**
 * `GET /cell-change-events/document-changes?fileMsId=…` — the document change
 * lane, the read this client had no call for at all before ENG-5397.
 */
export interface DocumentChangesResponse {
  rows: DocumentChangeRow[];
  /** True when more servable rows exist than one page returns; see `nextCursor`. */
  truncated: boolean;
  /**
   * Why the window was WITHHELD, or null when it was served.
   *
   * NON-NULL MEANS `rows` IS EMPTY BY REFUSAL, NOT BY ABSENCE, and the two must
   * render differently — the backend's own DTO says a client MUST do this, and
   * rendering a withheld window as "nothing changed" is the plausible zero this
   * whole read exists to avoid.
   */
  declineReason: string | null;
  /** The window's opening boundary — the last committed version's creation time. */
  windowStart: string;
  /**
   * ENG-5634 (backend) — opaque cursor for the next page, passed back as
   * `cursor` with the same filters. Non-null exactly when `truncated` is true;
   * null on the last page and on a withheld window. The tool does not page on
   * it yet (ENG-6058 only declares it). A backend predating ENG-5634 omits it,
   * which is why `DocumentChangesResponseSchema` does not require it.
   */
  nextCursor: string | null;
}

/**
 * ENG-6433 — the history of ONE paragraph or shape, mirroring the backend's
 * `DocumentAnchorHistoryResponse` (ENG-6432). Rows are the change log's own
 * rows, so the list renderer is shared; `boundVersionId` is null while a row
 * is still uncommitted.
 */
export interface DocumentAnchorHistory {
  documentType: string;
  anchorId: string;
  /**
   * Which capture lane's key space the anchor lives in. A PowerPoint shape has
   * one anchor per lane with no mapping between them, so a deck answer covers
   * ONE lane (`task_pane` or `file_bytes`); a paragraph answer covers `both`.
   */
  anchorLane: 'task_pane' | 'file_bytes' | 'both';
  /** `positional`: matched by position, so the history is of a SLOT. */
  anchorIdentity: 'lineage' | 'provider_id' | 'positional' | null;
  history: Array<DocumentChangeRow & { boundVersionId: number | null }>;
  truncated: boolean;
  /** ENG-7243 — the freshness answer in body form, when the backend sends it. */
  ledgerFreshness?: { state: 'current' | 'updating' };
  /** ENG-8763 — false when the AI links could not be checked; schema defaults it to true. */
  aiLinksAvailable?: boolean;
}

/**
 * KI-096: matches the backend's `?format=mcp` projection on cell-history
 * (`GET /file-versions/file/:fileMsId/cell-history?format=mcp`, added by
 * backend PR #478). `versionId` is a semver string (`"v<major>.<minor>.<patch>"`),
 * NOT a numeric internal id — was previously typed `number` which was
 * one root cause of the audit's `Version undefined` symptom.
 */
export interface CellHistoryEntry {
  versionId: string;
  value: unknown;
  changedBy: string | null;
  /** ENG-8331 — the actor's display name; preferred over `changedBy` when set. */
  changedByName?: string | null;
  /** What that account is, as on {@link UnattributedChange}. */
  accountBasis?: string | null;
  changedAt: string;
  /** ENG-8331 — the AI prompts linked to this change; the schema defaults it to `[]`. */
  aiLinks?: AiLink[];
  // ENG-1638 (P3-2) remainder — widened fields served when the backend's
  // read decision routes the MCP read to the Model-B ledger. All optional:
  // an older backend omits them entirely.
  /** Post-change formula (the ledger `f` facet). */
  formula?: string | null;
  /** Raw ledger provenance (`human_direct`, `ai_auto`, `reconcile_repair`…). */
  provenance?: string;
  /** Raw actor kind (`human`, `agent`, …). */
  actorKind?: string | null;
  /** The actor claim (`ai_auto`, …); `plan_locked` when the plan withheld it. */
  actorClaim?: string | null;
  /** Resolved human who drove an agent edit (P1-8). */
  drivingHuman?: string | null;
  /**
   * Backend-rendered line: `vX.Y.Z: <value> — <cause> (<account>) — <when>`. An
   * older backend writes the raw provenance and `(by <name>)` or `(driven by
   * <name>)` there; `cell-history-read.ts` puts those into words.
   */
  formatted?: string;
}

export interface ReviewActivity {
  id: number;
  action: string;
  createdAt: string;
  user?: UserSummary;
}

/**
 * `GET /file-versions/file/:fileMsId/fold-status` (KI-1399) — the backend's
 * authoritative queue read. Plan 02 ruling 5 uses it as the completeness
 * precondition for every change-history surface here.
 */
export interface FoldStatus {
  fileMsId?: string;
  /** True while a commit-diff fold is queued, retrying or running. */
  foldPending: boolean;
  /** Version the pending fold will rewrite the window for; null when none. */
  foldTargetVersionId: number | null;
  checkedAt?: string;
}

/**
 * ENG-8332 — the document-changes envelope as this client parses it: the
 * route adds `aiLinksAvailable` beside the shared envelope (false when the
 * backend could not check AI links), and the schema defaults it to `true` for
 * an older backend. Kept apart from {@link DocumentChangesResponse}, whose
 * keys are pinned to the backend's served-window golden.
 */
export interface LinkCheckedDocumentChanges extends DocumentChangesResponse {
  aiLinksAvailable: boolean;
}
