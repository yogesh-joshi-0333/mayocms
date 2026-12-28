> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Shopify admin research for Mayo (2026-12-14)

Research only; no repo files were changed. Sections are appended as finished.

## 1. Mayo admin today (code map)

Source: `packages/core/src/admin/AdminApp.tsx` (path-string router, lazy views) and `components/AdminLayout.tsx` (sidebar).

**Sidebar groups (AdminLayout.tsx ~L273-300):**
- `Dashboard` (`DashboardView`: welcome, stats, Quick Draft, Platform Status; WordPress-style)
- `Content`: one item per post type (`ContentListView` -> `PostEditorView`)
- `Data`: one item per model (`ModelRecordsView`)
- One group per plugin admin menu (e.g. the private shop plugin), rendered by `PluginPageView` (declarative table/form pages)
- `Site`: a **flat list of 22 items** (`SYSTEM_NAV_ITEMS`, L73-101): Categories, Tags, Media, Comments, Forms, Themes, Theme Builder, Customise, Menus, Redirects, Routes, Plugins, Marketplace, Webhooks, Payments, Users, Tools, Post Types & Fields, Models, AI Assistant, AI Proposals, AI Policy & Log, Settings.

**Views (`src/admin/views/`) and their Shopify counterparts:**

| Mayo view | What it is | Shopify equivalent |
|---|---|---|
| DashboardView | WP-style welcome + stats | Home (setup guide, metrics, tasks) |
| ContentListView / PostEditorView | post list + TipTap editor | Content > Blog posts, Online Store > Pages |
| ModelRecordsView / ModelsView / SchemaBuilderView | custom models + fields | Content > Metaobjects, Settings > Custom data (metafields) |
| PaymentsView | gateway orders (Stripe/Razorpay): list, filter, refund, cancel subscription | Orders (partial) + Settings > Payments |
| PluginPageView | plugin-declared tables/forms (shop plugin products, carts) | Products / Apps pages |
| MediaLibraryView | media | Content > Files |
| ThemesView, ThemeFileEditor | install/switch/ZIP upload, code edit | Online Store > Themes, "Edit code" |
| ThemeBuilderView, VisualDesignPage, CustomiseView | per-post-type visual design (Elementor-style), customiser | Theme editor (sections/blocks) |
| MenusView | menus | Content > Menus (was Online Store > Navigation) |
| RedirectsView | URL redirects | Content > Menus > URL redirects |
| PluginsView, MarketplaceView | plugins + store | Apps, Shopify App Store |
| UsersView (+ RolesSection) | users/roles | Settings > Users and permissions |
| SettingsView | single settings page | Settings (separate modal-like area with ~25 sub-pages) |
| WebhooksView, RoutesView, ToolsView, AI* views | developer/system | Settings > Notifications/webhooks, Apps > Develop apps |
| CommentsView, FormsView, TaxonomiesView | WP heritage | (no direct equivalent; collections/tags come closest to taxonomies) |
| setup/ SetupWizard (5 steps) | install-time wizard | Onboarding questions + Home "Setup guide" |

**Observations relevant to a Shopify-like feel**
- IA is developer/WordPress shaped: commerce lives in a plugin group + "Payments" buried in a 22-item "Site" list. Shopify puts Orders/Products/Customers at the top.
- Commerce data is split: orders in core `mayo_payment_orders` (`server/services/payments/payment-service.ts`), products/carts in the private shop plugin. There is no core Customer object (customers = `customerEmail` on orders).
- Dark slate UI (`text-slate-50` on dark) vs Shopify's light grey canvas with white cards.
- Settings is one page (`SettingsView`, 422 lines); Shopify uses a settings area with a left sub-nav.
- No global command bar / search across resources; search exists per list (UsersView, ModelRecordsView, PluginPageView tables).
- No contextual save bar; unsaved state only handled ad hoc (ThemeFileEditor confirm dialogs).
- No toast system evident in views (grep for toast found nothing).
- Importers: WXR (WordPress) only (`server/services/importer/`). No CSV importer.

## 2. Shopify admin: what it is today (facts, with sources)

**Navigation / IA**
- Sidebar: Home; core areas Orders, Products, Customers; Analytics/reports; Marketing; Discounts; Sales channels (incl. Online Store) and Apps; Settings. Search box is in the sidebar, opened with Ctrl+K / Cmd+K; results filter by category (Orders, Apps...), keep recent searches, and offer "Ask Sidekick about ..." when empty. On mobile, search is in a bottom bar. <https://help.shopify.com/en/manual/shopify-admin/shopify-admin-overview>
- Sept 24 2026 redesign: collapsible side nav; search, notifications and store picker moved from top bar into the side nav; "de-layering" (fewer containers); Sidekick as a floating chat on every page, longer work in a side panel; dark side nav in screenshots. <https://www.shopify.com/blog/admin-new-look>
- Sub-areas visible from admin URLs listed by Shopify: `/orders`, `/draft_orders`, `/checkouts` (abandoned), `/products`, `/collections`, `/products/inventory`, `/purchase_orders`, `/transfers`, `/gift_cards`, `/customers`, `/companies`, `/discounts`, `/content/files`, `/content/metaobjects`. <https://help.shopify.com/en/manual/shopify-admin/productivity-tools/searching-filtering-views>

