import { describe, expect, it } from 'vitest';
import { filterTerms, flattenTerms, termDescendants } from '../../src/admin/taxonomy-tree.js';
import { calendarDays } from '../../src/admin/views/ContentCalendar.js';
import {
  detectGenericFormat,
  markdownToBlocks,
  parseHtmlPost,
} from '../../src/server/services/importer/generic-import.js';

describe('taxonomy tree (task 61)', () => {
  const terms = [
    { id: 'b', name: 'Bread', slug: 'bread', parentId: 'food' },
    { id: 'food', name: 'Food', slug: 'food', parentId: null },
    { id: 'sourdough', name: 'Sourdough', slug: 'sourdough', parentId: 'b' },
    { id: 'orphan', name: 'Orphan', slug: 'orphan', parentId: 'gone' },
    { id: 'cycle-a', name: 'Cycle A', slug: 'cycle-a', parentId: 'cycle-b' },
    { id: 'cycle-b', name: 'Cycle B', slug: 'cycle-b', parentId: 'cycle-a' },
  ];

  it('flattens parents first with depth and never drops a term', () => {
    const flat = flattenTerms(terms);
    expect(flat.map((f) => f.term.id)).toEqual(['food', 'b', 'sourdough', 'orphan', 'cycle-a', 'cycle-b']);
    expect(flat.map((f) => f.depth)).toEqual([0, 1, 2, 0, 0, 0]);
  });

  it('blocks self and descendants as parent, filters by name or slug', () => {
    expect([...termDescendants(terms, 'food')].sort()).toEqual(['b', 'food', 'sourdough']);
    expect(filterTerms(terms, 'sour').map((t) => t.id)).toEqual(['sourdough']);
    expect(filterTerms(terms, '  ')).toHaveLength(terms.length);
  });
});

describe('calendar assignment due dates (task 70)', () => {
  it('groups a due item on its site-zone day', () => {
    const days = calendarDays(2026, 0, [
      { id: '1', title: 'Due', status: 'draft', dueAt: '2026-01-15T10:00:00.000Z', assigneeName: 'Asha' },
      { id: '2', title: 'Scheduled', status: 'scheduled', publishedAt: '2026-01-15T12:00:00.000Z' },
    ], 'UTC');
    const day = days.find((d) => d.date === '2026-01-15');
    expect(day?.items.map((i) => i.id)).toEqual(['1', '2']);
  });
});

describe('HTML / Medium import (tasks 76/77)', () => {
  const medium = `<!DOCTYPE html><html><head><title>My Story – Medium</title>
    <link rel="canonical" href="https://medium.com/@asha/my-story-abc123def456">
    <meta property="og:description" content="A short summary"></head>
    <body><article class="h-entry"><header><h1 class="p-name">My Story</h1></header>
    <section data-field="subtitle" class="p-summary">A short summary</section>
    <section data-field="body" class="e-content"><p>First &rsquo;para&rsquo;.</p>
    <script>alert(1)</script><h2>Part two</h2><p>More words.</p></section>
    <footer><time class="dt-published" datetime="2026-02-03T04:05:06.000Z">Feb 3</time>
    <a href="https://medium.com/tag/baking">Baking</a></footer></article></body></html>`;

  it('reads title, slug, date, tags and body; drops scripts and chrome', () => {
    expect(detectGenericFormat(medium, 'my-story.html')).toBe('html');
    const post = parseHtmlPost(medium, 'my-story.html');
    expect(post).toMatchObject({
      title: 'My Story',
      slug: 'my-story',
      status: 'draft',
      excerpt: 'A short summary',
      publishedAt: '2026-02-03T04:05:06.000Z',
      tags: ['Baking'],
    });
    const text = JSON.stringify(post.contentBlocks);
    expect(text).toContain('First');
    expect(text).toContain('Part two');
    expect(text).not.toContain('alert');
    expect(text).not.toContain('A short summary');
  });

  it('markdown tables, strikethrough and task items become blocks/marks', () => {
    const blocks = markdownToBlocks([
      '| Name | Price |',
      '| :--- | ---: |',
      '| Bread | 40 |',
      '',
      'A ~~gone~~ word.',
      '',
      '- [x] done',
      '- [ ] todo',
    ].join('\n'));
    expect(blocks.map((b) => b.type)).toEqual(['table', 'paragraph', 'bulletList']);
    const table = blocks[0] as { content: Array<{ content: Array<{ type: string; attrs: { align: string } }> }> };
    expect(table.content[0]!.content.map((c) => c.type)).toEqual(['tableHeader', 'tableHeader']);
    expect(table.content[0]!.content.map((c) => c.attrs.align)).toEqual(['left', 'right']);
    expect(JSON.stringify(blocks)).toContain('strike');
    expect(JSON.stringify(blocks)).toContain('☑ done');
    expect(JSON.stringify(blocks)).toContain('☐ todo');
  });
});
