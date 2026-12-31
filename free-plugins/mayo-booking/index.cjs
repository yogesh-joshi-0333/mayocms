// @ts-check
/**
 * Booking: appointment requests without scripts.
 *
 * - `/book` step 1: the visitor picks a service and an open day (form POST to `/pick`, which only redirects).
 * - `/book?service=...&date=...` step 2: only the free times of that day, plus name, email and a message
 *   (form POST to `/request`). Each request holds its time through the unique `slot` field ("YYYY-MM-DD HH:MM"),
 *   so two visitors can never get the same time, even at the same moment. A declined or cancelled booking
 *   gets `slot = "free:<id>"`, which frees the time.
 * - The visitor gets an email with a cancel link (`/book/cancel?token=...`, a page with a button, so mail
 *   scanners that open links cancel nothing). Only a SHA-256 hash of the link key is stored.
 * - Admin → Bookings: counts and the list, Confirm / Decline (emails the visitor) / Delete. Routes need
 *   `settings:manage`; the link key hash is never sent to the browser.
 * - Days are counted in UTC and the first bookable day is tomorrow, so no request is for a time already past.
 */
const crypto = require('crypto');
const { URL } = require('url');

const MODEL = 'booking';
const EMAIL_RE = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/;
const TOKEN_RE = /^[a-f0-9]{64}$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const STATUSES = ['requested', 'confirmed', 'declined', 'cancelled'];
const ACTIVE = ['requested', 'confirmed'];
const DAY_MS = 24 * 60 * 60 * 1000;

