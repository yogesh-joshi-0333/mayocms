import { describe, it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { SITE_KINDS, allSiteKindPlans, isSiteKind, planForSiteKind } from '../../src/server/services/installer/site-kinds.js';

const repo = join(__dirname, '..', '..', '..', '..');

describe('setup: "What are you building?" site kinds', () => {
  it('has the five kinds and rejects anything else', () => {
    expect([...SITE_KINDS]).toEqual(['blog', 'business', 'shop', 'portfolio', 'course']);
    expect(isSiteKind('blog')).toBe(true);
    expect(isSiteKind('__proto__')).toBe(false);
    expect(isSiteKind(undefined)).toBe(false);
  });

  it('every plan names a theme and plugins that ship with Mayo, and pages with a home-safe slug', () => {
    for (const plan of allSiteKindPlans()) {
      expect(existsSync(join(repo, 'free-themes', plan.theme, 'theme.json')), `${plan.kind} theme ${plan.theme}`).toBe(true);
      for (const p of plan.plugins) expect(existsSync(join(repo, 'free-plugins', p)), `${plan.kind} plugin ${p}`).toBe(true);
      expect(plan.pages.length).toBeGreaterThan(0);
      for (const page of plan.pages) expect(page.slug).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
      expect(new Set(plan.pages.map((p) => p.slug)).size).toBe(plan.pages.length);
    }
  });

  it('leaves out what is not available here', () => {
    const plan = planForSiteKind('blog', { themes: new Set(['other']), plugins: new Set(['mayo-seo']) });
    expect(plan.theme).toBe('');
    expect(plan.plugins).toEqual(['mayo-seo']);
  });

  it('returns copies, so a caller cannot change the plans', () => {
    planForSiteKind('blog').pages[0]!.title = 'x';
    expect(planForSiteKind('blog').pages[0]!.title).toBe('About');
  });
});
