import { IncomingMessage, ServerResponse } from 'node:http';
import {
  handleAnchoredCommentGet,
  handleAnchoredCommentPost,
} from './anchored-comments-fixture.js';
import { LEDGER_COMPARE_GOLDEN } from '../../goldens/ledger-compare.js';

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const sampleFile = {
  internalId: 1,
  platformId: 'file-1',
  fileType: 'microsoft_xlsx',
  driveMsId: 'drive-1',
  name: 'Budget.xlsx',
  hasUncommittedChanges: true,
};

const sampleVersion = {
  internalId: 101,
  majorVersion: 1,
  minorVersion: 0,
  patchVersion: 0,
  description: 'Initial',
  createdAt: '2026-01-01T00:00:00Z',
  wasDiscarded: false,
  wasReverted: false,
  byUserPlatformId: 'u-1',
  byUserPlatformType: 'microsoft',
};

/** The backend's queued version-write envelope (create-version, discard). */
const queuedWrite = (op: string, jobId: string) => ({
  status: 'queued',
  jobId,
  pendingWrite: {
    op,
    jobId,
    status: 'processing',
    startedAt: '2026-01-10T00:00:00.000Z',
    submittedByPlatformId: 'u-1',
  },
});

const sampleComment = {
  internalId: 900,
  message: 'Please double-check A1',
  cellReference: 'Sheet1!A1',
  createdAt: '2026-01-02T00:00:00Z',
  authorName: 'Alice',
  authorEmail: 'alice@example.com',
  resolved: false,
  replies: [
    {
      internalId: 901,
      message: 'Looks right to me',
      createdAt: '2026-01-02T01:00:00Z',
      authorName: 'Bob',
      authorEmail: 'bob@example.com',
      resolved: false,
    },
  ],
};

const sampleReview = {
  id: 500,
  subject: 'Please review v1',
  description: 'Initial review',
  status: 'PENDING',
  createdAt: '2026-01-03T00:00:00Z',
  requester: {
    internalId: 1,
    firstName: 'Alice',
    lastName: 'Liddell',
  },
};

/**
 * ENG-4339 — a review on a version of a file that is NOT `file-1`. Its id and
 * subject differ from `sampleReview` so a test can prove WHICH file answered.
 */
const otherFileReview = {
  id: 882,
  subject: 'Another file review',
  description: 'Please approve this new version',
  status: 'APPROVED',
  createdAt: '2026-08-24T01:28:17.529Z',
  requester: {
    internalId: 2,
    firstName: 'Sebastian',
    lastName: 'Perez Lawrence',
  },
};

/** ENG-2205: what `/users/me` reports about the presenting token. */
export interface MockApiOptions {
  /**
   * Served as `patScope`. Defaults to `read-write` — the scope the pre-ENG-2208
   * suite implicitly assumed when the CLI registered every write tool
   * unconditionally. Pass `null` to omit the field, which is what a backend
   * older than ENG-2205 answers.
   */
  patScope?: string | null;
  /**
   * ENG-2212: served as `patScopes` — the write families the token holds.
   *
   * Defaults to every family for a `read-write` scope and none otherwise,
   * which is the only pairing the backend can produce: `scopeForCapabilities`
   * writes `read-write` exactly when the array is non-empty. The fixture used
   * to serve `patScopes: []` ALONGSIDE `read-write`, and once the package
   * started reading the families that combination registered zero write tools
   * — a state no real token can be in.
   *
   * Pass `null` to omit the field, which is what a backend older than
   * ENG-2211 answers.
   */
  patScopes?: string[] | null;
}

const ALL_WRITE_CAPABILITIES = [
  'comments:write',
  'reviews:write',
  'versions:write',
  'files:write',
];