**Home**: tasks grouped with counts ("Capture a payment", "Fulfill an order", returns, high-risk orders, chargebacks; order-task cards cannot be dismissed), 4 metrics for last 30 days (sessions, total sales, total orders, conversion rate; per-user configurable; full metrics appear after first sale), feed cards (guides, insights, Sidekick). New stores see setup tasks until launch. <https://help.shopify.com/en/manual/shopify-admin/shopify-home>
- Shopify's "new store" checklist phases: Set up your online store -> Organize -> Test -> Launch -> Add other sales channels (-> Promote). <https://help.shopify.com/en/manual/intro-to-shopify/initial-setup/new-to-shopify-checklists/general-checklist>; migration variant: <https://help.shopify.com/en/manual/intro-to-shopify/initial-setup/new-to-shopify-checklists/migrating-to-shopify-checklist>
- Business settings set early: store name/contact, address, time zone, currency, weight unit, home page meta, order ID prefix/suffix. <https://help.shopify.com/en/manual/intro-to-shopify/initial-setup/setup-business-settings>

**Resource index pages (Orders, Products, Customers, Collections, Discounts, Files, Inventory...)**: "views" = saved filtered lists shown as tabs/menu (e.g. Discounts: All / Active / Scheduled / Expired); any search+filter combination can be saved as a new view; 50 items per page; sort, search, filter; bulk actions on selected rows; managing views is desktop-only. <https://help.shopify.com/en/manual/shopify-admin/productivity-tools/searching-filtering-views>, <https://help.shopify.com/en/manual/shopify-admin/productivity-tools/bulk-actions>

**Detail pages / forms**: contextual save bar via form component gives "a familiar save and validation experience"; admin blocks embedded on Product, Order and Customer detail pages; "More actions" menu; bulk actions on index pages. <https://shopify.dev/docs/apps/design/app-structure>. Content sits in containers with a section heading; at most one primary action per card; two-column layout for visual editors; index pages use `large` width. <https://shopify.dev/docs/apps/design/layout>

**Orders**: order status Open / Archived / Canceled; payment status Pending, Authorized, Due, Expiring (badge), Expired, Paid, Refunded, Partially refunded, Partially paid...; separate fulfillment status and return status; views are built from these statuses. <https://help.shopify.com/en/manual/fulfillment/managing-orders/order-status>
- Fulfil one order: Orders -> click order -> in the **Unfulfilled** card click **Mark as fulfilled** -> deselect items or lower quantities for partial -> optional **Tracking number** (+ carrier auto-detected or picked) -> toggle **Notify customer** -> **Mark as fulfilled**; tracking can be added later via **Add tracking**; optional "Change location" per card. <https://help.shopify.com/en/manual/fulfillment/fulfilling-orders/single-fulfillment>

**Products**: only Title is required; status Active / Draft / Unlisted; Publishing (sales channels) card; tags; SEO title up to 70 chars, description up to 160. <https://help.shopify.com/en/manual/products/add-update-products>. Variants: every combination of option values (options like size/colour) can be a variant; variant limit raised from 100 to 2,048 (changelog Oct 15 2025) <https://shopify.dev/changelog/the-product-variant-limit-is-now-2048-for-all-merchants>; 3 options per product (CSV docs: "up to 3 options") <https://help.shopify.com/en/manual/products/import-export/using-csv>. Up to 250 tags per product. Collections: manual or condition-based ("automatically add ... based on inclusion conditions"), exclusions, multi-source and nested collections, per-collection sort order. <https://help.shopify.com/en/manual/products/collections>. Inventory per variant on the Inventory page <https://help.shopify.com/en/manual/products/variants>.

**Theme model**: `layout/` (theme.liquid), `templates/` (JSON templates are just lists of sections; alternate templates per resource), `sections/` (+ JSON section groups for header/footer), `blocks/` (reorderable units in sections), `snippets/`, `config/settings_schema.json` (theme settings definition) and `settings_data.json` (merchant values), `locales/`, `assets/`. <https://shopify.dev/docs/storefronts/themes/architecture>
- Theme editor: top bar (sidebar toggles; theme name, market, template menus; Sidekick, preview inspector, mobile preview, undo/redo, Save), left tree of sections/blocks/app embeds/theme settings, live preview, right settings panel (>=1600px) or bottom sheet. Shortcuts: Ctrl+Z/Y undo/redo, Ctrl+S save, Ctrl+/ list, Ctrl+Shift+H hide/show, Shift+Delete remove, Shift+Up/Down select, Ctrl+Shift+O/P expand/collapse. <https://help.shopify.com/en/manual/online-store/themes/customizing-themes/theme-editor/features-overview>. Preview inspector: reorder/hide/duplicate/add sections and blocks directly in the preview. <https://help.shopify.com/en/manual/online-store/themes/customizing-themes/theme-editor/preview-inspector>

