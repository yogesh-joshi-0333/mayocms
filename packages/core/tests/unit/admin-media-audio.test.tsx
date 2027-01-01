import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AudioPreview, assetKindLabel, isAudioMime } from '../../src/admin/components/MediaLibraryModal.js';

describe('admin media library audio', () => {
  it('recognises the two audio types the server accepts', () => {
    expect(isAudioMime('audio/mpeg')).toBe(true);
    expect(isAudioMime('audio/mp4')).toBe(true);
    expect(isAudioMime('audio/ogg')).toBe(false);
    expect(isAudioMime('application/pdf')).toBe(false);
  });

  it('labels audio tiles Audio and other files PDF', () => {
    expect(assetKindLabel('audio/mpeg')).toBe('Audio');
    expect(assetKindLabel('application/pdf')).toBe('PDF');
  });

  it('renders a labelled player with a download fallback', () => {
    const html = renderToStaticMarkup(createElement(AudioPreview, { url: '/uploads/a.mp3', name: 'ep1.mp3' }));
    expect(html).toContain('<audio');
    expect(html).toContain('controls');
    expect(html).toContain('src="/uploads/a.mp3"');
    expect(html).toContain('aria-label="Play ep1.mp3"');
    expect(html).toContain('Download ep1.mp3');
  });

  it('the Media Library window is rendered into <body> and closes on Escape (U31)', () => {
    // No DOM here: guard the two parts that make the window clickable (a .glass card would trap a fixed child).
    const src = readFileSync(resolve(import.meta.dirname, '../../src/admin/components/MediaLibraryModal.tsx'), 'utf8');
    expect(src).toMatch(/createPortal\([\s\S]*document\.body\s*\)/);
    // Escape, the focus trap and focus return come from ModalKeys inside the dialog.
    expect(src).toContain('<ModalKeys onClose={onClose} askBeforeClose={false} />');
    expect(src).toContain('role="dialog"');
    // Above the admin sidebar (z-40) and toolbar (z-20), below the question dialogs (z-[100]).
    expect(src).toContain('z-50');
    // A window taller than the screen scrolls from its top: centring it with flex clips the top away.
    expect(src).not.toContain('items-center justify-center p-4 overflow-y-auto');
    expect(src).toContain('m-auto');
    // Double-clicking a picture puts it in, like every other picture picker.
    expect(src).toContain('onDoubleClick');
  });
});
