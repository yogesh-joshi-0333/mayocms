/**
 * A small editor for text with formatting that is stored as HTML (a model's "Text with formatting" field).
 * HTML with something the editor cannot keep (a contents list, a footnote) opens as HTML, so nothing is lost by opening it.
 */
import { useRef, useState } from 'react';
import { EditorContent, useEditor, useEditorState } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { TableKit } from '@tiptap/extension-table';
import { Bold, Code2, Heading2, Heading3, Italic, Link2, List, ListOrdered, Quote, Redo2, Undo2, type LucideIcon } from 'lucide-react';
import { typedLink } from '../../shared/typed-link';
import { promptDialog } from './Dialog';

const KEPT = new Set('a b blockquote br code em h2 h3 hr i li ol p pre s strong table tbody td th thead tr u ul'.split(' '));

/** Whether the small editor keeps everything in this HTML. */
export function editorKeeps(html: string): boolean {
  return [...html.matchAll(/<\/?([a-z][a-z0-9-]*)/gi)].every((m) => KEPT.has(m[1]!.toLowerCase()));
}

interface Props {
  id: string;
  labelId: string;
  value: string;
  onChange: (html: string) => void;
  invalid?: boolean;
  describedBy?: string;
  className: string;
}

export function RichTextInput({ id, labelId, value, onChange, invalid, describedBy, className }: Props) {
  const [asHtml, setAsHtml] = useState(() => !editorKeeps(value));
  const change = useRef(onChange);
  change.current = onChange;
  const editor = useEditor({
    extensions: [StarterKit.configure({ heading: { levels: [2, 3] }, link: { openOnClick: false } }), TableKit.configure({ table: { resizable: false } })],
    content: asHtml ? '' : value,
    onUpdate: ({ editor: e }) => change.current(e.isEmpty ? '' : e.getHTML().replace(/(?:<p><\/p>)+$/, '')), // the editor keeps an empty last line
    editorProps: {
      attributes: { id, role: 'textbox', 'aria-multiline': 'true', 'aria-labelledby': labelId, class: 'prose prose-invert max-w-none min-h-32 p-3 focus:outline-none text-slate-100 text-sm leading-relaxed' },
    },
  });
  // The buttons show what the cursor stands in.
  useEditorState({ editor, selector: ({ transactionNumber }) => transactionNumber });
  if (!editor) return null;

  const askLink = async () => {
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
    if (!href) {
      if (current) editor.chain().focus().extendMarkRange('link').unsetLink().run();
    } else if (!current && editor.state.selection.empty) {
      editor.chain().focus().insertContent({ type: 'text', text: answer.trim(), marks: [{ type: 'link', attrs: { href } }] }).run();
    } else editor.chain().focus().extendMarkRange('link').setLink({ href }).run();
  };

  const tools: Array<[string, LucideIcon, () => void, boolean?]> = [
    ['Bold', Bold, () => editor.chain().focus().toggleBold().run(), editor.isActive('bold')],
    ['Italic', Italic, () => editor.chain().focus().toggleItalic().run(), editor.isActive('italic')],
    ['Link', Link2, () => void askLink(), editor.isActive('link')],
    ['Heading', Heading2, () => editor.chain().focus().toggleHeading({ level: 2 }).run(), editor.isActive('heading', { level: 2 })],
    ['Small heading', Heading3, () => editor.chain().focus().toggleHeading({ level: 3 }).run(), editor.isActive('heading', { level: 3 })],
    ['Bullet list', List, () => editor.chain().focus().toggleBulletList().run(), editor.isActive('bulletList')],
    ['Numbered list', ListOrdered, () => editor.chain().focus().toggleOrderedList().run(), editor.isActive('orderedList')],
    ['Quote', Quote, () => editor.chain().focus().toggleBlockquote().run(), editor.isActive('blockquote')],
    ['Undo', Undo2, () => editor.chain().focus().undo().run()],
    ['Redo', Redo2, () => editor.chain().focus().redo().run()],
  ];
  const canLeaveHtml = editorKeeps(value);

  return (
    <div className={`rounded-md border bg-slate-950 overflow-hidden ${invalid ? 'border-red-500' : 'border-slate-700'}`}>
      <div role="toolbar" aria-label="Text formatting" className="flex flex-wrap items-center gap-1 p-1.5 border-b border-slate-800 bg-slate-900">
        {!asHtml && tools.map(([name, Icon, run, active]) => (
          <button
            key={name}
            type="button"
            onClick={run}
            title={name}
            aria-label={name}
            aria-pressed={active}
            className={`p-1.5 rounded-md transition ${active ? 'bg-blue-600 text-white' : 'text-slate-300 hover:text-slate-50 hover:bg-slate-800'}`}
          >
            <Icon className="w-4 h-4" aria-hidden="true" />
          </button>
        ))}
        <button
          type="button"
          aria-pressed={asHtml}
          disabled={asHtml && !canLeaveHtml}
          title={asHtml && !canLeaveHtml ? 'This text has HTML the editor would remove.' : undefined}
          onClick={() => {
            if (asHtml) editor.commands.setContent(value, { emitUpdate: false });
            setAsHtml(!asHtml);
          }}
          className={`ml-auto inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs transition disabled:opacity-60 ${asHtml ? 'bg-blue-600 text-white' : 'text-slate-300 hover:text-slate-50 hover:bg-slate-800'}`}
        >
          <Code2 className="w-4 h-4" aria-hidden="true" /> HTML
        </button>
      </div>
      {asHtml ? (
        <textarea id={id} rows={6} value={value} onChange={(e) => onChange(e.target.value)} aria-labelledby={labelId} aria-invalid={invalid} aria-describedby={describedBy} className={`${className} font-mono border-0`} />
      ) : (
        <EditorContent editor={editor} />
      )}
    </div>
  );
}
