/**
 * @module services/plugins/plugin-forms.ts
 * @description Forms on plugin pages. A plugin never writes form HTML (the sanitiser removes it): it
 * describes the fields, and Mayo renders a form that posts to the plugin's own REST routes.
 */

import { z } from 'zod';
import { escapeHtml } from '../content/tiptap-html.js';
import { isRazorpayCheckoutHost } from '../payments/razorpay.js';
import { isPluginRouteTarget } from './plugin-routes-registry.js';
import { renderPluginView } from './plugin-views.js';

const name = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,31}$/);
const text = z.string().max(200);

const FieldSchema = z.object({
  name,
  label: text.optional(),
  type: z.enum(['text', 'email', 'number', 'textarea', 'select', 'checkbox', 'hidden']).default('text'),
  required: z.boolean().optional(),
  value: z.union([z.string().max(2000), z.number()]).optional(),
  options: z.array(text).max(100).optional(),
});

const FormSchema = z.object({
  /** A route of this plugin, e.g. "/buy" -> POST /api/v1/<slug>/buy. Only letters, numbers, - and _. */
  action: z.string().regex(/^(\/[a-zA-Z0-9_-]+)+$/).max(200),
  submit: text.default('Send'),
  fields: z.array(FieldSchema).max(30).default([]),
});

export type PluginForm = z.infer<typeof FormSchema>;

/** The valid forms among what a page handler returned (at most 5); anything else is left out. */
export function parsePluginForms(value: unknown): PluginForm[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 5).flatMap((form) => {
    const parsed = FormSchema.safeParse(form);
    return parsed.success ? [parsed.data] : [];
  });
}

function fieldHtml(field: PluginForm['fields'][number]): string {
  const value = field.value === undefined ? '' : escapeHtml(String(field.value));
  const required = field.required ? ' required' : '';
  if (field.type === 'hidden') return `<input type="hidden" name="${field.name}" value="${value}" />`;
  const label = escapeHtml(field.label ?? field.name);
  if (field.type === 'checkbox') return `<label><input type="checkbox" name="${field.name}" value="${value || 'on'}"${required} /> ${label}</label>`;
  let control: string;
  if (field.type === 'textarea') control = `<textarea name="${field.name}" rows="4"${required}>${value}</textarea>`;
  else if (field.type === 'select') {
    const options = (field.options ?? []).map((o) => `<option value="${escapeHtml(o)}"${escapeHtml(o) === value ? ' selected' : ''}>${escapeHtml(o)}</option>`);
    control = `<select name="${field.name}"${required}>${options.join('')}</select>`;
  } else control = `<input type="${field.type}" name="${field.name}" value="${value}"${required} />`;
  return `<label>${label} ${control}</label>`;
}

/**
 * The HTML of a `pluginForm` block. Re-checked here, so a block is safe wherever it came from: a `the_content`
 * filter can return blocks too, so the form must post to an active plugin's own routes, never a core API.
 */
export function renderPluginForm(attrs: unknown): string {
  const { plugin, form, view } = (attrs ?? {}) as { plugin?: unknown; form?: unknown; view?: unknown };
  if (view !== undefined) return renderPluginView(plugin, view);
  const parsed = FormSchema.safeParse(form);
  if (!parsed.success || typeof plugin !== 'string' || !/^[a-z0-9-]+$/.test(plugin) || !isPluginRouteTarget(plugin)) return '';
  const { action, fields, submit } = parsed.data;
  return (
    `<form class="mayo-form" method="post" action="/api/v1/${plugin}${action}">` +
    fields.map((f) => (f.type === 'hidden' ? fieldHtml(f) : `<p>${fieldHtml(f)}</p>`)).join('') +
    `<p><button type="submit">${escapeHtml(submit)}</button></p></form>`
  );
}

/**
 * Where a plugin route may send the browser: a page of this site, or a payment gateway's checkout.
 * `started`: the exact addresses `ctx.payments.checkout` gave this plugin, for gateways that are plugins themselves.
 */
export function redirectTarget(url: unknown, checkoutHost: string, started?: ReadonlySet<string>): { kind: 'local' | 'checkout'; url: string } | null {
  if (typeof url !== 'string' || url.length > 2000 || /[\s\\]/.test(url)) return null;
  if (/^\/(?!\/)/.test(url)) return { kind: 'local', url };
  try {
    const parsed = new URL(url);
    const host = parsed.hostname;
    const allowed = host === 'checkout.stripe.com' || isRazorpayCheckoutHost(host) || (Boolean(checkoutHost) && host === checkoutHost.toLowerCase()) || started?.has(url);
    return parsed.protocol === 'https:' && allowed ? { kind: 'checkout', url: parsed.href } : null;
  } catch {
    return null;
  }
}
