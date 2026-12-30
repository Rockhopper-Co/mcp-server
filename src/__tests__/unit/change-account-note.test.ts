/**
 * The sentence that says what a name on a change is. It ends every answer
 * that names an account, once, and is absent from an answer that names none.
 */
import { describe, expect, it } from 'vitest';

import { registerPrompts } from '../../prompts/index.js';
import { registerResources } from '../../resources/index.js';
import type { SmartsheetCellHistoryEntry } from '../../smartsheet-types.js';
import { registerTools } from '../../tools/index.js';
import { formatSmartsheetCellHistory } from '../../tools/smartsheet-cell-history.js';
import { serveLedger, servedCell } from './ledger-mock.js';
import { createMockApiClient, createMockMcpServer } from './test-helpers.js';

const NOTE =
  'A name is the account a change was saved under. It does not say whether a ' +
  'person or AI made the change.';
const AT = '2026-12-29T10:00:00.000Z';

type Api = ReturnType<typeof createMockApiClient>;

const toolText = async (api: Api, name: string, args: Record<string, unknown>) => {
  const server = createMockMcpServer();
  registerTools(server as never, api as never);
  const call = server.registerTool.mock.calls.find((c) => c[0] === name);
  return (await call?.[2](args)).content[0].text as string;
};

const summary = async (api: Api) => {
  const server = createMockMcpServer();
  registerPrompts(server as never, api as never);
  const call = server.registerPrompt.mock.calls.find((c) => c[0] === 'summarize-file-changes');
  return (await call?.[2]({ fileMsId: 'file-1' })).messages[0].content.text as string;
};

const resource = async (api: Api) => {
  const server = createMockMcpServer();
  registerResources(server as never, api as never);
  const call = server.registerResource.mock.calls.find((c) => c[0] === 'unattributed-changes');
  const uri = new URL('rockhopper://files/file-1/changes');
  const result = await call?.[3](uri, { fileMsId: 'file-1' });
  return JSON.parse(result.contents[0].text) as Record<string, unknown>;
};

/** A workbook with one changed cell, under Ada's account or nobody's. */
const workbook = (named: boolean) => {
  const api = createMockApiClient();
  const who = named
    ? { byUserPlatformId: 'u-1', byUserName: 'Ada' }
    : { byUserPlatformId: null, byUserName: null };
  serveLedger(api, [{ name: 'Sheet1', cells: [servedCell({ cell: 'A1', ...who })] }]);
  return api;
};

const cellHistory = (named: boolean) => {
  const api = createMockApiClient();
  api.getCellHistory.mockResolvedValue([
    { versionId: 'v1.0.0', value: 5, changedBy: named ? 'Ada' : null, changedAt: AT, aiLinks: [] },
  ]);
  return api;
};

const documentRow = (named: boolean) => ({
  eventId: '1',
  kind: 'block',
  containerProviderId: null,
  anchorProviderId: 'p-1',
  anchorLabel: null,
  changeKind: 'block_edit',
  editorPlatformId: named ? 'u-1' : null,
  occurredAt: AT,
  firstObservedAt: AT,
  fromValue: { v: 'a' },
  toValue: { v: 'b' },
  truncated: false,
  aiLinks: [],
  boundVersionId: null,
});

const documentFile = (named: boolean) => {
  const api = createMockApiClient();
  api.getEnrolledFile.mockResolvedValue({
    internalId: 11,
    platformId: 'file-1',
    fileType: 'microsoft_docx',
    name: 'Memo.docx',
  });
  api.getDocumentChanges.mockResolvedValue({
    rows: [documentRow(named)],
    truncated: false,
    declineReason: null,
    windowStart: AT,
    nextCursor: null,
  });
  return api;
};

const paragraph = (named: boolean) => {
  const api = createMockApiClient();
  api.getAnchorHistory.mockResolvedValue({
    documentType: 'text',
    anchorId: 'p-1',
    anchorLane: 'both',
    anchorIdentity: 'provider_id',
    history: [documentRow(named)],
    truncated: false,
  });
  return api;
};

const FILE = { fileMsId: 'file-1' };
const CHANGES = 'get_unattributed_changes';
const HISTORY = 'get_cell_history';

