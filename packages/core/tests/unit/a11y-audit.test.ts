import { describe, it, expect } from 'vitest';
import { auditBlocks, auditSiteSettings } from '../../src/server/services/ai/a11y-audit.js';

const noForms = async () => null;
const rules = async (blocks: unknown[], forms = noForms) => (await auditBlocks(JSON.stringify(blocks), forms)).map((i) => i.rule).sort();
const link = (text: string, href: string, extra: Array<{ type: string }> = []) => ({ type: 'text', text, marks: [...extra, { type: 'link', attrs: { href } }] });

describe('accessibility audit rules (AI2)', () => {
  it('a clean post has no issues', async () => {
    expect(
      await rules([
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Intro' }] },
        { type: 'paragraph', content: [link('Read the pricing guide', '/pricing')] },
        { type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text: 'Details' }] },
        { type: 'image', attrs: { src: '/uploads/team.webp', alt: 'Our team at the 2026 meetup' } },
        { type: 'button', attrs: { label: 'Download the brochure', url: '/brochure' } },
        { type: 'rawHtml', attrs: { html: '<table><tr><th>A</th></tr><tr><td>1</td></tr></table><img src="x.png" alt=""><iframe src="https://maps.example" title="Office map"></iframe><label for="q">Search</label><input id="q">' } },
      ])
    ).toEqual([]);
  });

  it('flags images without alt and with file-name or generic alt', async () => {
    expect(
      await rules([
        { type: 'image', attrs: { src: '/uploads/a.webp' } },
        { type: 'image', attrs: { src: '/uploads/b.webp', alt: 'IMG_2041.jpg' } },
        { type: 'gallery', attrs: { images: [{ url: '/c.webp', alt: 'image' }, { url: '/d.webp' }] } },
        { type: 'rawHtml', attrs: { html: '<p><img src="/e.png"></p>' } },
      ])
    ).toEqual(['image-alt', 'image-alt', 'image-alt', 'image-alt-quality', 'image-alt-quality']);
  });

  it('accepts a picture the author marked as decorative', async () => {
    expect(
      await rules([
        { type: 'image', attrs: { src: '/uploads/line.webp', alt: '', decorative: true } },
        { type: 'gallery', attrs: { images: [{ url: '/c.webp', alt: '', decorative: true }, { url: '/d.webp', alt: '' }] } },
      ])
    ).toEqual(['image-alt']);
  });

  it('flags heading skips, h1 in content and empty headings', async () => {
    const issues = await auditBlocks(
      JSON.stringify([
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Again a title' }] },
        { type: 'heading', attrs: { level: 4 }, content: [{ type: 'text', text: 'Too deep' }] },
        { type: 'heading', attrs: { level: 2 }, content: [] },
      ]),
      noForms
    );
    expect(issues.map((i) => i.rule).sort()).toEqual(['heading-empty', 'heading-multiple-h1', 'heading-order']);
    const skip = issues.find((i) => i.rule === 'heading-order')!;
    expect(skip.detail).toContain('h1 to h4');
    expect(skip.wcag).toMatch(/^1\.3\.1/);
    expect(skip.fix).toBeTruthy();
  });

  it('flags empty links, vague link text and bare URLs, joining split link text', async () => {
    expect(
      await rules([
        { type: 'paragraph', content: [link('Click here', '/a'), link(' ', '/b'), link('https://example.com/page', 'https://example.com/page')] },
        // "Read the " + bold "pricing guide" is one link with good text.
        { type: 'paragraph', content: [link('Read the ', '/p'), link('pricing guide', '/p', [{ type: 'bold' }])] },
        { type: 'button', attrs: { label: '', url: '/x' } },
        { type: 'hero', attrs: { title: 'Hi', ctaLabel: 'Learn more', ctaUrl: '/y' } },
        { type: 'rawHtml', attrs: { html: '<a href="/z"></a><a href="/ok"><img src="i.png" alt="Home"></a><button></button>' } },
      ])
    ).toEqual(['button-name', 'link-name', 'link-name', 'link-name', 'link-purpose', 'link-purpose', 'link-purpose']);
  });

  it('flags tables without headers, untitled frames and unlabelled fields', async () => {
    expect(
      await rules([
        { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [] }] }] },
        { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableHeader', content: [] }] }] },
        { type: 'embed', attrs: { src: 'https://video.example/1' } },
        { type: 'rawHtml', attrs: { html: '<table><tr><td>1</td></tr></table><iframe src="https://x.example"></iframe><input name="email"><label>Name <input name="n"></label><input type="hidden" name="t">' } },
        { type: 'form', attrs: { formSlug: 'contact' } },
      ], async (slug) => (slug === 'contact' ? [{ key: 'name', label: 'Name' }, { key: 'msg', label: '' }] : null))
    ).toEqual(['form-label', 'form-label', 'frame-title', 'frame-title', 'table-headers', 'table-headers']);
  });

  it('ignores broken JSON', async () => {
    expect(await auditBlocks('not json', noForms)).toEqual([]);
  });

  it('survives stored blocks nested far beyond the validator limit', async () => {
    const json = `[${'{"type":"blockquote","content":['.repeat(20_000)}{"type":"paragraph","content":[{"type":"text","text":"bottom"}]}${']}'.repeat(20_000)}]`;
    await expect(auditBlocks(json, noForms)).resolves.toEqual([]);
  });

  it('computes brand colour contrast and checks the site language', () => {
    const good = auditSiteSettings('#1d4ed8', 'en');
    expect(good.issues).toEqual([]);
    expect(good.contrast.every((c) => c.passes)).toBe(true);

    const pale = auditSiteSettings('#ffeb3b', 'english');
    expect(pale.issues.map((i) => i.rule).sort()).toEqual(['color-contrast', 'html-lang', 'non-text-contrast']);
    const white = pale.contrast.find((c) => c.pair.startsWith('white text'))!;
    expect(white.ratio).toBeLessThan(1.5);
    expect(white.passes).toBe(false);
    // The default theme picks dark text on a pale colour, so the button text still passes.
    expect(pale.contrast.find((c) => c.pair.startsWith('button text'))!.passes).toBe(true);
  });
});
