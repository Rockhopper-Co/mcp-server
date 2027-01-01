import { describe, expect, it } from 'vitest';
import { registerTools } from '../../tools/index.js';
import { RockhopperApiError } from '../../api-client.js';
import { serveLedger, servedCell } from './ledger-mock.js';
import { createMockApiClient, createMockMcpServer } from './test-helpers.js';

/**
 * ENG-9273 — the change list showed a cell as changed and its cell history
 * said "No history found". An empty history is checked against the list.
 */
type Api = ReturnType<typeof createMockApiClient>;
const SHEET = 'Q3 Model';
const AT = '2026-11-11T20:17:38.000Z';
const ROW = servedCell({
  cell: 'L17',
  cell1: { v: 10 },
  cell2: { v: 12 },
  firstObservedAt: AT,
});

async function call(api: Api, name: string, args: Record<string, unknown>) {
  const server = createMockMcpServer();
  registerTools(server as never, api as never);
  const found = server.registerTool.mock.calls.find((c) => c[0] === name);
  return (await found?.[2]({ fileMsId: 'file-1', sheetName: SHEET, ...args })) as {
    content: Array<{ text: string }>;
    isError?: boolean;
  };
}
const history = (api: Api, cellAddress = 'L17') =>
  call(api, 'get_cell_history', { cellAddress });

/** A file whose cell history is empty and whose change list holds `cells`. */
function file(cells: Array<ReturnType<typeof servedCell>>): Api {
  const api = createMockApiClient();
  api.getCellHistory.mockResolvedValue([]);
  serveLedger(api, [
    { name: 'Sheet1', cells: [servedCell({ cell: 'L17', cell2: { v: 'other sheet' } })] },
    { name: SHEET, cells },
  ]);
  return api;
}

describe('get_cell_history on a cell the change list shows (ENG-9273)', () => {
  it('prints the same row as get_unattributed_changes', async () => {
    const listed = (await call(file([ROW]), 'get_unattributed_changes', {})).content[0].text;
    const row = listed.split('\n').find((line) => line.includes(`${SHEET}!L17`));
    expect(row).toContain('10 → 12');

    const text = (await history(file([ROW]))).content[0].text;
    expect(text).toContain(row);
    expect(text).toContain(
      `Cell L17 on "${SHEET}" — 1 change(s), not in a saved version yet:`,
    );
    expect(text).not.toContain('No history found');
    expect(text).not.toContain('other sheet');
  });

  it('finds a cell past the first page of the list', async () => {
    const before = Array.from({ length: 5000 }, (_, i) => servedCell({ cell: `A${i + 1}` }));
    const text = (await history(file([...before, ROW]))).content[0].text;
    expect(text).toContain(`${SHEET}!L17`);
  });

  it('control: a cell the list does not hold has no history', async () => {
    const text = (await history(file([ROW]), 'L18')).content[0].text;
    expect(text).toBe(`No history found for L18 on "${SHEET}".`);
  });

  it('never says "no history" when the list could not be read', async () => {
    const api = file([]);
    api.getCompareSummary.mockRejectedValue(
      new RockhopperApiError(500, 'Rockhopper API 500: Internal Server Error'),
    );
    const result = await history(api);
    expect(result.isError).toBe(true);
    expect(result.content[0].text).not.toContain('No history found');
  });

  it('a history with rows of its own does not read the list', async () => {
    const api = file([ROW]);
    api.getCellHistory.mockResolvedValue([
      { versionId: 'v1.0.0', value: 10, changedBy: null, changedAt: AT, aiLinks: [] },
    ]);
    expect((await history(api)).content[0].text).toContain('Version v1.0.0');
    expect(api.getCompareSummary).not.toHaveBeenCalled();
  });
});
