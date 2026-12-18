import type { ApiClient } from './api-client.js';
import { remediationFor } from './auth/remediation.js';
import type { AuthSource } from './auth/resolve-auth.js';
import { log } from './logger.js';
import type { RegisterToolsOptions } from './tools/index.js';

/**
 * The `/users/me` preflight every stdio launch runs once it holds a token —
 * at startup for a PAT or a stored sign-in, and after approval for a browser
 * sign-in (ENG-5867). Moved out of `cli.ts` unchanged so both paths share it.
 *
 * Returns what decides the tool list; throws whatever `getMe` threw, so the
 * caller chooses how to report it. `toStderr` is the CLI's console: only the
 * command-line entry may write to it (`eslint.config.js`).
 */
export async function runPreflight(
  apiClient: ApiClient,
  toStderr: (message: string) => void,
): Promise<RegisterToolsOptions> {
  const me = await apiClient.getMe();
  // ENG-1756 (plan §9 decision 15): the PAT owner IS the human driving this
  // local agent — reuse the preflight to declare them, so every write carries
  // `X-Driving-Human` and the backend's anonymous-agent-write admission
  // never fires for this client.
  //
  // ENG-4220: the backend does NOT resolve the owner itself. The guard reads
  // `request.userPlatformId` (`jwt-or-api-key.guard.ts:233`), the PAT
  // middleware sets that from `User.getPlatformId()`
  // (`pat-auth.middleware.ts:132`), and that method IS `msId || googleId`
  // (`user.entity.ts:371-373`) — the same two fields read on the line below.
  // So an account linked to neither provider 403s on EVERY write.
  //
  // This client deliberately does NOT send `internalId` instead. The value
  // lands in `driving_human_platform_id`, and the only readers of that column
  // match `User.msId`/`googleId` exactly (`users.service.ts:361-364`,
  // `actor-names.ts:44`) — an internal id there would be an attribution no
  // reader can resolve, on a financial audit trail. Admitting the write is a
  // backend change; the client's job is to say so before the first tool call
  // fails opaquely.
  const drivingHumanPlatformId = me?.msId ?? me?.googleId ?? null;
  apiClient.setDrivingHuman(drivingHumanPlatformId);
  if (drivingHumanPlatformId === null) {
    log.warn(
      { event: 'driving_human_unresolvable', internalId: me?.internalId },
      'driving_human_unresolvable',
    );
    // stderr, not a tool result: a tool result is read by the model and by
    // nobody else, and this is the person's problem to fix, not the model's.
    toStderr(
      'Warning: this Rockhopper account is not linked to Microsoft or Google, ' +
        'so every write will be refused with "no resolvable driving human" (403).\n' +
        'Reads still work. To enable writes, link a Microsoft or Google account ' +
        'in Rockhopper Settings, then restart this MCP server.',
    );
  }
  // ENG-2208: the scope the token reports about ITSELF (ENG-2205 put it on the
  // preflight response). Left undefined by a backend older than that, and by
  // any non-PAT principal — both of which the allow-list in `tools/index.ts`
  // denies. ENG-2212: `patScopes` are the write families the token holds;
  // absent against a backend older than ENG-2211, where the coarse scope
  // decides.
  return { scope: me?.patScope, capabilities: me?.patScopes };
}

/**
 * ENG-2208: once the preflight has succeeded, a 401 means the token died
 * mid-session. Report it once on stderr — the only channel a stdio server has
 * to the human — instead of leaving it as an error string inside a tool result
 * that only the model ever reads.
 */
export function reportExpiryOnStderr(
  apiClient: ApiClient,
  source: AuthSource,
  toStderr: (message: string) => void,
): void {
  apiClient.setAuthExpiredHandler(() => {
    log.warn({ event: 'auth_failed', reason: 'expired_mid_session' }, 'auth_failed');
    toStderr(
      'Error: Rockhopper rejected the token (401) — it expired or was revoked ' +
        `after this server started. ${remediationFor(source)}`,
    );
  });
}
