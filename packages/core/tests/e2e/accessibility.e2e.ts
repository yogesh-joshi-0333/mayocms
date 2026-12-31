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
  ['audit log', '/admin/audit'],
  ['my account', '/admin/account'],
  ['themes', '/admin/themes'],
  ['plugins', '/admin/plugins'],
  ['menus', '/admin/menus'],
  ['widgets', '/admin/widgets'],
  ['forms', '/admin/forms'],
  ['models', '/admin/models'],
  ['routes', '/admin/routes'],
  ['customise', '/admin/customise'],
  ['categories', '/admin/taxonomies/category'],
  ['tags', '/admin/taxonomies/post_tag'],
  ['comments', '/admin/comments'],
  ['payments', '/admin/payments'],
  ['theme builder', '/admin/theme-builder'],
  ['webhooks', '/admin/webhooks'],
  ['redirects', '/admin/redirects'],
  ['marketplace', '/admin/marketplace'],
  ['ai proposals', '/admin/ai/proposals'],
  ['ai assistant', '/admin/ai/assistant'],
  ['ai settings', '/admin/ai/settings'],
  ['tools', '/admin/tools'],
  ['updates', '/admin/updates'],
  ['schema builder', '/admin/schema'],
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

  test('post editor with the block inserter and list view open has no serious axe violations', async ({ page }, testInfo) => {
    await page.goto('/admin/content/post/new');
    await waitForAdmin(page);
    await page.getByRole('textbox', { name: 'Content editor' }).click();
    await page.keyboard.type('Hello world');
    await page.getByRole('button', { name: 'Add block' }).click();
    await expect(page.getByLabel('Add a block', { exact: false }).first()).toBeVisible();
    await page.getByPlaceholder('Search blocks, e.g. photo').fill('photo');
    await expect(page.getByRole('region', { name: 'Add a block' }).getByRole('button', { name: 'Image', exact: true })).toBeVisible();
    await expectAccessible(page, testInfo);
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('button', { name: 'List view' }).click();
    await expect(page.getByRole('button', { name: /Go to block 1/ })).toBeVisible();
    await expectAccessible(page, testInfo);
  });

  // Dialogs when open: axe on the page behind a closed dialog proves nothing
  // about the dialog itself, so each of these opens one first.
  test('command palette open has no serious axe violations', async ({ page }, testInfo) => {
    await page.goto('/admin');
    await waitForAdmin(page);
    await page.getByRole('button', { name: /Search .* screens, content, users and media/ }).click();
    await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeVisible();
    await expectAccessible(page, testInfo);
    await page.keyboard.press('Escape');
  });

  test('edit-user form dialog open has no serious axe violations', async ({ page }, testInfo) => {
    await page.goto('/admin/users');
    await waitForAdmin(page);
    await page.getByRole('button', { name: /^Edit / }).first().click();
    await expect(page.getByRole('dialog', { name: /^Edit / })).toBeVisible();
    await expectAccessible(page, testInfo);
    await page.keyboard.press('Escape');
  });

  test('media library dialog open in the editor has no serious axe violations', async ({ page }, testInfo) => {
    await page.goto('/admin/content/post/new');
    await waitForAdmin(page);
    await page.getByRole('button', { name: 'Choose image', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Media Library' })).toBeVisible();
    await expectAccessible(page, testInfo);
    await page.getByRole('button', { name: 'Close Media Library' }).click();
  });

  test('danger confirm dialog open has no serious axe violations', async ({ page }, testInfo) => {
    await page.goto('/admin/content/post');
    await waitForAdmin(page);
    await page.getByRole('checkbox', { name: 'Select Hello accessible world' }).check();
    await page.getByLabel('Bulk action').selectOption('delete');
    await page.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(page.getByRole('alertdialog', { name: /Delete for good: 1 item/ })).toBeVisible();
    await expectAccessible(page, testInfo);
    // Cancel: nothing is deleted.
    await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('alertdialog')).toBeHidden();
  });
  test('media picker dialog in the editor has no serious axe violations', async ({ page }, testInfo) => {
    await page.goto('/admin/content/post/new');
    await waitForAdmin(page);
    await page.getByRole('textbox', { name: 'Content editor' }).click();
    await page.getByRole('button', { name: 'Add block' }).click();
    await page.getByPlaceholder('Search blocks, e.g. photo').fill('photo');
    await page.getByRole('region', { name: 'Add a block' }).getByRole('button', { name: 'Image', exact: true }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expectAccessible(page, testInfo);
  });

  test('footnote and code dialogs in the editor have no serious axe violations', async ({ page }, testInfo) => {
    await page.goto('/admin/content/post/new');
    await waitForAdmin(page);
    await page.getByRole('textbox', { name: 'Content editor' }).click();
    await page.keyboard.type('Hello world');
    await page.getByRole('button', { name: 'Add block' }).click();
    await page.getByPlaceholder('Search blocks, e.g. photo').fill('footnote');
    await page.getByRole('region', { name: 'Add a block' }).getByRole('button', { name: 'Footnote', exact: true }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expectAccessible(page, testInfo);
  });
});
