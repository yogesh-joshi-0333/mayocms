import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchToolsJson } from '../../src/admin/tools-data.js';

// V7 (2027-01-01 admin list): Tools asked the server for some data twice.
// The Site health tab mounts SiteHealthCard, SupportBundleCard and
// DatabaseDiagnosticsCard together, and between them (plus the hosting
// hook in ToolsView) they fetched site-health, database and hosting twice
// each. Concurrent asks for the same address now share one request; a
// later ask (Check again) still goes to the server.
describe('tools data is asked for once', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('shares one request between concurrent callers and refetches after it settles', async () => {
    let finish = (_res: Response) => {};
    const fetchFn = vi.fn(() => new Promise<Response>((resolve) => { finish = resolve; }));
    vi.stubGlobal('fetch', fetchFn);

    const first = fetchToolsJson('/api/v1/tools/site-health');
    const second = fetchToolsJson('/api/v1/tools/site-health');
    expect(fetchFn).toHaveBeenCalledTimes(1);
    finish(new Response(JSON.stringify({ success: true, data: { checks: [] } })));
    await expect(first).resolves.toEqual({ checks: [] });
    await expect(second).resolves.toEqual({ checks: [] });

    const third = fetchToolsJson('/api/v1/tools/site-health');
    expect(fetchFn).toHaveBeenCalledTimes(2);
    finish(new Response(JSON.stringify({ success: true, data: { checks: [1] } })));
    await expect(third).resolves.toEqual({ checks: [1] });
  });

  it('different addresses are different requests, and a failure answers null and is not kept', async () => {
    const fetchFn = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(new Response(JSON.stringify({ success: true, data: { ok: true } })));
    vi.stubGlobal('fetch', fetchFn);
    await expect(fetchToolsJson('/api/v1/tools/database')).resolves.toBeNull();
    await expect(fetchToolsJson('/api/v1/tools/database')).resolves.toEqual({ ok: true });
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('the health-tab cards and the hosting hook all ask through the shared reader', () => {
    for (const path of [
      'src/admin/components/SupportBundleCard.tsx',
      'src/admin/components/SiteHealthCard.tsx',
      'src/admin/components/DatabaseDiagnosticsCard.tsx',
      'src/admin/hooks-hosting.tsx',
    ]) {
      const src = readFileSync(path, 'utf8');
      expect(src, path).toContain('fetchToolsJson');
      expect(src, path).not.toMatch(/fetch\('\/api\/v1\/tools\//);
    }
  });
});
