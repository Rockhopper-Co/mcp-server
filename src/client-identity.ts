import { parseErrorField } from './api-error.js';
import { serviceVersion } from './logger.js';

/**
 * ENG-11106 — `X-Rockhopper-Client: mcp-server/<package version>`, read by the
 * backend to know which versions are still installed and to refuse one below
 * its minimum (`MIN_MCP_SERVER_VERSION`).
 *
 * A header of its own: other routes persist `X-Client-Surface` as the
 * submitting surface (`ledger-wire.ts!compareSurfaceHeaders`).
 *
 * Nothing for any other surface. When mcp-gateway drives this client the
 * package version is not what is asking, and the gateway names itself.
 */
export const clientIdentityHeaders = (
  surface: string,
): Record<string, string> =>
  surface === 'mcp'
    ? { 'X-Rockhopper-Client': `mcp-server/${serviceVersion}` }
    : {};

const UPDATE_NEEDED =
  'This Rockhopper MCP server is too old to use. ' +
  'Update @rockhopper-co/mcp-server, then restart your AI app.';

/**
 * What to say when the backend refuses this version, else null. Tools print an
 * error's message as it is, so the backend's sentence stands alone here, with
 * no status or JSON around it.
 */
export const updateNeededMessage = (
  status: number,
  body: string,
): string | null =>
  status === 426 ? (parseErrorField(body, 'message') ?? UPDATE_NEEDED) : null;
