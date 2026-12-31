import { describe, it, expect } from 'vitest';
import { archiveFeedPaths, emptyArchiveRobots, postSeoPath } from '../../src/shared/seo.js';
import { postEditCachePaths } from '../../src/server/services/cache/post-cache.js';

describe('r7 public SEO helpers', () => {
  it('gives term/author archives their own feed addresses, other kinds none', () => {
    expect(archiveFeedPaths('category', 'news')).toEqual({
      rss: '/category/news/feed.xml',
      atom: '/category/news/feed.atom',
      json: '/category/news/feed.json',
    });
    expect(archiveFeedPaths('tag', 'a b')?.rss).toBe('/tag/a%20b/feed.xml');
    expect(archiveFeedPaths('author', 'admin')?.atom).toBe('/author/admin/feed.atom');
    expect(archiveFeedPaths('archive', 'post')).toBeNull();
    expect(archiveFeedPaths('category', '')).toBeNull();
    expect(archiveFeedPaths('category', 'a/b')).toBeNull();
  });

  it('marks only empty archives noindex', () => {
    expect(emptyArchiveRobots(0)).toBe('noindex, follow');
    expect(emptyArchiveRobots(1)).toBeNull();
    expect(emptyArchiveRobots(undefined)).toBeNull();
  });

  it('builds the public path a preview canonical must point at', () => {
    expect(postSeoPath('page', 'about')).toBe('/about');
    expect(postSeoPath('post', 'hello')).toBe('/post/hello');
    expect(postSeoPath('recipe', 'a b')).toBe('/recipe/a%20b');
  });

  it('lists exactly the cached copies a post edit can change', () => {
    const paths = postEditCachePaths({
      postTypeSlug: 'post',
      slug: 'hello',
      oldSlug: 'hi',
      authorUsername: 'admin',
      terms: [
        { taxonomy: 'category', slug: 'news' },
        { taxonomy: 'post_tag', slug: 'x' },
        { taxonomy: 'genre', slug: 'y' },
      ],
    });
    expect(paths).toEqual(
      expect.arrayContaining([
        '/',
        '/post/hello',
        '/post/hi',
        '/post',
        '/category/news',
        '/tag/x',
        '/author/admin',
        'xml:feed:',
        'xml:sitemap:',
      ])
    );
    expect(paths).not.toContain('/genre/y');
    expect(new Set(paths).size).toBe(paths.length);
  });

  it('a page edit has no type archive to drop', () => {
    const paths = postEditCachePaths({ postTypeSlug: 'page', slug: 'about' });
    expect(paths).toContain('/about');
    expect(paths).not.toContain('/page');
  });
});
