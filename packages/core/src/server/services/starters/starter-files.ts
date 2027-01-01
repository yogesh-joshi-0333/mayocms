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
    license: 'MIT',
    mayo: '>=0.1.0',
    manifestVersion: 2,
    entry: 'index.cjs',
    // Every capability must be declared; the admin approves this list on activation.
    permissions: ['hooks:save_post', 'hooks:the_content', 'rest:register'],
    // Declared routes are published in /api/v1/openapi.json while the plugin is active.
    api: {
      routes: [
        {
          method: 'GET',
          path: '/hello',
          summary: 'Say hello',
          access: 'public',
          response: {
            type: 'object',
            properties: { plugin: { type: 'string' }, ok: { type: 'boolean' } },
            required: ['plugin', 'ok'],
          },
        },
      ],
    },
  };
  return {
    'plugin.json': `${JSON.stringify(manifest, null, 2)}\n`,
    'index.cjs': `// @ts-check\n/**\n * Mayo plugin: ${slug}\n * Runs in a sandboxed process; see docs/extension-api.md for ctx, hooks and permissions.\n * Editor autocomplete and type checks come from 'mayocms/plugin'.\n */\n/** @type {import('mayocms/plugin').MayoPlugin} */\nmodule.exports = {\n  register(ctx) {\n    // Action: react to events (permission: hooks:save_post)\n    ctx.hooks.on('save_post', async (payload) => {\n      console.log('[${slug}] post saved:', payload.postId);\n    });\n\n    // Filter: change content before it is shown (permission: hooks:the_content)\n    ctx.filters.on('the_content', async (html) => html);\n\n    // REST route: GET /api/v1/${slug}/hello (permission: rest:register)\n    const router = ctx.createRouter();\n    router.get('/hello', (_req, res) => res.json({ plugin: '${slug}', ok: true }));\n    ctx.mountApiRouter('/', router);\n  },\n};\n`,
    'README.md': `# ${slug}\n\nA Mayo plugin.\n\n1. Edit \`index.cjs\`; declare every capability you use in \`plugin.json\` → \`permissions\`.\n2. Activate it in Admin → Plugins (you approve its permissions).\n3. Test: \`GET /api/v1/${slug}/hello\`.\n4. Before sharing: \`mayo plugin:check .\`, \`mayo plugin:certify .\` (marketplace readiness), \`mayo plugin:types .\` (types from plugin.json); then zip this folder and upload it in Admin → Plugins.\n\nReference: docs/extension-api.md (Plugins).\n`,
  };
}

/** Controller for routes.ts (see docs/developer-guide.md). */
export function starterControllerFile(name: string): string {
  return `import type { ControllerContext } from 'mayocms';

// Route it in routes.ts, e.g. { method: 'GET', path: '/hello', controller: '${name}.index' }
export default class ${name} {
  async index(ctx: ControllerContext) {
    const posts = await ctx.theme.getPosts({ limit: 5, viewer: ctx.viewer });
    return ctx.json({ posts: posts.map((p) => ({ title: p.title, url: p.url })) });
  }
}
`;
}

/** Route middleware for routes.ts (see docs/developer-guide.md). */
export function starterMiddlewareFile(name: string): string {
  return `import type { ControllerContext } from 'mayocms';

// Use it in routes.ts: middleware: ['${name}']. Call next() to continue, or respond to stop.
export default async function ${name}(ctx: ControllerContext, next: () => Promise<void>) {
  if (!ctx.user) return ctx.redirect(\`/login?next=\${encodeURIComponent(ctx.req.originalUrl)}\`);
  await next();
}
`;
}

/** View template rendered with ctx.render() (see docs/developer-guide.md). */
export function starterViewFile(name: string): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>{{title}}</title>
  </head>
  <body>
    <!-- views/${name}.html: {{key}} is HTML-escaped, {{{key}}} is inserted as-is (only for trusted HTML). -->
    <h1>{{title}}</h1>
  </body>
</html>
`;
}

/** Working Astro source theme (see docs/extension-api.md, Astro themes). */
export function starterAstroThemeFiles(slug: string): Record<string, string> {
  const manifest = {
    slug,
    name: slug,
    version: '1.0.0',
    description: `Custom Mayo Astro theme: ${slug}`,
    author: 'Developer',
    type: 'astro',
    mayo: '>=0.1.0',
  };

  return {
    'theme.json': `${JSON.stringify(manifest, null, 2)}\n`,
    'layouts/Base.astro': `---
