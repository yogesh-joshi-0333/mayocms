/**
 * @module services/ai/a11y-audit.ts
 * @description Accessibility (WCAG 2.2) checks of published content without a browser: walks the
 * stored TipTap blocks (and the HTML inside `rawHtml` blocks) and the site's brand colour/language.
 * Used by the `accessibility_audit` MCP tool and `GET /api/v1/tools/accessibility-audit`.
 */

import { and, desc, eq } from 'drizzle-orm';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { execAll } from '../../db/async-adapter.js';
import { getLocaleConfig, LOCALE_CODE_RE } from '../content/i18n-service.js';
import { extractPlainText, type TipTapNode } from '../content/tiptap-html.js';
import { contrastRatio, ensureContrast, readableTextColor } from '../../../shared/contrast.js';
import { getFormByIdOrSlug } from '../../../plugins/form-builder/form-service.js';

export type A11ySeverity = 'serious' | 'moderate' | 'minor';

export interface A11yIssue {
  rule: string;
  wcag: string;
  severity: A11ySeverity;
  detail: string;
  fix: string;
}

const RULES = {
  'image-alt': { wcag: '1.1.1 Non-text Content (A)', severity: 'serious' },
  'image-alt-quality': { wcag: '1.1.1 Non-text Content (A)', severity: 'moderate' },
  'heading-order': { wcag: '1.3.1 Info and Relationships (A)', severity: 'moderate' },
  'heading-multiple-h1': { wcag: '1.3.1 Info and Relationships (A)', severity: 'moderate' },
  'heading-empty': { wcag: '2.4.6 Headings and Labels (AA)', severity: 'serious' },
  'link-name': { wcag: '2.4.4 Link Purpose (In Context) (A)', severity: 'serious' },
  'link-purpose': { wcag: '2.4.4 Link Purpose (In Context) (A)', severity: 'minor' },
  'button-name': { wcag: '4.1.2 Name, Role, Value (A)', severity: 'serious' },
  'table-headers': { wcag: '1.3.1 Info and Relationships (A)', severity: 'serious' },
  'frame-title': { wcag: '4.1.2 Name, Role, Value (A)', severity: 'serious' },
  'form-label': { wcag: '3.3.2 Labels or Instructions (A)', severity: 'serious' },
  'color-contrast': { wcag: '1.4.3 Contrast (Minimum) (AA)', severity: 'serious' },
  'non-text-contrast': { wcag: '1.4.11 Non-text Contrast (AA)', severity: 'moderate' },
  'html-lang': { wcag: '3.1.1 Language of Page (A)', severity: 'serious' },
} as const satisfies Record<string, { wcag: string; severity: A11ySeverity }>;

type Rule = keyof typeof RULES;

function issue(rule: Rule, detail: string, fix: string): A11yIssue {
  return { rule, ...RULES[rule], detail, fix };
}

const VAGUE_LINK_TEXT = new Set([
  'click here', 'here', 'click', 'read more', 'more', 'learn more', 'more info', 'info', 'details',
  'link', 'this link', 'this', 'continue', 'go', 'see more', 'view more',
]);
const VAGUE_ALT = new Set(['image', 'img', 'photo', 'picture', 'pic', 'graphic', 'untitled', 'logo', 'icon', 'screenshot', 'banner']);

function linkTextIssue(text: string, href: string, kind: 'link' | 'button'): A11yIssue | null {
  const t = text.replace(/\s+/g, ' ').trim();
  const target = href ? ` to ${href}` : '';
  if (!t) {
    return kind === 'button'
      ? issue('link-name', `Button block${target} has no label.`, 'Give the button a label that says what it does, e.g. "Download the price list".')
      : issue('link-name', `Link${target} has no text.`, 'Add link text that describes where the link goes.');
  }
  if (VAGUE_LINK_TEXT.has(t.toLowerCase().replace(/[.…!:»›>\s]+$/, ''))) {
    return issue('link-purpose', `${kind === 'button' ? 'Button' : 'Link'} text "${t}"${target} does not say where it goes.`, 'Use text that makes sense on its own, e.g. "Read the pricing guide" instead of "click here".');
  }
  if (/^(https?:\/\/|www\.)\S+$/i.test(t)) {
    return issue('link-purpose', `Link text is a bare URL (${t.slice(0, 80)}).`, 'Replace the URL with words that describe the page it opens.');
  }
  return null;
}

