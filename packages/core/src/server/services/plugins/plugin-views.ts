/**
 * @module services/plugins/plugin-views.ts
 * @description Finished pages for plugins (shop, cart, checkout, orders). A plugin page returns
 * `view: { type, ... }`: plain data, never HTML. Mayo checks it and prints its own page parts, in the
 * colours, fonts and corners of the active theme (public/parts.css), so every plugin page looks finished in
 * every theme. All text is escaped, links stay on this site or are https, pictures come from /uploads only,
 * and forms can only post to the plugin's own routes.
 */

import { z } from 'zod';
import { escapeHtml as esc } from '../content/tiptap-html.js';
import { isPluginRouteTarget } from './plugin-routes-registry.js';

export const PARTS_CSS = '/__mayo/parts.css';
export const PARTS_JS = '/__mayo/parts.js';

const text = z.string().max(300);
const long = z.string().max(20_000);
const name = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,31}$/);
const action = z.string().regex(/^(\/[a-zA-Z0-9_-]+)+$/).max(200);
const local = z.string().max(2000).regex(/^\/(?!\/)[^\s\\]*$/);
const href = z.union([local, z.string().max(2000).regex(/^https:\/\/[^\s\\]+$/)]);
const image = z.object({ src: z.string().regex(/^\/uploads\/(?!.*\.\.)[A-Za-z0-9_\-./]{1,300}$/), alt: text.default('') });
/** An optional piece: when it is not valid it is left out, and the rest of the page still shows. */
const soft = <T extends z.ZodTypeAny>(schema: T) => schema.optional().catch(undefined);
/** Pictures that are not from this site's uploads are left out, one by one. */
const images = z.array(z.unknown()).max(12).transform((all) => all.flatMap((x) => image.safeParse(x).data ?? []));
const values = z.record(name, z.union([z.string().max(2000), z.number()]));

const LinkSchema = z.object({ label: text, url: href, current: z.boolean().optional(), count: z.number().optional() });
const FieldSchema = z.object({
  name,
  label: text.default(''),
  type: z.enum(['text', 'email', 'tel', 'number', 'textarea', 'select', 'radio', 'checkbox', 'hidden']).default('text'),
  required: z.boolean().optional(),
  value: z.union([z.string().max(2000), z.number()]).optional(),
  /** A plain text is its own value, as in `forms`. */
  options: z.array(z.union([text.transform((v) => ({ value: v, label: v, note: undefined })), z.object({ value: text, label: text, note: text.optional() })])).max(300).optional(),
  width: z.enum(['full', 'half', 'third']).default('full'),
  autocomplete: z.string().regex(/^[a-z0-9 -]{1,60}$/).optional(),
  help: text.optional(),
  /** Shown at the field after a refused form. */
  error: text.optional(),
  min: z.number().optional(),
  max: z.number().optional(),
});
const FormSchema = z.object({
  action,
  submit: text.default('Send'),
  title: text.optional(),
  text: text.optional(),
  fields: z.array(FieldSchema).max(60).default([]),
});
const BadgeSchema = z.object({ text, tone: z.enum(['sale', 'plain']).default('plain') });
const CardSchema = z.object({
  title: text,
  url: href,
  image: soft(image),
  price: text.optional(),
  was: text.optional(),
  note: text.optional(),
  badge: soft(BadgeSchema),
  soldOut: z.boolean().optional(),
  /** One-tap "add to cart": posts these values to the plugin's route. */
  add: soft(z.object({ action, values, label: text.default('Add to cart') })),
});
const LineSchema = z.object({
  title: text,
  url: soft(href),
  image: soft(image),
  options: text.optional(),
  note: text.optional(),
  quantity: z.number().int().min(0).optional(),
  price: text.optional(),
  /** Lets the buyer change the quantity (0 removes): `name` is the quantity field, `values` go with it. */
  update: soft(z.object({ action, name, values, max: z.number().int().min(1).default(99) })),
});
const SumSchema = z.object({ label: text, value: text, strong: z.boolean().optional() });
/** `link`: where the reader can put it right (sign in, the course to take first). */
const NoteSchema = z.object({ text, tone: z.enum(['info', 'error']).default('info'), link: soft(z.object({ label: text, url: href })) });
const FactSchema = z.object({ icon: z.enum(['truck', 'return', 'lock', 'box', 'download', 'card', 'clock', 'check']).default('check'), title: text, text: text.optional() });
const cards = z.array(CardSchema).max(100);
const lines = z.array(LineSchema).max(100);
const sums = z.array(SumSchema).max(30).default([]);
const notes = z.array(NoteSchema).max(10).default([]);
const links = z.array(LinkSchema).max(100);
const facts = z.array(FactSchema).max(8).default([]);
const more = soft(z.object({ title: text, items: cards }));
const button = LinkSchema.pick({ label: true, url: true });

