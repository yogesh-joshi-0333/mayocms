/**
 * A `pluginForm` block posts to /api/v1/<plugin><action> with the visitor's session. Blocks can come from a
 * `the_content` filter, so `plugin` is untrusted: it must name an active plugin that mounted REST routes, and
 * never a core API (users, plugins, settings, ...), or one click by an admin runs a core admin request.
 */
import { afterEach, describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderPluginForm } from '../../src/server/services/plugins/plugin-forms.js';
import { CORE_API_PREFIXES, forgetPluginRoutes, notePluginRoutes } from '../../src/server/services/plugins/plugin-routes-registry.js';

const form = { action: '/toggle', submit: 'Continue reading', fields: [{ type: 'hidden', name: 'x', value: '1' }] };

describe('pluginForm blocks only post to a plugin’s own mounted routes', () => {
  afterEach(() => {
    forgetPluginRoutes('shop');
    forgetPluginRoutes('users');
  });

  it('renders nothing for a core API or a plugin without mounted routes', () => {
    for (const plugin of ['users', 'plugins', 'settings', 'shop']) {
      expect(renderPluginForm({ plugin, form }), plugin).toBe('');
    }
  });

  it('renders nothing for a core API name even if a plugin with that slug mounted routes', () => {
    notePluginRoutes('users');
    expect(renderPluginForm({ plugin: 'users', form })).toBe('');
  });

  it('renders the form for an active plugin with mounted routes', () => {
    notePluginRoutes('shop');
    expect(renderPluginForm({ plugin: 'shop', form })).toContain('action="/api/v1/shop/toggle"');
  });

  it('lists every core router mounted in routes/api.ts', () => {
    const api = readFileSync(join(import.meta.dirname, '../../src/server/routes/api.ts'), 'utf8');
    const mounted = [...api.matchAll(/router\.use\((\[[^\]]*\]|'[^']*')/g)].flatMap((m) => [...m[1]!.matchAll(/'\/([a-z0-9-]+)'/g)].map((p) => p[1]!));
    expect(mounted.length).toBeGreaterThan(20);
    expect(mounted.filter((p) => !CORE_API_PREFIXES.has(p))).toEqual([]);
  });
});
