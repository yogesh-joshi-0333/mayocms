import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { ThemeManifestSchema } from '../../src/server/services/themes/theme-service.js';
import { scanPackageSecurity } from '../../src/server/services/shared/security-scanner.js';
import { headingAnchors, slugifyHeading } from '../../../../free-themes/_shared/components/anchors.js';
import { toQuestions, toQuotes } from '../../../../free-themes/_shared/components/quotes.js';
import { firstDishes, parseDish, toMenu } from '../../../../free-themes/ember/components/menu.js';
import { MAX_PAGES, pathOf, placeOf, readingOrder, toSections } from '../../../../free-themes/quire/components/docs.js';
import { phoneOf, toAreas, toPhone, toServices } from '../../../../free-themes/keystone/components/service.js';
import { parsePrice, toFeatures, toPlans } from '../../../../free-themes/beacon/components/landing.js';
import { isProduct, orderHref, parsePrice as parseShopPrice, toProduct, toPromises, withoutProductParts } from '../../../../free-themes/counter/components/shop.js';
import { joinHref, parsePrice as parseMembershipPrice, planSlug, toPerks, toPlans as toMembershipPlans } from '../../../../free-themes/commons/components/membership.js';
import { amountValue, firstButton, giveHref, parseFigure, toAmounts, toImpact, toProgrammes, withoutAmounts } from '../../../../free-themes/kindred/components/cause.js';
import { isGone, isListing, keyFacts, parseFact as parseListingFact, parseListingPrice, toAreas as toListingAreas, toListing, viewingHref, withoutListingParts } from '../../../../free-themes/hearth/components/property.js';
import { enrolHref, isCourse, lessonCount, parseCoursePrice, parseFact, toCourse, toOutline, withoutCourseParts } from '../../../../free-themes/syllabus/components/course.js';
import { parseShotFact, photoCount, photosOf, toShot, withoutShotParts } from '../../../../free-themes/loupe/components/shot.js';
import { firstButton as firstTicketButton, parseEventFact, parseSession, parseTicketPrice, sessionCount, ticketHref, toEventFacts, toSchedule, toSpeakers, toSponsors, toTickets, withoutEventFacts } from '../../../../free-themes/podium/components/event.js';
import { parseEventFact as parseWeddingFact, parseSession as parseMoment, sessionCount as momentCount, toEventFacts as toWeddingFacts, toParty, toSchedule as toTheDay, withoutEventFacts as withoutWeddingFacts } from '../../../../free-themes/garland/components/wedding.js';
import { audioOf, listenLinksOf, parseFact as parseEpisodeFact, toAudio, toFacts, withoutEpisodeParts } from '../../../../free-themes/cadence/components/episode.js';
import { contactLinksOf, isPeriod, splitTitle, toContactLink, toEntries, toSkillGroups } from '../../../../free-themes/vita/components/resume.js';

// The free MIT theme collection in free-themes/: every theme must install from a source ZIP and build
// on activation (rendering is checked in tests/e2e/theme-<slug>.e2e.ts). These checks need no build:
// valid manifest, own licence, the imports a theme may use, files that exist, no inline scripts (CSP
// script-src 'self'), nothing loaded from another host (no web fonts, no trackers), dark mode, and a
// clean security scan.
const freeThemes = resolve(import.meta.dirname, '../../../../free-themes');
// Themes written for the collection (MAC is an older port with its own licence file and a Tailwind build).
const COLLECTION = ['margin', 'press', 'folio', 'signal', 'ember', 'keystone', 'quire', 'beacon', 'counter', 'syllabus', 'commons', 'kindred', 'hearth', 'loupe', 'podium', 'garland', 'vita', 'cadence'];
// Files every collection theme shares: edited once in free-themes/_shared and copied into each theme by
// scripts/free-themes-sync.mjs (an uploaded theme must stay self-contained, so the copies are committed).
const SHARED = join(freeThemes, '_shared');
const SYNC = resolve(freeThemes, '..', 'scripts', 'free-themes-sync.mjs');
const TEMPLATES = ['index', 'single', 'page', 'archive', 'search', '404'];

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

