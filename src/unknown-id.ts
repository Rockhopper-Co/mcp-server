/**
 * ENG-5904 — how a read tool words a failed read.
 *
 * A mistyped or stale id gets an uncoded 403 from the backend (or a 404),
 * because `FileUserAccessGuard` deliberately answers "unknown id" and "not
 * your file" the same way, so a caller cannot probe which ids exist. Handed
 * the raw `Rockhopper API 403: … {"message":"Forbidden resource"}` text, a
 * model tells its user they lost access when the id was wrong.
 *
 * This keeps that ambiguity and changes only the words: an uncoded 403 or 404
 * says the id may not exist OR may not be accessible, and still names the
 * status so a genuine access bug stays diagnosable from a transcript. A 403 or
 * 404 that carries a backend `code` names a real remedy and is left as it was,
 * as is every other status. Write tools do not use this: their 403s are real
 * permission answers.
 *
 * A `ConvertedOriginalError` (`converted-original.ts`) is the same uncoded
 * refusal already resolved to the converted file's id, so its own answer is
 * kept: it names the id to call again with.
 */
import { RockhopperApiError } from './api-error.js';
import { ConvertedOriginalError } from './converted-original.js';

/** Whether an error is an uncoded 403 or 404 from the Rockhopper API. */
function isUncodedNotVisible(error: unknown): error is RockhopperApiError {
  return (
    error instanceof RockhopperApiError &&
    !(error instanceof ConvertedOriginalError) &&
    (error.status === 403 || error.status === 404) &&
    error.code === null
  );
}

/**
 * The text a read tool answers with when its read threw, prefixed
 * `Failed to <action>: ` as every read tool's answer already is.
 */
export function readFailureText(action: string, error: unknown): string {
  if (isUncodedNotVisible(error)) {
    return (
      `Failed to ${action}: no file, version, review or cell with that id ` +
      `is visible to you (Rockhopper answered ${error.status}). ` +
      'It may not exist, or you may not have access. ' +
      'Call list_files or search_files first to get a valid id, and use only ' +
      'ids a tool returned.'
    );
  }
  const reason = error instanceof Error ? error.message : String(error);
  return `Failed to ${action}: ${reason}`;
}
