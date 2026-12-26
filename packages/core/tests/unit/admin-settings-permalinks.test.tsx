import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SettingsView } from '../../src/admin/views/SettingsView.js';

// Scan B8: the permalink structure setting was saved but no URL ever used it
// (links are /<slug> for pages and /<type>/<slug> for the rest everywhere).
// The admin must not offer a choice that does nothing.
const settings = { siteName: 'Test', primaryColor: '#3366ff' } as never;
const noop = () => {};

describe('settings screen does not offer a permalink structure that does nothing', () => {
  it('has no Permalinks tab; timezone and date format live under Date & Time', () => {
    const html = renderToStaticMarkup(createElement(SettingsView, { settings, onSettingsUpdated: noop }));
    expect(html).not.toMatch(/Permalinks/);
    expect(html).toMatch(/Date &amp; Time/);
  });

  it('the Date & Time tab shows timezone and date format and the real link pattern, no permalink select', () => {
    const html = renderToStaticMarkup(createElement(SettingsView, { settings, onSettingsUpdated: noop, initialTab: 'datetime' }));
    expect(html).toMatch(/id="settings-timezone"/);
    expect(html).toMatch(/id="settings-date-format"/);
    expect(html).not.toMatch(/settings-permalink-structure/);
    expect(html).not.toMatch(/<select[^>]*permalink/i);
    expect(html).toMatch(/\/&lt;type&gt;\/&lt;slug&gt;/);
  });
});

describe('settings API has no permalink structure leftover', () => {
  it('neither reads nor stores permalink_structure', () => {
    const src = readFileSync('src/server/routes/settings.ts', 'utf8');
    expect(src).not.toMatch(/permalinkStructure/);
    expect(src).not.toMatch(/permalink_structure/);
  });
});
