import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isValidLogoUrl, resolveLogoUrl } from '../../src/shared/logo-url.js';

const dbDir = join(__dirname, '../../src/server/db');

describe('PostgreSQL gives admins and editors posts:edit-others', () => {
  it('a PostgreSQL migration grants it, like the SQLite and MySQL ones', () => {
    const journal = JSON.parse(readFileSync(join(dbDir, 'pg-migrations/meta/_journal.json'), 'utf8')) as { entries: Array<{ tag: string }> };
    const withIt = journal.entries.filter((e) => readFileSync(join(dbDir, 'pg-migrations', `${e.tag}.sql`), 'utf8').includes('posts:edit-others'));
    expect(withIt.length).toBeGreaterThan(0);
    const sql = readFileSync(join(dbDir, 'pg-migrations', `${withIt[0]!.tag}.sql`), 'utf8');
    expect(sql).toMatch(/'super-admin', 'admin', 'editor'/);
    expect(sql).toContain('ON CONFLICT DO NOTHING');
  });
});

describe('logo address', () => {
  it('accepts empty, a path on the site and a web address', () => {
    for (const v of ['', '/uploads/logo.png', 'https://example.com/logo.svg', 'http://example.com/a.png']) expect(isValidLogoUrl(v), v).toBe(true);
  });
  it('refuses text that is not a web address', () => {
    for (const v of ['http://', 'https://', 'javascript:alert(1)', 'data:image/png;base64,AAAA', 'my logo.png', 'ftp://x/y.png']) expect(isValidLogoUrl(v), v).toBe(false);
  });
  it('a bad value stored earlier gives null instead of an error when a page is drawn', () => {
    expect(() => resolveLogoUrl('http://', 'https://site.test/page')).not.toThrow();
    expect(resolveLogoUrl('http://', 'https://site.test/page')).toBeNull();
    expect(resolveLogoUrl('/uploads/a.png', 'https://site.test/page')).toBe('https://site.test/uploads/a.png');
  });
  it('the page head and all three save routes use it', () => {
    const src = (p: string) => readFileSync(join(__dirname, '../../src/server', p), 'utf8');
    expect(src('theme-components/MayoHead.astro')).toContain('resolveLogoUrl(settings.logoUrl');
    for (const f of ['routes/customizer.ts', 'routes/setup.ts']) expect(src(f)).toContain('isValidLogoUrl');
    // Settings save and settings import share one schema, and it checks the logo address.
    expect(src('services/system/site-settings-schema.ts')).toContain('isValidLogoUrl');
    expect(src('routes/settings.ts')).toContain('UpdateSettingsSchema');
    expect(src('services/system/settings-transfer.ts')).toContain('UpdateSettingsSchema');
  });
});
