import { test, expect } from '@playwright/test';
import AdmZip from 'adm-zip';
import sharp from 'sharp';
import { ADMIN, waitForAdmin } from './helpers';

// G16: basic end-to-end flows through the real admin UI.

test('log in through the admin login form', async ({ browser }) => {
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  await page.goto('/admin/login');
  await page.getByLabel('Email or Username').fill(ADMIN.email);
  await page.getByLabel('Password', { exact: true }).fill(ADMIN.password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/?$/);
  await waitForAdmin(page);
  await context.close();
});

test('public sign-in: the password can be shown, and is hidden again on sending', async ({ browser }) => {
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  await page.goto('/login');
  const password = page.locator('#login-password');
  await page.getByLabel('Username or Email').fill(ADMIN.email);
  await password.fill('not-the-password');
  await page.getByRole('button', { name: 'Show password' }).click();
  await expect(password).toHaveAttribute('type', 'text');
  await page.getByRole('button', { name: 'Sign In' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(password).toHaveAttribute('type', 'password');
  await password.fill(ADMIN.password);
  await password.press('Enter');
  await expect(page).toHaveURL(/\/account$/);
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
  // Typing a name narrows the list; removing it brings the full list back.
  await page.keyboard.type('tab');
  await expect(slashMenu.getByRole('option')).toHaveText(['/Table']);
  for (let i = 0; i < 3; i++) await page.keyboard.press('Backspace');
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

test('the button that inserts the chosen picture is on screen at once', async ({ page }) => {
  await page.goto('/admin/content/post/new');
  await waitForAdmin(page);
  await page.getByRole('button', { name: 'Image', exact: true }).click();
  const library = page.getByRole('dialog', { name: 'Media Library' });
  await library.locator('img').first().click();
  // Without scrolling: it used to sit under all the file details, below the fold.
  await expect(library.getByRole('button', { name: 'Insert Selected Asset' })).toBeInViewport({ ratio: 1 });
});

test('a privacy setting is saved when the field is left, and shown again after a reload', async ({ page }) => {
  const days = page.getByLabel('Delete form submissions after');
  const open = async () => {
    await page.goto('/admin/settings');
    await waitForAdmin(page);
    await page.getByRole('button', { name: 'Privacy', exact: true }).click();
  };
  const sent: Array<string | null> = [];
  page.on('request', (r) => { if (r.method() === 'PATCH') sent.push(r.postData()); });
  await open();
  await days.click();
  await page.keyboard.press('Control+A');
  await page.keyboard.type('365');
  await page.keyboard.press('Tab');
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  expect(sent).toEqual(['{"formSubmissionRetentionDays":365}']);
  await open();
  await expect(days).toHaveValue('365');
  await days.fill('0');
  await days.blur();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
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

test('switch on a plugin with a long permission list on a small screen', async ({ page }) => {
  const zip = new AdmZip();
  zip.addFile('e2e-long/plugin.json', Buffer.from(JSON.stringify({
    name: 'Long list', slug: 'e2e-long', version: '1.0.0', description: 'Asks for a lot.', author: 'Test', entry: 'index.cjs',
    permissions: [...Array.from({ length: 25 }, (_, i) => `http:fetch:api${i}.example.com`)],
  })));
  zip.addFile('e2e-long/index.cjs', Buffer.from('module.exports = { register() {} };'));
  await page.setViewportSize({ width: 390, height: 700 });
  await page.goto('/admin/plugins');
  await page.locator('input[type="file"]').setInputFiles({ name: 'e2e-long.zip', mimeType: 'application/zip', buffer: zip.toBuffer() });
  await page.getByRole('button', { name: 'Activate Long list' }).click();
  const dialog = page.getByRole('dialog', { name: /Long list/ });
  await expect(dialog.getByRole('heading')).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeInViewport({ ratio: 1 });
  await dialog.getByRole('button', { name: 'Approve & Activate' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button', { name: 'Deactivate Long list' })).toBeVisible();
});

test('the design editor keeps unsaved work when "Use for" is ticked or a save is cancelled', async ({ page, baseURL }) => {
  const outside: string[] = [];
  page.on('request', (r) => { if (/^https?:/.test(r.url()) && !r.url().startsWith(baseURL ?? '')) outside.push(r.url()); });
  await page.goto('/admin/visual/_after-post/template');
  const canvas = page.frameLocator('iframe').first().locator('body');
  await expect(canvas).toContainText('Keep reading');
  await page.locator('.gjs-block').filter({ hasText: /^\s*Heading\s*$/ }).first().click();
  await expect(canvas).toContainText('Add your heading');

  const use = page.getByRole('checkbox', { name: /^Use for/ });
  await expect(use).toBeChecked(); // a new design is put to use by its first save
  await use.click();
  await expect(use).not.toBeChecked();
  await expect(canvas).toContainText('Add your heading');
  await use.click();

  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('dialog', { name: /^Change / }).getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Close visual editor' }).click();
  await expect(page.getByRole('alertdialog')).toContainText('Close without saving?');
  expect(outside).toEqual([]);
});

test('a model form opens in view, says by the Save button why it failed, and asks before typed work is lost', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.goto('/admin/models');
  await waitForAdmin(page);
  await page.getByRole('button', { name: 'New model' }).click();
  const label = page.locator('#model-label');
  await expect(label).toBeFocused();
  await expect(label).toBeInViewport();
  const close = page.getByRole('button', { name: 'Close model form' });
  await close.click(); // nothing typed: closes at once
  await expect(label).toHaveCount(0);

  await page.getByRole('button', { name: 'New model' }).click();
  await label.fill('Lost tree');
  await page.route('**/api/v1/schema/models', (r) => (r.request().method() === 'POST' ? r.fulfill({ status: 400, json: { success: false, error: { code: 'X', message: 'This name is taken.' } } }) : r.continue()));
  await page.getByRole('button', { name: 'Save Model' }).click();
  await expect(page.locator('form').getByRole('alert')).toBeInViewport();

  await close.click();
  const question = page.getByRole('alertdialog', { name: 'Unsaved changes' });
  await question.getByRole('button', { name: 'Cancel' }).click();
  await expect(label).toHaveValue('Lost tree');
  await close.click();
  await question.getByRole('button', { name: 'Leave' }).click();
  await expect(label).toHaveCount(0);
  await expect(page.getByText('This name is taken.')).toHaveCount(0);
});
