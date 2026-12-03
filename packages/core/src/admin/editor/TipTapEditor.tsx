import { useRef, useState } from 'react';
import { formDialog, promptDialog } from '../components/Dialog';
import { useEditor, useEditorState, EditorContent } from '@tiptap/react';
import { BubbleMenu } from '@tiptap/react/menus';
import StarterKit from '@tiptap/starter-kit';
import ImageExtension from '@tiptap/extension-image';
import Placeholder from '@tiptap/extension-placeholder';
import { TableKit } from '@tiptap/extension-table';
import {
  BetweenHorizontalEnd,
  BetweenVerticalEnd,
  Bold,
  Grid2x2X,
  PanelTop,
  Rows2,
  Columns3,
  Table as TableIcon,
  Columns2,
  Heading1,
  Heading2,
  Heading3,
  Image as ImageIcon,
  Italic,
  LayoutTemplate,
  Link2,
  List,
  MessageSquareWarning,
  MousePointerClick,
  Quote,
  Images,
  ClipboardList,
  Palette,
} from 'lucide-react';
import {
  ButtonBlock,
  CalloutBlock,
  ColumnsBlock,
  DesignBlock,
  FormEmbedBlock,
  GalleryBlock,
  HeroBlock,
} from './custom-blocks';
import { MediaLibraryModal } from '../components/MediaLibraryModal';
import { DesignEditor, type DesignValue } from './DesignEditor';
import type { MediaAsset, SiteBrandingSettings } from '../types';

interface TipTapEditorProps {
  initialBlocks: Array<Record<string, unknown>>;
  settings: SiteBrandingSettings;
  onChange: (blocks: Array<Record<string, unknown>>) => void;
}

