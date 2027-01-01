import { describe, it, expect } from 'vitest';
import { blocksToMarkdown } from '../../src/server/services/content/markdown-export.js';

describe('wave2 content: markdown export of newer blocks (task 67)', () => {
  it('keeps video, audio and before/after blocks as links/images', () => {
    const md = blocksToMarkdown(
      [
        { type: 'video', attrs: { src: '/uploads/clip.mp4', title: 'Launch clip' } },
        { type: 'audio', attrs: { src: 'https://cdn.example.com/ep1.mp3' } },
        {
          type: 'beforeAfter',
          attrs: { beforeUrl: '/uploads/before.jpg', afterUrl: '/uploads/after.jpg', alt: 'Kitchen', beforeLabel: 'Old', afterLabel: 'New' },
        },
      ] as never,
      'https://site.example.com'
    );
    expect(md).toContain('[Launch clip](https://site.example.com/uploads/clip.mp4)');
    expect(md).toContain('[Open the audio file](https://cdn.example.com/ep1.mp3)');
    expect(md).toContain('![Kitchen (old)](https://site.example.com/uploads/before.jpg)');
    expect(md).toContain('![Kitchen (new)](https://site.example.com/uploads/after.jpg)');
  });

  it('keeps footnotes as numbered references with definitions', () => {
    const md = blocksToMarkdown(
      [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Sales doubled' },
            { type: 'footnote', attrs: { note: 'Source: 2026 report.' } },
            { type: 'text', text: ' this year.' },
          ],
        },
      ] as never,
      'https://site.example.com'
    );
    expect(md).toContain('Sales doubled[^1] this year.');
    expect(md).toContain('[^1]: Source: 2026 report.');
  });

  it('drops unsafe media urls instead of exporting them', () => {
    const md = blocksToMarkdown(
      [{ type: 'video', attrs: { src: 'javascript:alert(1)', title: 'x' } }] as never,
      'https://site.example.com'
    );
    expect(md).not.toContain('javascript:');
  });
});
