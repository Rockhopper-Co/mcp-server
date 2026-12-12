import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { RockhopperApiError } from '../../api-client.js';
import { SearchBudget, createConfirmationCodec } from '../../drive-search.js';
import { registerDriveSearchTool } from '../../tools/drive-search.js';
import { registerTools } from '../../tools/index.js';
import { createMockApiClient, createMockMcpServer } from './test-helpers.js';

/**
 * ENG-2204 (plan 13 / SP08) — the half of ENG-1647 ENG-2200 did not fix.
 *
 * The specs that matter here are the negative ones. A happy path proves a
 * search returns files; it proves nothing about the two properties the ticket
 * is actually about:
 *
 * - a confirmation may only ever name a file THIS session's search returned,
 *   so a model that has read a hostile file name cannot conjure identifiers
 *   and have the tool bless them, and
 * - the per-session cap must refuse BEFORE the network call, because a cap
 *   that discards an answer already fetched has capped nothing.
 *
 * Both are written so that deleting the guard turns them red. Verified by
 * deleting each one — see the file's Progress note in the pull request.
 */

type Api = ReturnType<typeof createMockApiClient>;

interface ToolResult {
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
  resultType?: string;
  inputRequests?: Record<string, unknown>;
  requestState?: string;
}

type Handler = (
  args: Record<string, unknown>,
  ctx?: unknown,
) => Promise<ToolResult>;

function handlerFor(api: Api, budget?: SearchBudget): Handler {
  const server = createMockMcpServer();
  registerDriveSearchTool(server as never, api as never, { budget });
  const call = server.registerTool.mock.calls.find(
    (c) => c[0] === 'search_drive_files',
  );
  return call?.[2] as Handler;
}

/** The JSON object every answer carries so a model can branch without prose. */
function outcomeOf(result: ToolResult): string {
  const line = result.content[0].text.split('\n').at(-1) ?? '{}';
  return (JSON.parse(line) as { outcome: string }).outcome;
}

function detailOf(result: ToolResult): Record<string, unknown> {
  const line = result.content[0].text.split('\n').at(-1) ?? '{}';
  return JSON.parse(line) as Record<string, unknown>;
}

/** A 2026-07-28 request envelope, exactly as the stdio e2e spec sends one. */
const MODERN_CTX = {
  mcpReq: {
    envelope: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' },
    requestState: () => undefined,
  },
};

/** The retry a 2026-07-28 client sends once the user has answered the picker. */
function retryCtx(state: string, content: unknown, action = 'accept') {
  return {
    mcpReq: {
      envelope: MODERN_CTX.mcpReq.envelope,
      requestState: () => state,
      inputResponses: { confirm_file: { action, content } },
    },
  };
}

describe('search_drive_files registration', () => {
  it('rides the read floor — a read-only token can find an un-enrolled file', () => {
    const server = createMockMcpServer();
    registerTools(server as never, createMockApiClient() as never, {
      scope: 'read-only',
    });
    expect(server.registerTool.mock.calls.map((c) => c[0])).toContain(
      'search_drive_files',
    );
  });

  it('tells the model to confirm with the user before enrolling', () => {
    const server = createMockMcpServer();
    registerDriveSearchTool(server as never, createMockApiClient() as never);
    const spec = server.registerTool.mock.calls[0][1] as {
      description: string;
      annotations: { readOnlyHint: boolean };
    };
    expect(spec.description).toContain(
      'Confirm the file with the user before enrolling it',
    );
    expect(spec.description).toContain('enroll_file');
    expect(spec.annotations.readOnlyHint).toBe(true);
  });

  it('takes no authorize URL, so a model can never aim the consent', () => {
    const server = createMockMcpServer();
    registerDriveSearchTool(server as never, createMockApiClient() as never);
    const spec = server.registerTool.mock.calls[0][1] as {
      inputSchema: { shape: Record<string, unknown> };
    };
    expect(Object.keys(spec.inputSchema.shape)).toEqual([
      'query',
      'scope',
      // ENG-4958 — which storage to search. An ENUM of two literals, not a
      // URL and not free text: the point of this assertion is that no input
      // here can aim a network call anywhere the model chooses.
      'provider',
      'limit',
      'confirm_index',
      'confirm_token',
    ]);
  });
});

