import { test, expect } from '@playwright/test';
import { expectAccessible, waitForAdmin } from './helpers';

// Task 78: the editor and media library on a phone-sized screen — writing,
// the block inserter and the media picker must work without sideways scroll.
test.describe('phone editor and media', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  async function expectNoSidewaysScroll(page: import('@playwright/test').Page) {
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  }

  test('write in the editor and open the block inserter', async ({ page }, testInfo) => {
    await page.goto('/admin/content/post/new');
    await waitForAdmin(page);
    const editor = page.getByRole('textbox', { name: 'Content editor' });
    await editor.click();
    await page.keyboard.type('Written on a phone');
    await expect(editor).toContainText('Written on a phone');
    await page.getByRole('button', { name: 'Add block' }).click();
    await expect(page.getByLabel('Add a block', { exact: false }).first()).toBeVisible();
    await expectNoSidewaysScroll(page);
    await expectAccessible(page, testInfo);
  });

  test('media library fits the phone screen', async ({ page }, testInfo) => {
    await page.goto('/admin/media');
    await waitForAdmin(page);
    await expectNoSidewaysScroll(page);
    await expectAccessible(page, testInfo);
  });

  test('widgets screen fits the phone screen', async ({ page }) => {
    await page.goto('/admin/widgets');
    await waitForAdmin(page);
    await expect(page.getByRole('button', { name: 'Save widgets' })).toBeVisible();
    await expectNoSidewaysScroll(page);
  });
});