describe('free themes collection', () => {
  it('lists every theme folder of the collection', () => {
    const folders = readdirSync(freeThemes).filter((n) => statSync(join(freeThemes, n)).isDirectory() && existsSync(join(freeThemes, n, 'theme.json')));
    for (const slug of COLLECTION) expect(folders).toContain(slug);
  });

  it('keeps the shared kit in sync (scripts/free-themes-sync.mjs --check)', () => {
    const res = spawnSync(process.execPath, [SYNC, '--check'], { encoding: 'utf8' });
    expect(res.stderr).toBe('');
    expect(res.status).toBe(0);
  });

  it('the kit router keeps what the core router does for locked posts and SEO (U34)', () => {
    const kit = readFileSync(join(SHARED, 'pages', '[...slug].astro'), 'utf8');
    const core = readFileSync(resolve(import.meta.dirname, '../../src/server/services/themes/astro-router-template.ts'), 'utf8');
    for (const [name, src] of [['kit router', kit], ['core router', core]] as const) {
      expect(src, `${name}: mayoLock`).toContain('mayoLock');
      expect(src, `${name}: password in the cache rule`).toMatch(/visibility === 'password'/);
      expect(src, `${name}: getRouteSeo`).toContain('getRouteSeo');
    }
  });

  for (const slug of COLLECTION) {
    describe(slug, () => {
      const dir = join(freeThemes, slug);
      const files = walk(dir);
      const source = files.filter((f) => ['.astro', '.ts'].includes(extname(f)));

      it('links to the cart page while a plugin serves it', () => {
        const header = readFileSync(join(dir, 'components', 'Header.astro'), 'utf8');
        expect(header).toMatch(/CartLink|hasPluginPage\('\/cart'\)/);
      });

      it('carries an unchanged copy of every free-themes/_shared file', () => {
        const pairs: Array<[string, string]> = [
          ...walk(join(SHARED, 'components')).map((f): [string, string] => [f, join(dir, 'components', 'shared', relative(join(SHARED, 'components'), f))]),
          ...walk(join(SHARED, 'pages')).map((f): [string, string] => [f, join(dir, 'pages', relative(join(SHARED, 'pages'), f))]),
          [join(SHARED, 'public', 'forms.js'), join(dir, 'public', slug, `${slug}.js`)],
          [join(SHARED, 'public', 'plugins.css'), join(dir, 'public', slug, 'plugins.css')],
        ];
        for (const [from, to] of pairs) {
          expect(existsSync(to), `${relative(freeThemes, to)} missing`).toBe(true);
          expect(readFileSync(to, 'utf8'), `${relative(freeThemes, to)} differs from _shared`).toBe(readFileSync(from, 'utf8'));
        }
        // No leftover private copy of a shared component next to the kit.
        for (const f of readdirSync(join(SHARED, 'components'))) expect(existsSync(join(dir, 'components', f)), `components/${f}`).toBe(false);
      });

      it('styles the cookie banner Mayo builds for a consent plugin, with its own tokens', () => {
        // The banner markup comes from core (services/plugins/consent.ts); the theme must load the
        // shared plugins.css and define every token it uses, so the banner follows light and dark mode.
        const layout = readFileSync(join(dir, 'layouts', 'Base.astro'), 'utf8');
        expect(layout).toContain(`<link rel="stylesheet" href="/${slug}/plugins.css" />`);
        const pluginsCss = readFileSync(join(dir, 'public', slug, 'plugins.css'), 'utf8');
        for (const cls of ['.mayo-consent ', '.mayo-consent-text', '.mayo-consent-actions', '.mayo-consent button[value="accepted"]', '.mayo-consent-settings']) {
          expect(pluginsCss, cls).toContain(cls);
        }
        const themeCss = readFileSync(join(dir, 'public', slug, `${slug}.css`), 'utf8');
        for (const m of pluginsCss.matchAll(/var\((--[a-z-]+)\)/g)) expect(themeCss, `${slug}.css defines ${m[1]}`).toContain(`${m[1]}:`);
      });

      it('has a valid manifest, README and MIT licence', () => {
        const raw = JSON.parse(readFileSync(join(dir, 'theme.json'), 'utf8')) as Record<string, unknown>;
        const manifest = ThemeManifestSchema.parse(raw);
        expect(manifest.slug).toBe(slug);
        expect(manifest.type).toBe('astro');
        expect(manifest.mayo).toBeTruthy();
        expect(raw.license).toBe('MIT');
        expect(raw.tags).toContain('free');
        expect(readFileSync(join(dir, 'LICENSE'), 'utf8')).toMatch(/^MIT License/);
        const readme = readFileSync(join(dir, 'README.md'), 'utf8');
        expect(readme).toContain(`free-themes/${slug}`);
      });

      it('has its own router and every template of the hierarchy', () => {
        expect(existsSync(join(dir, 'pages', '[...slug].astro'))).toBe(true);
        for (const t of TEMPLATES) expect(existsSync(join(dir, 'templates', `${t}.astro`)), `templates/${t}.astro`).toBe(true);
      });

      it('imports only mayocms/theme, astro and its own files', () => {
        for (const file of source) {
          const text = readFileSync(file, 'utf8');
          for (const m of text.matchAll(/^\s*import\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/gm)) {
            const spec = m[1]!;
            if (spec.startsWith('.')) {
              const target = resolve(dirname(file), spec);
              const found = [target, `${target}.ts`, `${target}.astro`].some((p) => existsSync(p) && statSync(p).isFile());
              expect(found, `${file}: ${spec}`).toBe(true);
              expect(target.startsWith(dir), `${file}: ${spec} leaves the theme`).toBe(true);
            } else {
              expect(spec === 'mayocms/theme' || spec.startsWith('mayocms/theme/components/') || spec === 'astro', `${file}: ${spec}`).toBe(true);
            }
          }
        }
      });

      it('has no inline scripts and loads nothing from another host', () => {
        for (const file of files.filter((f) => ['.astro', '.css', '.js', '.ts'].includes(extname(f)))) {
          const text = readFileSync(file, 'utf8');
          for (const tag of text.match(/<script\b[^>]*>/g) ?? []) {
            expect(tag, `${file}: inline script`).toMatch(/\ssrc="\/[^"]+"/);
          }
          expect(text, `${file}: external URL`).not.toMatch(/https?:\/\//);
          expect(text, `${file}: protocol-relative URL`).not.toMatch(/["'(]\/\/[a-z0-9]/i);
          expect(text, `${file}: @import`).not.toMatch(/@import/);
          expect(text, `${file}: @font-face`).not.toMatch(/@font-face/);
        }
        // Static files referenced from the layout exist under public/.
        for (const file of source) {
          for (const m of readFileSync(file, 'utf8').matchAll(/(?:href|src)="(\/[a-z0-9-]+\/[^"]+\.(?:css|js|svg|png|jpg|webp))"/g)) {
            expect(existsSync(join(dir, 'public', ...m[1]!.split('/').filter(Boolean))), `${file}: ${m[1]}`).toBe(true);
          }
        }
      });

      it('supports dark mode, reduced motion and visible focus', () => {
        const css = files.filter((f) => extname(f) === '.css').map((f) => readFileSync(f, 'utf8')).join('\n');
        expect(css).toMatch(/@media \(prefers-color-scheme: dark\)/);
        expect(css).toMatch(/prefers-reduced-motion/);
        expect(css).toMatch(/:focus-visible/);
        const layout = source.map((f) => readFileSync(f, 'utf8')).join('\n');
        expect(layout).toContain('class="skip-link" href="#main"');
        expect(layout).toContain('<main id="main"');
        expect(layout).toContain('name="color-scheme" content="light dark"');
      });

      it('passes the security scanner (only browser fetch to Mayo\'s own API is flagged)', () => {
        const report = scanPackageSecurity(dir, 'theme');
        expect(report.status).not.toBe('blocked');
        for (const f of report.findings) {
          expect(f.severity, `${f.file}: ${f.rule}`).toBe('warning');
          expect(`${f.file} ${f.rule}`).toMatch(/^public[\\/][a-z0-9-]+[\\/][a-z0-9-]+\.js NETWORK_FETCH$/);
          // Same-origin calls only: every fetch() goes to a path on this site.
          const js = readFileSync(join(dir, f.file), 'utf8');
          for (const call of js.match(/fetch\(\s*[^,)]+/g) ?? []) expect(call).toMatch(/^fetch\(\s*url$/);
          for (const m of js.matchAll(/(?<!function )submit\([^,]+,\s*([^,]+),/g)) expect(m[1]).toMatch(/^'\/api\/v1\//);
        }
      });
    });
  }

  it('mac invents no customers, numbers or articles, and carries no company logos', () => {
    const macDir = join(freeThemes, 'mac');
    const files = walk(macDir);
    for (const f of files) expect(f, 'demo pictures of people, brands and work').not.toMatch(/(brand|avatar|case)-\d/);
    const source = files.filter((f) => ['.astro', '.ts'].includes(extname(f))).map((f) => readFileSync(f, 'utf8')).join('\n');
    expect(source).not.toMatch(/Basecamp|Afterpay|\bMaze\b|230\+|'920'|youtube\.com/i);
    expect(source).not.toMatch(/\bdemo\b/);
  });

  it('mac styles the cookie banner Mayo builds for a consent plugin, with tokens it defines', () => {
    // MAC is not on the shared kit (other tokens), so it carries its own banner rules in theme.css.
    const macDir = join(freeThemes, 'mac');
    const layout = readFileSync(join(macDir, 'layouts', 'Base.astro'), 'utf8');
    expect(layout).toContain('<link rel="stylesheet" href="/mac/theme.css" />');
    const themeCss = readFileSync(join(macDir, 'public', 'mac', 'theme.css'), 'utf8');
    for (const cls of ['.mayo-consent ', 'main ~ .mayo-consent', '.mayo-consent-text', '.mayo-consent-actions', '.mayo-consent button[value="accepted"]', '.mayo-consent-settings']) {
      expect(themeCss, cls).toContain(cls);
    }
    const banner = themeCss.slice(themeCss.indexOf('.mayo-consent'));
    const defined = themeCss + readFileSync(join(macDir, 'public', 'mac', 'template.css'), 'utf8') + readFileSync(join(macDir, 'components', 'lib.ts'), 'utf8');
    for (const m of banner.matchAll(/var\((--[a-z-]+)\)/g)) expect(defined, `MAC defines ${m[1]}`).toContain(`${m[1]}:`);
  });

  describe('shared heading anchors', () => {
    const h = (text: string, level = 2) => ({ type: 'heading', attrs: { level }, content: [{ type: 'text', text }] });

    it('slugs headings in any script and keeps repeats unique', () => {
      expect(slugifyHeading('  Install on Windows, macOS & Linux! ')).toBe('install-on-windows-macos-linux');
      expect(slugifyHeading('Über uns')).toBe('über-uns');
      expect(slugifyHeading('शुरुआत करें')).not.toBe('');
      expect(slugifyHeading('x'.repeat(80))).toHaveLength(60);
      expect(headingAnchors([
        h('Setup'),
        { type: 'paragraph', content: [{ type: 'text', text: 'Setup' }] },
        h('Setup', 3),
        h('Setup-2'),
        h('Setup'),
        h('***', 1),
        h('', 9),
        { type: 'heading', content: [{ type: 'text', text: 'Bold ' }, { type: 'text', text: 'part', marks: [{ type: 'bold' }] }] },
        null,
        'text',
      ])).toEqual([
        { id: 'setup', text: 'Setup', level: 2 },
        { id: 'setup-2', text: 'Setup', level: 3 },
        { id: 'setup-2-2', text: 'Setup-2', level: 2 },
        { id: 'setup-3', text: 'Setup', level: 2 },
        { id: 'section', text: '***', level: 2 },
        { id: 'section-2', text: '', level: 6 },
        { id: 'bold-part', text: 'Bold part', level: 2 },
      ]);
    });

    it('renders heading ids only when a theme asks for anchors', () => {
      const blocks = readFileSync(join(SHARED, 'components', 'Blocks.astro'), 'utf8');
      expect(blocks).toContain("anchors = false } = Astro.props");
      expect(blocks).toContain('<Tag class="blk-heading" id={id} set:html={');
    });
  });

  describe('signal (agency)', () => {
    const dir = join(freeThemes, 'signal');
    const read = (...p: string[]) => readFileSync(join(dir, ...p), 'utf8');

    it('reads client quotes from the mayo-faq plugin and ignores anything else', () => {
      expect(toQuotes(null)).toEqual([]);
      expect(toQuotes({ quote: 'x', name: 'y' })).toEqual([]);
      expect(toQuotes([
        { quote: '  Great work.  ', name: ' Asha ', role: 'CEO, North' },
        { quote: 'No name' },
        { quote: '', name: 'Empty' },
        { quote: 42, name: 'Number' },
        null,
        'text',
        { quote: 'Fast.', name: 'Ravi', role: '   ' },
        { quote: 'Third.', name: 'Mira', role: 7 },
        { quote: 'Fourth.', name: 'Over limit' },
      ])).toEqual([
        { quote: 'Great work.', name: 'Asha', role: 'CEO, North' },
        { quote: 'Fast.', name: 'Ravi', role: null },
        { quote: 'Third.', name: 'Mira', role: null },
      ]);
      expect(toQuotes([{ quote: 'a', name: 'b' }, { quote: 'c', name: 'd' }], 1)).toHaveLength(1);
    });

    it('wires the agency parts: contact page, services page, quotes and the contact band', () => {
      expect(read('components', 'lib.ts')).toContain("getPost('page', 'contact'");
      expect(read('components', 'lib.ts')).toContain("getPluginData('mayo-faq', 'testimonials'");
      expect(read('components', 'Services.astro')).toContain("getPost('page', 'services'");
      const index = read('templates', 'index.astro');
      for (const part of ['<Services />', '<Testimonials />', 'Start a project', 'See our work']) expect(index).toContain(part);
      expect(read('layouts', 'Base.astro')).toMatch(/<\/main>\s*<CtaBand \/>\s*<Footer \/>/);
    });
  });
  describe('ember (restaurant)', () => {
    const dir = join(freeThemes, 'ember');
    const read = (...p: string[]) => readFileSync(join(dir, ...p), 'utf8');
    const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
    const h = (text: string) => ({ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text }] });

    it('reads a priced line as a dish with every common separator and currency', () => {
      expect(parseDish('Lentil soup — 6.50')).toEqual({ name: 'Lentil soup', price: '6.50' });
      expect(parseDish('Flatbread ...... 4')).toEqual({ name: 'Flatbread', price: '4' });
      expect(parseDish('Masala dosa – ₹350')).toEqual({ name: 'Masala dosa', price: '₹350' });
      expect(parseDish('Pad thai - $12')).toEqual({ name: 'Pad thai', price: '$12' });
      expect(parseDish('Tarte tatin | 9 €')).toEqual({ name: 'Tarte tatin', price: '9 €' });
      expect(parseDish('Goulash\t1,200 Ft')).toEqual({ name: 'Goulash', price: '1,200 Ft' });
      for (const line of ['Red lentils, cumin, lemon.', 'Half-baked pie 6', 'Price on request', '— 5', '']) expect(parseDish(line)).toBeNull();
    });

    it('turns the menu page into sections with notes, dishes and descriptions', () => {
      const menu = toMenu([
        p('Our kitchen cooks with what the market brings.'),
        h('Starters'),
        p('Served until 3 pm.'),
        p('Lentil soup — 6.50'),
        p('Red lentils, cumin, lemon.'),
        { type: 'paragraph', content: [{ type: 'text', text: 'Flatbread ... 4' }, { type: 'hardBreak' }, { type: 'text', text: 'From the wood oven.' }] },
        { type: 'image', attrs: { src: '/uploads/a.webp' } },
        h('Drinks'),
        { type: 'bulletList', content: [
          { type: 'listItem', content: [p('Mint tea — 3')] },
          { type: 'listItem', content: [p('Lassi — 4')] },
        ] },
        h('Empty'),
        'junk',
        null,
      ]);
      expect(menu).toEqual([
        { title: null, note: 'Our kitchen cooks with what the market brings.', dishes: [] },
        { title: 'Starters', note: 'Served until 3 pm.', dishes: [
          { name: 'Lentil soup', price: '6.50', description: 'Red lentils, cumin, lemon.' },
          { name: 'Flatbread', price: '4', description: 'From the wood oven.' },
        ] },
        { title: 'Drinks', note: null, dishes: [
          { name: 'Mint tea', price: '3', description: null },
          { name: 'Lassi', price: '4', description: null },
        ] },
        { title: 'Empty', note: null, dishes: [] },
      ]);
      expect(firstDishes(menu, 3).map((d) => d.name)).toEqual(['Lentil soup', 'Flatbread', 'Mint tea']);
    });

    it('leaves a page without prices alone (shown as written)', () => {
      expect(toMenu([h('About'), p('We are a family kitchen.')])).toEqual([]);
      expect(toMenu(null)).toEqual([]);
      expect(toMenu({ type: 'doc' })).toEqual([]);
    });

    it('wires the restaurant parts: menu and visit pages, reservations, events, guest quotes', () => {
      const lib = read('components', 'lib.ts');
      for (const part of ["getPost('page', 'menu'", "getPost('page', 'reservations'", "getPluginPart('mayo-events', 'upcoming'", "getPluginData('mayo-faq', 'testimonials'"]) expect(lib).toContain(part);
      expect(read('components', 'Visit.astro')).toContain("getPost('page', 'visit'");
      expect(read('templates', 'page-menu.astro')).toContain('toMenu');
      const index = read('templates', 'index.astro');
      for (const part of ['<Highlights', '<Visit />', '<Events />', '<Guests />', 'Book a table', 'See the menu']) expect(index).toContain(part);
      expect(read('layouts', 'Base.astro')).toMatch(/<\/main>\s*<BookBand \/>\s*<Footer \/>/);
    });
  });

  describe('keystone (local service)', () => {
    const dir = join(freeThemes, 'keystone');
    const read = (...p: string[]) => readFileSync(join(dir, ...p), 'utf8');
    const t = (text: string, marks?: unknown[]) => ({ type: 'text', text, ...(marks ? { marks } : {}) });
    const p = (...content: unknown[]) => ({ type: 'paragraph', content: content.map((c) => (typeof c === 'string' ? t(c) : c)) });
    const h = (text: string) => ({ type: 'heading', attrs: { level: 2 }, content: [t(text)] });
    const ul = (...items: string[]) => ({ type: 'bulletList', content: items.map((i) => ({ type: 'listItem', content: [p(i)] })) });

    it('makes a safe tel: link from a phone number', () => {
      expect(toPhone('+44 20 7946 0958')).toEqual({ label: '+44 20 7946 0958', href: 'tel:+442079460958' });
      expect(toPhone('(555) 010-4477')).toEqual({ label: '(555) 010-4477', href: 'tel:5550104477' });
      expect(toPhone('tel:+91-98765-43210')).toEqual({ label: '+91-98765-43210', href: 'tel:+919876543210' });
      for (const bad of ['12345', '1234567890123456', 'call us', '']) expect(toPhone(bad)).toBeNull();
      expect(toPhone('javascript:alert(1) 0123456')?.href).toBe('tel:10123456');
    });

    it('finds the phone number on the contact page: a tel: link first, then phone-like text', () => {
      const link = (href: string) => [{ type: 'link', attrs: { href } }];
      expect(phoneOf([p('Open since 1998, call us on 020 7946 0958 any day.')])).toEqual({ label: '020 7946 0958', href: 'tel:02079460958' });
      expect(phoneOf([
        p('Office: 020 7946 0000'),
        { type: 'columns', content: [{ type: 'column', content: [p(t('Ring us', link('tel:+44 20 7946 0958')))] }] },
      ])).toEqual({ label: '+44 20 7946 0958', href: 'tel:+442079460958' });
      expect(phoneOf([p(t('07700 900123', link('tel:+447700900123')))])).toEqual({ label: '07700 900123', href: 'tel:+447700900123' });
      expect(phoneOf([p('Mon to Fri 8:00-18:00, Sat 9-13'), p(t('Mail us', link('mailto:a@b.co')))])).toBeNull();
      expect(phoneOf(null)).toBeNull();
    });

    it('reads the services page as cards: headings with their text, or list items', () => {
      expect(toServices([
        p('Everything for your home.'),
        h('Boiler repair'),
        p('Same-day visits for most breakdowns.'),
        p('Second paragraph is not on the card.'),
        h('Bathrooms'),
        { type: 'image', attrs: { src: '/uploads/a.webp' } },
        h(''),
        h('Leaks'),
        ul('Found fast', 'Fixed for good'),
      ])).toEqual([
        { title: 'Boiler repair', text: 'Same-day visits for most breakdowns.' },
        { title: 'Bathrooms', text: null },
        { title: 'Leaks', text: 'Found fast Fixed for good' },
      ]);
      expect(toServices([p('Intro'), ul('Boiler repair — Same-day visits', 'Gas safety: Yearly checks', 'Drains')])).toEqual([
        { title: 'Boiler repair', text: 'Same-day visits' },
        { title: 'Gas safety', text: 'Yearly checks' },
        { title: 'Drains', text: null },
      ]);
      expect(toServices([h('A'), h('B'), h('C')], 2)).toHaveLength(2);
      expect(toServices([h('Long'), p('x'.repeat(400))])[0]!.text).toHaveLength(280);
      expect(toServices([p('Just text')])).toEqual([]);
      expect(toServices('junk')).toEqual([]);
    });

    it('reads the areas page as place names: list items, or a line split at commas', () => {
      expect(toAreas([p('We cover:'), ul('Camden', 'Islington.', 'camden', ''), p('Ask for others, too')])).toEqual(['Camden', 'Islington']);
      expect(toAreas([p('Camden, Islington, Hackney;'), p('No commas here')])).toEqual(['Camden', 'Islington', 'Hackney']);
      expect(toAreas([ul('A', 'B', 'C')], 2)).toEqual(['A', 'B']);
      expect(toAreas([ul('x'.repeat(61))])).toEqual([]);
      expect(toAreas(undefined)).toEqual([]);
    });

    it('reads questions from the mayo-faq plugin (shared kit) and ignores anything else', () => {
      expect(toQuestions([
        { question: ' Do you charge for a visit? ', answer: ' No. ', topic: null },
        { question: 'No answer' },
        { question: '', answer: 'x' },
        null,
        { question: 'Weekends?', answer: 'Yes.' },
        { question: 'Over limit', answer: 'x' },
      ], 2)).toEqual([
        { question: 'Do you charge for a visit?', answer: 'No.' },
        { question: 'Weekends?', answer: 'Yes.' },
      ]);
      expect(toQuestions({ question: 'a', answer: 'b' })).toEqual([]);
    });

    it('wires the local service parts: contact, quote, services and areas pages, FAQ, quotes, the call band', () => {
      const lib = read('components', 'lib.ts');
      for (const part of ["getPost('page', 'contact'", "getPost('page', 'quote'", "getPost('page', 'services'", "getPost('page', 'areas'", "getPluginData('mayo-faq', 'faq'", "getPluginData('mayo-faq', 'testimonials'"]) expect(lib).toContain(part);
      expect(read('components', 'Header.astro')).toContain('phone.href');
      const index = read('templates', 'index.astro');
      for (const part of ['<Services', '<Areas', '<Questions />', '<Reviews />', 'Get a quote']) expect(index).toContain(part);
      expect(read('layouts', 'Base.astro')).toMatch(/<\/main>\s*<CallBand \/>\s*<Footer \/>/);
    });
  });

  describe('quire (documentation)', () => {
    const dir = join(freeThemes, 'quire');
    const read = (...p: string[]) => readFileSync(join(dir, ...p), 'utf8');
    const page = (title: string, slug: string) => ({ title, slug, url: `/${slug}` });

    it('reads only plain paths on this site', () => {
      expect(pathOf('/guide/')).toBe('/guide');
      expect(pathOf('/guide?x=1#top')).toBe('/guide');
      expect(pathOf('/')).toBe('/');
      for (const h of ['https://example.org/x', '//evil.test/x', '/\\evil', '#', 'guide', 'mailto:a@b.c']) expect(pathOf(h)).toBeNull();
    });

    it('builds sections from the header menu and drops the home link', () => {
      const sections = toSections([
        { label: 'Home', href: '/' },
        { label: 'Introduction', href: '/intro' },
        { label: 'Quick start', href: '/start/' },
        { label: 'Guides', href: '#', children: [{ label: 'Install', href: '/install' }, { label: '  ', href: '/blank' }, { label: 'Deploy', href: '/deploy' }] },
        { label: 'Reference', href: '/reference', children: [{ label: 'CLI', href: '/cli' }] },
        { label: 'Empty', href: '#', children: [{ label: 'Nothing', href: '#' }] },
        { label: 'Changelog', href: '/changelog' },
        { label: 'GitHub', href: 'https://example.org/repo' },
      ], [page('Ignored', 'ignored')]);
      expect(sections).toEqual([
        { title: null, links: [{ label: 'Introduction', href: '/intro' }, { label: 'Quick start', href: '/start/' }] },
        { title: 'Guides', links: [{ label: 'Install', href: '/install' }, { label: 'Deploy', href: '/deploy' }] },
        { title: 'Reference', links: [{ label: 'Reference', href: '/reference' }, { label: 'CLI', href: '/cli' }] },
        { title: null, links: [{ label: 'Changelog', href: '/changelog' }, { label: 'GitHub', href: 'https://example.org/repo' }] },
      ]);
    });

    it("treats Mayo's stand-in menu (only Home) as no menu and lists the pages by title", () => {
      expect(toSections([{ label: 'Home', href: '/' }])).toEqual([]);
      expect(toSections([{ label: 'Home', href: '/' }], [page('Usage', 'usage'), page('Home', 'home'), page('Install', 'install'), page('  ', 'blank')])).toEqual([
        { title: null, links: [{ label: 'Install', href: '/install' }, { label: 'Usage', href: '/usage' }] },
      ]);
      const many = Array.from({ length: MAX_PAGES + 5 }, (_, i) => page(`Page ${String(i).padStart(3, '0')}`, `p${i}`));
      expect(toSections([], many)[0]!.links).toHaveLength(MAX_PAGES);
      expect(toSections([], [])).toEqual([]);
    });

    it("treats Mayo's stand-in menu with post-type archives (Home, Posts) as no menu when the site has pages", () => {
      const standIn = [{ label: 'Home', href: '/' }, { label: 'Posts', href: '/post' }, { label: 'Products', href: '/product' }];
      expect(toSections(standIn, [page('Usage', 'usage'), page('Install', 'install')])).toEqual([
        { title: null, links: [{ label: 'Install', href: '/install' }, { label: 'Usage', href: '/usage' }] },
      ]);
      // Without pages it is still the only navigation there is.
      expect(toSections(standIn, [])).toEqual([{ title: null, links: [{ label: 'Posts', href: '/post' }, { label: 'Products', href: '/product' }] }]);
      // A menu that links to one page, or has a submenu, is the owner's own menu.
      expect(toSections([...standIn, { label: 'About', href: '/usage/' }], [page('Usage', 'usage')])[0]!.links.map((l) => l.label)).toEqual(['Posts', 'Products', 'About']);
      expect(toSections([{ label: 'Docs', href: '#', children: [{ label: 'Elsewhere', href: '/x' }] }], [page('Usage', 'usage')])).toEqual([{ title: 'Docs', links: [{ label: 'Elsewhere', href: '/x' }] }]);
    });

    it('gives the section and previous / next pages in reading order', () => {
      const sections = toSections([
        { label: 'Introduction', href: '/intro' },
        { label: 'Guides', href: '#', children: [{ label: 'Install', href: '/install' }, { label: 'Intro again', href: '/intro/' }, { label: 'Site', href: 'https://example.org' }, { label: 'Deploy', href: '/deploy' }] },
      ]);
      expect(readingOrder(sections).map((l) => l.href)).toEqual(['/intro', '/install', '/deploy']);
      expect(placeOf(sections, '/intro')).toEqual({ section: null, prev: null, next: { label: 'Install', href: '/install' }, found: true });
      expect(placeOf(sections, '/install/')).toEqual({ section: 'Guides', prev: { label: 'Introduction', href: '/intro' }, next: { label: 'Deploy', href: '/deploy' }, found: true });
      expect(placeOf(sections, '/deploy')).toMatchObject({ section: 'Guides', next: null });
      expect(placeOf(sections, '/elsewhere')).toEqual({ section: null, prev: null, next: null, found: false });
    });

    it('wires the docs parts: sidebar, anchors, contents, breadcrumbs, previous / next and the search hero', () => {
      expect(read('components', 'lib.ts')).toContain("getMenu('header')");
      expect(read('components', 'lib.ts')).toContain("getPosts({ type: 'page', limit: 100, viewer })");
      const doc = read('components', 'Doc.astro');
      for (const part of ['<Blocks blocks={post.blocks} anchors />', 'headingAnchors(post.blocks)', 'aria-label="Breadcrumb"', 'rel="prev"', 'rel="next"', '<Sidebar sections={sections} />', 'Last updated']) expect(doc).toContain(part);
      const index = read('templates', 'index.astro');
      for (const part of ['<Sections sections={sections} />', 'id="updates"', 'role="search"']) expect(index).toContain(part);
      expect(read('components', 'Header.astro')).toContain('action="/search"');
    });
  });

  describe('beacon (landing page)', () => {
    const dir = join(freeThemes, 'beacon');
    const read = (...p: string[]) => readFileSync(join(dir, ...p), 'utf8');
    const t = (text: string) => ({ type: 'text', text });
    const p = (...lines: string[]) => ({ type: 'paragraph', content: lines.flatMap((l, i) => (i > 0 ? [{ type: 'hardBreak' }, t(l)] : [t(l)])) });
    const h = (text: string) => ({ type: 'heading', attrs: { level: 2 }, content: [t(text)] });
    const ul = (...items: string[]) => ({ type: 'bulletList', content: items.map((i) => ({ type: 'listItem', content: [p(i)] })) });

    it('reads a price line with its period, and nothing else', () => {
      expect(parsePrice('$19 / month')).toEqual({ price: '$19', period: 'month' });
      expect(parsePrice('19 € per user per month')).toEqual({ price: '19 €', period: 'user / month' });
      expect(parsePrice('from £9 a year.')).toEqual({ price: 'From £9', period: 'year' });
      expect(parsePrice('FREE')).toEqual({ price: 'Free', period: null });
      expect(parsePrice('₹499')).toEqual({ price: '₹499', period: null });
      expect(parsePrice('19.99 USD/mo')).toEqual({ price: '19.99 USD', period: 'mo' });
      for (const no of ['Call us', '$19 and up for teams of any size forever', 'Free for ever and ever, no strings attached at all', '2024 roadmap', '']) expect(parsePrice(no), no).toBeNull();
    });

    it('reads the pricing page as plans: price, description, features, the popular one', () => {
      expect(toPlans([
        p('Simple prices for everyone.'),
        h('Starter'),
        p('Free'),
        p('For one person trying it out.'),
        ul('3 projects', 'Email support'),
        h('Pro (popular)'),
        p('$19 / month', 'For small teams.'),
        ul('Unlimited projects'),
        h('Questions'),
        p('Write to us any time.'),
        h('Team ★'),
        ul('Before the price is fine'),
        p('From $49 per month'),
      ])).toEqual([
        { name: 'Starter', price: 'Free', period: null, description: 'For one person trying it out.', features: ['3 projects', 'Email support'], featured: false },
        { name: 'Pro', price: '$19', period: 'month', description: 'For small teams.', features: ['Unlimited projects'], featured: true },
        { name: 'Team', price: 'From $49', period: 'month', description: null, features: ['Before the price is fine'], featured: true },
      ]);
      expect(toPlans([h('A'), p('$1'), h('B'), p('$2'), h('C'), p('$3')], 2).map((x) => x.name)).toEqual(['A', 'B']);
      expect(toPlans([h('Big'), p('$9'), ul(...Array.from({ length: 14 }, (_, i) => `Item ${i}`))])[0]!.features).toHaveLength(10);
      expect(toPlans([h('About us'), p('We are a small team.')])).toEqual([]);
      expect(toPlans([p('$9 / month'), ul('No heading, no plan')])).toEqual([]);
      expect(toPlans('junk')).toEqual([]);
    });

    it('reads the features page as cards: headings with their text, or list items', () => {
      expect(toFeatures([
        p('Everything you need.'),
        h('Sends itself'),
        p('Set the date once.'),
        p('Not on the card.'),
        h('Reports'),
        h(''),
      ])).toEqual([
        { title: 'Sends itself', text: 'Set the date once.' },
        { title: 'Reports', text: null },
      ]);
      expect(toFeatures([ul('Fast setup — Ready in a minute', 'Exports: CSV and PDF', 'Dark mode')])).toEqual([
        { title: 'Fast setup', text: 'Ready in a minute' },
        { title: 'Exports', text: 'CSV and PDF' },
        { title: 'Dark mode', text: null },
      ]);
      expect(toFeatures([h('Long'), p('x'.repeat(400))])[0]!.text).toHaveLength(280);
      expect(toFeatures([p('Only text')])).toEqual([]);
      expect(toFeatures(null)).toEqual([]);
    });

    it('wires the landing parts: start, features and pricing pages, plans template, FAQ, quotes, the start band', () => {
      const lib = read('components', 'lib.ts');
      for (const part of ["getPost('page', 'signup'", "getPost('page', 'contact'", "getPost('page', 'features'", "getPost('page', 'pricing'", "getPluginData('mayo-faq', 'faq'", "getPluginData('mayo-faq', 'testimonials'"]) expect(lib).toContain(part);
      const index = read('templates', 'index.astro');
      for (const part of ['<Features', '<Plans', '<Questions />', '<Reviews />', 'Get started', 'id="blog"']) expect(index).toContain(part);
      const pricing = read('templates', 'page-pricing.astro');
      for (const part of ['toPlans(post.blocks)', 'getDesignLayout', 'post.locked', '<Article post={route} />']) expect(pricing).toContain(part);
      expect(read('components', 'Plans.astro')).toContain('with {plan.name}');
      expect(read('layouts', 'Base.astro')).toMatch(/<\/main>\s*<StartBand \/>\s*<Footer \/>/);
    });
  });

  describe('counter (shop)', () => {
    const dir = join(freeThemes, 'counter');
    const read = (...p: string[]) => readFileSync(join(dir, ...p), 'utf8');
    const t = (text: string) => ({ type: 'text', text });
    const p = (...lines: string[]) => ({ type: 'paragraph', content: lines.flatMap((l, i) => (i > 0 ? [{ type: 'hardBreak' }, t(l)] : [t(l)])) });
    const ul = (...items: string[]) => ({ type: 'bulletList', content: items.map((i) => ({ type: 'listItem', content: [p(i)] })) });
    const button = (url: string, label?: string) => ({ type: 'button', attrs: { url, label } });

    it('reads a price line with an optional sale price, and nothing else', () => {
      expect(parseShopPrice('$24')).toEqual({ price: '$24', was: null });
      expect(parseShopPrice('$18 (was $24)')).toEqual({ price: '$18', was: '$24' });
      expect(parseShopPrice('18 € was 24 €')).toEqual({ price: '18 €', was: '24 €' });
      expect(parseShopPrice('from £9')).toEqual({ price: 'From £9', was: null });
      expect(parseShopPrice('FREE')).toEqual({ price: 'Free', was: null });
      expect(parseShopPrice(' ₹1,499 ')).toEqual({ price: '₹1,499', was: null });
      for (const no of ['Handmade in 2024', '$24 for two, $40 for four', 'Ask for a price', '']) expect(parseShopPrice(no), no).toBeNull();
    });

    it('reads a post as a product: first price line and first real button', () => {
      expect(toProduct([p('Soft wool, made by hand.'), p('Colour: blue', '$18 (was $24)'), p('$99'), button('#'), button('/pay/scarf', 'Buy the scarf'), button('/other')])).toEqual({
        price: '$18',
        was: '$24',
        buy: { href: '/pay/scarf', label: 'Buy the scarf' },
      });
      expect(toProduct([p('£12'), button('/pay')])!.buy).toEqual({ href: '/pay', label: 'Buy now' });
      expect(toProduct([p('£12')])!.buy).toBeNull();
      expect(toProduct([p('No price here'), button('/pay')])).toBeNull();
      expect(toProduct('junk')).toBeNull();
    });

    it('hides the price line and buy button the product box shows, keeps the rest', () => {
      const blocks = [p('Intro'), p('$24'), p('$30'), button('/pay', 'Buy'), button('/more', 'More')];
      const product = toProduct(blocks);
      expect(withoutProductParts(blocks, product)).toEqual([p('Intro'), p('$30'), button('/more', 'More')]);
      expect(withoutProductParts(blocks, null)).toBe(blocks);
    });

    it('knows products by category and builds the order address', () => {
      expect(isProduct(['news', 'shop'])).toBe(true);
      expect(isProduct(['products'])).toBe(true);
      expect(isProduct(['news'])).toBe(false);
      expect(orderHref('/order', 'blue scarf&co')).toBe('/order?product=blue%20scarf%26co');
    });

    it('reads the promises page list as short lines', () => {
      expect(toPromises([p('Intro'), ul('Free delivery — On orders over $50', 'Returns: 30 days', 'Made by hand', 'Four', 'Five')])).toEqual([
        { title: 'Free delivery', text: 'On orders over $50' },
        { title: 'Returns', text: '30 days' },
        { title: 'Made by hand', text: null },
        { title: 'Four', text: null },
      ]);
      expect(toPromises(null)).toEqual([]);
    });

    it('wires the shop parts: product box, buy fallback, sold out, front page sections', () => {
      const lib = read('components', 'lib.ts');
      for (const part of ["getPost('page', 'order'", "getPost('page', 'contact'", "getPost('page', 'promises'", "getPost('page', 'about'", "getPluginData('mayo-faq', 'testimonials'", 'SHOP_CATEGORIES']) expect(lib).toContain(part);
      const index = read('templates', 'index.astro');
      for (const part of ['Shop now', '<Promises', '<Reviews />', 'id="new-in"', 'id="journal"']) expect(index).toContain(part);
      const box = read('components', 'ProductBox.astro');
      for (const part of ['sanitizeHref', 'orderHref', 'Sold out', 'aria-disabled', '<s', 'Was']) expect(box).toContain(part);
      expect(read('components', 'Article.astro')).toContain('withoutProductParts');
      expect(read('components', 'Tile.astro')).toContain('product-price');
    });
  });

  describe('syllabus (course site)', () => {
    const dir = join(freeThemes, 'syllabus');
    const read = (...p: string[]) => readFileSync(join(dir, ...p), 'utf8');
    const t = (text: string, href?: string) => (href ? { type: 'text', text, marks: [{ type: 'link', attrs: { href } }] } : { type: 'text', text });
    const p = (...lines: string[]) => ({ type: 'paragraph', content: lines.flatMap((l, i) => (i > 0 ? [{ type: 'hardBreak' }, t(l)] : [t(l)])) });
    const h = (text: string, level = 2) => ({ type: 'heading', attrs: { level }, content: [t(text)] });
    const hl = (text: string, href: string) => ({ type: 'heading', attrs: { level: 3 }, content: [t(text, href)] });
    const li = (text: string, href?: string) => ({ type: 'listItem', content: [{ type: 'paragraph', content: [t(text, href)] }] });
    const ul = (...items: ReturnType<typeof li>[]) => ({ type: 'bulletList', content: items });
    const button = (url: string, label?: string) => ({ type: 'button', attrs: { url, label } });

    it('reads known "Label: value" facts and a price with an optional sale, and nothing else', () => {
      expect(parseFact('Level: Beginner')).toEqual({ label: 'Level', value: 'Beginner' });
      expect(parseFact('length : 6 weeks')).toEqual({ label: 'Duration', value: '6 weeks' });
      expect(parseFact('Start date: 3 March')).toEqual({ label: 'Starts', value: '3 March' });
      expect(parseFact('Price: $49 (was $79)')).toEqual({ label: 'Price', value: '$49 (was $79)' });
      for (const no of ['Price: ask us', 'Note: bring a laptop', 'Level Beginner', 'https://example.com', '']) expect(parseFact(no), no).toBeNull();
      expect(parseCoursePrice('$49 (was $79)')).toEqual({ price: '$49', was: '$79' });
      expect(parseCoursePrice('free')).toEqual({ price: 'Free', was: null });
      expect(parseCoursePrice('₹2,999')).toEqual({ price: '₹2,999', was: null });
      expect(parseCoursePrice('$49 for two')).toBeNull();
    });

    it('reads a post as a course: facts from fact paragraphs only, first price, first real button', () => {
      expect(toCourse([
        p('Learn to bake bread at home. Level: anyone'),
        p('Level: Beginner', 'Duration: 6 weeks', 'Price: $49 (was $79)'),
        p('Format: Online'),
        p('Level: Advanced'),
        button('#'),
        button('/pay/bread', 'Join the class'),
        button('/other'),
      ])).toEqual({
        facts: [{ label: 'Level', value: 'Beginner' }, { label: 'Duration', value: '6 weeks' }, { label: 'Format', value: 'Online' }],
        price: { price: '$49', was: '$79' },
        enrol: { href: '/pay/bread', label: 'Join the class' },
      });
      expect(toCourse([button('/pay')]).enrol).toEqual({ href: '/pay', label: 'Enrol now' });
      expect(toCourse([p('Level: Beginner', 'Bring flour')])).toEqual({ facts: [], price: null, enrol: null });
      expect(toCourse('junk')).toEqual({ facts: [], price: null, enrol: null });
    });

    it('builds the outline: level 2 headings are modules, level 3 headings or the first list are lessons', () => {
      const outline = toOutline([
        p('Intro'),
        h('Getting started'),
        ul(li('Tools you need'), li('Your first loaf', '/lesson/first-loaf')),
        ul(li('Not a lesson')),
        h('Shaping'),
        p('Text'),
        ul(li('Ignored, the module has headings')),
        h('Folding', 3),
        hl('Scoring', '/lesson/scoring'),
        h('Getting started'),
        h('', 2),
      ]);
      expect(outline).toEqual([
        { title: 'Getting started', id: 'getting-started', lessons: [{ title: 'Tools you need', href: null }, { title: 'Your first loaf', href: '/lesson/first-loaf' }] },
        { title: 'Shaping', id: 'shaping', lessons: [{ title: 'Folding', href: null }, { title: 'Scoring', href: '/lesson/scoring' }] },
        { title: 'Getting started', id: 'getting-started-2', lessons: [] },
      ]);
      // The ids match the anchors Blocks.astro renders for the same blocks.
      expect(outline.map((m) => m.id)).toEqual(headingAnchors([h('Getting started'), h('Shaping'), h('Folding', 3), hl('Scoring', '#'), h('Getting started'), h('', 2)]).filter((a) => a.level === 2).map((a) => a.id).slice(0, 3));
      expect(lessonCount(outline)).toBe(4);
      expect(toOutline([h('Only a sub', 3), ul(li('x'))])).toEqual([]);
      expect(toOutline(null)).toEqual([]);
    });

    it('hides the fact paragraphs and the enrol button the course box shows, keeps the rest', () => {
      const blocks = [p('Intro'), p('Level: Beginner'), p('Bring flour'), button('/pay', 'Enrol'), button('/more', 'More')];
      expect(withoutCourseParts(blocks, toCourse(blocks))).toEqual([p('Intro'), p('Bring flour'), button('/more', 'More')]);
    });

    it('knows courses by category and builds the enrol address', () => {
      expect(isCourse(['news', 'courses'])).toBe(true);
      expect(isCourse(['course'])).toBe(true);
      expect(isCourse(['news'])).toBe(false);
      expect(enrolHref('/enrol', 'bread & butter')).toBe('/enrol?course=bread%20%26%20butter');
    });

    it('wires the course parts: course box, enrol fallback, outline with anchors, front page sections', () => {
      const lib = read('components', 'lib.ts');
      for (const part of ["getPost('page', 'enrol'", "getPost('page', 'contact'", "getPost('page', 'about'", "getPluginData('mayo-faq', 'testimonials'", "getPluginData('mayo-faq', 'faq'", 'COURSE_CATEGORIES']) expect(lib).toContain(part);
      const index = read('templates', 'index.astro');
      for (const part of ['Browse courses', 'Meet your teacher', '<Reviews />', '<Questions />', 'id="courses"', 'id="blog"']) expect(index).toContain(part);
      const box = read('components', 'CourseBox.astro');
      for (const part of ['sanitizeHref', 'enrolHref', '<s', 'Was', 'course-facts']) expect(box).toContain(part);
      const article = read('components', 'Article.astro');
      for (const part of ['withoutCourseParts', '<Outline', '<Blocks blocks={body} anchors />']) expect(article).toContain(part);
      expect(read('components', 'Outline.astro')).toContain('sanitizeHref(l.href)');
    });
  });

  describe('commons (membership site)', () => {
    const dir = join(freeThemes, 'commons');
    const read = (...p: string[]) => readFileSync(join(dir, ...p), 'utf8');
    const t = (text: string) => ({ type: 'text', text });
    const p = (...lines: string[]) => ({ type: 'paragraph', content: lines.flatMap((l, i) => (i > 0 ? [{ type: 'hardBreak' }, t(l)] : [t(l)])) });
    const h = (text: string) => ({ type: 'heading', attrs: { level: 2 }, content: [t(text)] });
    const ul = (...items: string[]) => ({ type: 'bulletList', content: items.map((i) => ({ type: 'listItem', content: [p(i)] })) });

    it('reads the membership page as plans and the perks page as cards', () => {
      expect(parseMembershipPrice('€50 a year')).toEqual({ price: '€50', period: 'year' });
      expect(toMembershipPlans([p('Pick one.'), h('Reader'), p('Free'), p('The free posts.'), h('Member (popular)'), p('$5 / month'), ul('Every post', 'Monthly calls'), h('Questions'), p('Ask us.')])).toEqual([
        { name: 'Reader', price: 'Free', period: null, description: 'The free posts.', features: [], featured: false },
        { name: 'Member', price: '$5', period: 'month', description: null, features: ['Every post', 'Monthly calls'], featured: true },
      ]);
      expect(toPerks([h('Monthly calls'), p('Live with the team.')])).toEqual([{ title: 'Monthly calls', text: 'Live with the team.' }]);
      expect(toPerks([ul('Archive — Every past issue', 'Discord')])).toEqual([
        { title: 'Archive', text: 'Every past issue' },
        { title: 'Discord', text: null },
      ]);
    });

    it('builds the join link for a plan: ?plan=<address name>, safe characters only', () => {
      expect(planSlug('Supporter Plus')).toBe('supporter-plus');
      expect(planSlug('  Café & Friends ★ ')).toBe('cafe-friends');
      expect(planSlug('"><script>')).toBe('script');
      expect(planSlug('★')).toBe('');
      expect(joinHref('/join', 'Member')).toBe('/join?plan=member');
      expect(joinHref('/register?x=1', 'Gold tier')).toBe('/register?x=1&plan=gold-tier');
      expect(joinHref('/join', '★')).toBe('/join');
      expect(joinHref('/join')).toBe('/join');
    });

    it('wires the membership parts: join target, perks, plans, members-only posts, the gate, the band, sign in', () => {
      const lib = read('components', 'lib.ts');
      for (const part of ["JOIN_PAGES = ['join', 'signup']", "MEMBERSHIP_PAGES = ['membership', 'plans', 'pricing']", 'registrationOpen', "url: '/register'", "getPost('page', 'contact'", "getPost('page', 'perks'", "visibility === 'members'", "getPluginData('mayo-faq', 'faq'", "getPluginData('mayo-faq', 'testimonials'"]) expect(lib).toContain(part);
      const index = read('templates', 'index.astro');
      for (const part of ['<Perks', '<Plans', '<Questions />', '<Reviews />', 'New for members', 'Free to read', '>Join</a>']) expect(index).toContain(part);
      for (const slug of ['membership', 'plans', 'pricing']) expect(read('templates', `page-${slug}.astro`)).toContain('<MembershipPage');
      const page = read('components', 'MembershipPage.astro');
      for (const part of ['toPlans(post.blocks)', 'getDesignLayout', 'post.locked', '<Article post={route} />']) expect(page).toContain(part);
      expect(read('components', 'Plans.astro')).toContain('joinHref(join.url, plan.name)');
      expect(read('components', 'Article.astro')).toContain('post.locked ? <MembersGate />');
      const gate = read('components', 'MembersGate.astro');
      for (const part of ['<MembersLock />', '<Plans', 'getMembershipPage']) expect(gate).toContain(part);
      const header = read('components', 'Header.astro');
      for (const part of ['signInHref(Astro.url.pathname)', 'Sign in', '>Join</a>']) expect(header).toContain(part);
      expect(read('components', 'JoinBand.astro')).toContain("'/login', '/register', '/account'");
      expect(read('layouts', 'Base.astro')).toMatch(/<\/main>\s*<JoinBand \/>\s*<Footer \/>/);
    });
  });

  describe('kindred (nonprofit)', () => {
    const dir = join(freeThemes, 'kindred');
    const read = (...p: string[]) => readFileSync(join(dir, ...p), 'utf8');
    const t = (text: string) => ({ type: 'text', text });
    const p = (...lines: string[]) => ({ type: 'paragraph', content: lines.flatMap((l, i) => (i > 0 ? [{ type: 'hardBreak' }, t(l)] : [t(l)])) });
    const h = (text: string) => ({ type: 'heading', attrs: { level: 2 }, content: [t(text)] });
    const ul = (...items: string[]) => ({ type: 'bulletList', content: items.map((i) => ({ type: 'listItem', content: [p(i)] })) });
    const button = (url: string, label = 'Donate') => ({ type: 'button', attrs: { url, label } });

    it('reads impact figures with the number first or last, and leaves other lines out', () => {
      expect(parseFigure('12,400 meals served')).toEqual({ value: '12,400', label: 'meals served' });
      expect(parseFigure('38 — villages reached')).toEqual({ value: '38', label: 'villages reached' });
      expect(parseFigure('Volunteers: 1,200+')).toEqual({ value: '1,200+', label: 'Volunteers' });
      expect(parseFigure('92% of every gift goes to the work')).toEqual({ value: '92%', label: 'of every gift goes to the work' });
      expect(parseFigure('$1.2M raised in 2026')).toEqual({ value: '$1.2M', label: 'raised in 2026' });
      expect(parseFigure('We started in a garage.')).toBeNull();
      expect(parseFigure('2026')).toBeNull();
      expect(toImpact([p('Since 2019:'), ul('12,400 meals served', 'Many smiles', '38 villages'), p('Volunteers: 1,200')])).toEqual([
        { value: '12,400', label: 'meals served' },
        { value: '38', label: 'villages' },
        { value: '1,200', label: 'Volunteers' },
      ]);
      expect(toImpact(null)).toEqual([]);
    });

    it('reads the programs page as cards and the donate page as amounts and a give link', () => {
      expect(toProgrammes([h('Clean water'), p('Wells in 12 villages.'), h('Schools'), ul('Books', 'Teachers')])).toEqual([
        { title: 'Clean water', text: 'Wells in 12 villages.' },
        { title: 'Schools', text: 'Books Teachers' },
      ]);
      expect(toProgrammes([ul('Food bank — Weekly parcels', 'Shelter')])).toEqual([
        { title: 'Food bank', text: 'Weekly parcels' },
        { title: 'Shelter', text: null },
      ]);
      const page = [p('Every gift helps.'), ul('$25 — School books for one child', '₹500: A water filter', '50 €', 'Or give monthly'), button('/pay'), button('/other')];
      expect(toAmounts(page)).toEqual([
        { amount: '$25', text: 'School books for one child' },
        { amount: '₹500', text: 'A water filter' },
        { amount: '50 €', text: null },
      ]);
      expect(firstButton(page)).toEqual({ href: '/pay', label: 'Donate' });
      expect(firstButton([button('#'), button(' ')])).toBeNull();
      // A list made only of amounts is left out of the page body (the cards show it); a mixed list stays.
      const amountsOnly = ul('$25 — Books', '$50 — Filter');
      expect(withoutAmounts([p('Hi'), amountsOnly, page[1]])).toEqual([p('Hi'), page[1]]);
    });

    it('builds give links with ?amount=<whole number> and keeps a #part last', () => {
      expect(amountValue('$1,250.50')).toBe('1250');
      expect(amountValue('₹500')).toBe('500');
      expect(amountValue('50 €')).toBe('50');
      expect(amountValue('Free')).toBe('');
      expect(giveHref('/donate', '$25')).toBe('/donate?amount=25');
      expect(giveHref('https://pay.example/x?ref=site', '$1,000')).toBe('https://pay.example/x?ref=site&amount=1000');
      expect(giveHref('/donate#form', '€10')).toBe('/donate?amount=10#form');
      expect(giveHref('/donate', '"><script>')).toBe('/donate');
      expect(giveHref('/donate')).toBe('/donate');
    });

    it('wires the nonprofit parts: donate target and safe give link, impact, programmes, events, stories, the band', () => {
      const lib = read('components', 'lib.ts');
      for (const part of ["DONATE_PAGES = ['donate', 'give']", "INVOLVED_PAGES = ['get-involved', 'volunteer']", "PROGRAM_PAGES = ['programs', 'programmes', 'our-work']", 'sanitizeHref(button.href)', "getPost('page', 'contact'", "getPost('page', 'about'", "getPost('page', 'impact'", "getPluginPart('mayo-events', 'upcoming'", "getPluginData('mayo-faq', 'faq'", "getPluginData('mayo-faq', 'testimonials'"]) expect(lib).toContain(part);
      const index = read('templates', 'index.astro');
      for (const part of ['<Impact', '<Programmes', '<Amounts', '<Events />', '<Stories />', '<Questions />', 'Ways to give', '>Donate</a>', 'id="news"']) expect(index).toContain(part);
      for (const slug of ['donate', 'give']) expect(read('templates', `page-${slug}.astro`)).toContain('<DonatePage');
      const page = read('components', 'DonatePage.astro');
      for (const part of ['getDesignLayout', 'post.locked', 'donate.page.id === post.id', 'withoutAmounts(post.blocks)', '<Article post={route} />']) expect(page).toContain(part);
      expect(read('components', 'Amounts.astro')).toContain('giveHref(give.href, a.amount)');
      expect(read('components', 'Article.astro')).toContain('post.locked ? <MembersLock />');
      expect(read('components', 'Header.astro')).toContain('>Donate</a>');
      expect(read('components', 'DonateBand.astro')).toContain("'/login', '/register', '/account'");
      expect(read('layouts', 'Base.astro')).toMatch(/<\/main>\s*<DonateBand \/>\s*<Footer \/>/);
    });
  });

  describe('hearth (real estate)', () => {
    const dir = join(freeThemes, 'hearth');
    const read = (...p: string[]) => readFileSync(join(dir, ...p), 'utf8');
    const t = (text: string) => ({ type: 'text', text });
    const p = (...lines: string[]) => ({ type: 'paragraph', content: lines.flatMap((l, i) => (i > 0 ? [{ type: 'hardBreak' }, t(l)] : [t(l)])) });
    const ul = (...items: string[]) => ({ type: 'bulletList', content: items.map((i) => ({ type: 'listItem', content: [p(i)] })) });
    const button = (url: string, label = '') => ({ type: 'button', attrs: { url, label } });

    it('reads prices: amounts with a period, reduced prices, on request; refuses other text', () => {
      expect(parseListingPrice('$450,000')).toEqual({ price: '$450,000', was: null });
      expect(parseListingPrice('$420,000 (was $450,000)')).toEqual({ price: '$420,000', was: '$450,000' });
      expect(parseListingPrice('$1,800 / month')).toEqual({ price: '$1,800 / month', was: null });
      expect(parseListingPrice('£1,200 pcm')).toEqual({ price: '£1,200 pcm', was: null });
      expect(parseListingPrice('₹85,00,000')).toEqual({ price: '₹85,00,000', was: null });
      expect(parseListingPrice('85 lakh')).toEqual({ price: '85 lakh', was: null });
      expect(parseListingPrice('from £350,000')).toEqual({ price: 'From £350,000', was: null });
      expect(parseListingPrice('POA')).toEqual({ price: 'Price on request', was: null });
      expect(parseListingPrice('on request')).toEqual({ price: 'Price on request', was: null });
      expect(parseListingPrice('call us')).toBeNull();
      expect(parseListingPrice('Free')).toBeNull();
    });

    it('reads fact lines with known labels and leaves other lines out', () => {
      expect(parseListingFact('Bedrooms: 3')).toEqual({ label: 'Beds', value: '3' });
      expect(parseListingFact('Rent: $1,800 / month')).toEqual({ label: 'Price', value: '$1,800 / month' });
      expect(parseListingFact('Address: 4 Mill Lane, Riverside')).toEqual({ label: 'Location', value: '4 Mill Lane, Riverside' });
      expect(parseListingFact('Year built: 1998')).toEqual({ label: 'Built', value: '1998' });
      expect(parseListingFact('Price: ask us')).toBeNull();
      expect(parseListingFact('Note: lovely garden')).toBeNull();
      expect(parseListingFact('We loved this home.')).toBeNull();
    });

    it('reads a listing: price, status, facts in order, the first real button; first value of a label wins', () => {
      const blocks = [
        p('A bright family home.'),
        p('Price: $420,000 (was $450,000)', 'Status: Under offer', 'Type: House', 'Beds: 3', 'Baths: 2', 'Area: 1,450 sq ft', 'Location: Riverside'),
        p('Beds: 9'),
        p('Note: this line stays', 'Beds: 4'),
        button('#'),
        button('/book?id=1', 'Book now'),
        button('/other'),
      ];
      const listing = toListing(blocks);
      expect(listing).toEqual({
        price: { price: '$420,000', was: '$450,000' },
        status: 'Under offer',
        facts: [
          { label: 'Type', value: 'House' },
          { label: 'Beds', value: '3' },
          { label: 'Baths', value: '2' },
          { label: 'Area', value: '1,450 sq ft' },
          { label: 'Location', value: 'Riverside' },
        ],
        viewing: { href: '/book?id=1', label: 'Book now' },
      });
      expect(toListing([button('/v')]).viewing).toEqual({ href: '/v', label: 'Book a viewing' });
      expect(toListing(null)).toEqual({ facts: [], price: null, status: null, viewing: null });
      // The body loses the fact paragraphs and the viewing button the box shows; mixed paragraphs stay.
      expect(withoutListingParts(blocks, listing)).toEqual([blocks[0], blocks[3], blocks[4], blocks[6]]);
      expect(keyFacts(listing)).toEqual(['3 beds', '2 baths', '1,450 sq ft']);
      expect(keyFacts({ facts: [{ label: 'Beds', value: '1' }, { label: 'Baths', value: 'Shared' }] })).toEqual(['1 bed', 'Shared']);
    });

    it('knows listing categories, sold and let listings, viewing links and areas', () => {
      expect(isListing(['news', 'listings'])).toBe(true);
      expect(isListing(['homes'])).toBe(true);
      expect(isListing(['news'])).toBe(false);
      expect(isGone({ status: 'Sold' })).toBe(true);
      expect(isGone({ status: ' let ' })).toBe(true);
      expect(isGone({ status: 'For sale' })).toBe(false);
      expect(isGone({ status: null }, ['garden', 'sold'])).toBe(true);
      expect(viewingHref('/viewing', 'mill-lane')).toBe('/viewing?property=mill-lane');
      expect(viewingHref('/viewing?x=1#form', 'a b')).toBe('/viewing?x=1&property=a%20b#form');
      expect(toListingAreas([p('We cover:'), ul('Riverside', 'Old Town', ''), ul('Not this')])).toEqual(['Riverside', 'Old Town']);
      expect(toListingAreas([p('Intro'), p('Riverside, Old Town ,  Hillside')])).toEqual(['Riverside', 'Old Town', 'Hillside']);
      expect(toListingAreas(null)).toEqual([]);
    });

    it('wires the real estate parts: listings, safe viewing link, valuation band, areas, quotes', () => {
      const lib = read('components', 'lib.ts');
      for (const part of ["VIEWING_PAGES = ['viewing', 'book-a-viewing']", "VALUATION_PAGES = ['valuation', 'sell']", "getPost('page', 'contact'", "getPost('page', 'areas'", "getTerms('post_tag', { postId: post.id })", "getPluginData('mayo-faq', 'faq'", "getPluginData('mayo-faq', 'testimonials'"]) expect(lib).toContain(part);
      expect(read('components', 'property.ts')).toContain("LISTING_CATEGORIES = ['listings', 'properties', 'homes']");
      const index = read('templates', 'index.astro');
      for (const part of ['Latest properties', '<Areas />', '<Reviews />', '<Questions />', 'Book a valuation', 'See properties', 'action="/search"', 'id="blog"']) expect(index).toContain(part);
      const box = read('components', 'PropertyBox.astro');
      for (const part of ['sanitizeHref(listing.viewing.href)', 'viewingHref(page.url, post.slug)', 'gone', 'no longer available']) expect(box).toContain(part);
      const article = read('components', 'Article.astro');
      for (const part of ['withoutListingParts(plain, info.listing)', 'post.locked ? <MembersLock />', "'More properties'"]) expect(article).toContain(part);
      expect(read('components', 'Tile.astro')).toContain('keyFacts(info.listing)');
      expect(read('templates', 'archive.astro')).toContain('LISTING_CATEGORIES.includes(term!.slug)');
      expect(read('components', 'ValuationBand.astro')).toContain("'/login', '/register', '/account'");
      expect(read('layouts', 'Base.astro')).toMatch(/<\/main>\s*<ValuationBand \/>\s*<Footer \/>/);
    });
  });

  describe('loupe (photography)', () => {
    const dir = join(freeThemes, 'loupe');
    const read = (...p: string[]) => readFileSync(join(dir, ...p), 'utf8');
    const t = (text: string) => ({ type: 'text', text });
    const p = (...lines: string[]) => ({ type: 'paragraph', content: lines.flatMap((l, i) => (i > 0 ? [{ type: 'hardBreak' }, t(l)] : [t(l)])) });
    const img = (src: string, alt = '') => ({ type: 'image', attrs: { src, alt } });
    const gallery = (...urls: string[]) => ({ type: 'gallery', attrs: { images: urls.map((url, i) => ({ url, alt: `G${i}` })) } });

    it('reads known shot labels and their other names, and nothing else', () => {
      expect(parseShotFact('Camera: Fujifilm X-T5')).toEqual({ label: 'Camera', value: 'Fujifilm X-T5' });
      expect(parseShotFact('body : Leica M6')).toEqual({ label: 'Camera', value: 'Leica M6' });
      expect(parseShotFact('Shutter speed: 1/250')).toEqual({ label: 'Shutter', value: '1/250' });
      expect(parseShotFact('F-stop: f/2.8')).toEqual({ label: 'Aperture', value: 'f/2.8' });
      expect(parseShotFact('Location:   Lisbon,  Portugal ')).toEqual({ label: 'Place', value: 'Lisbon, Portugal' });
      expect(parseShotFact('ISO: 400')).toEqual({ label: 'ISO', value: '400' });
      expect(parseShotFact('Mood: calm')).toBeNull();
      expect(parseShotFact('Camera:')).toBeNull();
      expect(parseShotFact('A camera I love')).toBeNull();
      expect(parseShotFact(`Lens: ${'x'.repeat(100)}`)!.value).toHaveLength(60);
    });

    it('reads shot details from fact paragraphs only, first one wins, in the theme order; the body loses them', () => {
      const blocks = [
        p('We walked down to the river at dawn.'),
        p('ISO: 400', 'Camera: Fujifilm X-T5', 'Lens: 35mm'),
        p('Place: Lisbon'),
        p('Camera: Not this one'),
        p('Camera: Leica', 'and a lovely morning'),
        img('/uploads/a.webp'),
      ];
      expect(toShot(blocks)).toEqual([
        { label: 'Camera', value: 'Fujifilm X-T5' },
        { label: 'Lens', value: '35mm' },
        { label: 'ISO', value: '400' },
        { label: 'Place', value: 'Lisbon' },
      ]);
      expect(withoutShotParts(blocks)).toEqual([blocks[0], blocks[4], blocks[5]]);
      expect(toShot(null)).toEqual([]);
      expect(toShot([p('No details here.')])).toEqual([]);
    });

    it('lists the photos of a post: featured first, image and gallery blocks, no repeats, only safe addresses', () => {
      const blocks = [img('/uploads/a.webp', 'Dawn'), p('text'), gallery('/uploads/b.webp', '/uploads/a.webp', 'javascript:alert(1)'), img('data:image/png;base64,xx'), img('//evil.example/x.png'), img('https://cdn.example/c.jpg')];
      const photos = photosOf('/uploads/cover.webp', blocks);
      expect(photos).toEqual([
        { src: '/uploads/cover.webp', alt: '' },
        { src: '/uploads/a.webp', alt: 'Dawn' },
        { src: '/uploads/b.webp', alt: 'G0' },
        { src: 'https://cdn.example/c.jpg', alt: '' },
      ]);
      expect(photoCount(photos)).toBe('4 photos');
      expect(photoCount(photosOf(null, [img('/uploads/a.webp')]))).toBe('');
      expect(photosOf(null, null)).toEqual([]);
    });

    it('wires the photography parts: lead photo, wall, shot details, viewer, prints band', () => {
      expect(read('components', 'lib.ts')).toContain("BAND_PAGES = ['prints', 'booking', 'book', 'contact']");
      const index = read('templates', 'index.astro');
      for (const part of ['class="lead"', 'class="wall"', '<Collections />', '<Band />', '!p.locked && coverOf(p)']) expect(index).toContain(part);
      const article = read('components', 'Article.astro');
      for (const part of ['data-lightbox', 'class="stage-photo"', 'aria-label="Shot details"', 'withoutShotParts(withoutCover(post.blocks, cover))', "isPost && !post.locked ? toShot(post.blocks) : []", 'post.locked ? <MembersLock />', '`More from ${collection.name}`']) expect(article).toContain(part);
      expect(read('components', 'Tile.astro')).toContain('photoCount(photosOf(post.featuredImageUrl, post.blocks))');
      expect(read('layouts', 'Base.astro')).toContain('<script is:inline src="/loupe/lightbox.js" defer></script>');
      // The viewer builds elements (no HTML strings, no network), is a modal dialog, keyboard driven, and gives focus back.
      const js = read('public', 'loupe', 'lightbox.js');
      for (const part of ["document.querySelector('[data-lightbox]')", 'showModal()', "'ArrowLeft'", "'ArrowRight'", 'opener.focus()', "setAttribute('aria-live', 'polite')"]) expect(js).toContain(part);
      expect(js).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|fetch\(|XMLHttpRequest|eval\(/);
    });
  });

  describe('podium (events and conference)', () => {
    const dir = join(freeThemes, 'podium');
    const read = (...p: string[]) => readFileSync(join(dir, ...p), 'utf8');
    const t = (text: string) => ({ type: 'text', text });
    const p = (...lines: string[]) => ({ type: 'paragraph', content: lines.flatMap((l, i) => (i > 0 ? [{ type: 'hardBreak' }, t(l)] : [t(l)])) });
    const h = (text: string, level = 2) => ({ type: 'heading', attrs: { level }, content: [t(text)] });
    const ul = (...items: string[]) => ({ type: 'bulletList', content: items.map((i) => ({ type: 'listItem', content: [p(i)] })) });
    const img = (src: string, alt = '') => ({ type: 'image', attrs: { src, alt } });
    const button = (url: string, label = '') => ({ type: 'button', attrs: { url, label } });

    it('reads event facts on the home page and leaves them out of its text', () => {
      expect(parseEventFact('Dates: 13–14 May 2027')).toEqual({ label: 'Date', value: '13–14 May 2027' });
      expect(parseEventFact('Where: Riverside Hall')).toEqual({ label: 'Venue', value: 'Riverside Hall' });
      expect(parseEventFact('Doors: 9 am')).toEqual({ label: 'Time', value: '9 am' });
      expect(parseEventFact('Note: bring a laptop')).toBeNull();
      const blocks = [p('Two days of talks.'), p('Date: 13 May 2027', 'City: Pune', 'Venue: Riverside Hall'), p('Date: 1 June'), p('Format: Hybrid'), p('Note: stays', 'City: Goa')];
      expect(toEventFacts(blocks)).toEqual([
        { label: 'Date', value: '13 May 2027' },
        { label: 'City', value: 'Pune' },
        { label: 'Venue', value: 'Riverside Hall' },
        { label: 'Format', value: 'Hybrid' },
      ]);
      expect(withoutEventFacts(blocks)).toEqual([blocks[0], blocks[4]]);
      expect(toEventFacts(null)).toEqual([]);
    });

    it('reads session lines: times with minutes or am/pm, ranges, details; refuses other lines', () => {
      expect(parseSession('09:00 Doors open')).toEqual({ time: '09:00', title: 'Doors open', detail: null });
      expect(parseSession('9:30 am — Opening keynote — Asha Rao · Main hall')).toEqual({ time: '9:30 am', title: 'Opening keynote', detail: 'Asha Rao · Main hall' });
      expect(parseSession('11:00-11:45 Building for everyone')).toEqual({ time: '11:00–11:45', title: 'Building for everyone', detail: null });
      expect(parseSession('10:00 - Coffee')).toEqual({ time: '10:00', title: 'Coffee', detail: null });
      expect(parseSession('14.30: Panel')).toEqual({ time: '14.30', title: 'Panel', detail: null });
      expect(parseSession('2pm Workshops')).toEqual({ time: '2pm', title: 'Workshops', detail: null });
      expect(parseSession('Lunch')).toBeNull();
      expect(parseSession('2026 was our best year')).toBeNull();
      expect(parseSession('12 people came')).toBeNull();
    });

    it('reads the schedule: headings are days, time lines are sessions, empty days are left out', () => {
      const days = toSchedule([
        p('Everything is in the main hall unless noted.'),
        h('Schedule'),
        h('Day 1 · Thursday'),
        p('09:00 Doors open', 'Coffee and badges'),
        ul('09:30 Keynote — Asha Rao', '10:30 Break'),
        h('Day 2 · Friday'),
        p('10:00 Workshops · Room B'),
      ]);
      expect(days).toEqual([
        { title: 'Day 1 · Thursday', sessions: [{ time: '09:00', title: 'Doors open', detail: null }, { time: '09:30', title: 'Keynote', detail: 'Asha Rao' }, { time: '10:30', title: 'Break', detail: null }] },
        { title: 'Day 2 · Friday', sessions: [{ time: '10:00', title: 'Workshops', detail: 'Room B' }] },
      ]);
      expect(sessionCount(days)).toBe(4);
      expect(toSchedule([p('08:00 Run')])).toEqual([{ title: null, sessions: [{ time: '08:00', title: 'Run', detail: null }] }]);
      expect(toSchedule([p('No times here')])).toEqual([]);
      expect(toSchedule(null)).toEqual([]);
    });

    it('reads speakers from headings (role and photo under them) or from a list', () => {
      expect(toSpeakers([p('Meet them.'), h('Asha Rao'), p('Head of Design, Northwind', 'second line'), img('/uploads/asha.webp', 'Asha smiling'), img('/uploads/other.webp'), h('Ben Ito'), p('Engineer')])).toEqual([
        { name: 'Asha Rao', role: 'Head of Design, Northwind', photo: { src: '/uploads/asha.webp', alt: 'Asha smiling' } },
        { name: 'Ben Ito', role: 'Engineer', photo: null },
      ]);
      expect(toSpeakers([ul('Asha Rao — Designer', 'Ben Ito, Engineer', 'Cara')])).toEqual([
        { name: 'Asha Rao', role: 'Designer', photo: null },
        { name: 'Ben Ito', role: 'Engineer', photo: null },
        { name: 'Cara', role: null, photo: null },
      ]);
      expect(toSpeakers([h('A'), h('B'), h('C')], 2).map((s) => s.name)).toEqual(['A', 'B']);
      expect(toSpeakers(null)).toEqual([]);
    });

    it('reads tickets: price, period, popular and sold-out marks; headings without a price are not tickets', () => {
      expect(parseTicketPrice('$149 per person')).toEqual({ price: '$149', period: 'person' });
      expect(parseTicketPrice('free')).toEqual({ price: 'Free', period: null });
      expect(parseTicketPrice('Bring a friend')).toBeNull();
      const tickets = toTickets([
        h('Tickets on sale now'),
        p('Pick one below.'),
        h('Early bird (sold out)'),
        p('$99'),
        h('Standard (popular)'),
        p('$149 / person', 'Both days'),
        ul('All talks', 'Lunch'),
        h('Online'),
        p('Free'),
      ]);
      expect(tickets).toEqual([
        { name: 'Early bird', price: '$99', period: null, description: null, features: [], featured: false, soldOut: true },
        { name: 'Standard', price: '$149', period: 'person', description: 'Both days', features: ['All talks', 'Lunch'], featured: true, soldOut: false },
        { name: 'Online', price: 'Free', period: null, description: null, features: [], featured: false, soldOut: false },
      ]);
      expect(toTickets(null)).toEqual([]);
    });

    it('builds ticket links, finds the ticket shop button and reads sponsors by tier', () => {
      expect(ticketHref('/tickets', 'Early bird')).toBe('/tickets?ticket=early-bird');
      expect(ticketHref('/shop?e=1#buy', 'Día Uno')).toBe('/shop?e=1&ticket=dia-uno#buy');
      expect(ticketHref('/tickets', '')).toBe('/tickets');
      expect(firstTicketButton([button('#'), button('/shop', 'Buy'), button('/other')])).toEqual({ href: '/shop', label: 'Buy' });
      expect(firstTicketButton([p('x')])).toBeNull();
      expect(toSponsors([ul('Acme'), h('Gold'), ul('Northwind', 'Globex'), h('Empty'), p('text'), h('Partners'), ul('Initech')])).toEqual([
        { tier: null, names: ['Acme'] },
        { tier: 'Gold', names: ['Northwind', 'Globex'] },
        { tier: 'Partners', names: ['Initech'] },
      ]);
      expect(toSponsors(null)).toEqual([]);
    });

    it('wires the event parts: pages by address name, safe links, page views, ticket band', () => {
      const lib = read('components', 'lib.ts');
      for (const part of ["SCHEDULE_PAGES = ['schedule', 'agenda', 'programme', 'program']", "TICKET_PAGES = ['tickets', 'registration']", "SPEAKER_PAGES = ['speakers']", "SPONSOR_PAGES = ['sponsors', 'partners']", "getPost('page', 'contact'", "getPluginData('mayo-faq', 'faq'", "getPluginPart('mayo-events', 'upcoming'"]) expect(lib).toContain(part);
      const index = read('templates', 'index.astro');
      for (const part of ['toEventFacts(open.blocks)', 'withoutEventFacts(open.blocks)', 'Schedule at a glance', '<Speakers', '<Tickets', '<Sponsors />', '<Events />', '<Questions />', 'Get tickets', 'See the schedule', 'id="news"']) expect(index).toContain(part);
      for (const slug of ['schedule', 'agenda', 'programme', 'program']) expect(read('templates', `page-${slug}.astro`)).toContain('<SchedulePage');
      expect(read('templates', 'page-speakers.astro')).toContain('<SpeakersPage');
      for (const slug of ['tickets', 'registration']) expect(read('templates', `page-${slug}.astro`)).toContain('<TicketsPage');
      for (const page of ['SchedulePage', 'SpeakersPage', 'TicketsPage']) expect(read('components', `${page}.astro`)).toMatch(/designed \|\| post\.locked \? \[\]/);
      expect(read('components', 'Speakers.astro')).toContain('sanitizeHref(s.photo.src)');
      const tickets = read('components', 'Tickets.astro');
      for (const part of ['sanitizeHref(buyUrl)', 'ticketHref(safe, t.name)', '!t.soldOut']) expect(tickets).toContain(part);
      expect(read('components', 'Header.astro')).toContain('Get tickets');
      expect(read('components', 'TicketBand.astro')).toContain("'/login', '/register', '/account'");
      expect(read('layouts', 'Base.astro')).toMatch(/<\/main>\s*<TicketBand \/>\s*<Footer \/>/);
    });
  });

  describe('garland (wedding)', () => {
    const dir = join(freeThemes, 'garland');
    const read = (...p: string[]) => readFileSync(join(dir, ...p), 'utf8');
    const t = (text: string) => ({ type: 'text', text });
    const p = (...lines: string[]) => ({ type: 'paragraph', content: lines.flatMap((l, i) => (i > 0 ? [{ type: 'hardBreak' }, t(l)] : [t(l)])) });
    const h = (text: string, level = 2) => ({ type: 'heading', attrs: { level }, content: [t(text)] });
    const ul = (...items: string[]) => ({ type: 'bulletList', content: items.map((i) => ({ type: 'listItem', content: [p(i)] })) });
    const img = (src: string, alt = '') => ({ type: 'image', attrs: { src, alt } });

    it('reads wedding facts (date, time, venue, city, dress code) on the home page and leaves them out of its text', () => {
      expect(parseWeddingFact('When: Saturday 12 June 2027')).toEqual({ label: 'Date', value: 'Saturday 12 June 2027' });
      expect(parseWeddingFact('Ceremony: 4 pm')).toEqual({ label: 'Time', value: '4 pm' });
      expect(parseWeddingFact('Dress code: Garden formal')).toEqual({ label: 'Dress code', value: 'Garden formal' });
      expect(parseWeddingFact('Attire: Festive')).toEqual({ label: 'Dress code', value: 'Festive' });
      expect(parseWeddingFact('Format: Hybrid')).toBeNull();
      expect(parseWeddingFact('Note: no gifts please')).toBeNull();
      const blocks = [p('We are getting married!'), p('Date: 12 June 2027', 'Venue: The Old Orchard', 'Dress code: Garden formal'), p('Date: 1 July'), p('City: Udaipur'), p('Note: stays', 'City: Goa')];
      expect(toWeddingFacts(blocks)).toEqual([
        { label: 'Date', value: '12 June 2027' },
        { label: 'Venue', value: 'The Old Orchard' },
        { label: 'Dress code', value: 'Garden formal' },
        { label: 'City', value: 'Udaipur' },
      ]);
      expect(withoutWeddingFacts(blocks)).toEqual([blocks[0], blocks[4]]);
      expect(toWeddingFacts(null)).toEqual([]);
    });

    it('reads the day: headings are days, lines with a time are moments with their place', () => {
      expect(parseMoment('3:30 pm Ceremony — Rose garden')).toEqual({ time: '3:30 pm', title: 'Ceremony', detail: 'Rose garden' });
      expect(parseMoment('17:00-19:00 Drinks · Terrace')).toEqual({ time: '17:00–19:00', title: 'Drinks', detail: 'Terrace' });
      expect(parseMoment('Dancing until late')).toBeNull();
      expect(parseMoment('2 guests per invitation')).toBeNull();
      const days = toTheDay([p('All times are local.'), h('Friday · Welcome dinner'), p('7 pm Dinner — Lake view'), h('Saturday'), ul('3:30 pm Ceremony', '5 pm Photos', 'Dancing until late')]);
      expect(days).toEqual([
        { title: 'Friday · Welcome dinner', sessions: [{ time: '7 pm', title: 'Dinner', detail: 'Lake view' }] },
        { title: 'Saturday', sessions: [{ time: '3:30 pm', title: 'Ceremony', detail: null }, { time: '5 pm', title: 'Photos', detail: null }] },
      ]);
      expect(momentCount(days)).toBe(3);
      expect(toTheDay([p('No times here')])).toEqual([]);
      expect(toTheDay(null)).toEqual([]);
    });

    it('reads the wedding party from headings (role and photo under them) or from a list', () => {
      expect(toParty([p('The people beside us.'), h('Meera Shah'), p('Maid of honour, sister of the bride'), img('/uploads/meera.webp', 'Meera laughing'), h('Dev Patel'), p('Best man')])).toEqual([
        { name: 'Meera Shah', role: 'Maid of honour, sister of the bride', photo: { src: '/uploads/meera.webp', alt: 'Meera laughing' } },
        { name: 'Dev Patel', role: 'Best man', photo: null },
      ]);
      expect(toParty([ul('Meera Shah — Maid of honour', 'Dev Patel, Best man', 'Kiran')])).toEqual([
        { name: 'Meera Shah', role: 'Maid of honour', photo: null },
        { name: 'Dev Patel', role: 'Best man', photo: null },
        { name: 'Kiran', role: null, photo: null },
      ]);
      expect(toParty([h('A'), h('B'), h('C')], 2).map((m) => m.name)).toEqual(['A', 'B']);
      expect(toParty(null)).toEqual([]);
    });

    it('wires the wedding parts: pages by address name, safe photos, page views, RSVP button and band', () => {
      const lib = read('components', 'lib.ts');
      for (const part of ["DAY_PAGES = ['the-day', 'schedule', 'timeline', 'programme']", "PARTY_PAGES = ['wedding-party', 'party']", "RSVP_PAGES = ['rsvp']", "STORY_PAGES = ['our-story', 'story']", "['registry', 'gifts']", "getPost('page', 'contact'", "getPluginData('mayo-faq', 'faq'"]) expect(lib).toContain(part);
      const index = read('templates', 'index.astro');
      for (const part of ['toEventFacts(open.blocks)', 'withoutEventFacts(open.blocks)', '<Schedule', '<Party', 'Plan your visit', 'Read our story', '<Questions />', '>RSVP<', 'id="updates"']) expect(index).toContain(part);
      for (const slug of ['the-day', 'schedule', 'timeline', 'programme']) expect(read('templates', `page-${slug}.astro`)).toContain('<SchedulePage');
      for (const slug of ['wedding-party', 'party']) expect(read('templates', `page-${slug}.astro`)).toContain('<PartyPage');
      for (const page of ['SchedulePage', 'PartyPage']) expect(read('components', `${page}.astro`)).toMatch(/designed \|\| post\.locked \? \[\]/);
      expect(read('components', 'Party.astro')).toContain('sanitizeHref(s.photo.src)');
      expect(read('components', 'Header.astro')).toContain('>RSVP<');
      expect(read('components', 'RsvpBand.astro')).toContain("'/login', '/register', '/account'");
      expect(read('layouts', 'Base.astro')).toMatch(/<\/main>\s*<RsvpBand \/>\s*<Footer \/>/);
      for (const dropped of ['Tickets.astro', 'Sponsors.astro', 'event.ts']) expect(existsSync(join(dir, 'components', dropped))).toBe(false);
    });
  });

  describe('vita (resume)', () => {
    const dir = join(freeThemes, 'vita');
    const read = (...p: string[]) => readFileSync(join(dir, ...p), 'utf8');
    const t = (text: string, marks?: unknown[]) => ({ type: 'text', text, ...(marks ? { marks } : {}) });
    const p = (...content: unknown[]) => ({ type: 'paragraph', content: content.map((c) => (typeof c === 'string' ? t(c) : c)) });
    const h = (text: string, level = 2) => ({ type: 'heading', attrs: { level }, content: [t(text)] });
    const ul = (...items: string[]) => ({ type: 'bulletList', content: items.map((i) => ({ type: 'listItem', content: [p(i)] })) });
    const link = (text: string, href: string) => t(text, [{ type: 'link', attrs: { href } }]);

    it('splits a heading into role and organisation at the first separator', () => {
      expect(splitTitle('Lead Designer — Northwind')).toEqual({ title: 'Lead Designer', org: 'Northwind' });
      expect(splitTitle('Engineer at  Acme Labs ')).toEqual({ title: 'Engineer', org: 'Acme Labs' });
      expect(splitTitle('MSc Computer Science | TU Delft')).toEqual({ title: 'MSc Computer Science', org: 'TU Delft' });
      expect(splitTitle('Developer - Platform - Acme')).toEqual({ title: 'Developer', org: 'Platform - Acme' });
      expect(splitTitle('Freelance')).toEqual({ title: 'Freelance', org: null });
      expect(splitTitle('Self-employed')).toEqual({ title: 'Self-employed', org: null });
    });

    it('knows a period line: a year or "now", short', () => {
      for (const ok of ['2019 – 2023', 'Since March 2021 · Berlin', 'Now', 'present']) expect(isPeriod(ok)).toBe(true);
      for (const bad of ['Built the design system', '', `In 2020 ${'x'.repeat(80)}`, 'A 3-person team']) expect(isPeriod(bad)).toBe(false);
    });

    it('reads the experience page as entries: heading, period, summary, points', () => {
      expect(toEntries([
        p('Where I have worked.'),
        h('Lead Designer — Northwind'),
        p('2021 – now · Remote'),
        p('Lead the design of the booking app.'),
        p('A second paragraph is not on the timeline.'),
        ul('Built the design system', 'Hired 4 designers'),
        h(''),
        p('Not under any entry'),
        h('Designer at Contoso', 3),
        p('2018 – 2021'),
        p('Redesigned checkout.'),
        h('Intern'),
        ul('Prototypes'),
        p('2016'),
      ])).toEqual([
        { title: 'Lead Designer', org: 'Northwind', period: '2021 – now · Remote', text: 'Lead the design of the booking app.', points: ['Built the design system', 'Hired 4 designers'] },
        { title: 'Designer', org: 'Contoso', period: '2018 – 2021', text: 'Redesigned checkout.', points: [] },
        { title: 'Intern', org: null, period: null, text: '2016', points: ['Prototypes'] },
      ]);
      expect(toEntries([h('A'), ul(...Array.from({ length: 12 }, (_, i) => `p${i}`))])[0]!.points).toHaveLength(8);
      expect(toEntries([h('A'), p('x'.repeat(500))])[0]!.text).toHaveLength(400);
      expect(toEntries([h('A'), h('B'), h('C')], 2).map((e) => e.title)).toEqual(['A', 'B']);
      expect(toEntries([p('No headings'), ul('a')])).toEqual([]);
      expect(toEntries('junk')).toEqual([]);
    });

    it('reads the skills page as named groups, list items or comma lines, no repeats', () => {
      expect(toSkillGroups([
        ul('Writing', 'Speaking.'),
        h('Design'),
        ul('Figma', 'figma', 'Prototyping', 'x'.repeat(61), ''),
        h('Code'),
        p('TypeScript, React; CSS'),
        p('A sentence without a list stays out.'),
        h('Empty group'),
        p('nothing here'),
      ])).toEqual([
        { name: null, skills: ['Writing', 'Speaking'] },
        { name: 'Design', skills: ['Figma', 'Prototyping'] },
        { name: 'Code', skills: ['TypeScript', 'React', 'CSS'] },
      ]);
      expect(toSkillGroups([h('A'), ul('x'), h('B'), ul('y')], 1)).toEqual([{ name: 'A', skills: ['x'] }]);
      expect(toSkillGroups([ul(...Array.from({ length: 50 }, (_, i) => `s${i}`))])[0]!.skills).toHaveLength(40);
      expect(toSkillGroups(null)).toEqual([]);
    });

    it('keeps only safe contact links: mailto, tel, http(s); refuses scripts and malformed addresses', () => {
      expect(toContactLink('mailto:ana@example.com', '')).toEqual({ kind: 'email', label: 'ana@example.com', href: 'mailto:ana@example.com' });
      expect(toContactLink('tel:+44-20-7946-0958', 'Call me')).toEqual({ kind: 'phone', label: 'Call me', href: 'tel:+44-20-7946-0958' });
      expect(toContactLink('https://www.example.com/in/ana/', '')).toEqual({ kind: 'web', label: 'example.com/in/ana', href: 'https://www.example.com/in/ana/' });
      expect(toContactLink('https://ana.dev', ' My  site ')?.label).toBe('My site');
      for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'mailto:nobody', 'tel:12', 'https://', 'https://a.dev/"onmouseover', '//evil.example', 'ftp://a.dev', ' ']) {
        expect(toContactLink(bad, 'x'), bad).toBeNull();
      }
    });

    it('collects the contact page links in order, without repeats, nested blocks included', () => {
      expect(contactLinksOf([
        p('Write to ', link('ana@example.com', 'mailto:ana@example.com'), ' or call ', link('+44 20 7946 0958', 'tel:+442079460958')),
        { type: 'columns', content: [{ type: 'column', content: [p(link('GitHub', 'https://github.com/ana'), link('again', 'mailto:ana@example.com'))] }] },
        p(link('bad', 'javascript:alert(1)')),
        ul('Plain text, no link'),
      ])).toEqual([
        { kind: 'email', label: 'ana@example.com', href: 'mailto:ana@example.com' },
        { kind: 'phone', label: '+44 20 7946 0958', href: 'tel:+442079460958' },
        { kind: 'web', label: 'GitHub', href: 'https://github.com/ana' },
      ]);
      expect(contactLinksOf([p(link('a', 'https://a.dev'), link('b', 'https://b.dev'))], 1)).toHaveLength(1);
      expect(contactLinksOf(undefined)).toEqual([]);
    });

    it('wires the resume parts: pages by address name, safe portrait, print button, page views', () => {
      const lib = read('components', 'lib.ts');
      for (const part of ["openPage('experience'", "openPage('work'", "openPage('education'", "openPage('skills'", "openPage('contact'"]) expect(lib).toContain(part);
      const index = read('templates', 'index.astro');
      for (const part of ['getExperience(viewer)', 'getEducation(viewer)', 'getSkills(viewer)', 'getContactLinks(viewer)', 'sanitizeHref(rawPortrait)', '<Timeline', '<Skills', '<ContactLinks', '<PrintButton />', '<PostCard']) expect(index).toContain(part);
      for (const slug of ['experience', 'work', 'education']) expect(read('templates', `page-${slug}.astro`)).toContain('kind="timeline"');
      expect(read('templates', 'page-skills.astro')).toContain('kind="skills"');
      expect(read('components', 'ResumePage.astro')).toContain('const open = !designed && !post.locked;');
      expect(read('components', 'PrintButton.astro')).toMatch(/data-vita-print hidden/);
      expect(read('public', 'vita', 'print.js')).toContain('window.print()');
      expect(read('layouts', 'Base.astro')).toContain('src="/vita/print.js" defer');
      const css = read('public', 'vita', 'vita.css');
      expect(css).toMatch(/@media print \{[\s\S]*\.site-header[\s\S]*display: none/);
      expect(css).toContain('attr(data-print-href)');
    });
  });
  describe('cadence (podcast)', () => {
    const dir = join(freeThemes, 'cadence');
    const read = (...p: string[]) => readFileSync(join(dir, ...p), 'utf8');
    const t = (text: string, marks?: unknown[]) => ({ type: 'text', text, ...(marks ? { marks } : {}) });
    const p = (...content: unknown[]) => ({ type: 'paragraph', content: content.map((c) => (typeof c === 'string' ? t(c) : c)) });
    const link = (text: string, href: string) => t(text, [{ type: 'link', attrs: { href } }]);

    it('plays only audio files of this site\'s own uploads', () => {
      expect(toAudio('/uploads/2026/12/ab12cd.mp3')).toEqual({ src: '/uploads/2026/12/ab12cd.mp3', type: 'audio/mpeg' });
      expect(toAudio('/uploads/x.M4A?v=2')).toEqual({ src: '/uploads/x.M4A', type: 'audio/mp4' });
      expect(toAudio('/uploads/x.mp4')?.type).toBe('audio/mp4');
      for (const bad of ['https://evil.example/uploads/x.mp3', '//evil.example/uploads/x.mp3', '/uploads/../etc/x.mp3', '/uploads//x.mp3', '/uploads/x.html', '/uploads/x.mp3.html', '/media/x.mp3', 'javascript:alert(1)', 'data:audio/mpeg;base64,AAAA', '', null, 5]) {
        expect(toAudio(bad), String(bad)).toBeNull();
      }
    });

    it('finds the first audio link or button, and lets the audio field win', () => {
      const blocks = [p('Intro'), p(link('Other', 'https://example.com/a')), p(link('Listen', '/uploads/a.mp3')), { type: 'button', attrs: { url: '/uploads/b.m4a', label: 'B' } }];
      expect(audioOf(blocks)?.src).toBe('/uploads/a.mp3');
      expect(audioOf([{ type: 'button', attrs: { url: '/uploads/b.m4a', label: 'B' } }])?.src).toBe('/uploads/b.m4a');
      expect(audioOf(blocks, '/uploads/field.mp3')?.src).toBe('/uploads/field.mp3');
      expect(audioOf(blocks, 'https://evil.example/x.mp3')?.src).toBe('/uploads/a.mp3');
      expect(audioOf([p(link('x', 'https://evil.example/x.mp3'))])).toBeNull();
      expect(audioOf('junk')).toBeNull();
    });

    it('reads Episode, Season and Duration lines and leaves them and the audio line out of the text', () => {
      expect(parseEpisodeFact('Episode: 12')).toEqual(['episode', '12']);
      expect(parseEpisodeFact('No: 3')).toEqual(['episode', '3']);
      expect(parseEpisodeFact('Runtime: 42 min')).toEqual(['duration', '42 min']);
      expect(parseEpisodeFact('Season: 2')).toEqual(['season', '2']);
      for (const bad of ['Episode', 'Episodes: many', 'Duration: ' + 'x'.repeat(50), 'The episode: is great']) expect(parseEpisodeFact(bad), bad).toBeNull();
      const blocks = [p('Episode: 12'), p('Season: 2'), p('Duration: 42 min'), p(link('Listen', '/uploads/a.mp3')), p('Show notes.'), p('Episode: 13'), p('Hear it ', link('here', '/uploads/b.mp3'), ' today')];
      expect(toFacts(blocks)).toEqual({ episode: '12', season: '2', duration: '42 min' });
      const kept = withoutEpisodeParts(blocks) as Array<{ content: Array<{ text: string }> }>;
      expect(kept.map((b) => b.content.map((c) => c.text).join(''))).toEqual(['Show notes.', 'Episode: 13', 'Hear it here today']);
      expect(toFacts(null)).toEqual({ episode: null, season: null, duration: null });
    });

    it('turns the subscribe page into listen links: https only, no repeats', () => {
      expect(listenLinksOf([p(link('Apple Podcasts', 'https://podcasts.apple.com/x'), link('Spotify', 'http://open.spotify.com/y'), link('Apple again', 'https://podcasts.apple.com/x'), link('Bad', 'javascript:alert(1)'), link('Mail', 'mailto:a@b.co'), link('Relative', '/feed'))])).toEqual([
        { label: 'Apple Podcasts', href: 'https://podcasts.apple.com/x' },
        { label: 'Spotify', href: 'http://open.spotify.com/y' },
      ]);
      expect(listenLinksOf([p(link('a', 'https://a.dev'), link('b', 'https://b.dev'))], 1)).toHaveLength(1);
      expect(listenLinksOf(undefined)).toEqual([]);
    });

    it('wires the podcast parts: player, subscribe page, own-site audio only, nothing inline', () => {
      expect(read('components', 'lib.ts')).toContain("getPost('page', 'subscribe'");
      const player = read('components', 'Player.astro');
      expect(player).toContain('<audio controls preload="none"');
      expect(player).not.toMatch(/autoplay/);
      const index = read('templates', 'index.astro');
      for (const part of ['getListenLinks(viewer)', 'sanitizeHref(rawCover)', '<Player', '<EpisodeCard', 'class="listen"']) expect(index).toContain(part);
      expect(read('components', 'Article.astro')).toContain('<Player audio={audio}');
      expect(read('layouts', 'Base.astro')).not.toContain('print.js');
      expect(read('public', 'cadence', 'cadence.css')).toContain('.player audio');
    });
  });
});

describe('free themes: Theme Builder "below a post" area', () => {
  const root = freeThemes;
  const slugs = readdirSync(root).filter((d) => !d.startsWith('_') && existsSync(join(root, d, 'components', 'shared', 'Comments.astro')));

  it('the comments part of every theme shows the area above the comments, and nothing when it is empty', () => {
    expect(slugs.length).toBeGreaterThanOrEqual(18);
    for (const slug of slugs) {
      const src = readFileSync(join(root, slug, 'components', 'shared', 'Comments.astro'), 'utf8');
      expect(src, slug).toContain("getDesignPart('after-post')");
      expect(src, slug).toMatch(/\{afterPost && <div class="after-post"/);
    }
  });
});

describe('free themes: Theme Builder sidebar area', () => {
  const root = freeThemes;
  const slugs = readdirSync(root).filter((d) => !d.startsWith('_') && existsSync(join(root, d, 'components', 'shared', 'Footer.astro')));

  it('the footer part of every theme shows the sidebar area, and nothing when it is empty', () => {
    expect(slugs.length).toBeGreaterThanOrEqual(18);
    for (const slug of slugs) {
      const src = readFileSync(join(root, slug, 'components', 'shared', 'Footer.astro'), 'utf8');
      expect(src, slug).toContain("getDesignPart('sidebar')");
      expect(src, slug).toMatch(/\{sidebarArea && <aside class="sidebar-area"/);
    }
  });
});
