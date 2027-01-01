import { describe, expect, it } from 'vitest';
import {
  EMBED_FRAME_SOURCES,
  normalizeEmbedUrl,
  parseEmbedsClickToLoad,
  renderEmbedHtml,
  resolveEmbedsClickToLoad,
} from '../../src/server/services/content/embeds.js';
import { blocksToHtml } from '../../src/server/services/content/tiptap-html.js';
import { validateContentBlocks } from '../../src/server/services/content/block-validator.js';
import { sanitizeSvg } from '../../src/server/services/media/svg-sanitizer.js';
import { uploadResponseHeaders } from '../../src/server/services/media/upload-headers.js';
import { parseWebhookAutoDisableAfter } from '../../src/server/services/webhooks/webhook-service.js';
import { aiBudgetState, getAiBudgetStatus, parseAiMonthlyBudgetTokens, recordAiUsage } from '../../src/server/services/ai/ai-budget.js';
import { createDatabase } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { join } from 'node:path';
import { SITE_SETTING_ENTRIES } from '../../src/server/services/system/settings-registry.js';
import { UpdateSettingsSchema } from '../../src/server/services/system/site-settings-schema.js';

describe('owner settings registry defaults', () => {
  it('registers embeds click-to-load ON, webhook auto-disable 10 and AI budget OFF', () => {
    expect(SITE_SETTING_ENTRIES.find((e) => e.key === 'embeds_click_to_load')).toMatchObject({
      apiField: 'embedsClickToLoad', type: 'boolean', default: true,
    });
    expect(SITE_SETTING_ENTRIES.find((e) => e.key === 'webhook_auto_disable_after')).toMatchObject({
      apiField: 'webhookAutoDisableAfter', type: 'number', default: 10, public: false,
    });
    expect(SITE_SETTING_ENTRIES.find((e) => e.key === 'ai_monthly_budget_tokens')).toMatchObject({
      apiField: 'aiMonthlyBudgetTokens', type: 'number', default: 0, public: false,
    });
  });

  it('validates the new settings values', () => {
    const base = { siteTitle: 'S', brandName: 'S', primaryColor: '#123456' };
    expect(UpdateSettingsSchema.safeParse({ ...base, embedsClickToLoad: false }).success).toBe(true);
    for (const v of [0, 5, 10, 20]) {
      expect(UpdateSettingsSchema.safeParse({ ...base, webhookAutoDisableAfter: v }).success, String(v)).toBe(true);
    }
    for (const v of [1, 7, -5, 100]) {
      expect(UpdateSettingsSchema.safeParse({ ...base, webhookAutoDisableAfter: v }).success, String(v)).toBe(false);
    }
    expect(UpdateSettingsSchema.safeParse({ ...base, aiMonthlyBudgetTokens: 0 }).success).toBe(true);
    expect(UpdateSettingsSchema.safeParse({ ...base, aiMonthlyBudgetTokens: 1_000_000 }).success).toBe(true);
    expect(UpdateSettingsSchema.safeParse({ ...base, aiMonthlyBudgetTokens: -1 }).success).toBe(false);
  });
});

