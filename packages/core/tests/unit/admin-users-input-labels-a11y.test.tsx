import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { UsersView } from '../../src/admin/views/UsersView.js';

// Only the fields UsersView reads during the first render matter here.
const settings = { siteName: 'Test', adminColor: '#3366ff' } as never;
const currentUser = { id: 'u1', username: 'admin', displayName: 'Admin', email: 'a@example.com', role: 'super-admin', permissions: [] } as never;

describe('users view name inputs have an accessible name (placeholder is not a label)', () => {
  const html = renderToStaticMarkup(createElement(UsersView, { currentUser, settings }));

  it('application password name', () => {
    expect(html).toMatch(/<input[^>]*aria-label="Application password name"[^>]*placeholder="New application password name/);
  });

  it('passkey name', () => {
    expect(html).toMatch(/<input[^>]*aria-label="Passkey name"[^>]*placeholder="Passkey label/);
  });
});
