import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { publicRouteCache } from '../../src/server/services/cache/route-cache.js';
import { setMailTransport, type MailMessage } from '../../src/server/services/email/mailer.js';
import { resolvePluginPage } from '../../src/server/services/plugins/plugin-pages.js';
import { renderPluginForm } from '../../src/server/services/plugins/plugin-forms.js';
import { renderSlot } from '../../src/server/services/plugins/site-slots.js';
import { renderShortcodeText } from '../../src/server/services/plugins/shortcodes.js';
import { getPluginData, getPluginPart } from '../../src/server/services/plugins/theme-data.js';

// The free plugins in free-plugins/ (Mayo SEO, Social Share, Related Posts, Newsletter, FAQ), installed from a ZIP of their
// folder exactly as a site owner would, approved, activated and checked on the public site.
const PLUGINS_DIR = resolve(import.meta.dirname, '..', '..', '..', '..', 'free-plugins');

describe('free plugins', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const mails: MailMessage[] = [];

  const send = (method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const install = async (slug: string) => {
    const dir = join(PLUGINS_DIR, slug);
    const zip = new AdmZip();
    for (const f of readdirSync(dir)) zip.addFile(`${slug}/${f}`, readFileSync(join(dir, f)));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), `${slug}.zip`);
    expect((await fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form })).status).toBe(201);
    const permissions = (JSON.parse(readFileSync(join(dir, 'plugin.json'), 'utf8')) as { permissions: string[] }).permissions;
    expect((await send('POST', `/api/v1/plugins/${slug}/toggle`, { grantedPermissions: permissions })).status).toBe(200);
  };
  const page = async (path: string) => {
    publicRouteCache.invalidateAll();
    return (await fetch(`${baseUrl}${path}`)).text();
  };

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-free-plugins-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    setMailTransport(async (m) => {
      mails.push(m);
      return { sent: true };
    });
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'Plugins', adminUsername: 'admin', adminEmail: 'admin@plugins.test', adminPassword: 'Password123' });
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin@plugins.test', password: 'Password123' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const text = (t: string) => [{ type: 'paragraph', content: [{ type: 'text', text: t }] }];
    for (const [title, slug] of [
      ['Speed tips for small websites', 'speed-tips'],
      ['More speed tips for websites', 'more-speed-tips'],
      ['A recipe for apple pie', 'apple-pie'],
    ]) {
      expect((await send('POST', '/api/v1/content/post', { title, slug, status: 'published', contentBlocks: text(title!) })).status).toBe(201);
    }
    for (const slug of ['mayo-seo', 'mayo-social-share', 'mayo-related-posts', 'mayo-newsletter', 'mayo-faq']) await install(slug);
  });

  afterAll(async () => {
    setMailTransport(null);
    closeDatabase();
    await new Promise<void>((r) => server.close(() => r()));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('Mayo SEO prints only valid extra meta tags from its settings, and noindex on search pages', async () => {
    expect(
      (await send('PUT', '/api/v1/plugins/mayo-seo/settings', { google_verification: 'abc123', twitter_site: 'mayocms', theme_color: '#111113', facebook_app_id: 'javascript:alert(1)' })).status
    ).toBe(200);
    const html = await page('/post/speed-tips');
    expect(html).toMatch(/<meta name="google-site-verification" content="abc123"/);
    expect(html).toMatch(/<meta name="twitter:site" content="@mayocms"/);
    expect(html).toMatch(/<meta name="theme-color" content="#111113"/);
    expect(html).not.toContain('fb:app_id');
    expect(await page('/search?q=speed')).toMatch(/<meta name="robots" content="noindex, follow"/);
  });

  it('Social Share adds plain share links with the full page URL', async () => {
    const html = await page('/post/speed-tips');
    expect(html).toContain('<h3>Share this</h3>');
    expect(html).toContain(`https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(`${process.env.SITE_URL ?? 'http://localhost:4444'}`.replace(/\/+$/, ''))}`);
    expect(html).toContain('mailto:?subject=Speed%20tips%20for%20small%20websites');
    expect(html).not.toContain('&amp;amp;');
  });

  it('Related Posts lists the most related posts first and never the post itself', async () => {
    const html = await page('/post/speed-tips');
    const section = html.slice(html.indexOf('<h3>Related posts</h3>'));
    expect(section).toContain('More speed tips for websites');
    expect(section.indexOf('More speed tips')).toBeLessThan(section.indexOf('apple pie') === -1 ? Infinity : section.indexOf('apple pie'));
    expect(section.split('</ul>')[0]).not.toContain('href="/post/speed-tips"');
  });

  it('Newsletter: double opt-in by form, unsubscribe, and an admin-only list without link keys', async () => {
    /** What a browser sends when a rendered form is submitted. */
    const submit = async (route: string, fields: Record<string, string>) => {
      const res = await fetch(`${baseUrl}/api/v1/mayo-newsletter/${route}`, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: baseUrl },
        body: new URLSearchParams(fields).toString(),
      });
      return res.headers.get('location') ?? `status ${res.status}`;
    };
    const anonymous = (path: string) => fetch(`${baseUrl}/api/v1/mayo-newsletter${path}`);
    // The plugin page's content as the theme shows it (sanitised HTML, then the forms Mayo renders).
    const pluginPage = async (path: string) => {
      const found = await resolvePluginPage(new URL(path, baseUrl), null);
      if (found?.kind !== 'page') return '';
      return found.post.contentBlocks
        .map((b) => (b.type === 'pluginForm' ? renderPluginForm(b.attrs) : String((b.attrs as { html?: unknown }).html ?? '')))
        .join('');
    };
    const underPost = () => renderSlot('post:after-content', { path: '/post/speed-tips', post: { id: '1', slug: 'speed-tips', title: 'Speed tips', type: 'post' } });

    // Closed until the site address is set: no form, and the route sends no mail.
    expect(await pluginPage('/newsletter')).toContain('Sign-up opens soon.');
    expect(await underPost()).not.toContain('/newsletter');
    expect(await submit('subscribe', { email: 'reader@news.test' })).toBe('/newsletter');
    expect(mails).toHaveLength(0);

    const put = await send('PUT', '/api/v1/plugins/mayo-newsletter/settings', { site_address: 'https://news.example.com/' });
    expect(put.status, await put.clone().text()).toBe(200);
    const signup = await pluginPage('/newsletter');
    expect(signup).toContain('/api/v1/mayo-newsletter/subscribe');
    expect(signup).toContain('type="email"');
    expect(await underPost()).toContain('<a href="/newsletter"');

    expect(await submit('subscribe', { email: 'not an email' })).toBe('/newsletter?error=1');
    expect(await submit('subscribe', { email: ' Reader@News.test ' })).toBe('/newsletter?sent=1');
    expect(mails).toHaveLength(1);
    expect(mails[0]!.to).toBe('reader@news.test');
    const token = /https:\/\/news\.example\.com\/newsletter\/confirm\?token=([a-f0-9]{64})/.exec(mails[0]!.text ?? '')?.[1];
    expect(token).toBeTruthy();

    // Opening the link alone does not subscribe (mail scanners open links); the page asks for a button press.
    const confirmPage = await pluginPage(`/newsletter/confirm?token=${token}`);
    expect(confirmPage).toContain('/api/v1/mayo-newsletter/confirm');
    expect(confirmPage).toContain(token!);
    const pending = (await (await send('GET', '/api/v1/mayo-newsletter/subscribers')).json()) as { items: Array<Record<string, unknown>>; total: number };
    expect(pending.items).toEqual([expect.objectContaining({ email: 'reader@news.test', status: 'pending' })]);
    expect(JSON.stringify(pending)).not.toContain('token');

    expect(await submit('confirm', { token: 'f'.repeat(64) })).toBe('/newsletter/confirm?bad=1');
    expect(await submit('confirm', { token: token! })).toBe('/newsletter/confirm?done=1');
    expect(mails).toHaveLength(2);
    expect(mails[1]!.text).toContain(`https://news.example.com/newsletter/unsubscribe?token=${token}`);

    // Signing up again with a confirmed address answers the same and sends nothing.
    expect(await submit('subscribe', { email: 'reader@news.test' })).toBe('/newsletter?sent=1');
    expect(mails).toHaveLength(2);
    const stats = (await (await send('GET', '/api/v1/mayo-newsletter/stats')).json()) as Array<{ label: string; value: number }>;
    expect(stats.find((s) => s.label === 'Confirmed')?.value).toBe(1);

    expect(await submit('unsubscribe', { token: token! })).toBe('/newsletter/unsubscribe?done=1');
    const after = (await (await send('GET', '/api/v1/mayo-newsletter/subscribers?status=unsubscribed')).json()) as { items: Array<{ id: string; status: string }> };
    expect(after.items.map((s) => s.status)).toEqual(['unsubscribed']);

    // The list and its actions are for admins only.
    expect((await anonymous('/subscribers')).status).toBe(401);
    expect((await anonymous('/stats')).status).toBe(401);
    expect((await fetch(`${baseUrl}/api/v1/mayo-newsletter/subscribers/${after.items[0]!.id}`, { method: 'DELETE', headers: { Origin: baseUrl } })).status).toBe(401);
    expect((await send('DELETE', `/api/v1/mayo-newsletter/subscribers/${after.items[0]!.id}`)).status).toBe(200);
    expect(((await (await send('GET', '/api/v1/mayo-newsletter/subscribers')).json()) as { total: number }).total).toBe(0);
  });
  it('FAQ and Testimonials: records from the admin models in shortcodes, /faq grouped by topic, and theme parts', async () => {
    const add = async (model: string, data: Record<string, unknown>) => {
      const res = await send('POST', `/api/v1/models/${model}`, data);
      expect(res.status, await res.clone().text()).toBe(201);
    };
    // Empty: blocks and parts render nothing, the page says so.
    expect(await renderShortcodeText('[faq]')).toBe('');
    expect(await getPluginPart('mayo-faq', 'testimonials')).toBe('');

    await add('mayo_faq_question', { question: 'Do you ship abroad?', answer: 'Yes, to 30 countries.\n\nCustoms <fees> are extra.', topic: 'Shipping', position: 2 });
    await add('mayo_faq_question', { question: 'How fast is delivery?', answer: 'Two days.', topic: 'Shipping', position: 1 });
    await add('mayo_faq_question', { question: 'Can I pay by card?', answer: 'Yes.', topic: 'Payment' });
    await add('mayo_faq_question', { question: 'Who are you?', answer: 'A small shop.' });
    await add('mayo_faq_testimonial', { quote: 'Great <b>service</b>!', name: 'Asha', role: 'Owner, Cafe Rio', position: 1 });
    await add('mayo_faq_testimonial', { quote: 'Fast and friendly.', name: 'Ben' });

    const shipping = (await renderShortcodeText('[faq topic="shipping"]')) ?? '';
    expect(shipping).toContain('<h3>How fast is delivery?</h3>');
    expect(shipping.indexOf('How fast')).toBeLessThan(shipping.indexOf('Do you ship abroad?'));
    expect(shipping).toContain('<p>Customs &lt;fees&gt; are extra.</p>');
    expect(shipping).not.toContain('Can I pay by card?');
    expect((await renderShortcodeText('[faq limit="1"]'))?.match(/<h3>/g)).toHaveLength(1);

    const quotes = (await renderShortcodeText('[testimonials]')) ?? '';
    expect(quotes).toContain('<blockquote><p>Great &lt;b&gt;service&lt;/b&gt;!</p><p><strong>Asha</strong>, Owner, Cafe Rio</p></blockquote>');
    expect(quotes.indexOf('Asha')).toBeLessThan(quotes.indexOf('Ben'));
    expect(quotes).not.toContain('<b>');

    // /faq: questions without a topic first, then one heading per topic.
    const found = await resolvePluginPage(new URL('/faq', baseUrl), null);
    expect(found?.kind).toBe('page');
    const faqPage = found?.kind === 'page' ? found.post.contentBlocks.map((b) => String((b.attrs as { html?: unknown }).html ?? '')).join('') : '';
    expect(faqPage).toContain('<h2>Shipping</h2>');
    expect(faqPage).toContain('<h2>Payment</h2>');
    expect(faqPage.indexOf('Who are you?')).toBeLessThan(faqPage.indexOf('<h2>'));

    // Themes: the same HTML as a part, and plain data without ids or internals.
    expect(await getPluginPart('mayo-faq', 'testimonials', { limit: 1 })).not.toContain('Ben');
    expect(await getPluginData('mayo-faq', 'faq', { topic: 'Payment' })).toEqual([{ question: 'Can I pay by card?', answer: 'Yes.', topic: 'Payment' }]);
    expect(await getPluginData('mayo-faq', 'testimonials')).toEqual([
      { quote: 'Great <b>service</b>!', name: 'Asha', role: 'Owner, Cafe Rio' },
      { quote: 'Fast and friendly.', name: 'Ben', role: null },
    ]);

    // The page can be turned off.
    expect((await send('PUT', '/api/v1/plugins/mayo-faq/settings', { faq_page: false })).status).toBe(200);
    const off = await resolvePluginPage(new URL('/faq', baseUrl), null);
    expect(off?.kind === 'page' ? off.status : 404).toBe(404);
  });
});
