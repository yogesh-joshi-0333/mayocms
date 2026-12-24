import { describe, expect, it } from 'vitest';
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
});
