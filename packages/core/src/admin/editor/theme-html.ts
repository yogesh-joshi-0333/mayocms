/**
 * Splits an HTML template theme file into what the visual editor may change (the body) and what it
 * must keep exactly (doctype, <html>/<head>/<body> tags, scripts), and joins them back on save.
 *
 * Block placeholders ({{content}}, {{navigation}}) become locked elements in the editor so they
 * cannot be deleted or broken, and turn back into the placeholder text on save. Inline placeholders
 * ({{siteTitle}} in a heading, {{primaryColor}} in an attribute, …) are plain text and survive as is.
 */

export const BLOCK_PLACEHOLDERS = ['content', 'navigation'] as const;
export const VISUAL_CSS_FILE = 'assets/visual-editor.css';
const VISUAL_CSS_HREF = '/theme-assets/visual-editor.css';

export interface ThemeHtmlParts {
  /** Everything up to and including the opening <body …> tag (or '' for a fragment file). */
  before: string;
  /** Body markup for the visual editor (placeholders replaced, scripts removed). */
  body: string;
  /** Script tags found in the body, put back before </body> on save. */
  scripts: string[];
  /** Everything from </body> on (or '' for a fragment file). */
  after: string;
}

const PLACEHOLDER_LABEL: Record<(typeof BLOCK_PLACEHOLDERS)[number], string> = {
  content: 'Posts and pages appear here',
  navigation: 'Site menu appears here',
};

export function placeholderElement(name: (typeof BLOCK_PLACEHOLDERS)[number]): string {
  return `<div data-mayo-placeholder="${name}" class="mayo-placeholder">${PLACEHOLDER_LABEL[name]}</div>`;
}

export function splitThemeHtml(source: string): ThemeHtmlParts {
  const open = /<body\b[^>]*>/i.exec(source);
  const close = /<\/body\s*>/i.exec(source);
  let before = '';
  let body = source;
  let after = '';
  if (open && close && close.index > open.index) {
    before = source.slice(0, open.index + open[0].length);
    body = source.slice(open.index + open[0].length, close.index);
    after = source.slice(close.index);
  }
  const scripts: string[] = [];
  body = body.replace(/<script\b[\s\S]*?<\/script\s*>/gi, (tag) => {
    scripts.push(tag);
    return '';
  });
  for (const name of BLOCK_PLACEHOLDERS) {
    body = body.split(`{{${name}}}`).join(placeholderElement(name));
  }
  return { before, body, scripts, after };
}

/** Joins the edited body back into the original file. `bodyHtml` may still be wrapped in <body>. */
export function joinThemeHtml(parts: ThemeHtmlParts, bodyHtml: string, hasCss: boolean): string {
  let body = bodyHtml.trim().replace(/^<body\b[^>]*>/i, '').replace(/<\/body\s*>$/i, '');
  // Locked placeholder elements back to placeholders (GrapesJS may add an id or reorder attributes).
  body = body.replace(/<div\b[^>]*data-mayo-placeholder="(content|navigation)"[^>]*>[\s\S]*?<\/div>/gi, (_m, name: string) => `{{${name}}}`);
  const scripts = parts.scripts.length ? `\n${parts.scripts.join('\n')}\n` : '';
  let before = parts.before;
  if (hasCss && before && !before.includes(VISUAL_CSS_HREF)) {
    const link = `<link rel="stylesheet" href="${VISUAL_CSS_HREF}">`;
    before = /<\/head\s*>/i.test(before) ? before.replace(/<\/head\s*>/i, `  ${link}\n</head>`) : before.replace(/<body\b/i, `${link}\n<body`);
  }
  if (!parts.before && !parts.after) {
    const link = hasCss && !body.includes(VISUAL_CSS_HREF) ? `<link rel="stylesheet" href="${VISUAL_CSS_HREF}">\n` : '';
    return `${link}${body}${scripts}`;
  }
  return `${before}\n${body}${scripts}\n${parts.after}`;
}

/** Stylesheets a template links to from /theme-assets/, as theme-relative paths (assets/…). */
export function linkedThemeCss(source: string): string[] {
  const out: string[] = [];
  for (const m of source.matchAll(/<link\b[^>]*href=["']\/theme-assets\/([^"'?#]+\.css)["'][^>]*>/gi)) {
    if (m[1] && !m[1].includes('..')) out.push(`assets/${m[1]}`);
  }
  return out;
}
