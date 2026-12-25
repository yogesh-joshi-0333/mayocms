import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  installOrUpdateFromMarketplace,
  isYanked,
  updateStatus,
  yankWarning,
  MarketplaceItemSchema,
} from '../../src/server/services/marketplace/marketplace-service.js';

const registryUrl = 'http://127.0.0.1:9/catalog.json';
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const item = (over: Record<string, unknown> = {}) =>
  MarketplaceItemSchema.parse({ slug: 'mayo-seo', kind: 'plugin', name: 'SEO', version: '1.2.0', downloadUrl: 'https://example.test/s.zip', ...over });

describe('yanked versions', () => {
  it('defaults to none yanked', () => {
    expect(isYanked(item(), '1.2.0')).toBe(false);
  });

  it('warns about an installed yanked version and points at the fix', () => {
    const i = item({ yankedVersions: ['1.1.0'], yankedReason: 'Data loss on save' });
    expect(yankWarning(i, '1.1.0')).toContain('Update to 1.2.0');
    expect(yankWarning(i, '1.1.0')).toContain('Data loss on save');
    expect(updateStatus(i, '1.1.0')).toMatchObject({ updateAvailable: true });
    expect(updateStatus(i, '1.1.0').yanked).toBeTruthy();
    expect(yankWarning(i, '1.0.0')).toBeNull();
  });

  it('offers no update when the newest release is itself yanked', () => {
    const i = item({ yankedVersions: ['1.2.0', '1.1.0'] });
    expect(updateStatus(i, '1.1.0').updateAvailable).toBe(false);
    expect(yankWarning(i, '1.1.0')).toContain('No safe release');
  });

  it('refuses to install a yanked release', async () => {
    const base = mkdtempSync(join(tmpdir(), 'mayo-yank-'));
    dirs.push(base);
    const fetchFn = (async () =>
      new Response(JSON.stringify({ items: [{ slug: 'mayo-seo', kind: 'plugin', name: 'SEO', version: '1.2.0', yankedVersions: ['1.2.0'], downloadUrl: 'https://example.test/s.zip' }] }), { status: 200 })) as unknown as typeof fetch;
    await expect(installOrUpdateFromMarketplace({} as never, 'mayo-seo', 'plugin', base, { registryUrl, fetchFn })).rejects.toMatchObject({ code: 'VERSION_YANKED' });
  });
});
