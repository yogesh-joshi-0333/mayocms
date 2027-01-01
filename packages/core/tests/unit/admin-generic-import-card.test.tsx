import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { GenericImportReportView, addImportRun, describeGenericReport } from '../../src/admin/components/GenericImportCard.js';

describe('admin generic import card (tasks 76/77)', () => {
  it('words a dry run and a real run plainly', () => {
    expect(describeGenericReport({ imported: 3, skippedDuplicates: 1, preview: true, errors: [] }))
      .toContain('Dry run: 3 would be imported, 1 already here');
    expect(describeGenericReport({ imported: 3, skippedDuplicates: 0, preview: false, errors: [{ item: 'Row 2', error: 'No title' }] }))
      .toContain('Imported 3');
  });

  it('adds up the runs of a large file: posts of an earlier run are not "already here"', () => {
    const first = addImportRun(null, { imported: 1000, skippedDuplicates: 2, preview: false, remaining: 503, errors: [] });
    expect(describeGenericReport(first)).toBe('Imported 1000, skipped 2 already here. 503 still to go.');
    const second = addImportRun(first, { imported: 503, skippedDuplicates: 1002, preview: false, remaining: 0, errors: [] });
    expect(describeGenericReport(second)).toBe('Imported 1503, skipped 2 already here.');
  });

  it('shows per-row errors and unknown model columns', () => {
    const html = renderToStaticMarkup(createElement(GenericImportReportView, {
      report: {
        imported: 1, skippedDuplicates: 0, preview: false, unknownColumns: ['colour'],
        errors: [{ item: 'Row 3', error: 'pages: not a number' }],
      },
    }));
    expect(html).toContain('Row 3');
    expect(html).toContain('colour');
  });

  it('is mounted on the Tools screen and posts to the generic import route', () => {
    const tools = readFileSync(new URL('../../src/admin/views/ToolsView.tsx', import.meta.url), 'utf8');
    expect(tools).toContain('<GenericImportCard />');
    const card = readFileSync(new URL('../../src/admin/components/GenericImportCard.tsx', import.meta.url), 'utf8');
    expect(card).toContain('/api/v1/tools/import-generic');
    expect(card).toContain('Dry run first');
  });
});