**Keyboard**: `?` opens the shortcut list; sequences like `A` then `P` (add product) within ~1 s. <https://help.shopify.com/en/manual/shopify-admin/productivity-tools/keyboard-shortcuts>

**Design system**: Polaris is now web components across admin, checkout etc. (changelog May 21 2025 <https://shopify.dev/changelog/polaris-unified-and-for-the-web>); Polaris React is deprecated (README <https://raw.githubusercontent.com/Shopify/polaris/HEAD/README.md>). Admin font is Inter (open source, SIL OFL) <https://polaris.shopify.com/design/typography/font-and-typescale>, <https://rsms.me/inter/>.

## 3. (d) Legal: what Mayo may borrow and what it must not copy

Not legal advice; have counsel review before marketing "switch from Shopify". Ranked by how much each constrains the owner's goal.

**1. The Polaris licence forbids exactly the "looks like the Shopify admin" goal if Mayo uses Polaris.** Polaris (code) and `@shopify/polaris-icons` carry an MIT-style licence with this added clause (verbatim):
> "The rights granted above may only be exercised to develop and distribute applications that integrate or interoperate with Shopify software or services, and in the case of external, stand-alone applications that do not embed directly inside Shopify, the rights granted above may only be exercised to develop and distribute applications that are dissimilar and visually distinct from Shopify products and services (including the internal administration page of a Shopify merchant store), as determined by Shopify in its sole discretion."
Sources: <https://github.com/Shopify/polaris/blob/main/LICENSE.md>, <https://github.com/Shopify/polaris/blob/main/polaris-icons/LICENSE.md>
- => **Do not** add `@shopify/polaris`, Polaris web components (`s-*`), `@shopify/polaris-icons` or `@shopify/polaris-tokens` (tokens = colour/spacing/shadow values) to Mayo. Mayo is a stand-alone app, so it would have to be "visually distinct from ... the internal administration page of a Shopify merchant store". Do not copy SVGs or token values from Polaris docs either.
- => It also shows Shopify's position: a near-identical admin is something they actively police. Aim for **same flow and vocabulary, own visual identity**.

**2. Trademarks.** "Shopify's brand assets are the exclusive property of Shopify Inc."; "Any use of Shopify's brand assets generally requires express authorization in writing"; use "must not mislead consumers into thinking that Shopify has sponsored, affiliated with, or endorsed your company". The Shopify bag logo and Shop Pay logo are registered marks. <https://www.shopify.com/legal/trademarks>
- Do: plain-text referential use ("Import from Shopify", "Shopify CSV format", "for merchants moving from Shopify"), with a footer note "Shopify is a trademark of Shopify Inc.; Mayo is not affiliated with or endorsed by Shopify." No logo, no green bag, no Shopify-green brand colour on that page.
- Don't: Shopify logo/wordmark anywhere (importer button, docs, marketplace); names that echo their products: "Sidekick", "Shop Pay", "Shopify Payments", "Polaris", "Dawn", "Horizon", "Online Store 2.0", "Shopify Flow", "Shopify Magic", "Hydrogen". Don't use "Shopify" in Mayo package/theme/plugin names or domains; no paid ads on the Shopify mark without permission (partner branding rules: <https://help.shopify.com/en/partners/partner-program/shopify-branding>).

**3. Generic UI structure and terminology are free to use.** Commerce words (Orders, Draft orders, Abandoned checkouts, Products, Variants, Options, Collections, Inventory, Customers, Segments, Discounts, Fulfil, Mark as paid, Refund, Archive, Tags, Vendor, SKU, Compare-at price) are industry vocabulary, not marks. Menu/command hierarchies were held an uncopyrightable "method of operation" in *Lotus v. Borland*, 49 F.3d 807 (1st Cir. 1995), affirmed by an equally divided Supreme Court (1996); Borland copied Lotus's menu tree precisely so users could switch without relearning. <https://law.resource.org/pub/us/case/reporter/F3/049/49.F3d.807.93-2214.html>, <https://en.wikipedia.org/wiki/Lotus_Development_Corp._v._Borland_International,_Inc.> (US First Circuit only; other jurisdictions differ.)
- Do: IA order (Home, Orders, Products, Customers...), index-page pattern (views tabs + filters + bulk bar), two-column detail with cards, contextual save bar, Ctrl/Cmd+K search, `?` shortcut sheet, setup checklist on Home, status names (Paid / Partially refunded / Unfulfilled / Fulfilled), CSV header compatibility.
- Don't: pixel copies of specific screens, Shopify's illustrations/empty-state artwork, help-centre text, onboarding copy, exact colour palette (Shopify green, their grey canvas values), their icon set. Distinctive overall "look and feel" can be protected as trade dress under US Lanham Act §43(a) if non-functional and recognised by the public (<https://en.wikipedia.org/wiki/Trade_dress>), so visual sameness is the risk, flow sameness is not.

**4. Fonts and icons Mayo can use.** Inter is SIL OFL 1.1 (<https://rsms.me/inter/>); fine to use (it is not Shopify's). Mayo already uses lucide-react (ISC) icons: keep them; that alone makes it visually distinct.

**5. Shopify themes cannot be ported to Mayo.** Dawn's licence: rights "may only be exercised to develop themes that integrate or interoperate with Shopify software or services ... All other uses of the Software are strictly prohibited." <https://github.com/Shopify/dawn/blob/main/LICENSE.md>. Horizon (2025) adds that no "Derived Theme" may be distributed via "any off-platform channel (including your own website or third-party marketplaces)". <https://github.com/Shopify/horizon/blob/main/LICENSE.md>. Paid Theme Store themes are licensed per Shopify store. => A theme converter must target **the merchant's/agency's own custom theme code** only; Mayo's marketplace must reject Dawn/Horizon derivatives. The Liquid language itself is MIT with no Shopify-only clause (<https://github.com/Shopify/liquid/blob/main/LICENSE>), and LiquidJS is MIT (<https://github.com/harttle/liquidjs/blob/master/LICENSE>).

**6. Shopify API terms restrict migration apps.** API License and Terms §2.3.12: developers must "not develop an Application whose primary purpose is to migrate Merchants off of Shopify"; §2.3.10 bars apps that "substantially replicate products or services offered by Shopify". <https://www.shopify.com/legal/api-terms>. Since 2019 partners may not solicit merchants to leave (<https://shopify.dev/changelog/updates-to-our-api-license-and-terms-partner-program-agreement>).
- => Mayo must **not** publish a Shopify app (public or custom) for migration, and the owner/agencies who are Shopify Partners must not use partner access to pull merchants off. The safe route is **merchant-driven CSV exports** (built-in admin feature, data the merchant downloads themselves) imported into Mayo. An "Admin API importer" using a merchant-created access token is a grey area under §2.3.12: legal review before building it.
- Personal data in customer CSVs (emails, phone, addresses, marketing consent) is GDPR/CCPA data; the importer must keep consent flags, not invent consent.

## 4. (a) Shopify patterns worth adopting, ranked by impact for a switching merchant

Impact = how much a Shopify merchant would feel "at home" or blocked. Size: S (days), M (1-3 weeks), L (month+). Commerce objects (products, carts) live in the private shop plugin; core changes are the admin shell, shared components and `payments`.

| # | Pattern | Why it matters to a switcher | Mayo code it changes | Size |
|---|---|---|---|---|
| 1 | **CSV import (Shopify headers) for products + customers, order-history import** | Nobody switches without their catalogue and customer list. Day-one blocker. | New importer next to `server/services/importer/` (WXR); UI in `ToolsView` "Import"; product target in shop plugin | M |
| 2 | **Commerce-first IA**: Home, Orders, Products, Customers, Discounts at the top; everything else grouped below; Settings separate | Muscle memory. Today commerce is a plugin group + "Payments" lost in a 22-item flat "Site" list | `components/AdminLayout.tsx` (`SYSTEM_NAV_ITEMS`, group rendering), plugin `admin.menus` gets a `placement`/`section` hint | S-M |
| 3 | **Orders index + order detail** (payment status + fulfilment status badges, line items, customer card, timeline, Mark as fulfilled with tracking + notify, refund, archive) | Daily work of every merchant | `PaymentsView` -> `OrdersView` + `OrderDetailView`; `mayo_payment_orders` needs fulfilment status, shipping address, fulfilments table (new migration), `mayo_payment_log` feeds the timeline | L |
| 4 | **Shared resource index component**: views as tabs (All / Unfulfilled / Unpaid / Open / Archived), single-line search + filter chips, sort, 50/page, checkbox select -> sticky bulk-action bar, "save as view" | Same list behaviour everywhere is the single biggest "feels like Shopify" lever | Extract from `ContentListView`, `ModelRecordsView`, `PluginPageView` (table), `UsersView`, `PaymentsView`; expose to plugins via `PluginPageView` `type: 'table'` (`views`, `filters`, `bulkActions`) | M |
| 5 | **Resource detail layout**: 2-column (main cards left, Status/Organisation/Publishing cards right), page header with back arrow, title, status badge, "More actions", prev/next | Product, order, customer and post pages all read the same | `PostEditorView` (already has a sidebar), `ModelRecordsView` edit mode, `PluginPageView` form type | M |
| 6 | **Contextual save bar**: any dirty form shows a top bar "Unsaved changes - Discard / Save", Ctrl/Cmd+S saves, leaving warns | Removes per-page Save buttons and lost edits | One hook (`useDirtyForm`) + bar in `AdminLayout`; use in `SettingsView`, `PostEditorView`, `ThemeFileEditor` (has ad hoc dirty logic), plugin forms | S-M |
| 7 | **Home = tasks + setup guide** (checklist card until launch; "3 orders to fulfil", "2 payments to capture" task rows; 4 KPI tiles: sales, orders, sessions, conversion; date range) | First screen after install; replaces WordPress "Quick Draft" | `DashboardView`; data from `/api/v1/tools/dashboard-stats` + payments | S-M |
| 8 | **Global search / command bar (Ctrl/Cmd+K)**: one box for orders, products, customers, pages, settings, admin actions; recent searches; "Ask AI" fallback | Shopify moved search into the nav; power users live in it | `AdminLayout` + `/api/v1/search` (FTS5 exists) + nav items as commands; "Ask AI" -> `AiAssistantView` | S-M |
| 9 | **Settings area with its own left sub-nav** (General, Plan/Licence, Users and permissions, Payments, Checkout, Shipping and delivery, Taxes and duties, Locations, Notifications, Domains, Languages, Policies, Custom data, Developer: webhooks/API/routes) | Shopify merchants look for config under Settings, not in a sidebar | Split `SettingsView` (422 lines) into sub-routes; move Webhooks, Redirects?, Users, Payments config, Schema/Models into it | M |
| 10 | **Product editor parity**: Title, Description, Media, Category, Pricing (price, compare-at, cost, charge tax), Inventory (SKU, barcode, track, qty per location, continue selling), Shipping (weight), Options -> variant matrix (3 options), SEO preview; right: Status (Active/Draft/Unlisted), Publishing, Organisation (type, vendor, collections, tags), Template | Catalogue editing is the second-most-used screen | Shop plugin (private) via `PluginPageView` or a core "Products" view if commerce moves to core | L |
| 11 | **Collections** manual + automated (conditions on tag/type/vendor/price), sort order | Storefront navigation depends on it | Shop plugin; reuse `TaxonomiesView` UI ideas | M |
| 12 | **Customers** object (profile, addresses, orders, total spent, tags, marketing consent email/SMS, notes) + segments later | Needed for order history import and marketing | New model (core or shop plugin); today only `customer_email` on orders; `UsersView` is staff | M-L |
| 13 | **Theme editor: sections + blocks on JSON templates**, left tree, live preview iframe, right settings, template switcher, desktop/mobile toggle, undo/redo, Ctrl+S, hide/show | Agencies judge a platform by its theme editor | Unify `ThemeBuilderView`, `VisualDesignPage`, `CustomiseView`; theme contract in `docs/extension-api.md` §2 (add `sections/`, `blocks/`, `templates/*.json`, settings schema) | L |
| 14 | **Toasts + empty states + `?` shortcut sheet + key sequences** (G O = orders, A P = add product) | Small, frequent, felt everywhere | Shared `Toast` in `components/`; empty-state component used by every index; key handler in `AdminLayout` | S |
| 15 | **Discounts** (codes, automatic, % / fixed / free shipping, min requirements, dates, usage limits) | Expected by every store | Shop plugin + checkout | M-L |
| 16 | **Mobile**: index rows become stacked cards, bottom bar with Home/Orders/Products/Search, sticky primary action | Shopify's own guidance: design mobile-first (<https://shopify.dev/docs/apps/design>) | `AdminLayout` responsive shell, shared index component | M |
| 17 | **Visual tone**: light canvas, white cards, compact density, dark collapsible sidebar option (Mayo already has admin colour + white-label) | Familiar calm; but keep Mayo's own palette/icons (see Legal) | `styles/`, Tailwind tokens; keep lucide icons | S-M |

Terminology clash to fix: in `payment-service.ts` "fulfils an order" means *payment confirmed*. In Shopify "fulfil" means *ship*. Rename the payment meaning ("complete"/"mark paid") before adding shipping fulfilment.

## 5. (b) Proposed Mayo admin navigation

Commerce sections appear only when the shop plugin (or a commerce flag) is active; a blog-only site keeps the content-first order. Use Mayo words where Shopify's are brand-specific.

```
[Store switcher / brand]        (white-label name + logo)
Search  (Ctrl/Cmd+K)
Home
Orders              > Drafts, Abandoned checkouts
Products            > Collections, Inventory, Gift cards (later)
Customers           > Segments (later)
Content             > Pages, Posts (each post type), Media, Menus, Forms, Comments, Categories & tags, Data (models)
Analytics           > Reports, Live view (later)
Marketing           (later; plugin slot)
Discounts
------------------
Sales channels      > Online store: Themes, Theme editor, Preferences (SEO/meta, password page), Redirects
Plugins             > Installed, Marketplace, plugin menus (each plugin's own pages listed here, like Shopify "Apps")
AI                  > Assistant, Proposals, Policy & log
------------------
Settings            (separate area, own sub-nav):
  General (store details, currency, time zone, units, order ID format) | Users & roles | Payments (Stripe, Razorpay)
  Checkout | Shipping & delivery | Taxes | Locations | Notifications (email templates) | Domains | Languages
  Policies | Custom data (Post types & fields, Models) | Developer (Webhooks, Routes, API keys/app passwords, MCP) | Tools (import/export, health, jobs)
```
Mapping from today: `Site` list (22 items) disappears; Categories/Tags/Media/Comments/Forms/Menus -> Content; Themes/Theme Builder/Customise -> Online store; Plugins/Marketplace + plugin menus -> Plugins; Payments split into Orders (list) and Settings > Payments (gateway config); Users, Schema, Models, Webhooks, Routes, Tools -> Settings. Plugin `admin.menus` need a `section` field (`orders|products|customers|content|marketing|settings|plugins`) so the shop plugin can put Products under Products, not its own group (contract change in `docs/extension-api.md` §1.9).

## 6. (c) Key flows, step by step (target behaviour)

**First run (after the existing 5-step `/setup` wizard)**
1. `/setup` keeps site/admin/DB/branding/health. Add one optional question: "What are you building? Store / Blog / Business site / Moving from another platform (WordPress, Shopify CSV)". Answer sets which nav sections show and which checklist appears.
2. Land on Home with a **Setup guide** card (progress "2 of 8"), each step expands inline with one primary button:
   - Add your first product (or Import products from CSV)
   - Customise your theme (opens theme editor)
   - Add pages: About, Contact, policies (prefilled drafts)
   - Set up payments (Stripe / Razorpay, test mode)
   - Set shipping rates and taxes
   - Connect your domain
   - Place a test order
   - Launch: turn off the password page
3. Steps auto-complete from real state (product count > 0, gateway configured, test order exists). Card can be dismissed; it is reachable from Settings later.
4. After first sale: Home swaps checklist for task rows and KPI tiles.

**Add product**
1. Products -> "Add product" (or `A` `P`, or Ctrl+K "add product").
2. Two-column page. Left: Title, Description (TipTap), Media (drag-drop, reorder, alt text), Category; Pricing card; Inventory card; Shipping card; Variants card ("Add options like size or colour" -> option name + values -> generated variant table with bulk price/qty editing); SEO preview card.
3. Right: Status (Draft default), Publishing (Online store), Organisation (type, vendor, collections, tags), Theme template.
4. Any edit shows the contextual save bar; Save (Ctrl+S) -> toast "Product saved" -> URL becomes the product's detail page with "View" and "Duplicate" in More actions.

**Fulfil an order**
1. Home task "3 orders to fulfil" or Orders -> view "Unfulfilled".
2. Order page. Left: Unfulfilled card (line items, qty, location), Payment card (subtotal, shipping, tax, total, paid/refunded, Refund button), Timeline (log + comments). Right: Notes, Customer (contact, shipping address, billing), Tags, Risk.
3. "Mark as fulfilled" -> page/modal with item checkboxes and quantities (partial allowed), Tracking number + carrier, "Notify customer" toggle (only when email exists) -> confirm.
4. Fulfilment status -> Fulfilled / Partially fulfilled; card becomes "Fulfilled #1" with Add tracking; email sent via existing email service; webhook + plugin hook `order:fulfilled` fire; order auto-archives if the setting is on.
5. Bulk: from Orders index select rows -> "Mark as fulfilled" bulk action.

**Edit theme**
1. Online store -> Themes: current theme card with "Customise" and "..." (Duplicate, Download ZIP, Edit code = existing `ThemeFileEditor`); theme library below; Marketplace link.
2. Customise opens full-screen editor: top bar (exit, theme name, template switcher: Home / Product / Collection / Page / Blog post / 404, desktop-mobile toggle, undo/redo, Save).
3. Left tree: Header group, template sections, Footer group; each section expands to blocks; add section / add block, drag to reorder, eye to hide; Theme settings tab (colours, typography, layout) from the theme's settings schema.
4. Centre: live preview iframe (CSP: same-origin, `postMessage` only, no inline scripts). Click in preview selects the section (inspector).
5. Right: selected section/block settings; changes preview instantly; Save writes the JSON template + settings data as a new revision (enables undo and rollback).

## 7. (e) Migration path

**Order of work for a merchant:** 1) export Products CSV, Customers CSV, Orders CSV from their own Shopify admin; 2) download media is not needed (image URLs are public `https://` and the importer fetches them into Mayo media / WebP); 3) import into Mayo in that order (products, customers, then orders as read-only history); 4) recreate pages/blog (Shopify blog has no CSV; copy or use an RSS/Atom feed of the blog, which Shopify serves at `/blogs/<handle>.atom`); 5) theme: pick a Mayo theme or convert *their own* custom theme (not Dawn/Horizon/Theme Store themes, see Legal 5); 6) redirects: import a CSV of old -> new paths into `RedirectsView` (Shopify URLs `/products/<handle>`, `/collections/<handle>`, `/pages/<handle>`, `/blogs/<blog>/<article>`; keeping the same paths in Mayo avoids redirects entirely); 7) payments: connect Stripe/Razorpay; 8) DNS.

