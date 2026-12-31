import { describe, expect, it } from 'vitest';
import { evaluateSiteHealth, type SiteHealthInput } from '../../src/server/services/system/site-health.js';
import { SERVER_SETTING_GROUPS } from '../../src/server/services/system/server-settings.js';
import { settingsCatalogue } from '../../src/server/services/system/settings-registry.js';
import { renderMetrics } from '../../src/server/services/system/metrics.js';
import type { MayoDB } from '../../src/server/db/client.js';

// Round 15 settings/ops12: truthful Node support in site health, running
// jobs visible in health, idle-timeout + HSTS as server settings, and
// external / array-buffer process memory metrics.
const good: SiteHealthInput = {
  env: { SITE_URL: 'https://example.com', MAYO_SECRET_KEY: 'x'.repeat(40) },
  nodeVersion: 'v24.11.0', diskless: false, emailConfigured: true,
  jobs: { pending: 0, running: 0, failed: 0, dead: 0 },
  lastBackupAt: '2026-12-24T00:00:00Z', backupsAvailable: true, updateAvailable: false,
  now: new Date('2026-12-25T00:00:00Z'),
};
const get = (i: SiteHealthInput, id: string) => evaluateSiteHealth(i).find((c) => c.id === id)!;

describe('core r15 settings/ops12 (unit)', () => {
  it('site health only calls supported Node lines supported', () => {
    for (const v of ['v20.19.0', 'v22.1.0', 'v24.10.0', 'v25.0.0', 'v26.12.0']) {
      const c = get({ ...good, nodeVersion: v }, 'node');
      expect(c.status, v).toBe('fail');
      expect(c.message).toContain('24.11');
      expect(c.message).toContain('26.13');
    }
    for (const v of ['v24.11.0', 'v24.22.1', 'v26.13.0']) {
      expect(get({ ...good, nodeVersion: v }, 'node').status, v).toBe('ok');
    }
  });

  it('site health says when jobs are running now, without warning', () => {
    const c = get({ ...good, jobs: { pending: 1, running: 2, failed: 0, dead: 0 } }, 'jobs');
    expect(c.status).toBe('ok');
    expect(c.message).toContain('2');
    expect(c.message).toMatch(/running/i);
    // Failures still win over the running note.
    const bad = get({ ...good, jobs: { pending: 0, running: 1, failed: 1, dead: 0 } }, 'jobs');
    expect(bad.status).toBe('warn');
  });

  it('idle timeout and HSTS are server settings with today\u2019s defaults', () => {
    const security = SERVER_SETTING_GROUPS.find((g) => g.id === 'security')!;
    const keys = security.fields.map((f) => f.key);
    expect(keys).toContain('SESSION_IDLE_TIMEOUT_HOURS');
    expect(keys).toContain('HSTS_MAX_AGE');
    expect(keys).toContain('HSTS_INCLUDE_SUBDOMAINS');
    const catalogue = settingsCatalogue();
    const entry = (key: string) => catalogue.find((e) => e.key === key)!;
    expect(entry('SESSION_IDLE_TIMEOUT_HOURS')).toMatchObject({ scope: 'server', type: 'number', default: '0', secret: false, public: false });
    expect(entry('HSTS_MAX_AGE')).toMatchObject({ scope: 'server', type: 'number', default: '15552000', secret: false, public: false });
    expect(entry('HSTS_INCLUDE_SUBDOMAINS')).toMatchObject({ scope: 'server', type: 'select', default: 'true', options: ['true', 'false'] });
  });

  it('metrics carry external and array-buffer memory series', async () => {
    const text = await renderMetrics({} as MayoDB, '0.1.0');
    expect(text).toContain('# TYPE mayo_process_external_memory_bytes gauge');
    expect(text).toMatch(/^mayo_process_external_memory_bytes \d+$/m);
    expect(text).toContain('# TYPE mayo_process_array_buffers_bytes gauge');
    expect(text).toMatch(/^mayo_process_array_buffers_bytes \d+$/m);
  });
});
