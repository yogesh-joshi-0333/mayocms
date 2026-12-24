import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PermissionWarning } from '../../src/admin/components/RolesSection.js';

describe('Admin → Roles permission warnings (R-04)', () => {
  it('warns next to plugins:manage', () => {
    const html = renderToStaticMarkup(createElement(PermissionWarning, { id: 'plugins:manage' }));
    expect(html).toContain('role="note"');
    expect(html).toMatch(/server administrator/);
    expect(html).toMatch(/Super Admin/);
  });
  it('shows nothing for ordinary permissions', () => {
    expect(renderToStaticMarkup(createElement(PermissionWarning, { id: 'posts:read' }))).toBe('');
  });
});