function altIssue(alt: unknown, src: string): A11yIssue | null {
  const name = src.split(/[/?#]/).filter(Boolean).pop() ?? src;
  if (typeof alt !== 'string' || !alt.trim()) {
    return issue('image-alt', `Image ${name} has no alt text.`, 'Describe what the image shows (or its purpose) in the alt text.');
  }
  const a = alt.trim();
  if (VAGUE_ALT.has(a.toLowerCase()) || /\.(png|jpe?g|gif|webp|avif|svg|bmp|tiff?)$/i.test(a) || /^(img|dsc|image|photo|screenshot)[-_ ]?\d+$/i.test(a)) {
    return issue('image-alt-quality', `Image ${name} has alt text "${a}" that does not describe it.`, 'Replace the file name or generic word with a short description of the image.');
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// HTML (rawHtml blocks). shortcut: regex scan of the stored HTML, not a DOM parser; enough for the
// simple markup editors and imports produce. Upgrade to a parser if nested/malformed HTML matters.

function attr(attrs: string, name: string): string | null {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(attrs);
  return m ? (m[1] ?? m[2] ?? m[3] ?? '') : null;
}

function htmlText(html: string): string {
  return html.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
}

function hasAccessibleName(attrs: string, inner = ''): boolean {
  if (htmlText(inner)) return true;
  if ((attr(attrs, 'aria-label') ?? '').trim() || attr(attrs, 'aria-labelledby') || (attr(attrs, 'title') ?? '').trim()) return true;
  return /<img\b[^>]*\balt\s*=\s*("[^"]+"|'[^']+')/i.test(inner);
}

function checkHtml(html: string, headings: number[], out: A11yIssue[]): void {
  for (const m of html.matchAll(/<img\b([^>]*)>/gi)) {
    const attrs = m[1] ?? '';
    const alt = attr(attrs, 'alt');
    if (alt === '') continue; // alt="" marks a decorative image
    const found = altIssue(alt, attr(attrs, 'src') ?? 'image');
    if (found) out.push(found);
  }
  for (const m of html.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi)) {
    headings.push(Number(m[1]));
    if (!htmlText(m[2] ?? '')) out.push(issue('heading-empty', `Empty <h${m[1]}> in HTML block.`, 'Add heading text or remove the heading.'));
  }
  for (const m of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const attrs = m[1] ?? '';
    const href = attr(attrs, 'href') ?? '';
    if (!hasAccessibleName(attrs, m[2])) {
      out.push(issue('link-name', `Link${href ? ` to ${href}` : ''} has no text.`, 'Add link text (or alt text on the linked image) that describes where it goes.'));
    } else {
      const found = linkTextIssue(htmlText(m[2] ?? '') || (attr(attrs, 'aria-label') ?? ''), href, 'link');
      if (found && found.rule !== 'link-name') out.push(found);
    }
  }
  for (const m of html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/gi)) {
    if (!hasAccessibleName(m[1] ?? '', m[2])) out.push(issue('button-name', 'A <button> has no text or aria-label.', 'Give the button visible text or an aria-label.'));
  }
  for (const m of html.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)) {
    if (!/<th\b/i.test(m[1] ?? '')) out.push(issue('table-headers', 'Table has no header cells (<th>).', 'Mark the first row or column as header cells so screen readers can announce them.'));
  }
  for (const m of html.matchAll(/<(iframe|embed|object)\b([^>]*)>/gi)) {
    const attrs = m[2] ?? '';
    if (!(attr(attrs, 'title') ?? '').trim() && !(attr(attrs, 'aria-label') ?? '').trim()) {
      out.push(issue('frame-title', `<${m[1]!.toLowerCase()}> ${attr(attrs, 'src') ?? attr(attrs, 'data') ?? ''} has no title.`, 'Add a title attribute that says what the embed contains, e.g. title="Map of our office".'));
    }
  }
  const labelFor = new Set([...html.matchAll(/<label\b([^>]*)>/gi)].map((m) => attr(m[1] ?? '', 'for')).filter(Boolean));
  const insideLabel = [...html.matchAll(/<label\b[^>]*>[\s\S]*?<\/label>/gi)].map((m) => [m.index, m.index + m[0].length] as const);
  for (const m of html.matchAll(/<(input|select|textarea)\b([^>]*)>/gi)) {
    const attrs = m[2] ?? '';
    const type = (attr(attrs, 'type') ?? '').toLowerCase();
    if (['hidden', 'submit', 'button', 'reset', 'image'].includes(type)) continue;
    const id = attr(attrs, 'id');
    const wrapped = insideLabel.some(([s, e]) => m.index > s && m.index < e);
    if (!wrapped && !(id && labelFor.has(id)) && !hasAccessibleName(attrs)) {
      out.push(issue('form-label', `Form field <${m[1]!.toLowerCase()}${attr(attrs, 'name') ? ` name="${attr(attrs, 'name')}"` : ''}> has no label.`, 'Add a <label for="…"> (or aria-label) that names the field.'));
    }
  }
}

// ---------------------------------------------------------------------------------------------
// TipTap blocks

interface WalkState {
  headings: number[];
  issues: A11yIssue[];
  formSlugs: string[];
}

function linkHref(node: TipTapNode): string | null {
  const mark = node.marks?.find((m) => m.type === 'link');
  return mark ? String(mark.attrs?.href ?? '') : null;
}

/** True when any descendant node has this type; iterative, so deep stored blocks cannot overflow. */
function hasDescendantType(nodes: TipTapNode[] | undefined, type: string): boolean {
  const stack: unknown[] = Array.isArray(nodes) ? [...nodes] : [];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;
    const rec = node as TipTapNode;
    if (rec.type === type) return true;
    if (Array.isArray(rec.content)) stack.push(...rec.content);
  }
  return false;
}