export function TipTapEditor({ initialBlocks, settings, onChange }: TipTapEditorProps) {
  const [mediaModalMode, setMediaModalMode] = useState<'image' | 'gallery' | null>(null);
  /** The design being edited in the visual editor; `existing` = update the selected design block. */
  const [design, setDesign] = useState<{ value: DesignValue; existing: boolean } | null>(null);
  const [slashOpen, setSlashOpen] = useState(false);
  const [slashIndex, setSlashIndex] = useState(0);
  const tableToolsRef = useRef<HTMLDivElement>(null);

  const slashItems = [
    { id: 'heading', label: 'Heading' },
    { id: 'list', label: 'Bullet List' },
    { id: 'quote', label: 'Quote' },
    { id: 'image', label: 'Image' },
    { id: 'hero', label: 'Hero' },
    { id: 'callout', label: 'Callout' },
    { id: 'gallery', label: 'Gallery' },
    { id: 'form', label: 'Form' },
    { id: 'columns', label: 'Columns (2 or 3)' },
    { id: 'button', label: 'Button' },
    { id: 'table', label: 'Table' },
    { id: 'design', label: 'Visual design' },
  ] as const;

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
      }),
      ImageExtension.configure({
        HTMLAttributes: { class: 'rounded max-w-full my-3' },
      }),
      Placeholder.configure({
        placeholder: 'Type "/" for blocks or start writing...',
      }),
      HeroBlock,
      CalloutBlock,
      GalleryBlock,
      FormEmbedBlock,
      ColumnsBlock,
      ButtonBlock,
      DesignBlock,
      TableKit.configure({ table: { resizable: false } }),
    ],
    content: {
      type: 'doc',
      content:
        initialBlocks.length > 0
          ? initialBlocks
          : [{ type: 'paragraph', content: [] }],
    },
    editorProps: {
      attributes: {
        'aria-label': 'Content editor',
        'aria-multiline': 'true',
        role: 'textbox',
        class:
          'prose prose-invert max-w-none min-h-[280px] p-4 focus:outline-none text-slate-100 text-sm leading-relaxed',
      },
      handleKeyDown: (view, event) => {
        // Tab moves between table cells, so Escape is the keyboard way out of a table: to its tools.
        if (!slashOpen && event.key === 'Escape') {
          const { $from } = view.state.selection;
          for (let d = $from.depth; d > 0; d--) {
            if ($from.node(d).type.name === 'table') {
              const first = tableToolsRef.current?.querySelector('button');
              if (!first) return false;
              event.preventDefault();
              first.focus();
              return true;
            }
          }
        }
        if (!slashOpen) return false;
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          setSlashIndex((i) => (i + 1) % slashItems.length);
          return true;
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault();
          setSlashIndex((i) => (i - 1 + slashItems.length) % slashItems.length);
          return true;
        }
        if (event.key === 'Escape') {
          event.preventDefault();
          setSlashOpen(false);
          return true;
        }
        if (event.key === 'Enter') {
          event.preventDefault();
          const chosen = slashItems[slashIndex];
          if (chosen) {
            runSlashCommand(chosen.id);
          }
          return true;
        }
        return false;
      },
    },
    onUpdate: ({ editor: instance }) => {
      const { $from } = instance.state.selection;
      const textBefore = $from.parent.textBetween(0, $from.parentOffset, undefined, '\ufffc');
      if ($from.parent.type.name === 'paragraph' && textBefore === '/') {
        setSlashOpen(true);
        setSlashIndex(0);
      } else if (slashOpen) {
        setSlashOpen(false);
      }

      const json = instance.getJSON();
      const nodes = Array.isArray(json.content)
        ? (json.content as Array<Record<string, unknown>>)
        : [];
      onChange(nodes);
    },
  });

  // Re-render when the cursor enters or leaves a table, so the table tools show only there.
  const inTable = useEditorState({ editor, selector: ({ editor: e }) => e?.isActive('table') ?? false });

  if (!editor) {
    return null;
  }

  const handleInsertTable = () => {
    editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
  };

  const tableActions = [
    { label: 'Add row below', icon: BetweenHorizontalEnd, run: () => editor.chain().focus().addRowAfter().run() },
    { label: 'Delete row', icon: Rows2, run: () => editor.chain().focus().deleteRow().run() },
    { label: 'Add column right', icon: BetweenVerticalEnd, run: () => editor.chain().focus().addColumnAfter().run() },
    { label: 'Delete column', icon: Columns3, run: () => editor.chain().focus().deleteColumn().run() },
    { label: 'Toggle header row', icon: PanelTop, run: () => editor.chain().focus().toggleHeaderRow().run() },
    { label: 'Delete table', icon: Grid2x2X, run: () => editor.chain().focus().deleteTable().run() },
  ];

  const handleInsertColumns = async () => {
    const answer = await formDialog({
      title: 'Insert columns',
      fields: [{ name: 'cols', label: 'Number of columns', options: [{ value: '2', label: '2 columns' }, { value: '3', label: '3 columns' }] }],
      confirmText: 'Insert',
    });
    if (!answer) return;
    const cols = answer.cols === '3' ? 3 : 2;
    const items = Array.from({ length: cols }, (_, idx) => `Column ${idx + 1} content`);
    editor.chain().focus().insertContent({ type: 'columns', attrs: { columns: cols, items } }).run();
  };

  const handleInsertButton = async () => {
    const answer = await formDialog({
      title: 'Insert button',
      fields: [
        { name: 'label', label: 'Button text', defaultValue: 'Get Started', required: true },
        { name: 'url', label: 'Link (URL or page path)', defaultValue: '/', placeholder: 'https://… or /contact' },
        { name: 'style', label: 'Style', options: [{ value: 'primary', label: 'Primary' }, { value: 'secondary', label: 'Secondary' }, { value: 'outline', label: 'Outline' }] },
      ],
      confirmText: 'Insert',
    });
    if (!answer) return;
    const label = answer.label!.trim();
    const url = answer.url?.trim() || '#';
    const style = answer.style === 'secondary' || answer.style === 'outline' ? answer.style : 'primary';
    editor.chain().focus().insertContent({ type: 'button', attrs: { label, url, style } }).run();
  };

  function runSlashCommand(id: (typeof slashItems)[number]['id']) {
    if (!editor) return;
    const { from } = editor.state.selection;
    editor.chain().focus().deleteRange({ from: Math.max(1, from - 1), to: from }).run();
    setSlashOpen(false);

    if (id === 'heading') editor.chain().focus().toggleHeading({ level: 2 }).run();
    else if (id === 'list') editor.chain().focus().toggleBulletList().run();
    else if (id === 'quote') editor.chain().focus().toggleBlockquote().run();
    else if (id === 'image') setMediaModalMode('image');
    else if (id === 'gallery') setMediaModalMode('gallery');
    else if (id === 'hero') void handleInsertHero();
    else if (id === 'callout') handleInsertCallout();
    else if (id === 'columns') void handleInsertColumns();
    else if (id === 'button') void handleInsertButton();
    else if (id === 'table') handleInsertTable();
    else if (id === 'design') openDesign();
    else if (id === 'form') void handleInsertForm();
  }

  /** Opens the visual editor: for the selected design block, or for a new one. */
  const openDesign = () => {
    if (editor.isActive('design')) {
      const a = editor.getAttributes('design') as Partial<DesignValue>;
      setDesign({ value: { id: a.id || newDesignId(), html: a.html ?? '', css: a.css ?? '', project: a.project ?? null }, existing: true });
    } else {
      setDesign({ value: { id: newDesignId(), html: '', css: '', project: null }, existing: false });
    }
  };

  const saveDesign = (value: DesignValue) => {
    if (design?.existing && editor.isActive('design')) editor.chain().focus().updateAttributes('design', value).run();
    else editor.chain().focus().insertContent({ type: 'design', attrs: value }).run();
    setDesign(null);
  };

  /** Pick one of the site's forms (Forms screen) to insert as a form block. */
  const handleInsertForm = async () => {
    let options: Array<{ value: string; label: string }> = [];
    try {
      const res = await fetch('/api/v1/forms');
      const json = (await res.json()) as { data?: { items: Array<{ slug: string; name: string }> } };
      options = (json.data?.items ?? []).map((f) => ({ value: f.slug, label: `${f.name} (${f.slug})` }));
    } catch {
      // fall back to typing the slug
    }
    const answer = await formDialog({
      title: 'Insert form',
      message: options.length ? undefined : 'No forms found. Create one in Forms first, or type the slug of a form.',
      fields: [options.length ? { name: 'slug', label: 'Form', options } : { name: 'slug', label: 'Form slug', placeholder: 'contact-us', required: true }],
      confirmText: 'Insert',
    });
    const formSlug = answer?.slug?.trim();
    if (formSlug) editor.chain().focus().insertContent({ type: 'form', attrs: { formSlug } }).run();
  };

  const handleInsertHero = async () => {
    const answer = await formDialog({
      title: 'Insert hero',
      fields: [
        { name: 'title', label: 'Headline', defaultValue: 'Build Faster with Zero JS', required: true },
        { name: 'subtitle', label: 'Subtitle', defaultValue: 'Modern publishing powered by Astro + Express.' },
      ],
      confirmText: 'Insert',
    });
    if (!answer) return;
    const title = answer.title!.trim();
    const subtitle = answer.subtitle ?? '';
    editor
      .chain()
      .focus()
      .insertContent({
        type: 'hero',
        attrs: { title, subtitle, ctaLabel: 'Learn More', ctaUrl: '#' },
      })
      .run();
  };

  const handleInsertCallout = () => {
    editor
      .chain()
      .focus()
      .insertContent({
        type: 'callout',
        attrs: { variant: 'info', title: 'Note' },
        content: [{ type: 'text', text: 'Important callout message...' }],
      })
      .run();
  };

  const handleMediaSelect = (asset: MediaAsset) => {
    const src = asset.variants.large ?? asset.url;
    if (mediaModalMode === 'gallery') {
      editor
        .chain()
        .focus()
        .insertContent({
          type: 'gallery',
          attrs: {
            images: [{ url: src, alt: asset.altText ?? asset.originalName }],
          },
        })
        .run();
    } else {
      editor
        .chain()
        .focus()
        .setImage({ src, alt: asset.altText ?? asset.originalName })
        .run();
    }
  };

  const btnClass = (active: boolean) =>
    `p-1.5 rounded-md text-xs transition ${
      active
        ? 'bg-blue-600 text-white'
        : 'text-slate-300 hover:text-slate-50 hover:bg-slate-800'
    }`;

  return (
    <div className="rounded-md border border-slate-700 bg-slate-950 overflow-hidden">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-1 p-2 border-b border-slate-800 bg-slate-900">
        <button
          type="button"
          onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
          className={btnClass(editor.isActive('heading', { level: 1 }))}
          title="Heading 1"
        >
          <Heading1 className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
          className={btnClass(editor.isActive('heading', { level: 2 }))}
          title="Heading 2"
        >
          <Heading2 className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
          className={btnClass(editor.isActive('heading', { level: 3 }))}
          title="Heading 3"
        >
          <Heading3 className="w-4 h-4" />
        </button>

        <span className="w-px h-5 bg-slate-800 mx-1" />

        <button
          type="button"
          onClick={() => editor.chain().focus().toggleBold().run()}
          className={btnClass(editor.isActive('bold'))}
          title="Bold"
        >
          <Bold className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => editor.chain().focus().toggleItalic().run()}
          className={btnClass(editor.isActive('italic'))}
          title="Italic"
        >
          <Italic className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => editor.chain().focus().toggleBulletList().run()}
          className={btnClass(editor.isActive('bulletList'))}
          title="Bullet List"
        >
          <List className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => editor.chain().focus().toggleBlockquote().run()}
          className={btnClass(editor.isActive('blockquote'))}
          title="Quote"
        >
          <Quote className="w-4 h-4" />
        </button>

        <span className="w-px h-5 bg-slate-800 mx-1" />

        <button
          type="button"
          onClick={() => setMediaModalMode('image')}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs text-slate-300 hover:text-slate-50 hover:bg-slate-800"
          title="Insert Image from Media Library"
        >
          <ImageIcon className="w-3.5 h-3.5" /> Image
        </button>
        <button
          type="button"
          onClick={() => void handleInsertHero()}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs text-slate-300 hover:text-slate-50 hover:bg-slate-800"
          title="Insert Hero Block"
        >
          <LayoutTemplate className="w-3.5 h-3.5" /> Hero
        </button>
        <button
          type="button"
          onClick={handleInsertCallout}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs text-slate-300 hover:text-slate-50 hover:bg-slate-800"
          title="Insert Callout Block"
        >
          <MessageSquareWarning className="w-3.5 h-3.5" /> Callout
        </button>
        <button
          type="button"
          onClick={() => setMediaModalMode('gallery')}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs text-slate-300 hover:text-slate-50 hover:bg-slate-800"
          title="Insert Gallery Block"
        >
          <Images className="w-3.5 h-3.5" /> Gallery
        </button>
        <button
          type="button"
          onClick={() => void handleInsertForm()}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs text-slate-300 hover:text-slate-50 hover:bg-slate-800"
          title="Embed Form Block"
        >
          <ClipboardList className="w-3.5 h-3.5" /> Form
        </button>
        <button
          type="button"
          onClick={() => void handleInsertColumns()}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs text-slate-300 hover:text-slate-50 hover:bg-slate-800"
          title="Insert Columns Block"
        >
          <Columns2 className="w-3.5 h-3.5" /> Columns
        </button>
        <button
          type="button"
          onClick={() => void handleInsertButton()}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs text-slate-300 hover:text-slate-50 hover:bg-slate-800"
          title="Insert Button Block"
        >
          <MousePointerClick className="w-3.5 h-3.5" /> Button
        </button>
        <button
          type="button"
          onClick={openDesign}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs text-slate-300 hover:text-slate-50 hover:bg-slate-800"
          title="Design a section visually (drag and drop). Select a design block first to edit it."
        >
          <Palette className="w-3.5 h-3.5" /> Design
        </button>
        <button
          type="button"
          onClick={handleInsertTable}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs text-slate-300 hover:text-slate-50 hover:bg-slate-800"
          title="Insert Table (3 x 3 with header row)"
        >
          <TableIcon className="w-3.5 h-3.5" /> Table
        </button>
      </div>

      {inTable && (
        <div
          ref={tableToolsRef}
          role="toolbar"
          aria-label="Table tools"
          className="flex flex-wrap items-center gap-1 px-2 py-1.5 border-b border-slate-800 bg-slate-900"
        >
          {tableActions.map(({ label, icon: Icon, run }) => (
            <button
              key={label}
              type="button"
              onClick={run}
              aria-label={label}
              title={label}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs text-slate-300 hover:text-slate-50 hover:bg-slate-800"
            >
              <Icon className="w-3.5 h-3.5" aria-hidden="true" /> {label}
            </button>
          ))}
        </div>
      )}

      {/* Bubble Menu for Selected Text */}
      <BubbleMenu
        editor={editor}
        className="flex items-center gap-1 p-1 rounded-lg bg-slate-900 border border-slate-700 shadow-lg"
      >
        <button
          type="button"
          onClick={() => editor.chain().focus().toggleBold().run()}
          aria-label="Bubble bold"
          className="p-1.5 rounded text-xs text-slate-200 hover:bg-slate-800"
        >
          <Bold className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => editor.chain().focus().toggleItalic().run()}
          aria-label="Bubble italic"
          className="p-1.5 rounded text-xs text-slate-200 hover:bg-slate-800"
        >
          <Italic className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={async () => {
            const href = await promptDialog({ title: 'Add a link', label: 'Link (URL or page path)', defaultValue: editor.getAttributes('link').href ?? 'https://', confirmText: 'Add link' });
            if (href?.trim()) {
              editor.chain().focus().setLink({ href: href.trim() }).run();
            }
          }}
          aria-label="Bubble link"
          className="p-1.5 rounded text-xs text-slate-200 hover:bg-slate-800"
        >
          <Link2 className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
          aria-label="Bubble heading 2"
          className="p-1.5 rounded text-xs text-slate-200 hover:bg-slate-800"
        >
          <Heading2 className="w-3.5 h-3.5" />
        </button>
      </BubbleMenu>

      {/* Slash Menu */}
      {slashOpen && (
        <div
          role="listbox"
          aria-label="Insert block"
          className="mx-4 mt-2 max-w-xs rounded-xl bg-slate-900 border border-slate-700 shadow-xl p-1.5 space-y-0.5"
        >
          {slashItems.map((item, idx) => (
            <button
              key={item.id}
              type="button"
              role="option"
              aria-selected={idx === slashIndex}
              onClick={() => runSlashCommand(item.id)}
              className={`w-full text-left px-3 py-1.5 rounded text-xs font-medium ${
                idx === slashIndex ? 'bg-blue-600 text-white' : 'text-slate-200 hover:bg-slate-800'
              }`}
            >
              /{item.label}
            </button>
          ))}
        </div>
      )}

      {/* Editor Surface */}
      <EditorContent editor={editor} />

      <MediaLibraryModal
        open={mediaModalMode !== null}
        settings={settings}
        onClose={() => setMediaModalMode(null)}
        onSelect={handleMediaSelect}
      />

      {design && (
        <DesignEditor value={design.value} adminColor={settings.adminColor} onSave={saveDesign} onClose={() => setDesign(null)} />
      )}
    </div>
  );
}

function newDesignId(): string {
  return `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}