describe('search_drive_files — finding candidates', () => {
  it('returns every match with its enrolment state and never picks one', async () => {
    const api = createMockApiClient();
    const result = await handlerFor(api)({ query: 'Becklar' });

    expect(outcomeOf(result)).toBe('candidates');
    const text = result.content[0].text;
    // BOTH matches, because presenting one of two is the ENG-1647 failure.
    expect(text).toContain('Becklar_RMR_Model.xlsx');
    expect(text).toContain('Becklar_RMR_Model_OLD.xlsx');
    expect(text).toContain('not in Rockhopper yet');
    expect(text).toContain('already in Rockhopper');
    expect(text).toContain('DO NOT enroll any of these yet');
    expect(detailOf(result).candidateCount).toBe(2);
  });

  it('says an empty answer is an empty answer, not a failure', async () => {
    const api = createMockApiClient();
    api.searchDriveFiles.mockResolvedValue({ scope: 'search', items: [] });
    const result = await handlerFor(api)({ query: 'nothing' });
    expect(outcomeOf(result)).toBe('no_matches');
    expect(result.isError).toBeUndefined();
    expect(result.content[0].text).toContain('did not fail');
  });

  it('never tells a caller to retry the route that just came back empty', async () => {
    // ENG-2792. The two empty answers have DIFFERENT remedies — a name miss
    // means try another name, an empty `recent` means that route holds
    // nothing — and one shared string sent the caller back round the loop it
    // had just run. The assertion is on the round trip, not on the wording:
    // whatever the message says, it may not name the scope it was called with.
    const api = createMockApiClient();
    api.searchDriveFiles.mockResolvedValue({ scope: 'recent', items: [] });
    const result = await handlerFor(api)({ scope: 'recent' });
    const text = result.content[0].text;

    expect(outcomeOf(result)).toBe('no_matches');
    expect(result.isError).toBeUndefined();
    expect(text).not.toContain('scope="recent"');
    // It has to say WHICH list is empty, and name a way out that is not the
    // one just taken: search by name, or take a link from the user.
    expect(text).toMatch(/recent/i);
    expect(text).toContain('scope="search"');
    expect(text).toContain('enroll_file');
  });

  it('still points a failed NAME search at the recent list', async () => {
    // The other half of ENG-2792: splitting the message must not cost the
    // name-search branch its escape hatch.
    const api = createMockApiClient();
    api.searchDriveFiles.mockResolvedValue({ scope: 'search', items: [] });
    const result = await handlerFor(api)({ query: 'nothing' });
    expect(result.content[0].text).toContain('scope="recent"');
  });

  it('defaults to a modest page rather than the backend maximum', async () => {
    const api = createMockApiClient();
    await handlerFor(api)({ query: 'Becklar' });
    expect(api.searchDriveFiles).toHaveBeenCalledWith({
      q: 'Becklar',
      scope: undefined,
      limit: 10,
    });
  });
});

describe('search_drive_files — the confirmation gate', () => {
  it('hands back the identifiers only for the candidate the user picked', async () => {
    const api = createMockApiClient();
    const handler = handlerFor(api);
    const found = await handler({ query: 'Becklar' });
    const token = detailOf(found).confirmToken as string;

    const confirmed = await handler({ confirm_index: 2, confirm_token: token });
    expect(outcomeOf(confirmed)).toBe('confirmed');
    expect(detailOf(confirmed)).toMatchObject({
      name: 'Becklar_RMR_Model_OLD.xlsx',
      driveMsId: 'drive-9',
      msId: 'ms-item-10',
    });
    // A read tool that enrolled would be duplicating `enroll_file`'s logic,
    // including the share_with question. It hands over identifiers instead.
    expect(api.createEnrolledFile).not.toHaveBeenCalled();
    expect(api.enrollFileSharedWith).not.toHaveBeenCalled();
  });

  it('refuses a token this session never issued', async () => {
    const api = createMockApiClient();
    const handler = handlerFor(api);
    await handler({ query: 'Becklar' });

    const forged = await handler({ confirm_index: 1, confirm_token: 'forged' });
    expect(outcomeOf(forged)).toBe('unknown_candidate');
    expect(forged.isError).toBe(true);
    expect(api.createEnrolledFile).not.toHaveBeenCalled();
  });

  it('refuses a position outside the list it offered', async () => {
    const api = createMockApiClient();
    const handler = handlerFor(api);
    const found = await handler({ query: 'Becklar' });
    const token = detailOf(found).confirmToken as string;

    for (const confirm_index of [3, -1, 99]) {
      const result = await handler({ confirm_index, confirm_token: token });
      expect(outcomeOf(result)).toBe('unknown_candidate');
    }
  });

  it('enrols nothing when the user declines', async () => {
    const api = createMockApiClient();
    const handler = handlerFor(api);
    const found = await handler({ query: 'Becklar' });
    const token = detailOf(found).confirmToken as string;

    const declined = await handler({
      confirm_index: 0,
      confirm_token: token,
    });
    expect(outcomeOf(declined)).toBe('declined');
    expect(declined.isError).toBeUndefined();
    expect(api.createEnrolledFile).not.toHaveBeenCalled();
  });

  it('does not re-run the search when a confirmation arrives', async () => {
    const api = createMockApiClient();
    const handler = handlerFor(api);
    const found = await handler({ query: 'Becklar' });
    const token = detailOf(found).confirmToken as string;
    await handler({ confirm_index: 1, confirm_token: token });
    expect(api.searchDriveFiles).toHaveBeenCalledTimes(1);
  });
});

