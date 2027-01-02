import { oneLine, quoted } from '../typed-text.js';

/**
 * What `search_drive_files` may say about the answer to its question.
 *
 * The question can reach a person through the client's own picker, and an
 * assistant can fill that picker in by itself. The server receives the same
 * answer either way, so it reports the ANSWER and never says that the user
 * confirmed, read or refused anything.
 */
export const ASK_IF_YOURS =
  'If you gave that answer yourself, ask the user before you go on. ';

export function pickedWords(name: string, note: string): string {
  return (
    `The answer that came back is ${quoted(name)} (${oneLine(note)}). ` +
    ASK_IF_YOURS
  );
}
