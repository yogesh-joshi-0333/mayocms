/**
 * @module services/plugins/plugin-declarations.ts
 * @description Consent screen v2 (P1-11): everything a plugin declares in plugin.json besides its
 * permissions, in plain words, so the admin sees exactly what activating it will create.
 * Re-uploading a plugin always deactivates it, so new declarations always need a new approval.
 */

import type { PluginManifest } from './plugin-loader.js';
import { pluginModelSlug } from './plugin-models.js';
import { pluginRoleId } from './plugin-roles.js';

export interface PluginDeclaration {
  kind: 'api' | 'admin' | 'models' | 'capabilities' | 'roles' | 'blocks' | 'assets' | 'content' | 'hooks' | 'services' | 'secrets' | 'migrations' | 'jobs' | 'widgets';
  title: string;
  items: string[];
}

const label = (v: unknown, fallback: string) => (typeof v === 'string' && v.trim() ? v.trim() : fallback);

export function describePluginDeclarations(manifest: PluginManifest): PluginDeclaration[] {
  const slug = manifest.slug;
  const out: PluginDeclaration[] = [];

  const menus = manifest.admin?.menu ?? [];
  if (menus.length > 0) {
    out.push({
      kind: 'admin',
      title: 'Admin menus and pages',
      items: menus.map((m) => {
        const children = m.children.map((c) => (c.model ? `${c.label} (records of ${pluginModelSlug(slug, c.model)})` : c.label));
        const who = m.capability === 'user' ? 'any signed-in user' : `users with ${m.capability}`;
        return `${m.label}${children.length ? `: ${children.join(', ')}` : ''}. Visible to ${who}.`;
      }),
    });
  }

  const models = manifest.models ?? [];
  if (models.length > 0) {
    out.push({
      kind: 'models',
      title: 'Database tables it creates',
      items: models.map((m) => {
        const fields = Array.isArray(m.fields) ? m.fields.map((f) => label((f as { name?: unknown }).name, '?')) : [];
        return `${pluginModelSlug(slug, String(m.slug))} (${label(m.label, String(m.slug))}): ${fields.join(', ') || 'no fields'}${m.publicRead ? '. Readable by anyone.' : ''}`;
      }),
    });
  }

  const caps = manifest.capabilities ?? [];
  if (caps.length > 0) {
    out.push({
      kind: 'capabilities',
      title: 'Permissions it adds to the roles editor',
      items: caps.map((c) => `${slug}:${c.name}: ${c.description}${c.roles.length ? ` (given to: ${c.roles.join(', ')})` : ''}`),
    });
  }

  const roles = manifest.roles ?? [];
  if (roles.length > 0) {
    out.push({
      kind: 'roles',
      title: 'User roles it adds',
      items: roles.map((r) => `${r.label} (${pluginRoleId(slug, r.name)}): ${r.capabilities.join(', ') || 'no permissions'}`),
    });
  }

  const blocks = manifest.blocks ?? [];
  if (blocks.length > 0) {
    out.push({
      kind: 'blocks',
      title: 'Post editor blocks',
      items: blocks.map((b) => `${b.label}: inserts [${b.shortcode}]${b.fields.length ? ` with ${b.fields.map((f) => f.label).join(', ')}` : ''}`),
    });
  }

  const contentItems = [
    ...(manifest.content?.postTypes ?? []).map((t) => `Post type ${t.plural} (/${t.slug}/…)${t.fields.length ? `: fields ${t.fields.map((f) => f.label).join(', ')}` : ''}`),
    ...(manifest.content?.taxonomies ?? []).map((t) => `Taxonomy ${t.name} (${t.slug})`),
  ];
  if (contentItems.length > 0) out.push({ kind: 'content', title: 'Content types it adds', items: contentItems });

  const styles = manifest.assets?.styles ?? [];
  if (styles.length > 0) {
    out.push({ kind: 'assets', title: 'Stylesheets added to every public page', items: styles });
  }

  const actions = manifest.provides?.actions ?? [];
  const filters = manifest.provides?.filters ?? [];
  if (actions.length + filters.length > 0) {
    const name = (h: string | { name: string }) => `${slug}/${typeof h === 'string' ? h : h.name}`;
    out.push({
      kind: 'hooks',
      title: 'Hooks other plugins can listen to',
      items: [...actions.map((h) => `action ${name(h)}`), ...filters.map((h) => `filter ${name(h)}`)],
    });
  }
  const services = manifest.provides?.services ?? [];
  if (services.length > 0) {
    out.push({
      kind: 'services',
      title: 'Services other plugins can use, when you allow it',
      items: services.map((s) => `${slug}/${s.name}: ${s.description}`),
    });
  }
  const apiRoutes = manifest.api?.routes ?? [];
  if (apiRoutes.length > 0) {
    out.push({
      kind: 'api',
      title: 'REST routes it adds (published in the API description)',
      items: apiRoutes.map(
        (r) =>
          `${r.method} /api/v1/${slug}${r.path === '/' ? '' : r.path} (${r.permission ? `needs ${r.permission}` : r.access === 'public' ? 'public' : 'signed-in users'}): ${r.summary}`
      ),
    });
  }
  const secrets = manifest.secrets ?? [];
  if (secrets.length > 0) {
    out.push({
      kind: 'secrets',
      title: 'Secrets it keeps (stored sealed, never shown again)',
      items: secrets.map((x) => {
        // `hosts` binds only the {{secret:name}} placeholder in ctx.http.fetch.
        // With `secrets:read` the plugin can read the raw value, so the consent
        // text must not promise the value can only go to those hosts.
        const canRead = (manifest.permissions ?? []).includes('secrets:read');
        const hosts = x.hosts?.length
          ? canRead
            ? `; placeholder only sent to ${x.hosts.join(', ')}; the plugin can also read this value (secrets:read)`
            : `; only sent to ${x.hosts.join(', ')}`
          : '';
        return `${x.name} (${x.label})${x.description ? `: ${x.description}` : ''}${hosts}`;
      }),
    });
  }
  const migrations = manifest.migrations ?? [];
  if (migrations.length > 0) {
    out.push({
      kind: 'migrations',
      title: 'Data updates it runs once, in order, when switched on',
      items: migrations.map(
        (m) => `${m.id}${m.description ? `: ${m.description}` : ''}${m.destructive ? ' — can delete or rewrite existing data; needs your confirm' : ''}`
      ),
    });
  }
  const jobs = manifest.jobs ?? [];
  if (jobs.length > 0) {
    out.push({
      kind: 'jobs',
      title: 'Background jobs it may queue',
      items: jobs.map((j) => `${j.name}${j.description ? `: ${j.description}` : ''}`),
    });
  }
  const widgets = manifest.dashboardWidgets ?? [];
  if (widgets.length > 0) {
    out.push({
      kind: 'widgets',
      title: 'Dashboard widgets it adds',
      items: widgets.map((w) => `${w.title}${w.description ? `: ${w.description}` : ''}${w.permission ? ` (visible to users with ${w.permission})` : ''}`),
    });
  }
  return out;
}
