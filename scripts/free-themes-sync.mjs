#!/usr/bin/env node
// Copies the shared kit of the free themes (free-themes/_shared) into every theme folder, so each theme
// stays self-contained: it installs from its own folder or ZIP and needs nothing outside it.
//   node scripts/free-themes-sync.mjs          write the copies
//   node scripts/free-themes-sync.mjs --check  only report copies that differ (exit 1), e.g. in CI
// Mapping: _shared/components/* -> <theme>/components/shared/*, _shared/pages/* -> <theme>/pages/*,
// _shared/public/forms.js -> <theme>/public/<slug>/<slug>.js, _shared/public/plugins.css -> <theme>/public/<slug>/plugins.css. Edit the _shared files, never the copies.
// The themes that use the whole kit are listed in KIT_THEMES. MAC is an older port with its own markup: it takes only MAC_PARTS.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const freeThemesDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'free-themes');
export const KIT_THEMES = ['margin', 'press', 'folio', 'signal', 'ember', 'keystone', 'quire', 'beacon', 'counter', 'syllabus', 'commons', 'kindred', 'hearth', 'loupe', 'podium', 'garland', 'vita', 'cadence'];

const MAC_PARTS = ['components/Fields.astro', 'components/Pager.astro', 'components/anchors.ts', 'components/kit.ts', 'components/quotes.ts', 'pages/[...slug].astro'];

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

/** Every [source in _shared, copy in the theme] pair for one theme. */
export function kitCopies(slug, root = freeThemesDir) {
  const shared = join(root, '_shared');
  const theme = join(root, slug);
  if (slug === 'mac') return MAC_PARTS.map((part) => [join(shared, part), join(theme, part.replace('components/', 'components/shared/'))]);
  const pairs = [];
  for (const file of walk(join(shared, 'components'))) pairs.push([file, join(theme, 'components', 'shared', relative(join(shared, 'components'), file))]);
  for (const file of walk(join(shared, 'pages'))) pairs.push([file, join(theme, 'pages', relative(join(shared, 'pages'), file))]);
  pairs.push([join(shared, 'public', 'forms.js'), join(theme, 'public', slug, `${slug}.js`)]);
  pairs.push([join(shared, 'public', 'plugins.css'), join(theme, 'public', slug, 'plugins.css')]);
  return pairs;
}

function main() {
  const check = process.argv.includes('--check');
  const stale = [];
  for (const slug of [...KIT_THEMES, 'mac']) {
    for (const [from, to] of kitCopies(slug)) {
      const want = readFileSync(from);
      if (existsSync(to) && readFileSync(to).equals(want)) continue;
      if (check) {
        stale.push(relative(freeThemesDir, to));
      } else {
        mkdirSync(dirname(to), { recursive: true });
        writeFileSync(to, want);
        console.log(`updated ${relative(freeThemesDir, to)}`);
      }
    }
  }
  if (stale.length) {
    console.error(`free-themes: these copies differ from free-themes/_shared (run node scripts/free-themes-sync.mjs):\n  ${stale.join('\n  ')}`);
    process.exit(1);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
