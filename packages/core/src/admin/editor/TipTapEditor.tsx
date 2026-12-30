import { useEffect, useMemo, useRef, useState } from 'react';
import { formDialog, promptDialog } from '../components/Dialog';
import { getSchema, useEditor, useEditorState, EditorContent } from '@tiptap/react';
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
  ListOrdered,
  Redo2,
  Undo2,
  MessageSquareWarning,
  MousePointerClick,
  Quote,
  Images,
  ClipboardList,
  Plug,
} from 'lucide-react';
import { buildShortcode, type PluginBlockItem } from './plugin-blocks';
import {
  ButtonBlock,
  CalloutBlock,
  ColumnsBlock,
  DesignBlock,
  EmbedBlock,
  FormEmbedBlock,
  GalleryBlock,
  HeroBlock,
  UnknownBlock,
} from './custom-blocks';
import { canLoadBlock, protectBlocks, restoreBlocks } from './unknown-blocks';
import { MediaLibraryModal } from '../components/MediaLibraryModal';
import type { MediaAsset, SiteBrandingSettings } from '../types';

interface TipTapEditorProps {
  initialBlocks: Array<Record<string, unknown>>;
  settings: SiteBrandingSettings;
  onChange: (blocks: Array<Record<string, unknown>>) => void;
}

