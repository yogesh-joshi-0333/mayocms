import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { formDialog, promptDialog } from '../components/Dialog';
import { getSchema, useEditor, useEditorState, EditorContent, type Editor } from '@tiptap/react';
import { NodeSelection, Selection } from '@tiptap/pm/state';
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
  ListTree,
  Plug,
  Plus,
  Search,
} from 'lucide-react';
import { blockOutline, findHeadingSkips, insertedImageAlt, slashMatches, type InserterItem } from './editor-a11y';
import { InserterPanel, ListViewPanel } from './EditorPanels';
import { countEditorText, countInBlocks, replaceInBlocks } from './editor-text-tools';
import { blockForm, blockToEdit } from './block-edit';
import { handOnClipboard, pastedPictures, stepPastSelectedBlock, wordListsToHtml } from './editor-paste';
import { buildShortcode, type PluginBlockItem } from './plugin-blocks';
import {
  AudioBlock,
  BeforeAfterBlock,
  ButtonBlock,
  CalloutBlock,
  DetailsBlock,
  ColumnsBlock,
  DesignBlock,
  EmbedBlock,
  FootnoteBlock,
  FormEmbedBlock,
  GalleryBlock,
  HeroBlock,
  TocBlock,
  UnknownBlock,
  VideoBlock,
  keepOnCopy,
} from './custom-blocks';
import { canLoadBlock, protectBlocks, restoreBlocks } from './unknown-blocks';
import { MediaLibraryModal } from '../components/MediaLibraryModal';
import { typedLink } from '../../shared/typed-link';
import type { MediaAsset, SiteBrandingSettings } from '../types';

interface TipTapEditorProps {
  initialBlocks: Array<Record<string, unknown>>;
  settings: SiteBrandingSettings;
  onChange: (blocks: Array<Record<string, unknown>>) => void;
}

/** Lets the surrounding screen jump to a block (for example from the missing-description list). */
export interface TipTapEditorHandle {
  jumpToBlock: (index: number) => void;
}

// An image can be marked decorative: it then renders alt="" and needs no description.
const ImageBlock = ImageExtension.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      decorative: {
        default: false,
        parseHTML: (el) => el.hasAttribute('data-decorative'),
        renderHTML: ({ decorative }) => (decorative === true ? { 'data-decorative': '' } : {}),
      },
    };
  },
});