/** Each surface: its answer when the row names an account, and when it does not. */
const SURFACES: Array<[string, (named: boolean) => Promise<string>]> = [
  ['the changes of a workbook', (named) => toolText(workbook(named), CHANGES, FILE)],
  [
    'the changes of one sheet',
    (named) => toolText(workbook(named), CHANGES, { ...FILE, sheetName: 'Sheet1' }),
  ],
  ['the changes of a document', (named) => toolText(documentFile(named), CHANGES, FILE)],
  [
    'the history of a cell',
    (named) =>
      toolText(cellHistory(named), HISTORY, { ...FILE, sheetName: 'Sheet1', cellAddress: 'A1' }),
  ],
  [
    'the history of a paragraph',
    (named) => toolText(paragraph(named), HISTORY, { ...FILE, anchorId: 'p-1' }),
  ],
];

describe('the note on what a name is', () => {
  // Defect: a surface that names an account and does not say what a name is.
  it.each(SURFACES)('%s: ends with it once, only when an account is named', async (_l, ask) => {
    const named = await ask(true);
    expect(named.endsWith(`\n\n${NOTE}`)).toBe(true);
    expect(named.split(NOTE)).toHaveLength(2);
    const nobody = await ask(false);
    // Positive control: the row itself was printed.
    expect(nobody).toMatch(/A1|p-1/);
    expect(nobody).not.toContain('account');
  });

  it('the summary prompt carries it under the rows it shows', async () => {
    expect(await summary(workbook(true))).toContain(`\n\n${NOTE}`);
    const nobody = await summary(workbook(false));
    expect(nobody).toContain('**Sheet1!A1**');
    expect(nobody).not.toContain(NOTE);
  });

  // Defect: the prompt's request asked "who made changes", so the model answered
  // that the named person did, against the note above it.
  it('the summary prompt asks for accounts, never for who made a change', async () => {
    const text = await summary(workbook(true));
    expect(text).toContain('which accounts the changes were saved under');
    expect(text).not.toMatch(/who made/i);
  });

  it('the changes resource carries it beside the rows, for a workbook and a document', async () => {
    expect((await resource(workbook(true))).accountNote).toBe(NOTE);
    expect((await resource(documentFile(true))).accountNote).toBe(NOTE);
    expect(await resource(workbook(false))).not.toHaveProperty('accountNote');
    expect(await resource(documentFile(false))).not.toHaveProperty('accountNote');
  });
});

describe('a Smartsheet cell line prints a name or an address, never a kind', () => {
  const answer = (over: Partial<SmartsheetCellHistoryEntry>) =>
    formatSmartsheetCellHistory(
      {
        rowAnchorId: 'r',
        columnAnchorId: 'c',
        history: [
          {
            eventType: 'cell_edit',
            fromValue: { v: 1 },
            toValue: { v: 2 },
            provenance: 'human_direct',
            actorKind: 'person',
            actorPlatformId: '3f0c-user',
            attributionConfidence: 'high',
            coalesced: false,
            changedAt: AT,
            ...over,
          },
        ],
        truncated: false,
      },
      null,
    );

  // Defect: "by person 3f0c-user", a claim that a person made the change.
  it.each(['person', 'user', 'human'])('an account recorded as "%s"', (actorKind) => {
    const text = answer({ actorKind, actorName: 'Ada Lovelace' });
    expect(text).toContain('— edited directly, account: Ada Lovelace (');
    expect(text).not.toMatch(/\bby\b|3f0c-user|human/);
    expect(text.endsWith(`\n\n${NOTE}`)).toBe(true);
  });

  it('an address stands in for a name, without its prefix', () => {
    expect(answer({ actorPlatformId: 'smartsheet-email:bob@example.com' })).toContain(
      'account: bob@example.com (',
    );
  });

  it('an application is a tool, not an account, and brings no note on accounts', () => {
    const text = answer({ actorKind: 'application', actorPlatformId: 'smartsheet-app:zapier' });
    expect(text).toContain('— edited directly, tool: zapier (');
    expect(text).not.toContain('account');
  });
});
