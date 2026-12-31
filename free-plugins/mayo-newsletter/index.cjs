// @ts-check
/**
 * Newsletter: a sign-up page with double opt-in.
 *
 * - `/newsletter` shows a sign-up form; the address is saved as `pending` and gets a confirmation email.
 * - The email links to `/newsletter/confirm?token=...`, a page with a "Confirm" button (a form POST, so mail
 *   scanners that open links do not subscribe anyone). Confirming sends a welcome email with the
 *   unsubscribe link `/newsletter/unsubscribe?token=...` (also a button).
 * - Only a SHA-256 hash of the link key is stored. The answer to a sign-up never says whether the address
 *   was already on the list.
 * - Admins see the list and counts under Newsletter in the admin (routes need `settings:manage`).
 */
const crypto = require('crypto');
const { URL } = require('url');

const MODEL = 'signup';
const EMAIL_RE = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/;
const TOKEN_RE = /^[a-f0-9]{64}$/;
const STATUSES = ['pending', 'confirmed', 'unsubscribed'];

/** One CSV cell: quoted, quotes doubled, and a leading formula character neutralised. */
function csvCell(value) {
  const text = String(value ?? '');
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
}

/** @param {string} v */
function html(v) {
  return v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** @param {string} token */
function hash(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/** @param {unknown} v */
function cleanEmail(v) {
  const email = String(v ?? '').trim().toLowerCase();
  return email.length <= 254 && EMAIL_RE.test(email) ? email : null;
}

/** @param {unknown} v */
function cleanToken(v) {
  const token = String(v ?? '').trim().toLowerCase();
  return TOKEN_RE.test(token) ? token : null;
}

/**
 * "https://example.com/" -> "https://example.com"; anything else -> null.
 * @param {unknown} v
 */
function cleanAddress(v) {
  try {
    const url = new URL(String(v ?? '').trim());
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
  } catch {
    return null;
  }
}

/** @type {import('mayocms/plugin').MayoPlugin} */
module.exports = {
  csvCell,
  register(ctx) {
    /** @param {string} key @param {string} fallback */
    const setting = async (key, fallback) => String((await ctx.options.get(key)) ?? '').trim() || fallback;
    const siteAddress = async () => cleanAddress(await ctx.options.get('site_address'));
    const title = () => setting('title', 'Newsletter');

    /** @param {string} email */
    const findByEmail = async (email) => {
      const found = await ctx.models.list(MODEL, { where: { email }, limit: 1 });
      return found.items[0] ?? null;
    };
    /** @param {string} token */
    const findByToken = async (token) => {
      const found = await ctx.models.list(MODEL, { where: { token_hash: hash(token) }, limit: 1 });
      return found.items[0] ?? null;
    };

    // ---- Public pages -------------------------------------------------------------------------------
    ctx.site.page('/newsletter', async ({ query }) => {
      const pageTitle = (await title()).slice(0, 80);
      if (!(await siteAddress())) return { title: pageTitle, html: '<p>Sign-up opens soon.</p>' };
      if (query.sent === '1') {
        return { title: pageTitle, html: '<p><strong>Almost done.</strong> Check your inbox and open the link in our email to confirm.</p>' };
      }
      const intro = (await setting('intro', 'Get new posts by email. You can unsubscribe at any time.')).slice(0, 500);
      return {
        title: pageTitle,
        html: `<p>${html(intro)}</p>${query.error === '1' ? '<p><strong>Please enter a valid email address.</strong></p>' : ''}`,
        forms: [{ action: '/subscribe', submit: 'Subscribe', fields: [{ name: 'email', label: 'Email address', type: 'email', required: true }] }],
      };
    });

    ctx.site.page('/newsletter/confirm', async ({ query }) => {
      const pageTitle = (await title()).slice(0, 80);
      if (query.done === '1') return { title: pageTitle, html: '<p><strong>You are subscribed.</strong> Thank you!</p>' };
      const token = cleanToken(query.token);
      if (!token || query.bad === '1') {
        return { title: pageTitle, html: '<p>This confirmation link is not valid any more. <a href="/newsletter">Sign up again</a>.</p>' };
      }
      return {
        title: pageTitle,
        html: '<p>Press the button to confirm your subscription.</p>',
        forms: [{ action: '/confirm', submit: 'Confirm my subscription', fields: [{ name: 'token', type: 'hidden', value: token }] }],
      };
    });

    ctx.site.page('/newsletter/unsubscribe', async ({ query }) => {
      const pageTitle = (await title()).slice(0, 80);
      if (query.done === '1') return { title: pageTitle, html: '<p><strong>You are unsubscribed.</strong> You will not get any more emails from us.</p>' };
      const token = cleanToken(query.token);
      if (!token || query.bad === '1') return { title: pageTitle, html: '<p>This unsubscribe link is not valid.</p>' };
      return {
        title: pageTitle,
        html: '<p>Press the button to stop getting our emails.</p>',
        forms: [{ action: '/unsubscribe', submit: 'Unsubscribe', fields: [{ name: 'token', type: 'hidden', value: token }] }],
      };
    });

    ctx.site.render('post:after-content', async (context) => {
      if (!context.post || context.post.type === 'page') return '';
      if (String((await ctx.options.get('show_after_posts')) ?? 'true') !== 'true') return '';
      if (!(await siteAddress())) return '';
      return `<p><a href="/newsletter">${html((await title()).slice(0, 80))}</a>: get new posts by email.</p>`;
    });

    // ---- Form routes (public) -----------------------------------------------------------------------
    const r = ctx.createRouter();
    const PUBLIC = { auth: 'public' };

    r.post('/subscribe', async (req, res) => {
      const base = await siteAddress();
      if (!base) return res.redirect('/newsletter');
      const email = cleanEmail(req.body?.email);
      if (!email) return res.redirect('/newsletter?error=1');
      const existing = await findByEmail(email);
      // Already confirmed: say nothing new (the same answer as for a new address).
      if (existing?.status === 'confirmed') return res.redirect('/newsletter?sent=1');
      const token = crypto.randomBytes(32).toString('hex');
      const data = { status: 'pending', token_hash: hash(token) };
      if (existing) await ctx.models.update(MODEL, existing.id, data);
      else await ctx.models.create(MODEL, { email, ...data });
      const name = (await title()).slice(0, 80);
      const link = `${base}/newsletter/confirm?token=${token}`;
      await ctx.mail.send({
        to: email,
        subject: `Confirm your subscription: ${name}`.slice(0, 200),
        text: `Someone (we hope you) asked to get "${name}" by email.\n\nConfirm here: ${link}\n\nIf it was not you, ignore this email and nothing happens.`,
      });
      res.redirect('/newsletter?sent=1');
    }, PUBLIC);

    r.post('/confirm', async (req, res) => {
      const token = cleanToken(req.body?.token);
      const row = token ? await findByToken(token) : null;
      if (!token || !row || row.status === 'unsubscribed') return res.redirect('/newsletter/confirm?bad=1');
      if (row.status === 'pending') {
        await ctx.models.update(MODEL, row.id, { status: 'confirmed', confirmed_at: new Date().toISOString() });
        const base = await siteAddress();
        if (base) {
          const name = (await title()).slice(0, 80);
          await ctx.mail.send({
            to: String(row.email),
            subject: `You are subscribed: ${name}`.slice(0, 200),
            text: `Thank you for subscribing to "${name}".\n\nTo stop getting our emails, open: ${base}/newsletter/unsubscribe?token=${token}`,
          });
        }
      }
      res.redirect('/newsletter/confirm?done=1');
    }, PUBLIC);

    r.post('/unsubscribe', async (req, res) => {
      const token = cleanToken(req.body?.token);
      const row = token ? await findByToken(token) : null;
      if (!row) return res.redirect('/newsletter/unsubscribe?bad=1');
      if (row.status !== 'unsubscribed') await ctx.models.update(MODEL, row.id, { status: 'unsubscribed' });
      res.redirect('/newsletter/unsubscribe?done=1');
    }, PUBLIC);

    // ---- Admin routes -------------------------------------------------------------------------------
    const ADMIN = { auth: 'settings:manage' };

    r.get('/stats', async (_req, res) => {
      const counts = await Promise.all(STATUSES.map(async (status) => (await ctx.models.list(MODEL, { where: { status }, limit: 1 })).total));
      res.json([
        { label: 'Confirmed', value: counts[1] },
        { label: 'Waiting for confirmation', value: counts[0] },
        { label: 'Unsubscribed', value: counts[2] },
      ]);
    }, ADMIN);

    r.get('/subscribers', async (req, res) => {
      const page = Math.max(1, Math.floor(Number(req.query.page ?? 1)) || 1);
      const limit = Math.min(100, Math.max(1, Math.floor(Number(req.query.limit ?? 50)) || 50));
      const search = String(req.query.search ?? '').slice(0, 100);
      const status = String(req.query.status ?? '');
      const result = await ctx.models.list(MODEL, {
        page,
        limit,
        search: search || undefined,
        sort: '-created_at',
        where: STATUSES.includes(status) ? { status } : undefined,
      });
      // Never send the link key hash to the browser.
      const items = result.items.map((/** @type {Record<string, unknown>} */ s) => ({
        id: s.id,
        email: s.email,
        status: s.status,
        created_at: s.created_at,
        confirmed_at: s.confirmed_at ?? null,
      }));
      res.json({ items, total: result.total });
    }, ADMIN);

    // Confirmed subscribers as CSV for the owner's mail service (formula-safe cells).
    r.get('/subscribers.csv', async (_req, res) => {
      const rows = [];
      for (let page = 1; page <= 100; page++) {
        const result = await ctx.models.list(MODEL, { page, limit: 100, sort: 'created_at', where: { status: 'confirmed' } });
        rows.push(...result.items);
        if (rows.length >= result.total || result.items.length === 0) break;
      }
      const csv = ['email,signed_up,confirmed', ...rows.map((s) => [csvCell(s.email), csvCell(s.created_at), csvCell(s.confirmed_at ?? '')].join(','))].join('\n') + '\n';
      if (typeof res.file === 'function') return res.file('subscribers.csv', csv);
      return res.json({ csv });
    }, ADMIN);

    r.delete('/subscribers/:id', async (req, res) => {
      await ctx.models.delete(MODEL, String(req.params.id));
      res.json({ deleted: true });
    }, ADMIN);

    ctx.mountApiRouter('/', r);

    // ---- Personal data (export / erase) -------------------------------------------------------------
    // The subscriber row is what this plugin holds about a person; the link key hash never leaves.
    ctx.hooks.on('privacy_export_data', async (value, context) => {
      const email = cleanEmail(context?.email);
      const row = email ? await findByEmail(email) : null;
      return {
        ...value,
        'mayo-newsletter': row
          ? [{ email: row.email, status: row.status, signedUpAt: row.created_at ?? null, confirmedAt: row.confirmed_at ?? null }]
          : [],
      };
    });
    ctx.hooks.on('privacy_erase', async (context) => {
      const email = cleanEmail(context?.email);
      const row = email ? await findByEmail(email) : null;
      if (row) await ctx.models.delete(MODEL, String(row.id));
    });
  },
};