function walk(nodes: TipTapNode[] | undefined, st: WalkState, depth = 0): void {
  // Stored blocks passed the validator's 32-level cap; legacy rows may be far deeper.
  if (!Array.isArray(nodes) || depth > 100) return;
  // Consecutive text nodes with the same link mark are one link (bold/italic split the text).
  let run: { href: string; text: string } | null = null;
  const flush = () => {
    if (run) {
      const found = linkTextIssue(run.text, run.href, 'link');
      if (found) st.issues.push(found);
    }
    run = null;
  };
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    const href = typeof node.text === 'string' ? linkHref(node) : null;
    if (href !== null && run && run.href === href) {
      run.text += node.text;
      continue;
    }
    flush();
    if (href !== null) {
      run = { href, text: node.text ?? '' };
      continue;
    }
    const attrs = node.attrs ?? {};
    switch (node.type) {
      case 'heading': {
        st.headings.push(Math.min(Math.max(Number(attrs.level ?? 2), 1), 6));
        if (!extractPlainText(node).trim()) st.issues.push(issue('heading-empty', `Empty h${String(attrs.level ?? 2)} heading.`, 'Add heading text or remove the heading.'));
        break;
      }
      case 'hero': {
        st.headings.push(2); // HeroBlock renders its title as <h2>
        if (typeof attrs.ctaLabel === 'string' && attrs.ctaLabel.trim()) {
          const found = linkTextIssue(attrs.ctaLabel, String(attrs.ctaUrl ?? ''), 'button');
          if (found) st.issues.push(found);
        }
        break;
      }
      case 'image': {
        const found = attrs.decorative === true ? null : altIssue(attrs.alt, String(attrs.src ?? ''));
        if (found) st.issues.push(found);
        break;
      }
      case 'gallery': {
        for (const img of Array.isArray(attrs.images) ? (attrs.images as Array<{ url?: unknown; alt?: unknown; decorative?: unknown }>) : []) {
          const found = img?.decorative === true ? null : altIssue(img?.alt, String(img?.url ?? ''));
          if (found) st.issues.push(found);
        }
        break;
      }
      case 'button': {
        const found = linkTextIssue(typeof attrs.label === 'string' ? attrs.label : 'Learn More', String(attrs.url ?? ''), 'button');
        if (found) st.issues.push(found);
        break;
      }
      case 'table': {
        if (!hasDescendantType(node.content, 'tableHeader')) {
          st.issues.push(issue('table-headers', 'Table has no header cells.', 'Turn the first row (or column) into a header row in the editor.'));
        }
        break;
      }
      case 'embed':
      case 'iframe': {
        if (!(typeof attrs.title === 'string' && attrs.title.trim())) {
          st.issues.push(issue('frame-title', `Embedded content ${String(attrs.src ?? attrs.url ?? '')} has no title.`, 'Give the embed a title that says what it contains.'));
        }
        break;
      }
      case 'form': {
        if (typeof attrs.formSlug === 'string' && attrs.formSlug) st.formSlugs.push(attrs.formSlug);
        break;
      }
      case 'rawHtml': {
        checkHtml(String(attrs.html ?? ''), st.headings, st.issues);
        break;
      }
    }
    if (node.type !== 'table') walk(node.content, st, depth + 1);
  }
  flush();
}

