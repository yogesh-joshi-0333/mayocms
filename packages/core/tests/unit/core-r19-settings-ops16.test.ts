import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setSavedSettings } from '../../src/server/config/env.js';
import { getPasskeyUserVerification } from '../../src/server/services/auth/passkey-service.js';
import { enabledCurrencies } from '../../src/server/services/payments/payment-service.js';
import { buildDiagnosticsBundle, getSecurityChecks } from '../../src/server/services/system/diagnostics.js';
import { renderMetrics } from '../../src/server/services/system/metrics.js';
import { SERVER_SETTING_GROUPS } from '../../src/server/services/system/server-settings.js';
import { settingsCatalogue } from '../../src/server/services/system/settings-registry.js';
import type { MayoDB } from '../../src/server/db/client.js';

// Round 19 settings/ops16: checkout currencies and passkey user
// verification as server settings (environment-only before; payment keys
// and passkey origins stay environment-only), a diagnostics bundle that
// names every Mayo setting present (names only), doctor checks for a
// trust-every-proxy setting and a plain-HTTP site address in production,
// and database-latency / constrained-memory metrics.
describe('core r19 settings/ops16 (unit)', () => {
  afterEach(() => setSavedSettings({}));

  it('payments group carries only the currencies, with today’s default', () => {
    const payments = SERVER_SETTING_GROUPS.find((g) => g.id === 'payments')!;
    expect(payments.fields.map((f) => f.key)).toEqual(['PAYMENTS_CURRENCIES']);
    expect(payments.account).toBeFalsy();
    const field = payments.fields[0]!;
    expect(field.check?.('usd,eur,inr')).toBeNull();
    expect(field.check?.('USD, EUR')).toBeNull();
    expect(field.check?.('us')).not.toBeNull();
    expect(field.check?.('usd,,eur')).not.toBeNull();
    expect(field.check?.('usd,usd')).not.toBeNull();
    expect(field.check?.('usd;eur')).not.toBeNull();
    const entry = settingsCatalogue().find((e) => e.key === 'PAYMENTS_CURRENCIES' && e.scope === 'server')!;
    expect(entry).toMatchObject({ type: 'text', default: 'usd,eur,gbp,inr,aud,cad,sgd,jpy', secret: false, public: false, restartRequired: false });
  });

  it('saved currencies reach checkouts at once, cleaned and de-duplicated', () => {
    setSavedSettings({ PAYMENTS_CURRENCIES: 'INR, usd, inr, eur' });
    expect(enabledCurrencies()).toEqual(['inr', 'usd', 'eur']);
  });

  it('security group carries passkey user verification, default required', () => {
    const security = SERVER_SETTING_GROUPS.find((g) => g.id === 'security')!;
    const field = security.fields.find((f) => f.key === 'PASSKEY_USER_VERIFICATION')!;
    expect(field.type).toBe('select');
    expect(field.options?.map((o) => o.value)).toEqual(['required', 'preferred', 'discouraged']);
    const entry = settingsCatalogue().find((e) => e.key === 'PASSKEY_USER_VERIFICATION' && e.scope === 'server')!;
    expect(entry).toMatchObject({ default: 'required', secret: false, public: false, restartRequired: false });
    expect(getPasskeyUserVerification()).toBe('required');
    setSavedSettings({ PASSKEY_USER_VERIFICATION: 'preferred' });
    expect(getPasskeyUserVerification()).toBe('preferred');
    setSavedSettings({ PASSKEY_USER_VERIFICATION: 'discouraged' });
    expect(getPasskeyUserVerification()).toBe('discouraged');
  });

  it('doctor warns on trust-every-proxy and plain HTTP in production only', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-r19-'));
    try {
      const key = 'x'.repeat(40);
      const bad = getSecurityChecks(dir, { MAYO_SECRET_KEY: key, NODE_ENV: 'production', TRUST_PROXY: 'true', SITE_URL: 'http://example.com' }, 'linux');
      expect(bad.find((c) => c.name === 'trusted proxies')?.status).toBe('warn');
      expect(bad.find((c) => c.name === 'site address')?.status).toBe('warn');
      const good = getSecurityChecks(dir, { MAYO_SECRET_KEY: key, NODE_ENV: 'production', TRUST_PROXY: '1', SITE_URL: 'https://example.com' }, 'linux');
      expect(good.find((c) => c.name === 'trusted proxies')?.status).toBe('ok');
      expect(good.find((c) => c.name === 'site address')?.status).toBe('ok');
      const local = getSecurityChecks(dir, { MAYO_SECRET_KEY: key, NODE_ENV: 'development', SITE_URL: 'http://localhost:4444' }, 'linux');
      expect(local.find((c) => c.name === 'site address')?.status).toBe('ok');
      expect(local.find((c) => c.name === 'trusted proxies')).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('diagnostics bundle names every Mayo setting present, never values', () => {
    const text = buildDiagnosticsBundle({
      version: '0.1.0',
      checks: [],
      env: {
        SMTP_HOST: 'smtp.example.com', S3_BUCKET: 'media', STRIPE_SECRET_KEY: 'sk_live_topsecretvalue123456',
        PASSKEY_RP_ID: 'example.com', SESSION_TTL_DAYS: '7', TRUST_PROXY: '1', HSTS_MAX_AGE: '100',
        MAX_UPLOAD_SIZE_MB: '10', PAYMENTS_CURRENCIES: 'usd', UPLOADS_DIR: './uploads', HOME: '/home/x', PATH: '/usr/bin',
      },
    });
    for (const name of ['SMTP_HOST', 'S3_BUCKET', 'PASSKEY_RP_ID', 'SESSION_TTL_DAYS', 'TRUST_PROXY', 'HSTS_MAX_AGE', 'MAX_UPLOAD_SIZE_MB', 'PAYMENTS_CURRENCIES', 'UPLOADS_DIR']) {
      expect(text).toContain(name);
    }
    expect(text).toContain('STRIPE_SECRET_KEY (secret)');
    expect(text).not.toContain('sk_live_topsecretvalue123456');
    expect(text).not.toContain('smtp.example.com');
    expect(text).not.toContain('HOME');
    expect(text).not.toContain('PATH');
  });

  it('metrics carry database latency and constrained memory', async () => {
    const text = await renderMetrics({} as MayoDB, '0.1.0');
    expect(text).toContain('# TYPE mayo_database_query_seconds gauge');
    expect(text).toMatch(/^mayo_database_query_seconds \d+(\.\d+)?$/m);
    expect(text).toContain('# TYPE mayo_process_constrained_memory_bytes gauge');
    expect(text).toMatch(/^mayo_process_constrained_memory_bytes \d+$/m);
  });
});