const VIEWS = {
  'product-list': z.object({
    type: z.literal('product-list'),
    intro: z.string().max(1000).optional(),
    count: text.optional(),
    filters: z.array(z.object({ title: text, links })).max(6).default([]),
    /** A GET form on this page: fields named "sort" sit above the list, the rest beside it. */
    form: soft(z.object({ action: local, submit: text.default('Show'), fields: z.array(FieldSchema).max(20) })),
    items: cards,
    pages: links.default([]),
    empty: soft(z.object({ text, link: button.optional() })),
  }),
  product: z.object({
    type: z.literal('product'),
    title: text,
    crumbs: links.default([]),
    price: text.optional(),
    was: text.optional(),
    badge: soft(BadgeSchema),
    images: images.default([]),
    lead: z.string().max(2000).optional(),
    notes,
    buy: soft(z.object({
      action,
      submit: text.default('Add to cart'),
      values: values.default({}),
      options: z.array(z.object({
        name,
        label: text,
        choices: z.array(z.object({ value: text, label: text, note: text.optional(), disabled: z.boolean().optional() })).min(1).max(100),
      })).max(5).default([]),
      quantity: soft(z.object({ name, value: z.number().int().min(1).default(1), max: z.number().int().min(1).default(99) })),
    })),
    link: soft(button),
    stock: text.optional(),
    facts,
    about: soft(z.object({ title: text, text: long })),
    parts: more,
    related: more,
  }),
  cart: z.object({
    type: z.literal('cart'),
    count: z.number().int().min(0),
    lines,
    sums,
    notes,
    forms: z.array(FormSchema).max(5).default([]),
    checkout: soft(button),
    back: soft(button),
    facts,
    also: more,
    empty: soft(z.object({ text, link: button.optional() })),
  }),
  checkout: z.object({
    type: z.literal('checkout'),
    steps: z.array(z.object({ label: text, url: soft(local), current: z.boolean().optional() })).max(6).default([]),
    notes,
    form: z.object({
      action,
      submit: text,
      groups: z.array(z.object({ title: text.optional(), text: text.optional(), link: soft(button), fields: z.array(FieldSchema).max(40) })).min(1).max(8),
    }),
    lines,
    sums,
    back: soft(button),
    facts,
  }),
  order: z.object({
    type: z.literal('order'),
    status: soft(z.object({ title: text, text: z.string().max(1000).optional() })),
    notes,
    facts: z.array(z.object({ label: text, value: text })).max(12).default([]),
    lines: lines.default([]),
    sums,
    steps: z.array(z.object({ title: text, text: text.optional() })).max(60).default([]),
    blocks: z.array(z.object({ title: text, lines: z.array(z.object({ text, url: soft(href) })).max(40) })).max(8).default([]),
    forms: z.array(FormSchema).max(5).default([]),
    links: z.array(button).max(6).default([]),
  }),
  'plan-list': z.object({
    type: z.literal('plan-list'),
    intro: z.string().max(1000).optional(),
    notes,
    plans: z.array(z.object({
      title: text,
      price: text.optional(),
      period: text.optional(),
      note: text.optional(),
      features: z.array(text).max(20).default([]),
      badge: soft(BadgeSchema),
      current: z.boolean().optional(),
      /** A link (sign-in, contact) or a button that posts to the plugin's own route. */
      link: soft(button),
      buy: soft(z.object({ action, label: text.default('Choose'), values: values.default({}) })),
    })).max(12),
    forms: z.array(FormSchema).max(5).default([]),
    facts,
    empty: soft(z.object({ text, link: button.optional() })),
  }),
  'course-list': z.object({
    type: z.literal('course-list'),
    intro: z.string().max(1000).optional(),
    count: text.optional(),
    items: z.array(CardSchema.omit({ add: true, soldOut: true }).extend({ meta: z.array(text).max(4).default([]), progress: soft(z.number().min(0).max(100)) })).max(100),
    pages: links.default([]),
    empty: soft(z.object({ text, link: button.optional() })),
  }),
  course: z.object({
    type: z.literal('course'),
    title: text,
    crumbs: links.default([]),
    image: soft(image),
    lead: z.string().max(2000).optional(),
    meta: z.array(text).max(6).default([]),
    price: text.optional(),
    was: text.optional(),
    notes,
    progress: soft(z.object({ percent: z.number().min(0).max(100), label: text })),
    /** The button: a link (sign in, continue) or a post to the plugin's own route (enroll, buy). */
    link: soft(button),
    enroll: soft(z.object({ action, label: text.default('Enroll'), values: values.default({}) })),
    /** When the button needs a field (an email for the receipt), or for more actions. */
    forms: z.array(FormSchema).max(5).default([]),
    lessons: z.array(z.object({ title: text, url: soft(href), note: text.optional(), done: z.boolean().optional(), locked: z.boolean().optional() })).max(300).default([]),
    lessonsTitle: text.default('Lessons'),
    about: soft(z.object({ title: text, text: long })),
    facts,
    related: more,
  }),
  lesson: z.object({
    type: z.literal('lesson'),
    title: text,
    crumbs: links.default([]),
    notes,
    image: soft(image),
    body: soft(long),
    files: z.array(z.object({ label: text, url: href })).max(20).default([]),
    forms: z.array(FormSchema).max(5).default([]),
    side: soft(z.object({
      title: text,
      progress: soft(z.object({ percent: z.number().min(0).max(100), label: text })),
      lessons: z.array(z.object({ title: text, url: soft(href), done: z.boolean().optional(), current: z.boolean().optional(), locked: z.boolean().optional() })).max(300),
    })),
    prev: soft(button),
    next: soft(button),
  }),
  booking: z.object({
    type: z.literal('booking'),
    title: text.optional(),
    intro: z.string().max(1000).optional(),
    notes,
    steps: z.array(z.object({ label: text, current: z.boolean().optional() })).max(6).default([]),
    services: z.array(CardSchema.omit({ add: true, soldOut: true }).extend({ current: z.boolean().optional() })).max(60).default([]),
    days: z.object({ title: text, links }).optional().catch(undefined),
    slots: z.object({ title: text, links: z.array(z.object({ label: text, url: href, disabled: z.boolean().optional() })).max(100) }).optional().catch(undefined),
    form: soft(FormSchema),
    sums: z.array(SumSchema).max(10).default([]),
    empty: soft(z.object({ text, link: button.optional() })),
  }),
  account: z.object({
    type: z.literal('account'),
    menu: links.default([]),
    notes,
    rows: z.array(z.object({ title: text, url: soft(href), text: z.string().max(2000).optional(), value: text.optional(), badge: text.optional() })).max(100).default([]),
    cards: z.array(z.object({ title: text, lines: z.array(text).max(10), form: soft(FormSchema) })).max(30).default([]),
    empty: text.optional(),
    forms: z.array(FormSchema).max(5).default([]),
  }),
};

