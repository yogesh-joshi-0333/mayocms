import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DialogView } from '../../src/admin/components/Dialog.js';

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
    expect(html).toMatch(/<input[^>]*id="mayo-dialog-slug"[^>]*aria-required="true"/);
    expect(html).toMatch(/<select[^>]*id="mayo-dialog-kind"[^>]*aria-required="true"/);
    expect(html).not.toMatch(/<input[^>]*id="mayo-dialog-note"[^>]*aria-required/);
  });

  it('a secret form field hides what is typed (U33: set a new password window)', () => {
    const html = render({
      kind: 'form',
      opts: { title: 'Edit', fields: [{ name: 'displayName', label: 'Name' }, { name: 'password', label: 'Set a new password', secret: true }] },
      resolve: noop,
    });
    expect(html).toMatch(/<input[^>]*id="mayo-dialog-password"[^>]*type="password"/);
    expect(html).not.toMatch(/<input[^>]*id="mayo-dialog-displayName"[^>]*type="password"/);
  });
});
