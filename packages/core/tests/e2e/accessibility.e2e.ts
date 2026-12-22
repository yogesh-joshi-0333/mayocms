import { test, expect } from '@playwright/test';
import { expectAccessible, waitForAdmin } from './helpers';

// C25 / G16: axe (WCAG 2.2 AA) on every main public and admin screen.

const publicPages = [
  ['home', '/'],
  ['post', '/post/hello-accessible-world'],
  ['page', '/about-us'],
  ['search results', '/search?q=lighthouses'],
  ['404', '/this-page-does-not-exist'],
  ['member login', '/login'],
  ['member sign-up', '/register'],
] as const;

test.describe('public site', () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  for (const [name, path] of publicPages) {
    test(`${name} has no serious axe violations`, async ({ page }, testInfo) => {
      await page.goto(path);
      await expectAccessible(page, testInfo);
    });
  }
});

test('admin login has no serious axe violations', async ({ browser }, testInfo) => {
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  await page.goto('/admin/login');
  await expect(page.getByRole('button', { name: 'Sign In', exact: true })).toBeVisible();
  await expectAccessible(page, testInfo);
  await context.close();
});

const adminPages = [
  ['dashboard', '/admin'],
  ['posts list', '/admin/content/post'],
  ['media', '/admin/media'],
  ['settings', '/admin/settings'],
  ['users', '/admin/users'],
  ['themes', '/admin/themes'],
  ['plugins', '/admin/plugins'],
  ['menus', '/admin/menus'],
  ['forms', '/admin/forms'],
  ['models', '/admin/models'],
  ['routes', '/admin/routes'],
  ['customise', '/admin/customise'],
  ['pages list', '/admin/content/page'],
  ['categories', '/admin/taxonomies/category'],
  ['tags', '/admin/taxonomies/post_tag'],
  ['comments', '/admin/comments'],
  ['theme builder', '/admin/theme-builder'],
  ['redirects', '/admin/redirects'],
  ['marketplace', '/admin/marketplace'],
  ['webhooks', '/admin/webhooks'],
  ['payments', '/admin/payments'],
  ['tools', '/admin/tools'],
  ['updates', '/admin/updates'],
  ['post types and fields', '/admin/schema'],
  ['AI assistant', '/admin/ai/assistant'],
  ['AI proposals', '/admin/ai/proposals'],
  ['AI policy and log', '/admin/ai/settings'],
] as const;

test.describe('admin', () => {
  for (const [name, path] of adminPages) {
    test(`${name} has no serious axe violations`, async ({ page }, testInfo) => {
      await page.goto(path);
      await waitForAdmin(page);
      await expectAccessible(page, testInfo);
    });
  }

  test('post editor with a table block has no serious axe violations', async ({ page }, testInfo) => {
    await page.goto('/admin/content/post/new');
    await waitForAdmin(page);
    await page.getByRole('textbox', { name: 'Content editor' }).click();
    await page.getByRole('button', { name: 'Table', exact: true }).click();
    await expect(page.getByRole('toolbar', { name: 'Table tools' })).toBeVisible();
    await expect(page.locator('.ProseMirror table th')).toHaveCount(3);
    await expectAccessible(page, testInfo);
  });
});
