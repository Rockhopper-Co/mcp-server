import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClient } from '../../api-client.js';
import { RockhopperApiError } from '../../api-error.js';
import { classifyDriveSearchFailure } from '../../drive-search.js';
import { classifySmartsheetFailure } from '../../smartsheet-discovery.js';
import { readFailureText } from '../../unknown-id.js';

// ENG-11428: the load balancer's firewall answers 403 with an HTML page, and a
// tool printed that page. Red when the page reaches the message again, or when
// the app's own 403 loses its text.

const FIREWALL_PAGE =
  '<html>\r\n<head><title>403 Forbidden</title></head>\r\n' +
  '<body>\r\n<center><h1>403 Forbidden</h1></center>\r\n</body>\r\n</html>\r\n';

async function refusal(status: number, body: string): Promise<unknown> {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(new Response(body, { status, statusText: 'Refused' })),
  );
  const client = new ApiClient({
    baseUrl: 'https://api.rockhopper.co',
    token: 'rh_pat_test',
  });
  try {
    await client.getMe();
  } catch (error) {
    return error;
  }
  throw new Error('the request was not refused');
}

describe('a request the firewall refuses (ENG-11428)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('says so in words, with no HTML, and keeps the status', async () => {
    const error = await refusal(403, FIREWALL_PAGE);

    expect(error).toBeInstanceOf(RockhopperApiError);
    expect(error).toMatchObject({ status: 403, code: 'firewall_refused' });
    expect(String(error)).toContain("Rockhopper's firewall refused this request");
    expect(String(error)).toContain('not about permissions');
    expect(String(error)).not.toMatch(/<html|<h1>/);
  });

  it('is not reworded as a missing id or missing access by the tools', async () => {
    const error = await refusal(403, FIREWALL_PAGE);

    for (const text of [
      readFailureText('get comments', error),
      classifyDriveSearchFailure(error).message,
      classifySmartsheetFailure(error).message,
    ]) {
      expect(text).toContain("Rockhopper's firewall refused this request");
    }
  });

  it("leaves the app's own 403 as it was", async () => {
    const error = await refusal(403, '{"message":"No access to this file"}');

    expect(String(error)).toContain('Rockhopper API 403');
    expect(String(error)).toContain('No access to this file');
  });

  it('does not blame the firewall for a page with another status', async () => {
    const error = await refusal(502, FIREWALL_PAGE.replaceAll('403 Forbidden', '502 Bad Gateway'));

    expect(String(error)).toContain('Rockhopper API 502');
  });
});
