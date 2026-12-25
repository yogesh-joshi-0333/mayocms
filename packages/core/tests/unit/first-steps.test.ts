import { describe, expect, it } from 'vitest';
import { evaluateFirstSteps, type FirstStepsFacts } from '../../src/server/services/system/first-steps.js';

const fresh: FirstStepsFacts = {
  siteTitle: 'My Mayo Site', logoUrl: '', activeTheme: 'default', menuItemIds: ['nav-home', 'nav-blog'],
  ownContentCount: 0, emailTested: false, hasBackup: false,
};
const done = (f: FirstStepsFacts, id: string) => evaluateFirstSteps(f).find((s) => s.id === id)!.done;

describe('first steps', () => {
  it('a fresh install has nothing done (sample content and seeded menu do not count)', () => {
    expect(evaluateFirstSteps(fresh).every((s) => !s.done)).toBe(true);
  });
  it('ticks each step from real data', () => {
    expect(done({ ...fresh, siteTitle: 'Acme' }, 'site-name')).toBe(true);
    expect(done({ ...fresh, logoUrl: '/uploads/l.png' }, 'logo')).toBe(true);
    expect(done({ ...fresh, activeTheme: 'verbena' }, 'theme')).toBe(true);
    expect(done({ ...fresh, menuItemIds: ['nav-home', 'item-123'] }, 'menu')).toBe(true);
    expect(done({ ...fresh, ownContentCount: 1 }, 'first-page')).toBe(true);
    expect(done({ ...fresh, emailTested: true }, 'test-email')).toBe(true);
    expect(done({ ...fresh, hasBackup: true }, 'backup')).toBe(true);
  });
});
