/**
 * @module services/plugins/plugin-admin-pages.ts
 * @description Declarative admin menus and pages for plugins (Plugin Platform v2, P1-3).
 *
 * Plugin code never runs in the admin browser: a plugin describes its pages in plugin.json and the
 * admin renders them with Mayo's own components. Data comes only from the plugin's own REST routes
 * (`rest:/path` → `/api/v1/<slug>/path`), which enforce their own `auth` option on the server.
 */

import { z } from 'zod';
import { pluginModelSlug } from './plugin-models.js';

/** Who may see a menu item or page: 'user' (any signed-in user) or one permission name. */
const CAPABILITY = /^(?:user|[a-z0-9_-]+(?::[a-z0-9_./-]+)+)$/i;
const Capability = z.string().regex(CAPABILITY, 'Use "user" or a permission such as "settings:manage".').max(100);

/** A path on the plugin's own API. `:id` is allowed (filled from the row in table actions). */
const REST_PATH = /^rest:\/(?:(?:[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*|:id)(?:\/(?:[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*|:id))*\/?)?$/;
const RestPath = z
  .string()
  .max(200)
  .regex(REST_PATH, 'Use "rest:/path" on the plugin\'s own API.')
  .refine((p) => !p.split('/').some((seg) => seg === '.' || seg === '..'), 'Dot segments are not allowed.');

const Id = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,47}$/);
const Label = z.string().trim().min(1).max(80);
const Text = z.string().max(5000);
const Key = z.string().regex(/^[A-Za-z_][A-Za-z0-9_.]{0,63}$/);

const MarkdownComponent = z.object({ type: z.literal('markdown'), text: Text });
const NoticeComponent = z.object({
  type: z.literal('notice'),
  tone: z.enum(['info', 'success', 'warning', 'error']).optional().default('info'),
  text: z.string().min(1).max(1000),
});
const StatsComponent = z.object({ type: z.literal('stats'), title: Label.optional(), source: RestPath });

const TableColumn = z.union([Key, z.object({ key: Key, label: Label })]);
const RowAction = z.object({
  label: Label,
  method: z.enum(['post', 'put', 'patch', 'delete']),
  path: RestPath,
  /** Ask before running (Mayo's own dialog). */
  confirm: z.string().max(300).optional(),
  tone: z.enum(['default', 'danger']).optional().default('default'),
});
const TableComponent = z.object({
  type: z.literal('table'),
  title: Label.optional(),
  source: RestPath,
  columns: z
    .array(TableColumn)
    .min(1)
    .max(12)
    .refine(
      (cols) => new Set(cols.map((c) => (typeof c === 'string' ? c : c.key))).size === cols.length,
      'Table column keys must be unique.'
    ),
  /** Row field used for `:id` in row action paths. */
  rowKey: Key.optional().default('id'),
  rowActions: z.array(RowAction).max(6).optional().default([]),
  emptyText: z.string().max(200).optional(),
  search: z.boolean().optional(),
  pageSize: z.number().int().min(1).max(100).optional(),
});

const FormField = z
  .object({
    key: Key,
    label: Label,
    type: z.enum(['text', 'textarea', 'number', 'boolean', 'select', 'email', 'url', 'date']),
    options: z.array(z.string().max(100)).max(100).optional(),
    required: z.boolean().optional(),
    help: z.string().max(300).optional(),
  })
  .refine((f) => f.type !== 'select' || (f.options?.length ?? 0) > 0, 'Select fields need options.')
  .refine((f) => f.type === 'select' || !f.options?.length, 'Only select fields have options.')
  .refine((f) => new Set(f.options ?? []).size === (f.options ?? []).length, 'Field options must be unique.');
const FormComponent = z.object({
  type: z.literal('form'),
  title: Label.optional(),
  /** Optional GET that returns the starting values (an object). */
  source: RestPath.optional(),
  fields: z
    .array(FormField)
    .min(1)
    .max(50)
    .refine((f) => new Set(f.map((x) => x.key)).size === f.length, 'Form field keys must be unique.'),
  submit: z.object({
    label: Label.optional().default('Save'),
    method: z.enum(['post', 'put', 'patch']).optional().default('post'),
    path: RestPath,
  }),
});

