/**
 * @module plugin-api.ts
 * @description Public TypeScript types for Mayo plugin authors (`import type … from 'mayocms/plugin'`).
 * They describe the sandboxed `ctx` built in services/shared/plugin-runner.cjs; keep both in sync
 * (and docs/extension-api.md). Types only: nothing here runs in the plugin process.
 *
 * Usage in a CommonJS plugin:
 *   // @ts-check
 *   /** @type {import('mayocms/plugin').MayoPlugin} *\/
 *   module.exports = { register(ctx) { … } };
 */

import type { PluginViewInput } from './services/plugins/plugin-views.js';

/** Payloads of the actions Mayo fires (see docs/extension-api.md §1.5). */
export interface MayoActionPayloads {
  init: { version: string };
  rest_api_init: { namespaces: string[] };
  save_post: { postId: string; postTypeSlug: string; title?: string; status: string; isNew: boolean; actorId?: string | null; source?: string };
  /** Model Builder records, any model: ids only. */
  record_created: { model: string; id: string; ownerId: string | null };
  record_updated: { model: string; id: string; ownerId: string | null };
  record_deleted: { model: string; id: string; ownerId: string | null };
  transition_post_status: { postId: string; postTypeSlug: string; oldStatus: string | null; newStatus: string; actorId?: string | null; source?: string };
  deleted_post: { postId: string; postTypeSlug: string };
  user_register: { userId: string; username: string; email: string; roleId: string };
  wp_login: { userId: string; username: string; ipAddress: string };
  wp_logout: { userId: string | null };
  add_attachment: { mediaId: string; fileName: string; mimeType: string; uploadedBy: string };
  switch_theme: { slug: string; name: string };
  pre_get_posts: { path: string; isSearch: boolean };
  /** A person saw a public HTML page (cache hits too; bots skipped). No IP, cookie or query string. */
  page_view: { path: string; referrerHost: string | null; country: string | null };
  plugins_loaded: Record<string, never>;
  /** Awaited: the post still exists while your handler runs. */
  before_delete_post: { postId: string; postTypeSlug: string };
  created_term: { termId: string; taxonomy: string; slug: string; name?: string; parentId?: string | null };
  delete_term: { termId: string; taxonomy: string; slug: string; name?: string; parentId?: string | null };
  /** Never the commenter's email. */
  comment_post: { commentId: string; postId: string; status: string; authorName: string; userId: string | null; parentId: string | null; content: string };
  transition_comment_status: { commentId: string; postId: string; oldStatus: string; newStatus: string };
  delete_comment: { commentId: string; postId: string };
  /** A moderator edited the words/name; never the commenter's email. */
  edit_comment: { commentId: string; postId: string; status: string; authorName: string; content: string };
  profile_update: { userId: string; username: string; displayName: string; roleId: string; status: string };
  set_user_role: { userId: string; oldRole: string; newRole: string };
  delete_user: { userId: string; roleId: string };
  /** Awaited: an admin erased this person; delete what your plugin holds about them. The approval screen says the email is shared. */
  privacy_erase: { email: string; userId: string | null };
  /** A visitor answered the cookie-consent form; the choice only, never who they are. */
  consent_changed: { choice: 'accepted' | 'declined' | 'reset' | 'custom' };
  password_reset: { userId: string };
  /** Never the password. */
  wp_login_failed: { reason: string; ip: string };
  delete_attachment: { mediaId: string };
  /** What visitors typed into a form (personal data). */
  form_submitted: { form: string; submissionId: string; fields: Record<string, unknown> };
  /** Setting keys only, never values. */
  updated_option: { keys: string[] };
  job_failed: { jobId: string; type: string; attempts: number; dead: boolean; error: string };
  wp_mail_failed: { subject: string; error: string };
  activated_plugin: { slug: string; isBuiltin: boolean };
  deactivated_plugin: { slug: string; isBuiltin: boolean };
  /** Payment hooks reach only the plugin that created the order, at least once (§1.18). */
  payment_succeeded: { orderId: string; reference: string | null; kind: string; currency: string; amountTotal: number; userId: string | null; metadata: Record<string, unknown> };
  payment_failed: { orderId: string; reference: string | null; reason: 'failed' | 'expired'; userId: string | null };
  payment_refunded: { orderId: string; reference: string | null; refundedAmount: number; amountTotal: number; currency: string };
  subscription_renewed: { orderId: string; reference: string | null; userId: string | null; amount: number; currency: string };
  subscription_updated: { orderId: string; reference: string | null; userId: string | null; status: string; cancelAtPeriodEnd: boolean };
  subscription_canceled: { orderId: string; reference: string | null; userId: string | null; status: string; cancelAtPeriodEnd: boolean };
  subscription_payment_failed: { orderId: string; reference: string | null; userId: string | null };
}

/** One link of a navigation menu (filter `wp_nav_menu_items`). */
export interface MayoMenuItem {
  label: string;
  href: string;
  children?: MayoMenuItem[];
}

