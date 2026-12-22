import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AltTextField } from '../../src/admin/components/MediaLibraryModal.js';

describe('media ALT text field label is tied to its input', () => {
  it('label htmlFor matches the input id', () => {
    const html = renderToStaticMarkup(
      createElement(AltTextField, { value: '', onChange: () => {}, saving: false, onSave: () => {} }),
    );
    const forId = /<label[^>]*for="([^"]+)"[^>]*>ALT Text<\/label>/.exec(html)?.[1];
    expect(forId).toBeTruthy();
    expect(html).toContain(`<input id="${forId}"`);
  });
});
