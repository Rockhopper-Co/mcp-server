import { describe, expect, it } from 'vitest';
import { bodyFreshness } from '../../ledger-freshness.js';
import { DocumentChangesResponseSchema } from '../../zod-schemas.js';
import { serveLedger, servedCell } from './ledger-mock.js';
import { askServer, mockedClient } from './real-server.js';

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

type Api = ReturnType<typeof mockedClient>;
type Served = 'summary' | 'page';

/** A workbook whose summary or sheet page carries `ledgerFreshness`. */
function workbook(cells: string[], on: Served | null, freshness: unknown = UPDATING): Api {
  const api = mockedClient();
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
  const api = mockedClient();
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

const tool = async (api: Api, args: Record<string, unknown> = {}) =>
  (await askServer(api).tool('get_unattributed_changes', { fileMsId: 'file-1', ...args })).text;

const prompt = (api: Api, name: string) =>
  askServer(api).prompt(name, { fileMsId: 'file-1' });

async function resource(api: Api): Promise<Record<string, unknown>> {
  const text = await askServer(api).resource('rockhopper://files/file-1/changes');
  return JSON.parse(text) as Record<string, unknown>;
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

/**
 * ENG-5522 — a workbook with a sheet too large to compare. The backend keeps the
 * state as it would be without the refusal, and no retry completes the list.
 */
const REFUSED = { ...UPDATING, refusal: { code: 'sheet_too_large', sheetName: 'Data' } };
const TOO_LARGE = 'TOO LARGE TO COMPARE — incomplete: the sheet "Data" is too large';

describe('a workbook with a sheet too large to compare (ENG-5522)', () => {
  /** Names the sheet, and nothing tells the person to wait. */
  const expectRefusal = (text: unknown) => {
    expect(text).toContain(TOO_LARGE);
    expect(text).not.toContain('UPDATING');
    expect(text).not.toMatch(/Retry in|still recording/);
  };

  it.each<[Served, Record<string, unknown>]>([
    ['summary', {}],
    ['page', {}],
    ['summary', { sheetName: 'Sheet1' }],
    ['page', { sheetName: 'Sheet1' }],
  ])('the tool lists the rows it has, told by the %s, args %o', async (on, args) => {
    const text = await tool(workbook(['L17'], on, REFUSED), args);
    expectRefusal(text);
    expect(text.startsWith('TOO LARGE TO COMPARE')).toBe(true);
    expect(text).toContain('**Sheet1!L17**');
  });

  it('is incomplete beside a state of current too', async () => {
    const refused = { ...CURRENT, refusal: REFUSED.refusal };
    for (const on of ['summary', 'page'] as const) {
      expectRefusal(await tool(workbook(['L17'], on, refused)));
    }
    const body = await resource(workbook([], 'summary', refused));
    expectRefusal(body.updatingNote);
  });

  it('never says the workbook has no changes', async () => {
    const text = await tool(workbook([], 'summary', REFUSED));
    expectRefusal(text);
    expect(text).not.toContain('No unattributed changes');
  });

  it('the resource and both prompts say it too', async () => {
    const body = await resource(workbook([], 'summary', REFUSED));
    expectRefusal(body.updatingNote);
    expect(body.ledgerFreshness).toEqual({ state: 'updating', refusal: REFUSED.refusal });
    expectRefusal(await prompt(workbook([], 'summary', REFUSED), 'summarize-file-changes'));
    const overview = await prompt(workbook(['L17'], 'page', REFUSED), 'file-overview');
    expect(overview).toContain(
      '## Unattributed Changes: 1 so far. The sheet "Data" is too large to compare',
    );
    expect(overview).not.toContain('still recording');
  });

  it.each([
    ['a code this build does not know', { code: 'sheet_locked', sheetName: 'Data' }],
    ['no sheet name', { code: 'sheet_too_large' }],
  ])('control: %s is a plain updating list', async (_, refusal) => {
    const text = await tool(workbook(['L17'], 'summary', { ...UPDATING, refusal }));
    expect(text.startsWith(OPENING)).toBe(true);
    expect(text).not.toContain('TOO LARGE');
  });
});

describe('bodyFreshness', () => {
  it.each([
    ['absent', {}, false],
    ['null', { ledgerFreshness: null }, false],
    ['current', { ledgerFreshness: CURRENT }, false],
    ['updating', { ledgerFreshness: UPDATING }, true],
    ['a state this build does not know', { ledgerFreshness: { state: 'paused' } }, true],
    ['an unreadable value', { ledgerFreshness: 'current' }, true],
  ])('%s', (_, body, updating) => {
    expect(bodyFreshness(body).state).toBe(updating ? 'updating' : 'current');
  });
});
