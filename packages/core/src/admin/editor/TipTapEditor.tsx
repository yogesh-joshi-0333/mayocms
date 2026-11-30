import { useState } from 'react';
import { useEditor, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import ImageExtension from '@tiptap/extension-image';
import Placeholder from '@tiptap/extension-placeholder';
import {
  Bold,
  Heading1,
  Heading2,
  Heading3,
  Image as ImageIcon,
  Italic,
  LayoutTemplate,
  List,
  MessageSquareWarning,
  Quote,
  Images,
  ClipboardList,
} from 'lucide-react';
import { CalloutBlock, FormEmbedBlock, GalleryBlock, HeroBlock } from './custom-blocks';
import { MediaLibraryModal } from '../components/MediaLibraryModal';
import type { MediaAsset, SiteBrandingSettings } from '../types';

interface TipTapEditorProps {
  initialBlocks: Array<Record<string, unknown>>;
  settings: SiteBrandingSettings;
  onChange: (blocks: Array<Record<string, unknown>>) => void;
}

export function TipTapEditor({ initialBlocks, settings, onChange }: TipTapEditorProps) {
  const [mediaModalMode, setMediaModalMode] = useState<'image' | 'gallery' | null>(null);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
      }),
      ImageExtension.configure({
        HTMLAttributes: { class: 'rounded max-w-full my-3' },
      }),
      Placeholder.configure({
        placeholder: 'Start writing your story or insert a custom block...',
      }),
      HeroBlock,
      CalloutBlock,
      GalleryBlock,
      FormEmbedBlock,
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
    },
    onUpdate: ({ editor: instance }) => {
      const json = instance.getJSON();
      const nodes = Array.isArray(json.content)
        ? (json.content as Array<Record<string, unknown>>)
        : [];
      onChange(nodes);
    },
  });

  if (!editor) {
    return null;
  }

  const handleInsertHero = () => {
    const title = window.prompt('Hero Headline:', 'Build Faster with Zero JS');
    if (!title) return;
    const subtitle = window.prompt('Hero Subtitle:', 'Modern publishing powered by Astro + Express.') ?? '';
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
          onClick={handleInsertHero}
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
          onClick={() => {
            const formSlug = window.prompt('Enter Form Slug (e.g. contact-us):');
            if (formSlug?.trim()) {
              editor
                .chain()
                .focus()
                .insertContent({ type: 'form', attrs: { formSlug: formSlug.trim() } })
                .run();
            }
          }}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs text-slate-300 hover:text-slate-50 hover:bg-slate-800"
          title="Embed Form Block"
        >
          <ClipboardList className="w-3.5 h-3.5" /> Form
        </button>
      </div>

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
