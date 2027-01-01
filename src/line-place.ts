/**
 * ENG-11702 — where a paragraph's change is, by line and character counted from
 * the start of the document, in the words the change log uses.
 *
 * MIRRORED, NOT IMPORTED, as `change-row-vocabulary.ts` is: frontend
 * `packages/shared-ui/src/components/ChangeLog/lineLocation.ts`. Rockhopper
 * works the place out; this only says it, and says nothing when none was sent.
 */
import type { LineCharAddress, LineCharPoint, LineCharSpan } from './types.js';

/** What the numbers mean, for the two tools whose answers carry them. */
export const LINE_PLACE_HELP =
  'A paragraph can also say where it is, as line:character counted from the ' +
  'start of the document: `line 415:18`, or `line 412:18 → 415:18` when it ' +
  'was at a different place before the change. ';

const at = ({ line, char }: LineCharPoint): string =>
  `${String(line)}:${String(char)}`;

/** A whole paragraph's lines. `end` is just past its last character. */
function linesOf({ start, end }: LineCharSpan): string {
  const last =
    end.char === 1 && end.line > start.line ? end.line - 1 : end.line;
  return last === start.line
    ? `line ${String(start.line)}`
    : `lines ${String(start.line)}–${String(last)}`;
}

/** The place, or null when none was sent. */
export function linePlace(address: LineCharAddress | undefined): string | null {
  const { from, to } = address ?? {};
  if (from && to) {
    const [was, now] = [at(from.start), at(to.start)];
    return was === now ? `line ${now}` : `line ${was} → ${now}`;
  }
  if (to) return linesOf(to);
  return from ? `was on ${linesOf(from)}` : null;
}
