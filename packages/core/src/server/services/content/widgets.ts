/**
 * @module services/content/widgets.ts
 * @description Widget areas (task 69): a sidebar and a footer area, each an
 * ordered list of small built-in widgets (text, search, recent posts,
 * categories, links). Stored as one private settings row, so no new table.
 * There is deliberately no raw-HTML widget: text is escaped on render and
 * links must pass the same href rule as editor links.
 */

import { eq } from 'drizzle-orm';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { execGet, execRun } from '../../db/async-adapter.js';
import { escapeHtml, sanitizeHref } from './tiptap-html.js';

export const WIDGET_AREAS = ['sidebar', 'footer'] as const;
export type WidgetArea = (typeof WIDGET_AREAS)[number];
export const MAX_WIDGETS_PER_AREA = 20;

export type Widget =
  | { type: 'text'; title: string; text: string }
  | { type: 'search'; title: string }
  | { type: 'recent-posts'; title: string; count: number }
  | { type: 'categories'; title: string }
  | { type: 'links'; title: string; links: Array<{ label: string; url: string }> };

export type WidgetAreas = Record<WidgetArea, Widget[]>;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const title = (v: unknown): string | null => (typeof v === 'string' && v.trim().length <= 120 ? v.trim() : null);

function validateWidget(raw: unknown): Widget | null {
  if (!isRecord(raw)) return null;
  const t = title(raw.title ?? '');
  if (t === null) return null;
  switch (raw.type) {
    case 'text':
      return typeof raw.text === 'string' && raw.text.length <= 5000 ? { type: 'text', title: t, text: raw.text } : null;
    case 'search':
      return { type: 'search', title: t };
    case 'categories':
      return { type: 'categories', title: t };
    case 'recent-posts': {
      const count = raw.count ?? 5;
      return Number.isInteger(count) && (count as number) >= 1 && (count as number) <= 20
        ? { type: 'recent-posts', title: t, count: count as number }
        : null;
    }
    case 'links': {
      if (!Array.isArray(raw.links) || raw.links.length === 0 || raw.links.length > 50) return null;
      const links: Array<{ label: string; url: string }> = [];
      for (const link of raw.links) {
        if (!isRecord(link) || typeof link.label !== 'string' || !link.label.trim() || link.label.length > 120) return null;
        if (typeof link.url !== 'string' || sanitizeHref(link.url) === '#') return null;
        links.push({ label: link.label.trim(), url: link.url.trim() });
      }
      return { type: 'links', title: t, links };
    }
    default:
      return null;
  }
}

export type WidgetsResult = { valid: true; areas: WidgetAreas } | { valid: false; message: string };

/** Validates a whole widget-areas payload; unknown areas/types are refused, never dropped silently. */
export function validateWidgets(raw: unknown): WidgetsResult {
  if (!isRecord(raw)) return { valid: false, message: 'Widgets must be an object with sidebar and footer areas.' };
  for (const key of Object.keys(raw)) {
    if (!(WIDGET_AREAS as readonly string[]).includes(key)) {
      return { valid: false, message: `Unknown widget area '${key}'. Areas are: ${WIDGET_AREAS.join(', ')}.` };
    }
  }
  const areas: WidgetAreas = { sidebar: [], footer: [] };
  for (const area of WIDGET_AREAS) {
    const list = raw[area] ?? [];
    if (!Array.isArray(list) || list.length > MAX_WIDGETS_PER_AREA) {
      return { valid: false, message: `The ${area} area holds at most ${MAX_WIDGETS_PER_AREA} widgets.` };
    }
    for (const item of list) {
      const widget = validateWidget(item);
      if (!widget) return { valid: false, message: `A widget in the ${area} area is not valid (type, title, text, count or links).` };
      areas[area].push(widget);
    }
  }
  if (JSON.stringify(areas).length > 200_000) return { valid: false, message: 'Widgets are larger than 200 KB.' };
  return { valid: true, areas };
}

export interface WidgetRenderData {
  recentPosts?: Array<{ title: string; url: string }>;
  categories?: Array<{ name: string; url: string; count?: number }>;
}

/** Renders one area to safe HTML. Recent posts/categories come from the caller (theme API). */
export function renderWidgetsHtml(widgets: Widget[], data: WidgetRenderData = {}): string {
  return widgets
    .map((w) => {
      const head = w.title ? `<h3 class="mayo-widget-title">${escapeHtml(w.title)}</h3>` : '';
      let body = '';
      if (w.type === 'text') {
        body = `<p>${escapeHtml(w.text).replace(/\n/g, '<br />')}</p>`;
      } else if (w.type === 'search') {
        body =
          '<form class="mayo-widget-search" action="/search" method="get" role="search">' +
          '<label class="mayo-widget-search-label">Search <input type="search" name="q" /></label>' +
          '<button type="submit">Search</button></form>';
      } else if (w.type === 'recent-posts') {
        const items = (data.recentPosts ?? []).slice(0, w.count)
          .map((p) => `<li><a href="${escapeHtml(sanitizeHref(p.url))}">${escapeHtml(p.title)}</a></li>`).join('');
        body = items ? `<ul>${items}</ul>` : '';
      } else if (w.type === 'categories') {
        const items = (data.categories ?? [])
          .map((c) => `<li><a href="${escapeHtml(sanitizeHref(c.url))}">${escapeHtml(c.name)}</a>${typeof c.count === 'number' ? ` (${c.count})` : ''}</li>`).join('');
        body = items ? `<ul>${items}</ul>` : '';
      } else if (w.type === 'links') {
        const items = w.links
          .map((l) => `<li><a href="${escapeHtml(sanitizeHref(l.url))}" rel="noopener noreferrer">${escapeHtml(l.label)}</a></li>`).join('');
        body = items ? `<ul>${items}</ul>` : '';
      }
      return `<section class="mayo-widget mayo-widget-${w.type}">${head}${body}</section>`;
    })
    .join('\n');
}

const WIDGETS_KEY = 'widget_areas';

export async function getWidgetAreas(db: MayoDB): Promise<WidgetAreas> {
  const { siteSettings } = schemaFor(db);
  const row = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, WIDGETS_KEY)));
  if (!row?.value) return { sidebar: [], footer: [] };
  try {
    const parsed: unknown = JSON.parse(row.value);
    if (!isRecord(parsed)) return { sidebar: [], footer: [] };
    // Salvage per widget: one broken stored widget (an old shape, a hand-edited
    // row) must not empty both areas on the site or in the admin, where the
    // next save would then delete the good widgets for real.
    const areas: WidgetAreas = { sidebar: [], footer: [] };
    for (const area of WIDGET_AREAS) {
      const list = parsed[area];
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        if (areas[area].length >= MAX_WIDGETS_PER_AREA) break;
        const widget = validateWidget(item);
        if (widget) areas[area].push(widget);
      }
    }
    return areas;
  } catch {
    return { sidebar: [], footer: [] };
  }
}

export async function setWidgetAreas(db: MayoDB, areas: WidgetAreas): Promise<void> {
  const { siteSettings } = schemaFor(db);
  const value = JSON.stringify(areas);
  await execRun(
    db.insert(siteSettings).values({ key: WIDGETS_KEY, value, isPublic: false })
      .onConflictDoUpdate({ target: siteSettings.key, set: { value, isPublic: false } }),
  );
}
