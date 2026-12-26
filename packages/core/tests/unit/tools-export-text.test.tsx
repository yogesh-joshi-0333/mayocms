import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ToolsView } from '../../src/admin/views/ToolsView.js';

describe('the JSON export screen says what the file holds', () => {
  it('is no backup and points to Backups', () => {
    const html = renderToStaticMarkup(createElement(ToolsView, { settings: { siteName: 'Test', primaryColor: '#3366ff' } as never }));
    expect(html).not.toMatch(/portable JSON backup/i);
    expect(html).toMatch(/not a backup/i);
    expect(html).toMatch(/Database Backups/);
    for (const missing of ['media files', 'comments', 'authors', 'passwords of protected posts']) expect(html).toContain(missing);
  });
});
