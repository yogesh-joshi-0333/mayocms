import { test, expect } from '@playwright/test';
import sharp from 'sharp';
import { ADMIN, waitForAdmin } from './helpers';

// G16: basic end-to-end flows through the real admin UI.

test('log in through the admin login form', async ({ browser }) => {
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  await page.goto('/admin/login');
  await page.getByLabel('Email or Username').fill(ADMIN.email);
  await page.getByLabel('Password', { exact: true }).fill(ADMIN.password);
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/?$/);
  await waitForAdmin(page);
  await context.close();
});

test('create and publish a post with a table (keyboard), then see it on the site', async ({ page }) => {
  await page.goto('/admin/content/post/new');
  await waitForAdmin(page);
  await page.getByLabel('Title', { exact: true }).fill('Published from the browser');
  await page.getByLabel('URL Slug').fill('published-from-the-browser');
  const editor = page.getByRole('textbox', { name: 'Content editor' });
  await editor.click();
  await page.keyboard.type('Written in an end-to-end test.');
  await page.keyboard.press('Enter');
  // Slash menu, keyboard only.
  await page.keyboard.type('/');
  const slashMenu = page.getByRole('listbox', { name: 'Insert block' });
  await expect(slashMenu).toBeVisible();
  for (let i = 0; i < 20; i++) {
    if ((await slashMenu.getByRole('option', { selected: true }).textContent()) === '/Table') break;
    await page.keyboard.press('ArrowDown');
  }
  await page.keyboard.press('Enter');
  await expect(editor.locator('th')).toHaveCount(3);
  await page.keyboard.type('Column A');
  await page.keyboard.press('Tab');
  await page.keyboard.type('Column B');
  await page.getByRole('button', { name: 'Add row below' }).click();
  await expect(editor.locator('tr')).toHaveCount(4);
  // The cursor is still in the second column ("Column B"), so that column goes.
  await page.getByRole('button', { name: 'Delete column' }).click();
  await expect(editor.locator('tr').first().locator('th')).toHaveCount(2);
  await expect(editor.getByText('Column B')).toHaveCount(0);
  // Escape leaves the table for its tools (Tab moves between cells).
  await editor.locator('td').first().click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Add row below' })).toBeFocused();

  await page.getByLabel('Publication status').selectOption('published');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  // A new post stays open in the editor once saved, and says so.
  await expect(page).toHaveURL(/\/admin\/content\/post\/edit\/[^/]+$/);
  await expect(page.getByText('Published.', { exact: true })).toBeVisible();

  await page.goto('/post/published-from-the-browser');
  await expect(page.getByText('Written in an end-to-end test.')).toBeVisible();
  // On a phone the comment form fits: nothing makes the page wider than the screen.
  const size = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(page.getByPlaceholder('Your Email *')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  if (size) await page.setViewportSize(size);
  const region = page.getByRole('region', { name: 'Table 1: Column A' });
  await expect(region).toBeVisible();
  await expect(region.getByRole('columnheader', { name: 'Column A' })).toBeVisible();
});

test('upload an image in the media library', async ({ page }) => {
  await page.goto('/admin/media');
  await waitForAdmin(page);
  const png = await sharp({ create: { width: 16, height: 16, channels: 3, background: '#0f766e' } }).png().toBuffer();
  const uploaded = page.waitForResponse((r) => r.url().includes('/api/v1/media') && r.request().method() === 'POST');
  await page.locator('input[type="file"]').setInputFiles({ name: 'e2e-pixel.png', mimeType: 'image/png', buffer: png });
  const response = await uploaded;
  expect(response.ok(), await response.text()).toBe(true);
  await expect(page.getByText('e2e-pixel', { exact: false }).first()).toBeVisible();
});

test('change the site colour in Customise and see it on the site', async ({ page }) => {
  await page.goto('/admin/customise');
  await waitForAdmin(page);
  const colour = '#0f766e';
  await page.getByLabel('Site colour: custom colour').fill(colour);
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByText('Published. Visitors now see these changes.')).toBeVisible();
  const html = await (await page.request.get('/')).text();
  expect(html.toLowerCase()).toContain(colour);
});
