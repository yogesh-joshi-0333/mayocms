import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SCAN_ADVISORY_TEXT, ScanAdvisoryNote, ScanCleanBadge } from '../../src/admin/components/ScanNotice.js';

const view = (name: string) => readFileSync(join(__dirname, '..', '..', 'src', 'admin', 'views', name), 'utf8');

describe('upload scanner is shown as advisory (SECURITY.md)', () => {
  it('says the scan is a heuristic, not a guarantee', () => {
    expect(SCAN_ADVISORY_TEXT).toMatch(/heuristic, not a guarantee/);
    expect(renderToStaticMarkup(createElement(ScanAdvisoryNote))).toContain('not a guarantee');
  });

  it('clean badge does not claim the package passed', () => {
    const html = renderToStaticMarkup(createElement(ScanCleanBadge));
    expect(html).not.toMatch(/passed/i);
    expect(html).toContain('title="Uploads are scanned');
  });

  it('themes and plugins upload screens show the note', () => {
    for (const name of ['ThemesView.tsx', 'PluginsView.tsx']) expect(view(name)).toContain('<ScanAdvisoryNote />');
    expect(view('ThemesView.tsx')).not.toContain('Static Scan Passed');
  });
});
