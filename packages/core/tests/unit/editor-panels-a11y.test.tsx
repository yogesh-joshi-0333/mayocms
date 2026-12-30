import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { InserterPanel, ListViewPanel, MissingAltPanel } from '../../src/admin/editor/EditorPanels.js';

const noop = () => {};

describe('editor inserter panel', () => {
  it('has a labelled search and grouped, named block buttons', () => {
    const html = renderToStaticMarkup(
      createElement(InserterPanel, {
        items: [
          { id: 'heading', label: 'Heading', category: 'Text' },
          { id: 'image', label: 'Image', category: 'Media' },
        ],
        onPick: noop,
        onClose: noop,
      }),
    );
    expect(html).toContain('<label for="editor-inserter-search"');
    expect(html).toContain('id="editor-inserter-search"');
    expect(html).toContain('>Text</h3>');
    expect(html).toContain('>Media</h3>');
    expect(html).toMatch(/<button[^>]*>Heading<\/button>/);
    expect(html).toMatch(/<button[^>]*>Image<\/button>/);
  });
});

describe('editor list view', () => {
  it('offers jump and keyboard move buttons with clear names, disabled at the ends', () => {
    const html = renderToStaticMarkup(
      createElement(ListViewPanel, {
        outline: [
          { index: 0, type: 'heading', label: 'Heading 2: Welcome' },
          { index: 1, type: 'paragraph', label: 'Paragraph: Hello' },
        ],
        onJump: noop,
        onMove: noop,
      }),
    );
    expect(html).toContain('aria-label="Go to block 1: Heading 2: Welcome"');
    expect(html).toContain('aria-label="Move block 1 up"');
    expect(html).toContain('aria-label="Move block 2 down"');
    // First block cannot move up, last cannot move down.
    expect(html).toMatch(/disabled=""[^>]*aria-label="Move block 1 up"|aria-label="Move block 1 up"[^>]*disabled=""/);
    expect(html).toMatch(/disabled=""[^>]*aria-label="Move block 2 down"|aria-label="Move block 2 down"[^>]*disabled=""/);
    expect(html).toContain('draggable="true"');
  });
});

describe('missing alt text panel', () => {
  const missing = [{ blockIndex: 1, kind: 'image' as const, label: 'Image in block 2 has no description' }];

  it('warns without blocking by default and links to the block', () => {
    const html = renderToStaticMarkup(
      createElement(MissingAltPanel, { missing, blocking: false, onJump: noop }),
    );
    expect(html).toContain('role="status"');
    expect(html).toContain('You can still publish');
    expect(html).toContain('Image in block 2 has no description — go to it');
  });

  it('is an alert that says publishing is blocked when the owner required alt text', () => {
    const html = renderToStaticMarkup(
      createElement(MissingAltPanel, { missing, blocking: true, onJump: noop }),
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain('publishing is blocked');
  });

  it('renders nothing when every image is described', () => {
    expect(renderToStaticMarkup(createElement(MissingAltPanel, { missing: [], blocking: true, onJump: noop }))).toBe('');
  });
});