/** Filters Mayo applies; each receives and returns a string (see docs/extension-api.md §1.6). */
export type MayoFilterName = 'the_title' | 'the_content' | 'the_excerpt' | 'wp_head' | 'wp_footer' | 'email_html' | 'pre_comment_approved' | 'comment_text';

/** Permissions a plugin can declare in plugin.json (the admin approves them on activation). */
export type MayoPermission =
  | `hooks:${string}`
  | 'posts:read'
  | 'posts:read:all'
  | 'posts:write'
  /** Reserved: `terms:*` and `users:read` can be requested, but no `ctx` member uses them yet. */
  | 'terms:read'
  | 'terms:write'
  | 'users:read'
  | 'options:own'
  | `options:read:${string}`
  | 'storage'
  | 'models:own'
  | 'users:roles:own'
  | 'rest:register'
  | `http:fetch:${string}`
  | `services:${string}`
  | 'admin:page'
  | 'site:render'
  | 'site:data'
  | 'shortcodes'
  | 'site:pages'
  | 'site:session'
  | 'schedules'
  | 'mail:send'
  | 'admin:notices'
  | 'cli:commands'
  | 'members:read'
  | 'members:grant'
  | 'payments:checkout'
  | 'payments:refund'
  | 'payments:gateway'
  | 'files:private'
  | 'secrets:read'
  | 'content:types'
  | 'routes:action';

export interface MayoPageContext {
  path: string;
  /** Values of `:name` segments (lowercase). */
  params: Record<string, string>;
  query: Record<string, string>;
  /** The signed-in visitor, or null. */
  user: MayoRouteUser | null;
  /** A stable id for this browser (permission `site:session`), else null. Not proof of who it is. */
  visitor: string | null;
  /** True on `/cart` when Mayo only wants the cart for the side drawer: the visitor is on another page. */
  drawer?: true;
}

/** `{ title, html, status? }` (status 404 shows a not-found page) or `{ redirect: '/same-site/path' }`. */
/** `sections` are shown after `html`, `after` below the forms: each an image from the site's own uploads and/or more HTML. */
export interface MayoPageSection {
  image?: { src: string; alt?: string };
  html?: string;
}
/** A finished page Mayo prints in the look of the theme, from plain data (docs/extension-api.md §1.14). */
export type MayoPageView = PluginViewInput;
/**
 * Plain SEO fields for a plugin page (docs/extension-api.md §1.14): Mayo checks them and
 * builds the head tags and JSON-LD itself. Raw structured-data text is never accepted.
 */
export interface MayoPageSeo {
  title?: string;
  description?: string;
  /** `/uploads/…` on this site, or an https address. */
  image?: string;
  /** Same-site path, e.g. '/shop/mug'. Off-site canonicals are dropped. */
  canonical?: string;
  product?: {
    name?: string;
    description?: string;
    image?: string;
    sku?: string;
    brand?: string;
    /** The price a visitor sees: a number or plain decimal string, never negative. */
    price: number | string;
    /** ISO 4217 code, e.g. 'INR'. */
    currency: string;
    availability: 'in_stock' | 'out_of_stock' | 'preorder';
    ratingValue?: number;
    reviewCount?: number;
  };
  breadcrumbs?: Array<{ name: string; path: string }>;
}
/** One address a plugin adds to the sitemap (filter `sitemap_urls`, permission `hooks:sitemap_urls`). */
export interface MayoSitemapUrl {
  /** Same-site path, e.g. '/shop/mug'. */
  path: string;
  /** ISO date/time the page last changed. */
  lastmod?: string;
  /** `/uploads/…` on this site, or an https address. */
  image?: string;
}
export type MayoPageResult =
  | { title: string; html: string; view?: MayoPageView; sections?: MayoPageSection[]; after?: MayoPageSection[]; seo?: MayoPageSeo; status?: 200 | 404 }
  | { title: string; view: MayoPageView; html?: string; after?: MayoPageSection[]; seo?: MayoPageSeo; status?: 200 | 404 }
  | { redirect: string };

export interface MayoCheckoutInput {
  /** Your own id (cart, course, plan); returned in payment hooks. */
  reference?: string;
  kind?: 'payment' | 'subscription';
  /** Built-in gateway for this payment; must be configured (see `payments.listProviders`). Default: the site's PAYMENTS_PROVIDER. */
  provider?: 'stripe' | 'razorpay';
  /** ISO 4217, lower case; must be enabled in PAYMENTS_CURRENCIES. */
  currency: string;
  /** `amount` is the unit price in the currency's smallest unit (cents). */
  items: Array<{ name: string; description?: string; amount: number; quantity?: number }>;
  /** Required for subscriptions. */
  recurring?: { interval: 'day' | 'week' | 'month' | 'year' };
  userId?: string;
  customerEmail?: string;
  /** Paths on this site, e.g. '/thanks'. */
  successPath: string;
  cancelPath: string;
  metadata?: Record<string, string>;
}

export interface MayoGatewayInfo {
  /** Lowercase letters, digits, "-", "_" (up to 40). */
  id: string;
  /** Shown to the site owner (1-60 characters). */
  name: string;
  /** ISO 4217, lower case, e.g. ['usd', 'eur']. */
  currencies: string[];
}

