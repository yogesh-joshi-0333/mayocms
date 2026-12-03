import { describe, expect, it } from 'vitest';
import { joinThemeHtml, linkedThemeCss, placeholderElement, splitThemeHtml } from '../../src/admin/editor/theme-html.js';

const FILE = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>{{pageTitle}}</title>
  <link rel="stylesheet" href="/theme-assets/style.css">
</head>
<body class="site">
  <header><a href="/">{{siteTitle}}</a>{{navigation}}</header>
  <main>{{content}}</main>
  <script src="/theme-assets/app.js"></script>
</body>
</html>
`;

describe('visual editing of HTML template theme files', () => {
  it('locks block placeholders and keeps head, body tag and scripts out of the editor', () => {
    const parts = splitThemeHtml(FILE);
    expect(parts.before).toContain('<title>{{pageTitle}}</title>');
    expect(parts.before.endsWith('<body class="site">')).toBe(true);
    expect(parts.body).toContain(placeholderElement('navigation'));
    expect(parts.body).toContain(placeholderElement('content'));
    expect(parts.body).toContain('{{siteTitle}}');
    expect(parts.body).not.toContain('<script');
    expect(parts.scripts).toEqual(['<script src="/theme-assets/app.js"></script>']);
    expect(parts.after.startsWith('</body>')).toBe(true);
  });

  it('round-trips: placeholders and scripts come back, the CSS link is added once', () => {
    const parts = splitThemeHtml(FILE);
    // What GrapesJS returns: body wrapper, an id added on the locked element, edited text.
    const edited = `<body><header id="i3k"><a href="/">{{siteTitle}}</a><div data-mayo-placeholder="navigation" class="mayo-placeholder" id="ix2">Site menu appears here</div></header><main><h1 id="a1">Welcome</h1><div id="ib" class="mayo-placeholder" data-mayo-placeholder="content">Posts and pages appear here</div></main></body>`;
    const out = joinThemeHtml(parts, edited, true);
    expect(out).toContain('{{navigation}}');
    expect(out).toContain('{{content}}');
    expect(out).not.toContain('data-mayo-placeholder');
    expect(out).toContain('<h1 id="a1">Welcome</h1>');
    expect(out).toContain('<script src="/theme-assets/app.js"></script>');
    expect(out).toContain('<title>{{pageTitle}}</title>');
    expect(out).toContain('<body class="site">');
    expect(out.match(/visual-editor\.css/g)?.length).toBe(1);
    expect(joinThemeHtml(splitThemeHtml(out), edited, true).match(/visual-editor\.css/g)?.length).toBe(1);
  });

  it('handles a fragment file without <body>', () => {
    const parts = splitThemeHtml('<article>{{content}}</article>');
    expect(parts.before).toBe('');
    const out = joinThemeHtml(parts, `<article>${placeholderElement('content')}</article>`, false);
    expect(out).toBe('<article>{{content}}</article>');
  });

  it('finds the theme stylesheets a template links to', () => {
    expect(linkedThemeCss(FILE)).toEqual(['assets/style.css']);
    expect(linkedThemeCss('<link rel="stylesheet" href="/theme-assets/../../x.css">')).toEqual([]);
  });
});
