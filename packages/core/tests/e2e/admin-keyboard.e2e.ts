import { test, expect, type Page } from '@playwright/test';
import { expectAccessible, waitForAdmin } from './helpers';

// Things axe cannot see: where the keyboard focus goes, what Escape does, and what a screen reader hears
// when the admin changes screen without loading a new page.

const dialogs = [
  { name: 'invite user', path: '/admin/users', button: /^Invite/, title: 'Invite a user' },
  { name: 'create user', path: '/admin/users', button: /^(Create|Add|New) .*User$/i, title: 'Create New User' },
  { name: 'custom role', path: '/admin/users', button: 'New Role', title: 'Create Custom Role' },
  { name: 'webhook', path: '/admin/webhooks', button: /webhook$/i, title: 'New webhook' },
  { name: 'post type', path: '/admin/schema', button: 'New Post Type', title: 'New post type' },
  { name: 'form', path: '/admin/forms', button: /^(Create|New).*form$/i, title: 'Create form' },
] as const;

const focusInside = (page: Page) =>
  page.evaluate(() => !!document.activeElement?.closest('[role="dialog"],[role="alertdialog"]'));

for (const { name, path, button, title } of dialogs) {
  test(`${name} dialog keeps the keyboard inside, closes on Escape and gives focus back`, async ({ page }, testInfo) => {
    await page.goto(path);
    await waitForAdmin(page);
    const opener = page.getByRole('button', { name: button }).first();
    await opener.click();
    const dialog = page.getByRole('dialog', { name: title });
    await expect(dialog).toBeVisible();
    await expect.poll(() => focusInside(page)).toBe(true);

    // Shift+Tab from the first control and Tab past the last one both stay in the dialog.
    const stops = await dialog.locator('a[href], button, input, select, textarea').count();
    await page.keyboard.press('Shift+Tab');
    expect(await focusInside(page), 'Shift+Tab left the dialog').toBe(true);
    for (let i = 0; i < stops + 2; i++) {
      await page.keyboard.press('Tab');
      expect(await focusInside(page), `Tab ${i + 1} left the dialog`).toBe(true);
    }
    await expectAccessible(page, testInfo);

    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();
  });
}

test('each admin screen has its own browser title and is announced', async ({ page }) => {
  await page.goto('/admin');
  await waitForAdmin(page);
  await expect(page).toHaveTitle(/^Dashboard — /);
  await page.getByRole('navigation', { name: 'Admin' }).getByRole('button', { name: 'Redirects' }).click();
  await expect(page).toHaveTitle(/^Redirects — /);
  await expect(page.getByTestId('route-announcer')).toHaveText('Redirects');
});

test('the first Tab stop skips the sidebar', async ({ page }) => {
  await page.goto('/admin/redirects');
  await waitForAdmin(page);
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to main content' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('main')).toBeFocused();
});

test('the closed phone menu is out of the keyboard order', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/admin/redirects');
  await waitForAdmin(page);
  const link = page.getByRole('navigation', { name: 'Admin', includeHidden: true }).getByRole('button', { name: 'Plugins', includeHidden: true });
  await expect(link).toBeHidden();
  await page.getByRole('button', { name: 'Open sidebar' }).click();
  await expect(link).toBeVisible();
});
