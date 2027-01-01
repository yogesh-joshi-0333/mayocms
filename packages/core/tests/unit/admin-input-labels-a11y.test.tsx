import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MediaManager } from '../../src/admin/components/MediaLibraryModal.js';
import { ContentListView } from '../../src/admin/views/ContentListView.js';
import { DashboardView } from '../../src/admin/views/DashboardView.js';
import { ToolsView } from '../../src/admin/views/ToolsView.js';

const noop = () => {};
// Only the fields these views read during the first render matter here.
const settings = { siteName: 'Test', primaryColor: '#3366ff' } as never;
const user = { id: 'u1', username: 'admin', displayName: 'Admin', email: 'a@example.com', role: 'super-admin', permissions: [] } as never;
const postType = { slug: 'post', name: 'Post', pluralName: 'Posts' } as never;

describe('admin text inputs have an accessible name (placeholder is not a label)', () => {
  it('media library search', () => {
    const html = renderToStaticMarkup(createElement(MediaManager, { settings }));
    expect(html).toMatch(/<input[^>]*aria-label="Search media"[^>]*placeholder="Search media/);
  });

  it('content list search', () => {
    const html = renderToStaticMarkup(createElement(ContentListView, { postType, settings, onCreateNew: noop, onEditItem: noop }));
    expect(html).toMatch(/<input[^>]*aria-label="Search posts"/);
  });

  it('dashboard quick draft title and content', () => {
    const html = renderToStaticMarkup(createElement(DashboardView, { user, settings, onNavigate: noop }));
    expect(html).toMatch(/<input[^>]*aria-label="Quick draft title"/);
    expect(html).toMatch(/<textarea[^>]*aria-label="Quick draft content"/);
  });

  it('tools content search', () => {
    const html = renderToStaticMarkup(createElement(ToolsView, { settings, search: '?tab=content' }));
    expect(html).toMatch(/<input[^>]*aria-label="Search published content"/);
  });
});