describe('search_drive_files — the per-session breadth cap', () => {
  it('stops searching once the session ceiling is reached', async () => {
    const api = createMockApiClient();
    const handler = handlerFor(api, new SearchBudget(2));

    expect(outcomeOf(await handler({ query: 'a' }))).toBe('candidates');
    expect(outcomeOf(await handler({ query: 'b' }))).toBe('candidates');
    const capped = await handler({ query: 'c' });

    expect(outcomeOf(capped)).toBe('search_limit_reached');
    expect(capped.isError).toBe(true);
    // The load-bearing assertion: the third request never reached Microsoft.
    // A cap that fetched and then discarded would leave this at 3 and would
    // have enumerated the drive anyway.
    expect(api.searchDriveFiles).toHaveBeenCalledTimes(2);
  });

  it('does not restore itself, so waiting buys nothing', async () => {
    const api = createMockApiClient();
    const handler = handlerFor(api, new SearchBudget(1));
    await handler({ query: 'a' });
    for (let i = 0; i < 5; i += 1) {
      expect(outcomeOf(await handler({ query: 'b' }))).toBe(
        'search_limit_reached',
      );
    }
    expect(api.searchDriveFiles).toHaveBeenCalledTimes(1);
  });

  it('still lets a confirmation through after the cap is reached', async () => {
    const api = createMockApiClient();
    const handler = handlerFor(api, new SearchBudget(1));
    const found = await handler({ query: 'Becklar' });
    const token = detailOf(found).confirmToken as string;
    // Capping DISCOVERY must not strand a user mid-question: the answer they
    // are about to give is about a list they have already been shown.
    expect(
      outcomeOf(await handler({ confirm_index: 1, confirm_token: token })),
    ).toBe('confirmed');
  });

  it('applies the default ceiling when no budget is supplied', async () => {
    const api = createMockApiClient();
    const handler = handlerFor(api);
    for (let i = 0; i < 20; i += 1) {
      expect(outcomeOf(await handler({ query: `q${i}` }))).toBe('candidates');
    }
    expect(outcomeOf(await handler({ query: 'one too many' }))).toBe(
      'search_limit_reached',
    );
  });
});

describe('search_drive_files — no connected Microsoft account', () => {
  it('returns the link the BACKEND built, never one composed here', async () => {
    const api = createMockApiClient();
    api.searchDriveFiles.mockRejectedValue(
      new RockhopperApiError(403, 'connect first', 'NO_DELEGATED_TOKEN'),
    );
    const result = await handlerFor(api)({ query: 'Becklar' });

    expect(outcomeOf(result)).toBe('microsoft_not_connected');
    expect(api.beginMicrosoftConnect).toHaveBeenCalled();
    expect(result.content[0].text).toContain(
      'https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize?client_id=real-client',
    );
    expect(result.content[0].text).toContain(
      'Do not compose a sign-in link yourself',
    );
  });

  it('points at connect_microsoft when even the link cannot be minted', async () => {
    const api = createMockApiClient();
    api.searchDriveFiles.mockRejectedValue(
      new RockhopperApiError(403, 'connect first', 'NO_DELEGATED_TOKEN'),
    );
    api.beginMicrosoftConnect.mockRejectedValue(new Error('down'));
    const result = await handlerFor(api)({ query: 'Becklar' });

    expect(outcomeOf(result)).toBe('microsoft_not_connected');
    expect(result.content[0].text).toContain('connect_microsoft');
  });
});

