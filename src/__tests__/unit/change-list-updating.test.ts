import { describe, expect, it } from 'vitest';
import { bodyIsUpdating } from '../../ledger-freshness.js';
import { registerPrompts } from '../../prompts/index.js';
import { registerResources } from '../../resources/index.js';
import { registerTools } from '../../tools/index.js';
import { DocumentChangesResponseSchema } from '../../zod-schemas.js';
import { serveLedger, servedCell } from './ledger-mock.js';
import { createMockApiClient, createMockMcpServer } from './test-helpers.js';

/**
 * ENG-5898 — the compare and document-changes bodies carry `ledgerFreshness`
 * while the change record is behind the file, or when it could not be read
 * (`no_live_answer`, served with an empty list). This package dropped the
 * field, so such a list read "No unattributed changes found for this file."
 */
const UPDATING = {
  state: 'updating',
  reasons: [{ code: 'check_unconfirmed' }, { code: 'no_live_answer' }],
  awaitingFoldVersionIds: [],
  liveRefreshQueued: false,
};
const CURRENT = { ...UPDATING, state: 'current', reasons: [] };

type Api = ReturnType<typeof createMockApiClient>;
type Served = 'summary' | 'page';

/** A workbook whose summary or sheet page carries `ledgerFreshness`. */
function workbook(cells: string[], on: Served | null, freshness: unknown = UPDATING): Api {
  const api = createMockApiClient();
  serveLedger(api, [{ name: 'Sheet1', cells: cells.map((cell) => servedCell({ cell })) }]);
  const mock = on === 'page' ? api.getCompareSheet : api.getCompareSummary;
  const serve = mock.getMockImplementation();
  if (on !== null) {
    mock.mockImplementation(async (...args: unknown[]) => ({
      ...(await serve?.(...args)),
      ledgerFreshness: freshness,
    }));
  }
  return api;
}

function wordFile(rows: unknown[], freshness?: unknown): Api {
  const api = createMockApiClient();
  api.getEnrolledFile.mockResolvedValue({
    internalId: 20,
    platformId: 'file-1',
    fileType: 'microsoft_docx',
    driveMsId: 'drive-1',
    name: 'Memo.docx',
    hasUncommittedChanges: true,
  });
  // Through the schema, so a field it strips is a field the tool never sees.
  api.getDocumentChanges.mockResolvedValue(
    DocumentChangesResponseSchema.parse({
      rows,
      truncated: false,
      declineReason: null,
      windowStart: '2026-09-01T00:00:00.000Z',
      ...(freshness === undefined ? {} : { ledgerFreshness: freshness }),
    }),
  );
  return api;
}

const PARAGRAPH = {
  eventId: 'e1',
  kind: 'block',
  changeKind: 'block_edit',
  anchorProviderId: 'para-7',
  firstObservedAt: '2026-09-15T10:00:01.000Z',
  fromValue: { v: 'Net 30' },
  toValue: { v: 'Net 60' },
};

async function tool(api: Api, args: Record<string, unknown> = {}): Promise<string> {
  const server = createMockMcpServer();
  registerTools(server as never, api as never);
  const call = server.registerTool.mock.calls.find(
    (c) => c[0] === 'get_unattributed_changes',
  );
  return (await call?.[2]({ fileMsId: 'file-1', ...args })).content[0].text as string;
}

async function prompt(api: Api, name: string): Promise<string> {
  const server = createMockMcpServer();
  registerPrompts(server as never, api as never);
  const call = server.registerPrompt.mock.calls.find((c) => c[0] === name);
  return (await call?.[2]({ fileMsId: 'file-1' })).messages[0].content.text as string;
}

async function resource(api: Api): Promise<Record<string, unknown>> {
  const server = createMockMcpServer();
  registerResources(server as never, api as never);
  const call = server.registerResource.mock.calls.find(
    (c) => c[0] === 'unattributed-changes',
  );
  const uri = new URL('rockhopper://files/file-1/changes');
  const result = await call?.[3](uri, { fileMsId: 'file-1' });
  return JSON.parse(result.contents[0].text) as Record<string, unknown>;
}

