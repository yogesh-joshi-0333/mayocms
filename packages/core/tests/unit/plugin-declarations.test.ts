import { describe, it, expect } from 'vitest';
import { PluginManifestSchema } from '../../src/server/services/plugins/plugin-loader.js';
import { describePluginDeclarations } from '../../src/server/services/plugins/plugin-declarations.js';

describe('consent screen v2: plugin declarations in plain words', () => {
  it('lists menus, tables, capabilities, roles and provided hooks', () => {
    const manifest = PluginManifestSchema.parse({
      slug: 'help-desk',
      name: 'Help desk',
      version: '1.0.0',
      permissions: ['rest:register', 'models:own'],
      provides: { actions: ['ticket_closed'], filters: [{ name: 'priority', description: 'x' }] },
      capabilities: [{ name: 'manage', description: 'Manage tickets', roles: ['editor'] }],
      roles: [{ name: 'agent', label: 'Agent', capabilities: ['help-desk:manage'] }],
      models: [{ slug: 'ticket', label: 'Tickets', publicRead: true, fields: [{ name: 'subject', label: 'Subject', type: 'text' }] }],
      admin: { menu: [{ id: 'desk', label: 'Help Desk', children: [{ id: 't', label: 'Tickets', model: 'ticket' }] }], pages: {} },
    });
    const out = describePluginDeclarations(manifest);
    expect(out.map((d) => d.kind)).toEqual(['admin', 'models', 'capabilities', 'roles', 'hooks']);
    const text = JSON.stringify(out);
    expect(text).toContain('help_desk_ticket (Tickets): subject. Readable by anyone.');
    expect(text).toContain('Visible to users with settings:manage');
    expect(text).toContain('help-desk:manage: Manage tickets (given to: editor)');
    expect(text).toContain('Agent (help-desk-agent): help-desk:manage');
    expect(text).toContain('action help-desk/ticket_closed');
    expect(text).toContain('filter help-desk/priority');
  });

  it('lists declared secrets and rejects bad or duplicate secret names', () => {
    const base = { slug: 'p', name: 'P', version: '1.0.0' };
    const out = describePluginDeclarations(PluginManifestSchema.parse({ ...base, secrets: [{ name: 'api-key', label: 'API key', description: 'From your account' }] }));
    expect(out.map((d) => d.kind)).toEqual(['secrets']);
    expect(out[0].items).toEqual(['api-key (API key): From your account']);
    expect(PluginManifestSchema.safeParse({ ...base, secrets: [{ name: 'Bad Name', label: 'x' }] }).success).toBe(false);
    expect(PluginManifestSchema.safeParse({ ...base, secrets: [{ name: 'a', label: 'x' }, { name: 'a', label: 'y' }] }).success).toBe(false);
  });

  it('is empty for a plugin that declares nothing extra', () => {
    expect(describePluginDeclarations(PluginManifestSchema.parse({ slug: 'p', name: 'P', version: '1.0.0' }))).toEqual([]);
  });
});