Merchant passwords cannot be migrated (Shopify says so for its own import too: <https://help.shopify.com/en/manual/customers/import-export-customers>): send "set your password" invites (Mayo already has reset-password flow).

**Product CSV importer fields** (Shopify current headers per <https://help.shopify.com/en/manual/products/import-export/using-csv>; accept the legacy headers too, matched case-insensitively):

| Shopify header (current) | Legacy header (older exports) | Mayo target |
|---|---|---|
| Title | Title | product.title |
| URL handle | Handle | product.slug (rows sharing a handle = one product) |
| Description | Body (HTML) | product.description (sanitize HTML with existing sanitizer) |
| Vendor / Type / Product category | Vendor / Type / Product Category | product.vendor / productType / category |
| Tags | Tags | tags (comma list) |
| Collection | (none) | add to manual collection (create if missing) |
| Published on online store / Status | Published / Status | published flag / status active, draft, archived->draft |
| SEO title / SEO description | SEO Title / SEO Description | seo.title / seo.description |
| Option1..3 name / value | Option1..3 Name / Value | options + variant option values ("Default Title" = no options) |
| SKU, Barcodes | Variant SKU, Variant Barcode | variant.sku / barcode |
| Price, Compare-at price, Cost per item | Variant Price, Variant Compare At Price, Cost per item | variant prices (store as integer minor units like payments) |
| Charge tax | Variant Taxable | variant.taxable |
| Inventory tracker, Inventory quantity, Continue selling when out of stock | Variant Inventory Tracker, Variant Inventory Qty, Variant Inventory Policy (deny/continue) | inventory tracked/qty/allowBackorder |
| Weight value (grams), Weight unit for display | Variant Grams, Variant Weight Unit | variant.weightGrams / unit |
| Requires shipping, Fulfillment service | Variant Requires Shipping, Variant Fulfillment Service | variant.requiresShipping |
| Product image URL, Image position, Image alt text | Image Src, Image Position, Image Alt Text | media (download via existing media pipeline, SSRF-guarded) |
| Variant image URL | Variant Image | variant.image |
| Gift card | Gift Card | product.isGiftCard (skip or flag) |
| `product.metafields.ns.key` / `Name (product.metafields.ns.key)` | Metafield columns | custom field `ns_key` (offer to create fields) |
| Price / [Market], Included / [Market], Google Shopping / * | same | ignore with a warning in the import report |

Rules to copy from Shopify: UTF-8; first row of a handle holds product fields, later rows only variant/image fields; up to 3 options; dry-run preview showing "N products, M variants, K images, X warnings" before writing; "overwrite existing products with same handle" checkbox (blank cells overwrite, as Shopify does).

**Customer CSV** (<https://help.shopify.com/en/manual/customers/import-export-customers>): First Name, Last Name, Email (column required), Accepts Email Marketing (yes/no), Default Address Company/Address1/Address2/City/Province Code/Country Code/Zip/Phone, Phone, Accepts SMS Marketing, Accepts WhatsApp Marketing, Total Spent, Total Orders (read-only, keep as imported stats), Note, Tax Exempt, Tags, `customer.metafields.ns.key`. Dedupe on email then phone; 15 MB limit is Shopify's, Mayo can stream.

**Order CSV (history only)** (<https://help.shopify.com/en/manual/fulfillment/managing-orders/exporting-orders>): one row per line item; group by `Name` (#1001). Map Name -> order number/reference, Email, Financial Status -> payment status, Fulfillment Status, Paid at, Fulfilled at, Currency, Subtotal, Shipping, Taxes, Total, Discount Code/Amount, Created at, Lineitem quantity/name/price/SKU, Billing * and Shipping * address, Notes, Tags, Cancelled at, Refunded Amount, Payment Method. Import as `kind: 'imported'`, never sent to a gateway, no refund button (no provider ids). Shopify itself does not import orders by CSV, so this is a Mayo advantage.

**API route (bigger catalogues):** Admin GraphQL bulk operations (`bulkOperationRunQuery` -> JSONL file, `__parentId` for nested rows, up to 5 concurrent from API 2026-01) <https://shopify.dev/docs/api/usage/bulk-operations/queries>. Blocked on legal review because of API terms §2.3.12 (see Legal 6). Recommendation: ship CSV only.

**Theme conversion (Liquid -> Mayo)**

| Shopify theme part | Mayo equivalent (Astro theme) |
|---|---|
| `layout/theme.liquid` | `layouts/Base.astro` |
| `templates/product.json` (list of sections) | new: `templates/product.json` read by a Mayo section renderer (proposed), or `templates/single-product.astro` today |
| `sections/*.liquid` + `{% schema %}` | `sections/*.astro` + `sections/*.schema.json` (settings, blocks, presets) |
| `blocks/*.liquid` | `blocks/*.astro` |
| `snippets/*.liquid` | `components/*.astro` |
| `config/settings_schema.json` / `settings_data.json` | `theme.json` `settings` / site option `theme_settings:<slug>` |
| `locales/*.json` | Mayo translations |
| `assets/` | `assets/` (served at `/theme-assets/*`) |
| Liquid objects `product`, `collection`, `cart`, `shop`, filters `money`, `image_url` | `mayocms/theme` data API + helpers to add (`formatMoney`, `imageUrl`) |

Two options: (A) manual/AI-assisted conversion of the agency's own theme to Astro (no new deps; AI assistant can do per-file conversions with a prompt pack) - recommended; (B) a Liquid runtime (LiquidJS, MIT) with Shopify-object shims: large compat surface, a new dependency (needs owner approval), and an attractive path for importing themes whose licence forbids it. HTML template themes with `{{placeholders}}` are too limited for stores (no loops/sections), so commerce themes should be Astro.

**Terminology map**

| Shopify | Mayo today | Recommendation |
|---|---|---|
| Home | Dashboard | rename to Home |
| Orders / Draft orders / Abandoned checkouts | Payments (orders) / carts in plugin | Orders, Drafts, Abandoned checkouts |
| Fulfil / Fulfilment | "fulfils" = payment confirmed | reserve "fulfil" for shipping |
| Products, Variants, Options | shop plugin | same words |
| Collections (manual/automated) | Taxonomies/Categories | Collections for products; keep Categories for posts |
| Customers | (users with role / customer_email) | Customers (separate from staff Users) |
| Staff / Users and permissions | Users & Roles | Users & roles in Settings |
| Online Store > Themes / Customise | Themes, Theme Builder, Customise | Online store > Themes / Theme editor |
| Sections, Blocks, Templates | Theme Builder designs, Visual design | Sections, Blocks, Templates |
| Navigation / Menus | Menus | Menus |
| URL redirects | Redirects | Redirects |
| Pages / Blog posts | post types page/post | Pages / Posts |
| Files | Media | Files (or keep Media) |
| Metafields / Metaobjects | Custom fields / Models | "Custom fields" / "Models" (descriptive Mayo words) |
| Apps / App Store | Plugins / Marketplace | keep Plugins / Marketplace |
| Sidekick | AI Assistant | keep AI Assistant (never "Sidekick") |
| Settings > Payments | Payments view | Settings > Payments |
| Store / Shop | Site | "Store" when commerce is on |
| Product handle | slug | "URL handle" label, slug internally |

## 8. (f) Phased plan

**Phase 1 - S (1-2 weeks): feel familiar, no data model changes**
- Regroup sidebar (section 5) incl. plugin menu `section` hint; rename Dashboard -> Home.
- Toast component, empty-state component, `?` shortcut sheet, Ctrl/Cmd+K search over nav items + existing `/api/v1/search`.
- Contextual save bar hook; adopt in SettingsView, PostEditorView, ThemeFileEditor.
- Home setup-guide card (state-derived steps) and task rows from existing payments data.
- Rename internal "fulfil" (payment) wording.
- Legal hygiene: add "not affiliated" note template; written rule in AGENTS.md "never add Polaris packages/icons/tokens".

**Phase 2 - M (3-6 weeks): lists, details, settings, import**
- Shared ResourceIndex (views tabs, filters, sort, bulk bar, saved views) and ResourceDetail (2-column cards) components; migrate ContentListView, ModelRecordsView, UsersView, PaymentsView; extend `PluginPageView` table/form contract so the shop plugin gets them free (update `docs/extension-api.md`).
- Settings area with sub-nav; move Users, Webhooks, Routes, Schema, Models, Payments config.
- Product + customer CSV importer with dry-run report, image fetch, redirects CSV import; order-history CSV import.
- Customers object (core model or shop plugin).
- Mobile pass: card rows, bottom bar.

**Phase 3 - L (2-3 months): commerce depth + theme editor**
- Orders: fulfilment model (fulfilments, tracking, notify email, partial), order detail page, timeline, archive, drafts, abandoned checkouts.
- Product editor parity with variants matrix (3 options), inventory per location, automated collections, discounts.
- Theme editor on sections/blocks JSON templates with live preview, inspector, undo/redo, revisions; update theme contract and the default theme; marketplace ZIP format includes `sections/`/`blocks/`.
- Analytics page (sales over time, top products, conversion) once session tracking exists.
- Optional, after legal sign-off: API-based importer.

## Open questions for the owner
- Does commerce move into core (Orders/Products/Customers as core models) or stay in the private shop plugin with richer plugin UI contracts? The IA in section 5 works either way, but Phase 3 sizing assumes core Orders.
- Is a light admin theme acceptable alongside the current dark "glass" look (`admin/liquid.ts` sheen)? Shopify merchants expect light; keep Mayo's own palette either way.
- Lawyer review of: "switch from Shopify" marketing copy, any API importer.

## What was not checked
- No live Shopify admin access: layout details come from Shopify docs/blog, not screenshots. Several help pages (theme editor layout, product page fields) only partly loaded; exact card order on product/order pages is from docs plus general knowledge.
- Legacy product CSV header names in section 7 are from prior Shopify exports, not re-verified on a current page.
- The private `mayo-premium` repo and the shop plugin were not inspected.