/** ENG-6428 — one row per Google document, each with its own anchor. */
const GOOGLE_DOCUMENT_ROWS: Record<string, Record<string, unknown>> = {
  'file-gdoc': {
    eventId: '48140',
    kind: 'block',
    locationKind: 'block',
    containerOrdinal: null,
    containerProviderId: null,
    anchorOrdinal: 1,
    anchorProviderId: 'kix.gdoc-para-1',
    anchorLabel: null,
    changeKind: 'block_edit',
    actorKind: 'human',
    actorPlatformId: 'u-1',
    attributionConfidence: 'credential_bound',
    editorPlatformId: 'u-1',
    occurredAt: '2026-09-15T10:00:00.000Z',
    firstObservedAt: '2026-09-15T10:00:01.000Z',
    fromValue: { v: 'Draft terms' },
    toValue: { v: 'Final terms' },
    truncated: false,
  },
  'file-gslides': {
    eventId: '48141',
    kind: 'shape',
    locationKind: 'shape',
    containerOrdinal: null,
    containerProviderId: 'g-slide-3',
    anchorOrdinal: 2,
    anchorProviderId: 'g-slide-3::p4',
    anchorLabel: 'Title 1',
    changeKind: 'shape_edit',
    actorKind: 'human',
    actorPlatformId: 'u-1',
    attributionConfidence: 'credential_bound',
    editorPlatformId: 'u-1',
    occurredAt: '2026-09-15T11:00:00.000Z',
    firstObservedAt: '2026-09-15T11:00:01.000Z',
    fromValue: { v: 'Old headline' },
    toValue: { v: 'New headline' },
    truncated: false,
  },
};

