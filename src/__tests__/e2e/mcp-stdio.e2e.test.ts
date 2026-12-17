import { describe, expect, it } from 'vitest';
import { McpStdioClient } from './harness/mcp-client.js';
import {
  startMockRockhopperApiServer,
  stopMockRockhopperApiServer,
} from './harness/mock-rockhopper-api-server.js';

describe('MCP stdio protocol e2e', () => {
  it(
    'should expose tools/resources/prompts and execute representative tool calls',
    async () => {
      const { server, baseUrl } = await startMockRockhopperApiServer();
      const client = new McpStdioClient();

      try {
        await client.start({
          ROCKHOPPER_API_URL: baseUrl,
          ROCKHOPPER_TOKEN: 'rh_pat_test_token',
        });

        const toolsList = await client.listTools();
        expect(toolsList.error).toBeUndefined();
        expect(JSON.stringify(toolsList.result)).toContain('list_files');
        expect(JSON.stringify(toolsList.result)).toContain('add_comment');

        const resourcesList = await client.listResources();
        expect(resourcesList.error).toBeUndefined();
        const resources = (resourcesList.result as {
          resources: Array<{ uri: string }>;
        }).resources;
        const resourceUris = resources.map((r) => r.uri).sort();
        // After KI-078 + KI-079: exactly 2 static resources, never per-file expansions.
        expect(resourceUris).toEqual(
          [
            'rockhopper://files',
            'rockhopper://orchestration-guide',
          ].sort(),
        );

        const templatesList = await client.listResourceTemplates();
        expect(templatesList.error).toBeUndefined();
        const templates = (templatesList.result as {
          resourceTemplates: Array<{ uriTemplate: string }>;
        }).resourceTemplates;
        expect(templates).toHaveLength(8);
        expect(templates.map((t) => t.uriTemplate)).toContain(
          'rockhopper://files/{fileMsId}',
        );

        const promptsList = await client.listPrompts();
        expect(promptsList.error).toBeUndefined();
        expect(JSON.stringify(promptsList.result)).toContain('file-overview');

        const listFilesResult = await client.callTool('list_files', {});
        expect(listFilesResult.error).toBeUndefined();
        expect(JSON.stringify(listFilesResult.result)).toContain('Budget.xlsx');

        // ENG-6433 — one docx paragraph's history over stdio, by anchor id.
        const anchorResult = await client.callTool('get_cell_history', {
          fileMsId: 'file-docx',
          anchorId: 'w14-paraId-7A3B',
        });
        expect(anchorResult.error).toBeUndefined();
        const anchorText = JSON.stringify(anchorResult.result);
        expect(anchorText).toContain('w14-paraId-7A3B');
        expect(anchorText).toContain('2 change(s)');
        expect(anchorText).toContain('Net 15 days');
        expect(anchorText).toContain('Net 60 days');

        const addCommentResult = await client.callTool('add_comment', {
          fileMsId: 'file-1',
          message: 'hello from e2e',
          versionInternalId: 42,
        });
        expect(addCommentResult.error).toBeUndefined();
        expect(JSON.stringify(addCommentResult.result)).toContain(
          'Comment created',
        );
      } finally {
        await client.stop();
        await stopMockRockhopperApiServer(server);
      }
    },
    30_000,
  );

  /**
   * ENG-2175 — the SDK moved from v1 to the v2 split packages. A connected
   * client must see no difference on the wire, so the negotiated protocol
   * version is pinned here: v2's `LATEST_PROTOCOL_VERSION` is `2025-11-25`,
   * the same as v1 1.30.0. Serving 2026-07-28 is ENG-2176, not this move.
   */
  it.each(['2025-11-25', '2024-11-05'])(
    'negotiates %s unchanged on the v2 SDK',
    async (requested) => {
      const { server, baseUrl } = await startMockRockhopperApiServer();
      const client = new McpStdioClient();

      try {
        await client.start(
          {
            ROCKHOPPER_API_URL: baseUrl,
            ROCKHOPPER_TOKEN: 'rh_pat_test_token',
          },
          requested,
        );

        const init = client.initializeResponse;
        expect(init?.error).toBeUndefined();
        const result = init?.result as {
          protocolVersion: string;
          serverInfo: { name: string };
          capabilities: Record<string, unknown>;
        };
        expect(result.protocolVersion).toBe(requested);
        expect(result.serverInfo.name).toBe('rockhopper');
        // Measured on v1 1.30.0 with the same registrations: exactly these
        // three. `completions` is advertised only when a prompt arg is
        // `completable()` or a resource template carries a complete callback,
        // and this server uses neither — same gate in both SDK lines.
        expect(Object.keys(result.capabilities).sort()).toEqual([
          'prompts',
          'resources',
          'tools',
        ]);
      } finally {
        await client.stop();
        await stopMockRockhopperApiServer(server);
      }
    },
    30_000,
  );
});

