/**
 * @module editor/custom-blocks.ts
 * @description Custom TipTap Block Nodes for mayo (Hero, Callout, Gallery).
 * Outputs clean JSON block trees consumable by Astro SSR block components in Phase 5.
 *
 * Related: TASK-401
 */

import { UNKNOWN_BLOCK } from './unknown-blocks';
import { blockAttrDefaults } from '../../shared/block-registry';
import { mergeAttributes, Node } from '@tiptap/core';

/**
 * Attribute defaults come from the core block registry (`src/shared/block-registry.ts`), the
 * one definition shared with the validator, inserter and renderer. This file only adds how
 * each custom node looks and parses in the editor.
 */
function registryAttributes(name: string) {
  return Object.fromEntries(
    Object.entries(blockAttrDefaults(name)).map(([attr, defaultValue]) => [attr, { default: defaultValue }]),
  );
}

export const HeroBlock = Node.create({
  name: 'hero',
  group: 'block',
  atom: true,

  addAttributes() {
    return registryAttributes('hero');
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
      ['p', { class: 'text-sm text-slate-300 mt-1' }, String(HTMLAttributes.subtitle ?? '')],
      [
        'span',
        { class: 'inline-block mt-3 px-4 py-1.5 rounded-lg bg-blue-600 text-xs text-white' },
        String(HTMLAttributes.ctaLabel ?? 'Get Started'),
      ],
    ];
  },
});

export const CalloutBlock = Node.create({
  name: 'callout',
  group: 'block',
  content: 'inline*',

  addAttributes() {
    return registryAttributes('callout');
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
    return registryAttributes('gallery');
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
    return registryAttributes('form');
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
    return registryAttributes('columns');
  },

  parseHTML() {
    return [{ tag: 'div[data-block-type="columns"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    const items = Array.isArray(HTMLAttributes.items) ? (HTMLAttributes.items as string[]) : [];
    const cols = HTMLAttributes.columns === 3 ? 3 : 2;
    return [
      'div',
      mergeAttributes(HTMLAttributes, {
        'data-block-type': 'columns',
        class: `my-4 grid grid-cols-${cols} gap-3 rounded-lg border border-slate-700 p-3 bg-slate-950`,
      }),
      ...items.slice(0, cols).map((text) => ['div', { class: 'p-2 rounded bg-slate-900 text-xs text-slate-200' }, String(text)]),
    ];
  },
});

export const ButtonBlock = Node.create({
  name: 'button',
  group: 'block',
  atom: true,

  addAttributes() {
    return registryAttributes('button');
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
    return registryAttributes('design');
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
      ['p', { class: 'text-xs text-slate-400 mt-1' }, words || 'Empty design'],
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
