import { describe, expect, it } from 'vitest';
import {
  aiTxt,
  contentSignal,
  dublinCoreMeta,
  externalImageOrigin,
  NO_VARY_SEARCH,
  offlinePageHtml,
  publicDiscoveryLinkHeader,
  robotsTxt,
  safeIconRedirect,
  serviceWorkerRegisterScript,
  serviceWorkerScript,
  TRACKING_PARAMS,
} from '../../src/shared/seo.js';
import { isReservedPath } from '../../src/server/services/content/redirect-service.js';

describe('AI-use signals mirror the indexing and AI-crawler settings', () => {
  it('states search, ai-input and ai-train for every setting combination', () => {
    expect(contentSignal(true, true)).toBe('search=yes, ai-input=yes, ai-train=yes');
    expect(contentSignal(true, false)).toBe('search=yes, ai-input=no, ai-train=no');
    // A site that is not public grants no use at all, whatever the AI switch says.
    expect(contentSignal(false, true)).toBe('search=no, ai-input=no, ai-train=no');
    expect(contentSignal(false, false)).toBe('search=no, ai-input=no, ai-train=no');
  });

  it('puts the signal inside the wildcard group of robots.txt', () => {
    expect(robotsTxt('https://example.com')).toContain('User-agent: *\nContent-Signal: search=yes, ai-input=yes, ai-train=yes\nAllow: /');
    expect(robotsTxt('https://example.com', true, false)).toContain('Content-Signal: search=yes, ai-input=no, ai-train=no');
    expect(robotsTxt('https://example.com', false, true)).toBe(
      'User-agent: *\nContent-Signal: search=no, ai-input=no, ai-train=no\nDisallow: /\n'
    );
  });

  it('answers ai.txt in the same voice as the settings', () => {
    expect(aiTxt(true, true)).toContain('User-Agent: *\nAllow: /');
    expect(aiTxt(true, false)).toContain('User-Agent: *\nDisallow: /');
    expect(aiTxt(false, true)).toContain('Disallow: /');
    expect(aiTxt(true, false)).not.toContain('Allow: /');
  });
});

describe('public response headers', () => {
  it('ignores only tracking parameters and their order, never meaningful ones', () => {
    expect(NO_VARY_SEARCH).toContain('key-order');
    expect(NO_VARY_SEARCH).toContain('params=(');
    for (const name of ['utm_source', 'utm_medium', 'utm_campaign', 'gclid', 'fbclid', 'msclkid', 'mc_cid', 'igshid']) {
      expect(TRACKING_PARAMS).toContain(name);
      expect(NO_VARY_SEARCH).toContain(`"${name}"`);
    }
    for (const meaningful of ['page', 'q', 's', 'sort', 'ref', 'preview', 'mayo_preview']) {
      expect(TRACKING_PARAMS).not.toContain(meaningful);
    }
    // Structured Fields list items are space-separated quoted strings.
    expect(NO_VARY_SEARCH).not.toContain('",');
  });

  it('names the WordPress-compatible API and the OpenAPI description', () => {
    const header = publicDiscoveryLinkHeader();
    expect(header).toContain('</wp-json/>; rel="https://api.w.org/"');
    expect(header).toContain('</api/openapi.json>; rel="service-desc"');
  });
});

