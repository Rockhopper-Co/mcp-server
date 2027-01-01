/**
 * ENG-11702 — a paragraph's change says its line and character in the change
 * log's words. Every expected string is the label frontend
 * `lineLocation.test.ts` pins for the same address, in lower case.
 */
import { describe, expect, it } from 'vitest';

import { formatDocumentRow } from '../../document-changes.js';
import { linePlace } from '../../line-place.js';
import type { LineCharAddress, LineCharSpan } from '../../types.js';
import { DocumentChangeRowSchema } from '../../zod-schemas.js';

const span = (
  [line, char]: [number, number],
  [endLine, endChar]: [number, number],
): LineCharSpan => ({
  start: { line, char, page: 7, pageLine: 1 },
  end: { line: endLine, char: endChar, page: 7, pageLine: 1 },
});

const MOVED = { from: span([412, 18], [412, 20]), to: span([415, 18], [415, 22]) };

const served = (lineCharAddress?: unknown) => ({
  eventId: '1',
  kind: 'block',
  anchorProviderId: '7A3B',
  changeKind: 'block_edit',
  occurredAt: '2026-09-15T10:00:00.000Z',
  firstObservedAt: '2026-09-15T10:00:01.000Z',
  fromValue: { v: 'thirty' },
  toValue: { v: 'sixty' },
  ...(lineCharAddress === undefined ? {} : { lineCharAddress }),
});

describe('linePlace', () => {
  it.each<[string, LineCharAddress, string]>([
    ['an edit whose line moved', MOVED, 'line 412:18 → 415:18'],
    [
      'an edit whose line did not',
      { from: span([415, 18], [415, 20]), to: span([415, 18], [416, 4]) },
      'line 415:18',
    ],
    ['an added paragraph', { to: span([415, 1], [415, 60]) }, 'line 415'],
    [
      'an added paragraph that ends where its last line does',
      { to: span([415, 1], [417, 1]) },
      'lines 415–416',
    ],
    ['a removed paragraph', { from: span([301, 1], [304, 20]) }, 'was on lines 301–304'],
  ])('%s', (_name, address, words) => {
    expect(linePlace(address)).toBe(words);
  });

  it('says nothing when no place was sent', () => {
    expect(linePlace(undefined)).toBeNull();
    expect(linePlace({})).toBeNull();
  });
});

describe('a document row with a line and character', () => {
  const PLAIN = '- **7A3B** (text): "thirty" → "sixty" — 2026-09-15T10:00:00.000Z';

  it('says it after the id', () => {
    expect(formatDocumentRow(DocumentChangeRowSchema.parse(served(MOVED)))).toBe(
      '- **7A3B**, line 412:18 → 415:18 (text): "thirty" → "sixty" — ' +
        '2026-09-15T10:00:00.000Z',
    );
  });

  it('reads as before without one', () => {
    expect(formatDocumentRow(DocumentChangeRowSchema.parse(served()))).toBe(PLAIN);
  });

  it('drops one that does not read whole, and keeps the row', () => {
    // Half of it kept would read "line 415", which is an added paragraph.
    const broken = { ...MOVED, from: { start: { line: 'x', char: 18 } } };
    expect(formatDocumentRow(DocumentChangeRowSchema.parse(served(broken)))).toBe(PLAIN);
  });
});
