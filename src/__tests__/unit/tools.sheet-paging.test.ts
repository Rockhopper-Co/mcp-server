// ENG-5876 — sheet mode of `get_unattributed_changes` had no row cap ("bounded
// by sheet size"), so the busiest sheet of a finance model came back as one
// 268,532-character result. It now takes the file-wide cap and returns a
// cursor, and walking the cursors serves every row of the sheet exactly once.
import { describe, expect, it } from 'vitest';
import { registerTools } from '../../tools/index.js';
import { createMockApiClient, createMockMcpServer } from './test-helpers.js';
import { serveLedger, servedCell } from './ledger-mock.js';

type Api = ReturnType<typeof createMockApiClient>;
type ToolResult = { content: Array<{ text: string }>; isError?: boolean };
type Handler = (args: Record<string, string>) => Promise<ToolResult>;

const handler = (api: Api): Handler => {
  const server = createMockMcpServer();
  registerTools(server as never, api as never);
  return server.registerTool.mock.calls.find(
    (c) => c[0] === 'get_unattributed_changes',
  )?.[2] as Handler;
};

/** The file-wide cap, which sheet mode now shares. */
const CAP = 200;

/**
 * More cells than one `compare-sheet` page holds (5,000), so the walk crosses
 * a backend page boundary as well as many of its own.
 */
const CELL_COUNT = 5_250;
const sheetCells = () =>
  Array.from({ length: CELL_COUNT }, (_, i) =>
    servedCell({ cell: `B${i + 1}`, cell1: { v: i }, cell2: { v: i + 1 } }),
  );

const addressesOf = (text: string) =>
  [...text.matchAll(/^- \*\*FMV!(B\d+)\*\*/gm)].map((m) => m[1]);
const cursorOf = (text: string) => /cursor="([^"]+)"/.exec(text)?.[1];

describe('sheet mode is capped and paged (ENG-5876)', () => {
  it(`shows at most ${CAP} rows and hands back a cursor`, async () => {
    const api = createMockApiClient();
    serveLedger(api, [{ name: 'FMV', cells: sheetCells() }]);

    const result = await handler(api)({ fileMsId: 'file-1', sheetName: 'FMV' });

    expect(result.isError).toBeFalsy();
    const text = result.content[0].text;
    expect(addressesOf(text)).toEqual(
      Array.from({ length: CAP }, (_, i) => `B${i + 1}`),
    );
    expect(text).toContain(`Showing ${CAP} change(s) on sheet "FMV"`);
    expect(cursorOf(text)).toEqual(expect.any(String));
  });

  it('walking the cursors serves every row exactly once, in order', async () => {
    const api = createMockApiClient();
    serveLedger(api, [{ name: 'FMV', cells: sheetCells() }]);
    const call = handler(api);

    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const result = await call({
        fileMsId: 'file-1',
        sheetName: 'FMV',
        ...(cursor ? { cursor } : {}),
      });
      expect(result.isError).toBeFalsy();
      const rows = addressesOf(result.content[0].text);
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.length).toBeLessThanOrEqual(CAP);
      seen.push(...rows);
      cursor = cursorOf(result.content[0].text);
      pages += 1;
    } while (cursor && pages < 100);

    expect(seen).toEqual(
      Array.from({ length: CELL_COUNT }, (_, i) => `B${i + 1}`),
    );
    expect(pages).toBe(Math.ceil(CELL_COUNT / CAP));
  });

  it('refuses a file-wide cursor in sheet mode', async () => {
    const api = createMockApiClient();
    serveLedger(api, [
      { name: 'FMV', cells: sheetCells() },
      { name: 'Summary', cells: sheetCells() },
    ]);
    const call = handler(api);
    const fileWide = await call({ fileMsId: 'file-1' });
    const fileCursor = cursorOf(fileWide.content[0].text);
    // Positive control: the file-wide page really did hand back a cursor.
    expect(fileCursor).toEqual(expect.any(String));

    const result = await call({
      fileMsId: 'file-1',
      sheetName: 'FMV',
      cursor: fileCursor as string,
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('Invalid cursor');
  });

  it("refuses one sheet's cursor on another sheet", async () => {
    const api = createMockApiClient();
    serveLedger(api, [
      { name: 'FMV', cells: sheetCells() },
      { name: 'Summary', cells: sheetCells() },
    ]);
    const call = handler(api);
    const first = await call({ fileMsId: 'file-1', sheetName: 'FMV' });
    const fmvCursor = cursorOf(first.content[0].text);
    expect(fmvCursor).toEqual(expect.any(String));

    const result = await call({
      fileMsId: 'file-1',
      sheetName: 'Summary',
      cursor: fmvCursor as string,
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('Invalid cursor');
  });
});