/**
 * ENG-2208 — the stdio launch path end to end: the real `cli.ts` subprocess
 * runs its `/users/me` preflight against the mock API, reads `patScope` off
 * the response (ENG-2205), and registers only what that scope allows.
 *
 * Before this, `cli.ts:125` called `createServer(apiClient)` with one
 * argument, so all four cases below advertised all nine write tools.
 */
describe('stdio tools/list is gated by the token scope (ENG-2208)', () => {
  async function toolNames(
    patScope: string | null,
    patScopes?: string[] | null,
  ): Promise<string[]> {
    const { server, baseUrl } = await startMockRockhopperApiServer({
      patScope,
      patScopes,
    });
    const client = new McpStdioClient();
    try {
      await client.start({
        ROCKHOPPER_API_URL: baseUrl,
        ROCKHOPPER_TOKEN: 'rh_pat_test_token',
      });
      const listed = await client.listTools();
      expect(listed.error).toBeUndefined();
      const { tools } = listed.result as { tools: Array<{ name: string }> };
      return tools.map((t) => t.name).sort();
    } finally {
      await client.stop();
      await stopMockRockhopperApiServer(server);
    }
  }

  // The read floor is 18: the seven read tools, the two discovery tools,
  // `list_erp_links` (ENG-8441), `search_docs` and `get_doc_page`
  // (ENG-10649), and connect / status for each
  // of the three account-link providers (Microsoft, Google, Smartsheet),
  // which `registerTools` registers for every scope. Read-write adds the
  // twelve write tools.
  it.each([
    ['read-write', 30],
    ['read-only', 18],
    // An unrecognised scope value, and a backend too old to serve the field
    // at all (`null` omits it) — both deny, where both used to grant.
    ['some-future-scope', 18],
    [null, 18],
  ])('serves %s a tools/list of %i tools', async (patScope, expected) => {
    const names = await toolNames(patScope);
    expect(names).toHaveLength(expected);
    expect(names.includes('add_comment')).toBe(expected === 30);
    expect(names).toContain('list_files');
    expect(names).toContain('connect_smartsheet');
    expect(names).toContain('smartsheet_link_status');
    expect(names.filter((n) => n.startsWith('disconnect_'))).toEqual([]);
  }, 30_000);

  /**
   * ENG-2212 — the families the token reports decide the surface, through the
   * real `cli.ts` preflight. The coarse scope reads `read-write` for any
   * non-empty grant, so before this the token below received all nine write
   * tools including `discard_changes`.
   */
  it(
    'serves a narrowed token only the family it holds',
    async () => {
      const names = await toolNames('read-write', ['comments:write']);
      expect(names.sort()).toEqual(
        [
          'add_comment',
          'connect_microsoft',
          'microsoft_link_status',
          'connect_google',
          'connect_smartsheet',
          'google_link_status',
          'smartsheet_link_status',
          'get_cell_history',
          'get_doc_page',
          'get_file_comments',
          'get_file_versions',
          'get_reviews',
          'get_unattributed_changes',
          'list_erp_links',
          'list_files',
          'list_unenrolled_files',
          'reply_to_comment',
          'resolve_comment',
          'search_docs',
          'search_drive_files',
          'search_files',
        ].sort(),
      );
      expect(names).not.toContain('discard_changes');
    },
    30_000,
  );

  it(
    'falls back to the coarse scope when the backend serves no families',
    async () => {
      // A backend older than ENG-2211 omits `patScopes` entirely.
      expect(await toolNames('read-write', null)).toHaveLength(30);
    },
    30_000,
  );
});
