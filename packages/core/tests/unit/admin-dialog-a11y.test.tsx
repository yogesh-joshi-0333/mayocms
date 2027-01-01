import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DialogView, dialogStartsOnCancel, nextDialogFocus } from '../../src/admin/components/Dialog.js';

const noop = () => {};
const render = (req: Parameters<typeof DialogView>[0]['req']) => renderToStaticMarkup(createElement(DialogView, { req, onDone: noop }));

describe('admin dialogs: accessible names and required fields', () => {
  it('a prompt without a visible label is named by the dialog title', () => {
    const html = render({ kind: 'prompt', opts: { title: 'New folder' }, resolve: noop });
    expect(html).toMatch(/<h2 id="mayo-dialog-title"[^>]*>New folder<\/h2>/);
    expect(html).toMatch(/<input[^>]*id="mayo-dialog-input"[^>]*aria-labelledby="mayo-dialog-title"/);
  });

  it('a prompt with a label keeps its <label> as the name', () => {
    const html = render({ kind: 'prompt', opts: { title: 'Rename', label: 'New name' }, resolve: noop });
    expect(html).toContain('<label for="mayo-dialog-input"');
    expect(html).not.toMatch(/<input[^>]*aria-labelledby=/);
  });

  it('required form fields are announced as required', () => {
    const html = render({
      kind: 'form',
      opts: { title: 'Add', fields: [{ name: 'slug', label: 'Slug', required: true }, { name: 'kind', label: 'Kind', required: true, options: [{ value: 'a', label: 'A' }] }, { name: 'note', label: 'Note' }] },
      resolve: noop,
    });
    expect(html).toMatch(/<input[^>]*id="mayo-dialog-field-slug"[^>]*aria-required="true"/);
    expect(html).toMatch(/<select[^>]*id="mayo-dialog-field-kind"[^>]*aria-required="true"/);
    expect(html).not.toMatch(/<input[^>]*id="mayo-dialog-field-note"[^>]*aria-required/);
  });

  it('a secret form field hides what is typed (U33: set a new password window)', () => {
    const html = render({
      kind: 'form',
      opts: { title: 'Edit', fields: [{ name: 'displayName', label: 'Name' }, { name: 'password', label: 'Set a new password', secret: true }] },
      resolve: noop,
    });
    expect(html).toMatch(/<input[^>]*id="mayo-dialog-field-password"[^>]*type="password"/);
    expect(html).not.toMatch(/<input[^>]*id="mayo-dialog-field-displayName"[^>]*type="password"/);
  });

  it('a destructive question starts on Cancel, an ordinary one on the main button', () => {
    expect(dialogStartsOnCancel({ kind: 'confirm', opts: { title: 'Delete', danger: true }, resolve: noop })).toBe(true);
    expect(dialogStartsOnCancel({ kind: 'confirm', opts: { title: 'Sure?' }, resolve: noop })).toBe(false);
    expect(dialogStartsOnCancel({ kind: 'alert', opts: { title: 'Note' }, resolve: noop })).toBe(false);
  });

  it('Tab and Shift+Tab wrap inside the dialog', () => {
    expect(nextDialogFocus(2, 1, false)).toBe(0);
    expect(nextDialogFocus(2, 0, true)).toBe(1);
    expect(nextDialogFocus(3, 0, false)).toBe(1);
    expect(nextDialogFocus(3, -1, false)).toBe(0);
    expect(nextDialogFocus(3, -1, true)).toBe(2);
    expect(nextDialogFocus(0, -1, false)).toBe(-1);
  });
});
