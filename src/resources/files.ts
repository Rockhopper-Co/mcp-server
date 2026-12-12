import { ResourceTemplate } from '@modelcontextprotocol/server';
import type { McpServer } from '@modelcontextprotocol/server';
import type { ApiClient } from '../api-client.js';
import { moreFilesLine } from '../enrolled-files-page.js';

export function registerFileResources(
  server: McpServer,
  api: ApiClient,
): void {
  server.registerResource(
    'enrolled-files',
    'rockhopper://files',
    {
      title: 'Enrolled Files',
      // ENG-3402 / plan 28 F20 — same shared `GET /enrolled-files` query as
      // `list_files`, so the same archive exclusion applies and the same
      // overclaim ("All Excel files enrolled") was here too. A resource
      // description is read by the model before it ever fetches the JSON.
      description:
        'The Excel files enrolled in the current user\'s Rockhopper ' +
        'workspace, excluding any this person has archived. Archive is a ' +
        'per-person hide — an archived file is still enrolled and still ' +
        'visible to teammates — and it is restored from the archived list in ' +
        'the Rockhopper web app. Same data as the `list_files` tool, and ' +
        // ENG-5868: the route pages at 100. The resource does not page
        // itself; a partial list says so and hands over to `list_files`.
        'only its first page (at most 100 files): when more exist, the ' +
        'response carries a second, plain-text part saying so and naming ' +
        'the `list_files` call that reads the next page.',
      mimeType: 'application/json',
    },
    async (uri) => {
      const { files, nextCursor } = await api.listEnrolledFiles();
      const list = {
        uri: uri.href,
        mimeType: 'application/json',
        text: JSON.stringify(files, null, 2),
      };
      // The array stays the first part, unchanged in shape, so a client that
      // parses it keeps working; the note is a separate part.
      if (!nextCursor) return { contents: [list] };
      const note = {
        uri: uri.href,
        mimeType: 'text/plain',
        text:
          `PARTIAL LIST — the ${files.length} files above are the first page ` +
          'only, not every enrolled file.' +
          moreFilesLine('list_files', nextCursor),
      };
      return { contents: [list, note] };
    },
  );

  // KI-078 (ENG-1381): the per-file template no longer enumerates `resources/list`.
  // It is exposed via `resources/templates/list` so AI clients learn the URI pattern;
  // concrete instances are read by URI on demand (e.g. `rockhopper://files/abc123`).
  // The workspace-level `rockhopper://files` listing above is the discovery entry point.
  server.registerResource(
    'enrolled-file',
    new ResourceTemplate('rockhopper://files/{fileMsId}', {
      list: undefined,
    }),
    {
      title: 'Enrolled File Details',
      description: 'Details for a specific enrolled file by its platform ID',
      mimeType: 'application/json',
    },
    async (uri, { fileMsId }) => {
      const file = await api.getEnrolledFile(fileMsId as string);
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify(file, null, 2),
          },
        ],
      };
    },
  );
}
