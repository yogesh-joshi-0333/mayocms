import { describe, expect, it } from 'vitest';
import { cursorLinkHeader, decodeCursor, encodeCursor } from '../../src/server/http/cursor.js';
import { visibleDashboardWidgets } from '../../src/server/services/plugins/plugin-widgets.js';
import { PluginManifestSchema } from '../../src/server/services/plugins/plugin-loader.js';
import { describePluginDeclarations } from '../../src/server/services/plugins/plugin-declarations.js';

describe('core r7 plugin/api4 units', () => {
  it('cursor round-trips and rejects malformed values', () => {
    const cursor = encodeCursor(['2026-12-31T00:00:00.000Z', 'abc']);
    expect(decodeCursor(cursor, 2)).toEqual(['2026-12-31T00:00:00.000Z', 'abc']);
    expect(decodeCursor('not-a-cursor', 2)).toBeNull();
    expect(decodeCursor(cursor, 3)).toBeNull();
    expect(decodeCursor('', 2)).toBeNull();
    expect(decodeCursor(42, 2)).toBeNull();
    expect(cursorLinkHeader('/api/v1/comments', { status: 'pending', page: '2' }, cursor)).toContain('rel="next"');
    expect(cursorLinkHeader('/api/v1/comments', { status: 'pending', page: '2' }, cursor)).not.toContain('page=');
  });

  it('dashboard widgets filter by permission, super-admin sees all', () => {
    const plugins = [{
      slug: 'carts', name: 'Carts', adminPath: '/carts',
      dashboardWidgets: [
        { id: 'open', title: 'Open carts' },
        { id: 'revenue', title: 'Revenue', permission: 'settings:manage' },
      ],
    }];
    expect(visibleDashboardWidgets(plugins, { roleId: 'editor', permissions: [] }).map((w) => w.id)).toEqual(['open']);
    expect(visibleDashboardWidgets(plugins, { roleId: 'admin', permissions: ['settings:manage'] })).toHaveLength(2);
    expect(visibleDashboardWidgets(plugins, { roleId: 'super-admin', permissions: [] })).toHaveLength(2);
  });

  it('manifest jobs/widgets validate, reject duplicates, and reach the consent screen', () => {
    const base = { slug: 'carts', name: 'Carts', version: '1.0.0' };
    const ok = PluginManifestSchema.parse({
      ...base,
      jobs: [{ name: 'remind', description: 'Reminder' }],
      dashboardWidgets: [{ id: 'open', title: 'Open carts', permission: 'settings:manage' }],
    });
    const kinds = describePluginDeclarations(ok).map((d) => d.kind);
    expect(kinds).toContain('jobs');
    expect(kinds).toContain('widgets');
    expect(() => PluginManifestSchema.parse({ ...base, jobs: [{ name: 'a' }, { name: 'a' }] })).toThrow();
    expect(() => PluginManifestSchema.parse({ ...base, dashboardWidgets: [{ id: 'a', title: 'A' }, { id: 'a', title: 'B' }] })).toThrow();
    expect(() => PluginManifestSchema.parse({ ...base, jobs: [{ name: 'Bad Name' }] })).toThrow();
  });
});