export interface MayoGatewayHandlers {
  /** Start a hosted checkout at your provider; send the visitor to `url`. */
  checkout(input: unknown): { url: string; sessionId?: string } | Promise<{ url: string; sessionId?: string }>;
  refund?(input: unknown): unknown;
  webhook?(input: unknown): unknown;
}

export interface MayoOrder {
  id: string;
  reference: string | null;
  status: 'pending' | 'paid' | 'failed' | 'expired' | 'flagged' | 'refunded' | 'partially_refunded';
  kind: 'payment' | 'subscription';
  livemode: boolean;
  currency: string;
  amountTotal: number;
  refundedAmount: number;
  items: Array<{ name: string; amount: number; quantity: number }>;
  metadata: Record<string, string>;
  userId: string | null;
  subscriptionStatus: string | null;
  /** Cancelled, but still running until the paid period ends. */
  cancelAtPeriodEnd: boolean;
  createdAt: string;
  paidAt: string | null;
}

export interface MayoShortcodeContext {
  name: string;
  /** Attribute values as strings; a bare attribute (`[x flag]`) is "true". */
  attrs: Record<string, string>;
  /** Basic fields of the post being shown (never its body), or null. */
  post: { id: string; slug: string; title: string; type: string } | null;
}

export type MayoModelRecord = Record<string, unknown> & { id: string; created_at: string; updated_at: string };

/** `where`: `{ field: value }` (equals) or `{ 'field.op': value }`, op: eq ne gt gte lt lte like. `sort`: `field` or `-field`. */
export interface MayoModelQuery {
  page?: number;
  limit?: number;
  search?: string;
  sort?: string;
  where?: Record<string, string | number | boolean>;
}

/** Public-site places a plugin can render into with `ctx.site.render` (see docs/extension-api.md §1.7). */
export type MayoSiteSlot = 'head' | 'body:start' | 'body:end' | 'post:after-content';

/** What a slot handler is told about the page. `post` is set on single posts/pages (never the body). */
export interface MayoSlotContext {
  slot: MayoSiteSlot;
  path: string;
  /** Absolute public URL of the page (SITE_URL + path). */
  url: string;
  /** The visitor's cookie choice from Mayo's consent form (`POST /api/v1/consent`); null until they choose. */
  consent: 'accepted' | 'declined' | null;
  post?: { id: string; type: string; slug: string; title: string };
}

/**
 * Answer of a `body:start` / `body:end` slot handler that asks Mayo for a cookie banner: Mayo builds the
 * form itself (escaped text, posts to `/api/v1/consent`) and shows it only while `consent` is null.
 */
export interface MayoConsentBanner {
  consentBanner: {
    text?: string;
    acceptLabel?: string;
    declineLabel?: string;
    policyUrl?: string;
    policyLabel?: string;
    /** After a choice: a small "change my choice" button with this label (leave out for none). */
    settingsLabel?: string;
  };
}

export interface PluginSettingField {
  key: string;
  label: string;
  type: 'text' | 'textarea' | 'number' | 'boolean' | 'select' | 'password';
  options?: string[];
  default?: string | number | boolean;
  /** Number fields only: smallest / largest value the settings page accepts. */
  min?: number;
  max?: number;
  /** Text, textarea and password fields only: longest accepted value (1-20000). */
  maxLength?: number;
}

/** Restricted JSON Schema subset for declared plugin routes (no $ref). */
export interface MayoPluginJsonSchema {
  type?: 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean' | 'null';
  description?: string;
  format?: string;
  properties?: Record<string, MayoPluginJsonSchema>;
  required?: string[];
  items?: MayoPluginJsonSchema;
  enum?: Array<string | number | boolean | null>;
  additionalProperties?: boolean | MayoPluginJsonSchema;
}

/** One REST route a plugin declares in plugin.json `api.routes` (published in the OpenAPI description). */
export interface MayoPluginApiRoute {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Under /api/v1/<slug>, e.g. '/items/:id'. */
  path: string;
  summary: string;
  description?: string;
  /** 'public' (anyone) or 'signed-in' (default). */
  access?: 'public' | 'signed-in';
  /** Permission the caller needs, e.g. 'shop:write'; implies signed-in. */
  permission?: string;
  status?: 200 | 201 | 204;
  query?: Array<{ name: string; required?: boolean; type?: 'string' | 'number' | 'integer' | 'boolean'; description?: string }>;
  request?: MayoPluginJsonSchema;
  response?: MayoPluginJsonSchema;
}