import { getMenu, getSite, renderWidgets } from 'mayocms/theme';
import MayoHead from 'mayocms/theme/components/MayoHead.astro';
import MayoFooter from 'mayocms/theme/components/MayoFooter.astro';

interface Props {
  title?: string;
  description?: string;
  type?: 'website' | 'article';
  publishedAt?: string | null;
  authorName?: string;
}

const site = await getSite();
const menu = await getMenu('header');
const sidebar = await renderWidgets('sidebar');
const footerWidgets = await renderWidgets('footer');
const { title = site.title, description = site.tagline, type = 'website', publishedAt, authorName } = Astro.props;
---
<!doctype html>
<html lang={site.locale || 'en'}>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <MayoHead title={title} description={description} type={type} publishedAt={publishedAt} authorName={authorName} />
    <link rel="stylesheet" href="/style.css" />
  </head>
  <body style={\`--accent: \${site.color || '#2563eb'};\`}>
    <header class="site-header">
      <div class="container header-inner">
        <a class="brand" href="/">{site.title}</a>
        <nav aria-label="Main navigation">
          <ul class="nav-list">
            {menu.map((item) => (
              <li>
                <a href={item.href}>{item.label}</a>
                {item.children && item.children.length > 0 && (
                  <ul class="sub-menu">
                    {item.children.map((child) => (
                      <li><a href={child.href}>{child.label}</a></li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        </nav>
        <form class="site-search" action="/search" method="get" role="search">
          <input type="search" name="q" placeholder="Search..." aria-label="Search this site" />
        </form>
      </div>
    </header>
    <div class:list={['container', sidebar && 'with-sidebar']}>
      <main>
        <slot />
      </main>
      {sidebar && <aside aria-label="Sidebar" set:html={sidebar} />}
    </div>
    <footer class="container site-footer">
      {footerWidgets && <div class="footer-widgets" set:html={footerWidgets} />}
      <p>{site.title} — Powered by Mayo</p>
      <MayoFooter />
    </footer>
  </body>
</html>
`,
    'components/PostCard.astro': `---
import { formatSiteDate, getSite, type ThemePost } from 'mayocms/theme';

interface Props {
  post: Pick<ThemePost, 'title' | 'url' | 'excerpt' | 'publishedAt'>;
}

const { post } = Astro.props;
const site = await getSite();
---
<article class="post-card">
  <h2><a href={post.url}>{post.title}</a></h2>
  {post.publishedAt && <time datetime={post.publishedAt}>{formatSiteDate(post.publishedAt, site)}</time>}
  {post.excerpt && <p>{post.excerpt}</p>}
</article>
`,
    'components/Comments.astro': `---
import { formatSiteDate, getComments, getSite, threadComments } from 'mayocms/theme';

interface Props {
  postId: string;
  /** Whether visitors may write (post.commentsOpen). */
  open: boolean;
}

const { postId, open } = Astro.props;
const site = await getSite();
const comments = threadComments(await getComments(postId, { cookie: Astro.request.headers.get('cookie') }));
---
{(open || comments.length > 0) && (
  <section class="comments" id="comments">
    <h2>Comments ({comments.length})</h2>
    {comments.map(({ comment, depth }) => (
      <article class="comment" id={\`comment-\${comment.id}\`} style={\`margin-left: \${depth * 1.5}rem;\`}>
        <p><strong>{comment.authorName}</strong> <time datetime={comment.createdAt}>{formatSiteDate(comment.createdAt, site)}</time></p>
        <p>{comment.content}</p>
      </article>
    ))}
    {open && (
      <form class="comment-form" data-comment-form={postId}>
        <h3>Leave a comment</h3>
        <label>Name <input type="text" name="authorName" required maxlength="100" autocomplete="name" /></label>
        <label>Email (not shown) <input type="email" name="authorEmail" required autocomplete="email" /></label>
        <label>Comment <textarea name="content" rows="4" required></textarea></label>
        <input class="hp" type="text" name="_hp" tabindex="-1" autocomplete="off" aria-hidden="true" />
        <button type="submit">Post comment</button>
        <p role="status" data-comment-status></p>
      </form>
    )}
  </section>
)}

<script>
  document.querySelectorAll<HTMLFormElement>('form[data-comment-form]').forEach((form) => {
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const status = form.querySelector<HTMLElement>('[data-comment-status]');
      const say = (text: string) => { if (status) status.textContent = text; };
      try {
        const res = await fetch('/api/v1/comments', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...Object.fromEntries(new FormData(form)), postId: form.dataset.commentForm }),
        });
        const json = await res.json();
        say(res.ok ? json.data.message : json.error?.message ?? 'Could not post your comment.');
        if (res.ok) form.reset();
      } catch {
        say('Could not reach the site. Check your connection and try again.');
      }
    });
  });
</script>
`,
    'templates/index.astro': `---
import { getPosts, getSite } from 'mayocms/theme';
import Base from '../layouts/Base.astro';
import PostCard from '../components/PostCard.astro';

const site = await getSite();
const posts = await getPosts({ type: 'post', limit: 6 });
---
<Base title={site.title} description={site.tagline}>
  <section class="hero">
    <h1>{site.title}</h1>
    {site.tagline && <p class="tagline">{site.tagline}</p>}
  </section>
  <section class="post-grid">
    {posts.map((post) => <PostCard post={post} />)}
  </section>
</Base>
`,
    'templates/single.astro': `---
import { formatSiteDate, getPost, getSite, renderContent } from 'mayocms/theme';
import Base from '../layouts/Base.astro';
import Comments from '../components/Comments.astro';

const { post: routePost, route } = Astro.props as {
  post?: { slug: string; postTypeSlug?: string; title?: string };
  route?: { slugOrType?: string };
};
// Pass the cookie so signed-in members get the full post; everyone else gets it locked.
const viewer = { cookie: Astro.request.headers.get('cookie') };
const post = routePost ? await getPost(routePost.postTypeSlug ?? route?.slugOrType ?? 'post', routePost.slug, viewer) : null;
const site = await getSite();
const signIn = \`/login?next=\${encodeURIComponent(Astro.url.pathname)}\`;
---
<Base
  title={post?.seoTitle || post?.title || 'Post'}
  description={post?.seoDescription || post?.excerpt || undefined}
  type="article"
  publishedAt={post?.publishedAt}
  authorName={post?.author}
>
  {post?.designLayout ? (
    <div class="mayo-designed" set:html={renderContent(post)} />
  ) : post ? (
    <article class="single-post">
      <h1>{post.title}</h1>
      {post.publishedAt && <time datetime={post.publishedAt}>{formatSiteDate(post.publishedAt, site)}</time>}
      {post.locked ? (
        <div class="members-lock">
          {post.excerpt && <p>{post.excerpt}</p>}
          <p><a href={signIn}>Sign in to read</a></p>
        </div>
      ) : (
        <div class="prose" set:html={renderContent(post)} />
      )}
    </article>
  ) : (
    <p>Post not found.</p>
  )}
  {post && !post.locked && <Comments postId={post.id} open={post.commentsOpen ?? false} />}
</Base>
`,
    'templates/page.astro': `---
import { getPost, renderContent } from 'mayocms/theme';
import Base from '../layouts/Base.astro';

const { post: routePage } = Astro.props as { post?: { slug: string } };
const page = routePage ? await getPost('page', routePage.slug, { cookie: Astro.request.headers.get('cookie') }) : null;
const signIn = \`/login?next=\${encodeURIComponent(Astro.url.pathname)}\`;
---
<Base
  title={page?.seoTitle || page?.title || 'Page'}
  description={page?.seoDescription || page?.excerpt || undefined}
>
  {page?.designLayout ? (
    <div class="mayo-designed" set:html={renderContent(page)} />
  ) : page ? (
    <article class="single-page">
      <h1>{page.title}</h1>
      {page.locked ? (
        <div class="members-lock">
          {page.excerpt && <p>{page.excerpt}</p>}
          <p><a href={signIn}>Sign in to read</a></p>
        </div>
      ) : (
        <div class="prose" set:html={renderContent(page)} />
      )}
    </article>
  ) : (
    <p>Page not found.</p>
  )}
</Base>
`,
    'templates/archive.astro': `---
import { getPosts, type ThemePost } from 'mayocms/theme';
import Base from '../layouts/Base.astro';
import PostCard from '../components/PostCard.astro';

interface Props {
  archive?: { slug: string; pluralName: string; description: string | null };
  term?: { taxonomy: string; slug: string; name: string };
  query?: string;
  posts?: Array<{ title: string; slug: string; postTypeSlug?: string; excerpt: string | null; publishedAt: string | null }>;
}

const { archive, term, query, posts: rawPosts = [] } = Astro.props;
const heading = term ? term.name : archive ? archive.pluralName : query ? \`Search: \${query}\` : 'Archive';
const posts: Array<Pick<ThemePost, 'title' | 'url' | 'excerpt' | 'publishedAt'>> =
  archive && !term && !query
    ? await getPosts({ type: archive.slug, limit: 20 })
    : rawPosts.map((p) => ({
        title: p.title,
        url: p.postTypeSlug === 'page' ? \`/\${p.slug}\` : \`/\${p.postTypeSlug ?? 'post'}/\${p.slug}\`,
        excerpt: p.excerpt,
        publishedAt: p.publishedAt,
      }));
---
<Base title={heading}>
  <h1>{heading}</h1>
  {archive?.description && <p>{archive.description}</p>}
  <section class="post-grid">
    {posts.map((post) => <PostCard post={post} />)}
  </section>
</Base>
`,
    'templates/404.astro': `---
import Base from '../layouts/Base.astro';
---
<Base title="Page Not Found">
  <section class="not-found">
    <h1>404 — Page Not Found</h1>
    <p>The page you are looking for does not exist.</p>
    <p><a href="/">Return home</a></p>
  </section>
</Base>
`,
    'public/style.css': `:root {
  --accent: #2563eb;
  --text: #111827;
  --muted: #6b7280;
  --border: #e5e7eb;
}

body {
  font-family: system-ui, -apple-system, sans-serif;
  margin: 0;
  color: var(--text);
  line-height: 1.6;
}

*,
*::before,
*::after {
  box-sizing: border-box;
}

.container {
  width: 100%;
  max-width: 1040px;
  margin: 0 auto;
  padding: 1.25rem;
}

.with-sidebar {
  display: grid;
  gap: 2rem;
}

@media (min-width: 860px) {
  .with-sidebar {
    grid-template-columns: minmax(0, 1fr) 260px;
  }
}

main {
  min-width: 0;
}

main a,
aside a {
  color: var(--accent);
}

aside ul {
  margin: 0;
  padding-left: 1.1rem;
}

main img {
  max-width: 100%;
  height: auto;
}

h1 {
  line-height: 1.2;
  margin: 0.5rem 0 0.75rem;
}

.tagline,
time {
  color: var(--muted);
}

.hero {
  margin-bottom: 1.5rem;
}

.prose {
  margin-top: 1.25rem;
  max-width: 70ch;
}

.prose > * + * {
  margin-top: 1rem;
}

.site-header {
  border-bottom: 1px solid var(--border);
}

.header-inner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 0.75rem 1.25rem;
}

.brand {
  font-weight: 700;
  color: var(--accent);
  text-decoration: none;
}

.nav-list {
  list-style: none;
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem 1rem;
  margin: 0;
  padding: 0;
}

.nav-list ul {
  list-style: none;
  padding-left: 0.75rem;
}

input,
select,
textarea {
  font: inherit;
  width: 100%;
  padding: 0.5rem 0.75rem;
  border: 1px solid #8b929e;
  border-radius: 8px;
}

input[type='checkbox'],
input[type='radio'] {
  width: auto;
}

.mayo-form {
  max-width: 36rem;
}

.mayo-form fieldset {
  margin: 1rem 0;
  padding: 0;
  border: 0;
}

.site-search input {
  width: 160px;
}

.comments {
  margin-top: 2.5rem;
}

.comment {
  padding: 0.75rem 1rem;
  margin-bottom: 0.75rem;
  border: 1px solid var(--border);
  border-radius: 8px;
}

.comment p {
  margin: 0;
  overflow-wrap: anywhere;
}

.comment-form {
  display: grid;
  gap: 0.75rem;
}

.mayo-form button,
.comment-form button {
  justify-self: start;
  font: inherit;
  font-weight: 600;
  padding: 0.6rem 1.25rem;
  border: 1px solid var(--text);
  border-radius: 8px;
  background: var(--text);
  color: #fff;
  cursor: pointer;
}

.hp {
  position: absolute;
  left: -9999px;
}

.footer-widgets {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: 1.5rem;
}

.nav-list a {
  color: var(--text);
  text-decoration: none;
}

.nav-list a:hover {
  color: var(--accent);
}

.post-grid {
  display: grid;
  gap: 1.25rem;
}

.post-card {
  padding: 1rem;
  border: 1px solid var(--border);
  border-radius: 8px;
}

.post-card h2 {
  margin-top: 0;
}

.post-card a {
  color: var(--accent);
  text-decoration: none;
}

.site-footer {
  border-top: 1px solid var(--border);
  color: var(--muted);
  font-size: 0.875rem;
  margin-top: 2rem;
}
`,
    'README.md': `# ${slug}

An Astro source theme for Mayo.

## Folder Map

- \`theme.json\` — Theme manifest (\`"type": "astro"\`)
- \`layouts/Base.astro\` — Shared layout using \`<MayoHead />\` and \`<MayoFooter />\`
- \`templates/\` — WordPress-style hierarchy (\`index\`, \`single\`, \`page\`, \`archive\`, \`404\`)
- \`components/\` — Reusable Astro components
- \`public/\` — Static files served at \`/\`

## Data API (\`mayocms/theme\`)

| Function | Purpose |
|---|---|
| \`getSite()\` | Site title, tagline, brandName, color, logoUrl, locale |
| \`getMenu(location)\` | Nested header/footer menu items |
| \`getPosts(query)\` | Published posts (limit clamped 1–100; pass \`viewer\` to unlock members posts) |
| \`getPost(type, slug, viewer?)\` | Single published post or page |
| \`search(query, limit, viewer?)\` | Full-text search |
| \`getComments(postId, viewer?)\` | Approved comments (a members-only or password post: only for a viewer who may read it) |
| \`resolveRoute(url, viewer?)\` | Route resolution for custom routers |
| \`renderContent(post)\` | Sanitised HTML content |

Members-only posts come back with \`locked: true\`, \`html: ''\` and \`fields: {}\` unless \`viewer\` is
\`{ cookie: Astro.request.headers.get('cookie') }\` from a signed-in member (or \`{ isMember: true }\`).
Show the excerpt and a sign-in link when \`post.locked\` is true.

## Development & Shipping

- Run \`mayo dev\` for live reload while editing theme files.
- Run \`mayo theme:build . --out ${slug}.zip\` to prebuild an \`astro-ssr\` ZIP for small hosts.
- **Trust note:** Astro themes execute server code on your Mayo instance. Only install themes from trusted authors.
`,
  };
}

