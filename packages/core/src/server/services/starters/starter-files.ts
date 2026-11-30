/**
 * @module services/starters/starter-files.ts
 * @description The starter theme and plugin, as { path: content } maps. Used by the CLI
 * (scaffold:/make: commands) and by the admin "Download starter" ZIPs, so both are identical.
 */

import AdmZip from 'adm-zip';

/** Minimal page skeleton for the HTML template theme scaffold. */
function themePage(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${title}</title>
    <link rel="stylesheet" href="/theme-assets/style.css" />
  </head>
  <body>
    <header>
      <strong>{{siteTitle}}</strong>
      <nav>{{navigation}}</nav>
    </header>
    <main>
      ${body}
    </main>
    <footer>Powered by Mayo</footer>
  </body>
</html>
`;
}

/** Working HTML template theme (see docs/extension-api.md, Themes). */
export function starterThemeFiles(slug: string): Record<string, string> {
  return {
    'theme.json': `${JSON.stringify({ slug, name: slug, version: '1.0.0', description: `Custom Mayo theme: ${slug}`, author: 'Developer', type: 'template' }, null, 2)}\n`,
    'index.html': themePage('{{siteTitle}}', '<p class="tagline">{{siteTagline}}</p>\n      {{content}}'),
    'post.html': themePage('{{pageTitle}} · {{siteTitle}}', '{{content}}'),
    'archive.html': themePage('{{pageTitle}} · {{siteTitle}}', '<h1>{{pageTitle}}</h1>\n      {{content}}'),
    'assets/style.css': `:root { --accent: #2563eb; }\nbody { font-family: system-ui, sans-serif; margin: 0; color: #111827; }\nheader, main, footer { max-width: 760px; margin: 0 auto; padding: 1rem; }\nnav a { margin-right: 1rem; color: var(--accent); }\n`,
    'README.md': `# ${slug}\n\nAn HTML template theme for Mayo.\n\n- \`index.html\` is required; \`post.html\` and \`archive.html\` are optional (fallback: \`index.html\`).\n- Placeholders: \`{{siteTitle}}\`, \`{{siteTagline}}\`, \`{{brandName}}\`, \`{{primaryColor}}\`, \`{{pageTitle}}\`, \`{{navigation}}\`, \`{{content}}\`.\n- Files in \`assets/\` are served at \`/theme-assets/\`.\n- Activate it in Admin → Themes, or zip this folder and upload it.\n\nReference: docs/extension-api.md (Themes).\n`,
  };
}

/** Sandboxed plugin with declared permissions, a hook, a filter and a REST route. */
export function starterPluginFiles(slug: string): Record<string, string> {
  const manifest = {
    slug,
    name: slug,
    version: '1.0.0',
    description: `Custom Mayo plugin: ${slug}`,
    author: 'Developer',
    entry: 'index.cjs',
    // Every capability must be declared; the admin approves this list on activation.
    permissions: ['hooks:save_post', 'hooks:the_content', 'rest:register'],
  };
  return {
    'plugin.json': `${JSON.stringify(manifest, null, 2)}\n`,
    'index.cjs': `// @ts-check\n/**\n * Mayo plugin: ${slug}\n * Runs in a sandboxed process; see docs/extension-api.md for ctx, hooks and permissions.\n * Editor autocomplete and type checks come from 'mayocms/plugin'.\n */\n/** @type {import('mayocms/plugin').MayoPlugin} */\nmodule.exports = {\n  register(ctx) {\n    // Action: react to events (permission: hooks:save_post)\n    ctx.hooks.on('save_post', async (payload) => {\n      console.log('[${slug}] post saved:', payload.postId);\n    });\n\n    // Filter: change content before it is shown (permission: hooks:the_content)\n    ctx.filters.on('the_content', async (html) => html);\n\n    // REST route: GET /api/v1/${slug}/hello (permission: rest:register)\n    const router = ctx.createRouter();\n    router.get('/hello', (_req, res) => res.json({ plugin: '${slug}', ok: true }));\n    ctx.mountApiRouter('/', router);\n  },\n};\n`,
    'README.md': `# ${slug}\n\nA Mayo plugin.\n\n1. Edit \`index.cjs\`; declare every capability you use in \`plugin.json\` → \`permissions\`.\n2. Activate it in Admin → Plugins (you approve its permissions).\n3. Test: \`GET /api/v1/${slug}/hello\`.\n4. To share or sell it, zip this folder and upload it in Admin → Plugins.\n\nReference: docs/extension-api.md (Plugins).\n`,
  };
}

/** ZIP with the files inside a "<slug>/" folder (the format Admin → Upload accepts). */
export function starterZip(kind: 'theme' | 'plugin', slug: string): Buffer {
  const zip = new AdmZip();
  const files = kind === 'theme' ? starterThemeFiles(slug) : starterPluginFiles(slug);
  for (const [path, content] of Object.entries(files)) zip.addFile(`${slug}/${path}`, Buffer.from(content, 'utf8'));
  return zip.toBuffer();
}
