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

describe('sanitizer: removing a tag must never rebuild another one', () => {
  // A single pass that deletes unknown tags can join the pieces around them into a new tag.
  const hostile = [
    '<<x>img src=x onerror=alert(1)>',
    '<<x>script src=/a.js></script>',
    '<<x></x>iframe src=https://evil.test>',
    '<<x>meta http-equiv=refresh content="0;url=https://evil.test/">',
    '<<x>form action=/api/v1/users><x>input>',
    '<<x>base href=https://evil.test/>',
    '<<x>style>body{display:none}',
    '<scr<script></script>ipt src=/a.js></script>',
    '<img src=x onerror=alert(1) ',
    '<meta http-equiv=refresh content="0;url=https://evil.test/" ',
    '<<a>svg onload=alert(1)>',
    '<<!---->img src=x onerror=alert(1)>',
  ];
  /** Every "<" left in the output has to start a tag the sanitizer itself wrote. */
  const OWN_TAG = /^<\/?(p|a|strong|em|code|ul|ol|li|br|span|h[1-6]|blockquote|pre|s|table|thead|tbody|tr|th|td)(?=[ >/])/;
  const strays = (html: string) => [...html.matchAll(/</g)].map((m) => html.slice(m.index)).filter((rest) => !OWN_TAG.test(rest));

  it.each(hostile)('%s', (payload) => {
    expect(strays(sanitizePluginHtml(payload))).toEqual([]);
    expect(strays(sanitizePluginHtml(`<p>before</p>${payload}<p>after</p>`))).toEqual([]);
    expect(stripAllTags(payload)).not.toMatch(/<[a-zA-Z/!]/);
  });

  it('keeps a plain "less than" readable and does not escape it twice', () => {
    const once = sanitizePluginHtml('<p>1 < 2 and &lt;b&gt;</p>');
    expect(once).toBe('<p>1 &lt; 2 and &lt;b&gt;</p>');
    expect(sanitizePluginHtml(once)).toBe(once);
    expect(stripAllTags('1 < 2')).toBe('1 < 2');
  });

  it('drops comments, including unfinished ones', () => {
    expect(sanitizePluginHtml('<p>a<!-- wp:note -->b</p><!-- open')).toBe('<p>ab</p>');
  });
});