/**
 * ENG-6412 — a Google caller with no stored grant gets the GOOGLE remedy.
 *
 * The backend refuses both providers with the same coarse
 * `NO_DELEGATED_TOKEN`, and the tool used to answer every one with a
 * Microsoft sign-in link and `microsoft_link_status` — neither of which can
 * connect a Google account.
 */
describe('search_drive_files — no connected Google account', () => {
  const GOOGLE_REMEDY =
    'Rockhopper has no connection to this Google account. Connect ' +
    'Google Drive in Settings to search it.';
  const googleRefusal = () =>
    new RockhopperApiError(
      403,
      `Rockhopper API 403: Forbidden — ${JSON.stringify({ message: GOOGLE_REMEDY })}`,
      'NO_DELEGATED_TOKEN',
      null,
      GOOGLE_REMEDY,
    );

  // ENG-6414 — the remedy is now `connect_google`'s link, built by the backend,
  // exactly as the Microsoft lane hands back `connect_microsoft`'s.
  it('answers google_not_connected with the backend-built Google link', async () => {
    const api = createMockApiClient();
    api.searchDriveFiles.mockRejectedValue(googleRefusal());
    const result = await handlerFor(api)({ query: 'Becklar', provider: 'google' });
    const text = result.content[0].text;

    expect(outcomeOf(result)).toBe('google_not_connected');
    expect(api.beginGoogleConnect).toHaveBeenCalledTimes(1);
    expect(api.beginMicrosoftConnect).not.toHaveBeenCalled();
    expect(text).toContain(
      'https://accounts.google.com/o/oauth2/v2/auth?client_id=real-google-client',
    );
    expect(text).toContain('`google_link_status`');
    expect(text).toContain('Do not compose a sign-in link yourself');
    expect(text).not.toContain('Settings');
    expect(text).not.toContain('login.microsoftonline.com');
    expect(text).not.toContain('microsoft_link_status');
    expect(text).not.toContain('Microsoft');
  });

  it('names connect_google, with the backend remedy, when no link can be minted', async () => {
    const api = createMockApiClient();
    api.searchDriveFiles.mockRejectedValue(googleRefusal());
    api.beginGoogleConnect.mockRejectedValue(new Error('down'));
    const result = await handlerFor(api)({ query: 'Becklar', provider: 'google' });
    const text = result.content[0].text;

    expect(outcomeOf(result)).toBe('google_not_connected');
    expect(result.isError).toBe(true);
    expect(text).toContain(GOOGLE_REMEDY);
    expect(text).toContain('`connect_google`');
    expect(text).not.toContain('connect_microsoft');
  });

  it('still names connect_google when the backend sent no message', async () => {
    const api = createMockApiClient();
    api.searchDriveFiles.mockRejectedValue(
      new RockhopperApiError(403, 'no token', 'NO_DELEGATED_TOKEN'),
    );
    api.beginGoogleConnect.mockRejectedValue(new Error('down'));
    const result = await handlerFor(api)({ query: 'Becklar', provider: 'google' });

    expect(outcomeOf(result)).toBe('google_not_connected');
    expect(api.beginMicrosoftConnect).not.toHaveBeenCalled();
    expect(result.content[0].text).toContain('`connect_google`');
    expect(result.content[0].text).not.toContain('login.microsoftonline.com');
  });

  it('leaves an explicit provider="microsoft" on the Microsoft connect link', async () => {
    const api = createMockApiClient();
    api.searchDriveFiles.mockRejectedValue(
      new RockhopperApiError(403, 'connect first', 'NO_DELEGATED_TOKEN'),
    );
    const result = await handlerFor(api)({ query: 'Becklar', provider: 'microsoft' });

    expect(outcomeOf(result)).toBe('microsoft_not_connected');
    expect(api.beginMicrosoftConnect).toHaveBeenCalled();
  });
});

