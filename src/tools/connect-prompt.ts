import {
  MICROSOFT_LINK,
  SAME_ACCOUNT_TEXT,
  statusToolName,
  type AccountLinkProvider,
} from '../account-link-providers.js';

/**
 * What `search_drive_files` tells the model when the user has no delegated
 * grant for `link`'s provider (Microsoft unless named, ENG-6414).
 */
export function connectPrompt(
  authorizeUrl: string,
  expiresAt: string,
  link: AccountLinkProvider = MICROSOFT_LINK,
): string {
  return (
    `Rockhopper cannot look at this user's ${link.label} files until they ` +
    `connect their ${link.label} account. Give them this link to open ` +
    `themselves — it expires at ${expiresAt}:\n\n${authorizeUrl}\n\n` +
    `${SAME_ACCOUNT_TEXT} ` +
    (link.readOnlyConsent
      ? 'Rockhopper asks only to READ their files. '
      : '') +
    `Once they have approved, call \`${statusToolName(link)}\` to confirm, ` +
    'then search again. Do not compose a sign-in link yourself; this one is ' +
    'the only valid one.'
  );
}