/** A link that downloads what a GET route answers with `res.file(name, text)`. */
const DownloadComponent = z.object({ type: z.literal('download'), title: Label.optional(), label: Label, path: RestPath, help: z.string().max(300).optional() });

const ChartComponent = z.object({
  type: z.literal('chart'),
  title: Label.optional(),
  source: RestPath,
  kind: z.enum(['bar', 'line']),
  labelKey: Key.optional().default('label'),
  valueKey: Key.optional().default('value'),
});

const DetailField = z.object({ key: Key, label: Label });
const DetailComponent = z.object({
  type: z.literal('detail'),
  title: Label.optional(),
  source: RestPath,
  fields: z
    .array(DetailField)
    .min(1)
    .max(50)
    .refine((f) => new Set(f.map((x) => x.key)).size === f.length, 'Detail field keys must be unique.')
    .optional(),
  actions: z.array(RowAction).max(6).optional().default([]),
});

const LeafComponentSchema = z.discriminatedUnion('type', [
  DownloadComponent,
  MarkdownComponent,
  NoticeComponent,
  StatsComponent,
  TableComponent,
  FormComponent,
  ChartComponent,
  DetailComponent,
]);

const TabItemSchema = z.object({
  id: Id,
  label: Label,
  components: z.array(LeafComponentSchema).min(1).max(10),
});

const TabsComponent = z.object({
  type: z.literal('tabs'),
  tabs: z
    .array(TabItemSchema)
    .min(1)
    .max(6)
    .refine((tabs) => new Set(tabs.map((t) => t.id)).size === tabs.length, 'Tab ids must be unique.'),
});

export const AdminComponentSchema = z.discriminatedUnion('type', [
  DownloadComponent,
  MarkdownComponent,
  NoticeComponent,
  StatsComponent,
  TableComponent,
  FormComponent,
  ChartComponent,
  DetailComponent,
  TabsComponent,
]);

const AdminPageSchema = z.object({
  title: Label,
  /** Defaults to the menu item's capability. */
  capability: Capability.optional(),
  components: z.array(AdminComponentSchema).min(1).max(20),
});

/** A child opens a declarative page, or (`model`) the list/create/edit screen of one of the plugin's models. */
const MenuChildSchema = z
  .object({
    id: Id,
    label: Label,
    page: Id.optional(),
    model: z.string().regex(/^[a-z][a-z0-9_]{0,23}$/).optional(),
    /** One of the plugin's own taxonomies (plugin.json content.taxonomies): its terms screen. */
    taxonomy: z.string().regex(/^[a-z][a-z0-9_-]{1,31}$/).optional(),
    capability: Capability.optional(),
  })
  .refine((c) => [c.page, c.model, c.taxonomy].filter((v) => v !== undefined).length === 1, 'A menu child needs one of "page", "model" or "taxonomy".');
const MenuItemSchema = z.object({
  id: Id,
  label: Label,
  /** An icon name from Mayo's icon set (same as post types); unknown names get the default icon. */
  icon: z.string().max(40).optional(),
  /** Lower comes first among plugin menus. */
  position: z.number().int().min(0).max(1000).optional().default(100),
  /** Default 'settings:manage' (site managers). */
  capability: Capability.optional().default('settings:manage'),
  page: Id.optional(),
  children: z.array(MenuChildSchema).max(20).optional().default([]),
});

