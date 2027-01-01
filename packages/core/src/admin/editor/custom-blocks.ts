/**
 * @module editor/custom-blocks.ts
 * @description Custom TipTap Block Nodes for mayo (Hero, Callout, Gallery).
 * Outputs clean JSON block trees consumable by Astro SSR block components in Phase 5.
 *
 * Related: TASK-401
 */

import { UNKNOWN_BLOCK } from './unknown-blocks';
import { mergeAttributes, Node } from '@tiptap/core';
import type { DOMOutputSpec } from '@tiptap/pm/model';

export const HeroBlock = Node.create({
  name: 'hero',
  group: 'block',
  atom: true,

  addAttributes() {
    return {
      title: { default: 'Hero Headline' },
      subtitle: { default: 'Supporting subtitle text goes here.' },
      ctaLabel: { default: 'Get Started' },
      ctaUrl: { default: '#' },
    };
  },

  parseHTML() {
    return [{ tag: 'section[data-block-type="hero"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'section',
      mergeAttributes(HTMLAttributes, {
        'data-block-type': 'hero',
        class: 'my-4 rounded-xl border border-blue-500/40 bg-slate-900 p-6 text-center',
      }),
      ['h2', { class: 'text-xl font-bold text-white' }, String(HTMLAttributes.title ?? '')],
      ['p', { class: 'text-sm text-slate-300 mt-1 whitespace-pre-line' }, String(HTMLAttributes.subtitle ?? '')],
      ...(HTMLAttributes.ctaLabel
        ? [['span', { class: 'inline-block mt-3 px-4 py-1.5 rounded-lg bg-blue-600 text-xs text-white' }, String(HTMLAttributes.ctaLabel)]]
        : []),
    ];
  },
});

export const CalloutBlock = Node.create({
  name: 'callout',
  group: 'block',
  content: 'inline*',

  addAttributes() {
    return {
      variant: { default: 'info' },
      title: { default: 'Note' },
    };
  },

  parseHTML() {
    return [{ tag: 'aside[data-block-type="callout"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'aside',
      mergeAttributes(HTMLAttributes, {
        'data-block-type': 'callout',
        class:
          'my-3 rounded-lg border-l-4 border-blue-500 bg-blue-500/10 px-4 py-3 text-sm text-slate-100',
      }),
      0,
    ];
  },
});

export const GalleryBlock = Node.create({
  name: 'gallery',
  group: 'block',
  atom: true,

  addAttributes() {
    return {
      images: {
        default: [],
      },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-block-type="gallery"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    const images = Array.isArray(HTMLAttributes.images)
      ? (HTMLAttributes.images as Array<{ url: string; alt?: string }>)
      : [];
    return [
      'div',
      mergeAttributes(HTMLAttributes, {
        'data-block-type': 'gallery',
        class: 'my-4 grid grid-cols-3 gap-2 rounded-lg border border-slate-700 p-2 bg-slate-950',
      }),
      ...images.map((img) => [
        'img',
        { src: img.url, alt: img.alt ?? '', class: 'rounded object-cover h-24 w-full' },
      ]),
    ];
  },
});

export const FormEmbedBlock = Node.create({
  name: 'form',
  group: 'block',
  atom: true,

  addAttributes() {
    return {
      formSlug: { default: '' },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-block-type="form"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'div',
      mergeAttributes(HTMLAttributes, {
        'data-block-type': 'form',
        class: 'my-3 rounded-lg border border-blue-500/40 bg-blue-500/10 p-3 text-xs text-blue-200',
      }),
      `Embedded Form: ${String(HTMLAttributes.formSlug ?? '')}`,
    ];
  },
});

export const ColumnsBlock = Node.create({
  name: 'columns',
  group: 'block',
  atom: true,

  addAttributes() {
    return {
      columns: { default: 2 },
      items: { default: ['Column 1', 'Column 2'] },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-block-type="columns"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    const cols = HTMLAttributes.columns === 3 ? 3 : 2;
    const items = Array.from({ length: cols }, (_, i) => (Array.isArray(HTMLAttributes.items) ? String(HTMLAttributes.items[i] ?? '') : ''));
    return [
      'div',
      mergeAttributes(HTMLAttributes, {
        'data-block-type': 'columns',
        class: `my-4 grid grid-cols-${cols} gap-3 rounded-lg border border-slate-700 p-3 bg-slate-950`,
      }),
      ...items.map((text, i) => ['div', { class: 'p-2 rounded bg-slate-900 text-xs text-slate-200 whitespace-pre-line' }, text || `Column ${i + 1} (empty)`]),
    ];
  },
});

export const ButtonBlock = Node.create({
  name: 'button',
  group: 'block',
  atom: true,

  addAttributes() {
    return {
      label: { default: 'Learn More' },
      url: { default: '#' },
      style: { default: 'primary' },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-block-type="button"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'div',
      mergeAttributes(HTMLAttributes, { 'data-block-type': 'button', class: 'my-3' }),
      [
        'span',
        { class: 'inline-block px-4 py-2 rounded bg-blue-600 text-xs font-semibold text-white' },
        String(HTMLAttributes.label ?? 'Learn More'),
      ],
    ];
  },
});

/**
 * Visual design made in the full-screen visual editor (GrapesJS). Stores the HTML, CSS and the
 * editor's project data; the public site cleans and scopes it (server design-sanitizer.ts).
 * In the post editor it shows as a card; the page's "Visual editor" button (new tab) changes it.
 */
export const DesignBlock = Node.create({
  name: 'design',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: true,

  addAttributes() {
    return {
      id: { default: '' },
      html: { default: '' },
      css: { default: '' },
      project: { default: null },
      // 'full': this design is the page's own layout. Must be declared, or TipTap drops it on save.
      layout: { default: null },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-block-type="design"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    const html = String(HTMLAttributes.html ?? '');
    const words = html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
    return [
      'div',
      {
        'data-block-type': 'design',
        class: 'my-4 rounded-xl border-2 border-dashed border-violet-500/50 bg-violet-500/5 p-5 text-center cursor-pointer',
      },
      ['p', { class: 'text-sm font-semibold text-slate-100' }, 'Visual design'],
      ['p', { class: 'text-xs text-slate-400 mt-1' }, words || 'Made of live parts only (title, text, menu…)'],
      ['p', { class: 'text-[11px] text-slate-500 mt-2' }, 'Change it with the "Visual editor" button at the top of this page.'],
    ];
  },
});

/** A block this editor cannot show (see unknown-blocks.ts). It can be moved or deleted, and is saved back as it was. */
export const UnknownBlock = Node.create({
  name: UNKNOWN_BLOCK,
  group: 'block',
  atom: true,
  selectable: true,
  draggable: true,

  addAttributes() {
    return { json: { default: '{}' } };
  },

  parseHTML() {
    return [{ tag: 'div[data-block-type="unknown"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'div',
      { ...HTMLAttributes, 'data-block-type': 'unknown', class: 'my-4 rounded-xl border-2 border-dashed border-slate-600 bg-slate-900 p-4 text-center' },
      ['p', { class: 'text-sm font-semibold text-slate-100' }, 'This block cannot be edited here'],
      ['p', { class: 'text-xs text-slate-400 mt-1' }, 'It is kept exactly as it is when you save.'],
    ];
  },
});

/** Video/map embed (YouTube, Vimeo, Google Maps, OpenStreetMap). Click-to-load is a site/post setting. */
export const EmbedBlock = Node.create({
  name: 'embed',
  group: 'block',
  atom: true,

  addAttributes() {
    return {
      url: { default: '' },
      title: { default: '' },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-block-type="embed"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'div',
      mergeAttributes(HTMLAttributes, {
        'data-block-type': 'embed',
        class: 'my-3 rounded-lg border border-blue-500/40 bg-blue-500/10 p-3 text-xs text-blue-200',
      }),
      `Embed: ${String(HTMLAttributes.title || HTMLAttributes.url || '')}`,
    ];
  },
});

/** Contents list: links to this post's headings, built when the page is shown. */
export const TocBlock = Node.create({
  name: 'toc',
  group: 'block',
  atom: true,

  addAttributes() {
    return {
      title: { default: 'Contents' },
      maxLevel: { default: 3 },
    };
  },

  parseHTML() {
    return [{ tag: 'nav[data-block-type="toc"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'nav',
      mergeAttributes(HTMLAttributes, {
        'data-block-type': 'toc',
        class: 'my-3 rounded-lg border border-slate-700 bg-slate-900 px-4 py-3 text-sm text-slate-200',
      }),
      `Contents list: ${String(HTMLAttributes.title ?? 'Contents')} (links to the headings below)`,
    ];
  },
});

/** Details/accordion: a summary line that opens to reveal the blocks inside. No script needed. */
export const DetailsBlock = Node.create({
  name: 'details',
  group: 'block',
  content: 'block+',

  addAttributes() {
    return {
      summary: { default: 'Show more' },
      open: { default: false },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-block-type="details"]', contentElement: (el) => (el as HTMLElement).querySelector<HTMLElement>(':scope > div') ?? (el as HTMLElement) }];
  },

  // A plain box here, always open: a closed <details> would hide the text that is being written.
  renderHTML({ HTMLAttributes }) {
    return [
      'div',
      mergeAttributes(HTMLAttributes, {
        'data-block-type': 'details',
        class: 'my-3 rounded-lg border border-slate-700 bg-slate-900 px-4 py-3 text-sm text-slate-100',
      }),
      ['p', { class: 'mb-2 font-semibold', contenteditable: 'false' }, `\u25be ${String(HTMLAttributes.summary ?? 'Show more')}`],
      ['div', {}, 0],
    ];
  },
});

/** Before/after pictures side by side, each with its label. */
export const BeforeAfterBlock = Node.create({
  name: 'beforeAfter',
  group: 'block',
  atom: true,

  addAttributes() {
    return {
      beforeUrl: { default: '' },
      afterUrl: { default: '' },
      beforeLabel: { default: 'Before' },
      afterLabel: { default: 'After' },
      alt: { default: '' },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-block-type="beforeAfter"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    const side = (url: unknown, label: unknown) => [
      'figure',
      { class: 'flex-1' },
      ['img', { src: String(url ?? ''), alt: String(label ?? ''), class: 'rounded object-cover h-32 w-full' }],
      ['figcaption', { class: 'text-xs text-slate-300 mt-1 text-center' }, String(label ?? '')],
    ];
    return [
      'div',
      mergeAttributes(HTMLAttributes, {
        'data-block-type': 'beforeAfter',
        class: 'my-3 flex gap-3 rounded-lg border border-slate-700 bg-slate-950 p-3',
      }),
      side(HTMLAttributes.beforeUrl, HTMLAttributes.beforeLabel),
      side(HTMLAttributes.afterUrl, HTMLAttributes.afterLabel),
    ];
  },
});

/** A video or audio file from the media library or another address; plays only on press. */
function mediaFileBlock(name: 'video' | 'audio') {
  return Node.create({
    name,
    group: 'block',
    atom: true,

    addAttributes() {
      return {
        src: { default: '' },
        title: { default: '' },
        ...(name === 'video' ? { poster: { default: '' } } : {}),
      };
    },

    parseHTML() {
      return [{ tag: `div[data-block-type="${name}"]` }];
    },

    renderHTML({ HTMLAttributes }) {
      return [
        'div',
        mergeAttributes(HTMLAttributes, {
          'data-block-type': name,
          class: 'my-3 rounded-lg border border-blue-500/40 bg-blue-500/10 p-3 text-xs text-blue-200',
        }),
        `${name === 'video' ? 'Video' : 'Audio'}: ${String(HTMLAttributes.title || HTMLAttributes.src || '')}`,
      ];
    },
  });
}

export const VideoBlock = mediaFileBlock('video');
export const AudioBlock = mediaFileBlock('audio');

/** Inline footnote marker; the note text is the attribute, numbering happens when the page renders. */
export const FootnoteBlock = Node.create({
  name: 'footnote',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      note: { default: '', rendered: false },
    };
  },

  parseHTML() {
    return [{ tag: 'sup[data-block-type="footnote"]' }];
  },

  renderHTML({ node }) {
    const note = String(node.attrs.note ?? '');
    return [
      'sup',
      { 'data-block-type': 'footnote', class: 'text-blue-300', title: note },
      '[note]',
    ];
  },
});

const KEPT = 'data-block-attrs';

/**
 * Copying goes through HTML, where an attribute is only text: a gallery lost its pictures and a design everything.
 * The copy carries the block's values as JSON, and pasting reads them back.
 */
export function keepOnCopy(block: Node): Node {
  return block.extend({
    addAttributes() {
      const attrs: Record<string, object> = this.parent?.() ?? {};
      return Object.fromEntries(
        Object.entries(attrs).map(([name, spec]) => [name, { ...spec, parseHTML: (el: HTMLElement) => keptValue(el.getAttribute(KEPT), name) ?? el.getAttribute(name) }]),
      );
    },
    renderHTML(props) {
      const [tag, attrs, ...inside] = this.parent?.(props) as unknown as [string, Record<string, unknown>, ...unknown[]];
      return [tag, { ...attrs, [KEPT]: JSON.stringify(props.node.attrs) }, ...inside] as unknown as DOMOutputSpec;
    },
  });
}

/** One value of a copied block; undefined when this is not one of ours. */
export function keptValue(json: string | null, name: string): unknown {
  if (!json) return undefined;
  try {
    return (JSON.parse(json) as Record<string, unknown> | null)?.[name];
  } catch {
    return undefined;
  }
}
