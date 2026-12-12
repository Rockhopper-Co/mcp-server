/**
 * ENG-5876 — the two sides of a cell row, as a reader sees the cell.
 *
 * A row used to print each side as the whole stored cell object
 * (`{"f":…,"t":"n","v":…,"w":…,"z":…}`), two per row, so a 200-row page of a
 * finance model ran to 66,702 characters and Claude Code refused to inline
 * it. The number format (`z`) and the type tag (`t`) tell a reader nothing; the
 * formula repeats on both sides of a recalculated cell. So a side is now the
 * DISPLAYED value (`w`, then `formattedValue`, then `v`), and the formula is
 * added only when it differs between the two sides.
 *
 * The side words are the change log's: frontend `valueSide.ts`.
 */

/**
 * A side that exists and renders to nothing: an emptied paragraph, a blank
 * cell. A CLAIM that the side was empty. Frontend `valueSide.ts!EMPTY_SIDE`.
 */
export const EMPTY_SIDE = '—';

/**
 * A side the ledger stored no value for. Not the same fact as an empty side.
 * Frontend `valueSide.ts!UNCAPTURED_SIDE`.
 */
export const UNCAPTURED_SIDE = 'Not recorded';

/** Frontend `valueSide.ts!rendersToNothing`. */
export const rendersToNothing = (value: unknown): boolean =>
  value === null || value === undefined || !/\S/.test(String(value));

/** A stored cell object (`{ v, w, f, … }`), as opposed to a bare value. */
const isStoredCell = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/** The fields a cell shows, most-displayed first. */
const DISPLAY_KEYS = ['w', 'formattedValue', 'v'] as const;

/**
 * One side's formula as written in the cell (`=…`): undefined when the side
 * was not recorded, null when it holds no formula.
 */
function formulaOf(value: unknown): string | null | undefined {
  if (value === null || value === undefined) return undefined;
  if (!isStoredCell(value)) return null;
  const f = value.f;
  if (rendersToNothing(f)) return null;
  const text = String(f);
  return text.startsWith('=') ? text : `=${text}`;
}

/**
 * One side of a cell row. Absent → `Not recorded`; the displayed value when
 * the cell kept one; the formula when it kept nothing else; otherwise `—`.
 */
function cellSide(value: unknown): string {
  if (value === null || value === undefined) return UNCAPTURED_SIDE;
  if (!isStoredCell(value)) {
    return rendersToNothing(value) ? EMPTY_SIDE : JSON.stringify(value);
  }
  const shown = DISPLAY_KEYS.map((key) => value[key]).find(
    (v) => !rendersToNothing(v),
  );
  if (shown !== undefined) return JSON.stringify(shown);
  return formulaOf(value) ?? EMPTY_SIDE;
}

const formulaWord = (formula: string | null | undefined): string =>
  formula === undefined ? UNCAPTURED_SIDE : (formula ?? EMPTY_SIDE);

/**
 * `before → after`, then `, formula before → after` only when the formulas
 * differ. A side with no formula reads `—`, an unrecorded side `Not recorded`.
 */
export function cellSides(oldValue: unknown, newValue: unknown): string {
  const sides = `${cellSide(oldValue)} → ${cellSide(newValue)}`;
  const from = formulaOf(oldValue);
  const to = formulaOf(newValue);
  if ((from ?? null) === (to ?? null)) return sides;
  return `${sides}, formula ${formulaWord(from)} → ${formulaWord(to)}`;
}
