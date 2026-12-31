import { describe, expect, it } from 'vitest';
import { archiveFeedLinks, authorVCard, dateFeedPeriod, feedSearchQuery, legacyWordPressTarget } from '../../src/shared/seo.js';
import { isReservedPath } from '../../src/server/services/content/redirect-service.js';

describe('archive feed autodiscovery links', () => {
  it('names the feed of a category, tag, author, date and search archive', () => {
    expect(archiveFeedLinks('/category/news')).toEqual({
      rss: '/category/news/feed.xml',
      atom: '/category/news/feed.atom',
      json: '/category/news/feed.json',
    });
    expect(archiveFeedLinks('/tag/fresh/')?.rss).toBe('/tag/fresh/feed.xml');
    expect(archiveFeedLinks('/author/bea')?.atom).toBe('/author/bea/feed.atom');
    expect(archiveFeedLinks('/2026')?.rss).toBe('/2026/feed.xml');
    expect(archiveFeedLinks('/2026/12')?.rss).toBe('/2026/12/feed.xml');
    expect(archiveFeedLinks('/2026/12/31')?.json).toBe('/2026/12/31/feed.json');
    expect(archiveFeedLinks('/search', '?q=mayo cms')?.rss).toBe('/search/feed.xml?q=mayo%20cms');
    expect(archiveFeedLinks('/search', '?s=mayo')?.rss).toBe('/search/feed.xml?q=mayo');
  });

  it('honours a language prefix and refuses non-archives and impossible dates', () => {
    expect(archiveFeedLinks('/gu/category/news')?.rss).toBe('/category/news/feed.xml');
    expect(archiveFeedLinks('/gu/search', '?q=x')?.rss).toBe('/search/feed.xml?q=x');
    for (const path of ['/', '/post/hello', '/about', '/category', '/category/news/extra', '/2026/13', '/2026/02/30', '/2025/02/29', '/search']) {
      expect(archiveFeedLinks(path), path).toBeNull();
    }
    expect(archiveFeedLinks('/search', '?q=%20%20')).toBeNull();
    expect(archiveFeedLinks('/category/%2e%2e')).toBeNull();
  });
});

describe('date feed periods', () => {
  it('gives a half-open range for a year, month and day', () => {
    expect(dateFeedPeriod('2026')).toEqual({ start: '2026-01-01', end: '2027-01-01', label: '2026', path: '/2026' });
    expect(dateFeedPeriod('2026', '12')).toEqual({ start: '2026-12-01', end: '2027-01-01', label: '2026-12', path: '/2026/12' });
    expect(dateFeedPeriod('2024', '02', '29')).toEqual({ start: '2024-02-29', end: '2024-03-01', label: '2024-02-29', path: '/2024/02/29' });
  });

  it('refuses impossible or junk periods', () => {
    for (const args of [['2026', '13'], ['2026', '02', '30'], ['2025', '02', '29'], ['26'], ['2026', '1'], ['abcd'], ['0000'], ['2026', '00'], ['2026', '12', '00']] as const) {
      expect(dateFeedPeriod(...args), args.join('/')).toBeNull();
    }
  });
});

describe('search feed query', () => {
  it('normalises whitespace and refuses empty or over-long queries', () => {
    expect(feedSearchQuery('  mayo   cms ')).toBe('mayo cms');
    expect(feedSearchQuery('')).toBeNull();
    expect(feedSearchQuery('   ')).toBeNull();
    expect(feedSearchQuery(null)).toBeNull();
    expect(feedSearchQuery(['a', 'b'])).toBeNull();
    expect(feedSearchQuery('x'.repeat(201))).toBeNull();
    expect(feedSearchQuery('x'.repeat(200))).toBe('x'.repeat(200));
  });
});

