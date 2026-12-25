// Checks every internal link and asset of the built website (homepage + docs, laid out as on the server).
// Usage (after `npm run build` in docs/site): node scripts/site-links.mjs
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const site = join(dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'site');
const roots = { '/docs/': join(site, 'dist'), '/': join(site, 'homepage') };
const fileFor = (url) => {
  const prefix = url.startsWith('/docs/') ? '/docs/' : '/';
  let file = join(roots[prefix], decodeURIComponent(url.slice(prefix.length)));
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
  return file;
};
// The marketplace and the theme demos are uploaded on their own and are not part of this build.
const external = (url) => ['/marketplace/', '/api/', '/theme/'].some((p) => url.startsWith(p));

const problems = [];
let checked = 0;
for (const [prefix, root] of Object.entries(roots)) {
  for (const entry of readdirSync(root, { recursive: true })) {
    if (!entry.endsWith('.html') || entry.endsWith('404.html')) continue;
    const page = prefix + relative(root, join(root, entry)).split(sep).join('/');
    // Links inside code samples are examples, not links.
    const html = readFileSync(join(root, entry), 'utf8').replace(/<(pre|code)\b[\s\S]*?<\/\1>/g, '');
    for (const [, target] of html.matchAll(/\s(?:href|src)="([^"]+)"/g)) {
      const url = new URL(target, `https://mayo.devyogesh.com${page}`);
      if (url.host !== 'mayo.devyogesh.com' || external(url.pathname)) continue;
      checked++;
      const file = fileFor(url.pathname);
      if (!existsSync(file)) problems.push(`${page} -> ${target} (missing)`);
      else if (url.hash && file.endsWith('.html') && !readFileSync(file, 'utf8').includes(`id="${decodeURIComponent(url.hash.slice(1))}"`))
        problems.push(`${page} -> ${target} (no such anchor)`);
    }
  }
}
console.log(`${checked} links checked, ${problems.length} broken`);
for (const p of [...new Set(problems)].slice(0, 30)) console.log(' ', p);
process.exitCode = problems.length ? 1 : 0;
