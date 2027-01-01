/**
 * What can be changed on a block after it is in the text, as the fields of one dialog. Inserting uses the same
 * fields, so a block never holds something its owner cannot change.
 */
import { NodeSelection, type EditorState } from '@tiptap/pm/state';
import type { FormField } from '../components/Dialog';
import { typedLink } from '../../shared/typed-link';

type Attrs = Record<string, unknown>;

export interface BlockForm {
  /** What the block is called in a sentence: "Edit hero". */
  name: string;
  message?: string;
  fields: FormField[];
  /** The attributes for the typed values. */
  attrs: (values: Record<string, string>) => Attrs;
}

interface GalleryImage {
  url: string;
  alt?: string;
  decorative?: boolean;
}

const LINK = { label: 'Link (address or page path)', placeholder: 'https://… or /contact' };

export function blockForm(type: string, attrs: Attrs): BlockForm | null {
  const text = (key: string, fallback = '') => (typeof attrs[key] === 'string' ? (attrs[key] as string) : fallback);
  const field = (name: string, label: string, more: Partial<FormField> = {}): FormField => ({ name, label, defaultValue: text(name), ...more });
  /** Trimmed values of these fields, as they are. */
  const take = (...names: string[]) => (v: Record<string, string>) => Object.fromEntries(names.map((n) => [n, (v[n] ?? '').trim()]));

  switch (type) {
    case 'hero':
      return {
        name: 'hero',
        fields: [
          field('title', 'Headline', { required: true }),
          field('subtitle', 'Text below it', { multiline: true }),
          field('ctaLabel', 'Button text (empty: no button)'),
          field('ctaUrl', `Button ${LINK.label.toLowerCase()}`, { defaultValue: text('ctaUrl') === '#' ? '' : text('ctaUrl'), placeholder: LINK.placeholder }),
        ],
        attrs: (v) => ({ ...take('title', 'subtitle', 'ctaLabel')(v), ctaUrl: typedLink(v.ctaUrl ?? '') || '#' }),
      };
    case 'columns': {
      const items = Array.isArray(attrs.items) ? attrs.items.map(String) : [];
      return {
        name: 'columns',
        fields: [
          { name: 'columns', label: 'Number of columns', defaultValue: attrs.columns === 3 ? '3' : '2', options: [{ value: '2', label: '2 columns' }, { value: '3', label: '3 columns' }] },
          ...[0, 1, 2].map((i) => ({ name: `text${i}`, label: i === 2 ? 'Column 3 (with 3 columns)' : `Column ${i + 1}`, defaultValue: items[i] ?? '', multiline: true })),
        ],
        attrs: (v) => {
          const columns = v.columns === '3' ? 3 : 2;
          return { columns, items: [0, 1, 2].slice(0, columns).map((i) => (v[`text${i}`] ?? '').trim()) };
        },
      };
    }
    case 'button':
      return {
        name: 'button',
        fields: [
          field('label', 'Button text', { required: true }),
          field('url', LINK.label, { defaultValue: text('url') === '#' ? '' : text('url'), placeholder: LINK.placeholder, required: true }),
          field('style', 'Style', { defaultValue: text('style', 'primary'), options: [{ value: 'primary', label: 'Primary' }, { value: 'secondary', label: 'Secondary' }, { value: 'outline', label: 'Outline' }] }),
        ],
        attrs: (v) => ({ label: v.label!.trim(), url: typedLink(v.url ?? '') || '#', style: v.style }),
      };
    case 'callout':
      return {
        name: 'callout',
        fields: [field('variant', 'Kind', { defaultValue: text('variant', 'info'), options: [{ value: 'info', label: 'Note' }, { value: 'success', label: 'Good news' }, { value: 'warning', label: 'Warning' }] }), field('title', 'Title (empty: no title)')],
        attrs: take('variant', 'title'),
      };
    case 'details':
      return {
        name: 'details',
        message: 'Visitors see the summary line and open it to read what is inside.',
        fields: [
          field('summary', 'Summary line', { required: true }),
          { name: 'open', label: 'When the page opens', defaultValue: attrs.open === true ? 'open' : '', options: [{ value: '', label: 'Closed' }, { value: 'open', label: 'Already open' }] },
        ],
        attrs: (v) => ({ summary: v.summary!.trim(), open: v.open === 'open' }),
      };
    case 'embed':
      return { name: 'embed', fields: [field('url', 'Embed link', { required: true }), field('title', 'Title (what it shows)')], attrs: take('url', 'title') };
    case 'form':
      return { name: 'form', fields: [field('formSlug', 'Form slug (Forms screen)', { required: true })], attrs: take('formSlug') };
    case 'toc':
      return {
        name: 'contents list',
        fields: [
          field('title', 'Title'),
          { name: 'maxLevel', label: 'Headings to list', defaultValue: String(attrs.maxLevel ?? 3), options: [{ value: '2', label: 'Main headings' }, { value: '3', label: 'Main headings and the level below' }] },
        ],
        attrs: (v) => ({ title: (v.title ?? '').trim(), maxLevel: Number(v.maxLevel) }),
      };
    case 'beforeAfter':
      return {
        name: 'before / after pictures',
        message: 'Paste each picture address: in Media, open the picture and copy its address.',
        fields: [
          field('beforeUrl', 'Before picture address', { required: true, placeholder: '/uploads/…' }),
          field('afterUrl', 'After picture address', { required: true, placeholder: '/uploads/…' }),
          field('beforeLabel', 'Before label'),
          field('afterLabel', 'After label'),
          field('alt', 'Description (alt text)'),
        ],
        attrs: take('beforeUrl', 'afterUrl', 'beforeLabel', 'afterLabel', 'alt'),
      };
    case 'video':
    case 'audio':
      return {
        name: type,
        message: 'Paste the file address: in Media, open the file and copy its address. It loads only when a visitor presses play.',
        fields: [
          field('src', 'File address', { required: true, placeholder: type === 'video' ? '/uploads/clip.mp4' : '/uploads/song.mp3' }),
          field('title', 'Title'),
          ...(type === 'video' ? [field('poster', 'Poster picture address (optional)')] : []),
        ],
        attrs: type === 'video' ? take('src', 'title', 'poster') : take('src', 'title'),
      };
    case 'footnote':
      return { name: 'footnote', fields: [field('note', 'Footnote text', { required: true, multiline: true })], attrs: (v) => ({ note: v.note!.trim().slice(0, 2000) }) };
    case 'image':
      return {
        name: 'picture',
        message: 'The description is read aloud by screen readers and shown below the picture.',
        fields: [
          { name: 'choice', label: 'This image is', defaultValue: attrs.decorative === true ? 'decorative' : 'describe', options: [{ value: 'describe', label: 'Described below' }, { value: 'decorative', label: 'Decorative (no description needed)' }] },
          field('alt', 'Description (alt text)', { placeholder: 'e.g. A red door with a brass handle' }),
        ],
        attrs: (v) => (v.choice === 'decorative' ? { alt: '', decorative: true } : { alt: (v.alt ?? '').trim(), decorative: false }),
      };
    case 'gallery': {
      const images = (Array.isArray(attrs.images) ? attrs.images : []) as GalleryImage[];
      return {
        name: 'gallery',
        fields: [
          ...images.map((img, i) => ({ name: `alt${i}`, label: `Picture ${i + 1}: description`, defaultValue: img.alt ?? '', placeholder: img.decorative ? 'Decorative' : 'What the picture shows' })),
          { name: 'remove', label: 'Take a picture out', defaultValue: '', options: [{ value: '', label: 'Keep them all' }, ...images.map((_, i) => ({ value: String(i), label: `Picture ${i + 1}` }))] },
        ],
        attrs: (v) => ({
          images: images
            .map((img, i) => {
              const alt = (v[`alt${i}`] ?? '').trim();
              return { ...img, alt, decorative: img.decorative === true && !alt };
            })
            .filter((_, i) => v.remove !== String(i)),
        }),
      };
    }
    default:
      return null;
  }
}

/** The block the Edit button is about: the selected one, or the callout or details the cursor is in. */
export function blockToEdit(state: EditorState): { type: string; pos: number; selected: boolean } | null {
  const { selection } = state;
  if (selection instanceof NodeSelection) {
    const type = selection.node.type.name;
    return blockForm(type, selection.node.attrs) ? { type, pos: selection.from, selected: true } : null;
  }
  const { $from } = selection;
  for (let d = $from.depth; d > 0; d--) {
    const type = $from.node(d).type.name;
    if (type === 'callout' || type === 'details') return { type, pos: $from.before(d), selected: false };
  }
  return null;
}
