import { expect, test } from '@playwright/test';

/** Found on the live site: a heading in the post editor looked exactly like the text around it. */
test('the post editor shows headings, lists and tables as such', async ({ page }) => {
  await page.goto('/admin/content/post/new');
  const editor = page.locator('.ProseMirror');
  await editor.click();
  const size = (selector: string) => editor.locator(selector).first().evaluate((e) => parseFloat(getComputedStyle(e).fontSize));

  await page.keyboard.type('Plain text');
  const text = await size('p');
  for (const [button, tag] of [['Heading 1', 'h1'], ['Heading 2', 'h2'], ['Heading 3', 'h3']] as const) {
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: button }).click();
    await expect(editor.locator(tag)).toHaveCount(1);
    await expect(editor).toBeFocused(); // the toolbar hands the focus back a moment later
    await page.keyboard.type(button);
    expect(await size(tag), tag).toBeGreaterThan(text);
    await expect(editor.locator(tag)).toHaveCSS('font-weight', '700');
  }
  expect(await size('h1')).toBeGreaterThan(await size('h2'));
  expect(await size('h2')).toBeGreaterThan(await size('h3'));

  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Bullet List' }).click();
  await expect(editor).toBeFocused();
  await page.keyboard.type('One');
  await expect(editor.locator('ul')).toHaveCSS('list-style-type', 'disc');

  await page.getByTitle('Insert Table').click();
  await expect(editor.locator('th').first()).toHaveCSS('border-top-width', '1px');
});