export const PluginAdminSchema = z
  .object({
    menu: z.array(MenuItemSchema).max(5).optional().default([]),
    pages: z.record(Id, AdminPageSchema).optional().default({}),
  })
  .superRefine((admin, ctx) => {
    const pageIds = new Set(Object.keys(admin.pages));
    if (pageIds.size > 30) ctx.addIssue({ code: 'custom', path: ['pages'], message: 'At most 30 pages.' });
    // Menu and child ids key the admin navigation; duplicates render as one
    // entry shadowing the other.
    const menuIds = admin.menu.map((m) => m.id);
    if (new Set(menuIds).size !== menuIds.length) {
      ctx.addIssue({ code: 'custom', path: ['menu'], message: 'Menu ids must be unique.' });
    }
    for (const [i, item] of admin.menu.entries()) {
      const childIds = item.children.map((c) => c.id);
      if (new Set(childIds).size !== childIds.length) {
        ctx.addIssue({ code: 'custom', path: ['menu', i, 'children'], message: 'Menu child ids must be unique.' });
      }
    }
    for (const [i, item] of admin.menu.entries()) {
      if (!item.page && item.children.length === 0) {
        ctx.addIssue({ code: 'custom', path: ['menu', i], message: 'A menu item needs a page or children.' });
      }
      for (const ref of [item.page, ...item.children.flatMap((c) => (c.page ? [c.page] : []))]) {
        if (ref && !pageIds.has(ref)) {
          ctx.addIssue({ code: 'custom', path: ['menu', i], message: `Unknown page "${ref}".` });
        }
      }
    }
  });

export type PluginAdmin = z.infer<typeof PluginAdminSchema>;
export type AdminComponent = z.infer<typeof AdminComponentSchema>;

export interface AdminViewer {
  roleId: string;
  permissions: string[];
}

function allowed(viewer: AdminViewer, capability: string): boolean {
  if (capability === 'user') return true;
  return viewer.roleId === 'super-admin' || viewer.permissions.includes(capability);
}

export interface VisiblePluginMenu {
  slug: string;
  id: string;
  label: string;
  icon: string | null;
  position: number;
  /** `path`: the admin URL the entry opens. */
  items: Array<{ id: string; label: string; path: string }>;
}

export interface VisiblePluginAdmin {
  menus: VisiblePluginMenu[];
  /** Pages the viewer may open, keyed `<slug>/<pageId>`. */
  pages: Record<string, { slug: string; id: string; title: string; components: AdminComponent[] }>;
}

/**
 * Menus and pages of active plugins that this viewer may see. A page is visible only if its own
 * capability (or the capability of the menu entry that links to it) allows the viewer.
 */
export function visiblePluginAdmin(
  plugins: Array<{ slug: string; admin: PluginAdmin | undefined }>,
  viewer: AdminViewer
): VisiblePluginAdmin {
  const out: VisiblePluginAdmin = { menus: [], pages: {} };
  for (const { slug, admin } of plugins) {
    if (!admin) continue;
    for (const item of admin.menu) {
      const entries: Array<{ id: string; label: string; page?: string; model?: string; taxonomy?: string; capability: string }> = item.page
        ? [{ id: item.id, label: item.label, page: item.page, capability: item.capability }]
        : [];
      for (const child of item.children) entries.push({ ...child, capability: child.capability ?? item.capability });
      const items: VisiblePluginMenu['items'] = [];
      for (const entry of entries) {
        if (entry.taxonomy) {
          if (allowed(viewer, entry.capability)) items.push({ id: entry.id, label: entry.label, path: `/admin/taxonomies/${entry.taxonomy}` });
          continue;
        }
        if (entry.model) {
          // The records screen itself checks model:<slug>:read; the menu capability only hides the link.
          if (allowed(viewer, entry.capability)) items.push({ id: entry.id, label: entry.label, path: `/admin/data/${pluginModelSlug(slug, entry.model)}` });
          continue;
        }
        if (!entry.page) continue;
        const page = admin.pages[entry.page];
        if (!page) continue;
        if (!allowed(viewer, entry.capability) || !allowed(viewer, page.capability ?? entry.capability)) continue;
        items.push({ id: entry.id, label: entry.label, path: `/admin/p/${slug}/${entry.page}` });
        out.pages[`${slug}/${entry.page}`] = { slug, id: entry.page, title: page.title, components: page.components };
      }
      if (items.length > 0) {
        out.menus.push({ slug, id: item.id, label: item.label, icon: item.icon ?? null, position: item.position, items });
      }
    }
  }
  out.menus.sort((a, b) => a.position - b.position || a.label.localeCompare(b.label));
  return out;
}