/**
 * ENG-2614 — the three tenant states, from the assistant's side.
 *
 * All three arrive as HTTP 403 with the same coarse `NO_DELEGATED_TOKEN`
 * code, so only the fine `reason` tells them apart. Getting this wrong is
 * not a cosmetic copy bug: it hands a user who cannot consent a link to a
 * Microsoft screen that refuses them, then offers the same link again.
 */
describe('search_drive_files — the three tenant consent states', () => {
  function refusal(reason: string) {
    return new RockhopperApiError(
      403,
      'no delegated token',
      'NO_DELEGATED_TOKEN',
      reason,
    );
  }

  it('never consented: names the administrator and offers NO connect link', async () => {
    const api = createMockApiClient();
    api.searchDriveFiles.mockRejectedValue(refusal('CONSENT_REQUIRED'));
    const result = await handlerFor(api)({ query: 'Becklar' });

    expect(outcomeOf(result)).toBe('microsoft_admin_approval_required');
    // The link is the loop. Minting one here sends the user to a Microsoft
    // screen that refuses them and returns them to this exact answer.
    expect(api.beginMicrosoftConnect).not.toHaveBeenCalled();
    const text = result.content[0].text;
    expect(text).toContain('administrator');
    expect(text).toContain('In the Microsoft Entra admin center, open Enterprise applications.');
    expect(text).toContain('Select Rockhopper Inc., then Permissions.');
    expect(text).toContain('Choose Grant admin consent');
    expect(text).toContain('Global Administrator or Privileged Role Administrator');
    expect(text).not.toContain('login.microsoftonline.com');
    // A model told only "could not connect" offers to try again, and every
    // retry is another dead end for the user.
    expect(text).toContain('Do not retry');
  });

  it('consented but never linked: the ordinary connect link, unchanged', async () => {
    const api = createMockApiClient();
    api.searchDriveFiles.mockRejectedValue(refusal('NO_DELEGATED_TOKEN'));
    const result = await handlerFor(api)({ query: 'Becklar' });

    expect(outcomeOf(result)).toBe('microsoft_not_connected');
    expect(api.beginMicrosoftConnect).toHaveBeenCalled();
  });

  it('revoked after the fact: reconnect, NOT ask an administrator', async () => {
    // The state nobody writes a test for. The tenant DID approve
    // Rockhopper, so an administrator has nothing left to do — the user's
    // own grant died and only the user can revive it. Sending them to IT
    // here wastes an administrator's time and does not fix anything.
    const api = createMockApiClient();
    api.searchDriveFiles.mockRejectedValue(
      refusal('DELEGATED_TOKEN_REJECTED'),
    );
    const result = await handlerFor(api)({ query: 'Becklar' });

    expect(outcomeOf(result)).toBe('microsoft_not_connected');
    expect(api.beginMicrosoftConnect).toHaveBeenCalled();
    expect(result.content[0].text).not.toContain('administrator');
  });

  it('a backend that sends no reason at all still gets the connect link', async () => {
    // Every deployment predating the reason field, and the npm package
    // ships on its own clock — an absent reason must read as the old
    // behaviour, not as an administrator problem.
    const api = createMockApiClient();
    api.searchDriveFiles.mockRejectedValue(
      new RockhopperApiError(403, 'no token', 'NO_DELEGATED_TOKEN'),
    );
    expect(outcomeOf(await handlerFor(api)({ query: 'Becklar' }))).toBe(
      'microsoft_not_connected',
    );
  });
});

