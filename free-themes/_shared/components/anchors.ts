// Heading anchors for an on-page table of contents (free-themes/_shared/components/anchors.ts, copied into
// every theme's components/shared/ by `node scripts/free-themes-sync.mjs`). No imports, so
// tests/unit/free-themes.test.ts can check it without a build.

/** A content heading with the id its anchor uses. */
export interface HeadingAnchor {
  id: string;
  text: string;
  level: number;
}

type Node = { type?: string; text?: string; attrs?: Record<string, unknown> | null; content?: Node[] | null };

function textOf(node: Node): string {
  if (typeof node.text === 'string') return node.text;
  return (node.content ?? []).map((c) => textOf(c)).join('');
}

/** A lowercase slug of a heading (letters and digits of any script), at most 60 characters. */
export function slugifyHeading(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');
}

/**
 * Ids for the top-level heading blocks, in order: the slug of the text, "section" when nothing is left,
 * and -2, -3 ... for repeats. Blocks.astro with `anchors` gives the rendered headings the same ids.
 * Levels are clamped to 2-6 the way Blocks.astro renders them (the page title is the only h1).
 */
export function headingAnchors(blocks: readonly unknown[]): HeadingAnchor[] {
  const used = new Set<string>();
  const out: HeadingAnchor[] = [];
  for (const raw of blocks) {
    const b = raw as Node | null;
    if (!b || typeof b !== 'object' || b.type !== 'heading') continue;
    const text = textOf(b).replace(/\s+/g, ' ').trim();
    const base = slugifyHeading(text) || 'section';
    let id = base;
    for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
    used.add(id);
    out.push({ id, text, level: Math.min(6, Math.max(2, Number(b.attrs?.level) || 2)) });
  }
  return out;
}
