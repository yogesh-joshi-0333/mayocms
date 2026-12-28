import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  pluginSettingEntries,
  renderSettingsCatalogueMarkdown,
  settingsCatalogue,
  settingsJsonSchema,
  SITE_SETTING_ENTRIES,
} from '../../src/server/services/system/settings-registry.js';
import { SERVER_SETTING_GROUPS } from '../../src/server/services/system/server-settings.js';
import { migrateSettingsExport } from '../../src/server/services/system/settings-transfer.js';

const ATTRS = ['key', 'label', 'description', 'type', 'default', 'group', 'scope', 'secret', 'restartRequired', 'since', 'deprecated', 'public', 'store'] as const;

describe('settings registry (157)', () => {
  it('every entry has all 13 attributes and keys are unique per scope', () => {
    const entries = settingsCatalogue();
    expect(entries.length).toBeGreaterThan(30);
    for (const entry of entries) {
      for (const attr of ATTRS) expect(entry, `${entry.scope}:${entry.key} missing ${attr}`).toHaveProperty(attr);
      expect(entry.label.length).toBeGreaterThan(0);
      expect(entry.description.length).toBeGreaterThan(10);
    }
    const seen = new Set(entries.map((e) => `${e.scope}:${e.key}`));
    expect(seen.size).toBe(entries.length);
  });

  it('covers every site setting the API writes and every server setting group field', () => {
    const route = readFileSync(join(process.cwd(), 'src/server/routes/settings.ts'), 'utf8');
    const written = [...route.matchAll(/pairs\.push\(\['([a-z_]+)'/g)].map((m) => m[1]);
    expect(written.length).toBeGreaterThan(10);
    for (const key of written) expect(SITE_SETTING_ENTRIES.map((e) => e.key), key).toContain(key);
    const serverKeys = settingsCatalogue().filter((e) => e.scope === 'server').map((e) => e.key);
    for (const group of SERVER_SETTING_GROUPS) {
      for (const field of group.fields) expect(serverKeys, field.key).toContain(field.key);
    }
  });

  it('groups site settings into general/reading/discussion/writing/datetime and marks secrets', () => {
    const groups = new Set(SITE_SETTING_ENTRIES.map((e) => e.group));
    for (const g of ['general', 'reading', 'discussion', 'writing', 'datetime']) expect(groups).toContain(g);
    expect(SITE_SETTING_ENTRIES.find((e) => e.key === 'timezone')).toMatchObject({ group: 'datetime', default: 'UTC' });
    const smtpPass = settingsCatalogue().find((e) => e.key === 'SMTP_PASS')!;
    expect(smtpPass).toMatchObject({ secret: true, scope: 'server', group: 'email' });
  });

  it('turns plugin manifest settings into registry entries, passwords secret', () => {
    const entries = pluginSettingEntries('shop', [
      { key: 'currency', label: 'Currency', type: 'select', options: ['usd'], default: 'usd' },
      { key: 'api_key', label: 'API key', type: 'password' },
    ]);
    expect(entries[0]).toMatchObject({ key: 'plugin_shop_currency', scope: 'plugin', secret: false, store: 'site_settings' });
    expect(entries[1]).toMatchObject({ key: 'plugin_shop_api_key', secret: true, public: false });
  });

  it('generated catalogue and JSON schema match the committed docs (drift fails CI)', () => {
    const md = readFileSync(join(process.cwd(), '../../docs/configuration.md'), 'utf8');
    expect(md).toBe(renderSettingsCatalogueMarkdown());
    const schema = JSON.parse(readFileSync(join(process.cwd(), '../../docs/settings.schema.json'), 'utf8')) as unknown;
    expect(schema).toEqual(settingsJsonSchema());
    expect(renderSettingsCatalogueMarkdown()).toContain('SMTP_PASS');
    expect(renderSettingsCatalogueMarkdown()).not.toMatch(/very-secret|password value/i);
  });
});

describe('settings export migration (159)', () => {
  it('migrates a version 0 flat export to version 1 and rejects unknown versions/keys', () => {
    const migrated = migrateSettingsExport({ site_title: 'Old', posts_per_page: '25', timezone: 'Asia/Kolkata' });
    expect(migrated.version).toBe(1);
    expect(migrated.site).toMatchObject({ siteTitle: 'Old', postsPerPage: 25, timezone: 'Asia/Kolkata' });
    expect(() => migrateSettingsExport({ version: 99, site: {}, server: {} })).toThrow(/version/);
    expect(() => migrateSettingsExport({ version: 1, site: { nope: 1 }, server: {} })).toThrow(/nope/);
    expect(() => migrateSettingsExport({ version: 1, site: {}, server: { SMTP_PASS: 'x' } })).toThrow(/SMTP_PASS/);
  });
});
