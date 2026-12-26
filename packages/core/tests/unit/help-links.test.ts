import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HELP_PAGES, helpUrlFor } from '../../src/admin/help-links.js';

const root = join(__dirname, '../../../..');
const docs = join(root, 'docs/site/src/content/docs');

describe('admin help links', () => {
  it('every admin route in AdminApp has an entry', () => {
    const app = readFileSync(join(__dirname, '../../src/admin/AdminApp.tsx'), 'utf8');
    const routes = [...app.matchAll(/currentPath === '(\/admin[^']*)'/g)].map((m) => m[1]!).filter((r) => !/login|reset-password/.test(r));
    expect(routes.length).toBeGreaterThan(15);
    for (const r of routes) expect(HELP_PAGES[r], `no help page for ${r}`).toBeTruthy();
  });
  it('every mapped docs page exists', () => {
    for (const [route, page] of Object.entries(HELP_PAGES)) {
      const ok = existsSync(join(docs, `${page}.mdx`)) || existsSync(join(docs, page, 'index.mdx'));
      expect(ok, `${route} -> ${page} is missing in docs`).toBe(true);
    }
  });
  it('builds the address, hides on "off" and follows an agency base', () => {
    expect(helpUrlFor('/admin/users', '')).toBe('https://mayo.devyogesh.com/docs/basics/users-and-roles/');
    expect(helpUrlFor('/admin/users', 'off')).toBeNull();
    expect(helpUrlFor('/admin/users', 'https://help.agency.test/guide')).toBe('https://help.agency.test/guide/basics/users-and-roles/');
    expect(helpUrlFor('/admin/content/post', undefined)).toContain('/basics/admin/');
    expect(helpUrlFor('/admin/nowhere', '')).toBeNull();
  });
});