/** ZIP with the files inside a "<slug>/" folder (the format Admin → Upload accepts). */
export function zipFolder(slug: string, files: Record<string, string>): Buffer {
  const zip = new AdmZip();
  for (const [path, content] of Object.entries(files)) zip.addFile(`${slug}/${path}`, Buffer.from(content, 'utf8'));
  return zip.toBuffer();
}

export function starterZip(kind: 'theme' | 'astro-theme' | 'plugin', slug: string): Buffer {
  return zipFolder(slug, kind === 'astro-theme' ? starterAstroThemeFiles(slug) : kind === 'theme' ? starterThemeFiles(slug) : starterPluginFiles(slug));
}

/**
 * "Custom code" for a no-code route: a sandboxed plugin with one `ctx.routes.action` handler and only
 * the `routes:action` permission. The admin uploads and approves it, then picks "<slug>/<action>" as the route's action.
 */
export function routePluginFiles(slug: string, route: { method: string; path: string }, action = 'handle'): Record<string, string> {
  const manifest = {
    slug,
    name: slug,
    version: '1.0.0',
    description: `Custom code for the route ${route.method} ${route.path}`,
    author: 'Developer',
    entry: 'index.cjs',
    permissions: ['routes:action'],
  };
  const where = JSON.stringify(`${route.method} ${route.path}`);
  return {
    'plugin.json': `${JSON.stringify(manifest, null, 2)}\n`,
    'index.cjs': `// @ts-check
/**
 * Custom code for the no-code route ${where.slice(1, -1).replace(/\*\//g, '* /')}.
 * Runs in Mayo's plugin sandbox (no file system or network; 1 second per request).
 * See docs/extension-api.md (ctx.routes.action) for what you can return.
 */
/** @type {import('mayocms/plugin').MayoPlugin} */
module.exports = {
  register(ctx) {
    ctx.routes.action(${JSON.stringify(action)}, async (request) => {
      // request: { method, path, params, query, body, viewer: { isMember, roleId } }
      if (request.query.format === 'json') {
        return { json: { route: ${where}, params: request.params, member: request.viewer.isMember } };
      }
      // HTML is sanitised (no scripts or event handlers). Escape anything that comes from the visitor.
      const name = String(Object.values(request.params)[0] || 'world').replace(/[^a-z0-9-]/gi, '');
      return { html: '<h1>Hello ' + name + '</h1><p>Edit index.cjs to change this page.</p>' };
      // Or: return { status: 404, json: { error: 'Not found' } };  return { redirect: '/somewhere' };
    });
  },
};
`,
    'README.md': `# ${slug}\n\nCustom code for the route \`${route.method} ${route.path}\`.\n\n1. Edit \`index.cjs\`.\n2. Upload this ZIP in Admin → Plugins and activate it (approve \`routes:action\`).\n3. In Admin → Routes, edit the route: action "Plugin action", choose \`${slug}/${action}\`.\n\nReference: docs/extension-api.md (ctx.routes.action).\n`,
  };
}
