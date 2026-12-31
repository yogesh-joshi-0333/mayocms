import { describe, expect, it } from 'vitest';
import { buildJsonLd, shareLinks } from '../../src/shared/seo.js';
import { threadComments } from '../../src/shared/comments.js';
import { wpAliasFromQuery, wpAliasPath } from '../../src/server/services/content/wp-alias.js';

describe('r11 share links + comment structured data', () => {
  it('builds encoded share addresses and refuses non-http pages', () => {
    const links = shareLinks('https://example.com/post/hello?x=1', 'Hello & welcome');
    expect(links.map((l) => l.id)).toEqual(['x', 'facebook', 'whatsapp', 'telegram', 'linkedin', 'email']);
    expect(links.find((l) => l.id === 'whatsapp')!.href).toContain(encodeURIComponent('Hello & welcome https://example.com/post/hello?x=1'));
    expect(links.find((l) => l.id === 'email')!.href).toBe(
      `mailto:?subject=${encodeURIComponent('Hello & welcome')}&body=${encodeURIComponent('https://example.com/post/hello?x=1')}`
    );
    expect(shareLinks('javascript:alert(1)', 'x')).toEqual([]);
    expect(shareLinks('/relative', 'x')).toEqual([]);
  });

  it('adds comment count, discussion address and interaction statistic to articles only', () => {
    const ld = buildJsonLd({
      type: 'article', title: 'T', url: 'https://example.com/post/t', siteTitle: 'S', commentCount: 3,
    });
    expect(ld).toMatchObject({
      commentCount: 3,
      discussionUrl: 'https://example.com/post/t#comments',
      interactionStatistic: [{ '@type': 'InteractionCounter', interactionType: 'https://schema.org/CommentAction', userInteractionCount: 3 }],
    });
    const bad = buildJsonLd({ type: 'article', title: 'T', url: 'https://example.com/post/t', siteTitle: 'S', commentCount: -2 });
    expect(bad.commentCount).toBeUndefined();
    const site = buildJsonLd({ type: 'website', title: 'T', url: 'https://example.com/', siteTitle: 'S', commentCount: 3 });
    expect(site.commentCount).toBeUndefined();
  });
});

describe('r11 comment threading', () => {
  it('nests replies under parents, keeps orphans and cycles at the top, caps depth', () => {
    const items = [
      { id: 'a', parentId: null },
      { id: 'b', parentId: 'a' },
      { id: 'c', parentId: 'b' },
      { id: 'orphan', parentId: 'gone' },
      { id: 'x', parentId: 'y' },
      { id: 'y', parentId: 'x' },
    ];
    const threaded = threadComments(items);
    expect(threaded.map((t) => [t.comment.id, t.depth])).toEqual([
      ['a', 0], ['b', 1], ['c', 2], ['orphan', 0], ['x', 0], ['y', 1],
    ]);
    const deep = Array.from({ length: 9 }, (_, i) => ({ id: `d${i}`, parentId: i === 0 ? null : `d${i - 1}` }));
    expect(Math.max(...threadComments(deep).map((t) => t.depth))).toBe(5);
  });
});

describe('r11 WordPress plain-permalink aliases', () => {
  it('maps cat/tag/author/post_type/name/pagename and rejects junk', () => {
    expect(wpAliasFromQuery(new URLSearchParams('cat=news'))).toEqual({ kind: 'category', value: 'news' });
    expect(wpAliasFromQuery(new URLSearchParams('tag=hello-world'))).toEqual({ kind: 'tag', value: 'hello-world' });
    expect(wpAliasFromQuery(new URLSearchParams('author=ana.patel'))).toEqual({ kind: 'author', value: 'ana.patel' });
    expect(wpAliasFromQuery(new URLSearchParams('post_type=book'))).toEqual({ kind: 'postType', value: 'book' });
    expect(wpAliasFromQuery(new URLSearchParams('name=my-post'))).toEqual({ kind: 'name', value: 'my-post' });
    expect(wpAliasFromQuery(new URLSearchParams('pagename=about'))).toEqual({ kind: 'pagename', value: 'about' });
    // A post address beats an archive when a migrated link carries both.
    expect(wpAliasFromQuery(new URLSearchParams('cat=news&name=my-post'))!.kind).toBe('name');
    // Numeric WordPress ids and unsafe values are not guessed at.
    expect(wpAliasFromQuery(new URLSearchParams('cat=12'))).toBeNull();
    expect(wpAliasFromQuery(new URLSearchParams('name=../etc'))).toBeNull();
    expect(wpAliasFromQuery(new URLSearchParams('s=hello'))).toBeNull();
    expect(wpAliasPath({ kind: 'category', value: 'news' })).toBe('/category/news');
    expect(wpAliasPath({ kind: 'author', value: 'ana.patel' })).toBe('/author/ana.patel');
    expect(wpAliasPath({ kind: 'name', value: 'my-post' })).toBeNull();
  });
});
