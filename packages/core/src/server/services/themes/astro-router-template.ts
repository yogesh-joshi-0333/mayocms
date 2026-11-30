/**
 * @module services/themes/astro-router-template.ts
 * @description Source of the generated `[...slug].astro` page for an Astro theme build.
 * Every path written into that file is a file URL, so Windows backslashes never appear.
 */

import { pathToFileURL } from 'node:url';

export function routerPageSource(opts: { defaultTemplatesDir: string }): string {
  const fallbackDir = pathToFileURL(opts.defaultTemplatesDir).href;
  return `---
import { getTemplateCandidates, resolveRoute } from 'mayocms/theme';

const themeTemplates = import.meta.glob('../templates/*.astro');
const fallbackDir = ${JSON.stringify(fallbackDir)};
const route = await resolveRoute(Astro.url);
const names = [...getTemplateCandidates(route.kind, route.slugOrType), 'index'];
let Template = null;
let templateName = names[names.length - 1] ?? route.kind;
for (const name of names) {
  const load = themeTemplates[\`../templates/\${name}.astro\`];
  if (!load) continue;
  const mod = await load();
  Template = mod.default;
  templateName = name;
  break;
}
Astro.response.headers.set('X-Mayo-Template', String(templateName));
if (route.status === 404) Astro.response.status = 404;
---

{
  Template ? (
    <Template route={route} post={route.post} page={route.post} items={route.posts ?? []} query={route.query ?? ''} archive={route.archive} />
  ) : (
    <main data-mayo-fallback={fallbackDir}>
      <h1>{route.post?.title ?? route.archive?.pluralName ?? route.kind}</h1>
    </main>
  )
}
`;
}