/** @param {string} v */
function html(v) {
  return v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** @param {string} token */
function hash(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/** One line of visitor text: no control characters or line breaks, trimmed, at most `max` characters. */
function line(/** @type {unknown} */ v, /** @type {number} */ max) {
  return String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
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

/** "https://example.com/" -> "https://example.com"; anything else -> null. @param {unknown} v */
function cleanAddress(v) {
  try {
    const url = new URL(String(v ?? '').trim());
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
  } catch {
    return null;
  }
}

/** "09:30" -> 570, anything else -> null. @param {unknown} v */
function minutes(v) {
  const m = TIME_RE.exec(String(v ?? '').trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** 570 -> "09:30". @param {number} n */
function clock(n) {
  return `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
}

/** A Date at 00:00 UTC -> "2026-12-28". @param {Date} d */
function isoDay(d) {
  return d.toISOString().slice(0, 10);
}

/** @param {unknown} v @param {number} fallback @param {number} min @param {number} max */
function bounded(v, fallback, min, max) {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
}

/** @type {import('mayocms/plugin').MayoPlugin} */
module.exports = {
  register(ctx) {
    /** @param {string} key @param {string} fallback */
    const setting = async (key, fallback) => String((await ctx.options.get(key)) ?? '').trim() || fallback;
    const siteAddress = async () => cleanAddress(await ctx.options.get('site_address'));
    const title = async () => (await setting('title', 'Book an appointment')).slice(0, 80);

    /** Everything the pages and routes need from the settings, cleaned. */
    const schedule = async () => {
      const services = (await setting('services', 'Appointment'))
        .split(',')
        .map((s) => line(s, 80))
        .filter(Boolean)
        .slice(0, 30);
      const dayNames = (await setting('days', 'Mon, Tue, Wed, Thu, Fri')).split(',').map((d) => d.trim().slice(0, 3).toLowerCase());
      const openDays = DAY_NAMES.map((d, i) => (dayNames.includes(d.toLowerCase()) ? i : -1)).filter((i) => i >= 0);
      const from = minutes(await setting('open_from', '09:00')) ?? 9 * 60;
      const until = minutes(await setting('open_until', '17:00')) ?? 17 * 60;
      const length = bounded(await ctx.options.get('slot_minutes'), 30, 10, 480);
      const ahead = bounded(await ctx.options.get('days_ahead'), 14, 1, 90);
      /** @type {string[]} */
      const times = [];
      for (let t = from; t + length <= until && times.length < 100; t += length) times.push(clock(t));
      const today = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate()));
      /** @type {Array<{ day: string, label: string }>} */
      const days = [];
      for (let i = 1; i <= ahead; i += 1) {
        const d = new Date(today.getTime() + i * DAY_MS);
        if (openDays.includes(d.getUTCDay())) days.push({ day: isoDay(d), label: `${isoDay(d)} (${DAY_NAMES[d.getUTCDay()]})` });
      }
      return { services: services.length ? services : ['Appointment'], days, times };
    };

    /** The free times of one day (requested and confirmed bookings hold their time). @param {string} day @param {string[]} times */
    const freeTimes = async (day, times) => {
      const taken = await ctx.models.list(MODEL, { where: { date: day }, limit: 200 });
      const held = new Set(taken.items.filter((b) => ACTIVE.includes(String(b.status))).map((b) => String(b.time)));
      return times.filter((t) => !held.has(t));
    };

    /** A service and day from a query or form body, or null when either is not on offer. */
    const pickFrom = async (/** @type {Record<string, unknown>} */ src) => {
      const s = await schedule();
      const service = line(src.service, 80);
      const day = String(src.date ?? '').slice(0, 10);
      if (!s.services.includes(service) || !s.days.some((d) => d.day === day)) return null;
      return { service, day, s };
    };

    /** @param {{ subject: string, text: string }} mail */
    const notifyOwner = async (mail) => {
      const to = cleanEmail(await ctx.options.get('notify_email'));
      if (to) await ctx.mail.send({ to, subject: mail.subject.slice(0, 200), text: mail.text });
    };

    /** @param {Record<string, unknown>} b */
    const summary = (b) => `${String(b.service)} on ${String(b.date)} at ${String(b.time)} (UTC)`;

    // ---- Public pages -------------------------------------------------------------------------------
    ctx.site.page('/book', async ({ query }) => {
      const pageTitle = await title();
      if (!(await siteAddress())) return { title: pageTitle, html: '<p>Booking opens soon.</p>' };
      if (query.sent === '1') {
        return { title: pageTitle, html: '<p><strong>Thank you, your request is in.</strong> We will confirm the time soon.</p>' };
      }
      const s = await schedule();
      if (!s.days.length || !s.times.length) return { title: pageTitle, html: '<p>There are no times to book at the moment.</p>' };
      const picked = await pickFrom(query);
      if (!picked) {
        const intro = (await setting('intro', 'Pick a service and a day, then choose a free time. We confirm every request by email.')).slice(0, 500);
        return {
          title: pageTitle,
          html: `<p>${html(intro)}</p>${query.error === '1' ? '<p><strong>Please choose a service and a day from the lists.</strong></p>' : ''}`,
          forms: [
            {
              action: '/pick',
              submit: 'Show free times',
              fields: [
                { name: 'service', label: 'Service', type: 'select', required: true, options: s.services },
                { name: 'date', label: 'Day', type: 'select', required: true, options: s.days.map((d) => d.label) },
              ],
            },
          ],
        };
      }
      const free = await freeTimes(picked.day, s.times);
      const heading = `<p><strong>${html(picked.service)}</strong> on <strong>${html(picked.day)}</strong>. <a href="/book">Change</a></p>`;
      if (!free.length) return { title: pageTitle, html: `${heading}<p>All times on this day are taken. <a href="/book">Pick another day</a>.</p>` };
      const notes = [
        query.taken === '1' ? '<p><strong>Sorry, that time was just taken. Please pick another one.</strong></p>' : '',
        query.error === '1' ? '<p><strong>Please fill in your name, a valid email address and a time.</strong></p>' : '',
      ].join('');
      return {
        title: pageTitle,
        html: `${heading}${notes}<p>Times are in UTC.</p>`,
        forms: [
          {
            action: '/request',
            submit: 'Request this time',
            fields: [
              { name: 'service', type: 'hidden', value: picked.service },
              { name: 'date', type: 'hidden', value: picked.day },
              { name: 'time', label: 'Time', type: 'select', required: true, options: free },
              { name: 'name', label: 'Your name', type: 'text', required: true },
              { name: 'email', label: 'Email address', type: 'email', required: true },
              { name: 'message', label: 'Anything we should know? (optional)', type: 'textarea' },
            ],
          },
        ],
      };
    });

    ctx.site.page('/book/cancel', async ({ query }) => {
      const pageTitle = await title();
      if (query.done === '1') return { title: pageTitle, html: '<p><strong>Your booking is cancelled.</strong> The time is free again.</p>' };
      const token = cleanToken(query.token);
      if (!token || query.bad === '1') return { title: pageTitle, html: '<p>This cancel link is not valid any more.</p>' };
      return {
        title: pageTitle,
        html: '<p>Press the button to cancel your booking.</p>',
        forms: [{ action: '/cancel', submit: 'Cancel my booking', fields: [{ name: 'token', type: 'hidden', value: token }] }],
      };
    });

    // ---- Form routes (public) -----------------------------------------------------------------------
    const r = ctx.createRouter();
    const PUBLIC = { auth: 'public' };

    /** Back to step 2 of the same service and day with a note. */
    const backTo = (/** @type {string} */ service, /** @type {string} */ day, /** @type {string} */ note) =>
      `/book?service=${encodeURIComponent(service)}&date=${day}&${note}=1`;

    r.post('/pick', async (req, res) => {
      if (!(await siteAddress())) return res.redirect('/book');
      // The day list shows "2026-12-28 (Mon)"; the date is the first 10 characters.
      const picked = await pickFrom({ service: req.body?.service, date: String(req.body?.date ?? '').slice(0, 10) });
      if (!picked) return res.redirect('/book?error=1');
      res.redirect(`/book?service=${encodeURIComponent(picked.service)}&date=${picked.day}`);
    }, PUBLIC);

    r.post('/request', async (req, res) => {
      const base = await siteAddress();
      if (!base) return res.redirect('/book');
      const picked = await pickFrom(req.body ?? {});
      if (!picked) return res.redirect('/book?error=1');
      const time = String(req.body?.time ?? '').trim();
      const name = line(req.body?.name, 100);
      const email = cleanEmail(req.body?.email);
      const message = String(req.body?.message ?? '').replace(/\r\n/g, '\n').trim().slice(0, 2000);
      if (!name || !email || !picked.s.times.includes(time)) return res.redirect(backTo(picked.service, picked.day, 'error'));
      if (!(await freeTimes(picked.day, [time])).length) return res.redirect(backTo(picked.service, picked.day, 'taken'));

      const token = crypto.randomBytes(32).toString('hex');
      const booking = { name, email, service: picked.service, date: picked.day, time, message, status: 'requested', slot: `${picked.day} ${time}`, token_hash: hash(token) };
      try {
        await ctx.models.create(MODEL, booking);
      } catch (err) {
        // The unique slot refused it: someone booked this time a moment ago.
        const again = await ctx.models.list(MODEL, { where: { slot: booking.slot }, limit: 1 });
        if (again.total > 0) return res.redirect(backTo(picked.service, picked.day, 'taken'));
        throw err;
      }
      const siteName = await title();
      await ctx.mail.send({
        to: email,
        subject: `We got your booking request: ${summary(booking)}`.slice(0, 200),
        text: `Hello ${name},\n\nThank you for your request for ${summary(booking)}. We will confirm it by email soon.\n\nTo cancel, open: ${base}/book/cancel?token=${token}\n\n${siteName}`,
      });
      await notifyOwner({
        subject: `New booking request: ${summary(booking)}`,
        text: `${name} <${email}> asked for ${summary(booking)}.\n\nMessage:\n${message || '(none)'}\n\nConfirm or decline it in the admin under Bookings.`,
      });
      res.redirect('/book?sent=1');
    }, PUBLIC);

    r.post('/cancel', async (req, res) => {
      const token = cleanToken(req.body?.token);
      const found = token ? await ctx.models.list(MODEL, { where: { token_hash: hash(token) }, limit: 1 }) : null;
      const row = found?.items[0];
      if (!row || !ACTIVE.includes(String(row.status))) return res.redirect('/book/cancel?bad=1');
      await ctx.models.update(MODEL, String(row.id), { status: 'cancelled', slot: `free:${row.id}` });
      await notifyOwner({ subject: `Booking cancelled: ${summary(row)}`, text: `${String(row.name)} <${String(row.email)}> cancelled ${summary(row)}. The time is free again.` });
      res.redirect('/book/cancel?done=1');
    }, PUBLIC);

    // ---- Admin routes -------------------------------------------------------------------------------
    const ADMIN = { auth: 'settings:manage' };

    r.get('/stats', async (_req, res) => {
      const counts = await Promise.all(STATUSES.map(async (status) => (await ctx.models.list(MODEL, { where: { status }, limit: 1 })).total));
      res.json([
        { label: 'Waiting for you', value: counts[0] },
        { label: 'Confirmed', value: counts[1] },
        { label: 'Declined', value: counts[2] },
        { label: 'Cancelled', value: counts[3] },
      ]);
    }, ADMIN);

    r.get('/bookings', async (req, res) => {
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
      // Never send the cancel link key hash or the slot key to the browser.
      const items = result.items.map((/** @type {Record<string, unknown>} */ b) => ({
        id: b.id,
        date: b.date,
        time: b.time,
        service: b.service,
        name: b.name,
        email: b.email,
        status: b.status,
        message: b.message ?? '',
        created_at: b.created_at,
      }));
      res.json({ items, total: result.total });
    }, ADMIN);

    /** Confirm or decline: only a request that is still active changes, and the visitor gets an email. */
    const decide = (/** @type {'confirmed' | 'declined'} */ status) =>
      /** @type {(req: any, res: any) => Promise<void>} */ (async (req, res) => {
        const row = await ctx.models.get(MODEL, String(req.params.id));
        if (!row) return res.status(404).json({ error: 'Booking not found.' });
        if (!ACTIVE.includes(String(row.status)) || row.status === status) {
          return res.status(409).json({ error: `This booking is already ${String(row.status)}.` });
        }
        await ctx.models.update(MODEL, String(row.id), status === 'declined' ? { status, slot: `free:${row.id}` } : { status });
        const siteName = await title();
        const text =
          status === 'confirmed'
            ? `Hello ${String(row.name)},\n\nYour booking is confirmed: ${summary(row)}.\n\nSee you then!\n${siteName}`
            : `Hello ${String(row.name)},\n\nSorry, we cannot take your booking for ${summary(row)}. Please pick another time on our booking page.\n\n${siteName}`;
        await ctx.mail.send({ to: String(row.email), subject: `${status === 'confirmed' ? 'Booking confirmed' : 'Booking declined'}: ${summary(row)}`.slice(0, 200), text });
        res.json({ id: row.id, status });
      });

    r.post('/bookings/:id/confirm', decide('confirmed'), ADMIN);
    r.post('/bookings/:id/decline', decide('declined'), ADMIN);

    r.delete('/bookings/:id', async (req, res) => {
      await ctx.models.delete(MODEL, String(req.params.id));
      res.json({ deleted: true });
    }, ADMIN);

    ctx.mountApiRouter('/', r);

    // ---- Personal data (export / erase) -------------------------------------------------------------
    // Every booking under the address; the cancel link key hash and slot key never leave.
    const bookingsOf = async (email) => {
      const clean = String(email ?? '').trim().toLowerCase();
      if (!clean || clean.length > 254) return [];
      const found = await ctx.models.list(MODEL, { where: { email: clean }, limit: 200 });
      return found.items;
    };
    ctx.hooks.on('privacy_export_data', async (value, context) => ({
      ...value,
      'mayo-booking': (await bookingsOf(context?.email)).map((b) => ({
        name: b.name, email: b.email, service: b.service, date: b.date, time: b.time,
        message: b.message ?? '', status: b.status, createdAt: b.created_at ?? null,
      })),
    }));
    ctx.hooks.on('privacy_erase', async (context) => {
      for (const b of await bookingsOf(context?.email)) await ctx.models.delete(MODEL, String(b.id));
    });
  },
};
