import { describe, expect, it } from 'vitest';
import {
  renderDesignBlock,
  sanitizeCssDeclarations,
  sanitizeDesignCss,
  sanitizeDesignHtml,
} from '../../src/server/services/content/design-sanitizer.js';

describe('visual design HTML sanitizer', () => {
  it('keeps layout, text, links and images', () => {
    const html = '<section class="hero" id="top"><h1>Hi</h1><p>Text <a href="/about">about</a></p><img src="/uploads/a.webp" alt="A" width="600"></section>';
    expect(sanitizeDesignHtml(html)).toBe(
      '<section class="hero" id="top"><h1>Hi</h1><p>Text <a href="/about">about</a></p><img src="/uploads/a.webp" alt="A" width="600" /></section>'
    );
  });

  it.each([
    ['<script>alert(1)</script><p>ok</p>', '<p>ok</p>'],
    ['<img src=x onerror=alert(1)>', '<img src="x" />'],
    ['<a href="javascript:alert(1)">x</a>', '<a>x</a>'],
    ['<a href="&#106;avascript:alert(1)">x</a>', '<a>x</a>'],
    ['<a href="java\tscript:alert(1)">x</a>', '<a>x</a>'],
    ['<a href="//evil.test/">x</a>', '<a>x</a>'],
    // Everything from an unclosed <script on is dropped; what is left is escaped text.
    ['<a href="data:text/html,<script>">x</a>', '&lt;a href="data:text/html,'],
    ['<a href="data:text/html,alert(1)">x</a>', '<a>x</a>'],
    ['<iframe src="https://evil.test"></iframe><p>ok</p>', '<p>ok</p>'],
    ['<svg onload=alert(1)><circle/></svg>', ''],
    ['<form action="/x"><input name=a></form>', ''],
    ['<style>body{display:none}</style><p>ok</p>', '<p>ok</p>'],
    ['<!-- <script>alert(1)</script> --><p>ok</p>', '<p>ok</p>'],
    ['<div style="background:url(javascript:alert(1))">x</div>', '<div>x</div>'],
    ['<div style="width:expression(alert(1))">x</div>', '<div>x</div>'],
    ['<p title="a>b" onclick="alert(1)">x</p>', '<p title="a&gt;b">x</p>'],
    ['<scr<script>ipt>alert(1)</script>', '&lt;scr'],
    ['<img src="data:image/svg+xml;base64,PHN2Zz4=">', '<img />'],
    ['<base href="https://evil.test/"><meta http-equiv="refresh" content="0;url=https://evil.test">', ''],
    ['text with < and > signs', 'text with &lt; and &gt; signs'],
    ['<script>never closed', ''],
  ])('removes the attack in %s', (input, expected) => {
    expect(sanitizeDesignHtml(input)).toBe(expected);
  });

  it('adds rel=noopener to links opening a new tab', () => {
    expect(sanitizeDesignHtml('<a href="https://example.com" target="_blank" rel="opener">x</a>')).toBe(
      '<a href="https://example.com" target="_blank" rel="noopener noreferrer">x</a>'
    );
  });
});

