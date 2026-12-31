/** Editor SEO guidance (task 129): preview + plain checks from shared/seo-guidance. No score. */
import { seoGuidance } from '../../shared/seo-guidance';

interface BlockNode {
  type?: string;
  attrs?: Record<string, unknown>;
  marks?: Array<{ type?: string; attrs?: Record<string, unknown> }>;
  content?: BlockNode[];
}

/** Heading levels, image alt text and link counts from TipTap block JSON. */
export function guidanceInputsFromBlocks(blocks: unknown): {
  headings: number[];
  images: Array<{ alt: string | null }>;
  internalLinks: number;
  externalLinks: number;
} {
  const headings: number[] = [];
  const images: Array<{ alt: string | null }> = [];
  let internalLinks = 0;
  let externalLinks = 0;
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    const n = node as BlockNode;
    if (n.type === 'heading' && typeof n.attrs?.level === 'number') headings.push(n.attrs.level);
    if (n.type === 'image') images.push({ alt: typeof n.attrs?.alt === 'string' ? n.attrs.alt : null });
    for (const mark of n.marks ?? []) {
      if (mark.type !== 'link') continue;
      const href = typeof mark.attrs?.href === 'string' ? mark.attrs.href : '';
      if (href.startsWith('/') && !href.startsWith('//')) internalLinks += 1;
      else if (/^https?:\/\//.test(href)) externalLinks += 1;
    }
    walk(n.content ?? []);
  };
  walk(blocks);
  return { headings, images, internalLinks, externalLinks };
}

export function SeoGuidancePanel(props: {
  title: string;
  seoTitle: string;
  seoDescription: string;
  excerpt: string;
  slug: string;
  contentBlocks: unknown;
}) {
  const fromBlocks = guidanceInputsFromBlocks(props.contentBlocks);
  const guidance = seoGuidance({
    title: props.title,
    seoTitle: props.seoTitle,
    description: props.seoDescription,
    excerpt: props.excerpt,
    slug: props.slug,
    ...fromBlocks,
  });
  return (
    <div className="space-y-2" aria-label="Search engine guidance">
      <div className="rounded bg-slate-950 border border-slate-700 p-3">
        <p className="text-sm text-sky-300">{guidance.preview.title || 'Untitled'}</p>
        <p className="text-xs text-emerald-400">{guidance.preview.url}</p>
        {guidance.preview.description && <p className="text-xs text-slate-300">{guidance.preview.description}</p>}
      </div>
      <ul className="space-y-1">
        {guidance.checks.map((check) => (
          <li key={check.id} className="text-xs text-slate-300">
            <span aria-hidden="true">{check.status === 'ok' ? '✓ ' : check.status === 'missing' ? '✗ ' : '! '}</span>
            {check.message}
            {check.status !== 'ok' && <span className="text-slate-400"> {check.fix}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}
