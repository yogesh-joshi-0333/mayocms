import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, type TestInfo } from '@playwright/test';

export const ADMIN = { username: 'admin', email: 'admin@example.com', password: 'E2e-Password-123!' };

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

/**
 * Runs axe with the WCAG 2.2 AA rule set. Serious and critical violations fail the test;
 * moderate and minor ones are reported as warnings (test annotations + console).
 */
export async function expectAccessible(page: Page, testInfo: TestInfo) {
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  const describe = (v: (typeof violations)[number]) =>
    `[${v.impact}] ${v.id}: ${v.help}\n${v.nodes.map((n) => `    ${n.target.join(' ')} — ${n.failureSummary?.split('\n').join(' ')}`).join('\n')}`;
  const blocking = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  for (const v of violations.filter((x) => !blocking.includes(x))) {
    testInfo.annotations.push({ type: 'a11y warning', description: describe(v) });
    console.warn(`a11y warning on ${page.url()}\n${describe(v)}`);
  }
  expect(blocking.map(describe), `serious/critical axe violations on ${page.url()}`).toEqual([]);
}

/** Waits until the admin SPA has rendered a view (its main heading) and settled. */
export async function waitForAdmin(page: Page) {
  await expect(page.locator('main h1, main h2').first()).toBeVisible();
  await page.waitForLoadState('networkidle');
}
