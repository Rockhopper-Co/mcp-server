/**
 * The words for the name on a change, and for how the change was made.
 *
 * A name is the ACCOUNT a change was saved under. It does not say whether a
 * person or AI made the change, so no change row says "by" a name: an
 * assistant repeats that as "this person made it". "By" stays only where it is
 * a fact, such as who made a version or asked for a review.
 */

/** The sentence that ends every answer in which a change names an account. */
export const ACCOUNT_NAME_NOTE =
  'A name is the account a change was saved under. It does not say whether a ' +
  'person or AI made the change.';

/**
 * The account of one change in words, or null when none is named.
 *
 * `saved`: one save holds the change. `last_saver`: no single save does, and
 * this account saved the version last. Absent (an older Rockhopper), or a
 * value this build does not know: the bare account, which is true of any.
 */
export function accountWords(
  name: string | null | undefined,
  basis: string | null | undefined,
): string | null {
  if (!name) return null;
  if (basis === 'saved') return `saved under ${name}'s account`;
  if (basis === 'last_saver') {
    return `in a version last saved under ${name}'s account`;
  }
  return `account: ${name}`;
}

/** The same words as a clause of a change row, or nothing. */
export function accountClause(
  name: string | null | undefined,
  basis: string | null | undefined,
): string {
  const words = accountWords(name, basis);
  return words === null ? '' : ` — ${words}`;
}

/** The note, when any of the names an answer prints is an account. */
export function accountNote(
  names: ReadonlyArray<string | null | undefined>,
): string | null {
  return names.some(Boolean) ? ACCOUNT_NAME_NOTE : null;
}

/** The note as the last paragraph of an answer, or nothing. */
export function accountNoteSuffix(
  names: ReadonlyArray<string | null | undefined>,
): string {
  const note = accountNote(names);
  return note === null ? '' : `\n\n${note}`;
}

const NOT_RECORDED = 'how it changed was not recorded';

/**
 * A stored cause in words. The two AI-named causes are older values that do
 * not say how the cell was edited, and are no proof that AI made the change.
 */
const CAUSE_WORDS = new Map([
  ['human_direct', 'edited directly'],
  ['human_via_ai_accepted', NOT_RECORDED],
  ['ai_auto', NOT_RECORDED],
  ['import', 'imported'],
  ['system_recalc', 'updated from formula'],
  ['system_revert', 'restored to an earlier value'],
  ['external_refresh', 'updated by a data connection'],
  ['reconcile_repair', NOT_RECORDED],
  ['reconstructed', NOT_RECORDED],
]);

/** The cause in words; one this build does not know, with its underscores as spaces. */
export function causeWords(cause: string): string {
  return CAUSE_WORDS.get(cause) ?? cause.replaceAll('_', ' ');
}
