// Builds the static pages of the website (home, themes, security) with one shared header and footer.
// Usage: node scripts/site-pages.mjs  -> writes docs/site/homepage/*.html, robots.txt and sitemap.xml
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'site', 'homepage');
const SITE = 'https://mayo.devyogesh.com';
const REPO = 'https://github.com/yogesh-joshi-0333/mayocms';
// Where buyers write. Set it to an empty string to leave the legal pages out.
const SUPPORT_EMAIL = process.env.MAYO_SUPPORT_EMAIL ?? 'support@devyogesh.com';
const SELLER = 'Yogesh Joshi';
// The hosted demo. Everything links to /demo/, so a new address is changed here only.
const DEMO = 'https://demo.devyogesh.com';

// Browsers cache CSS and JS for a long time, so the links change whenever the file does.
const versioned = (name) => `/${name}?v=${createHash('sha256').update(readFileSync(join(out, name))).digest('hex').slice(0, 8)}`;

const img = (name, alt, { width = 1600, height = 1000, lazy = true } = {}) =>
  `<img src="/img/${name}.webp" alt="${alt}" width="${width}" height="${height}"${lazy ? ' loading="lazy"' : ' fetchpriority="high"'}>`;

/** A screenshot in a plain browser frame. */
const frame = (name, alt, opts) => `<figure class="frame"><div class="frame-bar" aria-hidden="true"><i></i><i></i><i></i></div>${img(name, alt, opts)}</figure>`;

const nav = [
  ['/#features', 'Features'],
  ['/themes/', 'Themes'],
  ['/demo/', 'Demo'],
  ['/#developers', 'Developers'],
  ['/security/', 'Security'],
  ['/docs/', 'Docs'],
];
const links = (current) => nav.map(([href, label]) => `<a href="${href}"${href === current ? ' aria-current="page"' : ''}>${label}</a>`).join('');