describe('visual design CSS sanitizer', () => {
  it('scopes every selector to the design wrapper', () => {
    const css = 'body { margin: 0 } .hero h1 { color: red } * { box-sizing: border-box } @media (max-width: 600px) { .hero { padding: 8px } }';
    const out = sanitizeDesignCss(css, 'abc');
    expect(out).toContain('.mayo-design-abc { margin: 0 }');
    expect(out).toContain('.mayo-design-abc .hero h1 { color: red }');
    expect(out).toContain('.mayo-design-abc { box-sizing: border-box }');
    expect(out).toContain('@media (max-width: 600px) {\n.mayo-design-abc .hero { padding: 8px }\n}');
    expect(out).not.toMatch(/(^|\n)body/);
  });

  it('does not recurse without bound on deeply nested at-rules (H6 DoS)', () => {
    // Before the fix, a shadowed brace counter made the recursion depth always 1, so the
    // MAX_CSS_NESTING guard never tripped and deep nesting overflowed the stack.
    const depth = 200;
    const css = '@media (max-width: 600px) {'.repeat(depth) + '.hero { color: red }' + '}'.repeat(depth);
    expect(() => sanitizeDesignCss(css, 'abc')).not.toThrow();
  });

  it.each([
    "@import url('https://evil.test/x.css'); .a { color: red }",
    '.a { background: url(javascript:alert(1)) }',
    '.a { width: expression(alert(1)) }',
    '.a { behavior: url(x.htc) }',
    '.a { color: red } </style><script>alert(1)</script>',
    '.a { background: url("\\6a avascript:alert(1)") }',
  ])('drops the dangerous part of %s', (css) => {
    const out = sanitizeDesignCss(css, 'abc');
    expect(out).not.toMatch(/@import|javascript|expression|behavior|<\/style|<script/i);
  });

  it('keeps safe images in url()', () => {
    expect(sanitizeCssDeclarations('background-image: url("/uploads/bg.webp"); color: #111')).toBe(
      'background-image: url("/uploads/bg.webp"); color: #111'
    );
  });
});

describe('design block rendering', () => {
  it('wraps the cleaned markup and scoped style in the design wrapper', () => {
    const out = renderDesignBlock({ id: 'd1', html: '<h2 onclick="x()">Hello</h2>', css: 'h2 { color: blue }' });
    expect(out).toBe('<style>.mayo-design-d1 h2 { color: blue }</style><div class="mayo-design mayo-design-d1"><h2>Hello</h2></div>');
  });

  it('cannot break out of the scope class with a crafted id', () => {
    expect(renderDesignBlock({ id: '"><script>', html: '<p>x</p>', css: '' })).toBe('<div class="mayo-design mayo-design-script"><p>x</p></div>');
  });
});

describe('design block in content', () => {
  it('is accepted by the block validator only with a safe id and limited sizes', async () => {
    const { validateContentBlocks } = await import('../../src/server/services/content/block-validator.js');
    expect(validateContentBlocks([{ type: 'design', attrs: { id: 'd1', html: '<p>x</p>', css: 'p{color:red}', project: { pages: [] } } }]).valid).toBe(true);
    expect(validateContentBlocks([{ type: 'design', attrs: { id: 'bad id"', html: '' } }]).valid).toBe(false);
    expect(validateContentBlocks([{ type: 'design', attrs: { id: 'd1', html: 'x'.repeat(500_001) } }]).valid).toBe(false);
    expect(validateContentBlocks([{ type: 'design', attrs: { id: 'd1', html: '', project: 'not an object' } }]).valid).toBe(false);
  });

  it('renders cleaned and scoped in blocksToHtml (HTML template themes)', async () => {
    const { blocksToHtml } = await import('../../src/server/services/content/tiptap-html.js');
    const html = blocksToHtml([
      { type: 'paragraph', content: [{ type: 'text', text: 'Intro' }] },
      { type: 'design', attrs: { id: 'd1', html: '<section class="m-hero"><h1>Hi</h1><script>alert(1)</script></section>', css: 'body{margin:0}' } },
    ]);
    expect(html).toContain('<p>Intro</p>');
    expect(html).toContain('<style>.mayo-design-d1 { margin: 0 }</style><div class="mayo-design mayo-design-d1"><section class="m-hero"><h1>Hi</h1></section></div>');
    expect(html).not.toContain('<script');
  });
});