export type PluginViewType = keyof typeof VIEWS;
type View<T extends PluginViewType> = z.infer<(typeof VIEWS)[T]>;
/** What a plugin writes: everything with a default may be left out. */
export type PluginViewInput = { [T in PluginViewType]: z.input<(typeof VIEWS)[T]> }[PluginViewType];
export type PluginView = { [T in PluginViewType]: View<T> }[PluginViewType];
type Field = z.infer<typeof FieldSchema>;
type Form = z.infer<typeof FormSchema>;
type Card = z.infer<typeof CardSchema>;
type Line = z.infer<typeof LineSchema>;

/** The checked view, or null when it is unknown or not valid (the page then shows its `html`). */
export function parsePluginView(value: unknown, problem?: (text: string) => void): PluginView | null {
  const type = (value as { type?: unknown } | null | undefined)?.type;
  if (value === undefined || value === null) return null;
  if (typeof type !== 'string' || !Object.hasOwn(VIEWS, type)) {
    problem?.('unknown view type');
    return null;
  }
  const parsed = VIEWS[type as PluginViewType].safeParse(value);
  if (!parsed.success) problem?.(parsed.error.issues.slice(0, 5).map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  return parsed.success ? (parsed.data as PluginView) : null;
}

// ---- Parts ----

const ICONS: Record<string, string> = {
  truck: '<path d="M3 6h11v10H3zM14 9h4l3 3.5V16h-7"/><circle cx="7.5" cy="17.5" r="1.8"/><circle cx="17" cy="17.5" r="1.8"/>',
  return: '<path d="M8 5 4 9l4 4"/><path d="M4 9h10a6 6 0 0 1 0 11H8"/>',
  lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  box: '<path d="m4 8 8-4 8 4v8l-8 4-8-4zM4 8l8 4 8-4M12 12v8"/>',
  download: '<path d="M12 4v11M7.5 11 12 15.5 16.5 11M5 20h14"/>',
  card: '<rect x="3" y="6" width="18" height="13" rx="2"/><path d="M3 10.5h18"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 8v.01"/>',
};
const icon = (key: string) => `<svg class="mv-i" viewBox="0 0 24 24" aria-hidden="true">${ICONS[key] ?? ''}</svg>`;
const when = (value: unknown, html: string) => (value ? html : '');
const ext = (url: string) => (url.startsWith('/') ? '' : ' rel="noopener nofollow"');
const a = (cls: string, l: { label: string; url: string }) => `<a class="${cls}" href="${esc(l.url)}"${ext(l.url)}>${esc(l.label)}</a>`;
const pic = (img: { src: string; alt: string } | undefined, title: string, eager = false) =>
  img
    ? `<img src="${esc(img.src)}" alt="${esc(img.alt)}" decoding="async"${eager ? '' : ' loading="lazy"'}>`
    : `<span class="mv-noimg" aria-hidden="true">${esc([...title][0] ?? '')}</span>`;
const hidden = (v: Record<string, string | number>) => Object.entries(v).map(([k, x]) => `<input type="hidden" name="${esc(k)}" value="${esc(String(x))}">`).join('');
const price = (now?: string, was?: string) => (now ? `<span class="mv-price">${esc(now)}</span>${was ? ` <s class="mv-was"><span class="mv-sr">Before: </span>${esc(was)}</s>` : ''}` : '');
const list = (cls: string, items: string[]) => (items.length ? `<ul class="${cls}" role="list">${items.map((i) => `<li>${i}</li>`).join('')}</ul>` : '');
const noteList = (items: Array<{ text: string; tone: string; link?: { label: string; url: string } }>) =>
  items.map((n) => `<p class="mv-note mv-note-${n.tone}"${n.tone === 'error' ? ' role="alert"' : ''}>${icon('info')}<span>${esc(n.text)}${n.link ? ` ${a('mv-link', n.link)}` : ''}</span></p>`).join('');
const factList = (items: Array<{ icon: string; title: string; text?: string }>) =>
  list('mv-facts', items.map((f) => `${icon(f.icon)}<span><b>${esc(f.title)}</b>${f.text ? `<span>${esc(f.text)}</span>` : ''}</span>`));
const sumList = (items: Array<{ label: string; value: string; strong?: boolean }>) =>
  items.length ? `<dl class="mv-sums">${items.map((s) => `<div${s.strong ? ' class="mv-total"' : ''}><dt>${esc(s.label)}</dt><dd>${esc(s.value)}</dd></div>`).join('')}</dl>` : '';

/** `uid` keeps ids unique when a page has more than one form with the same field names. */
function field(f: Field, uid: string, form = ''): string {
  const id = `mv-${uid}-${f.name}`;
  const value = f.value === undefined ? '' : String(f.value);
  if (f.type === 'hidden') return hidden({ [f.name]: value });
  const described = [f.help && `${id}-h`, f.error && `${id}-e`].filter(Boolean).join(' ');
  const attrs = `name="${f.name}"${form}${f.required ? ' required' : ''}${f.autocomplete ? ` autocomplete="${esc(f.autocomplete)}"` : ''}${f.error ? ' aria-invalid="true"' : ''}${described ? ` aria-describedby="${described}"` : ''}`;
  const after = `${f.help ? `<small id="${id}-h">${esc(f.help)}</small>` : ''}${f.error ? `<small class="mv-error" id="${id}-e">${esc(f.error)}</small>` : ''}`;
  const wrap = (inner: string, tag = 'div') => `<${tag} class="mv-field mv-${f.width}">${inner}${after}</${tag}>`;
  const options = f.options ?? [];
  if (f.type === 'checkbox') return wrap(`<label class="mv-check"><input type="checkbox" ${attrs} value="on"${value ? ' checked' : ''}> <span>${esc(f.label)}</span></label>`);
  if (f.type === 'radio') {
    return wrap(
      `<legend${f.label ? '' : ' class="mv-sr"'}>${esc(f.label || f.name)}</legend><div class="mv-radio">${options
        .map((o) => `<label><input type="radio" ${attrs} value="${esc(o.value)}"${o.value === value ? ' checked' : ''}><span><b>${esc(o.label)}</b>${o.note ? `<span>${esc(o.note)}</span>` : ''}</span></label>`)
        .join('')}</div>`,
      'fieldset',
    );
  }
  let control: string;
  if (f.type === 'select') control = `<select id="${id}" ${attrs}>${options.map((o) => `<option value="${esc(o.value)}"${o.value === value ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`;
  else if (f.type === 'textarea') control = `<textarea id="${id}" rows="3" ${attrs}>${esc(value)}</textarea>`;
  else control = `<input id="${id}" type="${f.type}" ${attrs} value="${esc(value)}"${f.min === undefined ? '' : ` min="${f.min}"`}${f.max === undefined ? '' : ` max="${f.max}"`}>`;
  return wrap(`<label for="${id}">${esc(f.label)}</label>${control}`);
}

class Printer {
  private forms = 0;
  constructor(private readonly plugin: string) {}

  /** A form only ever posts to this plugin's own routes; without any it is not shown. */
  private post = (path: string) => (isPluginRouteTarget(this.plugin) ? `method="post" action="/api/v1/${this.plugin}${path}"` : 'hidden inert');

  form(f: Form, cls = '', main = false): string {
    const uid = `f${++this.forms}`;
    return `<form class="mv-form ${cls}" ${this.post(f.action)}>${f.title ? `<h2 class="mv-h3">${esc(f.title)}</h2>` : ''}${f.text ? `<p class="mv-muted">${esc(f.text)}</p>` : ''}<div class="mv-fields">${f.fields.map((x) => field(x, uid)).join('')}<button class="mv-btn${main ? '' : ' mv-btn-alt'}" type="submit">${esc(f.submit)}</button></div></form>`;
  }

  card(c: Card, tag = 'h2', extra = ''): string {
    const badge = c.soldOut ? `<span class="mv-tag">Sold out</span>` : c.badge ? `<span class="mv-tag mv-tag-${c.badge.tone}">${esc(c.badge.text)}</span>` : '';
    const add = c.add && !c.soldOut
      ? `<form class="mv-add" data-mayo-cart ${this.post(c.add.action)}>${hidden(c.add.values)}<button type="submit" aria-label="${esc(`${c.add.label}: ${c.title}`)}">${icon('plus')}</button></form>`
      : '';
    return `<article class="mv-card${c.soldOut ? ' mv-out' : ''}"><div class="mv-pic">${pic(c.image, c.title)}${badge}</div><div class="mv-card-text"><${tag} class="mv-card-title"><a href="${esc(c.url)}"${ext(c.url)}>${esc(c.title)}</a></${tag}>${c.note ? `<p class="mv-muted">${esc(c.note)}</p>` : ''}${c.price ? `<p class="mv-card-price">${price(c.price, c.was)}</p>` : ''}${extra}</div>${add}</article>`;
  }

  more(m: { title: string; items: Card[] } | undefined): string {
    return m?.items.length ? `<section class="mv-more"><h2 class="mv-h2">${esc(m.title)}</h2>${list('mv-grid mv-grid-4', m.items.map((c) => this.card(c, 'h3')))}</section>` : '';
  }

  /** A progress bar: the width is a number we print, never text from the plugin. */
  bar(percent: number, label: string): string {
    return `${label ? `<p class="mv-muted">${esc(label)}</p>` : ''}<p class="mv-progress" role="img" aria-label="${Math.round(percent)}%"><progress max="100" value="${Math.round(percent)}"></progress></p>`;
  }

  stepper(input: string, max: number, title: string): string {
    return `<span class="mv-qty"><button type="button" data-step="-1" aria-label="${esc(`One less: ${title}`)}">${icon('minus')}</button>${input.replace('>', ` type="number" inputmode="numeric" max="${max}" aria-label="${esc(`Quantity: ${title}`)}">`)}<button type="button" data-step="1" aria-label="${esc(`One more: ${title}`)}">${icon('plus')}</button></span>`;
  }

  line(l: Line): string {
    const u = l.update;
    const controls = u
      ? `<div class="mv-ctl"><form data-mayo-cart data-auto ${this.post(u.action)}>${hidden(u.values)}${this.stepper(`<input name="${u.name}" min="0" value="${l.quantity ?? 1}">`, u.max, l.title)}<button class="mv-link mv-nojs" type="submit">Update</button></form><form data-mayo-cart ${this.post(u.action)}>${hidden({ ...u.values, [u.name]: 0 })}<button class="mv-link" type="submit" aria-label="${esc(`Remove ${l.title}`)}">Remove</button></form></div>`
      : '';
    const title = l.url ? `<a href="${esc(l.url)}"${ext(l.url)}>${esc(l.title)}</a>` : esc(l.title);
    return `<div class="mv-line"><div class="mv-pic">${pic(l.image, l.title)}${!u && l.quantity ? `<b class="mv-count"><span class="mv-sr">Quantity </span>${l.quantity}</b>` : ''}</div><div><p class="mv-line-title">${title}</p>${l.options ? `<p class="mv-muted">${esc(l.options)}</p>` : ''}${l.note ? `<p class="mv-muted">${esc(l.note)}</p>` : ''}${controls}</div>${l.price ? `<p class="mv-line-price">${esc(l.price)}</p>` : ''}</div>`;
  }

  lines = (items: Line[]) => list('mv-lines', items.map((l) => this.line(l)));

  empty(e: { text: string; link?: { label: string; url: string } } | undefined, fallback: string): string {
    return `<div class="mv-empty"><p>${esc(e?.text ?? fallback)}</p>${e?.link ? a('mv-btn', e.link) : ''}</div>`;
  }

  /** The side drawer: the same cart, shorter. */
  drawer(v: View<'cart'>): string {
    if (v.lines.length === 0) return `<div class="mv-drawer-body">${this.empty(v.empty, 'Your cart is empty.')}</div>`;
    const also = v.also?.items[0];
    return `<div class="mv-drawer-body">${noteList(v.notes)}${this.lines(v.lines)}${also ? `<p class="mv-h3">${esc(v.also!.title)}</p>${this.card(also, 'p')}` : ''}</div><div class="mv-drawer-foot">${sumList(v.sums)}${v.checkout ? a('mv-btn', v.checkout) : ''}<a class="mv-btn${v.checkout ? ' mv-btn-alt' : ''}" href="/cart">View cart</a></div>`;
  }

  view(v: PluginView): string {
    switch (v.type) {
      case 'product-list': {
        const top = v.form?.fields.filter((f) => f.name === 'sort') ?? [];
        const side = v.form?.fields.filter((f) => f.name !== 'sort') ?? [];
        const form = v.form ? `<form id="mv-filter" class="mv-form" method="get" action="${esc(v.form.action)}"><div class="mv-fields">${side.map((f) => field(f, 'l')).join('')}<button class="mv-btn mv-btn-alt" type="submit">${esc(v.form.submit)}</button></div></form>` : '';
        const groups = v.filters.filter((g) => g.links.length).map((g) => `<nav aria-label="${esc(g.title)}"><p class="mv-h3">${esc(g.title)}</p>${list('mv-filter-links', g.links.map((l) => `<a href="${esc(l.url)}"${l.current ? ' aria-current="page"' : ''}>${esc(l.label)}${l.count === undefined ? '' : ` <span>${l.count}</span>`}</a>`))}</nav>`).join('');
        const hasSide = Boolean(groups || form);
        return `${v.intro ? `<p class="mv-intro">${esc(v.intro)}</p>` : ''}<div class="mv-shop${hasSide ? '' : ' mv-shop-wide'}">${hasSide ? `<details class="mv-side" open><summary>Filter</summary>${groups}${form}</details>` : ''}<div class="mv-main"><div class="mv-bar"><p class="mv-muted" role="status">${esc(v.count ?? '')}</p>${top.map((f) => field(f, 'l', ' form="mv-filter" data-auto')).join('')}</div>${v.items.length ? list('mv-grid', v.items.map((c) => this.card(c))) : this.empty(v.empty, 'Nothing here yet.')}${v.pages.length > 1 ? `<nav class="mv-pages" aria-label="Pages">${v.pages.map((p) => `<a href="${esc(p.url)}"${p.current ? ' aria-current="page"' : ''}>${esc(p.label)}</a>`).join('')}</nav>` : ''}</div></div>`;
      }
      case 'product': {
        const b = v.buy;
        const buy = b
          ? `<form class="mv-buy" data-mayo-cart ${this.post(b.action)}>${hidden(b.values)}${b.options.map((o) => {
              const first = o.choices.find((c) => !c.disabled);
              return `<fieldset class="mv-options"><legend>${esc(o.label)}</legend><div class="mv-chips">${o.choices.map((c) => `<label><input type="radio" name="${o.name}" value="${esc(c.value)}" required${c === first ? ' checked' : ''}${c.disabled ? ' disabled' : ''}><span>${esc(c.label)}${c.note ? ` <small>${esc(c.note)}</small>` : ''}</span></label>`).join('')}</div></fieldset>`;
            }).join('')}<div class="mv-buy-row">${b.quantity ? this.stepper(`<input name="${b.quantity.name}" min="1" required value="${b.quantity.value}">`, b.quantity.max, v.title) : ''}<button class="mv-btn" type="submit">${esc(b.submit)}</button></div></form>`
          : '';
        const crumbs = v.crumbs.length ? `<nav class="mv-crumbs" aria-label="Breadcrumb"><ol>${v.crumbs.map((c) => `<li><a href="${esc(c.url)}">${esc(c.label)}</a></li>`).join('')}</ol></nav>` : '';
        const gallery = `<div class="mv-gallery${v.images.length > 1 ? ' mv-gallery-many' : ''}" data-mayo-gallery>${(v.images.length ? v.images : [undefined]).map((img, i) => `<div class="mv-pic">${img ? `<a href="${esc(img.src)}" aria-label="${esc(`Picture ${i + 1} of ${v.images.length}`)}">${pic(img, v.title, i === 0)}</a>` : pic(undefined, v.title)}</div>`).join('')}</div>`;
        return `${crumbs}<div class="mv-product">${gallery}<div class="mv-info"><h1 class="mv-title">${esc(v.title)}</h1>${v.price ? `<p class="mv-big">${price(v.price, v.was)}${v.badge ? ` <span class="mv-tag mv-tag-${v.badge.tone}">${esc(v.badge.text)}</span>` : ''}</p>` : ''}${v.lead ? `<p class="mv-lead">${esc(v.lead)}</p>` : ''}${noteList(v.notes)}${buy}${v.link ? a('mv-btn', v.link) : ''}${v.stock ? `<p class="mv-stock">${icon('check')}<span>${esc(v.stock)}</span></p>` : ''}${factList(v.facts)}</div></div>${v.about ? `<section class="mv-about"><h2 class="mv-h2">${esc(v.about.title)}</h2><p>${esc(v.about.text).replace(/\n/g, '<br>')}</p></section>` : ''}${this.more(v.parts)}${this.more(v.related)}`;
      }
      case 'cart':
        if (v.lines.length === 0) return `${noteList(v.notes)}${this.empty(v.empty, 'Your cart is empty.')}${this.more(v.also)}`;
        return `<div class="mv-two" data-mayo-count="${v.count}"><div>${noteList(v.notes)}${this.lines(v.lines)}${v.back ? `<p>${a('mv-link', v.back)}</p>` : ''}</div><aside class="mv-panel" aria-label="Summary"><h2 class="mv-h3">Summary</h2>${v.forms.map((f) => this.form(f, 'mv-inline')).join('')}${sumList(v.sums)}${v.checkout ? a('mv-btn', v.checkout) : ''}${factList(v.facts)}</aside></div>${this.more(v.also)}`;
      case 'checkout': {
        const total = v.sums.find((s) => s.strong)?.value ?? '';
        const steps = v.steps.length ? `<ol class="mv-steps">${v.steps.map((s) => `<li${s.current ? ' aria-current="step"' : ''}>${s.url && !s.current ? `<a href="${esc(s.url)}">${esc(s.label)}</a>` : esc(s.label)}</li>`).join('')}</ol>` : '';
        return `${steps}<div class="mv-two mv-checkout"><form class="mv-form" ${this.post(v.form.action)}>${noteList(v.notes)}${v.form.groups.map((g, i) => `<section>${g.title ? `<h2 class="mv-h3">${esc(g.title)}</h2>` : ''}${g.text ? `<p class="mv-muted">${esc(g.text)}</p>` : ''}<div class="mv-fields">${g.fields.map((f) => field(f, `c${i}`)).join('')}</div>${g.link ? `<p>${a('mv-link', g.link)}</p>` : ''}</section>`).join('')}<button class="mv-btn" type="submit">${esc(v.form.submit)}</button>${v.back ? `<p>${a('mv-link', v.back)}</p>` : ''}</form><aside class="mv-panel" aria-label="Your order"><details class="mv-fold" open><summary><span>Your order</span><b>${esc(total)}</b></summary>${this.lines(v.lines)}${sumList(v.sums)}${factList(v.facts)}</details></aside></div>`;
      }
      case 'order':
        return `${v.status ? `<div class="mv-status">${icon('check')}<div><h2 class="mv-h2">${esc(v.status.title)}</h2>${v.status.text ? `<p>${esc(v.status.text)}</p>` : ''}</div></div>` : ''}${noteList(v.notes)}${v.facts.length ? `<dl class="mv-meta">${v.facts.map((f) => `<div><dt>${esc(f.label)}</dt><dd>${esc(f.value)}</dd></div>`).join('')}</dl>` : ''}<div class="mv-two"><div>${v.steps.length ? `<h2 class="mv-h3">Progress</h2><ol class="mv-timeline">${v.steps.map((s) => `<li><b>${esc(s.title)}</b>${s.text ? `<span>${esc(s.text)}</span>` : ''}</li>`).join('')}</ol>` : ''}${v.blocks.map((b) => `<section><h2 class="mv-h3">${esc(b.title)}</h2>${list('mv-plain', b.lines.map((l) => (l.url ? a('mv-link', { label: l.text, url: l.url }) : esc(l.text))))}</section>`).join('')}${v.forms.map((f) => this.form(f)).join('')}${v.links.length ? `<p class="mv-actions">${v.links.map((l) => a('mv-btn mv-btn-alt', l)).join('')}</p>` : ''}</div>${v.lines.length || v.sums.length ? `<aside class="mv-panel" aria-label="Items"><h2 class="mv-h3">Items</h2>${this.lines(v.lines)}${sumList(v.sums)}</aside>` : ''}</div>`;
      case 'plan-list':
        return `${v.intro ? `<p class="mv-intro">${esc(v.intro)}</p>` : ''}${noteList(v.notes)}${v.plans.length ? list('mv-plans', v.plans.map((p) => `<article class="mv-plan${p.current ? ' mv-plan-current' : ''}"><h2 class="mv-h3">${esc(p.title)}${p.badge ? ` <span class="mv-tag mv-tag-${p.badge.tone}">${esc(p.badge.text)}</span>` : ''}</h2>${p.price ? `<p class="mv-big"><span class="mv-price">${esc(p.price)}</span>${p.period ? ` <span class="mv-muted">${esc(p.period)}</span>` : ''}</p>` : ''}${p.note ? `<p class="mv-muted">${esc(p.note)}</p>` : ''}${list('mv-ticks', p.features.map((f) => `${icon('check')}<span>${esc(f)}</span>`))}${p.current ? `<p class="mv-state">Your plan</p>` : p.buy ? `<form data-mayo-cart ${this.post(p.buy.action)}>${hidden(p.buy.values)}<button class="mv-btn" type="submit">${esc(p.buy.label)}</button></form>` : p.link ? a('mv-btn', p.link) : ''}</article>`)) : this.empty(v.empty, 'No plans yet.')}${v.forms.map((f) => this.form(f, '', true)).join('')}${factList(v.facts)}`;
      case 'course-list':
        return `${v.intro ? `<p class="mv-intro">${esc(v.intro)}</p>` : ''}<div class="mv-main">${v.count ? `<p class="mv-muted" role="status">${esc(v.count)}</p>` : ''}${v.items.length ? list('mv-grid', v.items.map((c) => this.card({ ...c, soldOut: false, add: undefined }, 'h2', `${c.meta.length ? `<p class="mv-meta-line">${c.meta.map(esc).join(' · ')}</p>` : ''}${c.progress === undefined ? '' : this.bar(c.progress, '')}`))) : this.empty(v.empty, 'No courses yet.')}${v.pages.length > 1 ? `<nav class="mv-pages" aria-label="Pages">${v.pages.map((p) => `<a href="${esc(p.url)}"${p.current ? ' aria-current="page"' : ''}>${esc(p.label)}</a>`).join('')}</nav>` : ''}</div>`;
      case 'course': {
        const crumbs = v.crumbs.length ? `<nav class="mv-crumbs" aria-label="Breadcrumb"><ol>${v.crumbs.map((c) => `<li><a href="${esc(c.url)}">${esc(c.label)}</a></li>`).join('')}</ol></nav>` : '';
        const action = v.enroll ? `<form data-mayo-cart ${this.post(v.enroll.action)}>${hidden(v.enroll.values)}<button class="mv-btn" type="submit">${esc(v.enroll.label)}</button></form>` : v.link ? a('mv-btn', v.link) : '';
        return `${crumbs}<div class="mv-product"><div class="mv-gallery"><div class="mv-pic">${pic(v.image, v.title, true)}</div></div><div class="mv-info"><h1 class="mv-title">${esc(v.title)}</h1>${v.meta.length ? `<p class="mv-meta-line">${v.meta.map(esc).join(' · ')}</p>` : ''}${v.price ? `<p class="mv-big">${price(v.price, v.was)}</p>` : ''}${v.lead ? `<p class="mv-lead">${esc(v.lead)}</p>` : ''}${noteList(v.notes)}${v.progress ? this.bar(v.progress.percent, v.progress.label) : ''}${action}${v.forms.map((f) => this.form(f, '', true)).join('')}${factList(v.facts)}</div></div>${v.about ? `<section class="mv-about"><h2 class="mv-h2">${esc(v.about.title)}</h2><p>${esc(v.about.text).replace(/\n/g, '<br>')}</p></section>` : ''}${v.lessons.length ? `<section><h2 class="mv-h2">${esc(v.lessonsTitle)}</h2>${list('mv-rows', v.lessons.map((l) => `<span><b>${l.url && !l.locked ? `<a href="${esc(l.url)}"${ext(l.url)}>${esc(l.title)}</a>` : esc(l.title)}</b>${l.note ? `<span class="mv-muted">${esc(l.note)}</span>` : ''}</span>${l.done ? `<span class="mv-state">Done</span>` : l.locked ? `<span class="mv-state">Locked</span>` : ''}`))}</section>` : ''}${this.more(v.related)}`;
      }
      case 'lesson': {
        const crumbs = v.crumbs.length ? `<nav class="mv-crumbs" aria-label="Breadcrumb"><ol>${v.crumbs.map((c) => `<li><a href="${esc(c.url)}">${esc(c.label)}</a></li>`).join('')}</ol></nav>` : '';
        const side = v.side ? `<aside class="mv-panel" aria-label="${esc(v.side.title)}"><h2 class="mv-h3">${esc(v.side.title)}</h2>${v.side.progress ? this.bar(v.side.progress.percent, v.side.progress.label) : ''}${list('mv-filter-links', v.side.lessons.map((l) => (l.url && !l.locked ? `<a href="${esc(l.url)}"${l.current ? ' aria-current="page"' : ''}>${l.done ? '✓ ' : ''}${esc(l.title)}</a>` : `<span class="mv-muted">${esc(l.title)}</span>`)))}</aside>` : '';
        return `${crumbs}<h1 class="mv-title">${esc(v.title)}</h1><div class="mv-two"><div>${noteList(v.notes)}${v.image ? `<div class="mv-pic">${pic(v.image, v.title, true)}</div>` : ''}${v.body ? `<div class="mv-about"><p>${esc(v.body).replace(/\n/g, '<br>')}</p></div>` : ''}${v.files.length ? `<section><h2 class="mv-h3">Files</h2>${list('mv-plain', v.files.map((f) => a('mv-link', f)))}</section>` : ''}${v.forms.map((f) => this.form(f)).join('')}<p class="mv-actions">${v.prev ? a('mv-btn mv-btn-alt', v.prev) : ''}${v.next ? a('mv-btn', v.next) : ''}</p></div>${side}</div>`;
      }
      case 'booking':
        return `${v.title ? `<h1 class="mv-title">${esc(v.title)}</h1>` : ''}${v.intro ? `<p class="mv-intro">${esc(v.intro)}</p>` : ''}${v.steps.length ? `<ol class="mv-steps">${v.steps.map((s) => `<li${s.current ? ' aria-current="step"' : ''}>${esc(s.label)}</li>`).join('')}</ol>` : ''}${noteList(v.notes)}${v.services.length ? list('mv-grid', v.services.map((c) => this.card({ ...c, soldOut: false, add: undefined }, 'h2'))) : ''}${v.days ? `<nav aria-label="${esc(v.days.title)}"><p class="mv-h3">${esc(v.days.title)}</p><p class="mv-slots">${v.days.links.map((l) => `<a href="${esc(l.url)}"${l.current ? ' aria-current="page"' : ''}>${esc(l.label)}</a>`).join('')}</p></nav>` : ''}${v.slots ? `<nav aria-label="${esc(v.slots.title)}"><p class="mv-h3">${esc(v.slots.title)}</p><p class="mv-slots">${v.slots.links.map((l) => (l.disabled ? `<span aria-disabled="true">${esc(l.label)}</span>` : `<a href="${esc(l.url)}">${esc(l.label)}</a>`)).join('')}</p></nav>` : ''}${v.sums.length ? `<div class="mv-panel">${sumList(v.sums)}</div>` : ''}${v.form ? this.form(v.form, 'mv-panel') : ''}${!v.services.length && !v.days && !v.slots && !v.form ? this.empty(v.empty, 'Nothing to book yet.') : ''}`;
      case 'account':
        return `<div class="mv-shop${v.menu.length ? '' : ' mv-shop-wide'}">${v.menu.length ? `<nav class="mv-side" aria-label="Account">${list('mv-filter-links', v.menu.map((l) => `<a href="${esc(l.url)}"${l.current ? ' aria-current="page"' : ''}>${esc(l.label)}</a>`))}</nav>` : ''}<div class="mv-main">${noteList(v.notes)}${list('mv-rows', v.rows.map((r) => `<span><b>${r.url ? `<a href="${esc(r.url)}"${ext(r.url)}>${esc(r.title)}</a>` : esc(r.title)}</b>${r.text ? `<span class="mv-muted">${esc(r.text)}</span>` : ''}</span>${r.badge ? `<span class="mv-state">${esc(r.badge)}</span>` : ''}${r.value ? `<span class="mv-price">${esc(r.value)}</span>` : ''}`))}${list('mv-cards', v.cards.map((c) => `<p class="mv-h3">${esc(c.title)}</p><p>${c.lines.map((l) => esc(l)).join('<br>')}</p>${c.form ? this.form(c.form) : ''}`))}${v.empty && !v.rows.length && !v.cards.length ? this.empty({ text: v.empty }, '') : ''}${v.forms.map((f) => this.form(f, 'mv-panel')).join('')}</div></div>`;
    }
  }
}

const printer = (plugin: unknown) => (typeof plugin === 'string' && /^[a-z0-9-]+$/.test(plugin) ? new Printer(plugin) : null);

/** The HTML of a view. Checked again here: a `the_content` filter can return blocks of its own. */
export function renderPluginView(plugin: unknown, value: unknown): string {
  const view = parsePluginView(value);
  const p = view && printer(plugin);
  if (!view || !p) return '';
  return `<link rel="stylesheet" href="${PARTS_CSS}"><div class="mv mv-${view.type}">${p.view(view)}</div><script src="${PARTS_JS}" defer></script>`;
}

/** What the side drawer shows for a cart view: the number of items and the inside of the drawer. */
export function renderCartDrawer(plugin: unknown, value: unknown): { count: number; html: string } | null {
  const view = parsePluginView(value);
  const p = printer(plugin);
  return view?.type === 'cart' && p ? { count: view.count, html: p.drawer(view) } : null;
}
