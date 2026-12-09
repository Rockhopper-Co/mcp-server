/**
 * ENG-5904 — a mistyped or stale id makes the backend answer an uncoded 403
 * (`FileUserAccessGuard`: "unknown id" and "not your file" are deliberately
 * indistinguishable) or 404. The read tools used to hand the model that raw
 * JSON blob, which it read as "you lost access". They now say the id may not
 * exist OR may not be accessible, and still name the HTTP status.
 *
 * Driven through the REAL ApiClient over a stubbed fetch (`wire-client.ts`).
 * Every case first proves the tool reached the API with the id it was given,
 * so a tool that refused before calling out cannot pass for the right reason.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { registerTools } from '../../tools/index.js';
import { createMockMcpServer } from './test-helpers.js';
import { type Api, type Result, callTool, realClient } from './wire-client.js';

/** Nest's default guard refusal: what an unknown id gets today. */
const FORBIDDEN_UNCODED = {
  message: 'Forbidden resource',
  error: 'Forbidden',
  statusCode: 403,
};
const NOT_FOUND_UNCODED = {
  message: 'Enrolled file not found',
  error: 'Not Found',
  statusCode: 404,
};

const AMBIGUITY = 'It may not exist, or you may not have access.';

type Arm = {
  label: string;
  name: string;
  args: Record<string, unknown>;
  methods: ReadonlyArray<keyof Api>;
  /** The id the request URL must carry: the positive control. */
  id: string;
  /** The tool's own prefix, which the unchanged answers keep. */
  prefix: string;
};

const FILE = 'no-such-file-5904';

const ARMS: Arm[] = [
  {
    label: 'get_reviews (versionId)',
    name: 'get_reviews',
    args: { versionId: 999999999 },
    methods: ['getReviewsForVersion'],
    id: '999999999',
    prefix: 'Failed to get reviews: ',
  },
  {
    label: 'get_reviews (fileMsId)',
    name: 'get_reviews',
    args: { fileMsId: FILE },
    methods: ['getReviewsForLatestVersion'],
    id: FILE,
    prefix: 'Failed to get reviews: ',
  },
  {
    label: 'get_file_versions',
    name: 'get_file_versions',
    args: { fileMsId: FILE },
    methods: ['getFileVersions'],
    id: FILE,
    prefix: 'Failed to get versions: ',
  },
  {
    label: 'get_file_comments',
    name: 'get_file_comments',
    args: { fileMsId: FILE },
    methods: ['getFileComments'],
    id: FILE,
    prefix: 'Failed to get comments: ',
  },
  {
    label: 'get_cell_history (cell)',
    name: 'get_cell_history',
    args: { fileMsId: FILE, sheetName: 'Sheet1', cellAddress: 'A1' },
    methods: ['getCellHistory'],
    id: FILE,
    prefix: 'Failed to get cell history: ',
  },
  {
    label: 'get_cell_history (anchorId)',
    name: 'get_cell_history',
    args: { fileMsId: FILE, anchorId: 'para-5904' },
    methods: ['getAnchorHistory'],
    id: FILE,
    prefix: 'Failed to get cell history: ',
  },
  {
    label: 'get_cell_history (Smartsheet row + column)',
    name: 'get_cell_history',
    args: { fileMsId: FILE, rowAnchorId: 'row-1', columnAnchorId: 'col-1' },
    methods: ['getEnrolledFile'],
    id: FILE,
    prefix: 'Failed to get cell history: ',
  },
  {
    label: 'get_unattributed_changes',
    name: 'get_unattributed_changes',
    args: { fileMsId: FILE },
    methods: ['getEnrolledFile'],
    id: FILE,
    prefix: 'Failed to get changes: ',
  },
  {
    label: 'list_erp_links',
    name: 'list_erp_links',
    args: { fileMsId: FILE },
    methods: ['getEnrolledFile'],
    id: FILE,
    prefix: 'Failed to list linked JD Edwards records: ',
  },
];

/** Positive control: the stubbed fetch saw a request naming the id. */
function expectReachedApiWith(id: string): void {
  const fetchMock = vi.mocked(globalThis.fetch);
  const urls = fetchMock.mock.calls.map((c) => String(c[0]));
  expect(urls.length).toBeGreaterThan(0);
  expect(urls.some((u) => u.includes(id))).toBe(true);
}

async function run(arm: Arm, status: number, body: unknown): Promise<string> {
  const out: Result = await callTool({ status, body }, arm.name, arm.args, arm.methods);
  expectReachedApiWith(arm.id);
  expect(out.isError).toBe(true);
  return out.content[0].text;
}

describe('read tools answer an unknown id without reading as lost access', () => {
  afterEach(() => vi.unstubAllGlobals());

  for (const arm of ARMS) {
    for (const [status, body] of [
      [403, FORBIDDEN_UNCODED],
      [404, NOT_FOUND_UNCODED],
    ] as const) {
      it(`${arm.label}: an uncoded ${status} names the ambiguity and the status`, async () => {
        const text = await run(arm, status, body);
        expect(text).toContain(AMBIGUITY);
        expect(text).toContain(`(Rockhopper answered ${status})`);
        expect(text).toContain('list_files');
        expect(text).not.toContain('Forbidden resource');
        expect(text).not.toContain(`Rockhopper API ${status}`);
      });
    }

    it(`${arm.label}: a coded 403 is rendered unchanged`, async () => {
      const text = await run(arm, 403, {
        statusCode: 403,
        message: 'Link a Microsoft account first',
        code: 'ACCESS_UNPROVEN',
      });
      expect(text.startsWith(`${arm.prefix}Rockhopper API 403`)).toBe(true);
      expect(text).toContain('ACCESS_UNPROVEN');
      expect(text).not.toContain(AMBIGUITY);
    });

    it(`${arm.label}: a coded 404 is rendered unchanged`, async () => {
      const text = await run(arm, 404, {
        statusCode: 404,
        message: 'No delegated token',
        code: 'NO_DELEGATED_TOKEN',
      });
      expect(text.startsWith(`${arm.prefix}Rockhopper API 404`)).toBe(true);
      expect(text).toContain('NO_DELEGATED_TOKEN');
      expect(text).not.toContain(AMBIGUITY);
    });

    it(`${arm.label}: a 500 is rendered unchanged`, async () => {
      const text = await run(arm, 500, { statusCode: 500, message: 'Internal server error' });
      expect(text.startsWith(`${arm.prefix}Rockhopper API 500`)).toBe(true);
      expect(text).not.toContain(AMBIGUITY);
    });
  }
});

describe('write tools keep their 403 as a real permission answer', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('approve_review: an uncoded 403 is rendered unchanged', async () => {
    // Write tools register only under a write scope, which `callTool` does
    // not pass, so this one is wired by hand over the same real client.
    const api = realClient({ status: 403, body: FORBIDDEN_UNCODED });
    const server = createMockMcpServer();
    registerTools(server as never, api, { scope: 'read-write' });
    const call = server.registerTool.mock.calls.find((c) => c[0] === 'approve_review');
    if (!call) throw new Error('approve_review not registered');
    const out = (await call[2]({ reviewId: 424242 })) as Result;
    expectReachedApiWith('424242');
    expect(out.isError).toBe(true);
    expect(out.content[0].text.startsWith('Failed to approve: Rockhopper API 403')).toBe(true);
    expect(out.content[0].text).not.toContain(AMBIGUITY);
  });
});