describe('form widget HTML', () => {
  it('renders a no-JavaScript form with escaped labels and a honeypot', async () => {
    const { formHtml } = await import('../../src/server/services/content/design-layout.js');
    const html = formHtml({
      id: 'f1',
      name: 'Contact',
      slug: 'contact',
      notifyEmail: null,
      successMessage: 'Thanks',
      createdAt: '',
      updatedAt: '',
      fields: [
        { key: 'name', label: 'Your <b>name</b>', type: 'text', required: true },
        { key: 'topic', label: 'Topic', type: 'select', required: false, options: ['A "x"', 'B'] },
      ],
    });
    expect(html).toContain('<form class="mayo-form" method="post" action="/api/v1/forms/f1/submit">');
    expect(html).toContain('name="_hp"');
    expect(html).toContain('Your &lt;b&gt;name&lt;/b&gt; *');
    expect(html).toContain('<option value="A &quot;x&quot;">');
    expect(html).not.toContain('<b>');
  });
});

describe('content sanitizer links', () => {
  it('does not double-escape & in links and still blocks encoded javascript: links', async () => {
    const { sanitizePluginHtml } = await import('../../src/server/services/content/html-sanitizer.js');
    expect(sanitizePluginHtml('<a href="/search?q=a&amp;page=2">x</a>')).toBe('<a href="/search?q=a&amp;page=2" rel="noopener noreferrer">x</a>');
    expect(sanitizePluginHtml('<a href="https://x.test/?a=1&b=2">x</a>')).toBe('<a href="https://x.test/?a=1&amp;b=2" rel="noopener noreferrer">x</a>');
    expect(sanitizePluginHtml('<a href="&#106;avascript:alert(1)">x</a>')).toBe('<a>x</a>');
  });
});

describe('design CSS can never close its <style> element', () => {
  it.each([
    '.a{color:red} <<!--/style><img src=x>',
    '.a{color:red} <\/style><img src=x>',
    '@media (min-width:1px) and </style><img src=x onerror=alert(1)> { .a{color:red} }',
    '@media (min-width:1px) and <<!--/style><b>x</b> { .a{color:red} }',
    '.a{color:red}</sty<!--le><script>alert(1)</script>',
  ])('%s', (css) => {
    const out = renderDesignBlock({ id: 'x', html: '', css });
    // A rule that cannot be made safe is dropped, so there may be no <style> at all.
    const style = out.includes('<style>') ? out.slice(out.indexOf('<style>') + 7, out.indexOf('</style>')) : '';
    expect(style).not.toContain('<');
    expect(out.match(/<\/style>/g)?.length ?? 0).toBeLessThanOrEqual(1);
    expect(out).not.toContain('<img');
    expect(out).not.toContain('<script');
  });

  it('keeps normal media queries', () => {
    expect(sanitizeDesignCss('@media (max-width: 600px) { .a { padding: 8px } }', 'x')).toBe('@media (max-width: 600px) {\n.mayo-design-x .a { padding: 8px }\n}');
  });

  it('survives @media nested tens of thousands of levels deep', () => {
    const css = `${'@media (min-width: 1px) { '.repeat(20_000)}.a { color: red }${' }'.repeat(20_000)}`;
    expect(() => sanitizeDesignCss(css, 'x')).not.toThrow();
    expect(typeof sanitizeDesignCss(css, 'x')).toBe('string');
  });
});

describe('link and image URL checks', () => {
  it('refuses javascript: and data: in image and gallery blocks', async () => {
    const { validateContentBlocks } = await import('../../src/server/services/content/block-validator.js');
    expect(validateContentBlocks([{ type: 'image', attrs: { src: 'javascript:alert(1)' } }]).valid).toBe(false);
    expect(validateContentBlocks([{ type: 'image', attrs: { src: '/uploads/a.webp' } }]).valid).toBe(true);
    expect(validateContentBlocks([{ type: 'gallery', attrs: { images: [{ url: 'data:text/html,x' }] } }]).valid).toBe(false);
    expect(validateContentBlocks([{ type: 'gallery', attrs: { images: [{ url: 'https://cdn.example.com/a.jpg' }] } }]).valid).toBe(true);
  });
});