const OPENING = 'UPDATING — incomplete:';

describe('get_unattributed_changes on a list that is still updating', () => {
  it('never says a workbook has no changes', async () => {
    const text = await tool(workbook([], 'summary'));
    expect(text.startsWith(OPENING)).toBe(true);
    expect(text).not.toContain('No unattributed changes');
  });

  it('never says a sheet has no changes', async () => {
    const text = await tool(workbook([], 'summary'), { sheetName: 'Sheet1' });
    expect(text.startsWith(OPENING)).toBe(true);
    expect(text).not.toContain('No unattributed changes');
  });

  it.each<[Served, Record<string, unknown>]>([
    ['summary', {}],
    ['page', {}],
    ['summary', { sheetName: 'Sheet1' }],
    ['page', { sheetName: 'Sheet1' }],
  ])('marks the rows it serves, told by the %s, args %o', async (on, args) => {
    const text = await tool(workbook(['L17'], on), args);
    expect(text.startsWith(OPENING)).toBe(true);
    expect(text).toContain('1 change(s) so far are listed below');
    expect(text).toContain('**Sheet1!L17**');
  });

  it('never says a document has no changes, and marks its rows', async () => {
    const empty = await tool(wordFile([], UPDATING));
    expect(empty.startsWith(OPENING)).toBe(true);
    expect(empty).not.toContain('No changes recorded');
    const rows = await tool(wordFile([PARAGRAPH], UPDATING));
    expect(rows.startsWith(OPENING)).toBe(true);
    expect(rows).toContain('"Net 30" → "Net 60"');
  });

  it('control: a complete or unmarked list keeps its plain answer', async () => {
    const none = 'No unattributed changes found for this file.';
    expect(await tool(workbook([], null))).toBe(none);
    expect(await tool(workbook([], 'summary', CURRENT))).toBe(none);
    expect(await tool(workbook(['L17'], null))).not.toContain(OPENING);
    expect(await tool(wordFile([]))).toContain('No changes recorded in this window.');
  });
});

describe('the other surfaces that report the same list', () => {
  it('the changes resource carries the state and the sentence', async () => {
    const body = await resource(workbook([], 'summary'));
    expect(body.ledgerFreshness).toEqual({ state: 'updating' });
    expect(body.updatingNote).toContain(OPENING);
    const complete = await resource(workbook(['L17'], null));
    expect(complete).not.toHaveProperty('ledgerFreshness');
    expect(complete).not.toHaveProperty('updatingNote');
  });

  it('summarize-file-changes never prints None for an updating list', async () => {
    const text = await prompt(workbook([], 'summary'), 'summarize-file-changes');
    expect(text).toContain(OPENING);
    expect(text).not.toContain('\nNone');
    expect(await prompt(workbook([], null), 'summarize-file-changes')).toContain('\nNone');
  });

  it('file-overview says its count is not the full one', async () => {
    const text = await prompt(workbook(['L17'], 'page'), 'file-overview');
    expect(text).toContain('## Unattributed Changes: 1 so far.');
    expect(await prompt(wordFile([], UPDATING), 'file-overview')).toContain(
      '## Unattributed Changes: 0 so far.',
    );
    expect(await prompt(workbook(['L17'], null), 'file-overview')).toContain(
      '## Unattributed Changes: 1\n',
    );
  });
});

describe('bodyIsUpdating', () => {
  it.each([
    ['absent', {}, false],
    ['null', { ledgerFreshness: null }, false],
    ['current', { ledgerFreshness: CURRENT }, false],
    ['updating', { ledgerFreshness: UPDATING }, true],
    ['a state this build does not know', { ledgerFreshness: { state: 'paused' } }, true],
    ['an unreadable value', { ledgerFreshness: 'current' }, true],
  ])('%s', (_, body, updating) => {
    expect(bodyIsUpdating(body)).toBe(updating);
  });
});
