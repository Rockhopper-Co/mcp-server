/**
 * What a change row says about the name on it. A name is the account the
 * change was saved under, which does not say whether a person or AI made the
 * change; so a row never says "by" that name.
 *
 * `accountBasis` is served by a newer Rockhopper only. Without it, or with a
 * value this build does not know, the row states the bare account.
 */
import { describe, expect, it } from 'vitest';

import {
  formatSpreadsheetChangeRows,
  type SpreadsheetChangeRowInput,
} from '../../change-row-vocabulary.js';
import { formatDocumentRow } from '../../document-changes.js';
import { sheetLevelRows, sheetPageRows } from '../../ledger-changes.js';
import { cellHistoryLine } from '../../tools/cell-history-read.js';
import type { DocumentChangeRow } from '../../types.js';
import { CellHistoryEntrySchema, DocumentChangeRowSchema } from '../../zod-schemas.js';

const AT = '2026-12-29T10:00:00.000Z';

/** Each served basis, and the words a row says for Ada's account. */
const BASES: Array<[string | null | undefined, string]> = [
  ['saved', "saved under Ada's account"],
  ['last_saver', "in a version last saved under Ada's account"],
  [undefined, 'account: Ada'],
  [null, 'account: Ada'],
  ['a_later_value', 'account: Ada'],
];

describe('a change row states the account, never "by" a name', () => {
  // Defect: "— by Ada", which an assistant repeats as "Ada made this change".
  it.each(BASES)('a workbook row, basis %s', (accountBasis, words) => {
    const row: SpreadsheetChangeRowInput = {
      sheetName: 'Sheet1',
      cellAddress: 'B4',
      changeType: 'cell',
      editType: 'value',
      oldValue: { v: 1 },
      newValue: { v: 2 },
      byUserPlatformId: 'u-1',
      byUserName: 'Ada',
      accountBasis,
      createdAt: AT,
    };
    expect(formatSpreadsheetChangeRows([row])).toBe(
      `- **Sheet1!B4** (value): 1 → 2 — ${words} — ${AT}`,
    );
  });

  it.each(BASES)('a document row, basis %s', (accountBasis, words) => {
    const row = DocumentChangeRowSchema.parse({
      eventId: '1',
      kind: 'block',
      anchorProviderId: 'p-1',
      changeKind: 'block_edit',
      editorPlatformId: 'u-1',
      editorName: 'Ada',
      accountBasis,
      occurredAt: AT,
      firstObservedAt: AT,
      fromValue: { v: 'a' },
      toValue: { v: 'b' },
    }) as DocumentChangeRow;
    expect(formatDocumentRow(row)).toBe(`- **p-1** (text): "a" → "b" — ${words} — ${AT}`);
  });

  // Defect: a mapping that drops the field, so every row says "account: Ada".
  it('the served basis reaches the row of a cell, a band and a sheet', () => {
    const author = { byUserName: 'Ada', accountBasis: 'saved' };
    const rows = [
      ...sheetLevelRows({ added: [{ sheet: 'New', byUserPlatformId: 'u-1', ...author }] }),
      ...sheetPageRows({
        sheetName: 'Sheet1',
        cellChanges: [
          { cell: 'A1', cell1: { v: 1 }, cell2: { v: 2 }, byUserPlatformId: 'u-1', ...author },
        ],
        rowColumnChanges: {
          rowInsertions: [{ address: '5:5', userPlatformId: 'u-1', ...author }],
        },
        nextCursor: null,
      }),
    ];
    const lines = formatSpreadsheetChangeRows(rows).split('\n');
    expect(lines).toHaveLength(3);
    for (const line of lines) expect(line).toContain("— saved under Ada's account");
  });
});

describe('one line of a cell history', () => {
  const line = (over: Record<string, unknown>) =>
    cellHistoryLine(
      CellHistoryEntrySchema.parse({
        versionId: 'v1.2.3',
        value: 42,
        changedBy: 'Ada',
        changedByName: 'Ada',
        changedAt: AT,
        provenance: 'human_direct',
        ...over,
      }),
    );

  // Defect: the older line printed as served, "human_direct (by Ada)".
  it('an ordinary edit from an older Rockhopper holds neither "human" nor "by Ada"', () => {
    const out = line({ formatted: `v1.2.3: 42 — human_direct (by Ada) — ${AT}` });
    expect(out).toBe(`- v1.2.3: 42 — edited directly (account: Ada) — ${AT}`);
    expect(out).not.toMatch(/human|by Ada/);
  });

  it('a line already in words is printed as served, whatever its value holds', () => {
    // Defect: a careless replace edits the old wording inside the cell value.
    const formatted =
      'v1.2.3: "x — human_direct (by Ada) — y" — edited directly ' +
      `(saved under Ada's account) — ${AT}`;
    expect(line({ value: 'x — human_direct (by Ada) — y', accountBasis: 'saved', formatted })).toBe(
      `- ${formatted}`,
    );
  });

  // Defect: a claim sent with the request read as "an AI made this change".
  it.each(['ai_auto', 'human_via_ai_accepted'])(
    'an older %s cause says how it changed was not recorded, and names no AI',
    (provenance) => {
      const out = line({
        provenance,
        actorKind: 'agent',
        drivingHuman: 'Grace',
        formatted: `v1.2.3: 42 — ${provenance} (driven by Grace) — ${AT}`,
      });
      expect(out).toBe(`- v1.2.3: 42 — how it changed was not recorded (account: Ada) — ${AT}`);
      expect(out).not.toMatch(/\bai\b|_ai_|driven/i);
    },
  );

  it.each([
    ['system_recalc', 'updated from formula'],
    ['system_revert', 'restored to an earlier value'],
    ['external_refresh', 'updated by a data connection'],
    ['import', 'imported'],
    ['reconstructed', 'how it changed was not recorded'],
    ['reconcile_repair', 'how it changed was not recorded'],
    ['a_later_cause', 'a later cause'],
  ])('the cause %s prints as "%s"', (provenance, words) => {
    expect(
      line({
        provenance,
        changedBy: null,
        changedByName: null,
        formatted: `v1.2.3: 42 — ${provenance} — ${AT}`,
      }),
    ).toBe(`- v1.2.3: 42 — ${words} — ${AT}`);
  });

  it('an answer with no ready line states the account the same way', () => {
    expect(line({ accountBasis: 'saved' })).toBe(
      `- Version v1.2.3: **42** — saved under Ada's account — ${AT}`,
    );
  });
});