/** plugin.json */
export interface MayoPluginManifest {
  /** 2 for Plugin Platform v2 manifests; optional (every v2 field is optional). */
  manifestVersion?: 1 | 2;
  slug: string;
  name: string;
  version: string;
  /** Which Mayo versions this works on, e.g. ">=0.1.0 <2". Checked on install and activation. */
  mayo?: string;
  /** Plugins this one needs: checked on activation; they start first. */
  requires?: Array<{ slug: string; version?: string }>;
  /** What deleting the plugin does with the data it owns (default "ask"). */
  uninstall?: 'ask' | 'keep' | 'drop';
  /** Declarative data-migration steps, run once in order via the `migrate` export; `destructive` steps need the admin's confirm. */
  migrations?: Array<{ id: string; description?: string; destructive?: boolean }>;
  description?: string;
  author?: string;
  /** SPDX-style licence name (e.g. "MIT"); checked by `mayo plugin:certify`. */
  license?: string;
  /** Plugin home page (http(s) URL); checked by `mayo plugin:certify`. */
  homepage?: string;
  /** Source repository (http(s) URL); checked by `mayo plugin:certify`. */
  repository?: string;
  /** Third-party plugins: a .cjs or .js file. */
  entry?: string;
  /** Built-in plugins only: active without approval. */
  defaultActive?: boolean;
  /** Built-in plugins only: REST prefix, admin path and label. */
  apiPrefix?: string;
  adminPath?: string;
  adminLabel?: string;
  permissions?: MayoPermission[];
  /** Declarative settings rendered in Admin -> Plugins -> Settings (requires `admin:page`). */
  settings?: PluginSettingField[];
  /** Hooks this plugin fires for others, without the slug prefix (full name `<slug>/<name>`). */
  provides?: { actions?: MayoProvidedHook[]; filters?: MayoProvidedHook[]; services?: Array<{ name: string; description: string }> };
  /** Admin menus and pages that Mayo renders from this description (see extension-api.md §1.9). */
  admin?: MayoPluginAdmin;
  /** The plugin's own tables in the Model Builder format; slugs are short names (table `<plugin>_<name>`). Needs `models:own`. */
  models?: Array<Record<string, unknown>>;
  /** Permissions `<slug>:<name>` for the roles editor; `roles` get them when first created. */
  capabilities?: Array<{ name: string; description: string; roles?: string[] }>;
  /** Roles (id `<slug>-<name>`) holding only this plugin's capabilities and the subscriber's. */
  roles?: Array<{ name: string; label: string; description?: string; capabilities?: string[] }>;
  /** Post-editor blocks: a settings form that inserts one of this plugin's shortcodes. */
  blocks?: Array<{
    name: string;
    label: string;
    description?: string;
    shortcode: string;
    fields?: Array<{ key: string; label: string; type?: 'text' | 'number' | 'select' | 'boolean'; options?: string[]; default?: string; required?: boolean }>;
  }>;
  /** CSS in assets/, served at /plugin-assets/<slug>/ (never JavaScript). */
  assets?: { styles?: string[] };
  /** Post types (with fields) and taxonomies; needs `content:types`. */
  content?: {
    postTypes?: Array<Record<string, unknown>>;
    taxonomies?: Array<{ slug: string; name: string; hierarchical?: boolean }>;
  };
  /** Secrets the plugin keeps: listed on the consent screen; read with `secrets:read`. */
  secrets?: Array<{ name: string; label: string; description?: string; hosts?: string[] }>;
  /** One-off background jobs this plugin may queue with `ctx.schedules.at`; needs `schedules`. */
  jobs?: Array<{ name: string; description?: string }>;
  /** Dashboard cards Mayo renders from this description (no plugin code in the admin). */
  dashboardWidgets?: Array<{ id: string; title: string; description?: string; permission?: string }>;
  /** REST routes it mounts under /api/v1/<slug>; needs `rest:register`. Published while active. */
  api?: { routes: MayoPluginApiRoute[] };
}

/** 'user' (any signed-in user) or a permission such as 'settings:manage'. */
export type MayoCapability = 'user' | (string & {});
/** A path on the plugin's own API, e.g. 'rest:/orders' or 'rest:/orders/:id/refund'. */
export type MayoRestPath = `rest:/${string}`;

export type MayoAdminLeafComponent =
  | { type: 'markdown'; text: string }
  | { type: 'notice'; tone?: 'info' | 'success' | 'warning' | 'error'; text: string }
  | { type: 'stats'; title?: string; source: MayoRestPath }
  | {
      type: 'table';
      title?: string;
      source: MayoRestPath;
      columns: Array<string | { key: string; label: string }>;
      rowKey?: string;
      rowActions?: Array<{ label: string; method: 'post' | 'put' | 'patch' | 'delete'; path: MayoRestPath; confirm?: string; tone?: 'default' | 'danger' }>;
      emptyText?: string;
      search?: boolean;
      pageSize?: number;
    }
  | {
      type: 'form';
      title?: string;
      source?: MayoRestPath;
      fields: Array<{ key: string; label: string; type: 'text' | 'textarea' | 'number' | 'boolean' | 'select' | 'email' | 'url' | 'date'; options?: string[]; required?: boolean; help?: string }>;
      submit: { label?: string; method?: 'post' | 'put' | 'patch'; path: MayoRestPath };
    }
  | {
      type: 'chart';
      title?: string;
      source: MayoRestPath;
      kind: 'bar' | 'line';
      labelKey?: string;
      valueKey?: string;
    }
  | {
      type: 'detail';
      title?: string;
      source: MayoRestPath;
      fields?: Array<{ key: string; label: string }>;
      actions?: Array<{ label: string; method: 'post' | 'put' | 'patch' | 'delete'; path: MayoRestPath; confirm?: string; tone?: 'default' | 'danger' }>;
    };