export function TipTapEditor({ initialBlocks, settings, onChange }: TipTapEditorProps) {
  const [mediaModalMode, setMediaModalMode] = useState<'image' | 'gallery' | null>(null);
  const [slashOpen, setSlashOpen] = useState(false);
  const [slashIndex, setSlashIndex] = useState(0);
  const tableToolsRef = useRef<HTMLDivElement>(null);
  const askLinkRef = useRef<() => void>(() => {});
  // Blocks from active plugins (each inserts one of the plugin's shortcodes).
  const [pluginBlocks, setPluginBlocks] = useState<PluginBlockItem[]>([]);
  useEffect(() => {
    let alive = true;
    fetch('/api/v1/plugins/blocks')
      .then((r) => (r.ok ? r.json() : null))
      .then((json: { data?: { items?: PluginBlockItem[] } } | null) => {
        if (alive && Array.isArray(json?.data?.items)) setPluginBlocks(json.data.items);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const slashItems = [
    { id: 'heading', label: 'Heading' },
    { id: 'list', label: 'Bullet List' },
    { id: 'quote', label: 'Quote' },
    { id: 'image', label: 'Image' },
    { id: 'hero', label: 'Hero' },
    { id: 'callout', label: 'Callout' },
    { id: 'gallery', label: 'Gallery' },
    { id: 'form', label: 'Form' },
    { id: 'embed', label: 'Embed (video / map)' },
    { id: 'columns', label: 'Columns (2 or 3)' },
    { id: 'button', label: 'Button' },
    { id: 'table', label: 'Table' },
  ] as const;

  const extensions = useMemo(
    () => [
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
      EmbedBlock,
      ColumnsBlock,
      ButtonBlock,
      DesignBlock,
      UnknownBlock,
      TableKit.configure({ table: { resizable: false } }),
    ],
    []
  );
  // One block the schema cannot load would blank the whole document, so such blocks are wrapped first.
  const [startBlocks] = useState(() => {
    const schema = getSchema(extensions);
    return protectBlocks(initialBlocks, (b) => canLoadBlock(schema, b));
  });

  const editor = useEditor({
    extensions,
    content: {
      type: 'doc',
      content:
        startBlocks.length > 0
          ? startBlocks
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
        if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'k') {
          event.preventDefault();
          askLinkRef.current();
          return true;
        }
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
      onChange(restoreBlocks(nodes));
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

  const handleInsertPluginBlock = async () => {
    let block = pluginBlocks[0];
    if (pluginBlocks.length > 1) {
      const pick = await formDialog({
        title: 'Insert plugin block',
        fields: [{ name: 'block', label: 'Block', options: pluginBlocks.map((b, i) => ({ value: String(i), label: `${b.label} (${b.pluginName})` })) }],
        confirmText: 'Next',
      });
      if (!pick) return;
      block = pluginBlocks[Number(pick.block)];
    }
    if (!block) return;
    let values: Record<string, string> = {};
    if (block.fields.length > 0) {
      const answer = await formDialog({
        title: block.label,
        message: block.description,
        fields: block.fields.map((f) => ({
          name: f.key,
          label: f.label,
          defaultValue: f.type === 'boolean' ? (f.default === 'true' ? 'true' : 'false') : f.default,
          required: f.required,
          options:
            f.type === 'select'
              ? (f.options ?? []).map((o) => ({ value: o, label: o }))
              : f.type === 'boolean'
                ? [{ value: 'false', label: 'No' }, { value: 'true', label: 'Yes' }]
                : undefined,
        })),
        confirmText: 'Insert',
      });
      if (!answer) return;
      values = answer;
    }
    // Its own paragraph: that is what the server expands into the plugin's (sanitised) HTML.
    editor
      .chain()
      .focus()
      .insertContent({ type: 'paragraph', content: [{ type: 'text', text: buildShortcode(block.shortcode, block.fields, values) }] })
      .run();
  };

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
    else if (id === 'form') void handleInsertForm();
    else if (id === 'embed') void handleInsertEmbed();
  }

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

  const handleInsertEmbed = async () => {
    const answer = await formDialog({
      title: 'Insert embed',
      message: 'Paste a YouTube, Vimeo, Google Maps or OpenStreetMap link. Visitors see a placeholder and the embed loads only after a click (Settings → Privacy can change this).',
      fields: [
        { name: 'url', label: 'Embed link', placeholder: 'https://www.youtube.com/watch?v=…', required: true },
        { name: 'title', label: 'Title (what it shows)', placeholder: 'Video: …' },
      ],
      confirmText: 'Insert',
    });
    const url = answer?.url?.trim();
    if (url) editor.chain().focus().insertContent({ type: 'embed', attrs: { url, title: answer?.title?.trim() ?? '' } }).run();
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

  askLinkRef.current = async () => {
    if (!editor) return;
    const href = await promptDialog({ title: 'Add a link', label: 'Link (URL or page path)', defaultValue: editor.getAttributes('link').href ?? 'https://', confirmText: 'Add link' });
    if (href?.trim()) editor.chain().focus().extendMarkRange('link').setLink({ href: href.trim() }).run();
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
      <div role="toolbar" aria-label="Text formatting" className="flex flex-wrap items-center gap-1 p-2 border-b border-slate-800 bg-slate-900">
        <button
          type="button"
          onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
          aria-pressed={editor.isActive('heading', { level: 1 })}
          className={btnClass(editor.isActive('heading', { level: 1 }))}
          title="Heading 1"
          aria-label="Heading 1"
        >
          <Heading1 className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
          aria-pressed={editor.isActive('heading', { level: 2 })}
          className={btnClass(editor.isActive('heading', { level: 2 }))}
          title="Heading 2"
          aria-label="Heading 2"
        >
          <Heading2 className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
          aria-pressed={editor.isActive('heading', { level: 3 })}
          className={btnClass(editor.isActive('heading', { level: 3 }))}
          title="Heading 3"
          aria-label="Heading 3"
        >
          <Heading3 className="w-4 h-4" />
        </button>

        <span className="w-px h-5 bg-slate-800 mx-1" />

        <button
          type="button"
          onClick={() => editor.chain().focus().toggleBold().run()}
          aria-pressed={editor.isActive('bold')}
          className={btnClass(editor.isActive('bold'))}
          title="Bold"
          aria-label="Bold"
        >
          <Bold className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => editor.chain().focus().toggleItalic().run()}
          aria-pressed={editor.isActive('italic')}
          className={btnClass(editor.isActive('italic'))}
          title="Italic"
          aria-label="Italic"
        >
          <Italic className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => editor.chain().focus().toggleBulletList().run()}
          aria-pressed={editor.isActive('bulletList')}
          className={btnClass(editor.isActive('bulletList'))}
          title="Bullet List"
          aria-label="Bullet list"
        >
          <List className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => editor.chain().focus().toggleOrderedList().run()}
          aria-pressed={editor.isActive('orderedList')}
          className={btnClass(editor.isActive('orderedList'))}
          title="Numbered list"
          aria-label="Numbered list"
        >
          <ListOrdered className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => askLinkRef.current()}
          aria-pressed={editor.isActive('link')}
          className={btnClass(editor.isActive('link'))}
          title="Link (Ctrl+K)"
          aria-label="Link"
        >
          <Link2 className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => editor.chain().focus().toggleBlockquote().run()}
          aria-pressed={editor.isActive('blockquote')}
          className={btnClass(editor.isActive('blockquote'))}
          title="Quote"
          aria-label="Quote"
        >
          <Quote className="w-4 h-4" />
        </button>

        <span className="w-px h-5 bg-slate-800 mx-1" />

        <button
          type="button"
          onClick={() => editor.chain().focus().undo().run()}
          disabled={!editor.can().undo()}
          className={`${btnClass(false)} disabled:opacity-40`}
          title="Undo (Ctrl+Z)"
          aria-label="Undo"
        >
          <Undo2 className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => editor.chain().focus().redo().run()}
          disabled={!editor.can().redo()}
          className={`${btnClass(false)} disabled:opacity-40`}
          title="Redo (Ctrl+Shift+Z)"
          aria-label="Redo"
        >
          <Redo2 className="w-4 h-4" />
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
          onClick={handleInsertTable}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs text-slate-300 hover:text-slate-50 hover:bg-slate-800"
          title="Insert Table (3 x 3 with header row)"
        >
          <TableIcon className="w-3.5 h-3.5" /> Table
        </button>
        {pluginBlocks.length > 0 && (
          <button
            type="button"
            onClick={() => void handleInsertPluginBlock()}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs text-slate-300 hover:text-slate-50 hover:bg-slate-800"
            title="Insert a block from an active plugin"
          >
            <Plug className="w-3.5 h-3.5" /> Plugin block
          </button>
        )}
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

    </div>
  );
}

