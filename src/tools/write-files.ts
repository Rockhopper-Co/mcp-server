import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { ApiClient } from '../api-client.js';
import { quoted } from '../typed-text.js';

import { registerEnrollFileTool } from './enroll-file.js';
import { registerErpLinkWriteTools } from './erp-links.js';
import type { ToolAnnotations } from './tool-annotations.js';

export function registerWriteFileTool(
  server: McpServer,
  api: ApiClient,
): void {
  // ENG-2200 — `enroll_file` rides the same `files:write` family as
  // `rename_file`: both are file-lifecycle operations, and a token narrowed to
  // comments must not be able to add a workbook to the workspace.
  registerEnrollFileTool(server, api);
  // ENG-8441 — linking a file to a JD Edwards record changes what the file
  // carries; the backend demands `files:write` for both routes.
  registerErpLinkWriteTools(server, api);

  server.registerTool(
    'rename_file',
    {
      title: 'Rename File',
      description:
        'Rename an enrolled file. The new name is the display name shown across Rockhopper.',
      inputSchema: z.object({
        fileMsId: z.string().describe('Platform ID of the enrolled file'),
        name: z.string().min(1).max(255).describe('New name for the file'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        // The display name is a Rockhopper field; the file in OneDrive,
        // SharePoint or Google Drive keeps its own name.
        openWorldHint: false,
      } satisfies ToolAnnotations,
    },
    async ({ fileMsId, name }) => {
      try {
        const file = await api.updateEnrolledFile(fileMsId, { name });

        return {
          content: [
            {
              type: 'text',
              text: `File renamed to ${quoted(file.name)} (id: ${file.platformId}).`,
            },
          ],
        };
      } catch (error) {
        return {
          content: [
            {
              type: 'text',
              text: `Failed to update file: ${error instanceof Error ? error.message : String(error)}`,
            },
          ],
          isError: true,
        };
      }
    },
  );
}
