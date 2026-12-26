import { parseErrorField } from './api-error.js';
import { STRICT_SURFACES } from './strict-surfaces.js';

/** The backend's refusal code. Decide on this, never on the 412 alone. */
export const UNKNOWN_FIELDS_CODE = 'UNKNOWN_FIELDS';

const isOn = (surface: string): boolean =>
  Object.entries(STRICT_SURFACES).some(([name, on]) => on && name === surface);

/** `X-Strict-Fields: 1` for a surface that is on, else nothing. */
export const strictFieldsHeaders = (surface: string): Record<string, string> =>
  isOn(surface) ? { 'X-Strict-Fields': '1' } : {};

function refusedFields(body: string): string[] {
  const parsed: unknown = JSON.parse(body);
  if (parsed === null || typeof parsed !== 'object') return [];
  const fields: unknown = 'fields' in parsed ? parsed.fields : undefined;
  if (!Array.isArray(fields)) return [];
  return fields.filter((name: unknown) => typeof name === 'string');
}

/**
 * What to say when the backend refused a write because it does not know a field
 * yet, else null. Tools print an error's message as it is, so this stands alone,
 * with no status or JSON around it.
 */
export function unknownFieldsMessage(body: string): string | null {
  // A code was read, so the body is JSON.
  if (parseErrorField(body, 'code') !== UNKNOWN_FIELDS_CODE) return null;
  const fields = refusedFields(body);
  const named = fields.length
    ? ` It does not know: ${fields.join(', ')}.`
    : '';
  return (
    'Rockhopper did not save this, because its server cannot store all of it ' +
    `yet.${named} Nothing was changed. Do not tell the user it was saved. ` +
    'Rockhopper may be updating, so try again in a few minutes.'
  );
}
