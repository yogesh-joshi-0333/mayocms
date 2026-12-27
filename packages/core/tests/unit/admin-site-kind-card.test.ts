import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const card = readFileSync(resolve(__dirname, '../../src/admin/components/SiteKindCard.tsx'), 'utf8');
const dash = readFileSync(resolve(__dirname, '../../src/admin/views/DashboardView.tsx'), 'utf8');

describe('dashboard: site kind card (#51)', () => {
  it('reads the plan and installs nothing by itself', () => {
    expect(card).toContain('/api/v1/tools/site-kind-plan');
    expect(card).not.toMatch(/method:\s*'(POST|PUT|DELETE)'/);
  });
  it('sends each open line to the page where the owner decides', () => {
    expect(card).toContain("'/admin/themes'");
    expect(card).toContain("'/admin/plugins'");
    expect(card).toContain("'/admin/content/page'");
  });
  it('is shown on the dashboard', () => {
    expect(dash).toContain('<SiteKindCard onNavigate={onNavigate} />');
  });
});