describe('head completeness', () => {
  it('builds Dublin Core entries from cleaned fields and drops the empty ones', () => {
    const meta = dublinCoreMeta({
      title: '  Hello\n world  ',
      description: 'A post',
      authorName: 'Ana',
      publishedAt: '2026-01-01T00:00:00Z',
      language: 'gu-IN',
      url: 'https://example.com/post/hello',
      siteTitle: 'Example',
      type: 'article',
    });
    expect(meta).toContainEqual({ name: 'DC.title', content: 'Hello world' });
    expect(meta).toContainEqual({ name: 'DC.creator', content: 'Ana' });
    expect(meta).toContainEqual({ name: 'DC.date', content: '2026-01-01T00:00:00Z' });
    expect(meta).toContainEqual({ name: 'DC.language', content: 'gu-IN' });
    expect(meta).toContainEqual({ name: 'DC.identifier', content: 'https://example.com/post/hello' });
    expect(meta).toContainEqual({ name: 'DC.publisher', content: 'Example' });
    expect(dublinCoreMeta({ title: '', url: 'not a url', siteTitle: '', type: 'website' })).toEqual([]);
  });

  it('preconnects only to a different http(s) image origin', () => {
    expect(externalImageOrigin('https://cdn.example.com/a.png', 'https://example.com/post/x')).toBe('https://cdn.example.com');
    expect(externalImageOrigin('/uploads/a.png', 'https://example.com/post/x')).toBeNull();
    expect(externalImageOrigin('https://example.com/a.png', 'https://example.com/post/x')).toBeNull();
    expect(externalImageOrigin('javascript:alert(1)', 'https://example.com/')).toBeNull();
    expect(externalImageOrigin(null, 'https://example.com/')).toBeNull();
    expect(externalImageOrigin('https://cdn.example.com/a.png', 'junk')).toBeNull();
  });

  it('redirects the touch icon only to a safe icon address', () => {
    expect(safeIconRedirect('/uploads/icon.png', '')).toBe('/uploads/icon.png');
    expect(safeIconRedirect('', 'https://cdn.example.com/logo.png')).toBe('https://cdn.example.com/logo.png');
    expect(safeIconRedirect('//evil.example.com/x.png', 'javascript:alert(1)')).toBe('/favicon.svg');
    expect(safeIconRedirect('/uploads/a b.png', '/uploads/ok.png')).toBe('/uploads/ok.png');
    expect(safeIconRedirect('', '')).toBe('/favicon.svg');
  });
});

describe('service worker and offline page', () => {
  it('caches the offline page and hashed assets only, never pages or the API', () => {
    const script = serviceWorkerScript();
    expect(script).toContain("'/offline'");
    expect(script).toContain("request.mode === 'navigate'");
    expect(script).toContain("'/_astro/'");
    expect(script).toContain("'/theme-assets/'");
    expect(script).toContain("request.method !== 'GET'");
    // No HTML page, API answer or upload is ever stored on the device.
    expect(script).not.toContain('/api/');
    expect(script).not.toContain('/uploads/');
    expect(script).not.toContain('/admin');
  });

  it('registers only in a secure context and never throws at the page', () => {
    const script = serviceWorkerRegisterScript();
    expect(script).toContain("'serviceWorker' in navigator");
    expect(script).toContain('window.isSecureContext');
    expect(script).toContain("register('/mayo-service-worker.js'");
    expect(script).toContain('.catch(');
  });

  it('escapes the site name on the offline page and keeps it out of indexes', () => {
    const html = offlinePageHtml('<script>alert(1)</script>', 'Tea & cakes');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('Tea &amp; cakes');
    expect(html).toContain('name="robots" content="noindex"');
    expect(html).toContain('href="/"');
  });
});

describe('core-owned public addresses', () => {
  it('reserves the new exact paths and the wp-admin prefix only', () => {
    for (const path of [
      '/ai.txt',
      '/mayo-service-worker.js',
      '/mayo-sw-register.js',
      '/offline',
      '/apple-touch-icon.png',
      '/apple-touch-icon-precomposed.png',
      '/wp-sitemap.xml',
      '/sitemap_index.xml',
      '/sitemap-index.xml',
      '/wp-login.php',
      '/wp-admin',
      '/wp-admin/edit.php',
      '/xmlrpc.php',
    ]) {
      expect(isReservedPath(path), path).toBe(true);
    }
    for (const path of ['/offline-tips', '/ai.txt/extra', '/wp-admin-old', '/wp-login-tips', '/sitemap-guide']) {
      expect(isReservedPath(path), path).toBe(false);
    }
  });
});
