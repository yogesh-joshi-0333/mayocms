import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const src = readFileSync(resolve(__dirname, '../../src/admin/views/ThemesView.tsx'), 'utf8');

describe('themes page: sample content button (#49)', () => {
  it('has a button that calls the sample content routes', () => {
    expect(src).toMatch(/aria-label=\{`Sample content of \$\{theme\.name\}`\}/);
    expect(src).toContain('/sample-content');
    expect(src).toMatch(/method: 'POST'/);
    expect(src).toMatch(/method: 'DELETE'/);
  });
  it('says the sample content is published, as the service adds it (not drafts)', () => {
    expect(src).not.toContain('as drafts');
    expect(src).toContain('published example');
  });
  it('asks before adding and before removing', () => {
    const handler = src.slice(src.indexOf('const handleSampleContent'), src.indexOf('const startBuildPolling'));
    expect((handler.match(/confirmDialog\(/g) ?? []).length).toBe(2);
    expect(handler.indexOf('confirmDialog(')).toBeLessThan(handler.indexOf("method: 'DELETE'"));
    expect(handler.lastIndexOf('confirmDialog(')).toBeLessThan(handler.indexOf("method: 'POST'"));
  });
});