export type MayoAdminComponent =
  | MayoAdminLeafComponent
  | {
      type: 'tabs';
      tabs: Array<{ id: string; label: string; components: MayoAdminLeafComponent[] }>;
    };

export interface MayoPluginAdmin {
  menu?: Array<{
    id: string;
    label: string;
    icon?: string;
    position?: number;
    capability?: MayoCapability;
    page?: string;
    children?: Array<{ id: string; label: string; page: string; capability?: MayoCapability }>;
  }>;
  pages?: Record<string, { title: string; capability?: MayoCapability; components: MayoAdminComponent[] }>;
}

/** Request seen by a plugin route handler (plain data copied from the host). */
export interface MayoRouteRequest {
  method: string;
  path: string;
  query: Record<string, unknown>;
  params: Record<string, string>;
  body: unknown;
  /** The signed-in user (no secrets), or null for a visitor. */
  user: MayoRouteUser | null;
  /** A stable id for this browser (permission `site:session`), else null. */
  visitor: string | null;
}

/** Safe copy of the signed-in user handed to plugin routes. */
export interface MayoRouteUser {
  id: string;
  username: string;
  displayName: string;
  roleId: string;
  permissions: string[];
}

/**
 * Who may call a plugin route. 'public' (default): anyone. 'user': any signed-in user.
 * A permission such as 'settings:manage' or 'posts:create': users with that permission.
 */
export interface MayoRouteOptions {
  auth?: 'public' | 'user' | (string & {});
}

/** Response helper given to a plugin route handler. */
export interface MayoRouteResponse {
  status(code: number): MayoRouteResponse;
  json(data: unknown): void;
  send(data: unknown): void;
  /** Answer with a text file to download (.csv, .txt, .json, .xml or .ics, up to 10 MB). */
  file(name: string, text: string): void;
  /** Redirect to a page of this site (or a payment provider's checkout); Mayo refuses anything else. */
  redirect(url: string): void;
}

export type MayoRouteHandler = (req: MayoRouteRequest, res: MayoRouteResponse) => void | Promise<void>;

export interface MayoRouter {
  get(path: string, handler: MayoRouteHandler, options?: MayoRouteOptions): void;
  post(path: string, handler: MayoRouteHandler, options?: MayoRouteOptions): void;
  put(path: string, handler: MayoRouteHandler, options?: MayoRouteOptions): void;
  patch(path: string, handler: MayoRouteHandler, options?: MayoRouteOptions): void;
  delete(path: string, handler: MayoRouteHandler, options?: MayoRouteOptions): void;
}

/** Options for hooks.on / filters.on. */
export interface MayoHookOptions {
  /** Lower runs first, like WordPress. Integer -1000..1000, default 10. */
  priority?: number;
}

/** A hook a plugin provides to others (plugin.json `provides.actions` / `provides.filters`). */
export type MayoProvidedHook = string | { name: string; description?: string };

export interface MayoPostSummary {
  id: string;
  title: string;
  slug: string;
  status: string;
  /** From `posts.list` only. */
  type?: string;
  excerpt?: string | null;
  publishedAt?: string | null;
}

/** The `ctx` object passed to `register(ctx)`. Every method is checked against granted permissions. */
/** What a route action receives. No cookies, headers or tokens. */
export interface MayoRouteActionRequest {
  method: string;
  path: string;
  params: Record<string, string>;
  query: Record<string, string>;
  /** Parsed form or JSON body (POST/PUT/PATCH routes), else null. */
  body: unknown;
  viewer: { isMember: boolean; roleId: string | null };
}

export type MayoRouteActionResult = { status?: number; json: unknown } | { status?: number; html: string } | { redirect: string };

