import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const card = readFileSync(resolve(__dirname, '../../src/admin/components/SiteKindCard.tsx'), 'utf8');
const dash = readFileSync(resolve(__dirname, '../../src/admin/views/DashboardView.tsx'), 'utf8');

describe('dashboard: site kind card (#51)', () => {
  it('reads the plan and installs nothing by itself', () => {
    expect(card).toContain('/api/v1/tools/site-kind-plan');
    expect(card).not.toMatch(/method:\s*'(DELETE|PUT)'/);
  });
  it('adds sample content of the active theme only after the owner agrees', () => {
    expect(card).toContain('/sample-content');
    expect(card).toContain('confirmDialog');
    expect(card.indexOf('confirmDialog(')).toBeLessThan(card.indexOf("method: 'POST'"));
  });
  it('sends each open line to the page where the owner decides', () => {
    expect(card).toContain("'/admin/themes'");
    expect(card).toContain("'/admin/plugins'");
    expect(card).toContain("'/admin/content/page'");
  });
  it('says the sample content is published, as the service adds it (not drafts)', () => {
    expect(card).not.toContain('as drafts');
    expect(card).toContain('published');
  });
  it('is shown on the dashboard', () => {
    expect(dash).toContain('<SiteKindCard onNavigate={onNavigate} />');
  });
});
