/**
 * ENG-5875 — what an administrator does to approve Rockhopper, written out
 * because the administrator usually has no Rockhopper account and the
 * documentation site refuses anyone without one. The task pane shows the same
 * steps (ENG-4036).
 *
 * Portal steps, not the one-click approval link: that link needs the app id,
 * which differs per environment and which this server does not hold.
 */
export const ADMIN_CONSENT_STEPS =
  'Ask the user to send their IT administrator these steps: ' +
  '1. In the Microsoft Entra admin center, open Enterprise applications. ' +
  '2. Select Rockhopper Inc., then Permissions. ' +
  '3. Choose Grant admin consent, review what is listed, and accept. ' +
  'This needs a Global Administrator or Privileged Role Administrator.';
