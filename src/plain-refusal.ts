import { updateNeededMessage } from './client-identity.js';
import { unknownFieldsMessage } from './unknown-fields.js';

/** A refusal from the app is JSON; one from the firewall in front of it is a page. */
const IS_HTML_PAGE = /^\s*<(?:!doctype html|html)[\s>]/i;

const FIREWALL_REFUSED =
  "Rockhopper's firewall refused this request before Rockhopper saw it. " +
  'The text sent is too long, or looks like an attack: a link with an IP address, ' +
  '"localhost", a script tag or "../" can do that. It is not about permissions. ' +
  'Try again with shorter or different words.';

/** ENG-11428: what to say when the load balancer's firewall answered, else null. */
const firewallMessage = (status: number, body: string): string | null =>
  status === 403 && IS_HTML_PAGE.test(body) ? FIREWALL_REFUSED : null;

/**
 * What to say in place of a raw HTTP error, or null when the raw error is the
 * best there is. Tools print an error's message as it is, so each stands alone.
 */
export const plainRefusal = (status: number, body: string): string | null =>
  updateNeededMessage(status, body) ??
  unknownFieldsMessage(body) ??
  firewallMessage(status, body);
