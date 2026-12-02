import { describe, it, expect } from 'vitest';
import { sanitizeHeadHtml, sanitizePluginHtml, stripAllTags } from '../../src/server/services/content/html-sanitizer.js';

describe('TASK 4: Plugin Output HTML Allowlist Sanitizer', () => {
  it('allows safe formatting tags and http/https/mailto links while stripping XSS', () => {
    const dirty = [
      '<p>Hello <strong>world</strong> <em>italic</em> <code>x()</code></p>',
      '<ul><li>Item 1<br /></li></ul>',
      '<span class="badge-ok" onclick="alert(1)">Tag</span>',
      '<a href="https://example.com" onmouseover="evil()">Safe</a>',
      '<a href="mailto:hi@example.com">Mail</a>',
      '<a href="javascript:alert(1)">EvilJS</a>',
      '<script>alert("xss")</script>',
      '<img src="x" onerror="alert(1)" />',
      '<iframe src="https://evil.com">bad</iframe>',
    ].join('');

    const clean = sanitizePluginHtml(dirty);
    expect(clean).toContain('<p>Hello <strong>world</strong> <em>italic</em> <code>x()</code></p>');
    expect(clean).toContain('<ul><li>Item 1<br /></li></ul>');
    expect(clean).toContain('<span class="badge-ok">Tag</span>');
    expect(clean).toContain('<a href="https://example.com" rel="noopener noreferrer">Safe</a>');
    expect(clean).toContain('<a href="mailto:hi@example.com" rel="noopener noreferrer">Mail</a>');
    expect(clean).toContain('<a>EvilJS</a>');
    expect(clean).not.toContain('javascript:');
    expect(clean).not.toContain('<script');
    expect(clean).not.toContain('onerror');
    expect(clean).not.toContain('onclick');
    expect(clean).not.toContain('onmouseover');
    expect(clean).not.toContain('<iframe');
  });

  it('strips all tags from title/excerpt plain text', () => {
    expect(stripAllTags('<b>Title</b><script>bad()</script>')).toBe('Title');
  });

  it('keeps only name/property meta tags in plugin head output (site:render head slot)', () => {
    const dirty = [
      '<meta name="robots" content="noindex" onload="x()">',
      "<meta property='og:locale' content='en_GB'>",
      '<meta http-equiv="refresh" content="0;url=https://evil.test">',
      '<meta name="bad name" content="x">',
      '<meta name="q" content="a&quot;b"><script>alert(1)</script>',
      '<link rel="stylesheet" href="https://evil.test/x.css"><style>body{}</style>',
    ].join('');
    expect(sanitizeHeadHtml(dirty)).toBe(
      ['<meta name="robots" content="noindex" />', '<meta property="og:locale" content="en_GB" />', '<meta name="q" content="a&amp;quot;b" />'].join('\n')
    );
  });
});
