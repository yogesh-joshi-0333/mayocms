import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getMaintenanceState, setMaintenance, DEFAULT_MAINTENANCE_MESSAGE } from '../../../src/server/services/system/maintenance.js';
import { maintenanceMode, resetMaintenanceCache } from '../../../src/server/middleware/maintenance.js';

let site: string;
beforeEach(() => {
  site = mkdtempSync(join(tmpdir(), 'mayo-maint-'));
  process.env.MAYO_SITE_DIR = site;
  resetMaintenanceCache();
});
afterEach(() => {
  delete process.env.MAYO_SITE_DIR;
  rmSync(site, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

function run(path: string, accept = 'text/html') {
  const res: Record<string, unknown> = { headers: {} };
  const out = { status: 0, body: undefined as unknown, headers: {} as Record<string, string> };
  Object.assign(res, {
    set: (h: Record<string, string>) => { Object.assign(out.headers, h); return res; },
    status: (c: number) => { out.status = c; return res; },
    type: () => res,
    json: (b: unknown) => { out.body = b; },
    send: (b: unknown) => { out.body = b; },
  });
  const next = vi.fn();
  const req = { path, cookies: {}, accepts: (t: string[]) => (accept.includes('json') ? 'json' : t[0]) };
  return maintenanceMode()(req as never, res as never, next).then(() => ({ out, next }));
}

describe('maintenance state', () => {
  it('is off by default and on after the admin turns it on, with a clean message', () => {
    expect(getMaintenanceState(site)).toMatchObject({ active: false, manual: false, message: DEFAULT_MAINTENANCE_MESSAGE });
    const on = setMaintenance(site, true, '  Back at\n10:00  ', () => 1000);
    expect(on).toMatchObject({ active: true, manual: true, message: 'Back at 10:00', since: 1000 });
    expect(setMaintenance(site, false).active).toBe(false);
  });

  it('is on by itself while an update runs, and off once it is idle or waiting for health', () => {
    mkdirSync(join(site, 'data', 'updates'), { recursive: true });
    const write = (status: string) => writeFileSync(join(site, 'data', 'updates', 'state.json'), JSON.stringify({ status, history: [] }));
    for (const s of ['update-requested', 'installing', 'rolling-back', 'rollback-requested']) {
      write(s);
      expect(getMaintenanceState(site)).toMatchObject({ active: true, updating: true, manual: false });
    }
    for (const s of ['idle', 'pending-health', 'failed']) {
      write(s);
      expect(getMaintenanceState(site).active).toBe(false);
    }
  });

  it('ignores a corrupt switch file', () => {
    mkdirSync(join(site, 'data'), { recursive: true });
    writeFileSync(join(site, 'data', 'maintenance.json'), '{not json');
    expect(getMaintenanceState(site).active).toBe(false);
  });
});

describe('maintenanceMode middleware', () => {
  it('lets everyone through when off', async () => {
    const { next } = await run('/blog');
    expect(next).toHaveBeenCalled();
  });

  it('answers visitors 503 with Retry-After, escaped HTML for pages and JSON for the API', async () => {
    setMaintenance(site, true, '<b>soon</b>');
    resetMaintenanceCache();
    const page = await run('/blog');
    expect(page.next).not.toHaveBeenCalled();
    expect(page.out.status).toBe(503);
    expect(page.out.headers['Retry-After']).toBeDefined();
    expect(String(page.out.body)).toContain('&lt;b&gt;soon&lt;/b&gt;');
    const api = await run('/api/v1/posts', 'application/json');
    expect(api.out.status).toBe(503);
    expect(api.out.body).toMatchObject({ error: { code: 'MAINTENANCE_MODE' } });
  });

  it('never blocks health checks, the admin, sign-in or the tools API', async () => {
    setMaintenance(site, true);
    resetMaintenanceCache();
    for (const p of ['/healthz', '/readyz', '/admin/settings', '/admin-assets/a.js', '/api/v1/auth/login', '/api/v1/tools/maintenance', '/uploads/a.png']) {
      const { next } = await run(p);
      expect(next, p).toHaveBeenCalled();
    }
  });
});