describe('legacy WordPress addresses', () => {
  it('redirects the old feed, signup, activation, links and index addresses', () => {
    expect(legacyWordPressTarget('/wp-rss.php')).toEqual({ status: 301, location: '/feed.xml' });
    expect(legacyWordPressTarget('/wp-rss2.php')).toEqual({ status: 301, location: '/feed.xml' });
    expect(legacyWordPressTarget('/wp-feed.php')).toEqual({ status: 301, location: '/feed.xml' });
    expect(legacyWordPressTarget('/wp-rdf.php')).toEqual({ status: 301, location: '/feed.xml' });
    expect(legacyWordPressTarget('/wp-atom.php')).toEqual({ status: 301, location: '/feed.atom' });
    expect(legacyWordPressTarget('/wp-links-opml.php')).toEqual({ status: 301, location: '/opml.xml' });
    expect(legacyWordPressTarget('/wp-signup.php')).toEqual({ status: 302, location: '/register' });
    expect(legacyWordPressTarget('/wp-activate.php')).toEqual({ status: 302, location: '/login' });
    expect(legacyWordPressTarget('/index.php')).toEqual({ status: 301, location: '/' });
    expect(legacyWordPressTarget('/index.php', '?p=42')).toEqual({ status: 301, location: '/?p=42' });
    expect(legacyWordPressTarget('/WP-RSS.PHP')).toEqual({ status: 301, location: '/feed.xml' });
  });

  it('moves migrated uploads and refuses traversal', () => {
    expect(legacyWordPressTarget('/wp-content/uploads/2024/01/Photo%20One.jpg')).toEqual({
      status: 301,
      location: '/uploads/2024/01/Photo%20One.jpg',
    });
    for (const path of ['/wp-content/uploads', '/wp-content/uploads/', '/wp-content/uploads/../secret', '/wp-content/uploads/%2e%2e/secret', '/wp-content/uploads/a\\b', '/wp-content/themes/x/style.css']) {
      expect(legacyWordPressTarget(path), path).toBeNull();
    }
  });

  it('answers gone or method-not-allowed for endpoints Mayo does not run', () => {
    expect(legacyWordPressTarget('/wp-cron.php')?.status).toBe(410);
    expect(legacyWordPressTarget('/wp-trackback.php')?.status).toBe(410);
    expect(legacyWordPressTarget('/wp-mail.php')?.status).toBe(410);
    expect(legacyWordPressTarget('/wp-comments-post.php')?.status).toBe(405);
    expect(legacyWordPressTarget('/wp-login.php')).toBeNull();
    expect(legacyWordPressTarget('/about')).toBeNull();
  });

  it('reserves exactly the new core addresses', () => {
    for (const path of [
      '/2026/feed.xml', '/2026/12/feed.atom', '/2026/12/31/feed.json', '/search/feed.xml',
      '/author/bea.vcf', '/wp-rss.php', '/wp-atom.php', '/wp-signup.php', '/wp-cron.php',
      '/wp-comments-post.php', '/index.php', '/wp-content/uploads/2024/01/a.jpg',
      // `/search` is itself a core route (GET /search in the route table), so it is
      // reserved exactly like /login: a redirect, plugin page or no-code route must
      // never shadow it. Only the exact address is taken — see /search-tips below.
      '/search',
    ]) {
      expect(isReservedPath(path), path).toBe(true);
    }
    for (const path of ['/2026', '/2026/12', '/author/bea', '/wp-content', '/wp-content/themes', '/index-tips', '/search-tips']) {
      expect(isReservedPath(path), path).toBe(false);
    }
  });
});

describe('author vCard', () => {
  it('carries name, archive and feed addresses and never an email', () => {
    const card = authorVCard({
      name: 'Bea, B; Jr',
      username: 'bea',
      siteTitle: 'S & Co',
      siteUrl: 'https://example.com/',
      avatarUrl: '/uploads/bea.png',
      updatedAt: '2026-12-20T10:00:00.000Z',
    });
    expect(card).toContain('BEGIN:VCARD\r\nVERSION:4.0\r\n');
    expect(card).toContain('FN:Bea\\, B\\; Jr\r\n');
    expect(card).toContain('NICKNAME:bea\r\n');
    expect(card).toContain('ORG:S & Co\r\n');
    expect(card).toContain('URL:https://example.com/author/bea\r\n');
    expect(card).toContain('URL:https://example.com/author/bea/feed.xml\r\n');
    expect(card).toContain('PHOTO:https://example.com/uploads/bea.png\r\n');
    expect(card).toContain('REV:20261220T100000Z\r\n');
    expect(card).toContain('END:VCARD\r\n');
    expect(card.toLowerCase()).not.toContain('email');
    expect(card).not.toContain('@');
  });

  it('drops a junk picture, cleans controls and folds long lines', () => {
    const card = authorVCard({
      name: `Long ${'x'.repeat(120)}\nName`,
      username: 'bea',
      siteTitle: 'Site',
      siteUrl: 'https://example.com',
      avatarUrl: 'javascript:alert(1)',
    });
    expect(card).not.toContain('PHOTO');
    expect(card).not.toContain('javascript');
    for (const line of card.split('\r\n')) {
      expect(new TextEncoder().encode(line).length, line).toBeLessThanOrEqual(75);
    }
    expect(card.replace(/\r\n /g, '')).toContain('FN:Long ');
  });
});
