import { describe, expect, it } from 'vitest';
import { EnvSchema } from '../../src/server/config/env.js';
import { requireAvScanner } from '../../src/server/services/media/av-scan.js';
import { getSecurityChecks } from '../../src/server/services/system/diagnostics.js';
import { SERVER_SETTING_GROUPS } from '../../src/server/services/system/server-settings.js';

// Round 21 settings/ops18: requiring an antivirus scanner for uploads as a
// server setting (environment-only before, read from process.env directly),
// doctor checks for the upload/AI/file-editor environment switches that stay
// environment-only, and gauges for them in metrics.
describe('core r21 settings/ops18 (unit)', () => {
  it('MEDIA_REQUIRE_AV is an Upload limits server setting, off by default, old values still work', () => {
    const fields = SERVER_SETTING_GROUPS.flatMap((g) => g.fields.map((f) => ({ group: g.id, ...f })));
    const field = fields.find((f) => f.key === 'MEDIA_REQUIRE_AV');
    expect(field).toMatchObject({ group: 'uploads', type: 'select' });
    expect(EnvSchema.parse({}).MEDIA_REQUIRE_AV).toBe('false');
    // The documented environment value keeps meaning on; the saved select value too.
    expect(EnvSchema.parse({ MEDIA_REQUIRE_AV: '1' }).MEDIA_REQUIRE_AV).toBe('true');
    expect(EnvSchema.parse({ MEDIA_REQUIRE_AV: 'true' }).MEDIA_REQUIRE_AV).toBe('true');
    expect(EnvSchema.parse({ MEDIA_REQUIRE_AV: '0' }).MEDIA_REQUIRE_AV).toBe('false');
    expect(EnvSchema.parse({ MEDIA_REQUIRE_AV: '' }).MEDIA_REQUIRE_AV).toBe('false');
    // A value that used to silently mean off now fails validation instead.
    expect(EnvSchema.safeParse({ MEDIA_REQUIRE_AV: 'yes' }).success).toBe(false);
  });

  it('explicit-environment scanner requirement keeps the old parse', () => {
    expect(requireAvScanner({})).toBe(false);
    expect(requireAvScanner({ MEDIA_REQUIRE_AV: '1' })).toBe(true);
    expect(requireAvScanner({ MEDIA_REQUIRE_AV: 'true' })).toBe(true);
    expect(requireAvScanner({ MEDIA_REQUIRE_AV: '0' })).toBe(false);
    expect(requireAvScanner({ MEDIA_REQUIRE_AV: 'yes' })).toBe(false);
  });

  it('doctor reports the antivirus, PDF, AI-address and file-editor switches truthfully', () => {
    const check = (env: Record<string, string>, name: string) =>
      getSecurityChecks('/nonexistent', { NODE_ENV: 'production', PATH: '', ...env }, 'linux').find((c) => c.name === name);
    // Required but no scanner anywhere: uploads are refused, say so.
    expect(check({ MEDIA_REQUIRE_AV: '1' }, 'antivirus scanner')?.status).toBe('warn');
    expect(check({ MEDIA_REQUIRE_AV: '1' }, 'antivirus scanner')?.detail).toMatch(/refused/);
    // A named scanner that cannot run is silently skipped today; name it (never its path).
    const bad = check({ AV_SCANNER_PATH: '/nonexistent/clamscan' }, 'antivirus scanner');
    expect(bad?.status).toBe('warn');
    expect(bad?.detail).not.toContain('/nonexistent');
    expect(check({ AV_SCANNER_PATH: 'clamscan' }, 'antivirus scanner')?.status).toBe('warn');
    expect(check({}, 'antivirus scanner')?.status).toBe('ok');
    // Environment-only switches: on warns, a value that is ignored warns too.
    expect(check({ MAYO_ALLOW_PDF_ACTIONS: '1' }, 'pdf active content')?.status).toBe('warn');
    expect(check({ MAYO_ALLOW_PDF_ACTIONS: 'true' }, 'pdf active content')?.status).toBe('warn');
    expect(check({}, 'pdf active content')?.status).toBe('ok');
    expect(check({ MAYO_AI_ALLOW_PRIVATE_URLS: '1' }, 'ai private addresses')?.status).toBe('warn');
    expect(check({ MAYO_AI_ALLOW_PRIVATE_URLS: 'yes' }, 'ai private addresses')?.status).toBe('warn');
    expect(check({}, 'ai private addresses')?.status).toBe('ok');
    expect(check({ MAYO_DISABLE_FILE_EDIT: '1' }, 'theme file editor')?.status).toBe('ok');
    expect(check({ MAYO_DISABLE_FILE_EDIT: 'maybe' }, 'theme file editor')?.status).toBe('warn');
    expect(check({}, 'theme file editor')?.status).toBe('ok');
  });
});
