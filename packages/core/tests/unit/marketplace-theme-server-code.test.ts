import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { installOrUpdateFromMarketplace } from '../../src/server/services/marketplace/marketplace-service.js';

// U79: a theme with server code comes from the marketplace only for a super-admin, as for the upload.
const registryUrl = 'http://127.0.0.1:9/catalog.json';
let base = '';
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'mayo-theme-code-'));
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

function market() {
  const zip = new AdmZip();
  zip.addFile('theme.json', Buffer.from(JSON.stringify({ slug: 'srv', name: 'Srv', version: '1.0.0', type: 'astro-ssr' })));
  zip.addFile('server/entry.mjs', Buffer.from('export default {};'));
  const buf = zip.toBuffer();
  const entry = { slug: 'srv', kind: 'theme', name: 'Srv', version: '1.0.0', downloadUrl: 'https://example.test/srv.zip' };
  return (async (url: unknown) => {
    if (String(url) === registryUrl) return new Response(JSON.stringify({ items: [entry] }), { status: 200 });
    return new Response(buf, { status: 200 });
  }) as unknown as typeof fetch;
}

describe('marketplace theme with server code', () => {
  it('is refused for somebody who is not a super-admin', async () => {
    const err = await installOrUpdateFromMarketplace({} as never, 'srv', 'theme', base, { registryUrl, fetchFn: market(), allowServerCode: false }).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'AUTH_FORBIDDEN' });
  });
});