describe('search_drive_files — confirmation lanes', () => {
  it('asks through input_required on a 2026-07-28 request', async () => {
    const result = await handlerFor(createMockApiClient())(
      { query: 'Becklar' },
      MODERN_CTX,
    );
    expect(result.resultType).toBe('input_required');
    expect(result.inputRequests?.confirm_file).toBeTruthy();
    expect(result.requestState).toBeTruthy();
  });

  it('resolves a retried input_required answer against the signed set', async () => {
    const api = createMockApiClient();
    const handler = handlerFor(api);
    const asked = await handler({ query: 'Becklar' }, MODERN_CTX);

    const retry = await handler(
      { query: 'Becklar' },
      retryCtx(asked.requestState as string, { choice: '1' }),
    );
    expect(outcomeOf(retry)).toBe('confirmed');
    expect(detailOf(retry).msId).toBe('ms-item-9');
    // The retry carries the original query, and must not spend a second search.
    expect(api.searchDriveFiles).toHaveBeenCalledTimes(1);
  });

  /**
   * ENG-2784 — the form has TWO ways to name a file, and the order between
   * them is a decision, not an accident.
   *
   * `tools.drive-search.picker.test.ts` proves a pasted link is handed back,
   * but only alongside `choice: "none"` — where nothing competes with it. The
   * ordering the handler actually implements is that a link beats a PICKED
   * ROW, on the reasoning that someone who typed the address means that file.
   * Reverse it and a user who pastes a link after mis-clicking row 1 gets row
   * 1 enrolled, and every spec still passes.
   */
  it('takes the pasted link over the row the user also clicked', async () => {
    const api = createMockApiClient();
    const handler = handlerFor(api);
    const asked = await handler({ query: 'Becklar' }, MODERN_CTX);

    const answered = await handler(
      { query: 'Becklar' },
      retryCtx(asked.requestState as string, {
        choice: '1',
        link: 'https://contoso.sharepoint.com/:x:/r/Docs/Q3.xlsx',
      }),
    );

    expect(outcomeOf(answered)).toBe('link_supplied');
    expect(detailOf(answered).url).toBe(
      'https://contoso.sharepoint.com/:x:/r/Docs/Q3.xlsx',
    );
    // The row is not smuggled through alongside it: `enroll_file` takes the
    // url OR the id pair, never both, and refuses outright when given both.
    expect(detailOf(answered).msId).toBeUndefined();
    expect(detailOf(answered).driveMsId).toBeUndefined();
  });

  it('ignores a link field that is not an address, and honours the row', async () => {
    // `usableLink` exists so a stray keystroke in the box is not announced to
    // the model as "the user gave us the file". Falling through to the row is
    // the whole point — refusing both would strand a user who typed in the
    // wrong box.
    const api = createMockApiClient();
    const handler = handlerFor(api);
    const asked = await handler({ query: 'Becklar' }, MODERN_CTX);

    const answered = await handler(
      { query: 'Becklar' },
      retryCtx(asked.requestState as string, {
        choice: '2',
        link: 'the one in finance',
      }),
    );

    expect(outcomeOf(answered)).toBe('confirmed');
    expect(detailOf(answered).msId).toBe('ms-item-10');
  });

  it('treats Accept with an empty form as unanswered, not as a rejection', async () => {
    // ENG-2789 made every field optional so Accept could never be refused for
    // an unset field — which makes "accepted, filled in nothing" a REACHABLE
    // state, and it means the user told us nothing. Reporting `declined` here
    // would send the model off to search again for a list nobody read.
    const handler = handlerFor(createMockApiClient());
    const asked = await handler({ query: 'Becklar' }, MODERN_CTX);

    const answered = await handler(
      { query: 'Becklar' },
      retryCtx(asked.requestState as string, {}),
    );

    expect(outcomeOf(answered)).toBe('dismissed');
    expect(answered.isError).toBeUndefined();
    // The candidates are re-listed, because the user still has to pick one.
    expect(answered.content[0].text).toContain('Becklar_RMR_Model.xlsx');
  });

  // ENG-2789 — this spec used to expect `declined` for both actions. That is
  // the defect: a prompt whose candidates were never on screen closed, and the
  // tool reported a decision the user had not made.
  it('treats a closed prompt as unanswered, never as a rejection', async () => {
    const handler = handlerFor(createMockApiClient());
    for (const action of ['decline', 'cancel']) {
      const result = await handler(
        { query: 'Becklar' },
        {
          mcpReq: {
            envelope: MODERN_CTX.mcpReq.envelope,
            requestState: () => 'whatever',
            inputResponses: { confirm_file: { action } },
          },
        },
      );
      expect(outcomeOf(result)).toBe('dismissed');
      expect(result.isError).toBeUndefined();
    }
  });

  /**
   * ENG-2816 — the defect this whole file could not see.
   *
   * Every spec above drives ONE handler for both halves of the round trip, so
   * the candidate set was still in the process that had to answer. The gateway
   * does not work like that: `mcp-handler.ts` builds a fresh server per HTTP
   * request ("Stateless and per-request"), and production runs two replicas
   * (measured 2026-08-19: `rockhopper-production-mcp` desiredCount 2). A
   * confirmation IS a second request. So the set had always been discarded by
   * the time the pick came back, and staging returned `unknown_candidate` to
   * two consecutive real picks on a fresh search.
   *
   * `freshRequestHandler()` per round is the whole point — reuse one handler
   * here and the spec goes green against the broken code.
   */
  describe('ENG-2816 — a confirmation survives a stateless round trip', () => {
    function freshRequestHandler(): Handler {
      return handlerFor(createMockApiClient());
    }

    it('resolves a pick when the retry lands on a different server', async () => {
      const asked = await freshRequestHandler()({ query: 'Becklar' }, MODERN_CTX);
      const retry = await freshRequestHandler()(
        { query: 'Becklar' },
        retryCtx(asked.requestState as string, { choice: '1' }),
      );
      expect(outcomeOf(retry)).toBe('confirmed');
      expect(detailOf(retry).msId).toBe('ms-item-9');
    });

    it('resolves the universal lane across two servers too', async () => {
      const found = await freshRequestHandler()({ query: 'Becklar' });
      const confirmed = await freshRequestHandler()({
        confirm_index: 2,
        confirm_token: detailOf(found).confirmToken as string,
      });
      expect(outcomeOf(confirmed)).toBe('confirmed');
      expect(detailOf(confirmed).msId).toBe('ms-item-10');
    });

    it('answers a STALE prompt against its own list, never the newest one', async () => {
      // The 12:08 case on ENG-2816, and the property that must not be traded
      // away to fix the 17:20 one. A prompt from an earlier `TPE` search was
      // answered after a later search had run. Position 1 must mean position 1
      // of the list the user was LOOKING AT — resolving it against whatever
      // the session searched most recently would enrol a file nobody picked.
      const earlierApi = createMockApiClient();
      earlierApi.searchDriveFiles.mockResolvedValue({
        scope: 'search',
        items: [
          {
            msId: 'ms-tpe',
            driveMsId: 'drive-tpe',
            name: 'TPE_Rollup.xlsx',
            webUrl: 'https://contoso.sharepoint.com/tpe.xlsx',
            lastModifiedAt: null,
            size: 1,
            parentPath: null,
            enrollmentState: 'not_enrolled',
          },
        ],
      });
      const stale = await handlerFor(earlierApi)({ query: 'TPE' }, MODERN_CTX);

      // A later search on a different server, offering a DIFFERENT file first.
      const answered = await freshRequestHandler()(
        { query: 'Becklar' },
        retryCtx(stale.requestState as string, { choice: '1' }),
      );
      expect(outcomeOf(answered)).toBe('confirmed');
      expect(detailOf(answered).msId).toBe('ms-tpe');
      expect(detailOf(answered).msId).not.toBe('ms-item-9');
    });

    it('refuses a state the session never signed, on both lanes', async () => {
      const forgedState = await createConfirmationCodec({
        deriveStateKey: () =>
          createHmac('sha256', 'an-attacker-key').update('x').digest(),
      } as never).mint(
        [
          {
            msId: 'ms-payroll',
            driveMsId: 'drive-payroll',
            name: 'Payroll.xlsx',
            parentPath: null,
            lastModifiedAt: null,
            enrollmentState: 'not_enrolled',
          },
        ],
        {} as never,
      );

      const viaModern = await freshRequestHandler()(
        { query: 'Becklar' },
        retryCtx(forgedState, { choice: '1' }),
      );
      expect(outcomeOf(viaModern)).toBe('unknown_candidate');

      const viaUniversal = await freshRequestHandler()({
        confirm_index: 1,
        confirm_token: forgedState,
      });
      expect(outcomeOf(viaUniversal)).toBe('unknown_candidate');
    });
  });

  it('degrades to the tool-result question when no richer lane exists', async () => {
    const result = await handlerFor(createMockApiClient())({ query: 'Becklar' });
    expect(result.resultType).toBeUndefined();
    expect(outcomeOf(result)).toBe('candidates');
    expect(result.content[0].text).toContain('confirm_token');
  });

  it('falls back to the question when an advertised elicitation throws', async () => {
    const api = createMockApiClient();
    const server = createMockMcpServer();
    (server as unknown as { server: unknown }).server = {
      getClientCapabilities: () => ({ elicitation: {} }),
    };
    registerDriveSearchTool(server as never, api as never);
    const handler = server.registerTool.mock.calls[0][2] as Handler;

    const elicitInput = vi.fn().mockRejectedValue(new Error('unsupported'));
    const result = await handler(
      { query: 'Becklar' },
      { mcpReq: { elicitInput, requestState: () => undefined } },
    );

    expect(elicitInput).toHaveBeenCalled();
    expect(outcomeOf(result)).toBe('candidates');
  });

  it('resolves an accepted elicitation without a second round trip', async () => {
    const api = createMockApiClient();
    const server = createMockMcpServer();
    (server as unknown as { server: unknown }).server = {
      getClientCapabilities: () => ({ elicitation: {} }),
    };
    registerDriveSearchTool(server as never, api as never);
    const handler = server.registerTool.mock.calls[0][2] as Handler;

    const result = await handler(
      { query: 'Becklar' },
      {
        mcpReq: {
          elicitInput: vi
            .fn()
            .mockResolvedValue({ action: 'accept', content: { choice: '2' } }),
          requestState: () => undefined,
        },
      },
    );
    expect(outcomeOf(result)).toBe('confirmed');
    expect(detailOf(result).msId).toBe('ms-item-10');
  });
});