/** Checks one post's blocks. Forms are looked up through `formFields` (slug → field labels). */
export async function auditBlocks(
  contentBlocks: string,
  formFields: (slug: string) => Promise<Array<{ key: string; label: string }> | null>
): Promise<A11yIssue[]> {
  let blocks: TipTapNode[];
  try {
    blocks = JSON.parse(contentBlocks) as TipTapNode[];
  } catch {
    return [];
  }
  const st: WalkState = { headings: [], issues: [], formSlugs: [] };
  walk(Array.isArray(blocks) ? blocks : [], st);

  // Templates render the post title as the page's <h1>, so content starts at h2.
  let prev = 1;
  for (const level of st.headings) {
    if (level === 1) {
      st.issues.push(issue('heading-multiple-h1', 'Content has an h1; the page title is already the h1.', 'Use h2 for the top sections of the content.'));
    } else if (level > prev + 1) {
      st.issues.push(issue('heading-order', `Heading level skips from h${prev} to h${level}.`, `Use h${prev + 1} here, or add the missing level above it.`));
    }
    prev = level;
  }

  for (const slug of new Set(st.formSlugs)) {
    for (const field of (await formFields(slug)) ?? []) {
      if (!field.label?.trim()) {
        st.issues.push(issue('form-label', `Field "${field.key}" in form "${slug}" has no label.`, 'Give every form field a visible label in Forms.'));
      }
    }
  }
  return st.issues;
}

/** Brand colour contrast as the default theme uses it, and the page language. */
export function auditSiteSettings(primaryColor: string, defaultLocale: string) {
  const color = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(primaryColor.trim()) ? primaryColor.trim() : '#2563eb';
  const onAccent = readableTextColor(color);
  const accentText = ensureContrast(color, '#ffffff');
  const round = (n: number) => Math.round(n * 100) / 100;
  const contrast = [
    { pair: `button text ${onAccent} on primaryColor ${color}`, ratio: round(contrastRatio(onAccent, color)), required: 4.5 },
    { pair: `white text #ffffff on primaryColor ${color}`, ratio: round(contrastRatio('#ffffff', color)), required: 4.5 },
    { pair: `primaryColor ${color} as text on white`, ratio: round(contrastRatio(color, '#ffffff')), required: 4.5 },
    { pair: `adjusted accent text ${accentText} on white`, ratio: round(contrastRatio(accentText, '#ffffff')), required: 4.5 },
    { pair: `primaryColor ${color} borders/outlines on white`, ratio: round(contrastRatio(color, '#ffffff')), required: 3 },
  ].map((c) => ({ ...c, passes: c.ratio >= c.required }));

  const issues: A11yIssue[] = [];
  const [onAccentPair, whitePair, rawTextPair, adjustedPair, borderPair] = contrast as [typeof contrast[0], typeof contrast[0], typeof contrast[0], typeof contrast[0], typeof contrast[0]];
  if (!onAccentPair.passes || !adjustedPair.passes) {
    issues.push(issue('color-contrast', `The default theme cannot reach 4.5:1 with primaryColor ${color} (${onAccentPair.ratio}:1 for button text).`, 'Pick a darker or lighter primary colour in Settings → Branding.'));
  }
  if (!whitePair.passes || !rawTextPair.passes) {
    issues.push({
      ...issue('color-contrast', `primaryColor ${color} has ${whitePair.ratio}:1 contrast with white. The default theme compensates, but themes that put white text on it, or use it as text on white, fail 4.5:1.`, `Use a colour with at least 4.5:1 against white (the default theme uses ${accentText} for text), or check custom themes.`),
      severity: 'minor',
    });
  }
  if (!borderPair.passes) {
    issues.push(issue('non-text-contrast', `primaryColor ${color} is under 3:1 against white (${borderPair.ratio}:1), so outline buttons and focus borders are hard to see.`, 'Choose a primary colour with at least 3:1 contrast against white.'));
  }
  if (!LOCALE_CODE_RE.test(defaultLocale)) {
    issues.push(issue('html-lang', `The site language "${defaultLocale}" is not a valid language code, so <html lang> is wrong.`, 'Set the default language (e.g. "en" or "pt-BR") in Settings → Languages.'));
  }
  return { primaryColor: color, language: defaultLocale, contrast, issues };
}