export function handleMockRockhopperRequest(
  req: IncomingMessage,
  res: ServerResponse,
  options?: MockApiOptions,
): void {
  void (async () => {
    const { url = '', method = 'GET' } = req;
    const [path, queryString = ''] = url.split('?');

    // --- Users ---
    if (method === 'GET' && path === '/users/me') {
      const patScope =
        options?.patScope === undefined ? 'read-write' : options.patScope;
      const patScopes =
        options?.patScopes === undefined
          ? patScope === 'read-write'
            ? ALL_WRITE_CAPABILITIES
            : []
          : options.patScopes;
      sendJson(res, 200, {
        internalId: 1,
        firstName: 'Alice',
        lastName: 'Liddell',
        msId: 'ms-alice',
        // ENG-2200: `User.teamMembers` and `TeamMember.team` are both
        // `eager: true` on the backend entities, so `/users/me` carries the
        // membership without anything asking for it. This is what
        // `share_with: "team"` reads to find the team to expand.
        teamMembers: [
          { team: { id: '0198f3a1-2b4c-7d8e-9f01-23456789abcd', internalId: 10, name: 'Finance' } },
        ],
        // ENG-2205 serves these only for a PAT-authenticated caller; every
        // e2e launch here presents `rh_pat_test_token`.
        ...(patScope === null
          ? {}
          : {
              patScope,
              patExpiresAt: null,
              ...(patScopes === null ? {} : { patScopes }),
            }),
      });
      return;
    }

    // --- Teams ---
    // ENG-2230: a team is keyed on a version-7 uuid. The pre-fix resource
    // handler did `Number(teamId)`, which requested `/teams/NaN` — this route
    // only answers the uuid spelled correctly, so the e2e read fails if the
    // coercion ever comes back.
    if (
      method === 'GET' &&
      path === '/teams/0198f3a1-2b4c-7d8e-9f01-23456789abcd'
    ) {
      sendJson(res, 200, {
        id: '0198f3a1-2b4c-7d8e-9f01-23456789abcd',
        internalId: 10,
        name: 'Finance',
        members: [
          {
            id: '0198f3a1-2b4c-7d8e-9f01-0000000000a1',
            internalId: 1,
            firstName: 'Alice',
            lastName: 'Liddell',
            role: 'owner',
          },
        ],
        // ENG-2200: the roster `share_with: "team"` fans a file out to. Alice
        // is the caller, so a correct expansion drops her and keeps Bob.
        teamMembers: [
          { role: 'owner', user: { msId: 'ms-alice', email: 'alice@example.com' } },
          { role: 'contributor', user: { msId: 'ms-bob', email: 'bob@example.com' } },
        ],
      });
      return;
    }

    if (method === 'GET' && path === '/teams/10') {
      sendJson(res, 200, {
        internalId: 10,
        name: 'Finance',
        members: [
          { internalId: 1, firstName: 'Alice', lastName: 'Liddell', role: 'owner' },
        ],
      });
      return;
    }

    // --- Microsoft Graph link (ENG-2198) ---
    // The authorize URL is built SERVER-side and relayed verbatim. Nothing the
    // caller sends can influence it, which is why the route takes no body.
    if (method === 'POST' && path === '/auth/microsoft/connect') {
      sendJson(res, 201, {
        authorizeUrl:
          'https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize?client_id=real-client',
        expiresAt: '2026-08-15T21:00:00.000Z',
      });
      return;
    }

    // --- Google Drive link (ENG-6414) --- same rule: server-built URL, no body.
    if (method === 'POST' && path === '/auth/google/connect') {
      sendJson(res, 201, {
        authorizeUrl:
          'https://accounts.google.com/o/oauth2/v2/auth?client_id=real-google-client',
        expiresAt: '2026-09-28T21:00:00.000Z',
      });
      return;
    }

    // --- Drive discovery (ENG-2203 / ENG-2204) ---
    // Keyed on the search terms, so one mock covers every outcome and the e2e
    // spec reads as the conversation it is testing. `unlinked` selects the
    // no-delegated-token refusal; `nothing` the empty answer.
    if (method === 'GET' && path === '/drive-files/search') {
      const q = new URLSearchParams(queryString).get('q') ?? '';
      if (q.includes('unlinked')) {
        // ENG-6412 — the Google lane refuses with the same coarse code, no
        // `reason`, and its own remedy (google-drive-search.service.ts).
        if (new URLSearchParams(queryString).get('provider') === 'google') {
          sendJson(res, 403, {
            statusCode: 403,
            message:
              'Rockhopper has no connection to this Google account. Connect ' +
              'Google Drive in Settings to search it.',
            code: 'NO_DELEGATED_TOKEN',
            reason: null,
          });
          return;
        }
        sendJson(res, 403, {
          statusCode: 403,
          message: 'Connect a Microsoft account to search your files',
          code: 'NO_DELEGATED_TOKEN',
          reason: 'not_linked',
        });
        return;
      }
      sendJson(res, 200, {
        scope: new URLSearchParams(queryString).get('scope') ?? 'search',
        items: q.includes('nothing')
          ? []
          : [
              {
                msId: 'ms-item-9',
                driveMsId: 'drive-9',
                name: 'Becklar_RMR_Model.xlsx',
                webUrl: 'https://contoso.sharepoint.com/:x:/r/sites/fin/a.xlsx',
                lastModifiedAt: '2026-08-01T10:00:00Z',
                size: 120_000,
                parentPath: '/Finance/Models',
                enrollmentState: 'not_enrolled',
              },
              {
                // ENG-1647's trap, kept in the fixture on purpose: a second
                // file whose name also matches. A correct flow asks; the
                // failure being fixed answered "already enrolled" about this.
                msId: 'ms-item-10',
                driveMsId: 'drive-9',
                name: 'Becklar_RMR_Model_OLD.xlsx',
                webUrl: 'https://contoso.sharepoint.com/:x:/r/sites/fin/b.xlsx',
                lastModifiedAt: '2025-02-01T10:00:00Z',
                size: 90_000,
                parentPath: '/Finance/Archive',
                enrollmentState: 'enrolled',
              },
            ],
      });
      return;
    }

    // --- Enrollment (ENG-2200) ---
    // Keyed on the URL the client sends, so one mock covers every outcome and
    // the e2e spec reads as the conversation it is testing.
    if (method === 'POST' && path === '/enrolled-files/resolve-url') {
      const { webUrl } = JSON.parse((await readBody(req)) || '{}') as {
        webUrl?: string;
      };
      if (webUrl?.includes('google.com')) {
        sendJson(res, 400, {
          statusCode: 400,
          message: 'docs.google.com is not a Microsoft file',
          code: 'URL_UNSUPPORTED_PROVIDER',
        });
        return;
      }
      if (webUrl?.includes('nonsense')) {
        sendJson(res, 400, {
          statusCode: 400,
          message: 'that is not a web address',
          code: 'URL_UNRESOLVABLE',
        });
        return;
      }
      sendJson(res, 201, {
        msId: 'ms-item-9',
        driveMsId: 'drive-9',
        name: 'Becklar_RMR_Model.xlsx',
        listItemUniqueId: 'liuid-9',
        webUrl: webUrl ?? '',
        enrollmentState: webUrl?.includes('removed')
          ? 'hidden'
          : webUrl?.includes('already')
            ? 'enrolled'
            : 'not_enrolled',
      });
      return;
    }

    if (method === 'POST' && path === '/enrolled-files/info/bulk') {
      const { ids } = JSON.parse((await readBody(req)) || '{}') as {
        ids?: string[];
      };
      sendJson(
        res,
        200,
        (ids ?? []).map((id) => ({
          isEnrolled: false,
          enrollmentState: id.includes('removed') ? 'hidden' : 'not_enrolled',
          isInUserWorkspace: false,
        })),
      );
      return;
    }

    if (method === 'POST' && path === '/enrolled-files') {
      // The MCP session holds no delegated Microsoft assertion, so the real
      // backend refuses an unlinked caller here (ENG-2196 / D4). `unlinked` in
      // the name selects that branch.
      const { name } = JSON.parse((await readBody(req)) || '{}') as {
        name?: string;
      };
      if (name?.includes('unlinked')) {
        sendJson(res, 403, {
          statusCode: 403,
          message: 'This request has no Microsoft sign-in to prove file access with.',
          code: 'ACCESS_UNPROVEN',
          deniedMsIds: ['ms-item-9'],
        });
        return;
      }
      sendJson(res, 201, { enrollmentId: 'enr-e2e-1', status: 'queued' });
      return;
    }

    if (method === 'POST' && path === '/enrolled-files/batch') {
      sendJson(res, 201, { enrollmentId: 'enr-e2e-batch', status: 'queued' });
      return;
    }

    // --- Enrolled Files ---
    if (method === 'GET' && path === '/enrolled-files') {
      const params = new URLSearchParams(queryString);
      const search = params.get('search');
      if (search === 'FAIL') {
        sendJson(res, 500, { message: 'boom' });
        return;
      }
      const files = [sampleFile].filter(
        (f) => !search || f.name.toLowerCase().includes(search.toLowerCase()),
      );
      sendJson(res, 200, files);
      return;
    }

    if (method === 'GET' && path === '/enrolled-files/file-1') {
      sendJson(res, 200, sampleFile);
      return;
    }

    if (method === 'GET' && path === '/enrolled-files/no-changes-file') {
      sendJson(res, 200, { ...sampleFile, platformId: 'no-changes-file', hasUncommittedChanges: false });
      return;
    }

    if (method === 'GET' && path === '/enrolled-files/new-file') {
      sendJson(res, 200, { ...sampleFile, platformId: 'new-file', name: 'New.xlsx', hasUncommittedChanges: true });
      return;
    }

    if (method === 'PATCH' && path === '/enrolled-files/file-1') {
      const body = await readBody(req);
      const { name } = JSON.parse(body || '{}') as { name?: string };
      sendJson(res, 200, { ...sampleFile, name: name ?? sampleFile.name });
      return;
    }

    // ENG-5397 — a Word document, so the document change lane is reachable
    // over the real protocol and not only through a mocked client.
    if (method === 'GET' && path === '/enrolled-files/file-docx') {
      sendJson(res, 200, {
        ...sampleFile,
        platformId: 'file-docx',
        name: 'Contract.docx',
        fileType: 'microsoft_docx',
        hasUncommittedChanges: true,
      });
      return;
    }

    // ENG-6428 — a native Google Doc and a Google Slides deck: enrolled,
    // versioned, and read through the same document lane as `.docx`/`.pptx`.
    if (method === 'GET' && path === '/enrolled-files/file-gdoc') {
      sendJson(res, 200, {
        ...sampleFile,
        platformId: 'file-gdoc',
        name: 'Notes',
        fileType: 'google_doc',
        hasUncommittedChanges: true,
      });
      return;
    }

    if (method === 'GET' && path === '/enrolled-files/file-gslides') {
      sendJson(res, 200, {
        ...sampleFile,
        platformId: 'file-gslides',
        name: 'Pitch',
        fileType: 'google_slides',
        hasUncommittedChanges: true,
      });
      return;
    }

    /**
     * ENG-5397 — every OTHER enrolled-file id resolves to the sample workbook.
     *
     * The real backend serves any file the caller may see; this fixture served
     * three ids by exact match, so a tool that newly reads the file row 404'd
     * on every id no fixture had named. That failure is about the FIXTURE, not
     * the tool, and it reads exactly like a product defect — which is worth a
     * catch-all rather than one more hand-listed id each time.
     *
     * ENG-6757 — except `does-not-exist`, which the backend answers 404. The
     * error spec used to reach its 404 one hop later, at the retired change
     * route; the ledger routes key on the internal id this catch-all hands out.
     */
    if (method === 'GET' && path === '/enrolled-files/does-not-exist') {
      sendJson(res, 404, { message: 'Enrolled file not found' });
      return;
    }
    if (
      method === 'GET' &&
      path.startsWith('/enrolled-files/') &&
      !path.slice('/enrolled-files/'.length).includes('/')
    ) {
      sendJson(res, 200, {
        ...sampleFile,
        platformId: path.slice('/enrolled-files/'.length),
      });
      return;
    }

    // --- File Versions ---
    if (method === 'GET' && path === '/file-versions/file/empty-file') {
      sendJson(res, 200, []);
      return;
    }

    if (method === 'GET' && path === '/file-versions/file/new-file') {
      sendJson(res, 200, []);
      return;
    }

    if (method === 'GET' && path === '/file-versions/file/file-1') {
      sendJson(res, 200, [sampleVersion]);
      return;
    }

    // ENG-5397 — a document is enrolled and versioned like any other file, so
    // the enrolment gate (ENG-2824) has a version to find. Named ids only: an
    // id with NO fixture must keep returning the empty list that stands for
    // "still being read", because that refusal is itself under test.
    if (
      method === 'GET' &&
      (path === '/file-versions/file/file-docx' ||
        path === '/file-versions/file/file-gdoc' ||
        path === '/file-versions/file/file-gslides')
    ) {
      sendJson(res, 200, [sampleVersion]);
      return;
    }

    if (method === 'GET' && path === '/file-versions/file/version/101') {
      sendJson(res, 200, sampleVersion);
      return;
    }

    // Plan 02 ruling 5 — the completeness probe every change-history surface
    // consults before serving a row. `file-fold-pending` is the strict-refusal
    // fixture; every other known file is complete.
    if (method === 'GET' && /^\/file-versions\/file\/[^/]+\/fold-status$/.test(path)) {
      const pending = path.includes('file-fold-pending');
      sendJson(res, 200, {
        fileMsId: path.split('/')[3],
        foldPending: pending,
        foldTargetVersionId: pending ? 909 : null,
        checkedAt: '2026-08-04T00:00:00.000Z',
      });
      return;
    }

    // ENG-6433 — the document arm of the same route (backend ENG-6432). A
    // docx answers an `anchorId` with its own envelope, echoing the anchor and
    // carrying that anchor's rows only; a cell address on it is refused by
    // code, exactly as the backend's `assertCellAddressableFileType` does.
    if (
      method === 'GET' &&
      path === '/file-versions/file/file-docx/cell-history'
    ) {
      const params = new URLSearchParams(queryString);
      const anchorId = params.get('anchorId');
      if (anchorId === null) {
        sendJson(res, 422, {
          statusCode: 422,
          code: 'CELL_HISTORY_UNAVAILABLE',
          message: 'Cell history is unavailable for this file',
        });
        return;
      }
      const rows =
        anchorId === 'w14-paraId-7A3B'
          ? [
              ['48101', 'Net 15 days', 'Net 30 days', 101],
              ['48122', 'Net 30 days', 'Net 60 days', null],
            ].map(([eventId, from, to, bound]) => ({
              eventId,
              kind: 'block',
              locationKind: 'block',
              containerOrdinal: null,
              containerProviderId: null,
              anchorOrdinal: 4,
              anchorProviderId: anchorId,
              anchorLabel: null,
              changeKind: 'block_edit',
              actorKind: 'human',
              actorPlatformId: 'u-1',
              attributionConfidence: 'credential_bound',
              editorPlatformId: 'u-1',
              occurredAt: '2026-09-15T10:00:00.000Z',
              firstObservedAt: '2026-09-15T10:00:01.000Z',
              fromValue: { v: from },
              toValue: { v: to },
              truncated: false,
              boundVersionId: bound,
            }))
          : [];
      sendJson(res, 200, {
        documentType: 'text',
        anchorId,
        anchorLane: 'both',
        anchorIdentity: rows.length ? 'provider_id' : null,
        history: rows,
        truncated: false,
      });
      return;
    }

    if (
      method === 'GET' &&
      path === '/file-versions/file/file-1/cell-history'
    ) {
      const params = new URLSearchParams(queryString);
      if (params.get('cell') === 'ZZ999') {
        sendJson(res, 200, []);
        return;
      }
      sendJson(res, 200, [
        {
          // KI-096: backend's `?format=mcp` projection returns
          // versionId as a semver string ("v<major>.<minor>.<patch>"),
          // not a number.
          versionId: 'v1.0.1',
          value: 1234,
          changedBy: 'Alice',
          changedAt: '2026-01-04T00:00:00Z',
        },
      ]);
      return;
    }

    // --- File Chat (Comments) ---
    if (method === 'GET' && handleAnchoredCommentGet(res, path)) return;

    if (method === 'GET' && path === '/file-chat/empty-file') {
      sendJson(res, 200, []);
      return;
    }

    if (method === 'GET' && path === '/file-chat/file-1') {
      sendJson(res, 200, [sampleComment]);
      return;
    }

    if (method === 'GET' && path === '/file-chat/single/900') {
      sendJson(res, 200, sampleComment);
      return;
    }

    if (method === 'POST' && path === '/file-chat') {
      const body = await readBody(req);
      const parsed = JSON.parse(body || '{}') as {
        fileMsId?: string;
        message?: string;
        cellReference?: string;
      };
      if (handleAnchoredCommentPost(res, parsed)) return;
      if (parsed.fileMsId === 'fail-file') {
        sendJson(res, 500, { message: 'boom' });
        return;
      }
      sendJson(res, 200, {
        internalId: 910,
        message: parsed.message ?? 'created',
        cellReference: parsed.cellReference,
        createdAt: '2026-01-05T00:00:00Z',
        resolved: false,
      });
      return;
    }

    if (method === 'POST' && path === '/file-chat/900/replies') {
      const body = await readBody(req);
      const parsed = JSON.parse(body || '{}') as { message?: string };
      sendJson(res, 200, {
        internalId: 911,
        message: parsed.message ?? 'reply',
        createdAt: '2026-01-05T00:05:00Z',
        resolved: false,
      });
      return;
    }

    if (method === 'PATCH' && path === '/file-chat/900') {
      sendJson(res, 200, { ...sampleComment, resolved: true });
      return;
    }

    // --- Reviews ---
    if (method === 'GET' && path === '/reviews/versions/999/requests') {
      sendJson(res, 200, []);
      return;
    }

    if (method === 'GET' && path === '/reviews/versions/101/requests') {
      sendJson(res, 200, [sampleReview]);
      return;
    }

    // ENG-4339 — version 882 belongs to a DIFFERENT file than `file-1`, so a
    // call carrying both identifiers is distinguishable by review ID. Without
    // this the two lanes both answered `sampleReview` and the cross-file leak
    // was invisible to the suite.
    if (method === 'GET' && path === '/reviews/versions/882/requests') {
      sendJson(res, 200, [otherFileReview]);
      return;
    }

    if (
      method === 'GET' &&
      path === '/reviews/files/file-1/latest-version/requests'
    ) {
      sendJson(res, 200, [sampleReview]);
      return;
    }

    if (method === 'GET' && path === '/reviews/requests/500') {
      sendJson(res, 200, sampleReview);
      return;
    }

    if (method === 'GET' && path === '/reviews/requests/500/activities') {
      sendJson(res, 200, [
        {
          internalId: 1,
          type: 'created',
          createdAt: '2026-01-03T00:00:00Z',
          byUserPlatformId: 'u-1',
        },
      ]);
      return;
    }

    if (method === 'POST' && path === '/reviews/requests') {
      const body = await readBody(req);
      const parsed = JSON.parse(body || '{}') as {
        subject?: string;
        description?: string;
      };
      if (parsed.subject === 'FAIL') {
        sendJson(res, 500, { message: 'boom' });
        return;
      }
      sendJson(res, 200, {
        id: 501,
        subject: parsed.subject ?? 'Review',
        description: parsed.description,
        status: 'PENDING',
        createdAt: '2026-01-06T00:00:00Z',
      });
      return;
    }

    if (method === 'POST' && path === '/reviews/requests/500/approve') {
      sendJson(res, 200, { ...sampleReview, status: 'APPROVED' });
      return;
    }

    if (method === 'PUT' && path === '/reviews/requests/500') {
      sendJson(res, 200, { ...sampleReview, status: 'CANCELLED' });
      return;
    }

    // --- File Version lifecycle ---
    if (method === 'POST' && path === '/file-versions') {
      const body = await readBody(req);
      const parsed = JSON.parse(body || '{}') as {
        enrolledFileMsId?: string;
        version?: {
          majorVersion?: number;
          minorVersion?: number;
          patchVersion?: number;
          description?: string;
        };
      };
      // The backend QUEUES the commit; the file row's cleared marker (the
      // GET above serves none) is what says it completed.
      const jobId = `create-version:${parsed.enrolledFileMsId ?? 'file-1'}`;
      sendJson(res, 201, queuedWrite('create-version', jobId));
      return;
    }

    if (method === 'POST' && path === '/file-versions/file/discard-live/file-1') {
      sendJson(res, 201, queuedWrite('discard', 'discard:file-1'));
      return;
    }

    // --- Sheet catalogue (ENG-4347) ---
    //
    // Keyed by the enrolled file's INTERNAL id, which is what the real route
    // resolves on. `sampleFile.internalId` is 1, so a client that sent the
    // `platformId` instead would miss this pattern and fall through to the 404
    // below — the fixture is the request assertion, not just a stub.
    if (
      method === 'GET' &&
      /^\/file-handler\/by-enrolled-file\/\d+\/live\/workbook-manifest$/.test(
        path,
      )
    ) {
      sendJson(res, 200, {
        activeSheetIndex: 0,
        sheets: [
          { index: 0, name: 'Sheet1', rowCount: 10, colCount: 4 },
          { index: 1, name: 'EmptySheet', rowCount: 0, colCount: 0 },
          { index: 2, name: 'Project Accruals', rowCount: 900, colCount: 70 },
        ],
      });
      return;
    }

    if (method === 'GET' && /^\/google-drive\/sheet-names\/[^/]+$/.test(path)) {
      sendJson(res, 200, ['Sheet1', 'EmptySheet', 'Project Accruals']);
      return;
    }

    // --- Workbook changes: the ledger compare routes (ENG-6757) ---
    //
    // The backend's own bodies (`goldens/ledger-compare.ts`), keyed on
    // `sampleFile.internalId`; a page is served only for the summary's
    // `snapshotId`. A request to a retired `/unattributed-changes` route, or
    // with the platformId, falls through to the 404 below.
    if (
      method === 'GET' &&
      path === `/file-handler/compare-summary/by-enrolled-file/${sampleFile.internalId}`
    ) {
      sendJson(res, 200, LEDGER_COMPARE_GOLDEN.summary);
      return;
    }

    const sheetPage = new RegExp(
      `^/file-handler/compare-sheet/by-enrolled-file/${sampleFile.internalId}/(\\d+)$`,
    ).exec(path);
    const page = sheetPage && LEDGER_COMPARE_GOLDEN.pages[Number(sheetPage[1])];
    if (
      method === 'GET' &&
      page &&
      new URLSearchParams(queryString).get('snapshotId') ===
        LEDGER_COMPARE_GOLDEN.summary.snapshotId
    ) {
      sendJson(res, 200, page);
      return;
    }

    // ENG-6428 — the Google files get rows of their OWN, keyed on the
    // `fileMsId` the client sent, so a test asserting on them proves the
    // request reached `/cell-change-events/document-changes` for that file.
    if (
      method === 'GET' &&
      path === '/cell-change-events/document-changes'
    ) {
      const googleRow = GOOGLE_DOCUMENT_ROWS[
        new URLSearchParams(queryString).get('fileMsId') ?? ''
      ];
      if (googleRow) {
        sendJson(res, 200, {
          rows: [googleRow],
          truncated: false,
          declineReason: null,
          windowStart: '2026-09-01T00:00:00.000Z',
        });
        return;
      }
    }

    // ENG-5397 — the document change lane. One served paragraph change, so the
    // e2e asserts on a ROW BY IDENTITY rather than on a list being non-empty.
    if (
      method === 'GET' &&
      path === '/cell-change-events/document-changes'
    ) {
      sendJson(res, 200, {
        rows: [
          {
            eventId: '48122',
            kind: 'block',
            locationKind: 'block',
            containerOrdinal: null,
            containerProviderId: null,
            anchorOrdinal: 4,
            anchorProviderId: 'w14-paraId-7A3B',
            anchorLabel: null,
            changeKind: 'block_edit',
            actorKind: 'human',
            actorPlatformId: 'u-1',
            attributionConfidence: 'credential_bound',
            editorPlatformId: 'u-1',
            occurredAt: '2026-09-15T10:00:00.000Z',
            firstObservedAt: '2026-09-15T10:00:01.000Z',
            fromValue: { v: 'Net 30 days' },
            toValue: { v: 'Net 60 days' },
            truncated: false,
            lineCharAddress: {
              from: {
                start: { line: 412, char: 18, page: 7, pageLine: 1 },
                end: { line: 412, char: 20, page: 7, pageLine: 1 },
              },
              to: {
                start: { line: 415, char: 18, page: 7, pageLine: 3 },
                end: { line: 415, char: 20, page: 7, pageLine: 3 },
              },
            },
          },
        ],
        truncated: false,
        declineReason: null,
        windowStart: '2026-09-01T00:00:00.000Z',
      });
      return;
    }

    sendJson(res, 404, { message: `No fixture for ${method} ${url}` });
  })().catch((error) => {
    sendJson(res, 500, { message: (error as Error).message });
  });
}