export const TipTapEditor = forwardRef<TipTapEditorHandle, TipTapEditorProps>(function TipTapEditor(
  { initialBlocks, settings, onChange },
  ref,
) {
  const [mediaModalMode, setMediaModalMode] = useState<'image' | 'gallery' | null>(null);
  /** What is typed after the "/" that opened the block menu; null while it is closed. */
  const [slashQuery, setSlashQuery] = useState<string | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const [inserterOpen, setInserterOpen] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [findText, setFindText] = useState('');
  const [replaceText, setReplaceText] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const [fileNote, setFileNote] = useState<{ text: string; failed: boolean } | null>(null);
  const [docBlocks, setDocBlocks] = useState<Array<Record<string, unknown>>>(initialBlocks);
  const editorRef = useRef<Editor | null>(null);
  const announce = (message: string) => setAnnouncement(message);
  const tableToolsRef = useRef<HTMLDivElement>(null);
  const askLinkRef = useRef<() => void>(() => {});
  const editBlockRef = useRef<() => void>(() => {});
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
    { id: 'heading', label: 'Heading', category: 'Text', keywords: 'title h2 subtitle' },
    { id: 'list', label: 'Bullet List', category: 'Text', keywords: 'bullets points' },
    { id: 'quote', label: 'Quote', category: 'Text', keywords: 'blockquote citation' },
    { id: 'image', label: 'Image', category: 'Media', keywords: 'photo picture upload' },
    { id: 'gallery', label: 'Gallery', category: 'Media', keywords: 'photos pictures grid album' },
    { id: 'hero', label: 'Hero', category: 'Layout', keywords: 'banner headline cover' },
    { id: 'columns', label: 'Columns (2 or 3)', category: 'Layout', keywords: 'grid side by side' },
    { id: 'button', label: 'Button', category: 'Layout', keywords: 'link call to action cta' },
    { id: 'callout', label: 'Callout', category: 'Layout', keywords: 'note warning box' },
    { id: 'table', label: 'Table', category: 'Layout', keywords: 'rows columns grid data' },
    { id: 'embed', label: 'Embed (video / map)', category: 'Interactive', keywords: 'video map youtube vimeo' },
    { id: 'form', label: 'Form', category: 'Interactive', keywords: 'contact signup fields' },
    { id: 'footnote', label: 'Footnote', category: 'Text', keywords: 'note reference citation endnote' },
    { id: 'code', label: 'Code block', category: 'Text', keywords: 'code snippet programming syntax' },
  ] as const;
  const slashFound = slashQuery === null ? [] : slashMatches(slashItems, slashQuery);
  const slashOpen = slashFound.length > 0;
  const inserterItems: InserterItem[] = [
    ...slashItems,
    { id: 'save-pattern', label: 'Save this post as a pattern', category: 'Layout', keywords: 'reusable template save blocks' },
    ...(pluginBlocks.length > 0
      ? [{ id: 'plugin', label: 'Plugin block', category: 'Interactive', keywords: 'extension add-on' }]
      : []),
  ];

  const extensions = useMemo(
    () => [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
      }),
      ImageBlock.configure({
        HTMLAttributes: { class: 'rounded max-w-full my-3' },
      }),
      Placeholder.configure({
        placeholder: 'Type "/" for blocks or start writing...',
      }),
      ...[HeroBlock, CalloutBlock, GalleryBlock, FormEmbedBlock, EmbedBlock, TocBlock, DetailsBlock, BeforeAfterBlock,
        VideoBlock, AudioBlock, FootnoteBlock, ColumnsBlock, ButtonBlock, DesignBlock, UnknownBlock].map(keepOnCopy),
      TableKit.configure({ table: { resizable: false } }),
    ],
    []
  );
  // One block the schema cannot load would blank the whole document, so such blocks are wrapped first.
  const [startBlocks] = useState(() => {
    const schema = getSchema(extensions);
    return protectBlocks(initialBlocks, (b) => canLoadBlock(schema, b));
  });

  /** Uploads pasted or dropped pictures to the media library and puts each at the cursor. */
  const addPictures = async (files: File[]) => {
    const pictures = files.filter((f) => f.type.startsWith('image/'));
    const problems = files.filter((f) => !pictures.includes(f)).map((f) => `${f.name}: only pictures can be dropped here. Add other files in the media library.`);
    for (const [i, file] of pictures.entries()) {
      setFileNote({ text: pictures.length > 1 ? `Uploading picture ${i + 1} of ${pictures.length}…` : 'Uploading the picture…', failed: false });
      try {
        const body = new FormData();
        body.append('file', file);
        const res = await fetch('/api/v1/media/upload', { method: 'POST', body });
        const json = (await res.json().catch(() => null)) as { data?: MediaAsset; error?: { message?: string } } | null;
        if (!res.ok || !json?.data) {
          problems.push(`${file.name}: ${json?.error?.message ?? 'the picture could not be uploaded.'}`);
          continue;
        }
        const instance = editorRef.current;
        if (!instance || instance.isDestroyed) return;
        const { alt, decorative } = insertedImageAlt(json.data);
        instance
          .chain()
          .insertContentAt(instance.state.selection.to, { type: 'image', attrs: { src: json.data.variants.large ?? json.data.url, alt, decorative } })
          .run();
        announce('Image inserted with no description. You will be reminded before publishing.');
      } catch {
        problems.push(`${file.name}: could not reach the site. Check your connection and try again.`);
      }
    }
    setFileNote(problems.length > 0 ? { text: problems.join(' '), failed: true } : null);
  };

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
      transformPastedHTML: wordListsToHtml,
      handleTextInput: (view) => {
        stepPastSelectedBlock(view);
        return false;
      },
      handlePaste: (view, event) => {
        stepPastSelectedBlock(view);
        const pictures = pastedPictures(event.clipboardData);
        if (pictures.length === 0) return false;
        void addPictures(pictures);
        return true;
      },
      handleDrop: (view, event) => {
        const files = Array.from(event.dataTransfer?.files ?? []);
        if (files.length === 0) return false;
        // Without this the browser opens the dropped file and leaves the page.
        event.preventDefault();
        const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
        if (at) {
          // After the paragraph under the pointer, never in the middle of a word.
          const spot = view.state.doc.resolve(at.pos);
          view.dispatch(view.state.tr.setSelection(Selection.near(view.state.doc.resolve(spot.depth > 0 ? spot.end() : at.pos), -1)));
        }
        void addPictures(files);
        return true;
      },
      handleDoubleClickOn: (view, _pos, node, nodePos, _event, direct) => {
        if (!direct || !node.isAtom || !blockForm(node.type.name, node.attrs)) return false;
        view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, nodePos)));
        editBlockRef.current();
        return true;
      },
      handleKeyDown: (view, event) => {
        if (event.key === 'F2' && blockToEdit(view.state)) {
          event.preventDefault();
          editBlockRef.current();
          return true;
        }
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
          setSlashIndex((i) => (i + 1) % slashFound.length);
          return true;
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault();
          setSlashIndex((i) => (i - 1 + slashFound.length) % slashFound.length);
          return true;
        }
        if (event.key === 'Escape') {
          event.preventDefault();
          setSlashQuery(null);
          return true;
        }
        if (event.key === 'Enter') {
          event.preventDefault();
          const chosen = slashFound[slashIndex];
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
      const typed = $from.parent.type.name === 'paragraph' ? /^\/([\p{L}\d]*)$/u.exec(textBefore)?.[1] : undefined;
      setSlashQuery(typed ?? null);
      setSlashIndex(0);

      const json = instance.getJSON();
      const nodes = Array.isArray(json.content)
        ? (json.content as Array<Record<string, unknown>>)
        : [];
      const restored = restoreBlocks(nodes);
      setDocBlocks(restored);
      onChange(restored);
    },
  });

  // Re-render when the cursor enters or leaves a table, so the table tools show only there.
  const inTable = useEditorState({ editor, selector: ({ editor: e }) => e?.isActive('table') ?? false });
  editorRef.current = editor;
  useEffect(() => (editor ? handOnClipboard(editor.view) : undefined), [editor]);
  const editTarget = useEditorState({ editor, selector: ({ editor: e }) => (e ? blockToEdit(e.state) : null) });

  const topLevelPositions = (instance: Editor) => {
    const positions: Array<{ offset: number; size: number }> = [];
    instance.state.doc.forEach((node, offset) => positions.push({ offset, size: node.nodeSize }));
    return positions;
  };

  const jumpToBlock = (index: number) => {
    const instance = editorRef.current;
    if (!instance) return;
    const positions = topLevelPositions(instance);
    const target = positions[index];
    if (!target) return;
    const pos = Math.min(target.offset + 1, instance.state.doc.content.size);
    const tr = instance.state.tr.setSelection(Selection.near(instance.state.doc.resolve(pos)));
    instance.view.dispatch(tr);
    instance.commands.focus();
    const dom = instance.view.domAtPos(target.offset).node;
    const element = dom instanceof HTMLElement ? dom : dom.parentElement;
    element?.scrollIntoView({ block: 'center' });
    announce(`Block ${index + 1} of ${positions.length}.`);
  };

  useImperativeHandle(ref, () => ({ jumpToBlock }));

  /** Moves a top-level block (List View drag and Move up/down share this). */
  const moveTopLevelBlock = (from: number, to: number) => {
    const instance = editorRef.current;
    if (!instance || from === to) return;
    const positions = topLevelPositions(instance);
    if (!positions[from] || !positions[to]) return;
    const node = instance.state.doc.child(from);
    const tr = instance.state.tr;
    tr.delete(positions[from].offset, positions[from].offset + node.nodeSize);
    const insertPos =
      to > from
        ? positions[to].offset + positions[to].size - node.nodeSize
        : positions[to].offset;
    tr.insert(insertPos, node);
    tr.setSelection(Selection.near(tr.doc.resolve(Math.min(insertPos + 1, tr.doc.content.size))));
    instance.view.dispatch(tr);
    announce(`Block moved to position ${to + 1} of ${positions.length}.`);
  };

  if (!editor) {
    return null;
  }

  const textCounts = countEditorText(docBlocks);
  const findMatches = findText ? countInBlocks(docBlocks, findText, { caseSensitive }) : 0;
  const applyReplaceAll = () => {
    const result = replaceInBlocks(docBlocks, findText, replaceText, { caseSensitive });
    if (result.count === 0) {
      announce(`No matches for "${findText}".`);
      return;
    }
    const schema = getSchema(extensions);
    const content = protectBlocks(result.blocks, (b) => canLoadBlock(schema, b));
    editor.chain().setContent({ type: 'doc', content: content.length > 0 ? content : [{ type: 'paragraph', content: [] }] }, { emitUpdate: true }).run();
    announce(`Replaced ${result.count} ${result.count === 1 ? 'match' : 'matches'}.`);
  };

  /** Every insert starts here: a new block comes after the selected one, never in its place. */
  const insertChain = () => {
    stepPastSelectedBlock(editor.view);
    return editor.chain().focus();
  };

  const handleInsertTable = () => {
    insertChain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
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
    insertChain().insertContent({ type: 'paragraph', content: [{ type: 'text', text: buildShortcode(block.shortcode, block.fields, values) }] })
      .run();
  };

  /** Inserting asks for the same fields that Edit shows later. */
  const insertWithForm = async (type: string, attrs: Record<string, unknown>) => {
    const form = blockForm(type, attrs);
    const answer = form && (await formDialog({ title: `Insert ${form.name}`, message: form.message, fields: form.fields, confirmText: 'Insert' }));
    if (answer) insertChain().insertContent({ type, attrs: { ...attrs, ...form.attrs(answer) } }).run();
  };
  const handleInsertColumns = () => insertWithForm('columns', { columns: 2, items: [] });
  const handleInsertButton = () => insertWithForm('button', { label: '', url: '', style: 'primary' });
  const handleInsertHero = () => insertWithForm('hero', { title: '', subtitle: '', ctaLabel: '', ctaUrl: '' });

  editBlockRef.current = async () => {
    const target = blockToEdit(editor.state);
    const before = target && editor.state.doc.nodeAt(target.pos);
    const form = before && blockForm(target.type, before.attrs);
    if (!form) return;
    const answer = await formDialog({ title: `Edit ${form.name}`, message: form.message, fields: form.fields, confirmText: 'Save' });
    const node = editor.state.doc.nodeAt(target.pos);
    // A picture upload that ended meanwhile may have moved the block.
    if (!answer || node?.type !== before.type) return;
    const attrs = { ...node.attrs, ...form.attrs(answer) };
    const chain = editor.chain().command(({ tr }) => Boolean(tr.setNodeMarkup(target.pos, undefined, attrs)));
    (target.selected ? chain.setNodeSelection(target.pos) : chain).focus().run();
    announce(`Changed the ${form.name}.`);
  };

  function runSlashCommand(id: (typeof slashItems)[number]['id']) {
    if (!editor) return;
    const { from } = editor.state.selection;
    editor.chain().focus().deleteRange({ from: Math.max(1, from - 1 - (slashQuery?.length ?? 0)), to: from }).run();
    setSlashQuery(null);
    runInsert(id);
  }

  /** Inserts a block by id; shared by the slash menu and the inserter panel. */
  function runInsert(id: string) {
    if (!editor) return;
    const item = inserterItems.find((i) => i.id === id);
    if (item) announce(`${item.label} block: choose where it goes, then keep writing.`);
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
    else if (id === 'toc') insertChain().insertContent({ type: 'toc', attrs: { title: 'Contents', maxLevel: 3 } }).run();
    else if (id === 'details') void handleInsertDetails();
    else if (id === 'beforeAfter') void handleInsertBeforeAfter();
    else if (id === 'video') void handleInsertMediaFile('video');
    else if (id === 'audio') void handleInsertMediaFile('audio');
    else if (id === 'pattern') void handleInsertPattern();
    else if (id === 'save-pattern') void handleSavePattern();
    else if (id === 'plugin') void handleInsertPluginBlock();
    else if (id === 'footnote') void handleInsertFootnote();
    else if (id === 'code') void handleInsertCode();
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
    if (formSlug) insertChain().insertContent({ type: 'form', attrs: { formSlug } }).run();
  };

  const handleInsertEmbed = async () => {
    const answer = await formDialog({
      title: 'Insert embed',
      message: 'Paste a YouTube, Vimeo, Spotify, Google Maps or OpenStreetMap link. Visitors see a placeholder and the embed loads only after a click (Settings → Privacy can change this).',
      fields: [
        { name: 'url', label: 'Embed link', placeholder: 'https://www.youtube.com/watch?v=…', required: true },
        { name: 'title', label: 'Title (what it shows)', placeholder: 'Video: …' },
      ],
      confirmText: 'Insert',
    });
    const url = answer?.url?.trim();
    if (!url) return;
    let title = answer?.title?.trim() ?? '';
    if (!title) {
      // Ask the provider for its title (allow-listed lookup); a failure just leaves it blank.
      try {
        const res = await fetch(`/api/v1/embed?url=${encodeURIComponent(url)}`);
        const json = (await res.json()) as { data?: { title?: string | null } };
        if (res.ok && json.data?.title) title = json.data.title;
      } catch {
        // keep the blank title
      }
    }
    insertChain().insertContent({ type: 'embed', attrs: { url, title } }).run();
  };

  const handleInsertDetails = async () => {
    const answer = await formDialog({
      title: 'Insert details',
      message: 'Visitors see the summary line and open it to read what is inside. No script is needed.',
      fields: [{ name: 'summary', label: 'Summary line', defaultValue: 'Show more', required: true }],
      confirmText: 'Insert',
    });
    const summary = answer?.summary?.trim();
    if (!summary) return;
    insertChain().insertContent({
        type: 'details',
        attrs: { summary, open: false },
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Write the hidden part here.' }] }],
      })
      .run();
  };

  const handleInsertBeforeAfter = async () => {
    const answer = await formDialog({
      title: 'Insert before / after pictures',
      message: 'Paste each picture address (from Media, copy the file address), or an https address.',
      fields: [
        { name: 'beforeUrl', label: 'Before picture address', placeholder: '/uploads/…', required: true },
        { name: 'afterUrl', label: 'After picture address', placeholder: '/uploads/…', required: true },
        { name: 'beforeLabel', label: 'Before label', defaultValue: 'Before' },
        { name: 'afterLabel', label: 'After label', defaultValue: 'After' },
        { name: 'alt', label: 'Description (alt text)', placeholder: 'e.g. The kitchen' },
      ],
      confirmText: 'Insert',
    });
    if (!answer?.beforeUrl?.trim() || !answer?.afterUrl?.trim()) return;
    insertChain().insertContent({
        type: 'beforeAfter',
        attrs: {
          beforeUrl: answer.beforeUrl.trim(),
          afterUrl: answer.afterUrl.trim(),
          beforeLabel: answer.beforeLabel?.trim() || 'Before',
          afterLabel: answer.afterLabel?.trim() || 'After',
          alt: answer.alt?.trim() ?? '',
        },
      })
      .run();
  };

  const handleInsertMediaFile = async (kind: 'video' | 'audio') => {
    const answer = await formDialog({
      title: kind === 'video' ? 'Insert video file' : 'Insert audio file',
      message: 'Paste the file address (from Media, copy the file address), or an https address. It loads only when a visitor presses play.',
      fields: [
        { name: 'src', label: 'File address', placeholder: kind === 'video' ? '/uploads/clip.mp4' : '/uploads/song.mp3', required: true },
        { name: 'title', label: 'Title', placeholder: kind === 'video' ? 'Video: …' : 'Audio: …' },
        ...(kind === 'video' ? [{ name: 'poster', label: 'Poster picture address (optional)', placeholder: '/uploads/poster.jpg' }] : []),
      ],
      confirmText: 'Insert',
    });
    const src = answer?.src?.trim();
    if (!src) return;
    insertChain().insertContent({
        type: kind,
        attrs: { src, title: answer?.title?.trim() ?? '', ...(kind === 'video' ? { poster: answer?.poster?.trim() ?? '' } : {}) },
      })
      .run();
  };

  /** Insert a saved reusable pattern (task 69): its blocks are copied in, then edited freely. */
  const handleInsertPattern = async () => {
    let items: Array<{ id: string; name: string; blocks: Array<Record<string, unknown>> }> = [];
    try {
      const res = await fetch('/api/v1/editor-patterns');
      const json = (await res.json()) as { data?: { items?: typeof items } };
      if (res.ok && Array.isArray(json.data?.items)) items = json.data.items;
    } catch {
      // fall through to the empty message
    }
    if (items.length === 0) {
      announce('No patterns saved yet. Use "Save this post as a pattern" in the inserter first.');
      return;
    }
    const answer = await formDialog({
      title: 'Insert reusable pattern',
      fields: [{ name: 'pattern', label: 'Pattern', options: items.map((p, i) => ({ value: String(i), label: p.name })) }],
      confirmText: 'Insert',
    });
    const chosen = answer ? items[Number(answer.pattern)] : undefined;
    if (!chosen) return;
    insertChain().insertContent(chosen.blocks as never).run();
    announce(`Pattern "${chosen.name}" inserted.`);
  };

  const handleSavePattern = async () => {
    const answer = await formDialog({
      title: 'Save this post as a pattern',
      message: 'The whole post is saved as reusable blocks you can insert into other posts. The post itself is not changed.',
      fields: [{ name: 'name', label: 'Pattern name', placeholder: 'e.g. Standard intro', required: true }],
      confirmText: 'Save pattern',
    });
    const name = answer?.name?.trim();
    if (!name) return;
    try {
      const res = await fetch('/api/v1/editor-patterns', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name, blocks: docBlocks }),
      });
      const json = (await res.json().catch(() => null)) as { success?: boolean; error?: { message?: string } } | null;
      announce(res.ok && json?.success ? `Pattern "${name}" saved.` : (json?.error?.message ?? 'The pattern could not be saved.'));
    } catch {
      announce('The pattern could not be saved. Check the connection and retry.');
    }
  };

  const handleInsertFootnote = async () => {
    const answer = await formDialog({
      title: 'Insert footnote',
      message: 'The note appears in a numbered list at the end of the post, linked both ways.',
      fields: [{ name: 'note', label: 'Footnote text', placeholder: 'Source, explanation…', required: true }],
      confirmText: 'Insert',
    });
    const note = answer?.note?.trim().slice(0, 2000);
    if (note) insertChain().insertContent({ type: 'footnote', attrs: { note } }).run();
  };

  const handleInsertCode = async () => {
    const languages = ['javascript', 'typescript', 'python', 'php', 'html', 'css', 'json', 'bash', 'sql', 'go', 'rust', 'java', 'c', 'cpp', 'csharp', 'ruby', 'yaml', 'markdown'];
    const answer = await formDialog({
      title: 'Insert code block',
      fields: [{ name: 'language', label: 'Language (colours on the site)', options: [{ value: '', label: 'Plain text' }, ...languages.map((l) => ({ value: l, label: l }))] }],
      confirmText: 'Insert',
    });
    if (!answer) return;
    const language = answer.language?.trim() || null;
    insertChain().insertContent({ type: 'codeBlock', attrs: { language }, content: [{ type: 'text', text: 'code' }] }).run();
  };

  const handleInsertCallout = () => {
    insertChain().insertContent({
        type: 'callout',
        attrs: { variant: 'info', title: 'Note' },
        content: [{ type: 'text', text: 'Important callout message...' }],
      })
      .run();
  };

  const handleMediaSelect = async (asset: MediaAsset) => {
    const src = asset.variants.large ?? asset.url;
    const mode = mediaModalMode;
    setMediaModalMode(null);
    // The file name is never a description. The author describes the image or marks it
    // decorative; an image already marked decorative in the library skips the question.
    const start = insertedImageAlt(asset);
    let alt = start.alt;
    let decorative = start.decorative;
    if (start.needsChoice) {
      const answer = await formDialog({
        title: 'Describe this image',
        message:
          'A short description helps people using a screen reader. If the image is only there to look nice, mark it decorative instead.',
        fields: [
          {
            name: 'choice',
            label: 'This image is',
            options: [
              { value: 'describe', label: 'Described below' },
              { value: 'decorative', label: 'Decorative (no description needed)' },
            ],
          },
          {
            name: 'alt',
            label: 'Description (alt text)',
            defaultValue: start.alt,
            placeholder: 'e.g. A red door with a brass handle',
          },
        ],
        confirmText: 'Insert image',
      });
      if (!answer) return;
      decorative = answer.choice === 'decorative';
      alt = decorative ? '' : (answer.alt ?? '').trim();
    }
    const { selection } = editor.state;
    if (mode === 'gallery' && selection instanceof NodeSelection && selection.node.type.name === 'gallery') {
      const images = [...((selection.node.attrs.images as unknown[] | null) ?? []), { url: src, alt, decorative }];
      editor.chain().updateAttributes('gallery', { images }).setNodeSelection(selection.from).focus().run();
      announce(`Picture added. The gallery has ${images.length}.`);
    } else if (mode === 'gallery') {
      insertChain().insertContent({ type: 'gallery', attrs: { images: [{ url: src, alt, decorative }] } })
        .run();
      announce(decorative ? 'Gallery inserted with a decorative image.' : 'Gallery inserted.');
    } else {
      insertChain().setImage({ src, alt, decorative } as { src: string; alt: string })
        .run();
      announce(
        decorative
          ? 'Decorative image inserted.'
          : alt
            ? 'Image inserted with its description.'
            : 'Image inserted with no description. You will be reminded before publishing.',
      );
    }
  };

  askLinkRef.current = async () => {
    if (!editor) return;
    const current = editor.getAttributes('link').href as string | undefined;
    const answer = await promptDialog({
      title: current ? 'Change the link' : 'Add a link',
      message: current ? 'Empty the box to remove the link.' : undefined,
      label: 'Link (address or page path)',
      defaultValue: current ?? 'https://',
      confirmText: current ? 'Save' : 'Add link',
    });
    if (answer === null) return;
    const href = typedLink(answer);
    if (current) {
      const chain = editor.chain().focus().extendMarkRange('link');
      (href ? chain.setLink({ href }) : chain.unsetLink()).run();
    } else if (href && editor.state.selection.empty) {
      // Nothing selected: the address itself becomes the text.
      editor.chain().focus().insertContent({ type: 'text', text: answer.trim(), marks: [{ type: 'link', attrs: { href } }] }).run();
    } else if (href) {
      editor.chain().focus().setLink({ href }).run();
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

        <span className="w-px h-5 bg-slate-800 mx-1" />

        <button
          type="button"
          onClick={() => setInserterOpen((open) => !open)}
          aria-expanded={inserterOpen}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs text-slate-300 hover:text-slate-50 hover:bg-slate-800"
          title="Browse all blocks by category"
        >
          <Plus className="w-3.5 h-3.5" aria-hidden="true" /> Add block
        </button>
        <button
          type="button"
          onClick={() => setListOpen((open) => !open)}
          aria-expanded={listOpen}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs text-slate-300 hover:text-slate-50 hover:bg-slate-800"
          title="See every block in order and move them"
        >
          <ListTree className="w-3.5 h-3.5" aria-hidden="true" /> List view
        </button>
        <button
          type="button"
          onClick={() => setFindOpen((open) => !open)}
          aria-expanded={findOpen}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs text-slate-300 hover:text-slate-50 hover:bg-slate-800"
          title="Find and replace words in this post"
        >
          <Search className="w-3.5 h-3.5" aria-hidden="true" /> Find &amp; replace
        </button>
      </div>

      {inserterOpen && (
        <InserterPanel
          items={inserterItems}
          onClose={() => setInserterOpen(false)}
          onPick={(id) => {
            setInserterOpen(false);
            runInsert(id);
          }}
        />
      )}
      {listOpen && (
        <ListViewPanel outline={blockOutline(docBlocks)} onJump={jumpToBlock} onMove={moveTopLevelBlock} />
      )}
      {findOpen && (
        <div className="flex flex-wrap items-end gap-2 border-b border-slate-800 bg-slate-900 px-3 py-2" role="search" aria-label="Find and replace">
          <label className="flex flex-col gap-1 text-xs text-slate-300">
            Find
            <input
              value={findText}
              onChange={(e) => setFindText(e.target.value)}
              className="rounded bg-slate-800 px-2 py-1 text-slate-100"
              placeholder="Word or phrase"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-slate-300">
            Replace with
            <input
              value={replaceText}
              onChange={(e) => setReplaceText(e.target.value)}
              className="rounded bg-slate-800 px-2 py-1 text-slate-100"
              placeholder="New word or phrase"
            />
          </label>
          <label className="flex items-center gap-1 text-xs text-slate-300">
            <input type="checkbox" checked={caseSensitive} onChange={(e) => setCaseSensitive(e.target.checked)} />
            Match case
          </label>
          <button
            type="button"
            onClick={applyReplaceAll}
            disabled={!findText || findMatches === 0}
            className="rounded bg-slate-800 px-3 py-1 text-xs font-medium text-slate-100 hover:bg-slate-700 disabled:opacity-40"
          >
            Replace all
          </button>
          <span className="text-xs text-slate-400" aria-live="polite">
            {findText ? `${findMatches} ${findMatches === 1 ? 'match' : 'matches'}` : 'Type a word to find it.'}
          </span>
        </div>
      )}
      {findHeadingSkips(docBlocks).map((skip) => (
        <div
          key={skip.blockIndex}
          role="status"
          className="flex flex-wrap items-center gap-2 border-b border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200"
        >
          <span>{skip.message}</span>
          <button type="button" onClick={() => jumpToBlock(skip.blockIndex)} className="underline font-medium">
            Go to that heading
          </button>
        </div>
      ))}
      {/* Block operations are announced to screen readers without moving focus. */}
      <p aria-live="polite" role="status" className="sr-only">
        {announcement}
      </p>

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

      {editTarget && !editTarget.selected && (
        <div role="toolbar" aria-label={`${editTarget.type === 'details' ? 'Details' : 'Callout'} tools`} className="flex items-center gap-1 px-2 py-1.5 border-b border-slate-800 bg-slate-900">
          <button type="button" onClick={() => editBlockRef.current()} className="px-2 py-1 rounded-md text-xs text-slate-300 hover:text-slate-50 hover:bg-slate-800">
            {editTarget.type === 'details' ? 'Change the summary line' : 'Change the callout'}
          </button>
        </div>
      )}

      {/* Bubble Menu for Selected Text */}
      <BubbleMenu
        editor={editor}
        pluginKey="textBubble"
        shouldShow={({ state, from, to }) => !(state.selection instanceof NodeSelection) && state.doc.textBetween(from, to).length > 0}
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

      {/* The selected block: change it or take it out. */}
      <BubbleMenu
        editor={editor}
        pluginKey="blockBubble"
        shouldShow={({ state }) => blockToEdit(state)?.selected === true}
        className="flex items-center gap-1 p-1 rounded-lg bg-slate-900 border border-slate-700 shadow-lg"
      >
        <button type="button" onClick={() => editBlockRef.current()} title="Edit (F2 or double-click)" className="px-2.5 py-1.5 rounded text-xs font-medium text-slate-200 hover:bg-slate-800">
          Edit
        </button>
        {editTarget?.type === 'gallery' && (
          <button type="button" onClick={() => setMediaModalMode('gallery')} className="px-2.5 py-1.5 rounded text-xs font-medium text-slate-200 hover:bg-slate-800">
            Add picture
          </button>
        )}
        <button type="button" onClick={() => editor.chain().focus().deleteSelection().run()} className="px-2.5 py-1.5 rounded text-xs font-medium text-red-300 hover:bg-slate-800">
          Remove
        </button>
      </BubbleMenu>

      {/* Slash Menu */}
      {slashOpen && (
        <div
          role="listbox"
          aria-label="Insert block"
          className="mx-4 mt-2 max-w-xs rounded-xl bg-slate-900 border border-slate-700 shadow-xl p-1.5 space-y-0.5"
        >
          {slashFound.map((item, idx) => (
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

      {fileNote && (
        <p
          role={fileNote.failed ? 'alert' : 'status'}
          className={`mx-4 mt-3 flex items-start gap-3 rounded-lg border px-3 py-2 text-xs ${fileNote.failed ? 'border-red-500/30 bg-red-500/10 text-red-300' : 'border-slate-700 bg-slate-900 text-slate-200'}`}
        >
          <span className="flex-1">{fileNote.text}</span>
          {fileNote.failed && (
            <button type="button" onClick={() => setFileNote(null)} className="underline font-medium">
              Close
            </button>
          )}
        </p>
      )}
      {/* Editor Surface */}
      <EditorContent editor={editor} />
      <p className="border-t border-slate-800 px-4 py-1.5 text-xs text-slate-400">
        {textCounts.words} {textCounts.words === 1 ? 'word' : 'words'} · {textCounts.characters} characters
        {textCounts.readingMinutes > 0 ? ` · ${textCounts.readingMinutes} min read` : ''}
      </p>

      <MediaLibraryModal
        open={mediaModalMode !== null}
        settings={settings}
        onClose={() => setMediaModalMode(null)}
        onSelect={(asset) => void handleMediaSelect(asset)}
      />
    </div>
  );
});