export interface A11yViewer {
  id: string;
  /** Editors and up see every published post; others only their own. */
  wholeSite: boolean;
}

const MAX_SCANNED_POSTS = 2000;

export function publicPostPath(postTypeSlug: string, slug: string): string {
  return postTypeSlug === 'post' || postTypeSlug === 'page' ? `/${slug}` : `/${postTypeSlug}/${slug}`;
}

export async function runAccessibilityAudit(db: MayoDB, viewer: A11yViewer, opts: { page?: unknown; limit?: unknown } = {}) {
  const { posts, siteSettings } = schemaFor(db);
  const limit = Math.min(Math.max(Math.trunc(Number(opts.limit ?? 20)) || 20, 1), 100);
  const page = Math.max(Math.trunc(Number(opts.page ?? 1)) || 1, 1);

  const published = eq(posts.status, 'published');
  const [rows, colorRow, locales] = await Promise.all([
    execAll(
      db
        .select({ id: posts.id, title: posts.title, slug: posts.slug, postTypeSlug: posts.postTypeSlug, visibility: posts.visibility, contentBlocks: posts.contentBlocks })
        .from(posts)
        .where(viewer.wholeSite ? published : and(published, eq(posts.authorId, viewer.id)))
        .orderBy(desc(posts.updatedAt))
        .limit(MAX_SCANNED_POSTS + 1)
    ),
    execAll(db.select({ value: siteSettings.value }).from(siteSettings).where(eq(siteSettings.key, 'primary_color'))),
    getLocaleConfig(db),
  ]);
  const truncated = rows.length > MAX_SCANNED_POSTS;
  if (truncated) rows.length = MAX_SCANNED_POSTS;

  const formCache = new Map<string, Promise<Array<{ key: string; label: string }> | null>>();
  const formFields = (slug: string) => {
    if (!formCache.has(slug)) {
      formCache.set(slug, getFormByIdOrSlug(db, slug).then((f) => f?.fields ?? null).catch(() => null));
    }
    return formCache.get(slug)!;
  };

  const audited = [];
  for (const row of rows) {
    const issues = await auditBlocks(row.contentBlocks, formFields);
    if (issues.length) {
      audited.push({ id: row.id, title: row.title, postType: row.postTypeSlug, visibility: row.visibility, url: publicPostPath(row.postTypeSlug, row.slug), issueCount: issues.length, issues });
    }
  }

  const site = auditSiteSettings(colorRow[0]?.value ?? '#2563eb', locales.defaultLocale);
  const byRule: Record<string, number> = {};
  const bySeverity: Record<A11ySeverity, number> = { serious: 0, moderate: 0, minor: 0 };
  for (const i of [...site.issues, ...audited.flatMap((p) => p.issues)]) {
    byRule[i.rule] = (byRule[i.rule] ?? 0) + 1;
    bySeverity[i.severity]++;
  }

  return {
    site,
    totals: {
      postsScanned: rows.length,
      postsWithIssues: audited.length,
      issues: Object.values(bySeverity).reduce((a, b) => a + b, 0),
      bySeverity,
      byRule,
    },
    page,
    limit,
    pages: Math.max(Math.ceil(audited.length / limit), 1),
    items: audited.slice((page - 1) * limit, page * limit),
    scope: viewer.wholeSite ? 'all published content' : 'your published content',
    truncated,
    ...(truncated ? { note: `Only the ${MAX_SCANNED_POSTS} most recently updated published posts were checked.` } : {}),
  };
}