describe('search_drive_files — the remaining refusals', () => {
  it('reports a Microsoft outage as an outage, never as an empty drive', async () => {
    const api = createMockApiClient();
    api.searchDriveFiles.mockRejectedValue(
      new RockhopperApiError(503, 'unavailable', 'DRIVE_SEARCH_UNAVAILABLE'),
    );
    const result = await handlerFor(api)({ query: 'Becklar' });
    expect(outcomeOf(result)).toBe('search_unavailable');
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('not an empty drive');
  });

  it('names the DEPLOYMENT when the backend serves no drive-search route', async () => {
    // This package ships on npm's own clock and `npx` picks up `latest`, so
    // calling a Rockhopper older than the route is a real case. A 404 must not
    // read as "this user has no files" — it is the one refusal whose remedy is
    // "paste a link instead", and nothing checked it reached the tool surface.
    const api = createMockApiClient();
    api.searchDriveFiles.mockRejectedValue(
      new RockhopperApiError(404, 'Cannot GET /drive-files/search'),
    );
    const result = await handlerFor(api)({ query: 'Becklar' });

    expect(outcomeOf(result)).toBe('backend_unsupported');
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('enroll_file');
    expect(result.content[0].text).not.toMatch(/no files|empty/i);
  });

  it('sends the user to the browser bar when Graph withheld the drive id', async () => {
    const api = createMockApiClient();
    api.searchDriveFiles.mockResolvedValue({
      scope: 'search',
      items: [
        {
          msId: 'ms-item-9',
          driveMsId: null,
          name: 'Orphan.xlsx',
          webUrl: null,
          lastModifiedAt: null,
          size: null,
          parentPath: null,
          enrollmentState: 'not_enrolled',
        },
      ],
    });
    const handler = handlerFor(api);
    const found = await handler({ query: 'Orphan' });
    const token = detailOf(found).confirmToken as string;

    const confirmed = await handler({ confirm_index: 1, confirm_token: token });
    // A half-identified file must not be handed to `enroll_file` as a pair:
    // `enroll_file` needs both ids, and inventing the missing one is exactly
    // the wrong-file failure this whole flow exists to stop.
    expect(outcomeOf(confirmed)).toBe('unknown_candidate');
    expect(confirmed.content[0].text).toContain('browser bar');
  });

  it('treats a dismissed elicitation as "no answer", not as an error', async () => {
    const api = createMockApiClient();
    const server = createMockMcpServer();
    (server as unknown as { server: unknown }).server = {
      getClientCapabilities: () => ({ elicitation: {} }),
    };
    registerDriveSearchTool(server as never, api as never);
    const handler = server.registerTool.mock.calls[0][2] as Handler;

    const result = await handler(
      { query: 'Becklar' },
      {
        mcpReq: {
          elicitInput: vi.fn().mockResolvedValue({ action: 'decline' }),
          requestState: () => undefined,
        },
      },
    );
    expect(outcomeOf(result)).toBe('dismissed');
    expect(result.isError).toBeUndefined();
    expect(api.createEnrolledFile).not.toHaveBeenCalled();
  });
});