function page({ path, title, description, body, jsonld }) {
  const url = SITE + path;
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
  <meta name="description" content="${description}">
  <link rel="canonical" href="${url}">
  <link rel="icon" href="/img/logo.svg" type="image/svg+xml">
  <meta name="theme-color" content="#f5b700">
  <meta property="og:site_name" content="Mayo CMS">
  <meta property="og:type" content="website">
  <meta property="og:title" content="${title}">
  <meta property="og:description" content="${description}">
  <meta property="og:url" content="${url}">
  <meta property="og:image" content="${SITE}/img/og.png">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:image" content="${SITE}/img/og.png">
  <link rel="stylesheet" href="${versioned('style.css')}">
  <script src="${versioned('site.js')}" defer></script>${jsonld ? `\n  <script type="application/ld+json">${JSON.stringify(jsonld)}</script>` : ''}
</head>
<body>
  <a class="skip" href="#main">Skip to content</a>
  <aside class="beta-bar" aria-label="Beta notice"><strong>Beta:</strong> Mayo is in active development and not yet ready for important live sites. <a href="${REPO}/issues">Report an issue</a></aside>
  <header class="nav">
    <div class="wrap nav-in">
      <a class="brand" href="/" aria-label="Mayo home"><img src="/img/logo.svg" alt="" width="28" height="28"> Mayo</a>
      <nav class="nav-wide" aria-label="Main">${links(path)}<a class="gh" href="${REPO}">GitHub</a></nav>
      <details class="nav-menu">
        <summary>Menu</summary>
        <nav aria-label="Main (mobile)">${links(path)}<a href="${REPO}">GitHub</a></nav>
      </details>
    </div>
  </header>
  <main id="main">${body}</main>
  <footer class="foot">
    <div class="wrap foot-grid">
      <div>
        <p class="brand"><img src="/img/logo.svg" alt="" width="24" height="24"> Mayo</p>
        <p>An open-source CMS in modern JavaScript. MIT licensed. Premium themes are licensed separately.</p>
      </div>
      <nav aria-label="Product"><h2>Product</h2><a href="/#features">Features</a><a href="/themes/">Themes and plugins</a><a href="/demo/">Live demo</a><a href="/security/">Security</a><a href="${REPO}/blob/main/CHANGELOG.md">Changelog</a></nav>
      <nav aria-label="Documentation"><h2>Documentation</h2><a href="/docs/getting-started/">Getting started</a><a href="/docs/themes/">Build a theme</a><a href="/docs/plugins/">Build a plugin</a><a href="/docs/reference/rest-api/">REST API</a></nav>
      <nav aria-label="Community"><h2>Community</h2><a href="${REPO}">Source code</a><a href="${REPO}/issues">Issues</a><a href="${REPO}/blob/main/CONTRIBUTING.md">Contributing</a><a href="${REPO}/blob/main/SECURITY.md">Report a vulnerability</a></nav>
    </div>
    <p class="wrap foot-note">© 2026 Mayo. Mayo is an independent project and is not affiliated with any other CMS or company.${SUPPORT_EMAIL ? ' · <a href="/terms/">Terms</a> · <a href="/refunds/">Refunds</a> · <a href="/privacy/">Privacy</a> · <a href="/contact/">Contact</a>' : ''}</p>
  </footer>
</body>
</html>
`;
}

const feature = ({ eyebrow, title, text, points, shot, alt, flip }) => `
  <section class="section${flip ? ' alt' : ''}">
    <div class="wrap feature${flip ? ' flip' : ''}">
      <div>
        <p class="eyebrow">${eyebrow}</p>
        <h2>${title}</h2>
        <p class="sub">${text}</p>
        <ul class="ticks">${points.map((p) => `<li>${p}</li>`).join('')}</ul>
      </div>
      ${frame(shot, alt)}
    </div>
  </section>`;

const cards = (items) => `<div class="grid">${items.map(([h, p]) => `<article class="card"><h3>${h}</h3><p>${p}</p></article>`).join('')}</div>`;

const faq = [
  ['Is Mayo ready for production?', 'Not yet. It is in beta: features, package formats and the database schema can still change. Try it, build with it and keep backups.'],
  ['Can I move my existing site to Mayo?', 'You can import posts, pages, categories and tags from a standard export (WXR) file. Themes and plugins made for PHP-based systems do not run on Mayo.'],
  ['What do I need to run it?', 'Node.js 24 or 26 on Windows, macOS or Linux. SQLite is built in, so there is no database server to install. PostgreSQL and MySQL or MariaDB are supported experimentally.'],
  ['What does it cost?', 'Mayo is free and open source under the MIT licence. Some <a href="/themes/">themes and plugins</a> are paid.'],
  ['Can I try it online?', 'Yes: the <a href="/demo/">live demo</a> is a real Mayo site with a shop, bookings, courses and an open admin. It is reset every hour. For a copy of your own, put Mayo on <a href="/docs/deploy/vercel/">Vercel\'s free plan</a> (for personal, non-commercial sites).'],
];

const home = `
  <section class="hero">
    <div class="wrap center">
      <p class="pill">Open source · MIT · Beta</p>
      <h1>The CMS you know, <span>rebuilt in modern JavaScript</span></h1>
      <p class="lead">Install with a wizard, write posts and pages, switch themes and add plugins. One Node.js process, no PHP, a database that needs no setup, and third-party plugins that only get the permissions you approve.</p>
      <div class="cta center">
        <a class="btn primary" href="/docs/getting-started/">Get started</a>
        <a class="btn" href="/demo/">Try the live demo</a>
        <a class="btn" href="${REPO}">View on GitHub</a>
      </div>
      <p class="small">Runs on Windows, macOS and Linux · Needs Node.js 24 or 26</p>
      ${frame('admin-dashboard', 'The Mayo admin dashboard of a demo site with posts, pages, comments and a quick draft', { lazy: false })}
    </div>
  </section>

  <section class="section alt">
    <div class="wrap center">
      <h2>Made for the people who run websites</h2>
      ${cards([
        ['Site owners', 'A five-step setup wizard, a familiar admin, one-click themes and built-in forms, database backups and search.'],
        ['Agencies', 'Put your own name, colour and logo on the admin. Give clients roles that match their jobs.'],
        ['Developers', 'Astro or HTML themes, sandboxed plugins with hooks and filters, data models, routes, REST and a CLI.'],
      ])}
    </div>
  </section>

  <div id="features"></div>
  ${feature({
    eyebrow: 'Write',
    title: 'A block editor that stays out of the way',
    text: 'Write and arrange content with blocks, then preview before you publish.',
    points: ['Images, galleries, columns, tables, buttons and forms', 'Revisions, previews and scheduled publishing', 'Media library with automatic WebP images', 'SEO title, description and social image for every post'],
    shot: 'admin-editor',
    alt: 'Editing a post in the Mayo block editor with publishing details beside it',
  })}
  ${feature({
    flip: true,
    eyebrow: 'Design',
    title: 'Themes, and a visual builder on top',
    text: 'Change the whole look in one click, or design parts of the site yourself by drag and drop.',
    points: ['Theme Builder for posts and pages, plus header, footer and blog archive in themes that support them', 'Customiser with a draft preview for colour, logo and menu', 'Themes as simple HTML templates or full Astro projects', 'Edit theme files in the admin, with backups'],
    shot: 'admin-theme-builder',
    alt: 'The Theme Builder listing header, footer, blog archive, posts and pages designs',
  })}
  ${feature({
    eyebrow: 'Model',
    title: 'More than posts and pages',
    text: 'Describe your own content and get screens and an API for it.',
    points: ['Custom post types with many field types, including relations and repeaters', 'Model Builder: real database tables with validation and a REST API', 'No-code routes for lists, forms and JSON', 'Controllers and middleware in TypeScript, with HTML views, when you need code'],
    shot: 'admin-post-types',
    alt: 'The Post Types and Fields screen in the Mayo admin',
  })}

  <section class="section alt">
    <div class="wrap center">
      <h2>Everything else you expect</h2>
      ${cards([
        ['Users and roles', 'Six built-in roles plus your own, with passkeys, two-factor login and app passwords.'],
        ['Payments', 'Stripe Checkout for one-time and subscription payments, signed webhooks and refunds. Try it with Stripe test keys first.'],
        ['Backups', 'Database backup and restore from the admin, with a daily job. Copy your site folder to keep media, themes and plugins.'],
        ['Import and compatibility', 'A compatibility REST API and a WXR content importer.'],
        ['Automation', 'Outgoing webhooks, background jobs, redirects, sitemap and page cache.'],
        ['AI, with your approval', 'An MCP endpoint and an assistant that uses your own API key. By default AI changes wait for a person to approve them.'],
      ])}
    </div>
  </section>

  <section class="section" id="developers">
    <div class="wrap split">
      <div>
        <p class="eyebrow">For developers</p>
        <h2>Extend it with hooks and filters, in JavaScript</h2>
        <p class="sub">Plugins use actions and filters, add REST routes and admin pages, and declare the permissions they need. Third-party plugins run in a separate, locked-down Node.js process.</p>
        <div class="cta"><a class="btn primary" href="/docs/plugins/build/">Build a plugin</a><a class="btn" href="/docs/themes/">Build a theme</a></div>
      </div>
      <div class="term">
        <div class="term-bar"><i></i><i></i><i></i><span>index.cjs</span></div>
<pre tabindex="0"><code><span class="c">// permissions: "hooks:save_post", "rest:register"</span>
module.exports = {
  register(ctx) {
    ctx.hooks.on(<span class="g">'save_post'</span>, async (post) =&gt; {
      <span class="c">// react to a saved post</span>
    });

    const router = ctx.createRouter();
    router.get(<span class="g">'/hello'</span>, (req, res) =&gt; res.json({ ok: true }));
    ctx.mountApiRouter(<span class="g">'/'</span>, router);
  },
};</code></pre>
      </div>
    </div>
  </section>

  <section class="section alt">
    <div class="wrap center">
      <h2>Mayo compared with a classic PHP CMS</h2>
      <div class="table-wrap" tabindex="0" role="region" aria-label="Comparison table"><table>
        <thead><tr><th scope="col"><span class="sr">Topic</span></th><th scope="col">Classic PHP CMS</th><th scope="col">Mayo</th></tr></thead>
        <tbody>
          <tr><th scope="row">Runtime</th><td>PHP and a web server</td><td>One Node.js process</td></tr>
          <tr><th scope="row">Database</th><td>A MySQL server to set up</td><td>SQLite file, nothing to set up</td></tr>
          <tr><th scope="row">Plugins</th><td>Run with full access</td><td>Third-party plugins are sandboxed</td></tr>
          <tr><th scope="row">Themes</th><td>PHP templates</td><td>HTML or Astro</td></tr>
          <tr><th scope="row">Ecosystem</th><td>Very large and mature</td><td>New and small</td></tr>
          <tr><th scope="row">Maturity</th><td>Proven in production</td><td>Beta</td></tr>
        </tbody>
      </table></div>
    </div>
  </section>

  <section class="section" id="install">
    <div class="wrap split">
      <div>
        <h2>Install with one line</h2>
        <p class="sub">The installer downloads, builds and starts Mayo in a <code>mayo</code> folder in your home folder. It needs no administrator rights, and fetches Node.js 26 for itself if you do not have it.</p>
        <div class="cta"><a class="btn primary" href="/docs/install/">Installation guide</a><a class="btn" href="/docs/deploy/">Deploying</a></div>
        <p class="small">Read the scripts first: <a href="/install.sh">install.sh</a> · <a href="/install.ps1">install.ps1</a></p>
      </div>
      <div class="installs">
        <div class="term">
          <div class="term-bar"><i></i><i></i><i></i><span>macOS and Linux</span><button type="button" class="copy" data-copy="#install-sh" hidden>Copy</button></div>
<pre tabindex="0"><code id="install-sh">curl -fsSL https://mayo.devyogesh.com/install.sh | sh</code></pre>
        </div>
        <div class="term">
          <div class="term-bar"><i></i><i></i><i></i><span>Windows PowerShell</span><button type="button" class="copy" data-copy="#install-ps1" hidden>Copy</button></div>
<pre tabindex="0"><code id="install-ps1">irm https://mayo.devyogesh.com/install.ps1 | iex</code></pre>
          <p class="term-note">Then open <span class="g">http://localhost:4444/setup</span></p>
        </div>
      </div>
    </div>
  </section>

  <section class="section alt">
    <div class="wrap narrow">
      <h2>Questions</h2>
      ${faq.map(([q, a]) => `<details class="faq"><summary>${q}</summary><p>${a}</p></details>`).join('')}
    </div>
  </section>`;

// [slug, name, price, text, version of the demo, on sale]
const premium = [
  ['studio', 'Studio', '$5', 'Design studio or agency: a camera that pulls back from a sketch to a whole town, projects hung like pictures and "What would it cost?".', '2.0.0', true],
  ['journal', 'Journal', '$5', 'Magazine or blog: a cover with a loupe, a photo printed in four colours as you scroll, and a finder for what fits in your minutes.', '2.0.0', true],
  ['launch', 'Launch', '$5', 'App or SaaS: tasks that float on water, "How full is your week?" and plans with prices.', '2.0.0', true],
  ['practice', 'Practice', '$5', 'Law firm or advisor: a long clause that becomes a plain sentence, "Which of these is you?" with every step, and the team.', '2.0.0', true],
  ['bistro', 'Bistro', '$5', 'Restaurant: a menu that crosses off what you do not eat, one evening told in lamps, tables and opening hours.', '2.0.0', true],
  ['verbena', 'Verbena', '$5', 'Salon, spa and skin clinic: a skin-need picker, bookable treatments, a daily routine, an ingredient guide and products from Mayo Shop.', '1.0.0', true],
  // Shop themes: made for the Mayo Shop plugin.
  ['atelier', 'Atelier', '$5', 'Workshop and maker site: a mending guide with prices, commission steps, materials, a bench list and an optional shop.', '2.0.0', true],
  ['loom', 'Loom', '$5', 'Clothing label or fabric maker: a scene that weaves your photos as you scroll, a size finder, shop the picture and a repair counter. Products need the Mayo Shop plugin ($2/month).', '2.0.0', true],
  ['volt', 'Volt', '$5', 'Audio and electronics store: a loudspeaker that comes apart as you scroll, a comparison of devices and a hearing test. Products need the Mayo Shop plugin ($2/month).', '2.0.2', true],
  ['botanica', 'Botanica', '$5', 'Herbal skincare maker or grower: a glasshouse that clears, jars that fill from spring to winter and a border that finds the plant for your skin. Products need the Mayo Shop plugin ($2/month).', '2.0.0', true],
  ['carved', 'Carved', '$5', 'Furniture maker or joiner: a chair put together in 3D as you scroll, a floor plan to place furniture in your room and the days to delivery. Products need the Mayo Shop plugin ($2/month).', '2.0.0', true],
  ['gilt', 'Gilt', '$5', 'Goldsmith or jeweller: a ring that goes from molten gold to a mirror as you scroll, an engraving preview and a ring sizer at true scale. Products need the Mayo Shop plugin ($2/month).', '2.0.0', true],
  ['pantry', 'Pantry', '$5', 'Grocer, deli or farm shop: a table that is laid as you scroll, "What can I cook with this?" and a season calendar. Products need the Mayo Shop plugin ($2/month).', '2.0.0', true],
  ['foundry', 'Foundry', '$5', 'Shop for templates and digital files: an empty grid that becomes a page, a licence chooser and a change list. Products need the Mayo Shop plugin ($2/month).', '2.0.0', true],
  ['stride', 'Stride', '$5', 'Running and sports shop: a run from night to sunrise as you scroll, a shoe finder and the club week. Products need the Mayo Shop plugin ($2/month).', '2.0.0', true],
  ['kindling', 'Kindling', '$5', 'Toy and gift shop made of paper: a sheet that folds into an animal, a gift finder by age and gift wrapping. Products need the Mayo Shop plugin ($2/month).', '2.0.0', true],
];
// [slug, name, text, version of the demo]. Demos and pictures come from the demo builder in mayo-premium (demo/build.mjs --free).
const free = [
  ['beacon', 'Beacon', 'Landing page for a product or app: features, pricing plans, customer quotes and common questions.', '1.0.0'],
  ['business', 'Business', 'Company and agency theme with hero, services, testimonials and blog.', '1.0.2'],
  ['cadence', 'Cadence', 'Podcast theme with a built-in audio player, episode list and show notes.', '1.0.0'],
  ['commons', 'Commons', 'Membership site for a club or newsletter: perks, plans and members-only posts.', '1.0.0'],
  ['counter', 'Counter', 'Small shop: products are normal posts with a price and a buy button.', '1.0.0'],
  ['ember', 'Ember', 'Restaurant and café: menu with prices, opening hours and table booking.', '1.0.0'],
  ['folio', 'Folio', 'Portfolio: a big introduction and your work as picture tiles with filters.', '1.0.0'],
  ['garland', 'Garland', 'Wedding: date and venue, a timeline of the day, travel, gifts and RSVP.', '1.0.0'],
  ['hearth', 'Hearth', 'Real estate: listings with price, beds and area, viewings and valuations.', '1.0.0'],
  ['keystone', 'Keystone', 'Local services: tap-to-call, services, areas, reviews and quote requests.', '1.0.0'],
  ['kindred', 'Kindred', 'Nonprofit: donate button, impact figures, programmes and stories.', '1.0.0'],
  ['landing', 'Landing', 'Product landing page with features, pricing and FAQ.', '1.0.2'],
  ['loupe', 'Loupe', 'Photography: an uncropped photo wall, shot details and a full-screen viewer.', '1.0.0'],
  ['mac', 'MAC', 'Agency landing page with your case studies, customer quotes, FAQ and dark panels. Based on the MIT-licensed MAC template by Hummingbird UI.', '1.1.0'],
  ['magazine', 'Magazine', 'News and blog theme with a featured grid, categories and author pages.', '1.0.2'],
  ['margin', 'Margin', 'Reading-first blog: one calm column, large type and reading time.', '1.0.0'],
  ['podium', 'Podium', 'Event and conference: schedule, speakers, tickets and sponsors.', '1.0.0'],
  ['portfolio', 'Portfolio', 'Project grid, case-study page and a contact section.', '1.0.2'],
  ['press', 'Press', 'News magazine: masthead, lead story and a section for each big category.', '1.0.0'],
  ['quire', 'Quire', 'Documentation and help centre: sidebar, page contents, search and release notes.', '1.0.0'],
  ['signal', 'Signal', 'Agency and studio: services, case studies and client quotes.', '1.0.0'],
  ['syllabus', 'Syllabus', 'Courses: level, length and price, a course outline and an enrol button.', '1.0.0'],
  ['vita', 'Vita', 'Resume and CV: experience timeline, skills, selected work and a clean printout.', '1.0.0'],
];

const themes = `
  <section class="hero compact">
    <div class="wrap center">
      <h1>Themes and plugins</h1>
      <p class="lead">Free themes and plugins install from Admin → Marketplace. Packages in the official catalogue are signed and verified before install.</p>
      <div class="cta center"><a class="btn primary" href="/demo/">Try the live demo</a></div>
    </div>
  </section>
  <section class="section">
    <div class="wrap">
      <h2>Premium themes</h2>
      <p class="sub">Pay once. One key for one website, with a year of updates. <a href="/refunds/">No refunds, one hour of support included</a>.</p>
      <div class="grid">${premium
        .map(([slug, name, price, text, version, onSale]) => {
          const buy = onSale
            ? `<form method="post" action="/store/checkout.php"><button class="btn primary" type="submit" name="theme" value="${slug}">Buy ${name}</button></form>`
            : '<p><strong>Coming soon</strong></p>';
          return `<article class="card theme" id="${slug}">${img(`theme-${slug}`, `${name} theme home page`, { width: 960, height: 720 })}<div class="theme-body"><h3>${name} <span class="tag">${price}</span></h3><p>${text}</p><p><a class="btn" href="/theme/${slug}-${version}/">View ${name} demo</a></p>${buy}</div></article>`;
        })
        .join('')}</div>
    </div>
  </section>
  <section class="section">
    <div class="wrap">
      <h2>Premium plugins</h2>
      <p class="sub">Billed monthly, cancel any time. New installs and updates need an active subscription. <a href="/refunds/">No refunds, one hour of support included</a>.</p>
      <div class="grid"><article class="card"><h3>Mayo Shop <span class="tag">$2/month</span></h3><p>Sell products from your Mayo site: catalogue, cart, stock, orders and order emails, with Stripe or Razorpay checkout.</p><form method="post" action="/store/checkout.php"><button class="btn primary" type="submit" name="theme" value="mayo-shop">Subscribe to Mayo Shop</button></form></article><article class="card"><h3>Mayo Booking Pro <span class="tag">$2/month</span></h3><p>Take appointments on your Mayo site: several staff members, services, weekly hours, breaks between bookings, and confirmation emails.</p><form method="post" action="/store/checkout.php"><button class="btn primary" type="submit" name="theme" value="mayo-booking-pro">Subscribe to Mayo Booking Pro</button></form></article><article class="card"><h3>Mayo Courses <span class="tag">$2/month</span></h3><p>Teach on your Mayo site: modules and lessons, free or paid enrolment, progress, quizzes and printable certificates.</p><form method="post" action="/store/checkout.php"><button class="btn primary" type="submit" name="theme" value="mayo-courses">Subscribe to Mayo Courses</button></form></article></div>
      <h3 class="spaced">Coming soon</h3>
      <p class="sub">Not on sale yet. All of these run in the <a href="/demo/">live demo</a>.</p>
      ${cards([
        ['Gift Cards', 'Sell balances and let customers pay with them in the cart.'],
        ['Wholesale', 'Trade accounts with their own prices and minimum quantities.'],
        ['Bundles and Wishlist', 'Discounts for products bought together, and saved products.'],
        ['Memberships', 'Plans, and pages that only members can read.'],
        ['Reviews and CRM', 'Product reviews with approval; contacts, deals and notes.'],
      ])}
    </div>
  </section>
  <section class="section alt">
    <div class="wrap">
      <h2>Free themes</h2>
      <p class="sub">Every demo shows the real theme with sample content. Forms and search work on a real site only.</p>
      <div class="grid">${free
        .map(([slug, name, text, version]) => `<article class="card theme" id="${slug}">${img(`theme-${slug}`, `${name} theme home page`, { width: 960, height: 720 })}<div class="theme-body"><h3>${name} <span class="tag">Free</span></h3><p>${text}</p><p><a class="btn" href="/theme/${slug}-${version}/">View ${name} demo</a></p></div></article>`)
        .join('')}</div>
      <h2 class="spaced">Free plugins</h2>
      ${cards([
        ['Mayo SEO', 'Verification codes, social tags and no-index for search result pages.'],
        ['Social Share', 'Plain share links, with no third-party scripts.'],
        ['Related Posts', 'Shows related articles under a post.'],
      ])}
    </div>
  </section>
  <section class="section">
    <div class="wrap center narrow">
      <h2>Build your own</h2>
      <p class="sub">Themes and plugins are ZIP packages with a small manifest.</p>
      <div class="cta center"><a class="btn primary" href="/docs/themes/">Theme guide</a><a class="btn" href="/docs/plugins/">Plugin guide</a></div>
    </div>
  </section>`;

const demo = `
  <section class="hero compact">
    <div class="wrap center">
      <h1>Live demo</h1>
      <p class="lead">A real Mayo site for a made-up leather workshop, with 15 plugins switched on. Shop, book, learn, then sign in and look at the admin.</p>
      <div class="cta center"><a class="btn primary" href="${DEMO}/">Open the demo site</a><a class="btn" href="${DEMO}/login">Open the admin</a></div>
      <p class="small">Admin sign-in: <code>demo@example.com</code> · <code>Mayo-demo-2026</code></p>
    </div>
  </section>
  <section class="section">
    <div class="wrap">
      <h2>Things to try</h2>
      ${cards([
        ['Buy something', `Add a piece from the <a href="${DEMO}/shop">shop</a>, use the code <code>WELCOME10</code> and the gift card <code>GC-TEST-TEST-TEST-TEST</code>, and place the order. No money is taken.`],
        ['Follow it in the admin', 'Sign in and open Orders: the order you placed is there, with its stock change and timeline.'],
        ['Book a repair', `Choose a service, a day and a free time on the <a href="${DEMO}/book">booking page</a>.`],
        ['Take a course', `Sign in and finish lessons in a <a href="${DEMO}/courses">course</a>. Your progress is saved.`],
        ['Buy at trade prices', `Sign in, then add ten card cases to the cart: the demo account has <a href="${DEMO}/wholesale">wholesale</a> prices.`],
        ['Look around the admin', 'Editor, menus, theme colours, forms, search, redirects, users and more.'],
      ])}
    </div>
  </section>
  <section class="section alt">
    <div class="wrap narrow">
      <h2>Good to know</h2>
      <ul class="ticks">
        <li>Everything is reset every hour. Orders and bookings you make disappear then.</li>
        <li>Use made-up details. Everyone who signs in can see what others typed.</li>
        <li>No emails are sent and no payments are taken.</li>
        <li>In the admin you can look at almost everything, but most changes are switched off. To change things freely, <a href="/docs/getting-started/">install Mayo</a>: it is free.</li>
      </ul>
    </div>
  </section>`;

const security = `
  <section class="hero compact">
    <div class="wrap center">
      <h1>Security</h1>
      <p class="lead">What Mayo does to protect a site, and where the limits are.</p>
    </div>
  </section>
  <section class="section">
    <div class="wrap">
      <h2>Protections</h2>
      ${cards([
        ['Plugin sandbox', 'Third-party plugins run in a separate Node.js process with the permission model and a JavaScript sandbox. They cannot write files, and reach the network only for hosts an administrator approves.'],
        ['Permission consent', 'A plugin lists what it needs. An administrator approves it before activation.'],
        ['Sign-in', 'Argon2id password hashing, two-factor codes, passkeys, app passwords and rate limits.'],
        ['Browser protections', 'A Content Security Policy that blocks inline scripts, frame protection and a same-origin check against cross-site requests.'],
        ['Input and uploads', 'Request validation, HTML sanitising and scanning of uploaded themes and plugins.'],
        ['Outbound requests', 'Plugin and webhook requests connect only to the address that was checked, which blocks DNS rebinding to private networks.'],
      ])}
    </div>
  </section>
  <section class="section alt">
    <div class="wrap narrow">
      <h2>Limits you should know</h2>
      <ul class="ticks">
        <li>Mayo is beta software and has not completed an external security audit.</li>
        <li>The plugin sandbox is defence in depth, not a hard boundary against deliberately malicious code. Install only plugins you trust.</li>
        <li>A sandboxed plugin with permission to change content can still change it. Approve only what you trust.</li>
        <li>Astro themes are code that runs inside the main server process. Install only themes you trust.</li>
        <li>Upload scanning catches known patterns. It is not proof that a package is safe.</li>
      </ul>
      <h2 class="spaced">Report a vulnerability</h2>
      <p>Please report privately, as described in the <a href="${REPO}/blob/main/SECURITY.md">security policy</a>. Do not open a public issue.</p>
    </div>
  </section>`;

const mail = `<a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>`;
const legal = (title, intro, sections) => `
  <section class="hero compact">
    <div class="wrap center">
      <h1>${title}</h1>
      <p class="lead">${intro}</p>
    </div>
  </section>
  <section class="section">
    <div class="wrap narrow">${sections.map(([h, t]) => `<h2>${h}</h2><p>${t}</p>`).join('')}</div>
  </section>`;

const legalPages = [
  {
    slug: 'terms',
    title: 'Terms of sale',
    description: 'Terms for buying premium Mayo themes and plugins.',
    body: legal('Terms of sale', 'What you get when you buy a premium Mayo theme.', [
      ['Who sells', `Mayo premium themes are made by ${SELLER}, an individual developer in India. Payments are handled by Dodo Payments as merchant of record: Dodo is the seller on your invoice and collects any tax.`],
      ['Your licence', 'One licence key lets you install one theme on one live website and change it for that website. Copies used for development on your own computer do not count. You may not resell, share or publish the theme, or bundle it with another product.'],
      ['Updates', 'A purchase includes one year of updates. After that the theme you installed keeps working.'],
      ['Refunds and support', 'Premium themes are not refundable. Instead, each purchase includes one hour of support; the <a href="/refunds/">refund and support page</a> has the details.'],
      ['The Mayo CMS', 'Mayo itself is free, open source under the MIT licence, and currently in beta. Do not rely on it for an important live site without your own backups and testing.'],
      ['Warranty and liability', 'Themes are provided as they are. To the extent the law allows, our total liability for a purchase is limited to the amount you paid for it. Rights that the law gives you as a consumer are not affected.'],
      ['Law', `These terms are governed by the laws of India. Questions: ${mail}.`],
    ]),
  },
  {
    slug: 'refunds',
    title: 'No refunds, and one hour of support',
    description: 'Premium Mayo themes are not refundable. Each purchase includes one hour of support.',
    body: legal('No refunds, and one hour of support', 'Premium themes are not refundable. Every purchase includes one hour of support instead.', [
      ['No refunds', 'A premium theme is a digital product. You can download it and use it as soon as you pay, so we do not offer refunds once a purchase is made. Please look at the live preview, the screenshots and the free themes first, and ask us anything before you buy.'],
      ['One hour of support instead', `Every purchase includes one hour of support from the maker for Mayo CMS and the theme you bought: installing the theme, setting it up, and fixing bugs in it. Write to ${mail} from the address you bought with, and say which theme it is. The hour can be used in parts, any time during the year of updates that comes with your licence.`],
      ['Charged by mistake', `If you were charged twice, or the payment went through but you received no key, write to ${mail}. We will fix it, and if a payment cannot be fixed we will have it returned through Dodo Payments.`],
      ['Your legal rights', 'This policy does not take away rights that the law gives you as a consumer where you live. By buying, you ask us to deliver the digital theme straight away.'],
    ]),
  },
  {
    slug: 'privacy',
    title: 'Privacy policy',
    description: 'What this website and the theme store record about you.',
    body: legal('Privacy policy', 'We collect only what is needed to sell and support themes.', [
      ['This website', 'The pages set no advertising or analytics cookies. Our hosting company, Hostinger, keeps ordinary server logs such as IP address, browser and time.'],
      ['The live demo', 'The <a href="/demo/">live demo</a> runs on a separate server at Oracle Cloud. It uses cookies for the cart and for signing in. What you type there can be seen by other visitors who sign in, and is deleted when the demo is reset every hour, so please use made-up details.'],
      ['When you buy', 'Dodo Payments takes your payment details; we never see your card or bank details. We store your email address, the theme you bought, the payment reference, a fingerprint of your licence key and, when you install the theme, the name of your website. Short-lived request counts by IP address protect the store against abuse.'],
      ['Why, and how long', 'We use this to deliver your key, give you updates and answer you. We keep purchase records as long as the licence and tax rules require. We do not sell your data or send marketing mail.'],
      ['Mayo installations', 'A Mayo site that you install is yours. It does not send your content or visitors to us. It contacts this website to read the catalogue, to look for new versions and to download what you install.'],
      ['Your choices', `Write to ${mail} to see, correct or delete your data.`],
    ]),
  },
  {
    slug: 'contact',
    title: 'Contact',
    description: 'How to reach the maker of Mayo.',
    body: legal('Contact', `Write to ${mail}.`, [
      ['Purchases and licences', 'Send the message from the email address you bought with, and include the theme name. Never send your full card number or any password.'],
      ['Bugs and ideas', `Open an issue on <a href="${REPO}/issues">GitHub</a>. For a security problem, follow <a href="${REPO}/blob/main/SECURITY.md">the security policy</a> instead of posting it publicly.`],
      ['Who we are', `Mayo is made by ${SELLER} in India.`],
    ]),
  },
].map((p) => ({ file: `${p.slug}/index.html`, path: `/${p.slug}/`, title: `${p.title} · Mayo CMS`, description: p.description, body: p.body }));

const pages = [
  {
    file: 'index.html',
    path: '/',
    title: 'Mayo CMS: an open-source CMS built on Node.js',
    description: 'Mayo is a free, open-source CMS built with Node.js, Astro and React. Setup wizard, block editor, themes, sandboxed plugins and SQLite. Currently in beta.',
    body: home,
    jsonld: {
      '@context': 'https://schema.org',
      '@type': 'SoftwareApplication',
      name: 'Mayo CMS',
      applicationCategory: 'Content management system',
      operatingSystem: 'Windows, macOS, Linux',
      url: `${SITE}/`,
      image: `${SITE}/img/og.png`,
      license: 'https://opensource.org/license/mit',
      offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
    },
  },
  { file: 'themes/index.html', path: '/themes/', title: 'Mayo themes and plugins', description: 'Free and premium themes and free plugins for Mayo, the open-source CMS in modern JavaScript.', body: themes },
  { file: 'demo/index.html', path: '/demo/', title: 'Live demo of Mayo CMS', description: 'Try Mayo online: a real site with a shop, bookings, courses and an open admin. Reset every hour, no account needed.', body: demo },
  { file: 'security/index.html', path: '/security/', title: 'Security in Mayo CMS', description: 'How Mayo sandboxes plugins, protects sign-in and validates uploads, the limits to know about, and how to report a vulnerability.', body: security },
  ...(SUPPORT_EMAIL ? legalPages : []),
];

for (const p of pages) {
  mkdirSync(dirname(join(out, p.file)), { recursive: true });
  writeFileSync(join(out, p.file), page(p));
}
// The plugin.json JSON Schema, at the address the docs and the schema's own "$id" point to.
mkdirSync(join(out, 'schemas'), { recursive: true });
copyFileSync(join(out, '..', '..', 'plugins', 'plugin.schema.json'), join(out, 'schemas', 'plugin.schema.json'));
writeFileSync(join(out, 'robots.txt'), `User-agent: *\nAllow: /\n\nSitemap: ${SITE}/sitemap.xml\nSitemap: ${SITE}/docs/sitemap-index.xml\n`);
writeFileSync(
  join(out, 'sitemap.xml'),
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${pages.map((p) => `  <url><loc>${SITE}${p.path}</loc></url>`).join('\n')}\n</urlset>\n`
);
console.log(`Wrote ${pages.length} pages, robots.txt and sitemap.xml to ${out}`);
