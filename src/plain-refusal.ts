import { parseErrorField } from './api-error.js';
import { updateNeededMessage } from './client-identity.js';
import { unknownFieldsMessage } from './unknown-fields.js';

/** A refusal from the app is JSON; one from the firewall in front of it is a page. */
const IS_HTML_PAGE = /^\s*<(?:!doctype html|html)[\s>]/i;

const FIREWALL_REFUSED =
  "Rockhopper's firewall refused this request before Rockhopper saw it. " +
  'The text sent is too long, or looks like an attack: a link with an IP address, ' +
  '"localhost", a script tag or "../" can do that. It is not about permissions. ' +
  'Try again with shorter or different words.';

/**
 * The code this client gives a firewall refusal, which has none of its own.
 * Without one a read tool words it as an unknown id (`unknown-id.ts`).
 */
export const FIREWALL_REFUSED_CODE = 'firewall_refused';

const isFirewallRefusal = (status: number, body: string): boolean =>
  status === 403 && IS_HTML_PAGE.test(body);

/** The code in a refusal's body, or the firewall's, else null. */
export const refusalCode = (status: number, body: string): string | null =>
  isFirewallRefusal(status, body)
    ? FIREWALL_REFUSED_CODE
    : parseErrorField(body, 'code');

/**
 * What to say in place of a raw HTTP error, or null when the raw error is the
 * best there is. Tools print an error's message as it is, so each stands alone.
 */
export const plainRefusal = (status: number, body: string): string | null =>
  updateNeededMessage(status, body) ??
  unknownFieldsMessage(body) ??
  // ENG-11428: the load balancer's firewall answered.
  (isFirewallRefusal(status, body) ? FIREWALL_REFUSED : null);
