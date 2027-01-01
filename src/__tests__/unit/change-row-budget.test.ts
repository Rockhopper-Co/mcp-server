// ENG-5876 — `get_unattributed_changes` printed every cell side as the whole
// stored cell object (`{"f":…,"t":"n","v":…,"w":…,"z":…}`), two per row, so a
// 200-row page of a finance model measured 66,702 characters and Claude Code
// refused to inline it. A row now says the address, the displayed value on
// each side, the formula only when it changed, the author and the time.
import { describe, expect, it } from 'vitest';
import {
  formatSpreadsheetChangeRows,
  type SpreadsheetChangeRowInput,
} from '../../change-row-vocabulary.js';

/**
 * THE BUDGET. Claude Code refuses a tool result over its MCP output limit,
 * 25,000 tokens by default (`MAX_MCP_OUTPUT_TOKENS`; the KI-097 comment in
 * `tools/unattributed-changes.ts` names the same "25k-token client limit").
 * Dense cell text tokenizes near 2 characters a token: the 56,156-character
 * page 2 measured in ENG-5876 was refused as well. So 25,000 tokens is about
 * 50,000 characters, and a full 200-row page must stay under 40,000, which
 * leaves a fifth of the limit for the header, the hints and the client.
 */
const CLIENT_LIMIT_TOKENS = 25_000;
const CHARS_PER_TOKEN_FLOOR = 2;
const PAGE_BUDGET_CHARS = 40_000;
const ROWS_PER_PAGE = 200;

/** The number format a finance model stores in `z`, verbatim shape. */
const CURRENCY_FORMAT = '\\$#,##0;\\(\\$#,##0\\);\\-';

/** A SUMIFS cell the way the ledger stores it (the ENG-5876 example). */
const sumifsCell = (row: number, value: number, period = '$C$2') => ({
  f:
    `SUMIFS('TB - Consolidated'!$F:$F,'TB - Consolidated'!$A:$A,$A${row},` +
    `'TB - Consolidated'!$C:$C,FMV!${period})`,
  t: 'n',
  v: value,
  w: `$${value.toLocaleString('en-US')}`,
  z: CURRENCY_FORMAT,
});

/**
 * A 200-row page: every row a formula cell whose result moved, and every
 * tenth row a formula rewritten as well, as when a period reference is
 * re-pointed across a block.
 */
const page = (): SpreadsheetChangeRowInput[] =>
  Array.from({ length: ROWS_PER_PAGE }, (_, i) => {
    const row = i + 12;
    const rewritten = i % 10 === 0;
    return {
      sheetName: 'FMV',
      cellAddress: `D${row}`,
      changeType: 'cell',
      editType: rewritten ? 'formula' : 'value',
      oldValue: sumifsCell(row, 11_800_000 + i * 1_000),
      newValue: sumifsCell(row, 12_100_000 + i * 1_000, rewritten ? '$C$3' : '$C$2'),
      byUserPlatformId: 'ms-user-7',
      byUserName: 'Avery Controller',
      createdAt: '2026-12-01T17:04:11.512Z',
    };
  });

describe('a change row renders compactly (ENG-5876)', () => {
  it(`a ${ROWS_PER_PAGE}-row page of formula cells stays under ${PAGE_BUDGET_CHARS} characters`, () => {
    expect(PAGE_BUDGET_CHARS).toBeLessThan(CLIENT_LIMIT_TOKENS * CHARS_PER_TOKEN_FLOOR);
    const text = formatSpreadsheetChangeRows(page());
    // Positive control: every row rendered, so a short text is not an empty one.
    expect(text.split('\n')).toHaveLength(ROWS_PER_PAGE);
    expect(text.length).toBeLessThan(PAGE_BUDGET_CHARS);
  });

  // Defect: the longest account words push a full page past what a client reads.
  it(`stays under ${PAGE_BUDGET_CHARS} characters with the longest account words`, () => {
    const text = formatSpreadsheetChangeRows(
      page().map((row) => ({ ...row, accountBasis: 'last_saver' })),
    );
    expect(text.split("in a version last saved under Avery Controller's account")).toHaveLength(
      ROWS_PER_PAGE + 1,
    );
    expect(text.length).toBeLessThan(PAGE_BUDGET_CHARS);
  });

  it('says the displayed value on each side, and no formula when it did not change', () => {
    const [, unchanged] = page();
    expect(formatSpreadsheetChangeRows([unchanged])).toBe(
      '- **FMV!D13** (value): "$11,801,000" → "$12,101,000" — account: Avery Controller — 2026-12-01T17:04:11.512Z',
    );
  });

  it('adds the formula on both sides when it changed', () => {
    const [rewritten] = page();
    expect(formatSpreadsheetChangeRows([rewritten])).toBe(
      '- **FMV!D12** (formula): "$11,800,000" → "$12,100,000", formula ' +
        "=SUMIFS('TB - Consolidated'!$F:$F,'TB - Consolidated'!$A:$A,$A12,'TB - Consolidated'!$C:$C,FMV!$C$2) → " +
        "=SUMIFS('TB - Consolidated'!$F:$F,'TB - Consolidated'!$A:$A,$A12,'TB - Consolidated'!$C:$C,FMV!$C$3)" +
        ' — account: Avery Controller — 2026-12-01T17:04:11.512Z',
    );
  });

  it('never prints the number format or the type tag', () => {
    const text = formatSpreadsheetChangeRows(page());
    // Positive control: the values themselves are printed.
    expect(text).toContain('"$11,800,000"');
    expect(text).not.toContain(CURRENCY_FORMAT);
    expect(text).not.toContain('"t":');
    expect(text).not.toContain('"z":');
  });

  it('falls back to the stored value when no displayed text was kept', () => {
    const text = formatSpreadsheetChangeRows([
      {
        ...page()[1],
        oldValue: { f: 'A1*2', v: 4 },
        newValue: { f: 'A1*2', v: 6 },
      },
    ]);
    expect(text).toContain('(value): 4 → 6 —');
  });

  it('names a formula that appeared where the cell held a plain value', () => {
    const text = formatSpreadsheetChangeRows([
      { ...page()[1], oldValue: { v: 4, w: '4' }, newValue: { f: 'A1*2', v: 6, w: '6' } },
    ]);
    expect(text).toContain('(value): "4" → "6", formula — → =A1*2 —');
  });
});
