/**
 * Text a person typed, printed so that it cannot pass for the server's own.
 *
 * An answer is a list with one line per row, so a line break inside a comment,
 * a name or a formula would start a row nobody recorded.
 */

/** Every control character, and the two Unicode line separators. */
const BREAKS_A_LINE = /[\p{Cc}\p{Zl}\p{Zp}]/gu;

/** The character as its JSON escape. JSON leaves the later ones as they are. */
function escaped(character: string): string {
  const json = JSON.stringify(character).slice(1, -1);
  if (json !== character) return json;
  return `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`;
}

/** A whole row, or a name inside a sentence, kept on one line. */
export const oneLine = (text: string): string =>
  text.replace(BREAKS_A_LINE, escaped);

/**
 * A comment, a note or a name as one quoted value, as a cell prints. A name an
 * older backend left out still prints instead of failing the answer.
 */
export const quoted = (text: string): string =>
  oneLine(JSON.stringify(String(text)));
