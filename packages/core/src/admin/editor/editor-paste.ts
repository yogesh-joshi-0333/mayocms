/** What arrives in the editor from outside: lists copied from Word, picture files, and text typed on a selected block. */
import { NodeSelection, TextSelection } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';

/**
 * A picture, hero or button is selected right after it is inserted, and typing or pasting would replace it.
 * Moves the cursor to the line below first (made when there is none), so the block stays. Delete still removes it.
 */
export function stepPastSelectedBlock(view: EditorView): void {
  const { selection, schema, doc } = view.state;
  if (!(selection instanceof NodeSelection) || !selection.node.isBlock || selection.node.isTextblock) return;
  const after = selection.to;
  const tr = view.state.tr;
  if (doc.resolve(after).nodeAfter?.type !== schema.nodes.paragraph) tr.insert(after, schema.nodes.paragraph!.create());
  view.dispatch(tr.setSelection(TextSelection.create(tr.doc, after + 1)));
}

/**
 * With two blocks next to each other, Chromium drops the selection around a selected one at the next key press, and
 * sends copy, cut and paste to the page instead of the editor. Hands them on. Returns the clean-up.
 */
export function handOnClipboard(view: EditorView): () => void {
  const types = ['copy', 'cut', 'paste'] as const;
  const handOn = (event: ClipboardEvent) => {
    if (view.isDestroyed || !view.hasFocus() || view.dom.contains(event.target as Node)) return;
    const again = new ClipboardEvent(event.type, { bubbles: false, cancelable: true, clipboardData: event.clipboardData });
    if (!view.dom.dispatchEvent(again)) event.preventDefault();
  };
  for (const type of types) document.addEventListener(type, handOn);
  return () => types.forEach((type) => document.removeEventListener(type, handOn));
}

/**
 * Word copies a list as plain paragraphs that carry their level in the style and their bullet as text.
 * Turns them into real lists, so they do not arrive as lines that start with a dot.
 */
export function wordListsToHtml(html: string): string {
  if (!/mso-list:/i.test(html)) return html;
  const doc = new DOMParser().parseFromString(html, 'text/html');
  let root: Element | null = null;
  let open: Array<{ level: number; list: Element }> = [];
  for (const p of doc.querySelectorAll('p[style*="mso-list"], h1[style*="mso-list"], h2[style*="mso-list"], h3[style*="mso-list"]')) {
    const level = Number(/mso-list:[^;]*\blevel(\d+)/i.exec(p.getAttribute('style') ?? '')?.[1]);
    const marker = p.querySelector('[style*="mso-list:Ignore" i], [style*="mso-list: Ignore" i]');
    // A numbered heading stays a heading; only its typed-in number goes.
    if (!level || p.tagName !== 'P') {
      marker?.remove();
      continue;
    }
    const tag = /^\s*(\d+|[a-z]{1,5})[.)]/i.test(marker?.textContent ?? '') ? 'ol' : 'ul';
    marker?.remove();
    if (p.previousElementSibling !== root) open = [];
    while (open.length > 0 && open.at(-1)!.level > level) open.pop();
    if (open.at(-1)?.level === level && open.at(-1)!.list.localName !== tag) open.pop();
    if (open.at(-1)?.level !== level) {
      const list = doc.createElement(tag);
      const parentItem = open.at(-1)?.list.lastElementChild;
      if (parentItem) parentItem.append(list);
      else {
        p.before(list);
        root = list;
      }
      open.push({ level, list });
    }
    const item = doc.createElement('li');
    const text = doc.createElement('p');
    text.append(...p.childNodes);
    item.append(text);
    open.at(-1)!.list.append(item);
    p.remove();
  }
  return doc.body.innerHTML;
}

/**
 * The picture files of a paste, or none when the clipboard holds text too: Word and Excel add a picture of
 * the copied text, which nobody wants instead of the text.
 */
export function pastedPictures(data: DataTransfer | null): File[] {
  const pictures = Array.from(data?.files ?? []).filter((f) => f.type.startsWith('image/'));
  if (pictures.length === 0) return [];
  const html = data!.getData('text/html');
  const hasText = html ? (new DOMParser().parseFromString(html, 'text/html').body.textContent ?? '').trim() : data!.getData('text/plain').trim();
  return hasText ? [] : pictures;
}