describe('embeds click-to-load', () => {
  it('defaults ON and a per-post override wins over the global setting', () => {
    expect(parseEmbedsClickToLoad(undefined)).toBe(true);
    expect(parseEmbedsClickToLoad('false')).toBe(false);
    expect(parseEmbedsClickToLoad('garbage')).toBe(true);
    expect(resolveEmbedsClickToLoad(true, null)).toBe(true);
    expect(resolveEmbedsClickToLoad(true, false)).toBe(false);
    expect(resolveEmbedsClickToLoad(false, true)).toBe(true);
    expect(resolveEmbedsClickToLoad(false, undefined)).toBe(false);
  });

  it('normalises watch/share URLs to privacy embed URLs and refuses other hosts', () => {
    expect(normalizeEmbedUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ')?.url)
      .toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
    expect(normalizeEmbedUrl('https://youtu.be/dQw4w9WgXcQ?t=3')?.url)
      .toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=3');
    expect(normalizeEmbedUrl('https://vimeo.com/123456789')?.url)
      .toBe('https://player.vimeo.com/video/123456789');
    expect(normalizeEmbedUrl('https://www.google.com/maps/embed?pb=abc')?.host).toBe('www.google.com');
    expect(normalizeEmbedUrl('https://evil.example/embed/x')).toBeNull();
    expect(normalizeEmbedUrl('http://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBeNull();
    expect(normalizeEmbedUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeEmbedUrl('https://www.youtube.com/watch?v="><script>')).toBeNull();
    for (const src of EMBED_FRAME_SOURCES) expect(src).toMatch(/^https:\/\//);
  });

  it('click-to-load renders a placeholder with no iframe; off renders a sandboxed iframe', () => {
    const on = renderEmbedHtml({ url: 'https://youtu.be/dQw4w9WgXcQ', title: 'Video' }, true);
    expect(on).toContain('data-mayo-embed="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"');
    expect(on).not.toContain('<iframe');
    expect(on).toContain('<button');
    const off = renderEmbedHtml({ url: 'https://youtu.be/dQw4w9WgXcQ', title: 'Video' }, false);
    expect(off).toContain('<iframe');
    expect(off).toContain('sandbox=');
    expect(off).toContain('title="Video"');
    expect(off).toContain('loading="lazy"');
    expect(renderEmbedHtml({ url: 'https://evil.example/x' }, false)).toBe('');
  });

  it('the embed block validates and renders through blocksToHtml (default click-to-load)', () => {
    const blocks = [{ type: 'embed', attrs: { url: 'https://vimeo.com/123456789', title: 'Clip' } }];
    expect(validateContentBlocks(blocks).valid).toBe(true);
    expect(validateContentBlocks([{ type: 'embed', attrs: { url: 'https://evil.example/x' } }]).valid).toBe(false);
    expect(blocksToHtml(blocks)).not.toContain('<iframe');
    expect(blocksToHtml(blocks, { embedsClickToLoad: false })).toContain('<iframe');
  });
});

describe('webhook auto-disable setting', () => {
  it('defaults to 10, accepts 5/10/20/never (0) and falls back on garbage', () => {
    expect(parseWebhookAutoDisableAfter(undefined)).toBe(10);
    expect(parseWebhookAutoDisableAfter('5')).toBe(5);
    expect(parseWebhookAutoDisableAfter('20')).toBe(20);
    expect(parseWebhookAutoDisableAfter('0')).toBe(0);
    expect(parseWebhookAutoDisableAfter('7')).toBe(10);
    expect(parseWebhookAutoDisableAfter('never')).toBe(10);
  });
});

describe('AI monthly budget', () => {
  it('is OFF by default; warn at 80%, stop at 100% when set', () => {
    expect(parseAiMonthlyBudgetTokens(undefined)).toBe(0);
    expect(parseAiMonthlyBudgetTokens('0')).toBe(0);
    expect(parseAiMonthlyBudgetTokens('-5')).toBe(0);
    expect(parseAiMonthlyBudgetTokens('100000')).toBe(100000);
    expect(aiBudgetState(999_999, 0)).toMatchObject({ warning: false, exhausted: false });
    expect(aiBudgetState(79_999, 100_000)).toMatchObject({ warning: false, exhausted: false });
    expect(aiBudgetState(80_000, 100_000)).toMatchObject({ warning: true, exhausted: false });
    expect(aiBudgetState(100_000, 100_000)).toMatchObject({ warning: true, exhausted: true });
  });

  it('records concurrent usage atomically: no call overwrites another', async () => {
    const conn = createDatabase(':memory:');
    try {
      runMigrations(conn.db, join(process.cwd(), 'src', 'server', 'db', 'migrations'));
      const now = new Date('2026-12-15T12:00:00.000Z');
      await Promise.all([
        recordAiUsage(conn, 100, now),
        recordAiUsage(conn, 50, now),
        recordAiUsage(conn, 25, now),
      ]);
      expect((await getAiBudgetStatus(conn, now)).usedTokens).toBe(175);
    } finally {
      conn.close();
    }
  });
});

describe('SVG sanitized-only upload', () => {
  it('keeps a clean SVG and its size', () => {
    const out = sanitizeSvg(Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M1 2h22" fill="#f00"/></svg>'
    ));
    expect(out).not.toBeNull();
    expect(out!.width).toBe(24);
    expect(out!.height).toBe(24);
    expect(out!.svg).toContain('<path');
    expect(out!.svg).toContain('viewBox="0 0 24 24"');
  });

  it('strips script, event handlers, foreignObject, external refs and style URLs', () => {
    const out = sanitizeSvg(Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" onload="alert(1)">' +
      '<script>alert(2)</script><foreignObject><body xmlns="http://www.w3.org/1999/xhtml">x</body></foreignObject>' +
      '<a href="javascript:alert(3)"><rect width="10" height="10" onclick="alert(4)"/></a>' +
      '<image href="https://evil.example/x.png"/><use href="https://evil.example/x.svg#a"/>' +
      '<style>@import "https://evil.example/x.css"; .a{fill:url(https://evil.example)}</style>' +
      '<circle cx="5" cy="5" r="4" style="fill:url(javascript:alert(5))"/>' +
      '<animate attributeName="href" values="javascript:alert(6)"/>' +
      '</svg>'
    ));
    expect(out).not.toBeNull();
    const svg = out!.svg.toLowerCase();
    expect(svg).not.toContain('<script');
    expect(svg).not.toContain('onload');
    expect(svg).not.toContain('onclick');
    expect(svg).not.toContain('foreignobject');
    expect(svg).not.toContain('javascript:');
    expect(svg).not.toContain('evil.example');
    expect(svg).not.toContain('@import');
    expect(svg).toContain('<rect');
    expect(svg).toContain('<circle');
  });

  it('keeps xlink:href with its namespace declaration (canonicalised), adding it when missing', () => {
    const declared = sanitizeSvg(Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 10 10">' +
      '<defs><path id="icon" d="M0 0h10v10z"/></defs><use xlink:href="#icon"/></svg>'
    ));
    expect(declared!.svg).toContain('xmlns:xlink="http://www.w3.org/1999/xlink"');
    expect(declared!.svg).toContain('xlink:href="#icon"');

    // An undeclared prefix is invalid XML and browsers refuse the image, so the
    // sanitizer must declare the namespace whenever it keeps an xlink:href.
    const undeclared = sanitizeSvg(Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">' +
      '<defs><path id="icon" d="M0 0h10v10z"/></defs><use xlink:href="#icon"/></svg>'
    ));
    expect(undeclared!.svg).toContain('xmlns:xlink="http://www.w3.org/1999/xlink"');
    expect(undeclared!.svg).toContain('xlink:href="#icon"');

    // A foreign namespace URI is never copied through; the canonical one is used.
    const foreign = sanitizeSvg(Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="https://evil.example/xlink" viewBox="0 0 10 10">' +
      '<use xlink:href="#icon"/></svg>'
    ));
    expect(foreign!.svg).toContain('xmlns:xlink="http://www.w3.org/1999/xlink"');
    expect(foreign!.svg).not.toContain('evil.example');
  });

  it('refuses non-SVG, DOCTYPE entities and oversized documents', () => {
    expect(sanitizeSvg(Buffer.from('<html><body>x</body></html>'))).toBeNull();
    expect(sanitizeSvg(Buffer.from('<!DOCTYPE svg [<!ENTITY x "y">]><svg xmlns="http://www.w3.org/2000/svg">&x;</svg>'))).toBeNull();
    expect(sanitizeSvg(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg">${'<rect/>'.repeat(200_000)}</svg>`))).toBeNull();
  });

  it('refuses malformed SVG fast instead of scanning quadratically', () => {
    const malformed = `<svg xmlns="http://www.w3.org/2000/svg">${'<a '.repeat(100_000)}`;
    const started = Date.now();
    expect(sanitizeSvg(Buffer.from(malformed))).toBeNull();
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('scans a long attribute name without = in linear time', () => {
    const doc = `<svg xmlns="http://www.w3.org/2000/svg"><rect ${'a'.repeat(160_000)}/></svg>`;
    const started = Date.now();
    expect(sanitizeSvg(Buffer.from(doc))).not.toBeNull();
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('forces the root xmlns to the SVG namespace', () => {
    const out = sanitizeSvg(Buffer.from(
      '<svg xmlns="http://www.w3.org/1999/xhtml" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>'
    ));
    expect(out!.svg).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(out!.svg).not.toContain('1999/xhtml');
  });

  it('serves uploaded SVG with nosniff and a sandbox CSP', () => {
    const headers = uploadResponseHeaders('2026/12/logo.svg');
    expect(headers['X-Content-Type-Options']).toBe('nosniff');
    expect(headers['Content-Security-Policy']).toContain('sandbox');
  });
});
