/** A path separator, a query or fragment start, a `%`, or a control character. */
const NOT_IN_AN_ID = /[/\\?#%\p{Cc}\p{Cs}]/u;

/** The id as the backend reads it: it decodes a path parameter once. */
function decoded(id: string): string | null {
  try {
    return decodeURIComponent(id);
  } catch {
    return null;
  }
}

/**
 * ENG-11453 — an id as ONE segment of a backend path. Every id in a path goes
 * through here (`path-ids.scan.test.ts` fails on one that does not), so an id
 * cannot add a segment, a dot segment or a query. Throws before any request is
 * made.
 *
 * Not refused: a plain word the backend also serves as a fixed route, such as
 * `archived` (`GET /enrolled-files/archived`, the caller's own list).
 *
 * No provider's id holds a refused character. The rest (`!`, `:`, `,`) is
 * encoded, and an id that arrives encoded (a resource URI's) is not encoded
 * twice.
 */
export function pathId(id: string | number): string {
  const value = decoded(String(id));
  if (
    value === null ||
    value === '' ||
    value === '.' ||
    value === '..' ||
    NOT_IN_AN_ID.test(value)
  ) {
    throw new Error(
      'Invalid id: an id cannot be empty, "." or "..", or contain /, \\, ?, ' +
        '#, % or a control character. The request was not sent. Use an id a ' +
        'tool returned, unchanged.',
    );
  }
  return encodeURIComponent(value);
}