export interface MayoPluginContext {
  hooks: {
    /** Needs `hooks:<action>`. Lower priority runs first (default 10, range -1000..1000). */
    on<A extends keyof MayoActionPayloads>(action: A, handler: (payload: MayoActionPayloads[A]) => void | Promise<void>, opts?: MayoHookOptions): void;
    /** Another plugin's action (`<plugin-slug>/<name>`); needs `hooks:<plugin-slug>/<name>`. */
    on(action: `${string}/${string}`, handler: (payload: unknown) => void | Promise<void>, opts?: MayoHookOptions): void;
    /** Remove one of your own handlers. */
    off(action: string, handler: (payload: never) => void | Promise<void>): void;
    /** Fire your own action `<your-slug>/<name>`; the name must be declared in plugin.json `provides.actions`. */
    emit(action: `${string}/${string}`, payload?: unknown): Promise<void>;
  };
  filters: {
    /** Needs `hooks:<name>`. Return the (possibly changed) value; HTML results are sanitised. Lower priority runs first. */
    on(name: Exclude<MayoFilterName, 'the_content'>, handler: (value: string, context?: unknown) => string | Promise<string>, opts?: MayoHookOptions): void;
    /**
     * Needs `hooks:the_content`. The value is the editor blocks (an array) on the public site and in
     * `/api/v1/content`, and an HTML string in `/wp-json`. Return the same kind you received.
     */
    on(name: 'the_content', handler: (value: string | unknown[], context?: unknown) => string | unknown[] | Promise<string | unknown[]>, opts?: MayoHookOptions): void;
    /** Needs `hooks:wp_nav_menu_items`. The menu links (context `{ location }`); the result is checked (safe hrefs, one submenu level, max 50). */
    on(name: 'wp_nav_menu_items', handler: (value: MayoMenuItem[], context?: unknown) => MayoMenuItem[] | Promise<MayoMenuItem[]>, opts?: MayoHookOptions): void;
    /** Needs `hooks:privacy_export_data`. Add what your plugin holds about the person being exported (context `{ email, userId }`); return the object with your key added. */
    on(name: 'privacy_export_data', handler: (value: Record<string, unknown>, context?: { email: string; userId: string | null }) => Record<string, unknown> | Promise<Record<string, unknown>>, opts?: MayoHookOptions): void;
    /** Needs `hooks:sitemap_urls`. Add your pages (e.g. products) to the sitemap; same-site paths only, checked and capped. */
    on(name: 'sitemap_urls', handler: (value: MayoSitemapUrl[], context?: unknown) => MayoSitemapUrl[] | Promise<MayoSitemapUrl[]>, opts?: MayoHookOptions): void;
    /** Another plugin's filter (`<plugin-slug>/<name>`); needs `hooks:<plugin-slug>/<name>`. */
    on(name: `${string}/${string}`, handler: (value: unknown, context?: unknown) => unknown, opts?: MayoHookOptions): void;
    /** Remove one of your own handlers. */
    off(name: string, handler: (value: never, context?: unknown) => unknown): void;
    /** Run your own filter `<your-slug>/<name>` (declared in `provides.filters`); resolves to the filtered value. */
    apply<T>(name: `${string}/${string}`, value: T, context?: unknown): Promise<T>;
  };
  site: {
    /**
     * Needs `site:render`. Return HTML for a public-site slot. It is sanitised: `head` keeps only
     * `<meta name|property content>`, other slots keep the `the_content` allowlist (no scripts).
     */
    render(
      slot: MayoSiteSlot,
      handler: (context: MayoSlotContext) => string | MayoConsentBanner | Promise<string | MayoConsentBanner>
    ): void;
    /**
     * Needs `site:data`. Read-only data for themes: a theme calls `getPluginData('<your-slug>', name, query)`
     * and gets a plain JSON copy (max 256 KB), or null when your plugin is off. `name`: [a-z][a-z0-9_-]{0,31}.
     */
    data(name: string, handler: (context: { query: Record<string, unknown> }) => unknown): void;
    /**
     * Needs `site:data`. An HTML part (e.g. a product grid) for themes: `getPluginPart('<your-slug>', name, args)`.
     * Sanitised like `the_content` (no scripts); the theme gets '' when your plugin is off.
     */
    part(name: string, handler: (context: { query: Record<string, unknown> }) => string | Promise<string>): void;
    /**
     * Needs `site:pages`. A public page such as '/cart' or '/courses/:slug', shown inside the active
     * theme's page template when no real page has that address. HTML is sanitised; never cached.
     */
    page(path: string, handler: (context: MayoPageContext) => MayoPageResult | Promise<MayoPageResult>): void;
  };
  routes: {
    /**
     * Needs `routes:action`. Registers an action Admin → Routes can use as "<plugin-slug>/<name>"
     * (name: lowercase letters, digits, "-", "_"). Runs in the sandbox with a 1 s timeout.
     * Return `{ status?, json }`, `{ status?, html }` (sanitised) or `{ redirect }` (site path or http(s) URL).
     */
    action(name: string, handler: (request: MayoRouteActionRequest) => MayoRouteActionResult | Promise<MayoRouteActionResult>): void;
  };
  /** Needs `rest:register`. */
  createRouter(): MayoRouter;
  /** Needs `rest:register`. Routes are always served under /api/v1/<plugin-slug>. */
  mountApiRouter(prefix: string, router: MayoRouter): void;
  posts: {
    /** Needs `posts:read` (published only) or `posts:read:all`. Newest first; `type` filters by post type, `limit` 1-50 (default 50). */
    list(opts?: { type?: string; limit?: number }): Promise<MayoPostSummary[]>;
    get(idOrSlug: string): Promise<MayoPostSummary | null>;
    /** Needs `posts:write`. Creates a draft. */
    create(data: { title: string }): Promise<{ id: string; title: string; status: 'draft' }>;
  };
  options: {
    /** Needs `options:own` (namespaced to this plugin). */
    get(key: string): Promise<unknown>;
    set(key: string, value: unknown): Promise<void>;
    /** Needs `options:read:<key>`. */
    readCore(key: string): Promise<unknown>;
  };
  /** Needs `users:roles:own`. Moves a user between 'subscriber' and one of this plugin's roles (short name) only. */
  users: { setRole(userId: string, role: string): Promise<{ id: string; roleId: string }> };
  members: {
    /** Needs `members:read`. True when the user holds the level and it has not expired (granted by any plugin). */
    has(userId: string, level: string): Promise<boolean>;
    /** Needs `members:read`. The user's live levels. */
    list(userId: string): Promise<MayoMemberLevel[]>;
    /** Needs `members:grant`. Gives a level (or changes its expiry); refused when another plugin granted it. */
    grant(userId: string, level: string, options?: { expiresAt?: string | null }): Promise<MayoMemberLevel>;
    /** Needs `members:grant`. Takes back a level this plugin granted; false when there was none. */
    revoke(userId: string, level: string): Promise<boolean>;
    /**
     * Needs `members:grant`. A members-only post then also needs one of `levels` (any one); `[]` removes
     * the restriction. Users who can edit posts always see it. Refused when another plugin restricted it.
     */
    restrict(postId: string, levels: string[]): Promise<string[]>;
    /** Needs `members:read`. The levels a post needs (`[]` when none). */
    restriction(postId: string): Promise<string[]>;
  };
  schedules: {
    /** Needs `schedules`. Runs while the plugin is active; runs never overlap. */
    every(name: string, every: '5m' | '15m' | '30m' | '1h' | '6h' | '12h' | '1d' | '1w', handler: (info: { name: string; scheduledAt: string }) => void | Promise<void>): void;
    /** Handles one-off jobs called `name`. A handler that throws is retried (5, 10, 20, 40 minutes; 5 tries). */
    on(name: string, handler: (job: { id: string; name: string; data: unknown; attempt: number; runAt: string }) => void | Promise<void>): void;
    /**
     * Queues one run of the `name` handler at `when` (at most a year ahead; data is JSON up to 8 KB).
     * Survives restarts and waits while the plugin is off. When plugin.json declares `jobs`,
     * only those names may be queued (`mayo plugin:types` generates their union type).
     */
    at(name: string, when: Date | string | number, data?: unknown): Promise<{ id: string; runAt: string }>;
    /** Removes a pending job of this plugin; false when there was none. */
    cancel(id: string): Promise<boolean>;
  };
  mail: {
    /**
     * Needs `mail:send`. One address; 50 per hour per plugin. Give `text`, `html` or both: `html` is
     * sanitised (no scripts, styles, images or forms; absolute http/https/mailto links only) and gets a
     * plain-text twin built from it when `text` is missing.
     */
    send(message: { to: string; subject: string; text?: string; html?: string }): Promise<{ sent: boolean; reason?: string }>;
  };
  admin: {
    /** Needs `admin:notices`. A text notice at the top of the admin (max 5 per plugin). */
    notice(id: string, notice: { text: string; tone?: 'info' | 'success' | 'warning' | 'error'; capability?: MayoCapability }): Promise<{ id: string }>;
    clearNotice(id: string): Promise<boolean>;
  };
  payments: {
    /** Needs `payments:checkout`. Starts a hosted Stripe Checkout; send the visitor to `url`. Wait for the `payment_succeeded` hook before giving anything. */
    checkout(input: MayoCheckoutInput): Promise<{ orderId: string; url: string }>;
    /** Needs `payments:checkout`. Number of one of your documents (an invoice, an order) in your own sequence `name`; the same `key` always gets the same number, so a retry loses none. */
    numberFor(name: string, key: string): Promise<number>;
    /** One of this plugin's own orders, or null. */
    getOrder(id: string): Promise<MayoOrder | null>;
    /** Needs `payments:refund`. All that is left, or `amount`. */
    refund(id: string, amount?: number): Promise<MayoOrder>;
    cancelSubscription(id: string): Promise<MayoOrder>;
    /** Needs `payments:checkout`. Gateways of running plugins, as "<plugin-slug>/<id>" keys with name, currencies and handlers. */
    /** Needs `payments:checkout`. Built-in providers that are configured on this site (never any secrets). */
    listProviders(): Promise<Array<{ name: 'stripe' | 'razorpay' | string; mode: 'test' | 'live' }>>;
    /** Needs `payments:checkout`. Currency codes checkouts may use on this site, lower case (the PAYMENTS_CURRENCIES setting). */
    listCurrencies(): Promise<string[]>;
    listGateways(): Promise<Array<{ key: string; name: string; currencies: string[]; operations: string[] }>>;
    /**
     * Needs `payments:gateway`. Makes this plugin a payment gateway, addressed as "<plugin-slug>/<id>".
     * `checkout` is required; handlers run in the plugin's process with the usual timeout.
     */
    gateway(info: MayoGatewayInfo, handlers: MayoGatewayHandlers): void;
  };
  cli: {
    /** Needs `cli:commands`. "mayo plugin:run <slug> <name> [args...]" prints what the handler returns. */
    command(name: string, handler: (input: { args: string[] }) => string | void | Promise<string | void>): void;
  };
  services: {
    /** Offer a service to other plugins; list it in `provides.services`. The admin approves each caller. */
    provide(name: string, handler: (input: { query: Record<string, unknown>; plugin: string }) => unknown): void;
    /** Needs `services:<plugin>/<name>`. Null when that plugin is off or did not answer. */
    call(service: string, query?: Record<string, unknown>): Promise<unknown>;
  };
  i18n: {
    /** The site language. */
    locale: string;
    /** Message from languages/<locale>.json (then en.json, then the key); {name} placeholders filled from vars. */
    t(key: string, vars?: Record<string, string | number>): string;
  };
  shortcodes: {
    /**
     * Needs `shortcodes`. A post paragraph that is only `[name a="1"]` is replaced by the HTML you
     * return (sanitised: no scripts or event handlers). Names are unique across plugins.
     */
    add(name: string, handler: (ctx: MayoShortcodeContext) => string | Promise<string>): void;
  };
  /** Like WordPress current_user_can: true for super-admins or when `user.permissions` has it. */
  auth: { can(user: MayoRouteUser | null, capability: string): boolean };
  /** The plugin's own models (plugin.json "models"), by short name. Needs `models:own`. */
  models: {
    list(model: string, query?: MayoModelQuery): Promise<{ items: MayoModelRecord[]; total: number; page: number; limit: number }>;
    get(model: string, idOrSlug: string): Promise<MayoModelRecord | null>;
    create(model: string, data: Record<string, unknown>): Promise<MayoModelRecord>;
    update(model: string, id: string, data: Record<string, unknown>): Promise<MayoModelRecord | null>;
    delete(model: string, id: string): Promise<boolean>;
    /**
     * Changes one number field by `delta` in one step (no lost update when two requests meet). Nothing is written
     * when the field is empty or the result would be below `options.min` (default 0): `applied` is then false.
     * Resolves to null when the record does not exist.
     */
    adjust(model: string, id: string, field: string, delta: number, options?: { min?: number }): Promise<{ applied: boolean; record: MayoModelRecord } | null>;
  };
  storage: {
    /** Needs `storage`. */
    get(key: string): Promise<unknown>;
    set(key: string, value: unknown): Promise<void>;
    /** Removes one key (frees room under the key cap); true when a value was removed. */
    delete(key: string): Promise<boolean>;
  };
  files: {
    /** Needs `files:private`. Stores a private file (base64, max 10 MB) outside /uploads; flat names only. */
    put(name: string, contentBase64: string): Promise<{ name: string; size: number }>;
    delete(name: string): Promise<boolean>;
    list(): Promise<{ name: string; size: number }[]>;
    /**
     * A signed link `/api/v1/downloads/<token>` valid for ttlSeconds (1-86400, default 900).
     * `maxUses` (1-1000) also stops the link after that many downloads.
     * Check the visitor's right to the file (purchase, licence, membership) before you hand it out.
     */
    signedUrl(name: string, options?: { ttlSeconds?: number; filename?: string; maxUses?: number }): Promise<{ url: string; expiresAt: string }>;
  };
  secrets: {
    /** Needs `secrets:read`. The plugin's own secret by name (never another plugin's), or null when it is not set. */
    get(name: string): Promise<string | null>;
  };
  http: {
    /** Needs `http:fetch:<host>`. HTTPS only; private/loopback addresses and cross-host redirects are blocked.
     * `init` allows GET (default), POST, PUT, PATCH, DELETE with a string body (max 1 MB) and safe headers.
     * Non-GET requests never follow redirects (a 3xx is returned as is). */
    fetch(url: string, init?: { method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; headers?: Record<string, string>; body?: string }): Promise<{ status: number; body: string }>;
  };
}

/** A membership level a user holds (`ctx.members`). */
export interface MayoMemberLevel {
  level: string;
  /** Slug of the plugin that granted it. */
  plugin: string;
  grantedAt: string;
  /** ISO time, or null for no expiry. */
  expiresAt: string | null;
}

/** What a plugin's entry file exports. */
export interface MayoPlugin {
  register(ctx: MayoPluginContext): void | Promise<void>;
  /** After the admin approves it or after an update (`previousVersion` is null the first time). */
  activate?(ctx: MayoPluginContext, info: { version: string; previousVersion: string | null }): void | Promise<void>;
  /**
   * One declarative migration step from plugin.json `migrations[]`, in order,
   * before `activate()` on the activation that first needs it. Each step runs
   * once (recorded by Mayo); a step that throws is not recorded and is tried
   * again on the next activation, so write steps to be safe to re-run.
   */
  migrate?(ctx: MayoPluginContext, info: { stepId: string; version: string; previousVersion: string | null }): void | Promise<void>;
  /** Before it is deactivated or deleted. */
  deactivate?(ctx: MayoPluginContext, info: Record<string, never>): void | Promise<void>;
}
